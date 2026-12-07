import fs from 'node:fs/promises';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { Pool } from 'pg';
import { CreateBucketCommand, S3Client } from '@aws-sdk/client-s3';
import { migrateManagedWorkflowSchema } from '../routes/workflows/managed/schema-migrations.js';
import { assertManagedWriterSettlement } from './helpers/managed-writer-settlement.js';
import { startManagedHistoryStorage } from './helpers/managed-history-storage.js';

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'rivet-writer-settlement-'));
const previous = { root: process.env.RIVET_APP_DATA_ROOT, schema: process.env.RIVET_MANAGED_WORKFLOW_SCHEMA_MODE };
process.env.RIVET_APP_DATA_ROOT = root;
process.env.RIVET_MANAGED_WORKFLOW_SCHEMA_MODE = 'verify';
let storage: Awaited<ReturnType<typeof startManagedHistoryStorage>> | undefined;
let pool: Pool | undefined;
let s3: S3Client | undefined;
try {
  storage = await startManagedHistoryStorage();
  pool = new Pool({ connectionString: storage.databaseUrl });
  await migrateManagedWorkflowSchema(pool);
  s3 = new S3Client({
    endpoint: storage.objectStorageUrl,
    region: 'us-east-1',
    forcePathStyle: true,
    credentials: { accessKeyId: 'rivet-history', secretAccessKey: 'local-verification-only' },
  });
  await s3.send(new CreateBucketCommand({ Bucket: 'rivet-writer-settlement' }));
  await assertManagedWriterSettlement(
    {
      databaseMode: 'managed',
      databaseUrl: storage.databaseUrl,
      databaseSslMode: 'disable',
      objectStorageEndpoint: storage.objectStorageUrl,
      objectStorageBucket: 'rivet-writer-settlement',
      objectStoragePrefix: 'workflows/',
      objectStorageRegion: 'us-east-1',
      objectStorageForcePathStyle: true,
      objectStorageAccessKeyId: 'rivet-history',
      objectStorageSecretAccessKey: 'local-verification-only',
    },
    pool,
    s3,
  );
} finally {
  await pool?.end();
  s3?.destroy();
  await storage?.close();
  for (const [name, value] of [
    ['RIVET_APP_DATA_ROOT', previous.root],
    ['RIVET_MANAGED_WORKFLOW_SCHEMA_MODE', previous.schema],
  ]) {
    if (value === undefined) delete process.env[name!];
    else process.env[name!] = value;
  }
  assert.equal(path.dirname(root), path.resolve(os.tmpdir()));
  assert.ok(path.basename(root).startsWith('rivet-writer-settlement-'));
  await fs.rm(root, { recursive: true, force: true });
}
