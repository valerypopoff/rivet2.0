import assert from 'node:assert/strict';
import net from 'node:net';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { Client } from 'pg';
import { waitForManagedStorage } from './helpers/managed-storage-readiness.js';
import { runtimeTestRepo } from './helpers/runtime-test-entry.js';

const target = {
  databaseUrl: 'postgres://postgres@127.0.0.1/fixture',
  objectStorageUrl: 'http://127.0.0.1',
  timeoutMs: 1000,
};

const readinessPeer = (): Promise<
  typeof import('../../../../deploy/studio-server/scripts/test-fixtures/readiness-peer.mjs')
> =>
  import(
    pathToFileURL(path.join(runtimeTestRepo, 'deploy/studio-server/scripts/test-fixtures/readiness-peer.mjs')).href
  );

test(
  'readiness expiry closes a real idle pg socket even when the peer withholds shutdown',
  { timeout: 4000 },
  async (t) => {
    const { startReadinessPeer } = await readinessPeer();
    const peer = await startReadinessPeer({ holdClose: true });
    t.after(() => peer.close());
    const sockets: net.Socket[] = [];
    await assert.rejects(
      waitForManagedStorage({
        ...target,
        databaseUrl: peer.databaseUrl,
        timeoutMs: 1000,
        createClient: (config) => {
          return new Client({
            ...config,
            stream: () => {
              const socket = config.stream();
              assert.ok(socket instanceof net.Socket);
              sockets.push(socket);
              return socket;
            },
          });
        },
        fetchImpl: async () => new Response('', { status: 200 }),
      }),
      /deadline exceeded/,
    );
    assert.deepEqual(peer.queries, ['SELECT 1']);
    assert.equal(peer.terminations, 1);
    assert.equal(sockets.length, 1);
    assert.ok(sockets[0].closed, 'The owned probe socket must emit close, not just settle its waiting promise');
  },
);

test(
  'an idle pg disconnect cancels the pending health GET before a fresh readiness attempt',
  { timeout: 4000 },
  async (t) => {
    const { startReadinessPeer } = await readinessPeer();
    const peer = await startReadinessPeer();
    t.after(() => peer.close());
    let requests = 0,
      cancelled = 0;
    await waitForManagedStorage({
      ...target,
      databaseUrl: peer.databaseUrl,
      timeoutMs: 2000,
      fetchImpl: async (_url, init) => {
        if (++requests > 1) return new Response('', { status: 200 });
        return new Promise<Response>((_resolve, reject) => {
          init.signal.addEventListener(
            'abort',
            () => {
              cancelled++;
              reject(init.signal.reason);
            },
            { once: true },
          );
          peer.disconnect();
        });
      },
    });
    assert.equal(cancelled, 1);
    assert.equal(requests, 2);
    assert.deepEqual(peer.queries, ['SELECT 1', 'SELECT 1']);
  },
);

test('caller cancellation stays active while the readiness client is closing', { timeout: 4000 }, async (t) => {
  const { startReadinessPeer } = await readinessPeer();
  const peer = await startReadinessPeer({ holdClose: true });
  t.after(() => peer.close());
  const controller = new AbortController();
  const reason = Error('caller stopped readiness');
  const pending = waitForManagedStorage({
    ...target,
    databaseUrl: peer.databaseUrl,
    timeoutMs: 2000,
    signal: controller.signal,
    fetchImpl: async () => new Response('', { status: 200 }),
  });
  const rejected = assert.rejects(pending, (error) => error === reason);
  const end = performance.now() + 1000;
  while (!peer.terminations && performance.now() < end) await delay(10);
  assert.equal(peer.terminations, 1);
  controller.abort(reason);
  await rejected;
});

