import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import type { Pool } from 'pg';

import { PostgresRivetWebAppRunCoordinator } from '../web-app-action-coordinator.js';
import { awaitWebAppActionPreflight } from '../routes/workflows/web-app-execution.js';
import { getManagedPostgresPoolMetrics } from '../managed-postgres-pool.js';
import { getWebAppActionWebSocketRuntime, initializeWebAppActionWebSockets } from '../web-app-action-websocket.js';
import { withMemoryAppSettings } from './helpers/memory-app-settings.js';

test('web app startup releases the coordinator and pool before reporting a failed initialization', async (t) => {
  await withMemoryAppSettings(async () => {
    const server = createServer();
    const before = getManagedPostgresPoolMetrics();
    const failure = new Error('Coordinator startup failed');
    const disposed = t.mock.method(PostgresRivetWebAppRunCoordinator.prototype, 'dispose');
    t.mock.method(PostgresRivetWebAppRunCoordinator.prototype, 'initialize', async () => {
      throw failure;
    });
    await assert.rejects(initializeWebAppActionWebSockets(server), failure);
    assert.equal(getWebAppActionWebSocketRuntime(), null);
    assert.equal(server.listenerCount('upgrade'), 0);
    assert.deepEqual(getManagedPostgresPoolMetrics(), before);
    assert.equal(disposed.mock.callCount(), 1);

    const cleanupFailure = new Error('Coordinator cleanup failed');
    disposed.mock.mockImplementationOnce(async () => { throw cleanupFailure; });
    await assert.rejects(initializeWebAppActionWebSockets(server), (error: unknown) => {
      assert.ok(error instanceof AggregateError);
      assert.deepEqual(error.errors, [failure, cleanupFailure]);
      return true;
    });
    assert.deepEqual(getManagedPostgresPoolMetrics(), before);
    assert.equal(server.listenerCount('upgrade'), 0);
  });
});

for (const kind of ['request', 'acknowledgement'] as const) {
  test(
    `coordinator retirement joins an accepted cancellation ${kind} and fences later writes`,
    { timeout: 5000 },
    async () => {
      let release!: () => void, enter!: () => void;
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      const entered = new Promise<void>((resolve) => {
        enter = resolve;
      });
      let writes = 0;
      const pool = {
        async query(sql: string) {
          if (sql.includes('SELECT run_id, owner_scope')) return { rows: [{ run_id: 'run', owner_scope: 'scope' }] };
          if (
            sql.includes(
              kind === 'request'
                ? 'INSERT INTO web_app_action_cancel_commands'
                : 'UPDATE web_app_action_cancel_commands',
            )
          ) {
            enter();
            await held;
            writes++;
            return { rows: [{ run_id: 'run' }] };
          }
          return { rows: [] };
        },
      } as unknown as Pool;
      const coordinator = new PostgresRivetWebAppRunCoordinator(pool, { connectionString: 'postgres://unused' });
      const request =
        kind === 'request' ? coordinator.cancelRun({ hostId: 'host', ownerScope: 'scope', runId: 'run' }) : undefined;
      if (kind === 'acknowledgement') coordinator.registerHost('host', { cancelRun: async () => true });
      try {
        await entered;
        let drained = false;
        const drain = coordinator.drainAcceptedWork().then(() => {
          drained = true;
        });
        const disposed = coordinator.dispose();
        await setImmediate();
        assert.equal(drained, false);
        assert.equal(writes, 0);
        assert.equal(await coordinator.cancelRun({ hostId: 'late', ownerScope: 'scope', runId: 'late' }), false);
        assert.throws(() => coordinator.registerHost('late', { cancelRun: async () => true }), /draining/);
        release();
        await Promise.all([drain, disposed, request]);
        assert.equal(writes, 1);
        await setImmediate();
        assert.equal(writes, 1, 'No writer may resume after the shared drain');
      } finally {
        release();
        await coordinator.dispose();
      }
    },
  );
}

test('durably accepted cancellation stays successful when PostgreSQL notification delivery fails', async () => {
  const queries: string[] = [];
  const errors: unknown[] = [];
  const pool = {
    async query(text: string) {
      queries.push(text);
      if (text.includes('INSERT INTO web_app_action_cancel_commands')) {
        return { rows: [{ run_id: 'run-a' }] };
      }
      if (text.includes('SELECT pg_notify')) {
        throw new Error('notification connection reset');
      }
      return { rows: [] };
    },
  } as unknown as Pool;
  const coordinator = new PostgresRivetWebAppRunCoordinator(pool, { connectionString: 'postgres://unused' }, (error) =>
    errors.push(error),
  );

  try {
    const cancelled = await coordinator.cancelRun({
      hostId: 'runner-a',
      ownerScope: 'owner-a',
      runId: 'run-a',
    });

    assert.equal(cancelled, true);
    assert.equal(errors.length, 1);
    assert.match(
      queries.find((query) => query.includes('INSERT INTO web_app_action_cancel_commands')) ?? '',
      /ON CONFLICT \(run_id\) DO UPDATE/,
    );
  } finally {
    await coordinator.dispose();
  }
});

test('coordinator polling delivers each new sequence once', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  let eventReads = 0;
  let delivered = 0;
  let sequence = 1;
  const pool = {
    async query(text: string) {
      if (text.includes('SELECT DISTINCT ON')) {
        eventReads += 1;
        return {
          rows: [
            {
              run_id: 'run-a',
              sequence,
              event: {
                type: 'action.progress',
                progress: 0.5,
                requestId: 'request-a',
                runId: 'run-a',
                sequence,
              },
            },
          ],
        };
      }
      return { rows: [] };
    },
  } as unknown as Pool;
  const coordinator = new PostgresRivetWebAppRunCoordinator(
    pool,
    { connectionString: 'postgres://unused' },
    undefined,
    10,
  );

  try {
    await coordinator.subscribe({
      hostId: 'runner-a',
      ownerScope: 'owner-a',
      runId: 'run-a',
      onEvent: () => {
        delivered += 1;
      },
      onUnavailable: () => undefined,
    });
    for (const nextSequence of [1, 1, 2, 2]) {
      sequence = nextSequence;
      t.mock.timers.tick(10);
      await setImmediate();
      assert.equal(delivered, nextSequence);
    }
    assert.equal(eventReads, 4);
  } finally {
    await coordinator.dispose();
  }
});

test('web-app action preflight reports its timeout and observes late completion', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const abortController = new AbortController();
  let finishOperation!: () => void;
  const operation = new Promise<void>((resolve) => {
    finishOperation = resolve;
  });

  try {
    const rejected = assert.rejects(
      () => awaitWebAppActionPreflight(operation, abortController, 5),
      (error: Error & { code?: string; retryAfterSeconds?: number; status?: number }) => {
        assert.equal(error.status, 503);
        assert.equal(error.code, 'web_app_action_preflight_timeout');
        assert.equal(error.retryAfterSeconds, 1);
        return true;
      },
    );
    t.mock.timers.tick(5);
    await rejected;
    assert.equal(abortController.signal.aborted, true);
  } finally {
    finishOperation();
    await operation;
  }
});
