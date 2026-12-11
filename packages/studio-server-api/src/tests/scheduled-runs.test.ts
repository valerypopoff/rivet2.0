import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import type { Pool } from 'pg';
import type { ScheduledRunDraft } from '../../../studio-server-shared/scheduled-run-types.js';
import { assertLocalOperationalSchema } from '../local-metadata/operational-schema.js';
import { getActiveScheduledRunCount } from '../scheduled-runs/activity.js';
import { latestOccurrence, nextOccurrence, validateScheduledRun } from '../scheduled-runs/calendar.js';
import { awaitPreparation } from '../scheduled-runs/cancellation.js';
import { ScheduledRunService } from '../scheduled-runs/service.js';
import { ScheduledRunStore } from '../scheduled-runs/store.js';
import { createLegacyScheduleFixture } from './helpers/legacy-schedule-fixture.js';

const initial = Date.parse('2026-01-01T00:00:00Z');

test('scoped workers partition recurrence and claims before acceptance without starving other scopes', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'rivet-schedule-scopes-'));
  let now = initial;
  const store = createLegacyScheduleFixture(path.join(root, 's.sqlite'), () => now);
  t.after(async () => {
    await store.close();
    await fs.rm(root, { recursive: true, force: true });
  });
  const latest = await store.save(draft({ version: 'latest', enabled: true }));
  const published = await store.save(draft({ version: 'published', enabled: true }));
  now = Math.max(latest.nextAt!, published.nextAt!);
  const job = await store.tick('runtime', 1, 'published');
  assert.equal(job?.draft.version, 'published');
  assert.equal((await store.list()).schedules.find((s) => s.id === latest.id)?.nextAt, latest.nextAt);
  const dev = await store.tick('developer', 1, 'latest');
  assert.equal(dev?.draft.version, 'latest');
  assert.equal(await store.accept(job!.occurrence.id, 'runtime', { graphId: 'g' }), true);
  assert.equal(await store.tick('runtime-2', 1, 'published'), undefined);
  now += 60_001;
  await store.tick('runtime-2', 0, 'published');
  assert.equal((await store.list()).history.find((r) => r.id === job!.occurrence.id)?.status, 'interrupted');
});

test('schedule admission reserves before claiming and holds its permit through durable outcome', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'rivet-schedule-permit-'));
  const store = createLegacyScheduleFixture(path.join(root, 's.sqlite'), () => initial);
  let capacity = false,
    released = 0;
  let finish!: () => void;
  const wait = new Promise<void>((r) => {
    finish = r;
  });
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
      await wait;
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
    finish();
    await service.stop(1000);
    await fs.rm(root, { recursive: true, force: true });
  });
  await service.tick();
  assert.equal((await store.list()).history.find((r) => r.id === occurrence.id)?.status, 'queued');
  capacity = true;
  await service.tick();
  assert.equal(released, 0);
  finish();
  await service.drainAcceptedWork();
  assert.equal(released, 1);
  assert.equal((await store.list()).history.find((r) => r.id === occurrence.id)?.status, 'succeeded');
  assert.equal((await store.list()).history.find((r) => r.id === otherOccurrence.id)?.status, 'queued');
});

test('scheduled-run retirement lets accepted work finish without claiming another run or closing its store', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'rivet-schedule-drain-'));
  const store = createLegacyScheduleFixture(path.join(root, 's.sqlite'), () => initial);
  let finish!: () => void;
  const pending = new Promise<void>((resolve) => {
    finish = resolve;
  });
  let executions = 0;
  let runSignal: AbortSignal | undefined;
  const service = new ScheduledRunService(store, async (job, owner, signal) => {
    executions++;
    runSignal = signal;
    assert.equal(await store.accept(job.occurrence.id, owner, { graphId: 'g' }), true);
    await pending;
    return { status: 'succeeded' };
  });
  t.after(async () => {
    finish();
    await service.stop(1000);
    await fs.rm(root, { recursive: true, force: true });
  });
  const schedule = await store.save(draft({ enabled: false }));
  await store.runNow(schedule.id, schedule.revision);
  await service.tick();
  await new Promise((resolve) => setImmediate(resolve));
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
  finish();
  await drain;
  assert.equal(runSignal?.aborted, false);
  assert.equal(
    (await store.list()).history.some((r) => r.status === 'succeeded'),
    true,
  );
  await service.tick();
  assert.equal(executions, 1);
});

