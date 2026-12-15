import { runOutsideAppSettingsSnapshot } from '../../app-settings/settings-repository.js';
import { recordStudioMetrics } from '../../metrics.js';
import { reportRecordingFailure, type RecordingDiagnosticContext } from './recording-diagnostics.js';
import { RECORDING_MEMORY_LIMITS, recordingMemory } from './recording-memory.js';
import { isWorkflowRecordingEnabled, runRecordingsSettingsRepository } from './recordings-config.js';

type WorkflowRecordingPersistenceTask = () => Promise<void>;

export type RecordingQueueAdmission = {
  deferredCapture?: 'root' | 'child';
  /** A published endpoint can transfer its settled root even during a brief write backlog. */
  publishedEndpoint?: boolean;
  /** An existing run-evidence handle keeps its accepted capture when recording is switched off. */
  acceptedEvidence?: boolean;
  /** Runs when accepted work settles or is cancelled before start. The caller owns rejected work. */
  finalize?: () => void;
};

type QueuePolicySnapshot = { path: string; value: { readonly maxPendingWrites: number } };
type QueuePolicySource = {
  descriptor: { getPath(): string };
  read(): Promise<QueuePolicySnapshot>;
  subscribe(listener: (snapshot: QueuePolicySnapshot) => void): () => void;
};

export type WorkflowRecordingPersistenceMetrics = Readonly<{
  activeWrites: number;
  pendingHandoffs: number;
  maxPendingWrites: number | null;
  pendingWrites: number;
}>;

type PersistenceJob = {
  run: WorkflowRecordingPersistenceTask;
  context?: RecordingDiagnosticContext;
  retainedBytes: number;
  finalize?: () => void;
  independent: boolean;
};

// Four storage waits can overlap while leaving room in the shared pool for
// four 32 MiB Brotli workspaces, encoding and new captures. Every allocation
// still needs its own reservation.
const MAX_CONCURRENT_ROOT_WRITES = 4;
const MAX_OVERLAPPING_CAPTURE_BYTES = 1024 * 1024;
const DEFAULT_DEFERRED_LIMIT = 64;
// A slow write can outlast many generations of short runs. Limit handoffs to
// half of each existing budget so they cannot consume all capture or writer
// headroom. Promotion transfers the same charge, never a second payload.
export const MAX_PENDING_RECORDING_HANDOFFS = Math.floor(RECORDING_MEMORY_LIMITS.captures / 2);
const MAX_HANDOFF_BYTES = Math.floor(RECORDING_MEMORY_LIMITS.bytes / 2);
const PERSISTENCE_DROP_LOG_INTERVAL_MS = 60_000;