for (const disconnect of ['end', 'resetAndDestroy'] as const)
  test(`real pg readiness survives a startup ${disconnect} without replaying writes`, { timeout: 5000 }, async () => {
    const sockets = new Set<net.Socket>();
    let attempts = 0,
      queries = 0,
      healthChecks = 0;
    const server = net.createServer((socket) => {
      const attempt = ++attempts;
      sockets.add(socket);
      socket.on('close', () => sockets.delete(socket));
      socket.on('error', () => {});
      let started = false;
      let pending: Buffer = Buffer.alloc(0);
      socket.on('data', (chunk: Buffer) => {
        pending = Buffer.concat([pending, chunk]);
        if (!started) {
          if (pending.length < 4 || pending.length < pending.readInt32BE(0)) return;
          if (attempt === 1) {
            socket[disconnect]();
            return;
          }
          pending = pending.subarray(pending.readInt32BE(0));
          started = true;
          socket.write(Buffer.from([82, 0, 0, 0, 8, 0, 0, 0, 0, 90, 0, 0, 0, 5, 73]));
        }
        while (pending.length >= 5) {
          const length = pending.readInt32BE(1) + 1;
          if (pending.length < length) return;
          if (pending[0] === 81) {
            assert.equal(pending.subarray(5, length - 1).toString(), 'SELECT 1');
            queries++;
            // CommandComplete, then ReadyForQuery: only the read-only probe is admitted.
            socket.write(
              Buffer.concat([
                Buffer.from([67, 0, 0, 0, 13]),
                Buffer.from('SELECT 1\0'),
                Buffer.from([90, 0, 0, 0, 5, 73]),
              ]),
            );
          } else if (pending[0] === 88) socket.end();
          pending = pending.subarray(length);
        }
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    try {
      await waitForManagedStorage({
        ...target,
        databaseUrl: `postgres://postgres@127.0.0.1:${address.port}/fixture`,
        timeoutMs: 2000,
        fetchImpl: async () => {
          healthChecks++;
          return new Response('', { status: 200 });
        },
      });
      assert.equal(attempts, 2);
      assert.equal(queries, 1);
      assert.equal(healthChecks, 1);
      const end = performance.now() + 1000;
      while (sockets.size && performance.now() < end) await delay(10);
      assert.equal(sockets.size, 0);
    } finally {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
    }
  });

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

for (const stage of ['postgres-query', 'object-storage'] as const)
  test(`a transient disconnect during ${stage} retries only the readiness observation`, async () => {
    let attempts = 0,
      closed = 0,
      healthChecks = 0;
    await waitForManagedStorage({
      ...target,
      createClient: () => {
        const attempt = ++attempts;
        return {
          connect: async () => {},
          query: async (text) => {
            assert.equal(text, 'SELECT 1');
            if (stage === 'postgres-query' && attempt === 1) throw Error('Connection terminated unexpectedly');
          },
          end: async () => {
            closed++;
          },
        };
      },
      fetchImpl: async () => {
        healthChecks++;
        if (stage === 'object-storage' && healthChecks === 1)
          throw new TypeError('fetch failed', {
            cause: Object.assign(Error('other side closed'), { code: 'UND_ERR_SOCKET' }),
          });
        return new Response('', { status: 200 });
      },
    });
    assert.equal(attempts, 2);
    assert.equal(closed, 2);
    assert.equal(healthChecks, stage === 'object-storage' ? 2 : 1);
  });

test('unrecognized PostgreSQL errors fail immediately rather than consume the readiness deadline', async () => {
  let attempts = 0;
  const failure = Error('unexpected fixture configuration');
  await assert.rejects(
    waitForManagedStorage({
      ...target,
      createClient: () => {
        attempts++;
        return {
          connect: async () => {
            throw failure;
          },
          query: async () => {},
          end: async () => {},
        };
      },
    }),
    (error) => error === failure,
  );
  assert.equal(attempts, 1);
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

test('a failed probe does not wait out admission when its client refuses to end', { timeout: 4000 }, async (t) => {
  const failure = Object.assign(Error('authentication rejected'), { code: '28P01' });
  const cancellation = new AbortController();
  t.after(() => cancellation.abort(Error('test finished')));
  let attempts = 0;
  await assert.rejects(
    waitForManagedStorage({
      ...target,
      timeoutMs: 30000,
      signal: cancellation.signal,
      createClient: () => {
        attempts++;
        return {
          connect: async () => {
            throw failure;
          },
          query: async () => {},
          end: () => new Promise<void>(() => {}),
        };
      },
    }),
    (error) => {
      assert.ok(error instanceof AggregateError);
      assert.equal(error.errors[0], failure);
      assert.match(error.errors[1].message, /cleanup is unconfirmed/);
      return true;
    },
  );
  assert.equal(attempts, 1);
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