test('scheduled retirement includes a claim acknowledged after the retirement request', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'rivet-schedule-claim-drain-'));
  const store = createLegacyScheduleFixture(path.join(root, 's.sqlite'), () => initial);
  const claim = store.tick.bind(store);
  let releaseClaim!: () => void;
  let releaseRun!: () => void;
  const claimGate = new Promise<void>((resolve) => {
    releaseClaim = resolve;
  });
  const runGate = new Promise<void>((resolve) => {
    releaseRun = resolve;
  });
  store.tick = async (...args) => {
    await claimGate;
    return claim(...args);
  };
  let calls = 0;
  const service = new ScheduledRunService(store, async (job, owner, signal) => {
    calls++;
    assert.equal(signal.aborted, false);
    await store.accept(job.occurrence.id, owner, { graphId: 'g' });
    await runGate;
    assert.equal(signal.aborted, false);
    return { status: 'succeeded' };
  });
  t.after(async () => {
    releaseClaim();
    releaseRun();
    await service.stop(1000);
    await fs.rm(root, { recursive: true, force: true });
  });
  const schedule = await store.save(draft({ enabled: false }));
  await store.runNow(schedule.id, schedule.revision);
  const polling = service.tick();
  let drained = false;
  const drain = service.drainAcceptedWork().then(() => {
    drained = true;
  });
  assert.equal(drained, false);
  releaseClaim();
  await polling;
  assert.equal(calls, 1);
  assert.equal(drained, false);
  releaseRun();
  await drain;
  assert.equal((await store.list()).history[0]?.status, 'succeeded');
});
test('the original three-table scheduler upgrades atomically without changing its schedules, history or binding', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'rivet-schedule-schema-'));
  const file = path.join(root, 's.sqlite');
  let store = createLegacyScheduleFixture(file, () => initial);
  t.after(async () => {
    await store.close();
    await fs.rm(root, { recursive: true, force: true });
  });
  await store.bindInstallation('original');
  const schedule = await store.save(draft({ enabled: false }));
  await store.runNow(schedule.id, schedule.revision);
  const before = await store.list();
  await store.close();
  const legacy = new DatabaseSync(file);
  legacy.exec('DROP TABLE rivet_schedule_requests; PRAGMA user_version=0');
  legacy.close();
  const frozen = new DatabaseSync(file, { readOnly: true });
  assertLocalOperationalSchema(frozen, 'schedules');
  assert.equal(frozen.prepare('PRAGMA user_version').get()!.user_version, 0);
  assert.equal(frozen.prepare("SELECT name FROM sqlite_master WHERE name='rivet_schedule_requests'").get(), undefined);
  frozen.close();

  const exec = DatabaseSync.prototype.exec;
  const failure = t.mock.method(DatabaseSync.prototype, 'exec', function (this: DatabaseSync, sql: string) {
    exec.call(this, sql);
    if (sql.includes('PRAGMA user_version=1')) throw new Error('Interrupted before schema commit');
  });
  assert.throws(() => createLegacyScheduleFixture(file), /Interrupted before schema commit/);
  failure.mock.restore();
  const rolledBack = new DatabaseSync(file, { readOnly: true });
  assert.equal(rolledBack.prepare('PRAGMA user_version').get()!.user_version, 0);
  assert.equal(
    rolledBack.prepare("SELECT name FROM sqlite_master WHERE name='rivet_schedule_requests'").get(),
    undefined,
  );
  rolledBack.close();

  store = createLegacyScheduleFixture(file, () => initial);
  await store.bindInstallation('original');
  assert.deepEqual(await store.list(), before);
  await store.close();
  const upgraded = new DatabaseSync(file);
  assert.equal(upgraded.prepare('PRAGMA user_version').get()!.user_version, 1);
  assert.equal(upgraded.prepare('SELECT COUNT(*) AS count FROM rivet_schedule_requests').get()!.count, 0);
  upgraded.exec('DROP TABLE rivet_schedule_requests');
  upgraded.close();
  assert.throws(() => createLegacyScheduleFixture(file), /missing tables/);
});

