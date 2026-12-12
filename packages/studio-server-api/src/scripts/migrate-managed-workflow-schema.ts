import { Pool } from 'pg';

import { getManagedDbPoolConfig, withManagedDbRetry } from '../routes/workflows/managed/db.js';
import {
  migrateManagedWorkflowSchema,
  verifyManagedWorkflowSchema,
  type ManagedWorkflowSchemaMode,
} from '../routes/workflows/managed/schema-migrations.js';
import {
  getManagedWorkflowStorageConfig,
  getManagedWorkflowStorageConfigFromSettings,
} from '../routes/workflows/storage-config.js';
import { readDeploymentStorageBootstrapSettings } from '../deployment-storage-settings.js';
import { assertVmMigrationTargetMayServe } from '../vm-migration-target-gate.js';
import { assertManagedSchemaMigrationSafe } from '../managed-schema-cutover.js';
import { checkDeploymentIdentity, withDeploymentMigration } from '../deployment-identity.js';

function readCommand(): ManagedWorkflowSchemaMode {
  const command = process.argv[2]?.trim().toLowerCase();
  if (process.argv.length === 3 && (command === 'migrate' || command === 'verify')) return command;
  throw new Error('Usage: migrate-managed-workflow-schema.ts <migrate|verify>');
}

async function main(): Promise<void> {
  const command = readCommand();
  const replicated = process.env.RIVET_DEPLOYMENT_TOPOLOGY === 'replicated';
  const deployment = process.env.RIVET_INSTALLATION_ID;
  if (replicated && command === 'migrate' && !deployment)
    throw new Error('Deployment migration requires an installation identity.');
  const storageConfig = replicated
    ? getManagedWorkflowStorageConfigFromSettings(readDeploymentStorageBootstrapSettings())
    : getManagedWorkflowStorageConfig();
  const config = getManagedDbPoolConfig(storageConfig);
  const pool = new Pool(config);
  try {
    const prepare = async () => {
      await assertVmMigrationTargetMayServe(pool);
      if (command === 'migrate') await assertManagedSchemaMigrationSafe(pool);
      else await checkDeploymentIdentity(pool, deployment);
      return withManagedDbRetry(`managed schema ${command}`, () =>
        command === 'migrate' ? migrateManagedWorkflowSchema(pool) : verifyManagedWorkflowSchema(pool),
      );
    };
    const result = command === 'migrate' ? await withDeploymentMigration(config, deployment, prepare) : await prepare();
    console.log(`[managed-workflow-schema] ${command} succeeded at version ${result.currentVersion}.`);
  } finally {
    await pool.end();
  }
}

main().catch((error) => {
  console.error('[managed-workflow-schema] Command failed:', error);
  process.exitCode = 1;
});
