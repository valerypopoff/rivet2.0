import { spawn, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { serialize, deserialize } from 'node:v8';
import {
  prototypeFailure,
  type PrototypeDefinition,
  type PrototypeEvent,
  type PrototypeRequest,
  type PrototypeResult,
  type WorkerMessage,
} from './protocol.js';

export type ProcessRequest =
  | { kind: 'initialize'; definition: PrototypeDefinition }
  | { kind: 'run'; id: number; request: PrototypeRequest; hold: boolean }
  | { kind: 'release'; id: number }
  | { kind: 'shutdown' };
export type ProcessReply = WorkerMessage | { kind: 'holding'; id: number };
type Active = {
  id: number;
  resolve(result: PrototypeResult): void;
  reject(error: Error): void;
  observe?(event: PrototypeEvent): void;
  held?(): void;
  failure?: Error;
  cleanup(): void;
};

/** One bounded diagnostic child, without a serving queue or automatic replay.
 * Reuse is experimental; this does not certify arbitrary Code cleanup or descendants. */
export class PrototypeProcess {
  readonly #child: ChildProcess;
  readonly #ready: Promise<void>;
  readonly #exited: Promise<void>;
  #active?: Active;
  #nextId = 0;
  #alive = true;
  #closing?: Promise<void>;
  #failure?: Error;
  #rejectReady!: (error: Error) => void;

  constructor(definition: PrototypeDefinition, options: { semiSpaceSizeMb?: number } = {}) {
    const semi = options.semiSpaceSizeMb;
    if (semi !== undefined && (!Number.isSafeInteger(semi) || semi < 1 || semi > 64))
      throw new Error('Prototype process semi-space size must be 1..64 MiB.');
    const data = serialize(definition);
    if (data.byteLength > 8 * 1024 * 1024) throw new Error('Prototype definition exceeds 8 MiB.');
    const snapshot = deserialize(data) as PrototypeDefinition;
    this.#child = spawn(
      process.execPath,
      [
        ...(semi === undefined ? [] : [`--max-semi-space-size=${semi}`]),
        fileURLToPath(new URL('./process-worker.js', import.meta.url)),
      ],
      {
        serialization: 'advanced',
        windowsHide: true,
        stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      },
    );
    let ready!: () => void;
    let failed!: (error: Error) => void;
    this.#ready = new Promise<void>((resolve, reject) => {
      ready = resolve;
      failed = reject;
    });
    this.#rejectReady = failed;
    void this.#ready.catch(() => undefined);
    const startup = setTimeout(() => this.#fail(new Error('Prototype process startup exceeded 30 seconds.')), 30_000);
    this.#exited = new Promise<void>((resolve) => {
      this.#child.once('exit', (code, signal) => {
        clearTimeout(startup);
        this.#alive = false;
        const error = this.#failure ?? new Error(`Prototype process exited (${code ?? signal}); no work was replayed.`);
        failed(error);
        this.#finish(undefined, error);
        resolve();
      });
      this.#child.on('error', (error) => {
        this.#fail(error);
        failed(error);
        // A spawn failure has no process to emit exit.
        if (!this.#child.pid) {
          this.#alive = false;
          clearTimeout(startup);
          resolve();
        }
      });
    });
    this.#child.on('message', (raw: ProcessReply) => {
      if (!raw || typeof raw !== 'object' || this.#closing || this.#failure) return;
      if (raw.kind === 'ready') {
        clearTimeout(startup);
        ready();
        return;
      }
      const active = this.#active;
      if (!active || raw.id !== active.id) return;
      if (raw.kind === 'holding') {
        try {
          active.held?.();
        } catch (error) {
          this.#fail(error instanceof Error ? error : new Error(String(error)));
        }
        return;
      }
      if (raw.kind === 'event') {
        try {
          active.observe?.(raw.event);
        } catch (error) {
          active.failure = error instanceof Error ? error : new Error(String(error));
          active.observe = undefined;
        }
      } else if (raw.kind === 'settled') {
        if (
          !raw.result ||
          !['succeeded', 'failed', 'suspicious'].includes(raw.result.status) ||
          !Number.isFinite(raw.result.durationMs) ||
          raw.result.durationMs < 0
        ) {
          this.#fail(new Error('Malformed process result.'));
          return;
        }
        const result =
          active.failure && !raw.result.failure
            ? { ...raw.result, failure: prototypeFailure(active.failure) }
            : raw.result;
        this.#finish(result);
      } else if (raw.kind === 'fatal') this.#fail(new Error(raw.error?.message ?? 'Malformed process failure.'));
    });
    this.#send({ kind: 'initialize', definition: snapshot });
  }

  get stats() {
    return { workers: this.#alive ? 1 : 0, active: this.#active ? 1 : 0 };
  }
  async prepare(): Promise<void> {
    await this.#ready;
    if (this.#failure) throw this.#failure;
    if (this.#closing || !this.#alive) throw new Error('Prototype process is closed.');
  }

  async run(
    request: PrototypeRequest,
    options: {
      signal?: AbortSignal;
      timeoutMs?: number;
      onEvent?(event: PrototypeEvent): void;
      /** Diagnostic-only child-local barrier, not a transported function. */
      onHeld?(): void;
    } = {},
  ): Promise<PrototypeResult> {
    const timeoutMs = options.timeoutMs ?? 30_000;
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2_147_483_647)
      throw new Error('Invalid prototype process root deadline.');
    if (options.signal?.aborted) throw Object.assign(new Error('Prototype root cancelled.'), { name: 'AbortError' });
    // Fail uncloneable/oversized requests before they can poison the child.
    if (serialize(request).byteLength > 8 * 1024 * 1024) throw new Error('Prototype request exceeds 8 MiB.');
    await this.prepare();
    if (this.#active) throw new Error('Prototype process already has an active root.');
    return new Promise((resolve, reject) => {
      const abort = () => this.#fail(Object.assign(new Error('Prototype root cancelled.'), { name: 'AbortError' }));
      const timer = setTimeout(() => this.#fail(new Error('Prototype process root deadline exceeded.')), timeoutMs);
      this.#active = {
        id: ++this.#nextId,
        resolve,
        reject,
        observe: options.onEvent,
        held: options.onHeld,
        cleanup: () => {
          clearTimeout(timer);
          options.signal?.removeEventListener('abort', abort);
        },
      };
      options.signal?.addEventListener('abort', abort, { once: true });
      if (options.signal?.aborted) abort();
      else this.#send({ kind: 'run', id: this.#active.id, request, hold: !!options.onHeld });
    });
  }

  release(): void {
    if (this.#active && !this.#failure) this.#send({ kind: 'release', id: this.#active.id });
  }

  close(): Promise<void> {
    if (this.#closing) return this.#closing;
    const attempt = (async () => {
      if (!this.#alive) return;
      if (this.#active) this.#fail(new Error('Prototype process closed during execution.'));
      else this.#send({ kind: 'shutdown' });
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          this.#exited,
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => {
              this.#child.kill('SIGKILL');
              reject(new Error('Prototype process exit was not confirmed within five seconds.'));
            }, 5000);
          }),
        ]);
      } finally {
        clearTimeout(timer);
      }
    })();
    this.#closing = attempt;
    void attempt.catch(() => {
      if (this.#closing === attempt) this.#closing = undefined;
    });
    return attempt;
  }

  #send(message: ProcessRequest): void {
    if (!this.#alive) return;
    try {
      this.#child.send(message, (error) => {
        if (error) this.#fail(error);
      });
    } catch (error) {
      this.#fail(error instanceof Error ? error : new Error(String(error)));
    }
  }
  #fail(error: Error): void {
    if (this.#failure) return;
    this.#failure = error;
    this.#rejectReady(error);
    // This is a diagnostic fault path. Only the exit event releases its slot.
    if (this.#alive) this.#child.kill('SIGKILL');
  }
  #finish(result?: PrototypeResult, error?: Error): void {
    const active = this.#active;
    if (!active) return;
    this.#active = undefined;
    active.cleanup();
    if (result) active.resolve(result);
    else active.reject(error ?? new Error('Prototype process failed.'));
  }
}