test('unmarked current scheduler databases retain receipts; unknown or incomplete schemas never receive DDL', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'rivet-schedule-schema-'));
  const file = path.join(root, 's.sqlite');
  let store = createLegacyScheduleFixture(file, () => initial);
  t.after(async () => {
    await store.close();
    await fs.rm(root, { recursive: true, force: true });
  });
  const key = randomUUID();
  const saved = await store.save(draft({ enabled: false }), undefined, 0, key);
  await store.close();
  const unmarked = new DatabaseSync(file);
  unmarked.exec('PRAGMA user_version=0');
  unmarked.close();
  store = createLegacyScheduleFixture(file, () => initial);
  assert.equal((await store.save(draft({ enabled: false }), undefined, 0, key)).id, saved.id);
  await store.close();

  for (const [name, damage, expected] of [
    ['future', 'PRAGMA user_version=2', /unsupported schema version/],
    [
      'unrelated',
      'PRAGMA user_version=0; DROP TABLE rivet_schedule_requests; CREATE TABLE unrelated(id TEXT)',
      /missing tables/,
    ],
    [
      'missing',
      'PRAGMA user_version=0; DROP TABLE rivet_schedule_requests; DROP TABLE rivet_schedule_runs',
      /missing tables/,
    ],
    [
      'columns',
      'PRAGMA user_version=0; DROP TABLE rivet_schedule_requests; ALTER TABLE rivet_schedule_runs RENAME COLUMN draft_json TO obsolete',
      /incomplete schema/,
    ],
  ] as const) {
    const damaged = path.join(root, `${name}.sqlite`);
    await fs.copyFile(file, damaged);
    const database = new DatabaseSync(damaged);
    database.exec(damage);
    const schema = database.prepare('SELECT name,sql FROM sqlite_master ORDER BY name').all();
    const version = database.prepare('PRAGMA user_version').get();
    database.close();
    assert.throws(() => createLegacyScheduleFixture(damaged), expected);
    const unchanged = new DatabaseSync(damaged, { readOnly: true });
    assert.deepEqual(unchanged.prepare('SELECT name,sql FROM sqlite_master ORDER BY name').all(), schema);
    assert.deepEqual(unchanged.prepare('PRAGMA user_version').get(), version);
    unchanged.close();
  }
});

test('PostgreSQL rollback failure preserves the original error and discards the uncertain connection', async () => {
  const primary = new Error('Lock failed'),
    secondary = new Error('Rollback failed');
  let discarded = false;
  const client = {
    query: async (sql: string) => {
      if (sql === 'ROLLBACK') throw secondary;
      if (sql.includes('pg_advisory')) throw primary;
      return { rows: [] };
    },
    release: (destroy: boolean) => {
      discarded = destroy;
    },
  };
  const pool = { connect: async () => client, end: async () => {} } as unknown as Pool;
  const store = ScheduledRunStore.postgres(pool);
  await assert.rejects(
    () => store.list(),
    (error) => error === primary,
  );
  assert.equal(discarded, true);
  await store.close();
});
const draft = (overrides: Partial<ScheduledRunDraft> = {}): ScheduledRunDraft => ({
  name: 'Daily work',
  description: '',
  projectId: 'project-a',
  version: 'latest',
  enabled: true,
  timeZone: 'UTC',
  schedule: { kind: 'interval', minutes: 1, anchor: new Date(initial + 60_000).toISOString() },
  record: true,
  timeoutMinutes: 5,
  missed: 'skip',
  ...overrides,
});

