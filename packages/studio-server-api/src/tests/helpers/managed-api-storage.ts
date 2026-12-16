import { CreateBucketCommand, S3Client } from '@aws-sdk/client-s3';
import { Pool } from 'pg';
import { migrateManagedWorkflowSchema } from '../../routes/workflows/managed/schema-migrations.js';
import { managedHistorySettings, startManagedHistoryStorage } from './managed-history-storage.js';

/** One migrated database and a pre-provisioned, non-default region bucket shared by peer API processes. */
export async function startManagedApiStorage(bucket: string, prefix: string, minioImage?: string) {
  const region = 'eu-west-7';
  // The hosted evaluation worker accepts only specific loopback test database names.
  const storage = await startManagedHistoryStorage({ database: 'rivet_async', region, minioImage });
  const settings = { version: 1, ...managedHistorySettings(storage, bucket, prefix, region) };
  const pool = new Pool({ connectionString: storage.databaseUrl, connectionTimeoutMillis: 1_000 });
  const s3 = new S3Client({
    endpoint: settings.objectStorageEndpoint,
    region,
    forcePathStyle: true,
    credentials: { accessKeyId: settings.storageAccessKeyId, secretAccessKey: settings.storageAccessKey },
  });
  async function close() {
    s3.destroy();
    try {
      await pool.end();
    } finally {
      await storage.close();
    }
  }
  try {
    await migrateManagedWorkflowSchema(pool);
    await s3.send(new CreateBucketCommand({ Bucket: bucket }));
    return { settings, pool, s3, close };
  } catch (error) {
    await close();
    throw error;
  }
}
