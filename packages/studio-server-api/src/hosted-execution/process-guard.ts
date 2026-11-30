import { spawn, type ChildProcess } from 'node:child_process';
import { executionNodeArguments } from './launch.js';

type Reply = { id: number; error?: string };
/** Independent of graph event loops. Registration precedes authored code.
 * Group/tree settlement and API-loss behavior require OS qualification. */
export class ExecutionProcessGuard {
  readonly #pending = new Map<number, { resolve(): void; reject(error: Error): void }>();
  #id = 0;
  #failure?: Error;
  #close?: Promise<void>;
  #closing = false;
  readonly #exit: Promise<void>;
  constructor(
    private readonly child: ChildProcess,
    private readonly onFailure: (error: Error) => void,
  ) {
    this.child.on('message', (reply: Reply) => {
      if (!reply || !Number.isSafeInteger(reply.id)) return;
      const pending = this.#pending.get(reply.id);
      if (!pending) return;
      this.#pending.delete(reply.id);
      if (reply.error) pending.reject(new Error(reply.error));
      else pending.resolve();
    });
    this.#exit = new Promise((resolve) =>
      this.child.once('close', () => {
        if (!this.#closing || this.#pending.size)
          this.#fail(new Error('Execution process guardian exited before settlement was acknowledged.'));
        resolve();
      }),
    );
    this.child.on('error', (error) => this.#fail(error));
    this.child.on('disconnect', () => {
      if (!this.#closing) this.#fail(new Error('Execution process guardian disconnected.'));
    });
  }
  #fail(error: Error): void {
    if (this.#failure) return;
    this.#failure = error;
    for (const pending of this.#pending.values()) pending.reject(error);
    this.#pending.clear();
    this.onFailure(error);
  }
  #request(type: 'register' | 'terminate' | 'close', pid?: number): Promise<void> {
    if (this.#failure) return Promise.reject(this.#failure);
    if (this.#closing && type !== 'close') return Promise.reject(new Error('Execution process guardian is closing.'));
    return new Promise((resolve, reject) => {
      const id = ++this.#id;
      const timer = setTimeout(() => {
        this.#fail(new Error('Execution process guardian did not confirm ownership/settlement.'));
      }, 15_000);
      this.#pending.set(id, {
        resolve: () => {
          clearTimeout(timer);
          resolve();
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      });
      try {
        this.child.send({ type, id, pid }, (error) => {
          if (error) this.#fail(error);
        });
      } catch (error) {
        this.#fail(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }
  register(pid: number): Promise<void> {
    if (!Number.isSafeInteger(pid) || pid <= 0) throw new Error('Invalid execution worker PID.');
    return this.#request('register', pid);
  }
  terminate(pid: number): Promise<void> {
    return this.#request('terminate', pid);
  }
  close(): Promise<void> {
    if (this.#close) return this.#close;
    const closing = (async () => {
      if (this.#failure) throw this.#failure;
      this.#closing = true;
      await this.#request('close');
      await this.#exit;
    })();
    this.#close = closing;
    void closing.catch(() => {
      if (this.#close === closing) this.#close = undefined;
    });
    return closing;
  }
}

export function launchExecutionGuard(onFailure: (error: Error) => void): ExecutionProcessGuard {
  return new ExecutionProcessGuard(
    spawn(process.execPath, executionNodeArguments('process-guardian'), {
      stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
      windowsHide: true,
    }),
    onFailure,
  );
}