test('active runs remain discoverable and queue retirement retains exactly 1,000 terminal entries', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'rivet-schedule-history-'));
  const file = path.join(root, 's.sqlite');
  const store = createLegacyScheduleFixture(file, () => initial);
  t.after(async () => {
    await store.close();
    await fs.rm(root, { recursive: true, force: true });
  });
  const schedule = await store.save(draft({ enabled: false }));
  const base = await store.runNow(schedule.id, schedule.revision);
  // Owned rows model a full history and an old catch-up run without thousands
  // of durable API writes or waiting for wall-clock queue/lease deadlines.
  const db = new DatabaseSync(file);
  try {
    db.exec('BEGIN IMMEDIATE; DELETE FROM rivet_schedule_runs');
    const insert = db.prepare(
      'INSERT INTO rivet_schedule_runs(id,schedule_id,status,owner,lease_until,scheduled_at,json,draft_json) VALUES(?,?,?,?,?,?,?,?)',
    );
    for (let index = 0; index < 1000; index++) {
      const run = {
        ...base,
        id: `terminal-${index}`,
        status: 'succeeded',
        scheduledAt: initial - index,
        finishedAt: initial,
      };
      insert.run(
        run.id,
        schedule.id,
        run.status,
        null,
        null,
        run.scheduledAt,
        JSON.stringify(run),
        JSON.stringify(schedule),
      );
    }
    for (const status of ['running', 'claimed', 'queued', 'expired'] as const) {
      const run = {
        ...base,
        id: status,
        status: status === 'expired' ? 'queued' : status,
        scheduledAt: initial - 86400_000,
        queuedAt: status === 'expired' ? initial - 900_001 : initial,
      };
      insert.run(
        run.id,
        status,
        run.status,
        'worker',
        initial + 60_000,
        run.scheduledAt,
        JSON.stringify(run),
        JSON.stringify(schedule),
      );
    }
    db.exec('COMMIT');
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
    assert.equal(
      db
        .prepare("SELECT COUNT(*) AS count FROM rivet_schedule_runs WHERE status NOT IN ('queued','claimed','running')")
        .get()!.count,
      1000,
    );
    assert.equal(
      db
        .prepare("SELECT COUNT(*) AS count FROM rivet_schedule_runs WHERE status IN ('queued','claimed','running')")
        .get()!.count,
      3,
    );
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
    assert.equal(db.prepare('SELECT id FROM rivet_schedule_runs WHERE id=?').get('expired'), undefined);
  } finally {
    db.close();
  }
});

test('calendar preserves elapsed intervals and defines DST, month and once boundaries', () => {
  assert.equal(
    nextOccurrence({ kind: 'interval', minutes: 1, anchor: new Date(initial).toISOString() }, 'UTC', initial + 61_000),
    initial + 120_000,
  );
  assert.equal(
    nextOccurrence({ kind: 'daily', time: '02:30' }, 'America/New_York', Date.parse('2026-03-08T00:00:00Z')),
    Date.parse('2026-03-09T06:30:00Z'),
  );
  assert.equal(
    nextOccurrence({ kind: 'daily', time: '01:30' }, 'America/New_York', Date.parse('2026-11-01T05:30:00Z')),
    Date.parse('2026-11-02T06:30:00Z'),
  );
  assert.equal(
    nextOccurrence({ kind: 'monthly', day: 31, time: '10:00' }, 'UTC', Date.parse('2026-02-01T00:00:00Z')),
    Date.parse('2026-03-31T10:00:00Z'),
  );
  assert.equal(
    nextOccurrence({ kind: 'monthly', day: 'last', time: '10:00' }, 'UTC', Date.parse('2028-02-01T00:00:00Z')),
    Date.parse('2028-02-29T10:00:00Z'),
  );
  for (const localTime of ['2026-02-30T10:00', '2026-13-01T10:00', '2026-01-01T25:00'])
    assert.throws(() => nextOccurrence({ kind: 'once', localTime }, 'UTC', initial));
  for (const localTime of ['2026-03-08T02:30', '2026-11-01T01:30'])
    assert.throws(() => nextOccurrence({ kind: 'once', localTime }, 'America/New_York', initial));
  assert.equal(
    latestOccurrence({ kind: 'daily', time: '10:00' }, 'UTC', Date.parse('2036-05-02T12:00:00Z')),
    Date.parse('2036-05-02T10:00:00Z'),
  );
  assert.equal(
    validateScheduledRun(draft({ input: {} }), initial).input &&
      Object.keys(validateScheduledRun(draft({ input: {} }), initial).input!).length,
    0,
  );
  assert.equal(validateScheduledRun(draft(), initial).input, undefined);
  for (const anchor of ['2026-02-30T10:00:00Z', '2026-01-01T24:00:00Z'])
    assert.throws(() => validateScheduledRun(draft({ schedule: { kind: 'interval', minutes: 1, anchor } }), initial));
  assert.throws(() => validateScheduledRun(draft({ input: [] as never }), initial));
  for (const value of [NaN, Infinity, undefined, 1n])
    assert.throws(() => validateScheduledRun(draft({ input: { value } as never }), initial), /JSON values/);
  assert.throws(() => validateScheduledRun(draft({ timeZone: 'not-a-zone' }), initial));
  assert.throws(
    () =>
      validateScheduledRun(draft({ schedule: { kind: 'interval', minutes: 60, anchor: '2026-01-01T10:00' } }), initial),
    /UTC offset/,
  );
  assert.deepEqual(
    validateScheduledRun(draft({ schedule: { kind: 'weekly', time: '10:00', weekdays: [2, 1, 2] } }), initial).schedule,
    { kind: 'weekly', time: '10:00', weekdays: [1, 2] },
  );
  const once = { kind: 'once' as const, localTime: '2026-01-02T10:00' };
  assert.equal(latestOccurrence(once, 'UTC', initial), null);
  assert.equal(latestOccurrence(once, 'UTC', Date.parse('2026-01-02T10:00Z')), Date.parse('2026-01-02T10:00Z'));
  // JSON objects with a toString property previously escaped validation as a
  // TypeError (500); non-string wall-clock fields must always be a client error.
  for (const value of [{ toString: '10:00' }, ['10:00'], null, 100]) {
    for (const schedule of [
      { kind: 'daily', time: value },
      { kind: 'once', localTime: value },
    ])
      assert.throws(() => validateScheduledRun(draft({ schedule: schedule as never }), initial), { status: 400 });
  }
});

