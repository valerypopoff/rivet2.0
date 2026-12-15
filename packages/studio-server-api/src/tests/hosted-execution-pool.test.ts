import assert from 'node:assert/strict';
import test from 'node:test';
import {
  HostedExecutionSupervisor,
  EXECUTION_IDLE_GRACE_MS,
  EXECUTION_WORKER_WAIT_MS,
  type ExecutionWorker,
  type SettledExecution,
  type ExecutionWorkerRetirement,
} from '../hosted-execution/supervisor.js';
import { ExecutionStartupBudget } from '../hosted-execution/startup-budget.js';
import { HostedExecutionCapacityError } from '../hosted-execution/capacity-error.js';
import type { ExecutionProcessGuard } from '../hosted-execution/process-guard.js';
import type { ExecutionDefinition, ExecutionInput } from '../hosted-execution/protocol.js';
import type { HostedRunServices } from '../hosted-execution/run-services.js';

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  void promise.catch(() => {});
  return { promise, resolve, reject };
}
const flush = () => new Promise<void>((resolve) => setImmediate(resolve));
const result: SettledExecution = {
  invoked: true,
  status: 'succeeded',
  durationMs: 1,
  createdAt: '2026-12-01T00:00:00Z',
};

class Worker {
  alive = true;
  reserved = false;
  acceptedOperations = 0;
  readonly startup = deferred();
  execution = deferred<SettledExecution>();
  foreground?: Parameters<ExecutionWorker['run']>[3];
  retirementGate?: ReturnType<typeof deferred<void>>;
  #retirement?: Promise<void>;
  #ready = false;
  #retiring = false;
  runs = 0;
  constructor(readonly retired: (worker: Worker, reason: ExecutionWorkerRetirement) => void) {}
  get available() {
    return this.alive && this.#ready && !this.reserved && !this.#retiring;
  }
  get state(): 'warming' | 'ready' | 'busy' | 'retiring' | 'stopped' {
    return !this.alive
      ? 'stopped'
      : this.#retiring
        ? 'retiring'
        : !this.#ready
          ? 'warming'
          : this.reserved
            ? 'busy'
            : 'ready';
  }
  ready() {
    this.#ready = true;
    this.startup.resolve();
  }
  prepare() {
    return this.startup.promise;
  }
  reserve() {
    assert.ok(this.available);
    this.reserved = true;
  }
  release() {
    this.reserved = false;
  }
  async run(...args: Parameters<ExecutionWorker['run']>) {
    this.runs++;
    this.foreground = args[3];
    return this.execution.promise;
  }
  retire(error = new Error('Retired'), reason: ExecutionWorkerRetirement = 'failed') {
    return (this.#retirement ??= (async () => {
      this.#retiring = true;
      this.alive = false;
      await this.retirementGate?.promise;
      this.startup.reject(error);
      this.execution.reject(error);
      this.retired(this, reason);
    })());
  }
  guardLost(error: Error) {
    void this.retire(error);
  }
}
function fixture(size: number, startups?: ExecutionStartupBudget, now = () => Date.now()) {
  const workers: Worker[] = [];
  let guardianFailed!: (error: Error) => void;
  let automatic = true;
  const pool = new HostedExecutionSupervisor(
    { size, startups },
    {
      now,
      launchGuard: (failed) => {
        guardianFailed = failed;
        return { close: async () => {} } as ExecutionProcessGuard;
      },
      launchWorker: (_guard, _heap, retired) => {
        const worker = new Worker(retired);
        workers.push(worker);
        if (automatic) queueMicrotask(() => worker.ready());
        return worker;
      },
    },
  );
  return {
    pool,
    workers,
    manual: () => {
      automatic = false;
    },
    guardianFailed: (error: Error) => guardianFailed(error),
  };
}
const run = (pool: HostedExecutionSupervisor, signal?: AbortSignal) => {
  const outcome = pool.run({} as ExecutionDefinition, {} as ExecutionInput, {} as HostedRunServices, undefined, signal);
  // Teardown may reject active work after an assertion fails. Keep that from
  // masking the original failure; callers still await the unchanged outcome.
  void outcome.catch(() => {});
  return outcome;
};

