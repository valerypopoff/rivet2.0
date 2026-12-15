import { fileURLToPath } from 'node:url';
import { MessageChannel, Worker, type MessagePort } from 'node:worker_threads';
import type { ManagedWorkflowObjectStorageConfig } from './blob-store.js';

export type TracePut = {
  Bucket: string;
  Key: string;
  Body: Uint8Array;
  ContentType: string;
  ContentEncoding?: string;
  IfNoneMatch: '*';
};

export type UploadRequest = { input: TracePut; port: MessagePort };
export type UploadFailure = {
  name: string;
  message: string;
  code?: string;
  $metadata?: { httpStatusCode?: number };
};

// One SDK client per execution store. The recording queue owns admission.
// Bound the additional copies here even for callers outside that queue.
export class RecordingUploads {
  #worker?: Worker;
  readonly #active = new Set<MessagePort>();

  constructor(config: ManagedWorkflowObjectStorageConfig) {
    const storage: ManagedWorkflowObjectStorageConfig = {
      objectStorageBucket: config.objectStorageBucket,
      objectStoragePrefix: config.objectStoragePrefix,
      objectStorageEndpoint: config.objectStorageEndpoint,
      objectStorageRegion: config.objectStorageRegion,
      objectStorageForcePathStyle: config.objectStorageForcePathStyle,
      objectStorageAccessKeyId: config.objectStorageAccessKeyId,
      objectStorageSecretAccessKey: config.objectStorageSecretAccessKey,
    };
    try {
      this.#worker = import.meta.url.endsWith('.ts')
        ? new Worker("require('tsx/cjs'); require(require('node:worker_threads').workerData.entry)", {
            eval: true,
            workerData: { storage, entry: fileURLToPath(new URL('./recording-upload-worker.ts', import.meta.url)) },
          })
        : new Worker(new URL('./recording-upload-worker.js', import.meta.url), { workerData: { storage } });
      this.#worker.once('error', () => this.dispose());
      this.#worker.once('exit', () => this.dispose());
      this.#worker.unref();
    } catch {
      // If the runtime cannot start a worker, retain the ordinary SDK path.
      this.dispose();
    }
  }

  tryPut(input: TracePut, signal: AbortSignal): Promise<void> | undefined {
    const worker = this.#worker;
    if (!worker || this.#active.size >= 4 || input.Body.byteLength > 1024 * 1024) return;
    signal.throwIfAborted();
    // Keep the original allocation intact for manifest verification and retries.
    const Body = Uint8Array.from(input.Body);
    const { port1, port2 } = new MessageChannel();
    this.#active.add(port1);
    const abort = () => port1.close();
    return new Promise<void>((resolve, reject) => {
      signal.addEventListener('abort', abort, { once: true });
      port1.once('message', (failure: UploadFailure | null) => {
        if (failure) reject(Object.assign(new Error(failure.message), failure));
        else resolve();
      });
      // A lost acknowledgement has an unknown outcome. Only the evidence
      // writer can verify the manifest before deciding whether to retry.
      port1.once('close', () => {
        if (this.#active.has(port1))
          reject(
            signal.aborted
              ? signal.reason
              : Object.assign(new Error('Recording upload interrupted.'), { code: 'ECONNRESET' }),
          );
      });
      worker.postMessage({ input: { ...input, Body }, port: port2 } satisfies UploadRequest, [Body.buffer, port2]);
    }).finally(() => {
      signal.removeEventListener('abort', abort);
      this.#active.delete(port1);
      port1.close();
    });
  }

  dispose(): void {
    const worker = this.#worker;
    this.#worker = undefined;
    for (const port of this.#active) port.close();
    void worker?.terminate();
  }
}
