import { spawn, type ChildProcess } from 'node:child_process';
import { ExecutionStartupBudget } from './startup-budget.js';
import { executionNodeArguments, executionOwnerPath } from './launch.js';
import type { Duplex } from 'node:stream';
import { HostedExecutionCapacityError } from './capacity-error.js';
import { ExecutionMessageSender } from './message-sender.js';
import { ExecutionFrameReader, writeExecutionFrame } from './frame-stream.js';
import { recordStudioMetrics, type MetricsExecutionPool, type StudioMetrics } from '../metrics.js';
import { launchExecutionGuard, type ExecutionProcessGuard } from './process-guard.js';
import { RunServices, type HostedRunServices } from './run-services.js';
import {
  recordingMemory,
  type EncodedRecordingCapture,
  type RecordingCreditLease,
} from '../routes/workflows/recording-memory.js';
import {
  CAPTURE_CREDIT_FRAME_BYTES,
  decodeCaptureCredit,
  encodeCaptureCredit,
  unpackCaptureCredit,
} from './capture-credits.js';
import { RECORDING_SETTLEMENT_TIMEOUT_MS } from '../routes/workflows/execution-session.js';
import {
  decodeExecutionMessage,
  encodeExecutionMessage,
  executionFailure,
  restoreExecutionFailure,
  HOSTED_EXECUTION_PROTOCOL,
  type ExecutionDefinition,
  type ExecutionMessage,
  type ExecutionInput,
  type ExecutionResult,
} from './protocol.js';

export type SettledExecution = ExecutionResult & { recordingCapture?: EncodedRecordingCapture };
export type ExecutionWorkerRetirement = 'failed' | 'cancelled-before-dispatch';
export type ExecutionObserver = {
  debugger?: boolean;
  progress?: boolean;
  ready(
    send: (control: Extract<ExecutionMessage, { type: 'debug-control' }>['control'], args: unknown[]) => void,
  ): void;
  event(json: string, prompt?: number): void;
  settled(): void;
};
export type ExecutionForeground = (
  message: Extract<ExecutionMessage, { type: 'foreground' }>,
  /** A one-shot worker can keep custody of a completed graph while admitting its replacement. */
  releaseAdmission?: () => void,
) => void;
export type ExecutionReservation = {
  run(
    definition: ExecutionDefinition,
    request: ExecutionInput,
    runtime: HostedRunServices,
    foreground?: ExecutionForeground,
    signal?: AbortSignal,
    observer?: ExecutionObserver,
  ): Promise<SettledExecution>;
  /** Releases only unused preparation; active execution still owns its slot. */
  dispose(): void;
};
/** A durable trial can run a target and evaluator graphs sequentially while
 * retaining one capacity slot. Each call is a new explicit root, never replay. */
