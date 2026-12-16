import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, beforeEach, test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { Pool } from 'pg';
import { getActiveScheduledRunCount } from '../scheduled-runs/activity.js';
import { ScheduledRunService } from '../scheduled-runs/service.js';
import { ScheduledRunStore } from '../scheduled-runs/store.js';
import { createDeferred } from './helpers/managed-backend-harness.js';
import { startManagedTestDatabase } from './helpers/managed-test-database.js';
import { draft, initial } from './helpers/schedule-fixture.js';

let database: Awaited<ReturnType<typeof startManagedTestDatabase>>;
before(async () => {
  database = await startManagedTestDatabase();
});
after(() => database?.close());
beforeEach(async () => {
  await database.pool.query(
    'TRUNCATE rivet_schedules, rivet_schedule_runs, rivet_schedule_requests, rivet_schedule_installation',
  );
});

function createScheduleStore(clock?: () => number) {
  return ScheduledRunStore.postgres(new Pool(database.config), clock);
}

async function waitForIdle(service: ScheduledRunService) {
  const deadline = performance.now() + 5000;
  while (service.activeCount) {
    assert.ok(performance.now() < deadline, 'Scheduled work did not settle');
    await delay(5);
  }
}

test(
  'scoped workers partition recurrence and claims before acceptance without starving other scopes',
  { timeout: 30_000 },
  async (t) => {
    let now = initial;
    const store = createScheduleStore(() => now);
    const competitor = createScheduleStore(() => now);
    t.after(async () => {
      await Promise.all([store.close(), competitor.close()]);
    });
    const latest = await store.save(draft({ version: 'latest', enabled: true }));
    const published = await store.save(draft({ version: 'published', enabled: true }));
    now = Math.max(latest.nextAt!, published.nextAt!);
    const claims = await Promise.all([
      store.tick('runtime', 1, 'published'),
      competitor.tick('replica', 1, 'published'),
    ]);
    assert.equal(claims.filter(Boolean).length, 1);
    const job = claims.find(Boolean)!;
    assert.equal(job.draft.version, 'published');
    assert.equal((await store.list()).schedules.find((s) => s.id === latest.id)?.nextAt, latest.nextAt);
    const dev = await store.tick('developer', 1, 'latest');
    assert.equal(dev?.draft.version, 'latest');
    assert.equal(await store.accept(job.occurrence.id, claims[0] ? 'runtime' : 'replica', { graphId: 'g' }), true);
    assert.equal(await store.tick('runtime-2', 1, 'published'), undefined);
    now += 60_001;
    await competitor.tick('runtime-2', 0, 'published');
    assert.equal((await store.list()).history.find((run) => run.id === job.occurrence.id)?.status, 'interrupted');
  },
);

test(
  'schedule admission reserves before claiming and holds its permit through durable outcome',
  { timeout: 30_000 },
  async (t) => {
    const store = createScheduleStore(() => initial);
    let capacity = false,
      released = 0;
    const gate = createDeferred<void>();
    const other = await store.save(draft({ enabled: false, version: 'latest' }));
    const otherOccurrence = await store.runNow(other.id, other.revision);
    const schedule = await store.save(draft({ enabled: false, version: 'published' }));
    const occurrence = await store.runNow(schedule.id, schedule.revision);
    const execution = {
      async run() {
        throw new Error('The scheduler does not invoke graphs itself.');
      },
      dispose() {},
    };
    const service = new ScheduledRunService(
      store,
      async (job, owner, _signal, reservedExecution) => {
        assert.equal(job.draft.version, 'published');
        assert.equal(reservedExecution, execution);
        assert.equal(await store.accept(job.occurrence.id, owner, { graphId: 'g' }), true);
        await gate.promise;
        return { status: 'succeeded' };
      },
      () => true,
      1,
      {
        scope: 'all',
        acquirePermit: () =>
          capacity
            ? {
                scope: 'published',
                execution,
                release() {
                  released++;
                },
              }
            : undefined,
      },
    );
    t.after(async () => {
      gate.resolve();
      await service.stop(1000);
    });
    await service.tick();
    assert.ok((await store.list()).history.every((run) => run.status === 'queued'));
    capacity = true;
    await service.tick();
    assert.equal(released, 0);
    gate.resolve();
    await service.drainAcceptedWork();
    assert.equal(released, 1);
    assert.equal((await store.list()).history.find((r) => r.id === occurrence.id)?.status, 'succeeded');
    assert.equal((await store.list()).history.find((r) => r.id === otherOccurrence.id)?.status, 'queued');
  },
);