void test('admission-only polls do not start workers; bursts grow in parallel and idle grace ignores empty polls', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  const { pool, workers, manual } = fixture(4);
  try {
    await pool.prepare();
    assert.equal(pool.stats.workers, 1);
    for (let i = 0; i < 20; i++) pool.reserveLease().dispose();
    assert.equal(workers.length, 1);
    manual();
    const work = Array.from({ length: 4 }, () => run(pool));
    await flush();
    assert.equal(pool.stats.running, 1);
    assert.equal(pool.stats.waiting, 3);
    assert.equal(pool.stats.warming, 2, 'A burst uses both startup permits immediately.');
    assert.throws(() => pool.reserve(), HostedExecutionCapacityError);
    workers[1]!.ready();
    await flush();
    assert.equal(workers.length, 4, 'A ready worker frees startup capacity for the whole burst.');
    workers[2]!.ready();
    workers[3]!.ready();
    await flush();
    assert.equal(pool.stats.running, 4);
    assert.equal(pool.stats.ready, 0);
    pool.checkHealth();
    workers.forEach((worker) => worker.execution.resolve(result));
    await Promise.all(work);
    assert.equal(pool.stats.active, 0);
    t.mock.timers.tick(EXECUTION_IDLE_GRACE_MS - 1);
    await flush();
    assert.equal(pool.stats.workers, 4);
    assert.equal(pool.stats.ready, 4, 'No retirement may begin before the grace period expires.');
    for (let i = 0; i < 20; i++) pool.reserveLease().dispose();
    t.mock.timers.tick(1);
    await flush();
    assert.equal(pool.stats.workers, 1);
    pool.checkHealth();
  } finally {
    await pool.close();
  }
});

void test('real work keeps one spare warm without retaining the rest of a burst', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  const { pool, workers } = fixture(4);
  try {
    await pool.prepare();
    const burst = Array.from({ length: 4 }, () => run(pool));
    await flush();
    workers.forEach((worker) => worker.execution.resolve(result));
    await Promise.all(burst);
    t.mock.timers.tick(EXECUTION_IDLE_GRACE_MS - 1);
    await run(pool);
    t.mock.timers.tick(1);
    await flush();
    assert.equal(pool.stats.ready, 2);
    await run(pool);
    assert.equal(workers.length, 4, 'the next run must not restart the spare');
    t.mock.timers.tick(EXECUTION_IDLE_GRACE_MS);
    await flush();
    assert.equal(pool.stats.workers, 1);
  } finally {
    await pool.close();
  }
});

void test('brief overlap skips a speculative fork, sustained demand gets a spare and waiting work grows immediately', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  const { pool, workers } = fixture(4);
  try {
    await pool.prepare();
    const first = run(pool);
    await flush();
    const brief = run(pool);
    await flush();
    assert.equal(pool.stats.running, 2);
    assert.equal(workers.length, 2);
    workers[1]!.execution.resolve(result);
    await brief;
    t.mock.timers.tick(100);
    await flush();
    assert.equal(workers.length, 2);

    workers[1]!.execution = deferred<SettledExecution>();
    const second = run(pool);
    await flush();
    t.mock.timers.tick(49);
    assert.equal(workers.length, 2);
    t.mock.timers.tick(1);
    await flush();
    assert.equal(pool.stats.ready, 1);

    const third = run(pool);
    await flush();
    assert.equal(workers.length, 3);
    const fourth = run(pool);
    await flush();
    assert.equal(pool.stats.running, 4);
    workers.forEach((worker) => worker.execution.resolve(result));
    await Promise.all([first, second, third, fourth]);
  } finally {
    await pool.close();
  }
});

