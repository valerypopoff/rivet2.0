import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { Pool } from 'pg';
import { migrateManagedWorkflowSchema } from '../../routes/workflows/managed/schema-migrations.js';

const docker = (...args: string[]) =>
  execFileSync('docker', args, { encoding: 'utf8', timeout: 120_000, windowsHide: true }).trim();

/** One disposable, migrated database per SQL suite. Never accepts an external connection. */
export async function startManagedTestDatabase() {
  const name = `rivet-test-${randomUUID()}`;
  const container = docker(
    'run',
    '--rm',
    '-d',
    '--name',
    name,
    '-p',
    '127.0.0.1::5432',
    '-e',
    'POSTGRES_HOST_AUTH_METHOD=trust',
    '-e',
    'POSTGRES_DB=rivet_test',
    'postgres:16.8-alpine',
  );
  let pool: Pool | undefined;
  async function close() {
    try {
      await pool?.end();
    } finally {
      docker('stop', container);
    }
  }
  try {
    const port = docker(
      'inspect',
      '--format',
      '{{(index (index .NetworkSettings.Ports "5432/tcp") 0).HostPort}}',
      container,
    );
    if (!/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535) throw new Error('Invalid fixture port');
    const config = {
      connectionString: `postgres://postgres@127.0.0.1:${port}/rivet_test`,
      ssl: false,
      connectionTimeoutMillis: 2_000,
      statement_timeout: 30_000,
    };
    // Keep session settings such as work_mem stable for query plan assertions.
    pool = new Pool({ ...config, max: 1 });
    const deadline = Date.now() + 45_000;
    for (;;) {
      try {
        await pool.query('SELECT 1');
        break;
      } catch (error) {
        if (Date.now() > deadline) throw error;
        await delay(100);
      }
    }
    await migrateManagedWorkflowSchema(pool);
    return { pool, config, close };
  } catch (error) {
    await close();
    throw error;
  }
}
