import { createHash } from 'node:crypto';
import { Pool, type PoolClient } from 'pg';
import { acquireRecordingStorageLock } from '@valerypopoff/rivet-studio-server-bootstrap/recording-storage.mjs';
import { operatorConnectionConfig } from '../src/operator-storage.js';
import { checkDeploymentIdentity, type InstallationBinding } from '../src/deployment-identity.js';
import { getManagedDbPoolConfig } from '../src/routes/workflows/managed/db.js';
import type { ManagedWorkflowStorageConfig } from '../src/routes/workflows/storage-config.js';
import { isReleaseMaintenanceActive } from '../src/release-maintenance.js';
import { isVmMigrationMaintenanceActive } from '../src/vm-migration-maintenance.js';
import type { TransactionHooks } from '../src/routes/workflows/managed/types.js';

/** Publication uses the lease's own session: losing it cannot leave a second
 * connection free to commit after a transition acquires the coordination lock. */
export function recordingOperatorTransaction(client: PoolClient) {
  return async <T>(run: (client: PoolClient, hooks: TransactionHooks) => Promise<T>): Promise<T> => {
    const committed: Array<() => Promise<void>> = [],
      rolledBack: Array<() => Promise<void>> = [];
    const settled: Array<(outcome: 'committed' | 'rolled-back' | 'unknown') => void> = [];
    let commitAttempted = false;
    const state: { outcome: 'committed' | 'rolled-back' | 'unknown' } = { outcome: 'unknown' };
    try {
      await client.query('BEGIN');
      await client.query("SET LOCAL statement_timeout='15s'; SET LOCAL lock_timeout='5s'");
      const value = await run(client, {
        onCommit: (task) => {
          committed.push(task);
        },
        onRollback: (task) => {
          rolledBack.push(task);
        },
        onSettled: (task) => {
          settled.push(task);
        },
      });
      commitAttempted = true;
      await client.query('COMMIT');
      state.outcome = 'committed';
      return value;
    } catch (error) {
      try {
        await client.query('ROLLBACK');
        if (!commitAttempted) state.outcome = 'rolled-back';
      } catch {
        /* Keep unknown. */
      }
      throw error;
    } finally {
      for (const notify of settled) notify(state.outcome);
      for (const task of state.outcome === 'committed' ? committed : state.outcome === 'rolled-back' ? rolledBack : [])
        await task();
    }
  };
}

export function recordingStorageIdentity(config: ManagedWorkflowStorageConfig): string {
  const db = new URL(config.databaseUrl);
  return createHash('sha256')
    .update(
      JSON.stringify([
        db.hostname,
        db.port,
        db.pathname,
        config.objectStorageEndpoint,
        config.objectStorageRegion,
        config.objectStorageBucket,
        config.objectStoragePrefix,
      ]),
    )
    .digest('hex');
}

export async function recordingStorageRequiredEncodings(pool: Pick<Pool, 'query'>): Promise<string[]> {
  // Parse the final envelope once per key. Regex replacement across the full
  // historical inventory can exceed the operator's fixed statement deadline.
  // Keep malformed envelopes as unknown encodings; never omit their rows.
  const result = await pool.query<{ encoding: string }>(`SELECT DISTINCT
    CASE WHEN key NOT LIKE '%.artifact-v1.%' THEN 'identity'
      WHEN array_length(parts,1)=4
        AND length(parts[1])=64 AND translate(parts[1],'0123456789abcdef','')=''
        AND parts[2]<>'' AND translate(parts[2],'0123456789','')=''
        AND parts[3]<>'' AND translate(parts[3],'0123456789','')=''
      THEN parts[4] ELSE key END AS encoding
    FROM (SELECT recording_blob_key AS key FROM workflow_recordings
      UNION ALL SELECT manifest_json->'row'->>'recordingBlobKey' FROM workflow_run_evidence WHERE manifest_json IS NOT NULL) artifacts
    CROSS JOIN LATERAL string_to_array(split_part(key,'.artifact-v1.',-1),'.') AS parsed(parts)
    WHERE key IS NOT NULL ORDER BY 1`);
  const encodings = result.rows.map((row) => row.encoding);
  if (encodings.some((encoding) => !['identity', 'gzip', 'br'].includes(encoding)))
    throw new Error('An unknown stored recording encoding prevents transition.');
  return encodings;
}

export async function withRecordingOperatorLease<T>(
  config: ManagedWorkflowStorageConfig,
  role: 'converter' | 'transition',
  run: (
    pool: Pool,
    signal: AbortSignal,
    check: () => Promise<void>,
    client: PoolClient,
    installation: InstallationBinding,
  ) => Promise<T>,
  connection?: Pick<ManagedWorkflowStorageConfig, 'databaseUrl' | 'databaseSslMode'>,
) {
  if (role === 'converter' && (isReleaseMaintenanceActive() || isVmMigrationMaintenanceActive()))
    throw new Error('Recompression requires serving mode.');
  const pool = new Pool({ ...operatorConnectionConfig(getManagedDbPoolConfig({ ...config, ...connection })), max: 2 });
  const client = await pool.connect().catch(async (error: unknown) => {
    await pool.end();
    throw error;
  });
  const abort = new AbortController();
  const lost = () => abort.abort(new Error('Recording storage coordination was lost.'));
  client.on('error', lost);
  pool.on('error', lost);
  let unlock: (() => Promise<void>) | undefined;
  let checking: Promise<void> | undefined;
  const check = async () => {
    abort.signal.throwIfAborted();
    checking ??= (async () => {
      try {
        await client.query('SELECT 1');
      } catch (error) {
        lost();
        throw error;
      }
    })().finally(() => {
      checking = undefined;
    });
    await checking;
    abort.signal.throwIfAborted();
  };
  const failures: unknown[] = [];
  let result!: T;
  try {
    // Transitions share the lock so their nested DDL can join the outer wrapper.
    unlock = await acquireRecordingStorageLock(client, role === 'converter' ? 'exclusive' : 'shared');
    const installation = await checkDeploymentIdentity(client, process.env.RIVET_INSTALLATION_ID);
    if (!installation) throw new Error('Installation identity is unavailable.');
    result = await run(pool, abort.signal, check, client, installation);
  } catch (error) {
    failures.push(error);
  } finally {
    // Keep the listener through socket destruction: a terminated PostgreSQL
    // session can emit another error while its failed queries are unwinding.
    // This client is destroyed below, never returned for reuse.
    for (const dispose of [() => checking, unlock, () => client.release(true), () => pool.end()]) {
      try {
        await dispose?.();
      } catch (error) {
        failures.push(error);
      }
    }
  }
  if (failures.length === 1) throw failures[0];
  if (failures.length) throw new AggregateError(failures, 'Recording coordination and cleanup failed.');
  abort.signal.throwIfAborted();
  return result;
}
