import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';

// Only read observations belong here. A response completed at expiry cannot
// establish readiness or removal, even if its contents are otherwise valid.
export async function pollStagingReadiness(
  check,
  { timeoutMs, intervalMs, timeoutMessage, now = Date.now, monotonic = () => performance.now() },
) {
  assert.ok(Number.isSafeInteger(timeoutMs) && timeoutMs > 0 && Number.isSafeInteger(intervalMs) && intervalMs > 0);
  const elapsedEnd = monotonic() + timeoutMs;
  const wallEnd = now() + timeoutMs;
  const remaining = () => {
    const ms = Math.ceil(Math.min(elapsedEnd - monotonic(), wallEnd - now()));
    if (ms <= 0) throw Error(timeoutMessage);
    return ms;
  };
  for (;;) {
    remaining();
    const result = await check(remaining);
    const ms = remaining();
    if (result) return result;
    await sleep(Math.min(intervalMs, ms));
  }
}
