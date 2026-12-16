import assert from 'node:assert/strict';
import test from 'node:test';

import type { Pool, PoolConfig } from 'pg';
import pg from 'pg';
import { operatorConnectionConfig } from '../operator-storage.js';
import { queryRows, withManagedDbRetry } from '../routes/workflows/managed/db.js';

test('canceled recording queries cannot retry and keep active reads owned until settlement', async (t) => {
  const controller = new AbortController();
  let retryStarted!: () => void;
  const entered = new Promise<void>((resolve) => {
    retryStarted = resolve;
  });
  t.mock.method(console, 'warn', () => retryStarted());
  let attempts = 0;
  const retried = withManagedDbRetry(
    'test read',
    async () => {
      attempts++;
      throw Object.assign(new Error('connection reset'), { code: 'ECONNRESET' });
    },
    controller.signal,
  );
  await entered;
  controller.abort();
  await assert.rejects(retried, { name: 'AbortError' });
  assert.equal(attempts, 1);

  let finish!: (value: { rows: [] }) => void;
  const pending = new Promise<{ rows: [] }>((resolve) => {
    finish = resolve;
  });
  const activeController = new AbortController();
  let settled = false;
  const active = queryRows(
    { query: () => pending } as unknown as pg.PoolClient,
    'SELECT 1',
    [],
    activeController.signal,
  );
  void active.then(
    () => {
      settled = true;
    },
    () => {
      settled = true;
    },
  );
  activeController.abort();
  await Promise.resolve();
  assert.equal(settled, false, 'an active driver operation is not abandoned or released by a timeout race');
  finish({ rows: [] });
  await assert.rejects(active, { name: 'AbortError' });
});

import {
  DEFAULT_MANAGED_POSTGRES_POOL_MAX,
  getManagedPostgresPoolMax,
  ManagedPostgresPoolRegistry,
  withAuthoritativePostgresTls,
  withManagedPostgresPoolMax,
} from '../managed-postgres-pool.js';

test('idle connection failures stay observable without crashing accepted work or exposing connection details', async (t) => {
  const messages: unknown[][] = [];
  t.mock.method(console, 'warn', (...args: unknown[]) => {
    messages.push(args);
  });
  const registry = new ManagedPostgresPoolRegistry();
  const lease = registry.acquire({});
  try {
    const error = Object.assign(Error('private connection details'), {
      code: '57P01',
      client: { password: 'private' },
    });
    assert.doesNotThrow(() => {
      lease.pool.emit('error', error);
      lease.pool.emit('error', error);
    });
    assert.equal(messages.length, 2);
    assert.match(String(messages[0]), /57P01/);
    assert.ok(!JSON.stringify(messages).includes('private'));
    assert.equal(registry.getMetrics().pools, 1);
  } finally {
    await lease.release();
  }
});

test('PostgreSQL TLS policy survives final driver URL parsing', () => {
  for (const ssl of [false, { rejectUnauthorized: true }, { rejectUnauthorized: false }]) {
    const config = withAuthoritativePostgresTls({
      connectionString: 'postgresql://rivet@example.test/rivet?sslmode=no-verify&application_name=rivet',
      ssl,
    });
    const client = new pg.Client(config);
    assert.deepEqual((client as unknown as { connectionParameters: { ssl: unknown } }).connectionParameters.ssl, ssl);
  }
  for (const option of [
    'ssl=no-verify',
    'ssl=true',
    'sslcert=cert',
    'sslkey=key',
    'sslrootcert=ca',
    'uselibpqcompat=true',
    'SSL=no-verify',
  ]) {
    assert.throws(
      () =>
        withAuthoritativePostgresTls({
          connectionString: `postgresql://rivet@example.test/rivet?${option}`,
          ssl: { rejectUnauthorized: true },
        }),
      /TLS overrides/,
    );
  }
});

