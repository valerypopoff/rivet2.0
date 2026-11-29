import { Worker } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHttpError } from '../../utils/httpError.js';
import type { PublicationProjectInspection } from './publication-inspection.js';

type Job = {
  id: number;
  contents: string;
  datasetsContents?: string | null;
  bytes: number;
  signal: AbortSignal;
  resolve(value: PublicationProjectInspection): void;
  reject(error: unknown): void;
  abort(): void;
};
const busy = () =>
  createHttpError(503, 'Publication validation is busy. Retry shortly.', {
    code: 'publication_validation_busy',
    retryAfterSeconds: 1,
  });

/** One process-wide parser, one active job and one bounded waiter. Never used by execution. */
class Inspector {
  constructor(private readonly predecessor: Promise<unknown>) {}
  worker?: Worker;
  active?: Job;
  queue: Job[] = [];
  sequence = 0;
  bytes = 0;
  stopping: Promise<unknown> = Promise.resolve();
  retiring = false;
  closed = false;
  inspect(contents: string, signal: AbortSignal, datasetsContents?: string | null) {
    signal.throwIfAborted();
    const bytes = Buffer.byteLength(contents) + Buffer.byteLength(datasetsContents ?? '');
    if (this.closed || this.queue.length >= (this.active ? 1 : 2) || bytes + this.bytes > 64 * 1024 * 1024)
      return Promise.reject(busy());
    return new Promise<PublicationProjectInspection>((resolve, reject) => {
      const job: Job = {
        id: ++this.sequence,
        contents,
        datasetsContents,
        bytes,
        signal,
        resolve,
        reject,
        abort: () => {
          if (this.active === job) void this.fail(signal.reason);
          else {
            this.queue = this.queue.filter((item) => item !== job);
            this.settle(job, signal.reason);
          }
        },
      };
      this.bytes += bytes;
      signal.addEventListener('abort', job.abort, { once: true });
      this.queue.push(job);
      void this.pump();
    });
  }
  private settle(job: Job, error?: unknown, value?: PublicationProjectInspection) {
    job.signal.removeEventListener('abort', job.abort);
    this.bytes -= job.bytes;
    job.contents = '';
    job.datasetsContents = undefined;
    if (error !== undefined) job.reject(error);
    else job.resolve(value!);
  }
  private async fail(error: unknown) {
    if (this.retiring) {
      await this.stopping;
      return;
    }
    this.retiring = true;
    const worker = this.worker;
    const job = this.active;
    this.worker = undefined;
    if (worker) {
      worker.removeAllListeners();
      worker.on('error', () => {});
      const exited = new Promise<void>((resolve) => worker.once('exit', () => resolve()));
      this.stopping = worker.terminate().catch(() => exited);
    }
    await this.stopping;
    this.active = undefined;
    this.retiring = false;
    if (job) this.settle(job, error ?? busy());
    void this.pump();
  }
  private async pump() {
    await this.predecessor;
    await this.stopping;
    if (this.closed || this.active || !this.queue.length) return;
    const job = this.queue.shift()!;
    if (job.signal.aborted) {
      this.settle(job, job.signal.reason);
      void this.pump();
      return;
    }
    this.active = job;
    try {
      if (!this.worker) {
        const worker = import.meta.url.endsWith('.ts')
          ? new Worker("require('tsx/cjs'); require(require('node:worker_threads').workerData.entry)", {
              eval: true,
              workerData: { entry: fileURLToPath(new URL('./publication-inspector-worker.ts', import.meta.url)) },
              resourceLimits: { maxOldGenerationSizeMb: 512 },
            })
          : new Worker(new URL('./publication-inspector-worker.js', import.meta.url), {
              resourceLimits: { maxOldGenerationSizeMb: 512 },
            });
        this.worker = worker;
        worker.on('message', (message: { id: number; value?: PublicationProjectInspection; error?: string }) => {
          if (this.worker !== worker) return;
          const current = this.active;
          if (!current || current.id !== message.id || (!message.error && !message.value?.metadata?.id)) {
            void this.fail(busy());
            return;
          }
          this.active = undefined;
          this.settle(current, message.error ? createHttpError(400, message.error) : undefined, message.value);
          worker.unref();
          void this.pump();
        });
        worker.on('error', () => {
          if (this.worker === worker) void this.fail(busy());
        });
        worker.on('exit', () => {
          if (this.worker === worker) void this.fail(busy());
        });
      }
      this.worker.ref();
      this.worker.postMessage({ id: job.id, contents: job.contents, datasetsContents: job.datasetsContents });
    } catch (error) {
      await this.fail(error);
    }
  }
  async dispose() {
    this.closed = true;
    for (const job of this.queue.splice(0)) this.settle(job, busy());
    await this.fail(busy());
  }
}