export function createWorkflowRecordingQueue(options: { maxPendingWrites?: number } = {}) {
  const queue: PersistenceJob[] = [];
  const handoffs: PersistenceJob[] = [];
  let retainedBytes = 0;
  let handoffBytes = 0;
  let activeWrites = 0;
  let independentWrite = false;
  let scheduled: ReturnType<typeof setImmediate> | undefined;
  const drainWaiters: Array<() => void> = [];
  let lastDroppedPersistenceLogAt = 0;
  let resettingWorkflowRecordingStorageForTests = false;
  let maxPendingWrites = options.maxPendingWrites;
  let policyBinding:
    | {
        source: QueuePolicySource;
        path: string;
        initialization?: Promise<void>;
        unsubscribe(): void;
      }
    | undefined;

  const validateLimit = (value: number): number => {
    if (!Number.isSafeInteger(value) || value < 0) throw new Error('Invalid recording queue limit.');
    return value;
  };
  if (maxPendingWrites !== undefined) validateLimit(maxPendingWrites);
  const getQueueLimit = (): number => {
    if (maxPendingWrites === undefined) throw new Error('Recording persistence queue policy is not initialized.');
    return maxPendingWrites;
  };
  const disposeQueuePolicy = (): void => {
    const previous = policyBinding;
    policyBinding = undefined;
    maxPendingWrites = undefined;
    previous?.unsubscribe();
  };
  const initializeQueuePolicy = (source: QueuePolicySource = runRecordingsSettingsRepository): Promise<void> => {
    const sourcePath = source.descriptor.getPath();
    if (policyBinding) {
      if (policyBinding.source !== source || policyBinding.path !== sourcePath)
        return Promise.reject(new Error('Dispose the previous recording queue policy before changing its owner.'));
      return policyBinding.initialization!;
    }
    const binding = {
      source,
      path: sourcePath,
      unsubscribe: () => {},
      initialization: undefined as Promise<void> | undefined,
    };
    policyBinding = binding;
    maxPendingWrites = undefined;
    let latest: number | undefined;
    let initialized = false;
    try {
      binding.unsubscribe = source.subscribe((snapshot) => {
        if (policyBinding !== binding || snapshot.path !== binding.path) return;
        latest = validateLimit(snapshot.value.maxPendingWrites);
        if (initialized) {
          maxPendingWrites = latest;
          schedule();
        }
      });
    } catch (error) {
      disposeQueuePolicy();
      return Promise.reject(error);
    }
    binding.initialization = (async () => {
      try {
        const snapshot = await runOutsideAppSettingsSnapshot(() => source.read());
        if (policyBinding !== binding) throw new Error('Recording queue policy initialization was disposed.');
        if (snapshot.path !== binding.path)
          throw new Error('Recording queue policy source changed during initialization.');
        // A newer notification can arrive before this initial read resolves.
        maxPendingWrites = latest ?? validateLimit(snapshot.value.maxPendingWrites);
        initialized = true;
        schedule();
      } catch (error) {
        if (policyBinding === binding) disposeQueuePolicy();
        throw error;
      }
    })();
    return binding.initialization;
  };

  const logDroppedWorkflowRecordingPersistence = (
    maxPendingWrites: number,
    context?: RecordingDiagnosticContext,
  ): void => {
    const now = Date.now();
    if (now - lastDroppedPersistenceLogAt < PERSISTENCE_DROP_LOG_INTERVAL_MS) {
      return;
    }

    lastDroppedPersistenceLogAt = now;
    try {
      console.warn(
        `[workflow-recordings] Dropping recording persistence because the queue is full (pending limit ${maxPendingWrites}). ` +
          'Workflow execution continues normally.',
      );
    } catch {
      // Overload reporting must not turn a rejected recording into a graph failure.
    }
    reportRecordingFailure(undefined, { ...context, phase: 'admission' });
  };

  const getPersistenceMetrics = (): WorkflowRecordingPersistenceMetrics => {
    return Object.freeze({
      activeWrites,
      pendingHandoffs: handoffs.length,
      // Offline maintenance and scrapes can observe work before serving starts.
      // Absence of policy must not hide accepted work or open admission.
      maxPendingWrites: maxPendingWrites ?? null,
      pendingWrites: queue.length,
    });
  };

  function release(job: PersistenceJob) {
    retainedBytes -= job.retainedBytes;
    try {
      job.finalize?.();
    } catch (error) {
      reportRecordingFailure(error, { ...job.context, phase: 'cleanup' });
    }
  }

  function canStart() {
    const next = queue[0];
    if (!next) return false;
    if (!activeWrites) return true;
    // Never skip a child or a large capture. All active jobs must be independent.
    if (activeWrites >= MAX_CONCURRENT_ROOT_WRITES || !independentWrite || !next.independent) return false;
    const { estimatedBytes, maxBytes } = recordingMemory.snapshot();
    return estimatedBytes <= maxBytes / 4;
  }

  function schedule() {
    // Promote synchronously so a new arrival cannot steal a released slot.
    // Disposal closes new admission. Already owned jobs can still drain serially.
    if (handoffs.length) {
      const limit = maxPendingWrites === undefined ? 0 : maxPendingWrites || DEFAULT_DEFERRED_LIMIT;
      while (handoffs.length && activeWrites + queue.length <= limit) {
        const job = handoffs.shift()!;
        handoffBytes -= job.retainedBytes;
        queue.push(job);
      }
    }
    if (!activeWrites && !queue.length) {
      for (const resolve of drainWaiters.splice(0)) resolve();
    } else if (!scheduled && canStart()) {
      scheduled = setImmediate(startNext);
    }
  }

  function startNext() {
    scheduled = undefined;
    // Memory use can change between scheduling and the next I/O turn.
    if (!canStart()) return;
    const job = queue.shift()!;
    activeWrites++;
    independentWrite = job.independent;
    void run(job);
    schedule();
  }

  async function run(job: PersistenceJob) {
    try {
      await job.run();
    } catch (error) {
      recordStudioMetrics((metrics) => metrics.recordWorkflowRecordingPersistenceFailure());
      reportRecordingFailure(error, { phase: 'persistence', ...job.context });
    } finally {
      release(job);
      activeWrites--;
      // If the write finished before the overlap started, give newly ready
      // request I/O a fresh turn after settlement, just like serial jobs.
      if (scheduled) clearImmediate(scheduled);
      scheduled = undefined;
      schedule();
    }
  }

  async function flush(): Promise<void> {
    if (scheduled && !activeWrites) {
      clearImmediate(scheduled);
      startNext();
    }
    while (activeWrites || queue.length || handoffs.length)
      await new Promise<void>((resolve) => drainWaiters.push(resolve));
  }

  return {
    flush,
    getPersistenceMetrics,
    initializeQueuePolicy,
    disposeQueuePolicy,

    enqueuePersistence(
      task: WorkflowRecordingPersistenceTask,
      context?: RecordingDiagnosticContext,
      payloadBytes = 0,
      admission: RecordingQueueAdmission = {},
    ): boolean {
      if (!Number.isSafeInteger(payloadBytes) || payloadBytes < 0) throw new Error('Invalid retained recording bytes.');
      if ((!admission.acceptedEvidence && !isWorkflowRecordingEnabled()) || resettingWorkflowRecordingStorageForTests) {
        return false;
      }

      const limit = getQueueLimit();
      const effectiveLimit = limit || (admission.deferredCapture ? DEFAULT_DEFERRED_LIMIT : 0);
      // A head plus N pending slots includes every active writer. Never put
      // callers, HTTP responses, or execution permits on the waiting list.
      const full = effectiveLimit > 0 && activeWrites + queue.length > effectiveLimit;
      const canHandoff =
        admission.publishedEndpoint &&
        admission.deferredCapture === 'root' &&
        handoffs.length < MAX_PENDING_RECORDING_HANDOFFS &&
        handoffBytes + payloadBytes <= MAX_HANDOFF_BYTES;
      if ((full && !canHandoff) || retainedBytes + payloadBytes > RECORDING_MEMORY_LIMITS.bytes) {
        recordStudioMetrics((metrics) => metrics.recordWorkflowRecordingPersistenceDrop());
        logDroppedWorkflowRecordingPersistence(effectiveLimit, context);
        return false;
      }

      retainedBytes += payloadBytes;
      if (full) handoffBytes += payloadBytes;
      const destination = full ? handoffs : queue;
      destination.push({
        run: task,
        context,
        retainedBytes: payloadBytes,
        finalize: admission.finalize,
        independent:
          admission.deferredCapture === 'root' &&
          !!admission.acceptedEvidence &&
          payloadBytes <= MAX_OVERLAPPING_CAPTURE_BYTES,
      });
      schedule();
      return true;
    },

    async resetForTests(): Promise<void> {
      resettingWorkflowRecordingStorageForTests = true;
      disposeQueuePolicy();

      if (scheduled) clearImmediate(scheduled);
      scheduled = undefined;
      for (const job of queue.splice(0)) release(job);
      for (const job of handoffs.splice(0)) release(job);
      handoffBytes = 0;
      schedule();
      lastDroppedPersistenceLogAt = 0;
      try {
        await flush();
      } finally {
        resettingWorkflowRecordingStorageForTests = false;
      }
    },
  };
}
