import { randomUUID } from 'node:crypto';
import {
  createDebuggerProcessorProxy,
  decodeDebuggerTransportSentinels,
  type DebuggerProcessor,
  type RivetDebuggerServer,
} from '@valerypopoff/rivet2-node';
import type { ExecutionObserver } from './supervisor.js';
type SendControl = Parameters<ExecutionObserver['ready']>[0];

/** Only display-safe debugger messages cross this boundary. Actual node values
 * and prompt callbacks remain in their execution process. */
export class IsolatedDebugger implements ExecutionObserver {
  readonly debugger = true;
  readonly #proxy: ReturnType<typeof createDebuggerProcessorProxy>;
  readonly #done: Promise<void>;
  #finish!: () => void;
  #closed = false;
  #send?: SendControl;
  readonly processor: DebuggerProcessor;
  constructor(
    private readonly server: Pick<RivetDebuggerServer, 'attach' | 'detach' | 'broadcast'>,
    private readonly cancel: () => void,
  ) {
    this.#done = new Promise((resolve) => {
      this.#finish = resolve;
    });
    const control = (name: Parameters<SendControl>[0], args: unknown[] = []) => {
      if (!this.#closed) this.#send?.(name, args);
    };
    this.#proxy = createDebuggerProcessorProxy({
      id: randomUUID(),
      abort: async () => {
        if (!this.#closed) cancel();
        await this.#done;
      },
      pause: () => control('pause'),
      resume: () => control('resume'),
      userInput: (node, answers) => control('input', [node, answers]),
      preloadNodeData: (node, value) => control('preload', [node, value]),
    });
    this.processor = this.#proxy.processor;
    try {
      server.attach(this.processor);
    } catch (error) {
      this.settled();
      throw error;
    }
  }
  ready(send: Parameters<ExecutionObserver['ready']>[0]): void {
    this.#send = send;
  }
  event(json: string, prompt?: number): void {
    if (this.#closed) return;
    try {
      const value = decodeDebuggerTransportSentinels(JSON.parse(json)) as { message: string; data: unknown };
      if (prompt && value.message === 'userInput' && value.data && typeof value.data === 'object') {
        value.data = {
          ...value.data,
          callback: (answers: unknown) => {
            if (!this.#closed) this.#send?.('input', [prompt, answers]);
          },
        };
      }
      this.server.broadcast(this.processor, value.message, value.data);
    } catch {
      // A failed observer must not replace the workflow's result.
      if (prompt) this.cancel();
    }
  }
  settled(): void {
    if (this.#closed) return;
    this.#closed = true;
    this.#finish();
    void this.#proxy
      .settled()
      .catch(() => {})
      .finally(() => {
        this.server.detach(this.processor);
      })
      .catch(() => {});
  }
}
