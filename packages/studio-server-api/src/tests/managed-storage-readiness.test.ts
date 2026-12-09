import assert from 'node:assert/strict';
import net from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { waitForManagedStorage } from './helpers/managed-storage-readiness.js';

const target = {
  databaseUrl: 'postgres://postgres@127.0.0.1/fixture',
  objectStorageUrl: 'http://127.0.0.1',
  timeoutMs: 1000,
};

test('late storage readiness cannot pass and closes its client', async () => {
  let now = 0,
    closed = 0;
  await assert.rejects(
    waitForManagedStorage({
      ...target,
      now: () => now,
      createClient: () => ({
        connect: async () => {},
        query: async () => {},
        end: async () => {
          closed++;
        },
      }),
      fetchImpl: async () => {
        now = 1000;
        return new Response('', { status: 200 });
      },
    }),
    /deadline exceeded/,
  );
  assert.equal(closed, 1);
});

test('permanent PostgreSQL authentication failure is not retried', async () => {
  let created = 0,
    closed = 0;
  const failure = Object.assign(Error('authentication rejected'), { code: '28P01' });
  await assert.rejects(
    waitForManagedStorage({
      ...target,
      createClient: () => {
        created++;
        return {
          connect: async () => {
            throw failure;
          },
          query: async () => {},
          end: async () => {
            closed++;
          },
        };
      },
    }),
    (error) => error === failure,
  );
  assert.equal(created, 1);
  assert.equal(closed, 1);
});

test('readiness expiry retains the final query error as its cause', async () => {
  let now = 0;
  const failure = Error('Query read timeout');
  await assert.rejects(
    waitForManagedStorage({
      ...target,
      now: () => now,
      createClient: () => ({
        connect: async () => {},
        query: async () => {
          now = 1000;
          throw failure;
        },
        end: async () => {},
      }),
    }),
    (error) => {
      assert.match((error as Error).message, /postgres-query/);
      assert.equal((error as Error).cause, failure);
      return true;
    },
  );
});

test('a readiness cleanup error does not replace the original query failure', async () => {
  const failure = Error('query failed'),
    cleanup = Error('close failed');
  await assert.rejects(
    waitForManagedStorage({
      ...target,
      createClient: () => ({
        connect: async () => {},
        query: async () => {
          throw failure;
        },
        end: async () => {
          throw cleanup;
        },
      }),
    }),
    (error) => {
      assert.deepEqual((error as AggregateError).errors, [failure, cleanup]);
      return true;
    },
  );
});

test('cancelling an active readiness query closes it and preserves cancellation', async () => {
  const controller = new AbortController(),
    failure = Error('cancel readiness');
  let rejectQuery!: (error: Error) => void;
  let closed = 0;
  await assert.rejects(
    waitForManagedStorage({
      ...target,
      signal: controller.signal,
      createClient: () => ({
        connect: async () => {},
        query: () =>
          new Promise((_, reject) => {
            rejectQuery = reject;
            controller.abort(failure);
          }),
        end: async () => {
          closed++;
          rejectQuery(Error('socket closed'));
        },
      }),
    }),
    (error) => error === failure,
  );
  assert.equal(closed, 1);
});

test(
  'a real PostgreSQL connection that stops answering SQL remains bounded and closes',
  { timeout: 5000 },
  async () => {
    const sockets = new Set<net.Socket>();
    let queries = 0;
    const server = net.createServer((socket) => {
      sockets.add(socket);
      socket.on('close', () => {
        sockets.delete(socket);
      });
      socket.on('error', () => {});
      let started = false;
      let pending: Buffer = Buffer.alloc(0);
      socket.on('data', (chunk: Buffer) => {
        pending = Buffer.concat([pending, chunk]);
        if (!started) {
          if (pending.length < 4 || pending.length < pending.readInt32BE(0)) return;
          pending = pending.subarray(pending.readInt32BE(0));
          started = true;
          // AuthenticationOk, then ReadyForQuery. Deliberately never answer SQL.
          socket.write(Buffer.from([82, 0, 0, 0, 8, 0, 0, 0, 0, 90, 0, 0, 0, 5, 73]));
        }
        while (pending.length >= 5) {
          const length = pending.readInt32BE(1) + 1;
          if (pending.length < length) return;
          if (pending[0] === 81) queries++;
          pending = pending.subarray(length);
        }
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    try {
      await assert.rejects(
        waitForManagedStorage({
          ...target,
          databaseUrl: `postgres://postgres@127.0.0.1:${address.port}/fixture`,
          timeoutMs: 2000,
        }),
        /deadline exceeded/,
      );
      const closeDeadline = performance.now() + 1000;
      while (sockets.size) {
        assert.ok(performance.now() < closeDeadline, 'Timed-out readiness socket was not closed');
        await delay(10);
      }
      assert.ok(queries > 0, 'The connection must reach SQL, not merely fail to connect');
      assert.equal(sockets.size, 0, 'The real timed-out socket must be closed');
    } finally {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
    }
  },
);
