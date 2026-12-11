import assert from 'node:assert/strict';
import test from 'node:test';
import { inheritedOperatorReadDeadline } from './qualification-capacity-adapter.mjs';
import {
  operatorReadError,
  operatorReadUnsettled,
  operatorReadValue,
  safeReadFailure,
} from './qualification-read-failure.mjs';

test('inherited reads charge startup and both clocks without renewing the allowance', () => {
  let wall = 6500,
    elapsed = 0;
  const env = { RIVET_OPERATOR_READ_BUDGET: JSON.stringify({ version: 1, cutoff: 9000, remainingMs: 4000 }) };
  const d = inheritedOperatorReadDeadline({ env, now: () => wall, monotonic: () => elapsed });
  try {
    assert.equal(d.remaining(), 2500);
    wall = -100000;
    elapsed = 2500;
    assert.throws(() => d.check(), { name: 'DeadlineExpiredError' });
  } finally {
    d.dispose();
  }
  const forward = inheritedOperatorReadDeadline({ env, now: () => 10000, monotonic: () => 0 });
  try {
    assert.throws(() => forward.check(), { name: 'DeadlineExpiredError' });
  } finally {
    forward.dispose();
  }
});

test('missing, malformed and exhausted inherited allowances fail closed', () => {
  for (const value of [
    undefined,
    'PRIVATE',
    '{}',
    JSON.stringify({ version: 2, cutoff: 1000, remainingMs: 10 }),
    JSON.stringify({ version: 1, cutoff: '1000', remainingMs: 10 }),
    JSON.stringify({ version: 1, cutoff: 1000, remainingMs: 0 }),
    JSON.stringify({ version: 1, cutoff: 1000, remainingMs: 300001 }),
  ])
    assert.throws(
      () => inheritedOperatorReadDeadline({ env: { RIVET_OPERATOR_READ_BUDGET: value }, action: 'full-preflight' }),
      (error) => {
        assert.deepEqual(safeReadFailure(error, 'inspection'), {
          phase: 'full-preflight',
          kind: 'Error',
          reason: 'invalid-budget',
        });
        return true;
      },
    );
});

test('the approved caller decoder preserves the bounded error through JSON hops and redacts private fields', () => {
  const failure = {
    phase: 'recovery-application',
    kind: 'DeadlineExpiredError',
    reason: 'deadline-expired',
    request: { method: 'GET', resource: 'configmaps', elapsedMs: 42, secret: 'PRIVATE' },
    secret: 'PRIVATE',
  };
  const reply = JSON.parse(JSON.stringify({ ok: false, failure }));
  assert.throws(
    () => operatorReadValue(reply, 'full-preflight'),
    (error) => {
      assert.equal(error.code, 'OPERATOR_READ_DEADLINE');
      assert.deepEqual(safeReadFailure(error, 'inspection'), {
        phase: 'recovery-application',
        kind: 'DeadlineExpiredError',
        reason: 'deadline-expired',
        request: { method: 'GET', resource: 'configmaps', elapsedMs: 42 },
      });
      assert.ok(!JSON.stringify(safeReadFailure(error, 'inspection')).includes('PRIVATE'));
      return true;
    },
  );
  assert.equal(operatorReadValue({ ok: true, value: 7 }, 'targets'), 7);
  for (const invalid of [undefined, null, [], { ok: 'PRIVATE' }])
    assert.throws(() => operatorReadValue(invalid, 'targets'), { code: 'OPERATOR_READ_RESPONSE' });
});

test('uncertain settlement stays blocking without discarding the first cause or mutating a frozen error', () => {
  const cause = Object.freeze(
    Object.assign(new Error('PRIVATE'), { name: 'AssertionError', admissionPhase: 'target-verification' }),
  );
  const error = operatorReadUnsettled(cause, 'inspection');
  assert.equal(error.code, 'OPERATOR_READ_UNSETTLED');
  assert.equal(error.cause, cause);
  assert.deepEqual(safeReadFailure(error, 'inspection'), {
    phase: 'target-verification',
    kind: 'AssertionError',
    settlement: 'unconfirmed',
  });
  for (const [code, reason] of [
    ['OPERATOR_READ_OUTPUT_LIMIT', 'output-limit'],
    ['OPERATOR_READ_RESPONSE', 'invalid-response'],
    ['OPERATOR_READ_LAUNCH', 'launch-failed'],
    ['OPERATOR_READ_CANCELLED', 'caller-cancelled'],
  ])
    assert.equal(safeReadFailure(operatorReadError(code, 'registry-verification'), 'inspection').reason, reason);
});