test('request acknowledgements survive restart, completion and deletion without duplicating actions', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'rivet-scheduled-requests-'));
  const file = path.join(root, 's.sqlite');
  let store = createLegacyScheduleFixture(file, () => initial);
  t.after(async () => {
    await store.close();
    await fs.rm(root, { recursive: true, force: true });
  });
  const createKey = randomUUID(),
    runKey = randomUUID(),
    retryKey = randomUUID();
  const s = await store.save(draft({ enabled: false }), undefined, 0, createKey);
  assert.equal((await store.save(draft({ enabled: false }), undefined, 0, createKey)).id, s.id);
  await assert.rejects(
    () => store.save(draft({ enabled: false, name: 'Different' }), undefined, 0, createKey),
    /different action/,
  );
  const [a, b] = await Promise.all([store.runNow(s.id, s.revision, runKey), store.runNow(s.id, s.revision, runKey)]);
  assert.equal(a.id, b.id);
  const job = (await store.tick('worker'))!;
  await store.accept(job.occurrence.id, 'worker', { graphId: 'g' });
  assert.equal(await store.finish(job.occurrence.id, 'worker', { status: 'failed' }), true);
  assert.equal(await store.finish(job.occurrence.id, 'worker', { status: 'succeeded' }), false);
  const retry = await store.retry(a.id, retryKey);
  await store.cancel(retry.id);
  assert.equal((await store.retry(a.id, retryKey)).id, retry.id);
  await store.delete(s.id, s.revision);
  await store.close();
  store = createLegacyScheduleFixture(file, () => initial + 60_000);
  assert.equal((await store.save(draft({ enabled: false }), undefined, 0, createKey)).id, s.id);
  assert.equal((await store.runNow(s.id, s.revision, runKey)).id, a.id);
  assert.equal((await store.list()).schedules.length, 0);
  assert.equal((await store.list()).history.length, 2);
});

