import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { Pool } from 'pg';
import { acquireRestoreServingLease, LegacyRestoreControl } from '../legacy-restore/control.js';

// This fixture terminates only its own connection in the migration harness's disposable database.
export async function runDisconnectScenario(mode: string, connectionString: string) {
  assert.equal(new URL(connectionString).hostname, '127.0.0.1');
  const config = { connectionString, connectionTimeoutMillis: 3000 };
  const killer = new Pool(config);
  const applicationName = 'rivet-disconnect-' + randomUUID();
  const control = new LegacyRestoreControl({ ...config, application_name: applicationName }, 'fixture', 1);
  try {
    if (mode === 'restore') await control.lock();
    else if (mode === 'serving') await acquireRestoreServingLease(control.pool);
    else await control.pool.query('SELECT 1');
    const target = await killer.query(
      'SELECT pid FROM pg_stat_activity WHERE datname = current_database() AND usename = current_user AND application_name = $1',
      [applicationName],
    );
    assert.equal(target.rowCount, 1);
    const { pid } = target.rows[0];
    // Do not add a pool error listener: that would hide a missing production handler.
    const removed = new Promise<void>((resolve) => control.pool.once('remove', () => resolve()));
    assert.equal((await killer.query('SELECT pg_terminate_backend($1) AS killed', [pid])).rows[0].killed, true);
    if (mode !== 'idle') {
      await delay(3000);
      throw Error('The lock owner continued running after losing its connection');
    }
    await removed;
    assert.notEqual((await control.pool.query('SELECT pg_backend_pid() AS pid')).rows[0].pid, pid);
  } finally {
    await killer.end();
    await control.pool.end();
  }
}

export function verifyRestoreSessionDisconnects(connectionString: string) {
  for (const mode of ['idle', 'serving', 'restore']) {
    const result = spawnSync(process.execPath, [...process.execArgv, '--input-type=module', '-'], {
      input: `import { runDisconnectScenario } from ${JSON.stringify(import.meta.url)}; await runDisconnectScenario('${mode}', process.env.RIVET_TEST_DISCONNECT_URL);`,
      env: { ...process.env, RIVET_TEST_DISCONNECT_URL: connectionString },
      encoding: 'utf8',
      timeout: 15000,
    });
    if (result.error) throw result.error;
    assert.equal(result.status, mode === 'idle' ? 0 : 1, result.stderr);
    assert.match(result.stderr, mode === 'idle' ? /Idle connection lost/ : /PostgreSQL lock connection lost/);
    assert.doesNotMatch(result.stderr, /Unhandled 'error'/);
  }
}
