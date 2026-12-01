import type {
  EncodedWorkflowEvent,
  RootRunCompletion,
  WorkflowEventResult,
  WorkflowEventSender,
} from '@valerypopoff/rivet2-node';
import { validateWorkflowEventResult } from '@valerypopoff/rivet2-node';

export const WORKFLOW_EVENT_RUN_RESULTS = ['successful', 'failed', 'no-final-result'] as const;
export type WorkflowEventRunResult = (typeof WORKFLOW_EVENT_RUN_RESULTS)[number];
export type WorkflowEventRunCompletion = {
  rootRunId: string;
  rootProjectId: string;
  result: WorkflowEventRunResult;
  durationMs: number | null;
  lastRecordedAt: string | null;
  unresolvedOperations: string[];
  unresolvedOverflow: boolean;
};

/** One live root invocation. Never shares state through a reusable router/store. */
export function createWorkflowEventRunTracker(deliver: (completion: WorkflowEventRunCompletion) => void) {
  let identity: { rootRunId: string; rootProjectId: string } | undefined;
  let lastRecordedAt: string | null = null;
  const unresolved = new Set<string>();
  let unresolvedBytes = 0;
  let unresolvedOverflow = false;
  let active = 0;
  let closed = false;
  let completion: RootRunCompletion | undefined;
  let sent = false;

  function settle() {
    if (
      !closed ||
      active ||
      sent ||
      !identity ||
      !completion ||
      (!lastRecordedAt && !unresolved.size && !unresolvedOverflow)
    )
      return;
    sent = true;
    if (
      identity.rootRunId !== completion.execution.rootRunId ||
      identity.rootProjectId !== completion.execution.projectId
    )
      return;
    try {
      deliver({
        ...identity,
        result:
          completion.status === 'succeeded'
            ? 'successful'
            : completion.status === 'suspicious'
              ? 'no-final-result'
              : 'failed',
        durationMs: completion.durationMs,
        lastRecordedAt,
        unresolvedOperations: [...unresolved],
        unresolvedOverflow,
      });
    } catch {
      /* Completion observation cannot change an event or a workflow result. */
    }
  }

  function observe(event: EncodedWorkflowEvent, result: WorkflowEventResult) {
    if (!result.error && result.recordedAt) {
      // Receipts accept millisecond through microsecond precision. Compare one
      // canonical width without dropping the database's sub-millisecond digits.
      const recordedAt = result.recordedAt.replace(
        /\.(\d{3,6})Z$/,
        (_, fraction: string) => `.${fraction.padEnd(6, '0')}Z`,
      );
      if (lastRecordedAt === null || recordedAt > lastRecordedAt) lastRecordedAt = recordedAt;
      if (unresolved.delete(event.operationId)) unresolvedBytes -= event.operationId.length;
    } else if (result.error?.outcome === 'unknown' && !unresolved.has(event.operationId)) {
      if (unresolved.size >= 32 || unresolvedBytes + event.operationId.length > 8192) unresolvedOverflow = true;
      else {
        unresolved.add(event.operationId);
        unresolvedBytes += event.operationId.length;
      }
    }
  }

  return {
    wrap(sender: WorkflowEventSender): WorkflowEventSender {
      return async (event, remainingMs, signal) => {
        if (closed)
          return {
            operationId: event.operationId,
            eventId: null,
            recordedAt: null,
            error: { code: 'unavailable', message: 'This workflow run has already settled.', outcome: 'rejected' },
          };
        identity ??= { rootRunId: event.metadata.rootRunId, rootProjectId: event.metadata.rootProjectId };
        if (identity.rootRunId !== event.metadata.rootRunId || identity.rootProjectId !== event.metadata.rootProjectId)
          return {
            operationId: event.operationId,
            eventId: null,
            recordedAt: null,
            error: { code: 'conflict', message: 'Event does not belong to this workflow run.', outcome: 'rejected' },
          };
        active++;
        try {
          const result = validateWorkflowEventResult(await sender(event, remainingMs, signal), event.operationId);
          observe(event, result);
          return result;
        } catch (error) {
          observe(event, {
            operationId: event.operationId,
            eventId: null,
            recordedAt: null,
            error: { code: 'unconfirmed', message: 'Event write was not confirmed.', outcome: 'unknown' },
          });
          throw error;
        } finally {
          active--;
          settle();
        }
      };
    },
    complete(value: RootRunCompletion) {
      if (
        closed ||
        !value?.execution ||
        !['succeeded', 'failed', 'suspicious'].includes(value.status) ||
        (value.durationMs !== null && (!Number.isFinite(value.durationMs) || value.durationMs < 0))
      )
        return;
      closed = true;
      completion = value;
      settle();
    },
  };
}