void test('cold wait cancellation and deadline never invoke work or leak admission', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  const { pool, workers, manual } = fixture(3);
  try {
    await pool.prepare();
    manual();
    const active = run(pool);
    const cancel = new AbortController();
    const cancelled = run(pool, cancel.signal);
    const expired = run(pool);
    await flush();
    cancel.abort(new Error('Client left'));
    assert.equal((await cancelled).invoked, false);
    assert.equal(pool.stats.active, 2);
    assert.equal(pool.stats.waiting, 1);
    t.mock.timers.tick(EXECUTION_WORKER_WAIT_MS - 1);
    await flush();
    assert.equal(pool.stats.waiting, 1, 'The admitted request must keep its full worker-wait deadline.');
    t.mock.timers.tick(1);
    const failure = await expired;
    assert.equal(failure.invoked, false);
    assert.match(failure.failure!.message, /wait deadline/);
    assert.equal(pool.stats.waiting, 0);
    assert.equal(
      workers.reduce((sum, worker) => sum + worker.runs, 0),
      1,
    );
    workers[0]!.execution.resolve(result);
    await active;
    assert.equal(pool.stats.active, 0);
    workers.slice(1).forEach((worker) => worker.ready());
    await flush();
    t.mock.timers.tick(EXECUTION_IDLE_GRACE_MS);
    await flush();
    assert.equal(pool.stats.workers, 1);
  } finally {
    await pool.close();
  }
});

void test('one completed graph admits one replacement without reusing or multiplying its busy worker', async () => {
  const { pool, workers } = fixture(1);
  try {
    await pool.prepare();
    const worker = workers[0]!;
    const firstCapture = worker.execution;
    let releaseAdmission: (() => void) | undefined;
    const first = pool
      .reserve()
      .run({} as ExecutionDefinition, {} as ExecutionInput, {} as HostedRunServices, (_, release) => {
        releaseAdmission = release;
        release?.();
      });
    await flush();
    worker.foreground!({ type: 'foreground', id: 1, graphSettled: true, json: '{}', durationMs: 1 });
    assert.ok(releaseAdmission);
    assert.equal(pool.stats.active, 0);
    assert.equal(pool.stats.leased, 1);
    const replacement = run(pool);
    await flush();
    assert.equal(pool.stats.waiting, 1);
    assert.equal(workers.length, 1);
    assert.equal(worker.runs, 1);
    assert.throws(() => pool.reserve(), HostedExecutionCapacityError);
    worker.execution = deferred<SettledExecution>();
    firstCapture.resolve(result);
    await first;
    await flush();
    releaseAdmission(); // A late cleanup cannot release the replacement.
    assert.equal(pool.stats.active, 1);
    assert.equal(pool.stats.waiting, 0);
    assert.equal(worker.runs, 2);
    worker.execution.resolve(result);
    await replacement;
    assert.equal(pool.stats.active, 0);
  } finally {
    await pool.close();
  }
});

void test('a durable lease keeps the same worker across roots and idle grace cannot reap it', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  const { pool, workers } = fixture(3);
  try {
    await pool.prepare();
    const lease = pool.reserveLease();
    const first = lease.run({} as ExecutionDefinition, {} as ExecutionInput, {} as HostedRunServices, (_, release) =>
      assert.equal(release, undefined),
    );
    await flush();
    workers[0]!.foreground!({ type: 'foreground', id: 1, graphSettled: true, json: '{}', durationMs: 1 });
    workers[0]!.execution.resolve(result);
    await first;
    t.mock.timers.tick(EXECUTION_IDLE_GRACE_MS * 2);
    await flush();
    assert.equal(pool.stats.leased, 1);
    assert.equal(pool.stats.running, 0);
    assert.ok(workers[0]!.alive);
    await lease.run({} as ExecutionDefinition, {} as ExecutionInput, {} as HostedRunServices);
    assert.equal(workers[0]!.runs, 2);
    lease.dispose();
    t.mock.timers.tick(EXECUTION_IDLE_GRACE_MS);
    await flush();
    assert.equal(pool.stats.workers, 1);
  } finally {
    await pool.close();
  }
});