test('operator reads preserve the installed search path and apply their own limits last', () => {
  for (const urlOptions of [true, false]) {
    const url = new URL('postgresql://rivet@example.test/catalog');
    const options = '-c search_path=tenant -c default_transaction_read_only=off -c statement_timeout=0';
    if (urlOptions) url.searchParams.set('options', options);
    const config = operatorConnectionConfig({ connectionString: url.href }, true, {
      PGOPTIONS: urlOptions ? '-c search_path=other' : options,
    });
    const client = new pg.Client(config);
    const parameters = (client as unknown as { connectionParameters: PoolConfig }).connectionParameters;
    assert.equal(parameters.options, options + ' -c statement_timeout=15000 -c default_transaction_read_only=on');
    assert.equal(parameters.statement_timeout, 15000);
  }
});

test('managed pool reads have server and driver deadlines, with explicit operator overrides', () => {
  const config = withManagedPostgresPoolMax({ connectionString: 'postgresql://rivet@example.test/rivet' }, {});
  const client = new pg.Client(config);
  const parameters = (client as unknown as { connectionParameters: { statement_timeout: number } })
    .connectionParameters;
  assert.equal(parameters.statement_timeout, 60_000);
  assert.equal(config.query_timeout, 65_000);
  const custom = withManagedPostgresPoolMax({ statement_timeout: 120_000, query_timeout: 125_000 }, {});
  assert.equal(custom.statement_timeout, 120_000);
  assert.equal(custom.query_timeout, 125_000);
});

type FakePool = Pool & {
  endCalls: number;
};

function createPoolHarness(env: NodeJS.ProcessEnv = {}) {
  const createdConfigs: PoolConfig[] = [];
  const pools: FakePool[] = [];
  const registry = new ManagedPostgresPoolRegistry((config) => {
    createdConfigs.push(config);
    const pool = {
      endCalls: 0,
      async end() {
        pool.endCalls += 1;
      },
    } as FakePool;
    pools.push(pool);
    return pool;
  }, env);

  return { createdConfigs, pools, registry };
}

test('managed PostgreSQL pool size uses a bounded deployment setting', () => {
  assert.equal(getManagedPostgresPoolMax({}), DEFAULT_MANAGED_POSTGRES_POOL_MAX);
  assert.equal(getManagedPostgresPoolMax({ RIVET_DEPLOYMENT_DATABASE_POOL_MAX: '7' }), 7);
  assert.equal(
    getManagedPostgresPoolMax({ RIVET_DEPLOYMENT_DATABASE_POOL_MAX: '0' }),
    DEFAULT_MANAGED_POSTGRES_POOL_MAX,
  );
});

test('managed PostgreSQL owners share an identical pool until the final lease is released', async () => {
  const { createdConfigs, pools, registry } = createPoolHarness({
    RIVET_DEPLOYMENT_DATABASE_POOL_MAX: '6',
  });
  const first = registry.acquire({
    connectionString: 'postgresql://rivet@example.test/rivet',
    keepAlive: true,
    ssl: { rejectUnauthorized: true },
  });
  const second = registry.acquire({
    ssl: { rejectUnauthorized: true },
    keepAlive: true,
    connectionString: 'postgresql://rivet@example.test/rivet',
  });

  assert.equal(createdConfigs.length, 1);
  assert.equal(createdConfigs[0]?.max, 6);
  assert.equal(first.pool, second.pool);

  await first.release();
  assert.equal(pools[0]?.endCalls, 0);
  await first.release();
  assert.equal(pools[0]?.endCalls, 0, 'a lease release must be idempotent');
  await second.release();
  assert.equal(pools[0]?.endCalls, 1);
});

test('managed PostgreSQL pools stay isolated across database identities', async () => {
  const { pools, registry } = createPoolHarness();
  const first = registry.acquire({ connectionString: 'postgresql://rivet@one.test/rivet' });
  const second = registry.acquire({ connectionString: 'postgresql://rivet@two.test/rivet' });

  assert.notEqual(first.pool, second.pool);
  assert.equal(pools.length, 2);

  await Promise.all([first.release(), second.release()]);
  assert.deepEqual(
    pools.map((pool) => pool.endCalls),
    [1, 1],
  );
});

