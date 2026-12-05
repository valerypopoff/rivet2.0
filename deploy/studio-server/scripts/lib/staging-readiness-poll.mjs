import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';

// Only a pending result repeats. Errors propagate, and a result returned at
// expiry cannot establish readiness, even if its contents are otherwise valid.
export async function pollStagingReadiness(
  check,
  {
    timeoutMs,
    intervalMs,
    timeoutMessage,
    timeoutError = () => Error(timeoutMessage),
    signal,
    now = Date.now,
    monotonic = () => performance.now(),
  },
) {
  assert.ok(Number.isSafeInteger(timeoutMs) && timeoutMs > 0 && Number.isSafeInteger(intervalMs) && intervalMs > 0);
  const elapsedEnd = monotonic() + timeoutMs;
  const wallEnd = now() + timeoutMs;
  const remaining = () => {
    signal?.throwIfAborted();
    const ms = Math.ceil(Math.min(elapsedEnd - monotonic(), wallEnd - now()));
    if (ms <= 0) throw timeoutError();
    return ms;
  };
  for (;;) {
    remaining();
    const result = await check(remaining);
    const ms = remaining();
    if (result) return result;
    try {
      await sleep(Math.min(intervalMs, ms), undefined, { signal });
    } catch (error) {
      // timers/promises wraps the owner's cancellation reason in an AbortError.
      signal?.throwIfAborted();
      throw error;
    }
  }
}