type PendingCompletion<T> = { value: T; bytes: number; expiresAt: number };

/** Bounded, detached transport. A slot includes queueing, active work and retries. */
export class WorkflowEventCompletionQueue<T> {
  readonly #waiting: PendingCompletion<T>[] = [];
  readonly #controller = new AbortController();
  #count = 0;
  #bytes = 0;
  #running = false;
  #closed = false;
  #idle: Array<() => void> = [];
  constructor(
    readonly send: (values: readonly T[], signal: AbortSignal) => Promise<void>,
    readonly report: (reason: 'full' | 'failed' | 'aborted') => void,
    private readonly batch = { maximum: 1, delayMs: 0 },
  ) {
    if (
      !Number.isInteger(batch.maximum) ||
      batch.maximum < 1 ||
      batch.maximum > 16 ||
      !Number.isFinite(batch.delayMs) ||
      batch.delayMs < 0 ||
      batch.delayMs > 50
    )
      throw new Error('Invalid workflow event completion batch bounds.');
  }
  #report(reason: 'full' | 'failed' | 'aborted') {
    try {
      this.report(reason);
    } catch {
      /* Diagnostic observers cannot own queue settlement. */
    }
  }
  #release(items: readonly PendingCompletion<T>[], reason?: 'failed' | 'aborted') {
    for (const item of items) {
      if (reason) this.#report(reason);
      this.#count--;
      this.#bytes -= item.bytes;
    }
  }
  enqueue(value: T, bytes: number): boolean {
    if (
      this.#closed ||
      !Number.isSafeInteger(bytes) ||
      bytes < 0 ||
      bytes > 16384 ||
      this.#count >= 256 ||
      this.#bytes + bytes > 1024 * 1024
    ) {
      this.#report('full');
      return false;
    }
    this.#waiting.push({ value, bytes, expiresAt: Date.now() + 30000 });
    this.#count++;
    this.#bytes += bytes;
    if (!this.#running) {
      this.#running = true;
      // No SQL, network or retry work executes on the caller's completion stack.
      setTimeout(() => {
        void this.#pump();
      }, this.batch.delayMs);
    }
    return true;
  }
  get pending() {
    return this.#count;
  }
  get bytes() {
    return this.#bytes;
  }
  close(): Promise<void> {
    this.#closed = true;
    return this.#count
      ? new Promise((resolve) => {
          this.#idle.push(resolve);
        })
      : Promise.resolve();
  }
  abort(): void {
    this.#closed = true;
    this.#controller.abort();
  }
  async #pump() {
    try {
      while (this.#waiting.length) {
        let items = this.#waiting.splice(0, this.batch.maximum);
        let saved = false;
        for (let attempt = 0; attempt < 3 && !this.#controller.signal.aborted; attempt++) {
          const now = Date.now();
          this.#release(
            items.filter((item) => item.expiresAt <= now),
            'failed',
          );
          items = items.filter((item) => item.expiresAt > now);
          if (!items.length) break;
          const expiresAt = Math.min(...items.map((item) => item.expiresAt));
          try {
            const signal = AbortSignal.any([
              this.#controller.signal,
              AbortSignal.timeout(Math.min(3000, expiresAt - now)),
            ]);
            await this.send(
              items.map((item) => item.value),
              signal,
            );
            saved = true;
            break;
          } catch (error) {
            if ((error as { retryable?: boolean })?.retryable === false) break;
          }
          if (attempt < 2 && !this.#controller.signal.aborted)
            await new Promise<void>((resolve) => {
              const done = () => {
                clearTimeout(timer);
                this.#controller.signal.removeEventListener('abort', done);
                resolve();
              };
              const timer = setTimeout(done, Math.max(0, Math.min(100 * 2 ** attempt, expiresAt - Date.now())));
              this.#controller.signal.addEventListener('abort', done, { once: true });
            });
        }
        this.#release(items, saved ? undefined : this.#controller.signal.aborted ? 'aborted' : 'failed');
      }
    } finally {
      this.#running = false;
      for (const resolve of this.#idle.splice(0)) resolve();
    }
  }
}