void test('retiring root stays inside the physical bound until tree and service settlement is confirmed', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  const { pool, workers } = fixture(2);
  try {
    await pool.prepare();
    const first = run(pool),
      second = run(pool);
    await flush();
    workers.forEach((worker) => worker.execution.resolve(result));
    await Promise.all([first, second]);
    workers[0]!.retirementGate = deferred();
    t.mock.timers.tick(EXECUTION_IDLE_GRACE_MS);
    await flush();
    assert.equal(pool.stats.retiring, 1);
    assert.equal(pool.stats.workers, 2);
    workers[1]!.execution = deferred<SettledExecution>();
    const next = run(pool),
      waiting = run(pool);
    await flush();
    assert.equal(workers.length, 2, 'No replacement may overlap unconfirmed retirement.');
    assert.equal(pool.stats.waiting, 1);
    workers[0]!.retirementGate.resolve();
    await flush();
    assert.equal(workers.length, 3);
    assert.equal(pool.stats.workers, 2);
    workers[1]!.execution.resolve(result);
    workers[2]!.execution.resolve(result);
    await Promise.all([next, waiting]);
  } finally {
    workers.forEach((worker) => worker.retirementGate?.resolve());
    await pool.close();
  }
});

void test('resizing changes admission without prewarming and preserves older accepted work', async () => {
  const { pool, workers } = fixture(3);
  try {
    await pool.prepare();
    await pool.resize(5);
    assert.equal(workers.length, 1);
    const older = [pool.reserveLease(), pool.reserveLease(), pool.reserveLease()];
    await pool.resize(1);
    assert.throws(() => pool.reserveLease(), HostedExecutionCapacityError);
    const work = older.map((lease) =>
      lease.run({} as ExecutionDefinition, {} as ExecutionInput, {} as HostedRunServices),
    );
    await flush();
    assert.equal(pool.stats.running, 3);
    workers.forEach((worker) => worker.execution.resolve(result));
    await Promise.all(work);
    older.forEach((lease) => lease.dispose());
    await flush();
    assert.equal(pool.stats.workers, 1);
    assert.equal(pool.stats.target, 1);
  } finally {
    await pool.close();
  }
});

void test('combined pools share a startup budget and final close cancels waiting growth', async () => {
  const budget = new ExecutionStartupBudget(2);
  const a = fixture(4, budget),
    b = fixture(4, budget);
  try {
    await Promise.all([a.pool.prepare(), b.pool.prepare()]);
    a.manual();
    b.manual();
    const work = [a, b].flatMap(({ pool }) => Array.from({ length: 4 }, () => run(pool)));
    const settled = Promise.allSettled(work);
    await flush();
    assert.equal(a.pool.stats.warming + b.pool.stats.warming, 2);
    await Promise.all([a.pool.close(), b.pool.close()]);
    const results = await settled;
    assert.equal(results.filter((value) => value.status === 'rejected').length, 2);
    assert.equal(results.filter((value) => value.status === 'fulfilled' && !value.value.invoked).length, 6);
    assert.equal(a.pool.stats.active + b.pool.stats.active, 0);
    assert.throws(() => a.pool.reserve(), /draining/);
  } finally {
    await Promise.all([a.pool.close(), b.pool.close()]);
  }
});

void test('graceful drain permits admitted cold work and late claims without growing speculative spares', async () => {
  const { pool, workers, manual } = fixture(4);
  try {
    await pool.prepare();
    manual();
    const first = run(pool),
      second = run(pool);
    const claimedLater = pool.reserveLease();
    pool.beginDrain();
    assert.throws(() => pool.reserve(), /draining/);
    const third = claimedLater.run({} as ExecutionDefinition, {} as ExecutionInput, {} as HostedRunServices);
    workers.slice(1).forEach((worker) => worker.ready());
    await flush();
    assert.equal(pool.stats.running, 3);
    assert.equal(workers.length, 3, 'Draining needs no speculative fourth worker.');
    workers.forEach((worker) => worker.execution.resolve(result));
    for (const value of await Promise.all([first, second, third])) assert.equal(value.invoked, true);
    claimedLater.dispose();
    assert.equal(pool.stats.active, 0);
  } finally {
    await pool.close();
  }
});

