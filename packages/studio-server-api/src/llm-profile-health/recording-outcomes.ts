// A burst of rejected recordings must not fill the database pool with
// notifications. Keep one active write and bound the work waiting behind it.
export const MAX_PENDING_RECORDING_OUTCOMES = 256;
let pending = 0;
let tail = Promise.resolve();

function settled(): void {
  pending--;
}

export function trackLLMProfileHealthRecordingOutcome(write: () => Promise<void>): Promise<void> {
  if (pending >= MAX_PENDING_RECORDING_OUTCOMES)
    return Promise.reject(new Error('Recording notification capacity exhausted.'));
  pending++;
  const outcome = tail.then(write);
  // Propagate failure to the caller but allow the next notification to run.
  tail = outcome.then(settled, settled);
  return outcome;
}

export async function flushLLMProfileHealthRecordingOutcomes(): Promise<void> {
  while (pending) await tail;
}
