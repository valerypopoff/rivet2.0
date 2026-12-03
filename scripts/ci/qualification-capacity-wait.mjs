import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

const minute = 60_000;
const sampleMs = 15_000;
const intervalMs = 30_000;

function utc(value) {
  assert.equal(typeof value, 'string', 'Missing approved UTC time');
  const time = Date.parse(value);
  assert.ok(
    Number.isFinite(time) && new Date(time).toISOString() === value.replace(/(?<=:\d{2})Z$/, '.000Z'),
    'Invalid approved UTC time',
  );
  return time;
}

export function readCapacityPolicy(scope, now = Date.now) {
  if (!Object.hasOwn(scope, 'capacityWait')) return null;
  const { requestSha256, ...approved } = scope;
  assert.equal(
    createHash('sha256').update(JSON.stringify(approved)).digest('hex'),
    requestSha256,
    'Capacity wait scope differs from its approval',
  );
  const value = scope.capacityWait;
  assert.ok(
    value &&
      Object.getPrototypeOf(value) === Object.prototype &&
      Object.keys(value).every((key) => ['approvedAt', 'minimumFree', 'consecutive'].includes(key)),
    'Invalid capacity wait policy',
  );
  const approvedAt = utc(value.approvedAt),
    latestStart = utc(scope.latestTestStart),
    cleanup = utc(scope.cleanupDeadline);
  assert.ok(
    approvedAt <= latestStart && latestStart <= cleanup && now() >= approvedAt,
    'Invalid capacity wait approval window',
  );
  const consecutive = value.consecutive === undefined ? 1 : value.consecutive;
  assert.ok(consecutive === 1 || consecutive === 3, 'Invalid capacity stability requirement');
  const floor = value.minimumFree === undefined ? {} : value.minimumFree;
  assert.ok(
    floor &&
      Object.getPrototypeOf(floor) === Object.prototype &&
      Object.entries(floor).every(([key, n]) => /^[A-Z][A-Z0-9_]*$/.test(key) && Number.isSafeInteger(n) && n >= 0),
    'Invalid minimum free quota',
  );
  const activationBy = Math.min(approvedAt + 10 * minute, latestStart, cleanup);
  return { approvedAt, activationBy, pollBy: activationBy - 90_000, consecutive, floor: { ...floor } };
}

export class DeadlineExpiredError extends Error {
  constructor(label) {
    super(label + ' deadline expired');
    this.name = 'DeadlineExpiredError';
  }
}

// The wall deadline protects approvals across suspend or a forward adjustment. The
// elapsed bound protects an invocation from backward adjustments, including all its children.
export function createDeadline({
  cutoff,
  durationMs,
  now = Date.now,
  monotonic = () => performance.now(),
  origin = { elapsed: monotonic(), wall: now() },
  signal,
  label = 'Operator',
}) {
  function make(bound, name, parent, elapsedCutoff) {
    assert.ok(Number.isFinite(bound) && Number.isFinite(elapsedCutoff), 'Invalid operator deadline');
    const controller = new AbortController();
    const active = parent ? AbortSignal.any([parent, controller.signal]) : controller.signal;
    const remaining = () => Math.max(0, Math.min(bound - now(), elapsedCutoff - monotonic()));
    const expire = () => controller.abort(new DeadlineExpiredError(name));
    let timer;
    function schedule() {
      const ms = remaining();
      if (ms <= 0) expire();
      else timer = setTimeout(schedule, Math.min(2_147_483_647, Math.ceil(ms)));
    }
    if (!active.aborted) {
      active.addEventListener('abort', () => clearTimeout(timer), { once: true });
      schedule();
    }
    const check = () => {
      if (!active.aborted && remaining() <= 0) expire();
      active.throwIfAborted();
    };
    const context = {
      cutoff: bound,
      signal: active,
      check,
      remaining,
      until(end, childLabel) {
        const childBound = Math.min(end, bound);
        // An earlier absolute cutoff also shortens the parent's elapsed budget.
        const childElapsed = Math.min(elapsedCutoff - (bound - childBound), monotonic() + (childBound - now()));
        return make(childBound, childLabel, active, childElapsed);
      },
      within(ms, childLabel) {
        assert.ok(Number.isFinite(ms) && ms >= 0, 'Invalid operator duration');
        const elapsed = monotonic();
        const wall = now();
        const childBound = Math.min(bound, wall + ms);
        // Snapshot the relative allowance once. Translating remaining time to
        // UTC and back across a clock adjustment can lengthen a short read.
        return make(childBound, childLabel, active, Math.min(elapsedCutoff, elapsed + (childBound - wall)));
      },
      async run(fn) {
        check();
        let abort;
        const stopped = new Promise((_, reject) => {
          abort = () => reject(active.reason);
          active.addEventListener('abort', abort, { once: true });
        });
        try {
          // All transports receive the signal. An uncooperative callback cannot
          // hold this caller open; only its owner can settle an external process.
          const value = await Promise.race([
            stopped,
            Promise.resolve().then(() => {
              check();
              return fn(context);
            }),
          ]);
          check();
          return value;
        } finally {
          active.removeEventListener('abort', abort);
        }
      },
      dispose() {
        controller.abort(new Error(name + ' context closed'));
      },
    };
    return context;
  }
  const { elapsed, wall } = origin;
  if (durationMs !== undefined) {
    assert.ok(cutoff === undefined && Number.isFinite(durationMs) && durationMs >= 0, 'Invalid operator duration');
    return make(wall + durationMs, label, signal, elapsed + durationMs);
  }
  return make(cutoff, label, signal, elapsed + (cutoff - wall));
}

