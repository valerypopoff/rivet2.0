import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand, type S3Client } from '@aws-sdk/client-s3';
import { ManagedWorkflowBackend } from '../../routes/workflows/managed/backend.js';
import { S3ManagedWorkflowBlobStore } from '../../routes/workflows/managed/blob-store.js';
import type { ManagedWorkflowStorageConfig } from '../../routes/workflows/storage-config.js';
import { createDeferred } from './managed-backend-harness.js';

/** Real storage owner and maintenance worker, with only its S3 request held. */
export async function assertManagedWriterSettlement(config: ManagedWorkflowStorageConfig, pool: Pool, s3: S3Client) {
  const store = new S3ManagedWorkflowBlobStore(config);
  const key = `writer-settlement/${randomUUID()}`;
  const entered = createDeferred<void>();
  const release = createDeferred<void>();
  const originalDelete = store.delete.bind(store);
  store.delete = async (objectKey) => {
    if (objectKey === key) {
      entered.resolve();
      await release.promise;
    }
    await originalDelete(objectKey);
  };
  const previous = process.env.RIVET_MANAGED_MAINTENANCE_ENABLED;
  let backend: ManagedWorkflowBackend;
  try {
    process.env.RIVET_MANAGED_MAINTENANCE_ENABLED = 'true';
    backend = new ManagedWorkflowBackend(config, store);
  } finally {
    if (previous === undefined) delete process.env.RIVET_MANAGED_MAINTENANCE_ENABLED;
    else process.env.RIVET_MANAGED_MAINTENANCE_ENABLED = previous;
  }
  let maintenance: Promise<void> | undefined;
  let drain: Promise<void> | undefined;
  let timer: NodeJS.Timeout | undefined;
  let holder: string | undefined;
  let failure: unknown;
  const object = { Bucket: config.objectStorageBucket, Key: (config.objectStoragePrefix ?? 'workflows/') + key };
  const lateKey = key + '-late';
  const lateObject = { ...object, Key: object.Key + '-late' };
  try {
    await backend.initialize();
    holder = (
      await pool.query(
        "SELECT holder_id FROM managed_maintenance_leases WHERE lease_name='managed-workflow-maintenance'",
      )
    ).rows[0]?.holder_id;
    assert.ok(holder, 'The test backend must own the actual maintenance lease');
    await s3.send(new PutObjectCommand({ ...object, Body: 'owned writer fixture' }));
    await pool.query(
      `INSERT INTO managed_object_deletion_outbox(object_key,domain,next_attempt_at,enqueued_at)
       VALUES ($1,'workflow-recording-deletion',NOW(),'2000-01-01')`,
      [key],
    );
    maintenance = backend.recordings.cleanupWorkflowRecordingStorage();
    await Promise.race([
      entered.promise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(Error('Maintenance did not reach the held write')), 5000);
      }),
    ]);
    clearTimeout(timer);
    drain = backend.drain();
    const observed = await Promise.race([
      drain.then(() => 'premature-drain'),
      new Promise<string>((resolve) => {
        timer = setTimeout(() => resolve('write-still-held'), 250);
      }),
    ]);
    clearTimeout(timer);
    assert.equal(observed, 'write-still-held', 'Storage drain returned while its own maintenance could still write');
    release.resolve();
    await Promise.all([maintenance, drain]);
    assert.equal(
      (await pool.query('SELECT status FROM managed_object_deletion_outbox WHERE object_key=$1', [key])).rows[0].status,
      'completed',
    );
    // Read-only health and an explicit later pass cannot restart maintenance.
    await s3.send(new PutObjectCommand({ ...lateObject, Body: 'still pending' }));
    await pool.query(
      "INSERT INTO managed_object_deletion_outbox(object_key,domain) VALUES ($1,'workflow-recording-deletion')",
      [lateKey],
    );
    await backend.checkHealth();
    await backend.recordings.cleanupWorkflowRecordingStorage();
    assert.equal(
      (await pool.query('SELECT status FROM managed_object_deletion_outbox WHERE object_key=$1', [lateKey])).rows[0]
        .status,
      'pending',
    );
    assert.equal(await (await s3.send(new GetObjectCommand(lateObject))).Body!.transformToString(), 'still pending');
    console.log(JSON.stringify({ stage: 'backend-writer-barrier', outcome: 'passed' }));
  } catch (error) {
    failure = error;
  } finally {
    clearTimeout(timer);
    release.resolve();
    await Promise.allSettled([maintenance, drain]);
    const errors: unknown[] = [];
    const cleanup = async (operation: () => Promise<unknown>) => {
      try {
        await operation();
      } catch (error) {
        errors.push(error);
      }
    };
    await cleanup(() => backend.dispose());
    await cleanup(() =>
      pool.query('DELETE FROM managed_object_deletion_outbox WHERE object_key=ANY($1::text[])', [[key, lateKey]]),
    );
    await cleanup(() => s3.send(new DeleteObjectCommand(object)));
    await cleanup(() => s3.send(new DeleteObjectCommand(lateObject)));
    if (holder)
      await cleanup(() =>
        pool.query(
          "DELETE FROM managed_maintenance_leases WHERE lease_name='managed-workflow-maintenance' AND holder_id=$1",
          [holder],
        ),
      );
    if (failure && !errors.length) throw failure;
    if (errors.length)
      throw new AggregateError([...(failure ? [failure] : []), ...errors], 'Writer fixture cleanup failed');
  }
}