export type ExecutionLease = ExecutionReservation;
type Active = {
  id: number;
  services: RunServices;
  foreground(message: Extract<ExecutionMessage, { type: 'foreground' }>): void;
  resolve(value: SettledExecution): void;
  reject(error: Error): void;
  cleanup(): void;
  failure?: Error;
  settling?: boolean;
  foregroundSent?: boolean;
  lastCallId: number;
  recordingCapture?: EncodedRecordingCapture;
  credits: RecordingCreditLease;
  observer?: ExecutionObserver;
};
/** Owns one already-launched process. Process creation stays in the pool. */
export class ExecutionWorker {
  private readonly child: ChildProcess;
  readonly #ready: Promise<void>;
  readonly #exit: Promise<void>;
  readonly #known = new Set<string>();
  readonly #sender: ExecutionMessageSender;
  readonly #frames: ExecutionFrameReader;
  #active?: Active;
  #nextId = 0;
  #definition?: { id: number; key: string; resolve(): void; reject(error: Error): void };
  #alive = true;
  #failure?: Error;
  #retirement?: Promise<void>;
  #retirementReason: ExecutionWorkerRetirement = 'failed';
  #registered = false;
  #registration?: Promise<void>;
  #prepared = false;
  #retirementNotified = false;
  #reserved = false;
  constructor(
    private readonly guard: Pick<ExecutionProcessGuard, 'register' | 'terminate'>,
    child: ChildProcess,
    beforeStart: bigint,
    messagePort: Duplex,
    private readonly onRetired?: (worker: ExecutionWorker, reason: ExecutionWorkerRetirement) => void,
    creditPort?: Duplex,
  ) {
    this.child = child;
    this.#sender = new ExecutionMessageSender(
      (bytes, done) => {
        writeExecutionFrame(messagePort, bytes, done);
      },
      (error) => {
        void this.retire(error).catch(() => undefined);
      },
    );
    let ready!: () => void;
    let failed!: (error: Error) => void;
    const announced = new Promise<void>((resolve, reject) => {
      ready = resolve;
      failed = reject;
    });
    void announced.catch(() => undefined);
    this.#exit = new Promise((resolve) =>
      this.child.once('close', () => {
        this.#frames.close();
        this.#sender.close();
        this.#alive = false;
        failed(this.#failure ?? new Error('Execution process exited during startup.'));
        resolve();
        void this.retire(this.#failure ?? new Error('Execution process exited; no work was replayed.')).catch(
          () => undefined,
        );
      }),
    );
    this.child.on('error', (error) => {
      failed(error);
      void this.retire(error).catch(() => undefined);
    });
    if (creditPort) {
      let buffered = Buffer.alloc(0);
      let lastSequence = 0;
      const fail = (error: Error) => {
        void this.retire(error).catch(() => undefined);
      };
      creditPort.on('error', fail);
      creditPort.on('close', () => {
        if (!this.#failure && this.#alive) fail(new Error('Capture credit channel closed.'));
      });
      creditPort.on('data', (data: Buffer) => {
        try {
          if (buffered.length + data.length > CAPTURE_CREDIT_FRAME_BYTES)
            throw new Error('Invalid capture credit request.');
          buffered = Buffer.concat([buffered, data]);
          if (buffered.length < CAPTURE_CREDIT_FRAME_BYTES) return;
          const request = decodeCaptureCredit(buffered);
          buffered = Buffer.alloc(0);
          const active = this.#active;
          if (!active || request.root !== active.id || request.sequence <= lastSequence)
            throw new Error('Capture credit request does not own this execution.');
          lastSequence = request.sequence;
          const requested = unpackCaptureCredit(request.value);
          const reduction = requested.bytes <= active.credits.bytes && requested.captures <= active.credits.captures;
          const allowed =
            (reduction || (!this.#failure && active.services.isCapturing)) &&
            active.credits.resize(requested.bytes, requested.captures);
          creditPort.write(
            encodeCaptureCredit({ root: request.root, sequence: request.sequence, value: allowed ? 1 : 0 }),
          );
        } catch (error) {
          fail(error instanceof Error ? error : new Error('Invalid capture credit request.'));
        }
      });
    }
    const receive = (raw: unknown) => {
      if (this.#failure) return; // Retirement owns settlement from this point.
      try {
        const message = decodeExecutionMessage(raw);
        if (message.type === 'ready' || message.type === 'bootstrap') {
          const afterStart = process.hrtime.bigint();
          if (typeof message.nowNs !== 'bigint' || message.nowNs < beforeStart || message.nowNs > afterStart)
            throw new Error('Execution worker clock is incompatible with its owner.');
          if (message.type === 'bootstrap') {
            if (this.#registration) throw new Error('Execution process attempted to register twice.');
            this.#registration = guard.register(child.pid!).then(() => {
              this.#registered = true;
              if (!this.#failure) this.send({ type: 'activate' });
            });
            void this.#registration.catch((error: Error) => {
              failed(error);
              void this.retire(error).catch(() => {});
            });
          } else {
            if (!this.#registered) throw new Error('Execution process loaded before OS ownership was established.');
            ready();
          }
          return;
        }
        if (message.type === 'defined' && message.id === this.#definition?.id) {
          if (message.key !== this.#definition.key)
            throw new Error('Execution definition acknowledgement does not match.');
          for (const key of message.evicted) this.#known.delete(key);
          if (message.cached) this.#known.add(message.key);
          else this.#known.delete(message.key);
          const pending = this.#definition;
          this.#definition = undefined;
          pending.resolve();
          return;
        }
        if (message.type === 'fatal') throw restoreExecutionFailure(message.error);
        const active = this.#active;
        if (!active || !('id' in message) || message.id !== active.id) return;
        if (active.settling) throw new Error('Execution message arrived after settlement.');
        if (message.type === 'call') {
          // A local serialization rejection consumes an ID without sending it.
          // Strictly increasing IDs reject duplicates without poisoning recovery.
          if (message.callId <= active.lastCallId) throw new Error('Invalid execution service request.');
          active.lastCallId = message.callId;
          void active.services
            .invoke(message.method, message.args)
            .then(
              (value) => {
                if (!this.#failure && this.#active === active)
                  this.send({ type: 'reply', id: active.id, callId: message.callId, value });
              },
              (error) => {
                if (!this.#failure && this.#active === active)
                  this.send({ type: 'reply', id: active.id, callId: message.callId, error: executionFailure(error) });
              },
            )
            .catch((error) => {
              void this.retire(error).catch(() => undefined);
            });
        } else if (message.type === 'debug-event') {
          try {
            active.observer?.event(message.json, message.prompt);
          } catch {
            /* Debugger observations do not own graph success. */
          }
        } else if (message.type === 'foreground') {
          if (active.foregroundSent) throw new Error('Execution sent more than one foreground result.');
          active.foregroundSent = true;
          try {
            active.foreground(message);
          } catch (error) {
            active.failure = error instanceof Error ? error : new Error(String(error));
          }
        } else if (message.type === 'result') {
          if (active.credits.bytes !== 0 || active.credits.captures !== 0)
            throw new Error('Execution completed with unsettled capture credits.');
          if (!active.foregroundSent && !message.result.failure)
            throw new Error('Execution completed without a foreground response or failure.');
          active.settling = true;
          active.recordingCapture = message.result.recordingId
            ? active.services.takeCapture(message.result.recordingId)
            : undefined;
          active.services.close();
          void active.services
            .settle()
            .then(() => {
              if (this.#active !== active || this.#failure) return;
              this.#active = undefined;
              active.credits.release();
              active.cleanup();
              active.resolve({
                ...message.result,
                recordingCapture: active.recordingCapture,
                ...(active.failure && !message.result.failure ? { failure: executionFailure(active.failure) } : {}),
              });
            })
            .catch((error) => {
              void this.retire(error).catch(() => undefined);
            });
        }
      } catch (error) {
        failed(error as Error);
        void this.retire(error as Error).catch(() => undefined);
      }
    };
    this.child.on('message', (raw) => {
      try {
        const message = decodeExecutionMessage(raw);
        if (message.type !== 'bootstrap' && message.type !== 'ready') throw new Error('Invalid bootstrap message.');
        receive(raw);
      } catch (error) {
        failed(error as Error);
        void this.retire(error as Error).catch(() => undefined);
      }
    });
    this.#frames = new ExecutionFrameReader(messagePort, receive, (error) => {
      failed(error);
      void this.retire(error).catch(() => undefined);
    });
    this.#ready = (async () => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          announced,
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error('Execution startup deadline exceeded.')), 30_000);
          }),
        ]);
        if (this.#failure) throw this.#failure;
        await this.#registration;
        if (this.#failure) throw this.#failure;
        this.#prepared = true;
      } catch (error) {
        await this.retire(error as Error);
        throw error;
      } finally {
        clearTimeout(timer);
      }
    })();
    void this.#ready.catch(() => undefined);
  }
  get available() {
    return this.#prepared && !this.#reserved && !this.#failure && this.#alive;
  }
  get alive() {
    return this.#alive;
  }
  get reserved() {
    return this.#reserved;
  }
  get acceptedOperations() {
    return this.#active?.services.pending ?? 0;
  }
  get state(): 'warming' | 'ready' | 'busy' | 'retiring' | 'stopped' {
    if (this.#failure || !this.#alive) return this.#alive ? 'retiring' : 'stopped';
    if (!this.#prepared) return 'warming';
    return this.#reserved ? 'busy' : 'ready';
  }
  reserve(): void {
    if (!this.available) throw new Error('Execution worker is not available.');
    this.#reserved = true;
  }
  release(): void {
    this.#reserved = false;
  }
  prepare() {
    return this.#ready;
  }
  guardLost(error: Error): void {
    // Request termination through the known process handle, but do not release its run/capacity: without
    // the guardian, process-tree settlement has not been proved.
    void this.retire(error).catch(() => undefined);
    if (this.#alive) {
      try {
        this.child.kill(process.platform === 'linux' ? 'SIGTERM' : 'SIGKILL');
      } catch {
        /* Remain fenced if the OS refuses termination. */
      }
    }
  }
  private send(message: ExecutionMessage) {
    if (!this.#alive || this.#failure) throw this.#failure ?? new Error('Execution worker is not running.');
    if (message.type === 'activate') {
      this.child.send(encodeExecutionMessage(message), (error) => {
        if (error) void this.retire(error).catch(() => undefined);
      });
    } else this.#sender.send(message);
  }
  async run(
    definition: ExecutionDefinition,
    request: ExecutionInput,
    runtime: HostedRunServices,
    foreground: Active['foreground'],
    signal?: AbortSignal,
    observer?: ExecutionObserver,
  ): Promise<SettledExecution> {
    await this.prepare();
    signal?.throwIfAborted();
    if (!this.#known.has(definition.key))
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
          void this.retire(new Error('Execution definition preparation did not complete.')).catch(() => undefined);
        }, 30_000);
        const abort = () => {
          void this.#cancelBeforeDispatch(signal).catch(() => undefined);
        };
        const cleanup = () => {
          clearTimeout(timer);
          signal?.removeEventListener('abort', abort);
        };
        this.#definition = {
          id: ++this.#nextId,
          key: definition.key,
          resolve: () => {
            cleanup();
            resolve();
          },
          reject: (error) => {
            cleanup();
            reject(error);
          },
        };
        signal?.addEventListener('abort', abort, { once: true });
        if (signal?.aborted) {
          abort();
          return;
        }
        try {
          this.send({ type: 'define', id: this.#definition.id, definition });
        } catch (error) {
          // A failed send may have left a partial frame or an uncached
          // definition in the child. Retirement owns cleanup and rejection.
          void this.retire(error instanceof Error ? error : new Error(String(error))).catch(() => undefined);
        }
      });
    if (signal?.aborted) {
      // In particular, a definition above the child's cache limit stays
      // resident until start. Do not leave that preparation in the warm worker.
      await this.#cancelBeforeDispatch(signal);
      signal.throwIfAborted();
    }
    return new Promise((resolve, reject) => {
      const services = new RunServices(runtime);
      let timer: ReturnType<typeof setTimeout> | undefined;
      const abort = () => {
        services.close();
        try {
          this.send({ type: 'abort', id: this.#active!.id });
        } catch (error) {
          void this.retire(error as Error).catch(() => undefined);
        }
        timer ??= setTimeout(() => {
          void this.retire(new Error('Cancelled execution did not settle.')).catch(() => undefined);
        }, RECORDING_SETTLEMENT_TIMEOUT_MS);
      };
      const id = ++this.#nextId;
      this.#active = {
        id,
        services,
        foreground,
        resolve,
        reject,
        lastCallId: 0,
        credits: recordingMemory.createCreditLease(),
        observer,
        cleanup: () => {
          clearTimeout(timer);
          signal?.removeEventListener('abort', abort);
          try {
            observer?.settled();
          } catch {
            /* Observer cleanup cannot retain an already settled execution. */
          }
        },
      };
      signal?.addEventListener('abort', abort, { once: true });
      if (signal?.aborted) {
        void this.#cancelBeforeDispatch(signal).catch(() => undefined);
        return;
      }
      try {
        observer?.ready((control, args) => {
          if (this.#active?.id !== id || this.#active.settling) return;
          this.send({ type: 'debug-control', id, control, args });
        });
        this.send({
          type: 'start',
          id,
          request: {
            ...request,
            definition: definition.key,
            capabilities: services.capabilities,
            observe: observer?.debugger ?? !!observer,
            progress: observer?.progress,
          },
        });
      } catch (error) {
        void this.retire(error instanceof Error ? error : new Error(String(error))).catch(() => undefined);
      }
    });
  }
  #cancelBeforeDispatch(signal?: AbortSignal): Promise<void> {
    // A client cancellation is not a crash. It cannot relabel a failure that
    // already began retirement or change the proof required to release capacity.
    if (!this.#failure) this.#retirementReason = 'cancelled-before-dispatch';
    const reason = signal?.reason;
    return this.retire(reason instanceof Error ? reason : new Error('Execution cancelled before dispatch.'));
  }
  retire(error = new Error('Execution worker is closing.')): Promise<void> {
    if (this.#retirement) return this.#retirement;
    this.#failure ??= error;
    const active = this.#active;
    active?.services.close();
    const attempt = (async () => {
      // A registration already sent to the guardian must settle before deciding
      // which owner confirms termination. No late registration can outlive close.
      await this.#registration?.catch(() => undefined);
      if (this.#registered) await this.guard.terminate(this.child.pid!);
      else if (this.#alive) this.child.kill('SIGKILL');
      await this.#exit;
      // Guardian and process exit are both confirmed. Dead raw allocations no
      // longer consume capacity while parent-owned child metadata is retained.
      // Accepted operations still keep the execution/slot fenced below.
      active?.credits.release();
      await active?.services.settle();
      if (active?.recordingCapture) recordingMemory.discard(active.recordingCapture);
      this.#definition?.reject(this.#failure!);
      this.#definition = undefined;
      this.#active = undefined;
      active?.cleanup();
      active?.reject(this.#failure!);
      if (!this.#retirementNotified) {
        this.#retirementNotified = true;
        this.onRetired?.(this, this.#retirementReason);
      }
    })();
    this.#retirement = attempt;
    void attempt.catch(() => {
      if (this.#retirement === attempt) this.#retirement = undefined;
    });
    return attempt;
  }
}

function launchWorker(
  guard: ExecutionProcessGuard,
  semiSpaceSizeMb: number | undefined,
  onRetired: (worker: ExecutionWorker, reason: ExecutionWorkerRetirement) => void,
): ExecutionWorker {
  const beforeStart = process.hrtime.bigint();
  const args = [
    ...(semiSpaceSizeMb ? [`--max-semi-space-size=${semiSpaceSizeMb}`] : []),
    ...executionNodeArguments('process-worker', HOSTED_EXECUTION_PROTOCOL),
  ];
  const owner = executionOwnerPath();
  const child = spawn(
    process.platform === 'linux' ? owner : process.execPath,
    process.platform === 'linux' ? ['--parent', String(process.pid), process.execPath, ...args] : args,
    {
      windowsHide: true,
      detached: process.platform === 'linux',
      // Credits deliberately use synchronous reads. The frame stream uses
      // overlapped I/O on Windows; an ordinary inherited pipe can stall its
      // second asynchronous write. On POSIX this is equivalent to 'pipe'.
      stdio: ['ignore', 'inherit', 'inherit', 'ipc', 'pipe', 'overlapped'],
      env: { ...process.env, RIVET_CAPTURE_CREDIT_FD: '4', RIVET_EXECUTION_FRAME_FD: '5' },
      serialization: 'advanced',
    },
  );
  return new ExecutionWorker(
    guard,
    child,
    beforeStart,
    child.stdio.at(5) as Duplex,
    onRetired,
    child.stdio[4] as Duplex,
  );
}

type PoolWorker = Pick<
  ExecutionWorker,
  | 'available'
  | 'reserved'
  | 'acceptedOperations'
  | 'state'
  | 'prepare'
  | 'reserve'
  | 'release'
  | 'run'
  | 'retire'
  | 'guardLost'
>;
type WorkerSlot = {
  worker?: PoolWorker;
  /** Both states keep exclusive worker custody. Only active leases consume admission. */
  lease?: 'active' | 'settling';
  idleSince?: number;
  retirement?: 'idle' | 'capacity';
  replacements: number;
  fenced: boolean;
  exhausted: boolean;
  retryAt?: number;
};
type WorkerWaiter = {
  slot?: WorkerSlot;
  resolve(slot: WorkerSlot, worker: PoolWorker): void;
  reject(error: Error): void;
};
type SupervisorDependencies = {
  now?: () => number;
  launchWorker?: (
    guard: ExecutionProcessGuard,
    semiSpaceSizeMb: number | undefined,
    retired: (worker: PoolWorker, reason: ExecutionWorkerRetirement) => void,
  ) => PoolWorker;
  launchGuard?: typeof launchExecutionGuard;
};
export const EXECUTION_IDLE_GRACE_MS = 30_000;
export const EXECUTION_WORKER_WAIT_MS = 30_000;
const SPARE_START_DELAY_MS = 50;

/** Admission is logical until run() confirms work. Each confirmed lease owns
 * one process; only admitted work may wait, and it is never replayed. */
export class HostedExecutionSupervisor {
  readonly #guard: ExecutionProcessGuard;
  readonly #slots: WorkerSlot[] = [];
  readonly #waiting = new Set<WorkerWaiter>();
  readonly #startups: ExecutionStartupBudget;
  readonly #unsubscribe: () => void;
  readonly #launchWorker: NonNullable<SupervisorDependencies['launchWorker']>;
  readonly #semiSpaceSizeMb?: number;
  readonly #metricPool?: MetricsExecutionPool;
  readonly #now: () => number;
  #prepared = false;
  #preparing?: Promise<void>;
  #initial?: { resolve(): void; reject(error: Error): void };
  #draining = false;
  #closing = false;
  #failure?: Error;
  #close?: Promise<void>;
  #limit: number;
  // Admission grants include empty polls and never size the physical pool.
  #admissions = 0;
  #timer?: ReturnType<typeof setTimeout>;
  #spareDueAt?: number;
  #reconciling = false;

  constructor(
    options: {
      size: number;
      semiSpaceSizeMb?: number;
      metricPool?: MetricsExecutionPool;
      startups?: ExecutionStartupBudget;
    },
    dependencies: SupervisorDependencies = {},
  ) {
    this.#validateSize(options.size);
    if (
      options.semiSpaceSizeMb !== undefined &&
      (!Number.isSafeInteger(options.semiSpaceSizeMb) || options.semiSpaceSizeMb < 1 || options.semiSpaceSizeMb > 64)
    )
      throw new Error('Invalid execution heap configuration.');
    this.#limit = options.size;
    this.#now = dependencies.now ?? (() => performance.now());
    this.#metricPool = options.metricPool;
    this.#semiSpaceSizeMb = options.semiSpaceSizeMb;
    this.#startups = options.startups ?? new ExecutionStartupBudget();
    this.#launchWorker = dependencies.launchWorker ?? launchWorker;
    this.#guard = (dependencies.launchGuard ?? launchExecutionGuard)((error) => {
      this.#event('guardian_lost');
      this.#failure = error;
      this.beginDrain();
      for (const slot of this.#slots) slot.worker?.guardLost(error);
    });
    this.#unsubscribe = this.#startups.subscribe(() => this.#reconcile());
  }
  #validateSize(size: number): void {
    if (!Number.isSafeInteger(size) || size < 1 || size > 10_000) throw new Error('Invalid execution pool capacity.');
  }
  #event(event: Parameters<StudioMetrics['recordHostedExecutionEvent']>[1]): void {
    if (this.#metricPool)
      recordStudioMetrics((metrics) => metrics.recordHostedExecutionEvent(this.#metricPool!, event));
  }
  #duration(kind: 'startup' | 'wait', began: number): void {
    if (this.#metricPool)
      recordStudioMetrics((metrics) =>
        metrics.observeHostedExecutionDuration(this.#metricPool!, kind, performance.now() - began),
      );
  }
  #assertOpen(): void {
    if (this.#failure)
      throw new Error('Execution guardian is unavailable; runtime is fenced.', { cause: this.#failure });
    if (this.#closing) throw new Error('Execution runtime is draining.');
  }
  #assertAccepting(): void {
    this.#assertOpen();
    if (this.#draining) throw new Error('Execution runtime is draining.');
  }
  #newSlot(): WorkerSlot {
    const slot: WorkerSlot = { replacements: 0, fenced: false, exhausted: false };
    this.#slots.push(slot);
    return slot;
  }
  #queueReplacement(slot: WorkerSlot, reason: ExecutionWorkerRetirement = 'failed'): void {
    slot.fenced = true;
    if (!this.#prepared || this.#closing || this.#failure) return;
    if (reason === 'cancelled-before-dispatch') slot.retryAt = this.#now();
    else if (slot.replacements >= 3) slot.exhausted = true;
    else slot.retryAt = this.#now() + 250 * 2 ** slot.replacements++;
  }
  #launch(slot: WorkerSlot, releaseStartup: () => void): void {
    slot.retryAt = undefined;
    slot.idleSince = undefined;
    slot.retirement = undefined;
    const began = performance.now();
    this.#event('started');
    try {
      const worker = this.#launchWorker(this.#guard, this.#semiSpaceSizeMb, (retired, reason) => {
        if (slot.worker !== retired) return;
        this.#event('retired');
        // This callback follows process-tree exit, accepted operations and
        // recording settlement. An exited root alone does not free capacity.
        slot.worker = undefined;
        if (slot.retirement) {
          slot.retirement = undefined;
          slot.fenced = false;
          slot.exhausted = false;
          slot.replacements = 0;
        } else this.#queueReplacement(slot, reason);
        this.#reconcile();
      });
      slot.worker = worker;
      void worker
        .prepare()
        .then(
          () => {
            this.#event('ready');
            this.#duration('startup', began);
            if (slot.worker === worker && worker.available && !slot.retirement) {
              slot.fenced = false;
              slot.idleSince = this.#now();
              this.#initial?.resolve();
            }
          },
          (error: unknown) => {
            this.#event(this.#prepared ? 'replacement_failed' : 'startup_failed');
            this.#initial?.reject(error instanceof Error ? error : new Error(String(error)));
          },
        )
        .finally(() => {
          releaseStartup();
          this.#reconcile();
        });
    } catch (error) {
      this.#event(this.#prepared ? 'replacement_failed' : 'startup_failed');
      this.#queueReplacement(slot);
      this.#initial?.reject(error instanceof Error ? error : new Error(String(error)));
      releaseStartup();
      this.#schedule();
    }
  }
  prepare(): Promise<void> {
    this.#assertAccepting();
    return (this.#preparing ??= (async () => {
      await new Promise<void>((resolve, reject) => {
        this.#initial = { resolve, reject };
        this.#reconcile();
      });
      this.#assertAccepting();
      this.#prepared = true;
      this.#initial = undefined;
      this.checkHealth();
    })().catch(async (error: unknown) => {
      await this.close();
      throw error;
    }));
  }
  checkHealth(): void {
    this.#assertAccepting();
    if (
      !this.#prepared ||
      this.#slots.some((slot) => slot.exhausted) ||
      !this.#slots.some((slot) => !slot.retirement && slot.worker && ['ready', 'busy'].includes(slot.worker.state))
    )
      throw new Error('Execution worker capacity is unavailable.');
  }
  get stats() {
    return {
      target: this.#limit,
      // Retiring owners count until their complete settlement callback, even
      // when the root process has already exited.
      workers: this.#slots.filter((slot) => slot.worker).length,
      active: this.#admissions,
      running: this.#slots.filter((slot) => slot.worker?.reserved).length,
      waiting: this.#waiting.size,
      leased: this.#slots.filter((slot) => slot.lease).length,
      ready: this.#slots.filter((slot) => !slot.lease && !slot.retirement && slot.worker?.available).length,
      warming: this.#slots.filter((slot) => !slot.retirement && slot.worker?.state === 'warming').length,
      retiring: this.#slots.filter(
        (slot) => slot.worker && (slot.retirement || ['retiring', 'stopped'].includes(slot.worker.state)),
      ).length,
      fenced: this.#slots.filter((slot) => slot.fenced).length,
      acceptedOperations: this.#slots.reduce((count, slot) => count + (slot.worker?.acceptedOperations ?? 0), 0),
    };
  }
  #retire(slot: WorkerSlot, reason: 'idle' | 'capacity'): void {
    if (!slot.worker || slot.lease || slot.retirement || !slot.worker.available) return;
    slot.retirement = reason;
    slot.idleSince = undefined;
    void slot.worker
      .retire(new Error(reason === 'idle' ? 'Execution worker idle grace expired.' : 'Execution capacity was reduced.'))
      .catch(() => {
        // Retain ownership and fail readiness. close() may retry the same proof;
        // never replace a process whose retirement was not confirmed.
        slot.fenced = true;
        slot.exhausted = true;
      });
  }
  #schedule(observedAt = this.#now()): void {
    clearTimeout(this.#timer);
    this.#timer = undefined;
    if (this.#closing || this.#failure) return;
    const idle = this.#slots.filter((slot) => !slot.lease && !slot.retirement && slot.worker?.available);
    // An overdue retry blocked by startup/physical capacity is awakened by the
    // owning release callback; a zero-delay timer would busy-loop until then.
    // Use the reconciliation decision's clock. A retry that becomes due during
    // that pass was not attempted yet and still needs its wake-up.
    const deadlines = this.#slots.flatMap((slot) =>
      slot.retryAt === undefined || slot.retryAt <= observedAt ? [] : [slot.retryAt],
    );
    if (this.#spareDueAt !== undefined && this.#spareDueAt > observedAt) deadlines.push(this.#spareDueAt);
    if (idle.length > 1 && this.#waiting.size === 0)
      deadlines.push(...idle.map((slot) => (slot.idleSince ?? this.#now()) + EXECUTION_IDLE_GRACE_MS));
    if (!deadlines.length) return;
    this.#timer = setTimeout(() => this.#reconcile(), Math.max(0, Math.min(...deadlines) - this.#now()));
    this.#timer.unref?.();
  }
  #reconcile(): void {
    if (
      this.#reconciling ||
      this.#closing ||
      this.#failure ||
      (!this.#initial && !this.#prepared) ||
      (this.#draining && !this.#prepared)
    )
      return;
    this.#reconciling = true;
    try {
      const now = this.#now();
      for (const waiter of this.#waiting) {
        if (waiter.slot?.exhausted) {
          waiter.reject(new Error('Execution slot is unavailable.'));
          continue;
        }
        const slot =
          waiter.slot ??
          this.#slots.find((candidate) => !candidate.lease && !candidate.retirement && candidate.worker?.available);
        if (!slot?.worker?.available || slot.retirement) continue;
        slot.lease = 'active';
        slot.idleSince = undefined;
        waiter.resolve(slot, slot.worker);
      }
      // A replacement may already be waiting behind a settling worker.
      // Counting both as demand would let the pool exceed its physical limit.
      const bound = this.#slots.filter((slot) => slot.lease === 'active').length;
      const unboundWaiting = [...this.#waiting].filter((waiter) => !waiter.slot).length;
      const confirmed = bound + unboundWaiting;
      // Older grants may confirm work after a reduction. Protect that work,
      // but empty grants must not retain processes or permit extra spares.
      const physicalLimit = Math.max(this.#limit, confirmed);
      // Make room for a retained slot's replacement, even when an unleased
      // ready worker currently occupies the entire reduced process limit.
      const missingRetained = this.#slots.filter((slot) => slot.lease && !slot.worker && !slot.exhausted).length;
      let owned = this.#slots.filter((slot) => slot.worker).length;
      const available = this.#slots
        .filter((slot) => !slot.lease && !slot.retirement && slot.worker?.available)
        .sort((a, b) => (a.idleSince ?? now) - (b.idleSince ?? now));
      let availableCount = available.length;
      let excess = Math.max(
        0,
        owned + missingRetained - physicalLimit - this.#slots.filter((slot) => slot.worker && slot.retirement).length,
      );
      for (const slot of available) {
        if (
          excess > 0 ||
          (availableCount > 1 && this.#waiting.size === 0 && now - (slot.idleSince ?? now) >= EXECUTION_IDLE_GRACE_MS)
        ) {
          this.#retire(slot, excess > 0 ? 'capacity' : 'idle');
          if (excess > 0) excess--;
          // Still physically owned, but no longer an available spare.
          availableCount--;
        }
      }
      const allowSpare = !this.#draining && confirmed < this.#limit;
      // Keep the first spare immediate. Once multiple workers are busy, a
      // brief overlap (e.g. a GC pause) needn't fork on the dispatch path.
      // A real waiter bypasses this delay and always counts toward confirmed.
      if (allowSpare && confirmed > 1 && confirmed === owned && !this.#waiting.size)
        this.#spareDueAt ??= now + SPARE_START_DELAY_MS;
      else this.#spareDueAt = undefined;
      const spare = allowSpare && (this.#spareDueAt === undefined || now >= this.#spareDueAt);
      const target = this.#prepared ? confirmed + Number(spare) : 1;
      // A fenced owner/replacement consumes a target position. Do not evade
      // finite replacement retries by allocating a different slot endlessly.
      const occupied = () => this.#slots.filter((slot) => slot.worker || slot.lease || slot.fenced).length;
      for (const slot of this.#slots) {
        if (slot.worker || !slot.fenced || slot.exhausted || slot.retryAt === undefined || slot.retryAt > now) continue;
        if (!slot.lease && occupied() > target) {
          slot.fenced = false;
          slot.retryAt = undefined;
          slot.replacements = 0;
          continue;
        }
        if (owned >= physicalLimit) break;
        const permit = this.#startups.tryAcquire();
        if (!permit) break;
        this.#launch(slot, permit);
        owned = this.#slots.filter((candidate) => candidate.worker).length;
      }
      while (owned < physicalLimit && occupied() < target) {
        const permit = this.#startups.tryAcquire();
        if (!permit) break;
        const slot =
          this.#slots.find((candidate) => !candidate.worker && !candidate.lease && !candidate.fenced) ??
          this.#newSlot();
        this.#launch(slot, permit);
        owned = this.#slots.filter((candidate) => candidate.worker).length;
        if (slot.fenced) break;
      }
      this.#schedule(now);
    } finally {
      this.#reconciling = false;
    }
  }
  #acquire(slot: WorkerSlot | undefined, signal?: AbortSignal): Promise<{ slot: WorkerSlot; worker: PoolWorker }> {
    signal?.throwIfAborted();
    this.#assertOpen();
    const available =
      slot ?? this.#slots.find((candidate) => !candidate.lease && !candidate.retirement && candidate.worker?.available);
    if (available?.worker?.available && !available.retirement) {
      available.lease = 'active';
      available.idleSince = undefined;
      this.#reconcile();
      return Promise.resolve({ slot: available, worker: available.worker });
    }
    const began = performance.now();
    return new Promise((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(timer);
        this.#waiting.delete(waiter);
        signal?.removeEventListener('abort', aborted);
        this.#duration('wait', began);
      };
      const waiter: WorkerWaiter = {
        slot,
        resolve: (readySlot, worker) => {
          cleanup();
          resolve({ slot: readySlot, worker });
        },
        reject: (error) => {
          cleanup();
          reject(error);
        },
      };
      const aborted = () => {
        waiter.reject(signal?.reason instanceof Error ? signal.reason : new Error('Execution preparation cancelled.'));
        this.#reconcile();
      };
      const timer = setTimeout(() => {
        this.#event('wait_expired');
        waiter.reject(new Error('Execution worker wait deadline exceeded.'));
        this.#reconcile();
      }, EXECUTION_WORKER_WAIT_MS);
      this.#waiting.add(waiter);
      signal?.addEventListener('abort', aborted, { once: true });
      this.#reconcile();
    });
  }
  reserve(): ExecutionReservation {
    const lease = this.#reserveLease(true);
    let used = false;
    return {
      async run(...args) {
        if (used) throw new Error('An execution reservation can run only once.');
        used = true;
        try {
          return await lease.run(...args);
        } finally {
          lease.dispose();
        }
      },
      dispose: () => lease.dispose(),
    };
  }
  reserveLease(): ExecutionLease {
    return this.#reserveLease(false);
  }
  #reserveLease(singleRun: boolean): ExecutionLease {
    this.#assertAccepting();
    if (!this.#prepared) throw new Error('Execution runtime is not ready.');
    if (this.#admissions >= this.#limit) {
      this.#event('capacity_rejected');
      throw new HostedExecutionCapacityError();
    }
    this.#admissions++;
    let slot: WorkerSlot | undefined;
    let running = false;
    let disposed = false;
    const releaseAdmission = () => {
      if (!running || slot?.lease !== 'active') return;
      slot.lease = 'settling';
      this.#admissions--;
    };
    const released = () => {
      if (slot?.lease !== 'settling') this.#admissions--;
      if (slot) {
        if (slot.worker?.available) {
          const now = this.#now();
          slot.idleSince = now;
          // The spare was needed until this lease finished. Age it from
          // here too, or steady traffic repeatedly retires and forks it.
          const spare = this.#slots.find((other) => !other.lease && !other.retirement && other.worker?.available);
          if (spare) spare.idleSince = now;
        }
        slot.lease = undefined;
        this.#reconcile();
      }
      // An empty polling reservation has no physical lifecycle to reconcile.
    };
    const pool = this;
    return {
      async run(definition, request, runtime, foreground = () => {}, signal, observer) {
        if (running || disposed) throw new Error('An execution lease must run sequentially until disposed.');
        running = true;
        let worker: PoolWorker | undefined;
        try {
          try {
            const acquired = await pool.#acquire(slot, signal);
            slot = acquired.slot;
            worker = acquired.worker;
            pool.#assertOpen();
            signal?.throwIfAborted();
            worker.reserve();
          } catch (error) {
            // Known pre-dispatch failure, not an uncertain execution to replay.
            return {
              invoked: false,
              createdAt: new Date().toISOString(),
              durationMs: 0,
              status: 'failed',
              failure: executionFailure(error),
            };
          }
          const result = await worker.run(
            definition,
            request,
            runtime,
            (message) => foreground(message, singleRun && message.graphSettled ? releaseAdmission : undefined),
            signal,
            observer,
          );
          slot.replacements = 0;
          return result;
        } finally {
          worker?.release();
          running = false;
          if (disposed) released();
        }
      },
      dispose() {
        if (disposed) return;
        disposed = true;
        if (!running) released();
      },
    };
  }
  async run(
    definition: ExecutionDefinition,
    request: ExecutionInput,
    runtime: HostedRunServices,
    foreground: Active['foreground'] = () => {},
    signal?: AbortSignal,
    observer?: ExecutionObserver,
  ): Promise<SettledExecution> {
    return this.reserve().run(definition, request, runtime, foreground, signal, observer);
  }
  /** Change admission only. Accepted leases survive reductions; actual demand
   * grows processes, and available excess drains through guarded retirement. */
  async resize(size: number): Promise<void> {
    this.#assertAccepting();
    if (!this.#prepared) throw new Error('Execution runtime is not ready.');
    this.#validateSize(size);
    this.#limit = size;
    this.#reconcile();
    await Promise.all(
      this.#slots.flatMap((slot) =>
        slot.retirement === 'capacity' && slot.worker
          ? [slot.worker.retire(new Error('Execution capacity was reduced.'))]
          : [],
      ),
    );
  }
  close(): Promise<void> {
    if (this.#close) return this.#close;
    this.#closing = true;
    this.beginDrain();
    clearTimeout(this.#timer);
    this.#timer = undefined;
    this.#unsubscribe();
    this.#stopWaiting(this.#failure ?? new Error('Execution runtime is draining.'));
    const attempt = (async () => {
      await Promise.all(this.#slots.map((slot) => slot.worker?.retire()));
      await this.#guard.close();
    })();
    this.#close = attempt;
    void attempt.catch(() => {
      if (this.#close === attempt) this.#close = undefined;
    });
    return attempt;
  }
  beginDrain(): void {
    this.#draining = true;
    if (this.#failure || !this.#prepared)
      this.#stopWaiting(this.#failure ?? new Error('Execution runtime is draining.'));
    // Stop admission and speculative spares, but let already admitted work
    // finish cold growth during the caller's existing graceful drain window.
    this.#reconcile();
  }
  #stopWaiting(error: Error): void {
    this.#initial?.reject(error);
    for (const waiter of this.#waiting) waiter.reject(error);
  }
}
