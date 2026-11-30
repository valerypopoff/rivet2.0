import type { Duplex } from 'node:stream';
import { MAX_EXECUTION_FRAME_BYTES } from './protocol.js';

/** Transfer the already encoded frame without wrapping it in another V8
 * serialization. The separate bootstrap IPC channel still owns activation. */
export function writeExecutionFrame(stream: Duplex, bytes: Buffer, done: (error: Error | null) => void): void {
  if (bytes.length === 0 || bytes.length > MAX_EXECUTION_FRAME_BYTES)
    throw new Error('Invalid execution frame length.');
  const header = Buffer.allocUnsafe(4);
  header.writeUInt32BE(bytes.length);
  stream.cork();
  try {
    stream.write(header);
    stream.write(bytes, (error) => done(error ?? null));
  } finally {
    stream.uncork();
  }
}

/** One bounded allocation per frame, including fragmented headers and bodies.
 * Never retain the incoming chunks alongside a second concatenated frame. */
export class ExecutionFrameReader {
  readonly #header = Buffer.allocUnsafe(4);
  #headerBytes = 0;
  #body?: Buffer;
  #bodyBytes = 0;
  #closed = false;
  constructor(
    private readonly stream: Duplex,
    private readonly receive: (bytes: Buffer) => void,
    private readonly fail: (error: Error) => void,
  ) {
    stream.on('data', this.#read);
    stream.on('error', this.#failed);
    stream.on('end', this.#ended);
    stream.on('close', this.#ended);
  }
  readonly #read = (chunk: Buffer) => {
    if (this.#closed) return;
    try {
      if (!Buffer.isBuffer(chunk)) throw new Error('Invalid execution stream chunk.');
      let offset = 0;
      while (offset < chunk.length && !this.#closed) {
        if (!this.#body) {
          const count = Math.min(4 - this.#headerBytes, chunk.length - offset);
          chunk.copy(this.#header, this.#headerBytes, offset, offset + count);
          this.#headerBytes += count;
          offset += count;
          if (this.#headerBytes !== 4) continue;
          const length = this.#header.readUInt32BE();
          if (length === 0 || length > MAX_EXECUTION_FRAME_BYTES) throw new Error('Invalid execution frame length.');
          this.#body = Buffer.allocUnsafe(length);
          this.#bodyBytes = 0;
          this.#headerBytes = 0;
        }
        const count = Math.min(this.#body.length - this.#bodyBytes, chunk.length - offset);
        chunk.copy(this.#body, this.#bodyBytes, offset, offset + count);
        this.#bodyBytes += count;
        offset += count;
        if (this.#bodyBytes === this.#body.length) {
          const complete = this.#body;
          this.#body = undefined;
          this.#bodyBytes = 0;
          this.receive(complete);
        }
      }
    } catch (error) {
      this.#failed(error instanceof Error ? error : new Error('Invalid execution stream.'));
    }
  };
  readonly #failed = (error: Error) => {
    if (this.#closed) return;
    this.close();
    this.fail(error);
  };
  readonly #ended = () => this.#failed(new Error('Execution frame stream closed.'));
  close(): void {
    this.#closed = true;
    this.#body = undefined;
    this.stream.off('data', this.#read);
    // Keep the no-op error listener until the owned stream itself is collected:
    // a late write error after disposal must not become an unhandled event.
    this.stream.off('end', this.#ended);
    this.stream.off('close', this.#ended);
  }
}
