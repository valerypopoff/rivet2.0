import { encodeExecutionMessage, MAX_EXECUTION_FRAME_BYTES, type ExecutionMessage } from './protocol.js';

/** Outbound buffers remain charged until Node confirms transport completion.
 * This is shared across every pool in one API, including the control pool. */
export class ExecutionMessageBudget {
  #bytes = 0;
  constructor(readonly limit = 2 * MAX_EXECUTION_FRAME_BYTES) {}
  reserve(bytes: number): () => void {
    if (bytes > this.limit - this.#bytes) throw new Error('Execution transport capacity is exhausted.');
    this.#bytes += bytes;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.#bytes -= bytes;
    };
  }
  get bytes() {
    return this.#bytes;
  }
}
const sharedBudget = new ExecutionMessageBudget();
export function getExecutionTransportReservedBytes(): number {
  return sharedBudget.bytes;
}

export class ExecutionMessageSender {
  readonly #pending = new Set<() => void>();
  #closed = false;
  constructor(
    private readonly write: (bytes: Buffer, done: (error: Error | null) => void) => void,
    private readonly fail: (error: Error) => void,
    private readonly budget = sharedBudget,
  ) {}
  send(message: ExecutionMessage): void {
    if (this.#closed) throw new Error('Execution transport is closed.');
    const bytes = encodeExecutionMessage(message);
    const release = this.budget.reserve(bytes.byteLength + 4);
    this.#pending.add(release);
    const done = (error?: Error | null) => {
      if (!this.#pending.delete(release)) return;
      release();
      if (error) this.fail(error);
    };
    try {
      this.write(bytes, done);
    } catch (error) {
      done();
      throw error;
    }
  }
  /** Call only when the process/channel has physically closed. */
  close(): void {
    this.#closed = true;
    for (const release of this.#pending) release();
    this.#pending.clear();
  }
}
