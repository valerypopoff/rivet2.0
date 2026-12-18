// A peer may already have sent a reply or a batch of chunks when the action
// times out or is cancelled. Retain only recent IDs on the original socket.
export class AbandonedStorageSessions {
  readonly #ids = new Set<string>();

  remember(id: string): void {
    this.#ids.add(id);
    if (this.#ids.size > 64) this.#ids.delete(this.#ids.values().next().value!);
  }

  has(id: string): boolean {
    return this.#ids.has(id);
  }
}
