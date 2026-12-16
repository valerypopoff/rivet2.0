import { existsSync } from 'node:fs';
import path from 'node:path';
import { config as loadDotEnv } from 'dotenv';
import { S3Client } from '@aws-sdk/client-s3';
import { deleteManagedObjectBatch, listManagedObjectPages } from '../managed-object-cleanup.js';
import type { Pool } from 'pg';
import { createPostgresPool } from '../managed-postgres-pool.js';

import { readInstalledWorkflowStorageConfig } from '../operator-storage.js';
import { initializeDeploymentIdentity } from '../deployment-identity.js';
import type { ManagedWorkflowStorageConfig } from '../routes/workflows/storage-config.js';
import { createManagedWorkflowS3ClientConfig } from '../routes/workflows/managed/blob-store.js';
import { getManagedDbPoolConfig } from '../routes/workflows/managed/db.js';

const WORKFLOW_TABLES = [
  'workflow_run_evidence',
  'workflow_recordings',
  'workflow_recording_project_snapshots',
  'workflow_recording_project_compaction',
  'workflow_endpoints',
  'workflow_web_apps',
  'workflow_revisions',
  'workflows',
  'workflow_folders',
  'workflow_namespace_receipts',
] as const;

function loadNearestEnvFile(startDir: string): void {
  let currentDir = path.resolve(startDir);

  while (true) {
    for (const fileName of ['.env', '.env.dev']) {
      const candidate = path.join(currentDir, fileName);
      if (existsSync(candidate)) {
        loadDotEnv({ path: candidate });
        return;
      }
    }

    const parentDir = path.dirname(currentDir);
    if (parentDir === currentDir) {
      return;
    }

    currentDir = parentDir;
  }
}

function normalizePrefix(prefix: string): string {
  const trimmed = prefix.trim().replace(/^\/+/, '');
  if (!trimmed) {
    return '';
  }

  return trimmed.endsWith('/') ? trimmed : `${trimmed}/`;
}

async function deleteManagedObjects(config: ManagedWorkflowStorageConfig): Promise<number> {
  const prefix = normalizePrefix(config.objectStoragePrefix);

  if (!prefix) {
    throw new Error('Refusing to wipe object storage because the managed storage prefix is empty.');
  }

  const client = new S3Client(createManagedWorkflowS3ClientConfig(config));
  let deletedCount = 0;
  try {
    for await (const page of listManagedObjectPages(client, config.objectStorageBucket, prefix)) {
      deletedCount += await deleteManagedObjectBatch(
        client,
        config.objectStorageBucket,
        prefix,
        page.map((object) => object.key),
      );
    }
  } finally {
    client.destroy();
  }

  return deletedCount;
}

async function truncateManagedTables(pool: Pool): Promise<number> {
  const result = await pool.query<{ tablename: string }>(
    `
      SELECT tablename
      FROM pg_tables
      WHERE schemaname = 'public'
        AND tablename = ANY($1::text[])
    `,
    [WORKFLOW_TABLES],
  );

  const existingTables = WORKFLOW_TABLES.filter((tableName) =>
    result.rows.some((row) => row.tablename === tableName),
  );

  if (existingTables.length === 0) {
    return 0;
  }

  await pool.query(`TRUNCATE TABLE ${existingTables.map((tableName) => `"${tableName}"`).join(', ')} CASCADE`);
  return existingTables.length;
}

async function main() {
  loadNearestEnvFile(process.cwd());

  if (!process.argv.includes('--yes')) {
    console.error('Refusing to nuke managed workflow storage without --yes.');
    console.error('Run: yarn studio-server:workflow-storage:dangerously-nuke-managed-state --yes');
    process.exit(1);
  }

  const config = await readInstalledWorkflowStorageConfig();
  const pool = createPostgresPool(getManagedDbPoolConfig(config));
  try {
    // Confirm the actual workflow catalog before deleting any objects.
    await initializeDeploymentIdentity(pool);
    const deletedObjects = await deleteManagedObjects(config);
    const truncatedTables = await truncateManagedTables(pool);

    console.log(`[workflow-storage:nuke] Deleted ${deletedObjects} object(s) from managed storage.`);
    console.log(`[workflow-storage:nuke] Truncated ${truncatedTables} workflow table(s).`);
    console.log('[workflow-storage:nuke] Managed workflow storage is now empty.');
  } finally {
    await pool.end();
  }
}

main().catch((error) => {
  console.error(`[workflow-storage:nuke] ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
