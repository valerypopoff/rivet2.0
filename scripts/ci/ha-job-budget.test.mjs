import assert from 'node:assert/strict';
import test from 'node:test';
import { haJobRemaining } from './ha-job-budget.mjs';
import { runHaScript } from './ha-scenario-run.mjs';

test('HA steps share a job cutoff, preserve cleanup time and cannot extend it with clock changes', () => {
  const env = { RIVET_HA_JOB_STARTED_MS: '1000', RIVET_HA_JOB_MONOTONIC_MS: '0', RIVET_HA_MODE: 'after-gates' };
  const clock = { now: () => 2000, monotonic: () => 1000 };
  assert.equal(haJobRemaining(env, 'candidate', clock), 60 * 60_000 - 1000);
  assert.equal(haJobRemaining(env, 'cleanup', clock), 75 * 60_000 - 1000);
  assert.equal(haJobRemaining(env, 'candidate', { ...clock, now: () => 1 }), 60 * 60_000 - 1000);
  assert.throws(() => haJobRemaining(env, 'candidate', { now: () => 1, monotonic: () => 60 * 60_000 }), /reserve/);
  assert.ok(haJobRemaining(env, 'cleanup', { now: () => 1, monotonic: () => 60 * 60_000 }) > 0);
  assert.throws(() => haJobRemaining(env, 'cleanup', { now: () => 1, monotonic: () => 75 * 60_000 }), /expired/);
  assert.equal(haJobRemaining({}, 'candidate'), undefined);
  assert.equal(haJobRemaining({ ...env, RIVET_HA_MODE: 'portable' }, 'candidate', clock), 30 * 60000 - 1000);
  assert.equal(haJobRemaining({ ...env, RIVET_HA_RETAINED_PROOF: 'true' }, 'candidate', clock), 52 * 60000 - 1000);
});

test('the real HA shell declines expired work and still admits bounded cleanup', async () => {
  const env = { RIVET_HA_JOB_STARTED_MS: '1000', RIVET_HA_JOB_MONOTONIC_MS: '0', RIVET_HA_MODE: 'after-gates' };
  let commands = 0,
    joined = 0;
  const budgets = [];
  const options = {
    env,
    now: () => 1000,
    monotonic: () => 61 * 60000,
    command: async () => {
      commands++;
    },
    settle: async () => {
      joined++;
    },
    timeout: (ms) => {
      budgets.push(ms);
      return new AbortController().signal;
    },
  };
  await assert.rejects(runHaScript('unused', options), /cleanup reserve/);
  assert.equal(commands, 0);
  await runHaScript('unused', { ...options, env: { ...env, RIVET_HA_PHASE: 'cleanup' } });
  assert.equal(commands, 1);
  assert.equal(joined, 1);
  assert.deepEqual(budgets, [14 * 60000]);
});
