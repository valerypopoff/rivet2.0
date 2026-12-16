import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Pool } from 'pg';
import { latestOccurrence, nextOccurrence, validateScheduledRun } from '../scheduled-runs/calendar.js';
import { awaitPreparation } from '../scheduled-runs/cancellation.js';
import { ScheduledRunService } from '../scheduled-runs/service.js';
import { ScheduledRunStore } from '../scheduled-runs/store.js';
import { draft, initial } from './helpers/schedule-fixture.js';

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
  assert.deepEqual(validateScheduledRun(draft({ input: {} }), initial).input, {});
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
