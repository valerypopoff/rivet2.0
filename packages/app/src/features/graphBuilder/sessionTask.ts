// Startup, providers, reads and verification can outlive cancellation. Stop
// waiting immediately, but always observe a late rejection from the abandoned task.
export function waitForGraphBuilderTask<T>(task: PromiseLike<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason);
    if (signal.aborted) abort();
    else signal.addEventListener('abort', abort, { once: true });
    Promise.resolve(task)
      .then(resolve, reject)
      .finally(() => signal.removeEventListener('abort', abort));
  });
}
