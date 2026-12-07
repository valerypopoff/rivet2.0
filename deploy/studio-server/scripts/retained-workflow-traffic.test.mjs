import assert from 'node:assert/strict';
import test from 'node:test';
import {
  retainedTrafficSchedule,
  startQualificationWorkflowTraffic,
  RETAINED_TRAFFIC_MAX,
} from './lib/retained-workflow-traffic.mjs';
import { startHaWorkflowTraffic } from './lib/ha-workflow-traffic.mjs';
import { CI_RETAINED_MAX_TRAFFIC_SAMPLES } from './lib/ci-retained-validation.mjs';

const operation = { retainedApplication: {}, expiresAt: new Date(7_200_000).toISOString() };
const flush = async () => {
  for (let i = 0; i < 8; i++) await Promise.resolve();
};

test('retained streams cover the approved window within a cumulative execution budget', () => {
  let total = 0;
  for (let phase = 0; phase < 2; phase++) {
    let now = 0;
    const schedule = retainedTrafficSchedule(operation, () => now);
    const at = [];
    while (now < 7_200_000) {
      schedule.admit();
      at.push(now);
      now += schedule.delay();
    }
    assert.equal(at.length, 300);
    assert.equal(at[99], 2475, 'Minimum samples should not add minutes to a fast qualification.');
    assert.ok(at.at(-1) > 7_100_000, 'Sampling must continue near the end of the whole window.');
    assert.throws(() => schedule.admit(), /deadline|budget/);
    total += at.length;
  }
  assert.equal(total, RETAINED_TRAFFIC_MAX);
  assert.equal(total, 600);
  assert.ok(
    CI_RETAINED_MAX_TRAFFIC_SAMPLES - total >= 100,
    'The real-store maximum must reserve room for non-periodic witnesses.',
  );
  assert.throws(() => retainedTrafficSchedule({}, () => 0), /owned retained/);
  assert.throws(() => retainedTrafficSchedule({ ...operation, expiresAt: 'invalid' }), /deadline/);
});

test('the actual retained stream continues near expiry without exceeding its execution budget', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let now = 0,
    calls = 0,
    lastRequest = 0;
  const delays = [];
  t.mock.method(Date, 'now', () => now);
  const schedule = globalThis.setTimeout;
  t.mock.method(globalThis, 'setTimeout', (callback, ms, ...args) => {
    delays.push(ms);
    return schedule(callback, ms, ...args);
  });
  const stream = startQualificationWorkflowTraffic(
    {
      operation,
      async requestWorkflow() {
        calls++;
        lastRequest = now;
        return {};
      },
    },
    'https://fixture.invalid',
  );
  t.after(() => stream.stop());
  await flush();
  while (delays.length) {
    const delay = delays.shift();
    if (now + delay >= 7_200_000) break;
    now += delay;
    t.mock.timers.tick(delay);
    await flush();
  }
  assert.equal(calls, 300);
  assert.ok(lastRequest > 7_100_000);
  await stream.stop();
  assert.deepEqual(stream.report.failures, []);
});

test('the actual qualification entry paces only retained operations and wakes promptly on stop', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let now = 0,
    calls = 0;
  t.mock.method(Date, 'now', () => now);
  const traffic = startQualificationWorkflowTraffic(
    {
      operation,
      async requestWorkflow() {
        calls++;
        return {};
      },
    },
    'https://fixture.invalid',
  );
  t.after(() => traffic.stop());
  await flush();
  for (let i = 1; i < 100; i++) {
    now += 25;
    t.mock.timers.tick(25);
    await flush();
  }
  assert.equal(calls, 100);
  now += 1000;
  t.mock.timers.tick(1000);
  await flush();
  assert.equal(calls, 100, 'A fast server must not keep producing unbounded recordings.');
  await traffic.stop(); // No timer advancement: stop must wake the long pacing sleep.
  assert.equal(traffic.report.samples, 100);
  assert.deepEqual(traffic.report.failures, []);
  assert.equal(traffic.report.probeBudget.maximum, 300);
  let ordinaryCalls = 0;
  const ordinary = startQualificationWorkflowTraffic(
    {
      async requestWorkflow() {
        ordinaryCalls++;
        return {};
      },
    },
    'https://fixture.invalid',
  );
  t.after(() => ordinary.stop());
  await flush();
  t.mock.timers.tick(25);
  await flush();
  assert.equal(ordinaryCalls, 2);
  assert.equal(ordinary.report.probeBudget, undefined);
  await ordinary.stop();
});

test('stopping paced admission waits for the original in-flight request without aborting or replaying it', async () => {
  let release;
  const pending = new Promise((resolve) => {
    release = resolve;
  });
  let calls = 0,
    stopped = false;
  const stream = startHaWorkflowTraffic(
    {
      async requestWorkflow() {
        calls++;
        await pending;
        return {};
      },
    },
    'https://fixture.invalid',
    undefined,
    undefined,
    () => 60_000,
  );
  const closing = stream.stop().then(() => {
    stopped = true;
  });
  await flush();
  assert.equal(stopped, false);
  release();
  await closing;
  assert.equal(calls, 1);
  assert.equal(stream.report.samples, 1);
});

test('expired retained admission sends no request and reports one failed observation', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let now = 0,
    calls = 0;
  t.mock.method(Date, 'now', () => now);
  const stream = startQualificationWorkflowTraffic(
    {
      operation,
      async requestWorkflow() {
        calls++;
        return {};
      },
    },
    'https://fixture.invalid',
  );
  t.after(() => stream.stop());
  await flush();
  now = 7_200_001;
  t.mock.timers.tick(25);
  await flush();
  await stream.stop();
  assert.equal(calls, 1);
  assert.equal(stream.report.failures.length, 1);
  assert.equal(stream.report.samples, 1);
});
