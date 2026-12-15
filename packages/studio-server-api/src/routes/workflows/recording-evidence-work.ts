const pending = new Set<Promise<unknown>>();
const deferred: Array<() => Promise<void>> = [];
const collecting = new Set<() => void>();
// A slow registration must not serialize every other run's metadata behind
// it. Each outcome still awaits its own registration before touching the row.
const MAX_ACTIVE_WRITES = 2;
let active = 0;

export function pendingEvidenceWorkCount(): number {
  return pending.size;
}
function scheduleNext(): void {
  if (active >= MAX_ACTIVE_WRITES) return;
  const next = deferred.shift();
  if (!next) return;
  active++;
  setImmediate(() => {
    void next().finally(() => {
      active--;
      scheduleNext();
    });
  });
}

export function deferEvidenceWork<T>(
  work: () => Promise<T>,
  { after, collectForMs }: { after?: Promise<unknown>; collectForMs?: number } = {},
): Promise<T> {
  const task = new Promise<T>((resolve, reject) => {
    const run = async () => {
      try {
        resolve(await work());
      } catch (error) {
        reject(error);
      }
    };
    const enqueue = () => {
      deferred.push(run);
      scheduleNext();
    };
    if (after) {
      // The owner handles the predecessor's error. Never spend a writer
      // waiting for registration or for an outcome queued on this same pool.
      void after.then(enqueue, enqueue);
      return;
    }
    if (!collectForMs) return enqueue();
    // A collecting batch is drainable, but holds neither metadata writer.
    const start = () => {
      clearTimeout(timer);
      collecting.delete(start);
      enqueue();
    };
    const timer = setTimeout(start, collectForMs);
    collecting.add(start);
  });
  // A dependent write includes its predecessor in the drain barrier. Transfer
  // its reservation, so that one run waiting for registration counts once.
  if (after) pending.delete(after);
  pending.add(task);
  void task.then(
    () => pending.delete(task),
    () => pending.delete(task),
  );
  return task;
}
export async function flushEvidenceWork(): Promise<void> {
  while (pending.size) {
    for (const start of collecting) start();
    await Promise.allSettled([...pending]);
  }
}