void test('guardian loss fences active work and wakes cold waiters without releasing an unconfirmed owner', async () => {
  const { pool, workers, manual, guardianFailed } = fixture(3);
  const retirement = deferred();
  try {
    await pool.prepare();
    manual();
    const active = run(pool);
    const waiting = run(pool);
    workers[0]!.retirementGate = retirement;
    await flush();
    assert.equal(pool.stats.running, 1);
    assert.equal(pool.stats.waiting, 1);
    const starts = workers.length;
    guardianFailed(new Error('Guardian lost'));
    const rejected = await waiting;
    assert.equal(rejected.invoked, false);
    assert.match(rejected.failure!.message, /Guardian lost/);
    await flush();
    assert.equal(pool.stats.active, 1, 'Accepted work remains owned until process-tree settlement.');
    assert.equal(pool.stats.workers, 1);
    assert.equal(workers.length, starts, 'A fenced guardian must not launch replacements.');
    assert.throws(() => pool.checkHealth(), /fenced/);
    assert.throws(() => pool.reserve(), /fenced/);
    retirement.resolve();
    await assert.rejects(active, /Guardian lost/);
    assert.equal(pool.stats.active, 0);
  } finally {
    retirement.resolve();
    await pool.close();
  }
});

void test('replacement retry keeps its wake-up when the deadline passes during reconciliation', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let atBoundary = false;
  let reads = 0;
  const { pool, workers } = fixture(1, undefined, () => {
    if (!atBoundary) return 1000;
    return ++reads === 1 ? 1249.9 : 1250.1;
  });
  try {
    await pool.prepare();
    await workers[0]!.retire(new Error('Confirmed worker exit'));
    assert.equal(pool.stats.workers, 0);
    atBoundary = true;
    t.mock.timers.tick(250);
    await flush();
    t.mock.timers.tick(1);
    await flush();
    assert.equal(pool.stats.ready, 1, 'Replacement wake-up was lost at the clock boundary.');
    assert.equal(workers.length, 2);
    t.mock.timers.tick(10_000);
    await flush();
    assert.equal(workers.length, 2, 'A healthy replacement must not start a retry loop.');
  } finally {
    await pool.close();
  }
});

void test('a due replacement blocked by startup capacity sleeps until the permit is released', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const budget = new ExecutionStartupBudget(1);
  let now = 1000;
  let reads = 0;
  const { pool, workers } = fixture(1, budget, () => {
    reads++;
    return now;
  });
  let release: (() => void) | undefined;
  try {
    await pool.prepare();
    await flush();
    release = budget.tryAcquire();
    assert.ok(release);
    await workers[0]!.retire(new Error('Confirmed worker exit'));
    now = 1250;
    t.mock.timers.tick(250);
    await flush();
    assert.equal(pool.stats.workers, 0);
    const waitingReads = reads;
    t.mock.timers.tick(10_000);
    await flush();
    assert.equal(reads, waitingReads, 'Blocked replacement must not poll a zero-delay timer.');
    release();
    await flush();
    assert.equal(pool.stats.ready, 1);
    assert.equal(workers.length, 2);
  } finally {
    release?.();
    await pool.close();
  }
});

void test('pre-dispatch cancellations neither consume nor reset the crash replacement budget', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  const { pool, workers } = fixture(1);
  try {
    await pool.prepare();
    const cancel = async (count: number) => {
      for (let attempt = 0; attempt < count; attempt++) {
        await workers.at(-1)!.retire(new Error('Client cancelled'), 'cancelled-before-dispatch');
        await flush();
        assert.equal(pool.stats.ready, 1, 'An intentional retirement must not consume the crash retry budget.');
        pool.checkHealth();
      }
    };
    await cancel(4);
    for (const backoff of [250, 500, 1000]) {
      await workers.at(-1)!.retire(new Error('Worker crashed'));
      t.mock.timers.tick(backoff - 1);
      await flush();
      assert.equal(pool.stats.workers, 0, 'Cancellations must not reset the existing failure backoff.');
      t.mock.timers.tick(1);
      await flush();
      assert.equal(pool.stats.ready, 1);
      await cancel(1);
    }
    await workers.at(-1)!.retire(new Error('Fourth crash'));
    const starts = workers.length;
    t.mock.timers.tick(10_000);
    await flush();
    assert.equal(workers.length, starts);
    assert.throws(() => pool.checkHealth(), /unavailable/);
  } finally {
    await pool.close();
  }
});

