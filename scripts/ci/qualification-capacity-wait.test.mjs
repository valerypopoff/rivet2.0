import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import {
  classifyCapacity,
  createDeadline,
  DeadlineExpiredError,
  readCapacity,
  readCapacityPolicy,
  waitForCapacity,
} from './qualification-capacity-wait.mjs';

const base = Date.parse('2026-12-03T18:00:00Z');
const iso = (offset) => new Date(base + offset).toISOString();
function signed(scope) {
  return { ...scope, requestSha256: createHash('sha256').update(JSON.stringify(scope)).digest('hex') };
}
function scope(policy = {}) {
  return {
    capacityWait: { approvedAt: iso(0), ...policy },
    latestTestStart: iso(700_000),
    cleanupDeadline: iso(900_000),
  };
}
function report(usage, metric = 'CPUS') {
  return {
    initialProvisioning: { quotas: [{ metric, additional: 8, usage, limit: 100 }] },
    planningUpperBound: { quotas: [{ metric, additional: 164, usage, limit: 100 }] },
  };
}
function clock(policy, external) {
  let elapsed = 0,
    wallAdjustment = 0;
  const deadline = createDeadline({
    cutoff: policy.activationBy,
    now: () => base + elapsed + wallAdjustment,
    monotonic: () => elapsed,
    signal: external?.signal,
    label: 'Activation',
  });
  return {
    deadline,
    advance: (ms) => {
      elapsed += ms;
    },
    adjust: (ms) => {
      wallAdjustment += ms;
    },
    elapsed: () => elapsed,
  };
}

test('approval creates one bounded window and rejects drift, ambiguity and invalid scope options', () => {
  assert.equal(
    readCapacityPolicy({}, () => base),
    null,
  );
  const raw = scope({ minimumFree: { CPUS: 32 }, consecutive: 3 });
  const expected = {
    approvedAt: base,
    pollBy: base + 510_000,
    activationBy: base + 600_000,
    consecutive: 3,
    floor: { CPUS: 32 },
  };
  assert.deepEqual(
    readCapacityPolicy(signed(raw), () => base),
    expected,
  );
  const short = signed({ ...raw, latestTestStart: iso(40_000) });
  assert.equal(readCapacityPolicy(short, () => base).pollBy, base - 50_000);
  assert.throws(
    () => readCapacityPolicy({ ...signed(raw), latestTestStart: iso(800_000) }, () => base),
    /differs from its approval/,
  );
  for (const bad of [
    { ...raw, latestTestStart: iso(1_000_000) },
    scope({ approvedAt: '2026-02-30T18:00:00Z' }),
    scope({ approvedAt: '2026-12-03T19:00:00+01:00' }),
    scope({ approvedAt: iso(1) }),
    scope({ consecutive: 0 }),
    scope({ minimumFree: { CPUS: -1 } }),
    scope({ minimumFree: null }),
    scope({ duration: 999_999_999 }),
    { ...raw, capacityWait: null },
  ])
    assert.throws(() => readCapacityPolicy(signed(bad), () => base));
});

test('initial demand and approved floors use the larger amount, for every applicable metric', () => {
  const calculation = report(68);
  calculation.initialProvisioning.quotas.push({ metric: 'SSD_TOTAL_GB', additional: 168, usage: 1, limit: 169 });
  const policy = { floor: { CPUS: 32, SSD_TOTAL_GB: 20 } };
  assert.deepEqual(classifyCapacity(calculation, policy), {
    status: 'ready',
    quotas: [
      { metric: 'CPUS', required: 32, free: 32, limit: 100 },
      { metric: 'SSD_TOTAL_GB', required: 168, free: 168, limit: 169 },
    ],
  });
  calculation.initialProvisioning.quotas[0].usage++;
  assert.equal(classifyCapacity(calculation, policy).status, 'shortage');
  calculation.initialProvisioning.quotas[1].limit--;
  calculation.initialProvisioning.quotas[1].additional++;
  assert.equal(classifyCapacity(calculation, policy).status, 'impossible');
  assert.throws(() => classifyCapacity(calculation, { floor: { N2_CPUS: 2 } }), /does not apply/);
  for (const bad of [
    report(NaN),
    report(-1),
    { initialProvisioning: { quotas: [] } },
    {
      initialProvisioning: {
        quotas: [...report(1).initialProvisioning.quotas, ...report(2).initialProvisioning.quotas],
      },
    },
  ]) {
    assert.throws(() => classifyCapacity(bad, { floor: {} }));
  }
});

async function pollFixture({ usages, consecutive, floor, latestStart = 700_000, readMs = 0 }) {
  const policy = readCapacityPolicy(
    signed({ ...scope({ consecutive, minimumFree: floor }), latestTestStart: iso(latestStart) }),
    () => base,
  );
  const time = clock(policy),
    starts = [],
    sleeps = [];
  try {
    const result = await waitForCapacity({
      policy,
      deadline: time.deadline,
      read: () => {
        starts.push(time.elapsed());
        time.advance(readMs);
        return report(usages[Math.min(starts.length - 1, usages.length - 1)]);
      },
      sleep: (ms) => {
        sleeps.push(ms);
        time.advance(ms);
      },
    });
    return { ...result, starts, sleeps, elapsed: time.elapsed() };
  } finally {
    time.deadline.dispose();
  }
}