// Accept the hosted evaluator's initial rows, never its worst-case planning ceiling.
export function classifyCapacity(report, { floor }) {
  const rows = report?.initialProvisioning?.quotas;
  assert.ok(Array.isArray(rows) && rows.length, 'Missing initial regional quota calculation');
  const metrics = new Set();
  const quotas = rows.map(({ metric, additional, limit, usage }) => {
    assert.ok(
      typeof metric === 'string' && /^[A-Z][A-Z0-9_]*$/.test(metric) && !metrics.has(metric),
      'Invalid initial quota metric',
    );
    assert.ok(
      [additional, limit, usage].every((n) => Number.isFinite(n) && n >= 0),
      'Invalid initial regional quota amounts',
    );
    metrics.add(metric);
    return { metric, required: Math.max(additional, floor[metric] ?? 0), free: limit - usage, limit };
  });
  assert.ok(
    Object.keys(floor).every((metric) => metrics.has(metric)),
    'Approved quota floor does not apply to initial provisioning',
  );
  const status = quotas.some((q) => q.required > q.limit)
    ? 'impossible'
    : quotas.some((q) => q.required > q.free)
      ? 'shortage'
      : 'ready';
  return { status, quotas };
}

export async function readCapacity({ policy, deadline, read }) {
  const sample = deadline.within(sampleMs, 'Regional capacity read');
  try {
    const outcome = classifyCapacity(await sample.run(read), policy);
    sample.check();
    return outcome;
  } catch (error) {
    if (error instanceof DeadlineExpiredError)
      throw new Error('Regional capacity read did not confirm completion before its deadline', { cause: error });
    throw error;
  } finally {
    sample.dispose();
  }
}

export async function waitForCapacity({
  policy,
  deadline,
  read,
  sleep = (ms, signal) => delay(ms, undefined, { signal }),
}) {
  const polls = deadline.until(policy.pollBy, 'Capacity polling');
  let samples = 0,
    streak = 0,
    quotas = [];
  const result = (status) => ({ status, samples, quotas });
  try {
    for (;;) {
      // Distinguish a caller abort from running out of polling time. A timeout
      // inside readCapacity escapes as an error, never as an observed shortage.
      deadline.signal.throwIfAborted();
      if (polls.remaining() <= (policy.consecutive - streak - 1) * intervalMs) return result('expired');
      const sample = await readCapacity({ policy, deadline: polls, read });
      samples++;
      quotas = sample.quotas;
      if (sample.status === 'impossible') return result('impossible');
      streak = sample.status === 'ready' ? streak + 1 : 0;
      if (streak === policy.consecutive) return result('ready');
      if (polls.remaining() <= (policy.consecutive - streak) * intervalMs) return result('expired');
      try {
        await polls.run((ctx) => sleep(intervalMs, ctx.signal));
      } catch (error) {
        if (error instanceof DeadlineExpiredError && !deadline.signal.aborted && polls.remaining() === 0)
          return result('expired');
        throw error;
      }
    }
  } finally {
    polls.dispose();
  }
}
