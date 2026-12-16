import { parseArgs } from 'node:util';
import { createPostgresPool } from '../src/managed-postgres-pool.js';
import { readInstalledWorkflowStorageConfig } from '../src/operator-storage.js';
import { checkDeploymentIdentity } from '../src/deployment-identity.js';
import { S3ManagedWorkflowBlobStore } from '../src/routes/workflows/managed/blob-store.js';
import { getManagedDbPoolConfig } from '../src/routes/workflows/managed/db.js';
import {
  createManagedWorkflowMaintenance,
  getManagedWorkflowMaintenanceConfig,
} from '../src/routes/workflows/managed/maintenance.js';
import { compactRecordingProjectSnapshots } from './recording-project-compaction.js';
import {
  CURRENT_MANAGED_WORKFLOW_SCHEMA_VERSION,
  verifyManagedWorkflowSchema,
} from '../src/routes/workflows/managed/schema-migrations.js';
import { createManagedWorkflowTransactionRunner } from '../src/routes/workflows/managed/transactions.js';
import { isReleaseMaintenanceActive } from '../src/release-maintenance.js';
import { isVmMigrationMaintenanceActive } from '../src/vm-migration-maintenance.js';

async function main() {
  const { values } = parseArgs({
    options: {
      limit: { type: 'string', default: '100' },
      after: { type: 'string' },
      'workflow-id': { type: 'string' },
      'max-seconds': { type: 'string', default: '30' },
    },
  });
  const limit = Number(values.limit);
  const maxSeconds = Number(values['max-seconds']);
  if (
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > 1000 ||
    !Number.isSafeInteger(maxSeconds) ||
    maxSeconds < 1 ||
    maxSeconds > 120
  ) {
    console.error('Use --limit 1..1000 and --max-seconds 1..120.');
    process.exitCode = 1;
    return;
  }
  if (isReleaseMaintenanceActive() || isVmMigrationMaintenanceActive()) {
    console.error('Recording compaction requires serving mode.');
    process.exitCode = 1;
    return;
  }
  const config = await readInstalledWorkflowStorageConfig();
  const blobStore = new S3ManagedWorkflowBlobStore(config);
  const pool = createPostgresPool({ ...getManagedDbPoolConfig(config), max: 2, statement_timeout: 5000 });
  const maintenance = createManagedWorkflowMaintenance({
    config: getManagedWorkflowMaintenanceConfig(),
    pool,
    blobStore,
  });
  const stop = new AbortController();
  const interrupt = () => stop.abort();
  process.once('SIGINT', interrupt);
  process.once('SIGTERM', interrupt);
  try {
    await checkDeploymentIdentity(pool, process.env.RIVET_INSTALLATION_ID);
    await verifyManagedWorkflowSchema(pool, {
      logger: { log: console.error, warn: console.warn },
      compatibilityWindow: {
        minimumVersion: CURRENT_MANAGED_WORKFLOW_SCHEMA_VERSION,
        maximumVersion: CURRENT_MANAGED_WORKFLOW_SCHEMA_VERSION,
      },
    });
    const signal = AbortSignal.any([stop.signal, AbortSignal.timeout(maxSeconds * 1000)]);
    await blobStore.checkHealth({ signal, timeoutMs: maxSeconds * 1000 });
    const { withTransaction } = createManagedWorkflowTransactionRunner({ pool, initialize: async () => {} });
    console.log(
      JSON.stringify(
        await compactRecordingProjectSnapshots(
          { pool, blobStore, maintenance, withTransaction },
          { limit, after: values.after, workflowId: values['workflow-id'], signal },
        ),
      ),
    );
  } finally {
    process.removeListener('SIGINT', interrupt);
    process.removeListener('SIGTERM', interrupt);
    blobStore.dispose();
    await pool.end();
  }
}

main().catch(() => {
  console.error('Recording compaction stopped. Check the storage connection and installation state before resuming.');
  process.exitCode = 1;
});