test('cancelled preparation settles promptly and disposes late values without publishing them', async () => {
  let complete!: (value: { dispose(): void }) => void;
  let disposed = 0;
  const controller = new AbortController();
  const result = awaitPreparation(
    new Promise<{ dispose(): void }>((resolve) => (complete = resolve)),
    controller.signal,
    (value) => value.dispose(),
  );
  controller.abort(new Error('Superseded'));
  await assert.rejects(result, /Superseded/);
  complete({
    dispose: () => {
      disposed++;
    },
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(disposed, 1);
  await assert.rejects(awaitPreparation(Promise.reject(new Error('Late IO failure')), controller.signal), /Superseded/);
});

test('receipt retention protects active work and capacity rejection rolls back the action', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'rivet-scheduled-capacity-'));
  const file = path.join(root, 's.sqlite');
  let now = initial;
  const store = createLegacyScheduleFixture(file, () => now);
  const db = new DatabaseSync(file);
  t.after(async () => {
    db.close();
    await store.close();
    await fs.rm(root, { recursive: true, force: true });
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
  db.exec('DELETE FROM rivet_schedule_requests; BEGIN');
  const insert = db.prepare('INSERT INTO rivet_schedule_requests VALUES(?,?,?,?,?)');
  for (let i = 0; i < 10_000; i++) insert.run(`fixture-${i}`, 'fixture', now + 86400_000, 'fixture', '{}');
  db.exec('COMMIT');
  const before = await store.list();
  await assert.rejects(() => store.runNow(s.id, s.revision, randomUUID()), /capacity/);
  assert.deepEqual(await store.list(), before);
  db.exec('DELETE FROM rivet_schedule_requests');
  // Exceed the byte budget after action creation; the transaction must roll it back.
  insert.run('fixture-large', 'fixture', now + 86400_000, 'fixture', 'x'.repeat(16 * 1024 * 1024));
  await assert.rejects(() => store.save(draft({ enabled: false }), undefined, 0, randomUUID()), /capacity/);
  assert.deepEqual(await store.list(), before);
  db.exec('DELETE FROM rivet_schedule_requests');
  assert.equal((await store.runNow(s.id, s.revision, randomUUID())).status, 'queued');
});

test('shutdown aborts accepted work but does not close storage beneath late recording cleanup', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: initial });
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'rivet-scheduled-stop-'));
  const store = createLegacyScheduleFixture(path.join(root, 's.sqlite'), () => initial);
  let complete!: () => void;
  let signal!: AbortSignal;
  let closed = false;
  const close = store.close;
  Object.defineProperty(store, 'close', {
    value: async () => {
      await close();
      closed = true;
    },
  });
  const service = new ScheduledRunService(store, async (job, owner, currentSignal) => {
    signal = currentSignal;
    assert.equal(await store.accept(job.occurrence.id, owner, { graphId: 'g' }), true);
    await new Promise<void>((resolve) => {
      complete = resolve;
    });
    return { status: 'interrupted' };
  });
  t.after(async () => {
    complete?.();
    await close();
    await fs.rm(root, { recursive: true, force: true });
  });
  const s = await store.save(draft({ enabled: false }));
  await store.runNow(s.id, s.revision);
  service.start();
  while (!complete) await new Promise((resolve) => setImmediate(resolve));
  const stop = service.stop(0);
  for (let i = 0; i < 3; i++) {
    await new Promise((resolve) => setImmediate(resolve));
    t.mock.timers.tick(5001);
  }
  await stop;
  assert.equal(signal.aborted, true);
  assert.equal(closed, false);
  assert.equal((await store.list()).history[0]?.status, 'running');
  complete();
  while (!closed) await new Promise((resolve) => setImmediate(resolve));
});

test('polling and startup are single-flight; shutdown is bounded and keeps a stalled claim store until cleanup', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: initial });
  let finishClaim!: (value: undefined) => void;
  let closed = 0;
  let claims = 0;
  const store = new ScheduledRunStore(
    async () => {
      throw new Error('Unexpected transaction');
    },
    async () => {
      closed++;
    },
  );
  store.tick = () => {
    claims++;
    return new Promise((resolve) => {
      finishClaim = resolve;
    });
  };
  const service = new ScheduledRunService(store, async () => {
    throw new Error('Retired work must not run');
  });
  const polling = service.tick();
  assert.equal(polling, service.tick());
  service.start();
  service.start();
  assert.equal(claims, 1);
  const stop = service.stop(0);
  assert.equal(stop, service.stop(10000));
  await new Promise((resolve) => setImmediate(resolve));
  for (let i = 0; i < 3; i++) {
    t.mock.timers.tick(5001);
    await new Promise((resolve) => setImmediate(resolve));
  }
  await stop;
  assert.equal(closed, 0);
  finishClaim(undefined);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(closed, 1);
  const failingStore = new ScheduledRunStore(
    async () => {
      throw new Error('Fixture claim failure');
    },
    async () => {
      closed++;
    },
  );
  const failingService = new ScheduledRunService(failingStore, async () => {
    throw new Error('Failed claims must not execute');
  });
  const failedPoll = failingService.tick();
  const failedStop = failingService.stop(0);
  await assert.rejects(failedPoll, /Fixture claim failure/);
  await failedStop;
  assert.equal(closed, 2);
});