test('healthy capacity incurs no sleep; stability is opt-in and resets on a shortfall', async () => {
  const first = await pollFixture({ usages: [92] });
  assert.equal(first.status, 'ready');
  assert.deepEqual(first.starts, [0]);
  assert.deepEqual(first.sleeps, []);
  const before = await pollFixture({ usages: [96, 94, 92], readMs: 2_500 });
  assert.deepEqual(before.starts, [0, 32_500, 65_000]);
  const stable = await pollFixture({ usages: [92, 92, 93, 92, 92, 92], consecutive: 3 });
  assert.equal(stable.status, 'ready');
  assert.deepEqual(stable.starts, [0, 30_000, 60_000, 90_000, 120_000, 150_000]);
});

test('a permanent shortage, infeasible quota, or window too short to gather evidence cannot loop', async () => {
  const shortage = await pollFixture({ usages: [96] });
  assert.equal(shortage.status, 'expired');
  assert.equal(shortage.samples, 17);
  assert.equal(shortage.elapsed, 480_000);
  assert.deepEqual(shortage.quotas, [{ metric: 'CPUS', required: 8, free: 4, limit: 100 }]);
  const impossible = await pollFixture({ usages: [96], floor: { CPUS: 101 } });
  assert.equal(impossible.status, 'impossible');
  assert.deepEqual(impossible.sleeps, []);
  for (const [latestStart, consecutive] of [
    [90_000, 1],
    [150_000, 3],
  ]) {
    const short = await pollFixture({ usages: [0], latestStart, consecutive });
    assert.equal(short.status, 'expired');
    assert.deepEqual(short.starts, []);
  }
});

test('deadline equality rejects late data even after a backward wall-clock change', async () => {
  const policy = readCapacityPolicy(signed(scope()), () => base),
    t = clock(policy);
  try {
    t.adjust(-3600_000);
    await assert.rejects(
      waitForCapacity({
        policy,
        deadline: t.deadline,
        read: () => {
          t.advance(15_000);
          return report(0);
        },
      }),
      /did not confirm completion/,
    );
    assert.equal(t.deadline.remaining(), 585_000);
    // The wall clock moves ahead before the next sample, then back while
    // its transport is outstanding. Its own 15s bound must still hold.
    t.adjust(3700_000);
    await assert.rejects(
      waitForCapacity({
        policy,
        deadline: t.deadline,
        read: () => {
          t.adjust(-100_000);
          t.advance(15_000);
          return report(0);
        },
      }),
      /did not confirm completion/,
    );
    t.adjust(2 * 3600_000);
    assert.throws(t.deadline.check, /deadline expired/);
  } finally {
    t.deadline.dispose();
  }
});

test('a wall-clock step while arming an I/O deadline cannot enlarge its elapsed allowance', async () => {
  let elapsed = 0,
    beforeClockCorrection = false;
  const now = () => {
    const wall = base + elapsed + (beforeClockCorrection ? 120_000 : 0);
    beforeClockCorrection = false;
    return wall;
  };
  const parent = createDeadline({ cutoff: base + 600_000, now, monotonic: () => elapsed });
  try {
    beforeClockCorrection = true;
    await assert.rejects(
      readCapacity({
        policy: { floor: {} },
        deadline: parent,
        read: () => {
          elapsed += 15_001;
          return report(0);
        },
      }),
      /did not confirm completion/,
    );
    assert.ok(parent.remaining() > 15_000);
  } finally {
    parent.dispose();
  }
  beforeClockCorrection = true;
  const io = createDeadline({ durationMs: 30_000, now, monotonic: () => elapsed });
  try {
    assert.equal(io.remaining(), 30_000);
    elapsed += 30_000;
    assert.throws(io.check, /deadline expired/);
  } finally {
    io.dispose();
  }
  assert.throws(() => createDeadline({ cutoff: base, durationMs: 1 }), /Invalid operator duration/);
});

test('caller cancellation interrupts both a quota read and an outstanding poll delay', async () => {
  for (const stage of ['read', 'sleep']) {
    const external = new AbortController(),
      reason = new Error('operator cancelled');
    const policy = readCapacityPolicy(signed(scope()), () => base),
      t = clock(policy, external);
    let inspected = 0,
      interrupted = 0;
    const hang = (signal) =>
      new Promise((resolve) => {
        signal.addEventListener(
          'abort',
          () => {
            interrupted++;
            resolve(report(0));
          },
          { once: true },
        );
        external.abort(reason);
      });
    try {
      await assert.rejects(
        waitForCapacity({
          policy,
          deadline: t.deadline,
          read: (ctx) => {
            inspected++;
            return stage === 'read' ? hang(ctx.signal) : report(96);
          },
          sleep: (_, signal) => hang(signal),
        }),
        (error) => error === reason,
      );
      assert.equal(inspected, 1);
      assert.equal(interrupted, 1);
    } finally {
      t.deadline.dispose();
    }
  }
});

test('expiry releases the caller and fences a hung callback when it resumes', { timeout: 3000 }, async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: base });
  const deadline = createDeadline({ durationMs: 15_000, monotonic: Date.now });
  const started = Promise.withResolvers();
  const resume = Promise.withResolvers();
  try {
    const stopped = assert.rejects(
      deadline.run((ctx) => {
        const continuation = resume.promise.then(() => ctx.check());
        started.resolve({ continuation });
        return continuation;
      }),
      DeadlineExpiredError,
    );
    const { continuation } = await started.promise;
    t.mock.timers.tick(14_999);
    deadline.check();
    t.mock.timers.tick(1);
    await stopped;
    resume.resolve();
    await assert.rejects(continuation, (error) => error === deadline.signal.reason);
  } finally {
    deadline.dispose();
    resume.resolve();
  }
});