test('feature pools can lower but cannot raise the deployment connection ceiling', async () => {
  const { registry, createdConfigs } = createPoolHarness({ RIVET_DEPLOYMENT_DATABASE_POOL_MAX: '6' });
  const small = registry.acquire({ application_name: 'events' }, 2);
  const large = registry.acquire({ application_name: 'events' }, 20);
  assert.deepEqual(
    createdConfigs.map((config) => config.max),
    [2, 6],
  );
  assert.throws(() => registry.acquire({}, 0));
  await Promise.all([small.release(), large.release()]);
});

test('repeated lease releases wait for the same confirmed pool close', async () => {
  let finish!: () => void;
  let closes = 0;
  const registry = new ManagedPostgresPoolRegistry(
    () =>
      ({
        end() {
          closes++;
          return new Promise<void>((resolve) => {
            finish = resolve;
          });
        },
      }) as unknown as Pool,
    {},
  );
  const lease = registry.acquire({});
  const first = lease.release();
  const second = lease.release();
  assert.equal(first, second);
  let closed = false;
  void second.then(() => {
    closed = true;
  });
  await Promise.resolve();
  assert.equal(closed, false);
  assert.equal(registry.getMetrics().pools, 1, 'closing resources remain visible until acknowledged');
  assert.throws(() => registry.acquire({}), /clos|unconfirmed/i, 'do not replace an unconfirmed owner');
  finish();
  await second;
  assert.equal(closed, true);
  assert.equal(closes, 1);
  const replacement = registry.acquire({});
  assert.notEqual(replacement.pool, lease.pool);
  const replacing = replacement.release();
  await Promise.resolve();
  finish();
  await replacing;
});

test('a failed pool close cannot become successful through repeated release', async () => {
  const failure = new Error('close acknowledgement unavailable');
  let closes = 0;
  const registry = new ManagedPostgresPoolRegistry(
    () =>
      ({
        async end() {
          closes++;
          throw failure;
        },
      }) as unknown as Pool,
    {},
  );
  const lease = registry.acquire({});
  const first = lease.release();
  await assert.rejects(first, (error) => error === failure);
  assert.equal(lease.release(), first);
  await assert.rejects(lease.release(), (error) => error === failure);
  assert.equal(closes, 1, 'never retry an uncertain driver close');
  assert.equal(registry.getMetrics().pools, 1);
  assert.throws(() => registry.acquire({}), /clos|unconfirmed/i);
});

test('a synchronous driver close failure is fenced just like a rejected close acknowledgement', async () => {
  const failure = new Error('driver close threw synchronously');
  let constructions = 0;
  const registry = new ManagedPostgresPoolRegistry(() => {
    constructions++;
    return {
      end() {
        throw failure;
      },
    } as unknown as Pool;
  }, {});
  const lease = registry.acquire({});
  await assert.rejects(lease.release(), (error) => error === failure);
  assert.throws(() => registry.acquire({}), /clos|unconfirmed/i);
  assert.equal(constructions, 1);
});

test('managed PostgreSQL pool telemetry is an in-memory aggregate and tolerates an incomplete pool shim', async () => {
  const { pools, registry } = createPoolHarness();
  const first = registry.acquire({ connectionString: 'postgresql://rivet@one.test/rivet' });
  const second = registry.acquire({ connectionString: 'postgresql://rivet@two.test/rivet' });
  Object.assign(pools[0]!, { idleCount: 2, totalCount: 4, waitingCount: 1 });
  Object.assign(pools[1]!, { idleCount: 3, totalCount: 5, waitingCount: 0 });

  assert.deepEqual(registry.getMetrics(), { idle: 5, pools: 2, total: 9, waiting: 1 });
  await Promise.all([first.release(), second.release()]);
  assert.deepEqual(registry.getMetrics(), { idle: 0, pools: 0, total: 0, waiting: 0 });
});