test('durable queue handles CAS, competing claims, overlap, cancellation and worker loss', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'rivet-schedules-')),
    file = path.join(root, 'scheduled-runs.sqlite');
  let now = initial;
  const a = createLegacyScheduleFixture(file, () => now),
    b = createLegacyScheduleFixture(file, () => now);
  t.after(async () => {
    await a.close();
    await b.close();
    await fs.rm(root, { recursive: true, force: true });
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
  await a.finish(job.occurrence.id, owner, { status: 'succeeded' });
  const successor = await b.tick('new');
  assert.equal((await a.list()).history.find((r) => r.id === job.occurrence.id)?.status, 'interrupted');
  await a.finish(job.occurrence.id, owner, { status: 'succeeded' });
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
});

test('catch-up capacity deadlines survive restart and expired queues do not block fresh work', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'rivet-scheduled-lateness-'));
  const file = path.join(root, 's.sqlite');
  let now = initial;
  let store = createLegacyScheduleFixture(file, () => now);
  t.after(async () => {
    await store.close();
    await fs.rm(root, { recursive: true, force: true });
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
  store = createLegacyScheduleFixture(file, () => now);
  now += 900_001;
  const freshSchedule = await store.save(draft({ enabled: false }));
  const fresh = await store.runNow(freshSchedule.id, freshSchedule.revision);
  assert.equal((await store.tick('worker'))?.occurrence.id, fresh.id);
  const history = (await store.list()).history;
  const expired = history.filter((r) => r.id !== fresh.id);
  assert.equal(expired.length, 4);
  assert.ok(expired.every((r) => r.status === 'skipped' && r.finishedAt === now));
  assert.equal(expired.find((r) => r.id === admitted.id)?.queuedAt, admitted.queuedAt);
});

test('busy workers still reconcile due work without claiming beyond their local capacity', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'rivet-scheduled-busy-'));
  let now = initial;
  const store = createLegacyScheduleFixture(path.join(root, 's.sqlite'), () => now);
  let complete!: () => void;
  let executions = 0;
  const service = new ScheduledRunService(
    store,
    async (job, owner) => {
      executions++;
      assert.equal(await store.accept(job.occurrence.id, owner, { graphId: 'g' }), true);
      await new Promise<void>((resolve) => {
        complete = resolve;
      });
      return { status: 'succeeded' };
    },
    () => true,
    1,
  );
  t.after(async () => {
    complete?.();
    await service.stop(0);
    await fs.rm(root, { recursive: true, force: true });
  });
  const first = await store.save(draft({ enabled: false }));
  const second = await store.save(draft());
  await store.runNow(first.id, first.revision);
  await service.tick();
  while (!complete) await new Promise((resolve) => setImmediate(resolve));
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
  complete();
  while (service.activeCount) await new Promise((resolve) => setImmediate(resolve));
});

test('a due scheduled run survives a persisted control restart and runs late exactly once', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'rivet-schedule-restart-'));
  let now = initial;
  const file = path.join(root, 's.sqlite');
  let store = createLegacyScheduleFixture(file, () => now);
  t.after(async () => {
    await store.close();
    await fs.rm(root, { recursive: true, force: true });
  });
  const schedule = await store.save(draft({ schedule: { kind: 'once', localTime: '2026-01-01T00:01' } }));
  await store.close();
  now = initial + 60_000 + 150_000;
  store = createLegacyScheduleFixture(file, () => now);
  const due = await store.tick('replacement');
  assert.equal(due?.occurrence.scheduleId, schedule.id);
  assert.equal(due?.occurrence.scheduledAt, initial + 60_000);
  assert.equal(await store.tick('other-worker'), undefined);
});

