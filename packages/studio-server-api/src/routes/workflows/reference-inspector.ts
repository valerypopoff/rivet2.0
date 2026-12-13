import { Worker } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';
import type { ManagedWorkflowObjectStorageConfig } from './managed/blob-store.js';
import type { ReferenceInspection } from './reference-inspection.js';
import { REFERENCE_RECOVERY_LIMITS as limits } from './reference-recovery-limits.js';

export type ReferenceInspectionResult = { value: ReferenceInspection; storedBytes?: number; decodedBytes?: number };
type WorkerReply = {
  kind: string;
  passId: string;
  revisionId?: string;
  heapBytes?: number;
} & Partial<ReferenceInspectionResult>;
export class ReferenceInspectorUnavailable extends Error {}
export class ReferenceWorkerHeapUnavailable extends ReferenceInspectorUnavailable {}
export class ReferenceInspectionTimeout extends ReferenceInspectorUnavailable {}

/** One pass, one worker, no queue. Every rejected exchange waits for retirement. */
export class ReferenceInspector {
  readonly #worker: Worker;
  readonly #exited: Promise<void>;
  #disposing?: Promise<void>;
  #active = false;
  constructor(
    readonly passId: string,
    worker?: Worker,
  ) {
    this.#worker =
      worker ??
      (import.meta.url.endsWith('.ts')
        ? new Worker("require('tsx/cjs'); require(require('node:worker_threads').workerData.entry)", {
            eval: true,
            workerData: { entry: fileURLToPath(new URL('./reference-inspector-worker.ts', import.meta.url)), passId },
            resourceLimits: { maxOldGenerationSizeMb: 256, maxYoungGenerationSizeMb: 16 },
          })
        : new Worker(new URL('./reference-inspector-worker.js', import.meta.url), {
            workerData: { passId },
            resourceLimits: { maxOldGenerationSizeMb: 256, maxYoungGenerationSizeMb: 16 },
          }));
    this.#worker.on('error', () => {});
    this.#exited = new Promise((resolve) => this.#worker.once('exit', () => resolve()));
  }
  async initialize(storage: ManagedWorkflowObjectStorageConfig, signal: AbortSignal) {
    const deadline = performance.now() + limits.startupMs;
    const ready = await this.#exchange(undefined, 'ready', signal, deadline);
    if (
      typeof ready.heapBytes !== 'number' ||
      !Number.isSafeInteger(ready.heapBytes) ||
      ready.heapBytes <= 0 ||
      ready.heapBytes > limits.heapBytes
    ) {
      await this.dispose();
      throw new ReferenceWorkerHeapUnavailable('Worker memory limit is unavailable');
    }
    await this.#exchange({ kind: 'init', storage }, 'initialized', signal, deadline);
  }
  async inspect(
    input: { projectId: string; revisionId: string; key: string },
    signal: AbortSignal,
  ): Promise<ReferenceInspectionResult> {
    const message = await this.#exchange(
      { kind: 'inspect', ...input },
      'result',
      signal,
      performance.now() + limits.readMs,
      input.revisionId,
    );
    const value = message.value;
    const validSize = (size: number | undefined) =>
      size === undefined || (Number.isSafeInteger(size) && size >= 0 && size <= limits.artifactBytes);
    if (
      !value ||
      !Array.isArray(value.targets) ||
      !Array.isArray(value.issues) ||
      value.targets.length > limits.targetsPerSource ||
      value.targets.some((id) => typeof id !== 'string' || id.length > 256) ||
      value.issues.length > limits.issuesPerSource ||
      typeof value.complete !== 'boolean' ||
      typeof value.truncated !== 'boolean' ||
      (value.canonical !== null &&
        (typeof value.canonical !== 'string' || Buffer.byteLength(value.canonical) > limits.summaryBytes)) ||
      !validSize(message.storedBytes) ||
      !validSize(message.decodedBytes)
    ) {
      await this.dispose();
      throw new ReferenceInspectorUnavailable('Invalid worker result');
    }
    return { value, storedBytes: message.storedBytes, decodedBytes: message.decodedBytes };
  }
  #exchange(
    command: Record<string, unknown> | undefined,
    expected: string,
    signal: AbortSignal,
    deadline: number,
    revisionId?: string,
  ): Promise<WorkerReply> {
    if (this.#disposing || this.#active)
      return Promise.reject(new ReferenceInspectorUnavailable('Worker is unavailable'));
    this.#active = true;
    return new Promise((resolve, reject) => {
      let settled = false;
      let inspecting = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const cleanup = () => {
        settled = true;
        clearTimeout(timer);
        signal.removeEventListener('abort', failed);
        this.#worker.off('message', message);
        this.#worker.off('error', failed);
        this.#worker.off('exit', failed);
        this.#active = false;
      };
      const retire = (error: Error) => {
        if (settled) return;
        cleanup();
        void this.dispose().then(() => reject(signal.aborted ? signal.reason : error));
      };
      const failed = () => retire(new ReferenceInspectorUnavailable('Reference worker did not settle successfully'));
      const timeout = () => retire(new ReferenceInspectionTimeout('Reference inspection exceeded its time limit'));
      const arm = () => {
        clearTimeout(timer);
        const remaining = deadline - performance.now();
        if (remaining <= 0) return timeout();
        timer = setTimeout(timeout, Math.ceil(remaining));
      };
      const message = (reply: WorkerReply) => {
        if (!reply || reply.passId !== this.passId || (revisionId && reply.revisionId !== revisionId)) {
          failed();
          return;
        }
        // After an event-loop stall a queued message can run before the timer.
        if (performance.now() >= deadline || reply.kind === 'timeout') return timeout();
        if (expected === 'result' && reply.kind === 'inspecting' && !inspecting) {
          inspecting = true;
          deadline = performance.now() + limits.inspectMs;
          arm();
          return;
        }
        if (reply.kind !== expected) {
          failed();
          return;
        }
        cleanup();
        resolve(reply);
      };
      this.#worker.on('message', message);
      this.#worker.once('error', failed);
      this.#worker.once('exit', failed);
      signal.addEventListener('abort', failed, { once: true });
      arm();
      if (signal.aborted) failed();
      else if (!settled && command) this.#worker.postMessage({ ...command, passId: this.passId });
    });
  }
  dispose(): Promise<void> {
    return (this.#disposing ??= (async () => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        this.#worker.postMessage({ kind: 'stop', passId: this.passId });
        await Promise.race([
          this.#exited,
          new Promise<void>((resolve) => {
            timer = setTimeout(resolve, 100);
          }),
        ]);
      } catch {
        /* A failed worker still requires confirmed retirement below. */
      } finally {
        clearTimeout(timer);
      }
      try {
        await this.#worker.terminate();
      } catch {
        await this.#exited;
      }
      await this.#exited;
    })());
  }
}
