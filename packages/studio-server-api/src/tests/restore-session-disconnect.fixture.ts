import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { Pool } from 'pg';
import { acquireRestoreServingLease, LegacyRestoreControl } from '../legacy-restore/control.js';

// This fixture terminates only its own connection in the migration harness's disposable database.
export async function runDisconnectScenario(mode: string, connectionString: string) {
  assert.equal(new URL(connectionString).hostname, '127.0.0.1');
  const config = { connectionString, connectionTimeoutMillis: 3000 };
  const killer = new Pool(config);
  const control = new LegacyRestoreControl(config, 'fixture', 1);
  try {
    const client = mode === 'restore' ? await control.lock() : await control.pool.connect();
    if (mode === 'serving') await acquireRestoreServingLease(control.pool, client);
    const { pid } = (await client.query('SELECT pg_backend_pid() AS pid')).rows[0];
    // Do not add a pool error listener: that would hide a missing production handler.
    const removed = new Promise<void>((resolve) => control.pool.once('remove', () => resolve()));
    if (mode === 'idle') client.release();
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