test(
  'scheduled-run retirement lets accepted work finish without claiming another run or closing its store',
  { timeout: 30_000 },
  async (t) => {
    const store = createScheduleStore(() => initial);
    const gate = createDeferred<void>();
    const accepted = createDeferred<void>();
    let executions = 0;
    let runSignal: AbortSignal | undefined;
    const service = new ScheduledRunService(store, async (job, owner, signal) => {
      executions++;
      runSignal = signal;
      assert.equal(await store.accept(job.occurrence.id, owner, { graphId: 'g' }), true);
      accepted.resolve();
      await gate.promise;
      return { status: 'succeeded' };
    });
    t.after(async () => {
      gate.resolve();
      await service.stop(1000);
    });
    const schedule = await store.save(draft({ enabled: false }));
    await store.runNow(schedule.id, schedule.revision);
    await service.tick();
    await accepted.promise;
    const second = await store.save(draft({ enabled: false, projectId: 'project-b' }));
    const queued = await store.runNow(second.id, second.revision);
    let drained = false;
    const drain = service.drainAcceptedWork().then(() => {
      drained = true;
    });
    service.beginDrain();
    await service.tick();
    assert.equal(executions, 1);
    assert.equal(runSignal?.aborted, false);
    assert.equal(drained, false);
    assert.equal((await store.list()).history.find((r) => r.id === queued.id)?.status, 'queued');
    gate.resolve();
    await drain;
    assert.equal(runSignal?.aborted, false);
    assert.equal(
      (await store.list()).history.some((r) => r.status === 'succeeded'),
      true,
    );
    await service.tick();
    assert.equal(executions, 1);
  },
);

test(
  'scheduled retirement includes a claim acknowledged after the retirement request',
  { timeout: 30_000 },
  async (t) => {
    const store = createScheduleStore(() => initial);
    const claim = store.tick.bind(store);
    const claimGate = createDeferred<void>();
    const runGate = createDeferred<void>();
    store.tick = async (...args) => {
      await claimGate.promise;
      return claim(...args);
    };
    let calls = 0;
    const service = new ScheduledRunService(store, async (job, owner, signal) => {
      calls++;
      assert.equal(signal.aborted, false);
      await store.accept(job.occurrence.id, owner, { graphId: 'g' });
      await runGate.promise;
      assert.equal(signal.aborted, false);
      return { status: 'succeeded' };
    });
    t.after(async () => {
      claimGate.resolve();
      runGate.resolve();
      await service.stop(1000);
    });
    const schedule = await store.save(draft({ enabled: false }));
    await store.runNow(schedule.id, schedule.revision);
    const polling = service.tick();
    let drained = false;
    const drain = service.drainAcceptedWork().then(() => {
      drained = true;
    });
    assert.equal(drained, false);
    claimGate.resolve();
    await polling;
    assert.equal(calls, 1);
    assert.equal(drained, false);
    runGate.resolve();
    await drain;
    assert.equal((await store.list()).history[0]?.status, 'succeeded');
  },
);