void test('shutdown during startup retains its shared permit until retirement is confirmed', async () => {
  const budget = new ExecutionStartupBudget(1);
  const a = fixture(2, budget),
    b = fixture(2, budget);
  a.manual();
  const preparing = a.pool.prepare();
  const rejected = assert.rejects(preparing, /draining/);
  await flush();
  const worker = a.workers[0]!;
  worker.retirementGate = deferred();
  const closing = a.pool.close();
  const other = b.pool.prepare();
  try {
    await flush();
    assert.equal(b.workers.length, 0);
    assert.equal(a.pool.stats.workers, 1);
    worker.retirementGate.resolve();
    await Promise.all([closing, other, rejected]);
    assert.equal(a.pool.stats.workers, 0);
    assert.equal(b.pool.stats.ready, 1);
  } finally {
    worker.retirementGate.resolve();
    await Promise.all([a.pool.close(), b.pool.close()]);
  }
});

void test('failed idle retirement remains owned and unhealthy until close confirms cleanup', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  const { pool, workers } = fixture(2);
  let original: Worker['retire'] | undefined;
  try {
    await pool.prepare();
    const work = run(pool);
    await flush();
    workers[0]!.execution.resolve(result);
    await work;
    original = workers[0]!.retire;
    workers[0]!.retire = () => Promise.reject(new Error('Unconfirmed process tree'));
    t.mock.timers.tick(EXECUTION_IDLE_GRACE_MS);
    await flush();
    assert.equal(pool.stats.workers, 2);
    assert.equal(pool.stats.retiring, 1);
    assert.throws(() => pool.checkHealth(), /unavailable/);
    t.mock.timers.tick(EXECUTION_IDLE_GRACE_MS);
    assert.equal(workers.length, 2);
  } finally {
    if (original) workers[0]!.retire = original;
    await pool.close();
  }
});

void test('old empty reservations cannot preserve physical capacity or grow spares above a reduced limit', async () => {
  const { pool, workers } = fixture(4);
  const leases: ReturnType<HostedExecutionSupervisor['reserveLease']>[] = [];
  try {
    await pool.prepare();
    const completed = run(pool);
    await flush();
    workers[0]!.execution.resolve(result);
    await completed;
    assert.equal(pool.stats.workers, 2);
    leases.push(...Array.from({ length: 4 }, () => pool.reserveLease()));
    await pool.resize(1);
    assert.equal(pool.stats.workers, 1, 'Empty pre-claim reservations must not retain an extra process.');
    const survivor = workers.find((worker) => worker.alive)!;
    survivor.execution = deferred<SettledExecution>();
    const accepted = leases[0]!.run({} as ExecutionDefinition, {} as ExecutionInput, {} as HostedRunServices);
    await flush();
    assert.equal(pool.stats.workers, 1, 'A spare must respect the new limit even with older admission grants.');
    survivor.execution.resolve(result);
    await accepted;
  } finally {
    leases.forEach((lease) => lease.dispose());
    await pool.close();
  }
});

void test('a failed retained worker can recover after a limit reduction without an idle worker blocking replacement', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  const { pool, workers } = fixture(2);
  let lease: ReturnType<HostedExecutionSupervisor['reserveLease']> | undefined;
  try {
    await pool.prepare();
    lease = pool.reserveLease();
    const first = lease.run({} as ExecutionDefinition, {} as ExecutionInput, {} as HostedRunServices);
    await flush();
    workers[0]!.execution.resolve(result);
    await first;
    await workers[0]!.retire(new Error('Retained worker failed'));
    await pool.resize(1);
    assert.equal(pool.stats.workers, 0, 'The unused worker must retire to make room for the retained lease.');
    t.mock.timers.tick(250);
    await flush();
    assert.equal(workers.length, 3);
    workers[2]!.execution.resolve(result);
    assert.equal(
      (await lease.run({} as ExecutionDefinition, {} as ExecutionInput, {} as HostedRunServices)).status,
      'succeeded',
    );
    assert.equal(pool.stats.workers, 1);
  } finally {
    lease?.dispose();
    await pool.close();
  }
});

void test('final close between assignment and dispatch reports a known uninvoked outcome', async () => {
  const { pool, workers } = fixture(1);
  await pool.prepare();
  const work = run(pool);
  void work.catch(() => {});
  await pool.close();
  assert.equal(workers[0]!.runs, 0);
  const outcome = await work;
  assert.equal(outcome.invoked, false);
  assert.equal(pool.stats.active, 0);
});