test('downtime skips or catches up only latest; restoration pauses copied schedules', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'rivet-schedules-'));
  let now = initial;
  const store = createLegacyScheduleFixture(path.join(root, 's.sqlite'), () => now);
  t.after(async () => {
    await store.close();
    await fs.rm(root, { recursive: true, force: true });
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
  await store.close();
  const db = new DatabaseSync(path.join(root, 's.sqlite'));
  db.exec('DROP TABLE rivet_schedule_runs');
  db.close();
  assert.throws(() => createLegacyScheduleFixture(path.join(root, 's.sqlite')), /missing tables/);
});

test('maintenance fences preparation; execution failure does not retry automatically', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'rivet-schedules-'));
  let now = initial,
    allowed = false;
  const store = createLegacyScheduleFixture(path.join(root, 's.sqlite'), () => now);
  const service = new ScheduledRunService(
    store,
    async (job, owner) => {
      assert.ok(getActiveScheduledRunCount() > 0);
      await store.accept(job.occurrence.id, owner, { graphId: 'g' });
      return { status: 'failed', reason: 'Graph failed.' };
    },
    () => allowed,
  );
  t.after(async () => {
    await service.stop(0);
    await fs.rm(root, { recursive: true, force: true });
  });
  const s = await store.save(draft({ enabled: false }));
  await store.runNow(s.id, s.revision);
  await service.tick();
  assert.equal((await store.list()).history[0]?.status, 'queued');
  allowed = true;
  await service.tick();
  await new Promise((resolve) => setImmediate(resolve));
  for (let i = 0; i < 10 && (await store.list()).history[0]?.status !== 'failed'; i++)
    await new Promise((resolve) => setImmediate(resolve));
  assert.equal((await store.list()).history[0]?.status, 'failed');
  await service.tick();
  assert.equal((await store.list()).history.length, 1);
});

test('outcome commit failure cannot relabel successful execution or cause an automatic replay', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'rivet-scheduled-outcome-'));
  let now = initial,
    executions = 0,
    commits = 0;
  const store = createLegacyScheduleFixture(path.join(root, 's.sqlite'), () => now);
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
    await fs.rm(root, { recursive: true, force: true });
  });
  const s = await store.save(draft({ enabled: false }));
  await store.runNow(s.id, s.revision);
  await service.tick();
  while (service.activeCount) await new Promise((resolve) => setImmediate(resolve));
  assert.equal(commits, 1);
  assert.equal((await store.list()).history[0]?.status, 'running');
  now += 61_000;
  await service.tick();
  assert.equal((await store.list()).history[0]?.status, 'interrupted');
  assert.equal(executions, 1);
  await assert.rejects(service.drainAcceptedWork(), /persistence is unconfirmed/);
});

test('scheduled retirement retains the store and activity through an outstanding terminal heartbeat', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'rivet-scheduled-retire-heartbeat-'));
  const store = createLegacyScheduleFixture(path.join(root, 's.sqlite'), () => initial);
  let finishRun!: () => void, finishHeartbeat!: (valid: boolean) => void;
  const run = new Promise<void>((resolve) => {
    finishRun = resolve;
  });
  const heartbeat = new Promise<boolean>((resolve) => {
    finishHeartbeat = resolve;
  });
  const service = new ScheduledRunService(store, async () => {
    await run;
    return { status: 'succeeded' };
  });
  t.mock.method(store, 'heartbeat', () => heartbeat);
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
    finishRun();
    while ((await store.list()).history[0]?.status !== 'succeeded')
      await new Promise((resolve) => setImmediate(resolve));
    assert.equal(drained, false);
    assert.equal(service.activeCount, 1);
    finishHeartbeat(true);
    await drain;
    assert.equal(service.activeCount, 0);
  } finally {
    finishRun();
    finishHeartbeat(true);
    await service.stop(0);
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('a lost scheduled ownership acknowledgement cannot report a successfully drained owner', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'rivet-scheduled-retire-ownership-'));
  const store = createLegacyScheduleFixture(path.join(root, 's.sqlite'), () => initial);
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
    await fs.rm(root, { recursive: true, force: true });
  }
});
