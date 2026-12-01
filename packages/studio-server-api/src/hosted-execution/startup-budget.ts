/** Shared by an API process's pools. Admission is synchronous, so a release
 * cannot race another pool past the physical startup limit. No work is queued
 * here: each pool retains its own bounded, cancellable execution waiters. */
export class ExecutionStartupBudget {
  readonly #listeners = new Set<() => void>();
  #active = 0;
  constructor(readonly limit = 2) {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 4)
      throw new Error('Invalid execution startup concurrency.');
  }
  subscribe(available: () => void): () => void {
    this.#listeners.add(available);
    return () => this.#listeners.delete(available);
  }
  tryAcquire(): (() => void) | undefined {
    if (this.#active >= this.limit) return undefined;
    this.#active++;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.#active--;
      for (const listener of this.#listeners) listener();
    };
  }
}