test(
  'active runs remain discoverable and queue retirement retains exactly 1,000 terminal entries',
  { timeout: 30_000 },
  async (t) => {
    const store = createScheduleStore(() => initial);
    t.after(() => store.close());
    const schedule = await store.save(draft({ enabled: false }));
    const base = await store.runNow(schedule.id, schedule.revision);
    // Owned rows model a full history and an old catch-up run without thousands
    // of durable API writes or waiting for wall-clock queue/lease deadlines.
    const db = database.pool;
    await db.query('DELETE FROM rivet_schedule_runs');
    await db.query(
      `INSERT INTO rivet_schedule_runs(id, schedule_id, status, scheduled_at, json, draft_json)
     SELECT 'terminal-' || i, $1, 'succeeded', $2::bigint - i,
       ($3::jsonb || jsonb_build_object('id', 'terminal-' || i, 'scheduledAt', $2::bigint - i))::text, $4
     FROM generate_series(0,999) AS i`,
      [
        schedule.id,
        initial,
        JSON.stringify({ ...base, status: 'succeeded', finishedAt: initial }),
        JSON.stringify(schedule),
      ],
    );
    for (const status of ['running', 'claimed', 'queued', 'expired'] as const) {
      const run = {
        ...base,
        id: status,
        status: status === 'expired' ? 'queued' : status,
        scheduledAt: initial - 86400_000,
        queuedAt: status === 'expired' ? initial - 900_001 : initial,
      };
      await db.query(
        `INSERT INTO rivet_schedule_runs
      (id, schedule_id, status, owner, lease_until, scheduled_at, json, draft_json)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [
          run.id,
          status,
          run.status,
          'worker',
          initial + 60_000,
          run.scheduledAt,
          JSON.stringify(run),
          JSON.stringify(schedule),
        ],
      );
    }
    const before = (await store.list()).history;
    assert.equal(before.length, 300);
    assert.deepEqual(
      before
        .slice(0, 2)
        .map((run) => run.id)
        .sort(),
      ['claimed', 'running'],
    );
    assert.ok(before.some((run) => run.id === 'queued'));
    await store.tick('full-worker', 0);
    const counts = await db.query(`SELECT
    COUNT(*) FILTER (WHERE status IN ('queued','claimed','running'))::int AS active,
    COUNT(*) FILTER (WHERE status NOT IN ('queued','claimed','running'))::int AS terminal
    FROM rivet_schedule_runs`);
    assert.deepEqual(counts.rows, [{ active: 3, terminal: 1000 }]);
    const after = (await store.list()).history;
    assert.deepEqual(
      after
        .slice(0, 2)
        .map((run) => run.id)
        .sort(),
      ['claimed', 'running'],
    );
    assert.ok(after.some((run) => run.id === 'queued'));
    // Oldest terminal entry (the expired queue row) is evicted in this tick.
    assert.equal((await db.query("SELECT 1 FROM rivet_schedule_runs WHERE id='expired'")).rowCount, 0);
  },
);

test(
  'request acknowledgements survive restart, completion and deletion without duplicating actions',
  { timeout: 30_000 },
  async (t) => {
    let store = createScheduleStore(() => initial);
    const peer = createScheduleStore(() => initial);
    t.after(async () => {
      await Promise.all([store.close(), peer.close()]);
    });
    const createKey = randomUUID(),
      runKey = randomUUID(),
      retryKey = randomUUID();
    const s = await store.save(draft({ enabled: false }), undefined, 0, createKey);
    assert.equal((await peer.save(draft({ enabled: false }), undefined, 0, createKey)).id, s.id);
    await assert.rejects(
      () => peer.save(draft({ enabled: false, name: 'Different' }), undefined, 0, createKey),
      /different action/,
    );
    const [a, b] = await Promise.all([store.runNow(s.id, s.revision, runKey), peer.runNow(s.id, s.revision, runKey)]);
    assert.equal(a.id, b.id);
    const job = (await store.tick('worker'))!;
    await store.accept(job.occurrence.id, 'worker', { graphId: 'g' });
    assert.equal(await store.finish(job.occurrence.id, 'worker', { status: 'failed' }), true);
    assert.equal(await store.finish(job.occurrence.id, 'worker', { status: 'succeeded' }), false);
    const [retry, duplicate] = await Promise.all([store.retry(a.id, retryKey), peer.retry(a.id, retryKey)]);
    assert.equal(retry.id, duplicate.id);
    assert.equal((await store.list()).history.filter((run) => run.status === 'queued').length, 1);
    await store.cancel(retry.id);
    assert.equal((await store.retry(a.id, retryKey)).id, retry.id);
    await store.delete(s.id, s.revision);
    await store.close();
    store = createScheduleStore(() => initial + 60_000);
    assert.equal((await store.save(draft({ enabled: false }), undefined, 0, createKey)).id, s.id);
    assert.equal((await store.runNow(s.id, s.revision, runKey)).id, a.id);
    assert.equal((await store.list()).schedules.length, 0);
    assert.equal((await store.list()).history.length, 2);
  },
);

test(
  'receipt retention protects active work and capacity rejection rolls back the action',
  { timeout: 30_000 },
  async (t) => {
    let now = initial;
    const store = createScheduleStore(() => now);
    const db = database.pool;
    t.after(async () => {
      await store.close();
    });
    const s = await store.save(draft({ enabled: false }));
    const key = randomUUID();
    const run = await store.runNow(s.id, s.revision, key);
    now += 86400_001;
    await store.save(draft({ enabled: false }), undefined, 0, randomUUID());
    assert.equal((await store.runNow(s.id, s.revision, key)).id, run.id);
    await store.cancel(run.id);
    await store.save(draft({ enabled: false }), undefined, 0, randomUUID());
    assert.equal(await store.acknowledged(key, { kind: 'run', id: s.id, revision: s.revision }), undefined);

    // Populate owned fixture rows directly instead of 10,000 expensive API calls.
    await db.query('DELETE FROM rivet_schedule_requests');
    await db.query(
      `INSERT INTO rivet_schedule_requests
     SELECT 'fixture-' || i, 'fixture', $1, 'fixture', '{}' FROM generate_series(1, 10000) AS i`,
      [now + 86400_000],
    );
    const before = await store.list();
    await assert.rejects(() => store.runNow(s.id, s.revision, randomUUID()), /capacity/);
    assert.deepEqual(await store.list(), before);
    await db.query('DELETE FROM rivet_schedule_requests');
    // Exceed the byte budget after action creation; the transaction must roll it back.
    await db.query(
      "INSERT INTO rivet_schedule_requests VALUES ('fixture-large', 'fixture', $1, 'fixture', repeat('x', 16777216))",
      [now + 86400_000],
    );
    await assert.rejects(() => store.save(draft({ enabled: false }), undefined, 0, randomUUID()), /capacity/);
    assert.deepEqual(await store.list(), before);
    await db.query('DELETE FROM rivet_schedule_requests');
    assert.equal((await store.runNow(s.id, s.revision, randomUUID())).status, 'queued');
  },
);

test(
  'shutdown aborts accepted work but does not close storage beneath late recording cleanup',
  { timeout: 30_000 },
  async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: initial });
    const store = createScheduleStore(() => initial);
    const accepted = createDeferred<AbortSignal>();
    const gate = createDeferred<void>();
    const closed = createDeferred<void>();
    const close = store.close;
    let didClose = false;
    t.mock.method(store, 'close', async () => {
      await close();
      didClose = true;
      closed.resolve();
    });
    const service = new ScheduledRunService(store, async (job, owner, currentSignal) => {
      assert.equal(await store.accept(job.occurrence.id, owner, { graphId: 'g' }), true);
      accepted.resolve(currentSignal);
      await gate.promise;
      return { status: 'interrupted' };
    });
    t.after(async () => {
      gate.resolve();
      if (!didClose) await service.stop(0);
    });
    const s = await store.save(draft({ enabled: false }));
    await store.runNow(s.id, s.revision);
    service.start();
    const signal = await accepted.promise;
    const stop = service.stop(0);
    for (let i = 0; i < 3; i++) {
      await new Promise((resolve) => setImmediate(resolve));
      t.mock.timers.tick(5001);
    }
    await stop;
    assert.equal(signal.aborted, true);
    assert.equal(didClose, false);
    assert.equal((await store.list()).history[0]?.status, 'running');
    gate.resolve();
    await closed.promise;
  },
);

test(
  'durable queue handles CAS, competing claims, overlap, cancellation and worker loss',
  { timeout: 30_000 },
  async (t) => {
    let now = initial;
    const a = createScheduleStore(() => now),
      b = createScheduleStore(() => now);
    t.after(async () => {
      await Promise.all([a.close(), b.close()]);
    });
    const s = await a.save(draft());
    assert.equal(await b.enabledCount(), 1);
    await assert.rejects(() => b.save(draft(), s.id, 0), /another window/);
    now += 60_000;
    const claims = await Promise.all([a.tick('a'), b.tick('b')]);
    assert.equal(claims.filter(Boolean).length, 1);
    const job = claims.find(Boolean)!;
    const owner = claims[0] ? 'a' : 'b';
    assert.equal(await a.accept(job.occurrence.id, owner, { graphId: 'g', revisionKey: 'r1' }), true);
    const duplicate = await b.runNow(s.id, s.revision);
    assert.equal(duplicate.status, 'skipped');
    assert.equal(duplicate.finishedAt, now);
    now += 61_000;
    assert.equal(await a.finish(job.occurrence.id, owner, { status: 'succeeded' }), false);
    const successor = await b.tick('new');
    assert.equal((await a.list()).history.find((r) => r.id === job.occurrence.id)?.status, 'interrupted');
    assert.equal(await a.finish(job.occurrence.id, owner, { status: 'succeeded' }), false);
    assert.equal((await a.list()).history.find((r) => r.id === job.occurrence.id)?.status, 'interrupted');
    if (successor) await a.cancel(successor.occurrence.id);
    const manual = await a.runNow(s.id, s.revision);
    const held = await a.tick('old');
    assert.equal(held?.occurrence.id, manual.id);
    const changed = await b.save(draft({ name: 'Changed' }), s.id, s.revision);
    assert.equal(await a.accept(manual.id, 'old', { graphId: 'g' }), false);
    await a.delete(changed.id, changed.revision);
    assert.equal(await b.enabledCount(), 0);
    await assert.rejects(() => a.retry(job.occurrence.id), /deleted/);
  },
);

test(
  'catch-up capacity deadlines survive restart and expired queues do not block fresh work',
  { timeout: 30_000 },
  async (t) => {
    let now = initial;
    let store = createScheduleStore(() => now);
    t.after(async () => {
      await store.close();
    });
    const catchup = await store.save(
      draft({
        missed: 'latest',
        schedule: { kind: 'once', localTime: '2026-01-01T00:01' },
      }),
    );
    now += 86400_000;
    assert.equal(await store.tick('full', 0), undefined);
    const admitted = (await store.list()).history[0]!;
    assert.equal(await store.enabledCount(), 0); // Consumed once schedules are no longer enabled.
    assert.equal(admitted.scheduleId, catchup.id);
    assert.equal(admitted.status, 'queued');
    assert.equal(admitted.scheduledAt, initial + 60_000);
    assert.equal(admitted.queuedAt, now);
    // Downtime itself does not consume the new capacity window.
    const claim = (await store.tick('worker'))!;
    assert.equal(claim.occurrence.id, admitted.id);
    // Unaccepted worker loss requeues without resetting admission time.
    now += 61_000;
    await store.tick('full', 0);
    for (let i = 0; i < 3; i++) {
      const s = await store.save(draft({ enabled: false }));
      await store.runNow(s.id, s.revision);
    }
    await store.close();
    store = createScheduleStore(() => now);
    now += 900_001;
    const freshSchedule = await store.save(draft({ enabled: false }));
    const fresh = await store.runNow(freshSchedule.id, freshSchedule.revision);
    assert.equal((await store.tick('worker'))?.occurrence.id, fresh.id);
    const history = (await store.list()).history;
    const expired = history.filter((r) => r.id !== fresh.id);
    assert.equal(expired.length, 4);
    assert.ok(expired.every((r) => r.status === 'skipped' && r.finishedAt === now));
    assert.equal(expired.find((r) => r.id === admitted.id)?.queuedAt, admitted.queuedAt);
  },
);

test(
  'busy workers still reconcile due work without claiming beyond their local capacity',
  { timeout: 30_000 },
  async (t) => {
    let now = initial;
    const store = createScheduleStore(() => now);
    const accepted = createDeferred<void>();
    const gate = createDeferred<void>();
    let executions = 0;
    const service = new ScheduledRunService(
      store,
      async (job, owner) => {
        executions++;
        assert.equal(await store.accept(job.occurrence.id, owner, { graphId: 'g' }), true);
        accepted.resolve();
        await gate.promise;
        return { status: 'succeeded' };
      },
      () => true,
      1,
    );
    t.after(async () => {
      gate.resolve();
      await service.stop(0);
    });
    const first = await store.save(draft({ enabled: false }));
    const second = await store.save(draft());
    await store.runNow(first.id, first.revision);
    await service.tick();
    await accepted.promise;
    now += 60_000;
    assert.equal(await store.heartbeat((await store.list()).history[0]!.id, service.owner), true);
    await service.tick();
    let history = (await store.list()).history;
    assert.equal(history.find((r) => r.scheduleId === second.id)?.status, 'queued');
    assert.equal(executions, 1);
    now += 60_000;
    await service.tick();
    history = (await store.list()).history;
    assert.equal(history.filter((r) => r.scheduleId === second.id).length, 2);
    assert.ok(history.some((r) => r.scheduleId === second.id && r.status === 'skipped' && r.finishedAt === now));
    assert.equal(executions, 1);
    const queued = history.find((r) => r.scheduleId === second.id && r.status === 'queued')!;
    now += 900_001;
    const fresh = await store.save(draft({ enabled: false }));
    const waiting = await store.runNow(fresh.id, fresh.revision);
    await service.tick();
    history = (await store.list()).history;
    assert.equal(history.find((r) => r.id === queued.id)?.reason, 'Capacity lateness window exceeded.');
    // The original local execution is still unwinding after its durable lease
    // expired. Reconciliation must not use that apparent SQL vacancy to overlap it.
    assert.equal(history.find((r) => r.id === waiting.id)?.status, 'queued');
    assert.equal(executions, 1);
    gate.resolve();
    await assert.rejects(service.drainAcceptedWork(), /persistence is unconfirmed/);
  },
);

test(
  'a due schedule survives a control restart and runs late once using the database clock',
  { timeout: 30_000 },
  async (t) => {
    let store = createScheduleStore();
    t.after(() => store.close());
    const schedule = await store.save(draft({ schedule: { kind: 'daily', time: '12:00' } }));
    await store.close();
    const { rows } = await database.pool.query(
      `WITH due AS (SELECT (EXTRACT(EPOCH FROM clock_timestamp())*1000)::bigint - 150000 AS at)
     UPDATE rivet_schedules SET next_at=due.at, json=jsonb_set(json::jsonb, '{nextAt}', to_jsonb(due.at))::text
     FROM due WHERE id=$1 RETURNING next_at`,
      [schedule.id],
    );
    store = createScheduleStore();
    const due = await store.tick('replacement');
    assert.equal(due?.occurrence.scheduleId, schedule.id);
    assert.equal(due?.occurrence.scheduledAt, Number(rows[0].next_at));
    assert.equal(await store.tick('other-worker'), undefined);
  },
);

test(
  'downtime skips or catches up only latest; restoration pauses copied schedules',
  { timeout: 30_000 },
  async (t) => {
    let now = initial;
    const store = createScheduleStore(() => now);
    t.after(async () => {
      await store.close();
    });
    await store.bindInstallation('original');
    const skip = await store.save(draft()),
      catchup = await store.save(draft({ missed: 'latest' }));
    now += 10 * 60_000;
    const claim = await store.tick('worker');
    assert.equal(claim?.occurrence.scheduleId, catchup.id);
    assert.equal(claim?.occurrence.scheduledAt, now);
    assert.equal((await store.list()).history.find((r) => r.scheduleId === skip.id)?.status, 'skipped');
    await store.bindInstallation('restored');
    assert.ok((await store.list()).schedules.every((s) => !s.enabled && s.nextAt === null));
    assert.equal(await store.accept(claim!.occurrence.id, 'worker', { graphId: 'g' }), false);
  },
);

test(
  'maintenance fences preparation; execution failure does not retry automatically',
  { timeout: 30_000 },
  async (t) => {
    let allowed = false;
    let activeDuringRun = 0;
    const store = createScheduleStore(() => initial);
    const service = new ScheduledRunService(
      store,
      async (job, owner) => {
        activeDuringRun = getActiveScheduledRunCount();
        assert.ok(await store.accept(job.occurrence.id, owner, { graphId: 'g' }));
        return { status: 'failed', reason: 'Graph failed.' };
      },
      () => allowed,
    );
    t.after(async () => {
      await service.stop(0);
    });
    const s = await store.save(draft({ enabled: false }));
    await store.runNow(s.id, s.revision);
    await service.tick();
    assert.equal((await store.list()).history[0]?.status, 'queued');
    allowed = true;
    await service.tick();
    await waitForIdle(service);
    assert.ok(activeDuringRun > 0);
    const failed = (await store.list()).history[0]!;
    assert.equal(failed.status, 'failed');
    assert.equal(failed.reason, 'Graph failed.');
    await service.tick();
    assert.equal((await store.list()).history.length, 1);
  },
);

test(
  'outcome commit failure cannot relabel successful execution or cause an automatic replay',
  { timeout: 30_000 },
  async (t) => {
    let now = initial,
      executions = 0,
      commits = 0;
    const store = createScheduleStore(() => now);
    const finish = store.finish.bind(store);
    store.finish = async (...args) => {
      if (++commits === 1) throw new Error('Fixture outcome storage failure');
      return finish(...args);
    };
    t.mock.method(console, 'error', () => {});
    const service = new ScheduledRunService(store, async (job, owner) => {
      executions++;
      assert.equal(await store.accept(job.occurrence.id, owner, { graphId: 'g' }), true);
      return { status: 'succeeded' };
    });
    t.after(async () => {
      await service.stop(0);
    });
    const s = await store.save(draft({ enabled: false }));
    await store.runNow(s.id, s.revision);
    await service.tick();
    await waitForIdle(service);
    assert.equal(commits, 1);
    assert.equal((await store.list()).history[0]?.status, 'running');
    now += 61_000;
    await service.tick();
    assert.equal((await store.list()).history[0]?.status, 'interrupted');
    assert.equal(executions, 1);
    await assert.rejects(service.drainAcceptedWork(), /persistence is unconfirmed/);
  },
);

test(
  'scheduled retirement retains the store and activity through an outstanding terminal heartbeat',
  { timeout: 30_000 },
  async (t) => {
    const store = createScheduleStore(() => initial);
    const run = createDeferred<void>();
    const heartbeat = createDeferred<boolean>();
    const persisted = createDeferred<void>();
    const finish = store.finish.bind(store);
    t.mock.method(store, 'finish', async (...args: Parameters<typeof finish>) => {
      const result = await finish(...args);
      persisted.resolve();
      return result;
    });
    const service = new ScheduledRunService(store, async () => {
      await run.promise;
      return { status: 'succeeded' };
    });
    t.mock.method(store, 'heartbeat', () => heartbeat.promise);
    t.mock.timers.enable({ apis: ['setInterval'] });
    try {
      const schedule = await store.save(draft({ enabled: false }));
      await store.runNow(schedule.id, schedule.revision);
      await service.tick();
      t.mock.timers.tick(5000);
      let drained = false;
      const drain = service.drainAcceptedWork().then(() => {
        drained = true;
      });
      run.resolve();
      await persisted.promise;
      assert.equal((await store.list()).history[0]?.status, 'succeeded');
      assert.equal(drained, false);
      assert.equal(service.activeCount, 1);
      heartbeat.resolve(true);
      await drain;
      assert.equal(service.activeCount, 0);
    } finally {
      run.resolve();
      heartbeat.resolve(true);
      await service.stop(0);
    }
  },
);

test(
  'a lost scheduled ownership acknowledgement cannot report a successfully drained owner',
  { timeout: 30_000 },
  async (t) => {
    const store = createScheduleStore(() => initial);
    let executed = 0;
    t.mock.method(store, 'finish', async () => false);
    const service = new ScheduledRunService(store, async () => {
      executed++;
      return { status: 'succeeded' };
    });
    try {
      const schedule = await store.save(draft({ enabled: false }));
      await store.runNow(schedule.id, schedule.revision);
      await service.tick();
      await assert.rejects(service.drainAcceptedWork(), /persistence is unconfirmed/);
      assert.equal(executed, 1);
      assert.equal(service.activeCount, 0);
      assert.equal((await store.list()).history[0]?.status, 'claimed');
    } finally {
      await service.stop(0);
    }
  },
);