const preparation = new AsyncLocalStorage<{
  signal: AbortSignal;
  deadline: number;
  inspections: Map<string, Promise<PublicationProjectInspection>>;
}>();
export function inspectPublicationArtifact(
  inspector: ReturnType<typeof acquirePublicationInspector>,
  pin: { project_blob_key: string; dataset_blob_key: string | null },
  contents: string,
  datasetsContents: string | null,
) {
  const current = preparation.getStore();
  if (!current) throw new Error('Publication inspection has no lifetime owner.');
  const key = JSON.stringify([pin.project_blob_key, pin.dataset_blob_key]);
  let task = current.inspections.get(key);
  if (!task) {
    task = inspector.inspect(contents, current.signal, datasetsContents);
    current.inspections.set(key, task);
  }
  return task;
}
export function publicationPreparationBudget() {
  const budget = preparation.getStore();
  if (!budget) throw new Error('Publication preparation has no lifetime owner.');
  budget.signal.throwIfAborted();
  return { ...budget, remainingMs: Math.max(1, budget.deadline - Date.now()) };
}
let preparing = false;
let waiting: { start(): void; cancel(): void } | undefined;
export async function withPublicationPreparation<T>(
  run: (signal: AbortSignal) => Promise<T>,
  parentSignal?: AbortSignal,
): Promise<T> {
  const nested = preparation.getStore();
  if (nested) return run(nested.signal);
  const deadline = Date.now() + 30_000;
  const timeout = AbortSignal.timeout(Math.max(1, deadline - Date.now()));
  const signal = parentSignal ? AbortSignal.any([parentSignal, timeout]) : timeout;
  if (preparing) {
    if (waiting) throw busy();
    await new Promise<void>((resolve, reject) => {
      const ticket = {
        start: () => {
          signal.removeEventListener('abort', ticket.cancel);
          resolve();
        },
        cancel: () => {
          if (waiting === ticket) waiting = undefined;
          signal.removeEventListener('abort', ticket.cancel);
          reject(signal.reason);
        },
      };
      waiting = ticket;
      signal.addEventListener('abort', ticket.cancel, { once: true });
      if (signal.aborted) ticket.cancel();
    });
  } else preparing = true;
  try {
    signal.throwIfAborted();
    return await preparation.run(
      { signal, deadline, inspections: new Map() },
      () => run(signal),
    );
  } finally {
    const next = waiting;
    waiting = undefined;
    if (next) next.start();
    else preparing = false;
  }
}

/** Capture the caller's mutable command before queueing; defer artifact work until admitted. */
export function queuedPublicationCommand<Args extends unknown[], T>(run: (...args: Args) => Promise<T>) {
  return (...args: Args): Promise<T> => {
    if (preparing && waiting) return Promise.reject(busy());
    const captured = capturePublicationCommand(args);
    return withPublicationPreparation(() => run(...captured));
  };
}

/** Copy mutable command containers while retaining immutable, possibly large YAML strings. */
export function capturePublicationCommand<T>(value: T): T {
  const capture = (value: unknown): unknown => {
    if (value === null || typeof value !== 'object') return value;
    if (Array.isArray(value)) return value.map(capture);
    if (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)
      return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, capture(entry)]));
    return structuredClone(value);
  };
  return capture(value) as T;
}

let shared: Inspector | undefined;
let owners = 0;
let predecessor: Promise<unknown> = Promise.resolve();
export function acquirePublicationInspector() {
  shared ??= new Inspector(predecessor);
  const owner = shared;
  owners++;
  let released = false;
  return {
    inspect: (contents: string, signal: AbortSignal, datasetsContents?: string | null) =>
      released ? Promise.reject(busy()) : owner.inspect(contents, signal, datasetsContents),
    async dispose() {
      if (released) return;
      released = true;
      if (--owners === 0) {
        predecessor = owner.dispose();
        shared = undefined;
        await predecessor;
      }
    },
  };
}
