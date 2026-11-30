type Turn = { ready(): void; cancel(error: Error): void };
const turns = new Set<Turn>();
let active: Turn | undefined;

function advance() {
  if (active) return;
  active = turns.values().next().value;
  active?.ready();
}

/** Serialize the temporary capture/IPC overlap, as the direct API does on one
 * event loop. Captured graphs still execute concurrently under the same byte
 * budget. A physically lost owner releases its turn during service settlement. */
export function acquireCaptureTurn(): { ready: Promise<void>; cancelWaiting(): void; release(): void } {
  // Every queued handoff already owns a capture. This also bounds malformed
  // internal requests independently of the worker-side RPC count limit.
  if (turns.size >= 256) throw new Error('Recording handoff capacity is exhausted.');
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const ready = new Promise<void>((done, failed) => {
    resolve = done;
    reject = failed;
  });
  const turn = { ready: resolve, cancel: reject };
  turns.add(turn);
  advance();
  const release = () => {
    if (!turns.delete(turn)) return;
    if (active === turn) active = undefined;
    else turn.cancel(new Error('Recording handoff owner closed before its turn.'));
    advance();
  };
  return {
    ready,
    cancelWaiting() {
      if (active !== turn) release();
    },
    release,
  };
}
