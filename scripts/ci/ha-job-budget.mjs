import assert from 'node:assert/strict';

const minute = 60_000;
// Browser closure (5), cluster removal (5), diagnostics upload (5).
export const HA_CLEANUP_RESERVE_MINUTES = 15;
export function haJobRemaining(
  env,
  phase,
  { now = Date.now, monotonic = () => Number(process.hrtime.bigint() / 1_000_000n) } = {},
) {
  if (env.RIVET_HA_JOB_STARTED_MS === undefined) return undefined; // Historical standalone callers retain their own budget.
  const origin = Number(env.RIVET_HA_JOB_STARTED_MS),
    elapsed = Number(env.RIVET_HA_JOB_MONOTONIC_MS);
  const ceiling = { early: 95, 'after-gates': 75, portable: 45 }[env.RIVET_HA_MODE];
  assert.ok(ceiling, 'Unknown CI qualification budget');
  assert.ok(Number.isSafeInteger(origin) && Number.isSafeInteger(elapsed) && origin > 0 && elapsed >= 0);
  // Main also owns a separate actor settlement and proof finalization. The
  // standalone portable job budgets those within its existing 15 minute reserve.
  const reserve = env.RIVET_HA_RETAINED_PROOF === 'true' ? 23 : HA_CLEANUP_RESERVE_MINUTES;
  const duration = (ceiling - (phase === 'cleanup' ? 0 : reserve)) * minute;
  const remaining = Math.min(origin + duration - now(), elapsed + duration - monotonic());
  assert.ok(remaining > 0, phase === 'cleanup' ? 'HA job cleanup budget expired' : 'HA job cleanup reserve reached');
  return Math.ceil(remaining);
}
