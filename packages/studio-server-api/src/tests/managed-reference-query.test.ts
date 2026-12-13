import assert from 'node:assert/strict';
import test from 'node:test';
import { createDeferred } from './helpers/managed-backend-harness.js';
import type { Pool } from 'pg';
import { queryReferences } from '../routes/workflows/managed/reference-query.js';

test('timed-out lookups keep their slots until acquisition fails or the late client is destroyed', async (t) => {
  const deadline = new AbortController();
  const timeout = t.mock.method(AbortSignal, 'timeout', () => deadline.signal);
  const pending: Array<{ resolve(value: unknown): void; reject(error: Error): void }> = [];
  const pool = {
    connect: () => {
      if (pending.length < 2) return new Promise((resolve, reject) => pending.push({ resolve, reject }));
      return Promise.resolve({ query: async () => ({ rows: [] }), release() {} });
    },
  } as unknown as Pool;
  const signal = new AbortController().signal;
  const lookup = () => queryReferences(pool, 'SELECT 1', [], signal);
  const requests = Array.from({ length: 2 }, () => assert.rejects(lookup(), { status: 503, message: /timed out/ }));
  await assert.rejects(lookup(), /busy/);
  deadline.abort();
  await Promise.all(requests);
  await assert.rejects(lookup(), /busy/);
  pending[0]!.reject(new Error('pool closed'));
  const released = new Promise<boolean>((release) => pending[1]!.resolve({ release }));
  assert.equal(await released, true);
  timeout.mock.restore();
  assert.deepEqual(await Promise.all([lookup(), lookup()]), [[], []], 'Both slots should admit new work');
});

function tracedPool(
  execute: (sql: string) => Promise<unknown>,
  connect = (client: unknown) => Promise.resolve(client),
) {
  const calls: string[] = [];
  const releases: unknown[] = [];
  const client = {
    query(sql: string) {
      calls.push(sql);
      return execute(sql);
    },
    release: (destroy?: boolean) => releases.push(destroy),
  };
  const pool = { connect: () => connect(client) } as unknown as Pool;
  return { pool, calls, releases };
}

const setTimeoutSql = "SELECT set_config('statement_timeout', $1, true)";
const writeSteps = ['BEGIN', setTimeoutSql, 'UPDATE', 'COMMIT'];

for (const interruption of ['cancellation', 'deadline'] as const) {
  test(`${interruption} at pool handoff or between statements discards the lease once and stops SQL`, async (t) => {
    let now = 0;
    t.mock.method(performance, 'now', () => now);
    for (let stopAfter = 0; stopAfter <= writeSteps.length; stopAfter++) {
      const controller = new AbortController();
      const reason = new Error('cancelled during handoff');
      function deliver<T>(value: T) {
        const response = Promise.resolve(value);
        // Deliver the reply, then interrupt before the caller can issue more SQL.
        if (calls.length === stopAfter) {
          void response.then(() =>
            queueMicrotask(() => {
              if (interruption === 'cancellation') controller.abort(reason);
              else now += 100;
            }),
          );
        }
        return response;
      }
      const { pool, calls, releases } = tracedPool(() => deliver({ rows: [] }), deliver);
      const write = queryReferences(pool, 'UPDATE', [], controller.signal, { write: true, timeoutMs: 100 });
      if (interruption === 'cancellation') await assert.rejects(write, (error) => error === reason);
      else await assert.rejects(write, { status: 503, message: /timed out/ });
      assert.deepEqual(releases, [true]);
      assert.deepEqual(calls, writeSteps.slice(0, stopAfter));
    }
  });
}

test('cancellation destroys a running client exactly once and never returns it with active queries', async () => {
  const controller = new AbortController();
  const running = createDeferred<void>();
  const { pool, calls, releases } = tracedPool(async (sql) => {
    if (sql === 'SELECT blocked') {
      running.resolve();
      return new Promise(() => {});
    }
    return { rows: [] };
  });
  const result = queryReferences(pool, 'SELECT blocked', [], controller.signal);
  await running.promise;
  controller.abort(new Error('cancelled by caller'));
  await assert.rejects(result, /cancelled by caller/);
  assert.deepEqual(releases, [true]);
  assert.deepEqual(calls, ['BEGIN READ ONLY', setTimeoutSql, 'SELECT blocked']);
});

test('successful reads and writes finish the transaction before returning a reusable lease', async () => {
  for (const write of [false, true]) {
    const operation = write ? 'UPDATE' : 'SELECT';
    const { pool, calls, releases } = tracedPool(async (sql) => ({ rows: sql === operation ? [{ ok: true }] : [] }));
    assert.deepEqual(await queryReferences(pool, operation, [], new AbortController().signal, { write }), [
      { ok: true },
    ]);
    assert.deepEqual(calls, write ? writeSteps : ['BEGIN READ ONLY', setTimeoutSql, 'SELECT', 'ROLLBACK']);
    assert.deepEqual(releases, [undefined]);
  }
});

for (const failedStep of ['UPDATE', 'COMMIT']) {
  test(`an uncertain ${failedStep} acknowledgement discards the lease without replaying the write`, async () => {
    const failure = new Error('uncertain acknowledgement');
    const { pool, calls, releases } = tracedPool(async (sql) => {
      if (sql === failedStep) throw failure;
      return { rows: [] };
    });
    await assert.rejects(
      queryReferences(pool, 'UPDATE', [], new AbortController().signal, { write: true }),
      (error) => error === failure,
    );
    assert.deepEqual(calls, writeSteps.slice(0, writeSteps.indexOf(failedStep) + 1));
    assert.deepEqual(releases, [true]);
  });
}
