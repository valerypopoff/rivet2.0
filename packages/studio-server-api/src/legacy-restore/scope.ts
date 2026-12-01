import type { Pool, PoolClient } from 'pg';
import { HeadObjectCommand, PutObjectCommand, DeleteObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { randomUUID } from 'node:crypto';
import type { ManagedWorkflowStorageConfig } from '../routes/workflows/storage-config.js';
import { MANAGED_BUNDLE_RESTORE_GUARDS } from '../routes/workflows/managed/bundle-schema.js';
import { RECORDING_EVIDENCE_RESTORE_GUARDS } from '../routes/workflows/managed/recording-evidence-schema.js';
import {
  createManagedWorkflowS3ClientConfig,
  isManagedWorkflowArtifactObjectKey,
  isRecordingProjectSnapshotKey,
} from '../routes/workflows/managed/blob-store.js';

/** Schema owners, not a prefix scan or CASCADE. Control and migration history are deliberately absent. */
export const LEGACY_RESTORE_TABLES = [
  'workflow_events',
  'workflow_event_run_results',
  'workflow_namespace_receipts',
  'workflow_folders',
  'workflows',
  'workflow_revisions',
  'workflow_published_versions',
  'workflow_endpoint_releases',
  'workflow_endpoint_release_projects',
  'workflow_endpoints',
  'workflow_web_apps',
  'workflow_recordings',
  'workflow_recording_project_snapshots',
  'workflow_recording_project_compaction',
  'workflow_run_evidence',
  'evaluation_library',
  'evaluation_library_imports',
  'evaluation_runs',
  'evaluation_recordings',
  'evaluation_dataset_snapshots',
  'evaluation_hosted_runs',
  'evaluation_hosted_trial_jobs',
  'evaluation_hosted_trial_attempts',
  'llm_profile_health',
  'managed_maintenance_leases',
  'managed_object_deletion_outbox',
  'managed_reconciliation_state',
  'managed_reconciliation_findings',
  'runtime_library_jobs',
  'runtime_library_job_logs',
  'runtime_library_releases',
  'runtime_library_activation',
  'runtime_library_replica_status',
  'web_app_action_runs',
  'web_app_action_run_events',
  'web_app_action_cancel_commands',
  'rivet_schedules',
  'rivet_schedule_runs',
  'rivet_schedule_installation',
  'rivet_schedule_requests',
  'app_settings',
  'rivet_vm_migration_gate',
] as const;

export const LEGACY_RESTORE_GUARDS = [...MANAGED_BUNDLE_RESTORE_GUARDS, ...RECORDING_EVIDENCE_RESTORE_GUARDS];

export type RestoreObject = { key: string; versionId?: string; etag: string };

export async function preflightRestorePermissions(pool: Pool, config: ManagedWorkflowStorageConfig) {
  const tables = await existingRestoreTables(pool);
  await assertRestoreTableBoundary(pool, tables);
  // has_table_privilege with a comma list means ANY, not ALL. Check each privilege separately.
  for (const permission of ['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) {
    const result = await pool.query(
      `SELECT tablename FROM pg_catalog.pg_tables WHERE schemaname='public' AND tablename=ANY($1::text[])
      AND NOT has_table_privilege(current_user,quote_ident(schemaname)||'.'||quote_ident(tablename),$2)`,
      [tables, permission],
    );
    if (result.rowCount) throw new Error('Restore database permissions are incomplete.');
  }
  // Fresh probes are operation-owned. Both artifact families need conditional/version deletion support.
  const s3 = new S3Client(createManagedWorkflowS3ClientConfig(config));
  try {
    for (const prefix of [config.objectStoragePrefix, 'runtime-libraries/']) {
      const key = prefix + 'restore-preflight/' + randomUUID();
      const written = await s3.send(
        new PutObjectCommand({
          Bucket: config.objectStorageBucket,
          Key: key,
          Body: 'rivet restore permission probe',
          IfNoneMatch: '*',
        }),
      );
      if (!written.ETag) throw new Error('Restore storage probe has no identity.');
      await s3.send(
        new DeleteObjectCommand({
          Bucket: config.objectStorageBucket,
          Key: key,
          ...(written.VersionId ? { VersionId: written.VersionId } : { IfMatch: written.ETag }),
        }),
      );
    }
  } finally {
    s3.destroy();
  }
}
export function validateRestoreObjectKey(prefix: string, relative: string, family: 'workflow' | 'runtime'): string {
  if (
    !prefix ||
    !prefix.endsWith('/') ||
    prefix.startsWith('/') ||
    prefix.includes('\\') ||
    prefix
      .split('/')
      .slice(0, -1)
      .some((p) => !p || p === '.' || p === '..')
  )
    throw new Error('Unsafe storage namespace.');
  if (
    family === 'workflow'
      ? !isManagedWorkflowArtifactObjectKey(relative)
      : !/^releases\/[a-zA-Z0-9_-]+\/release\.tar$/.test(relative)
  )
    throw new Error('Unrecognized owned artifact reference.');
  if (relative.includes('\\') || relative.split('/').some((p) => !p || p === '.' || p === '..'))
    throw new Error('Unsafe artifact reference.');
  return prefix + relative;
}

export async function existingRestoreTables(client: Pool | PoolClient): Promise<string[]> {
  const rows = (
    await client.query<{ tablename: string }>(
      "SELECT tablename FROM pg_catalog.pg_tables WHERE schemaname='public' AND tablename=ANY($1::text[])",
      [LEGACY_RESTORE_TABLES],
    )
  ).rows;
  const present = new Set(rows.map((r) => r.tablename));
  return LEGACY_RESTORE_TABLES.filter((table) => present.has(table)).sort();
}

/** Cross-boundary dependencies and custom triggers can mutate unrelated tables: refuse them before any deletion. */
export async function assertRestoreTableBoundary(client: Pool | PoolClient, tables: readonly string[]): Promise<void> {
  const dependencies = await client.query(
    `SELECT 1 FROM pg_catalog.pg_constraint c
    JOIN pg_catalog.pg_class source ON source.oid=c.conrelid JOIN pg_catalog.pg_namespace sn ON sn.oid=source.relnamespace
    JOIN pg_catalog.pg_class target ON target.oid=c.confrelid JOIN pg_catalog.pg_namespace tn ON tn.oid=target.relnamespace
    WHERE c.contype='f' AND (
      (sn.nspname='public' AND source.relname=ANY($1::text[]) AND NOT(tn.nspname='public' AND target.relname=ANY($1::text[]))) OR
      (tn.nspname='public' AND target.relname=ANY($1::text[]) AND NOT(sn.nspname='public' AND source.relname=ANY($1::text[])))) LIMIT 1`,
    [tables],
  );
  const triggers = await client.query(
    `SELECT 1 FROM pg_catalog.pg_trigger t JOIN pg_catalog.pg_class c ON c.oid=t.tgrelid
    JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
    JOIN pg_catalog.pg_proc p ON p.oid=t.tgfoid
    JOIN pg_catalog.pg_namespace pn ON pn.oid=p.pronamespace
    JOIN pg_catalog.pg_language language ON language.oid=p.prolang
    WHERE NOT t.tgisinternal AND n.nspname='public' AND c.relname=ANY($1::text[])
    AND NOT EXISTS (
      SELECT 1 FROM jsonb_to_recordset($2::jsonb)
        AS owned(name text, table_name text, function_name text, definition text, source text)
      WHERE t.tgname=owned.name AND c.relname=owned.table_name
        AND pn.nspname='public' AND p.proname=owned.function_name AND p.prosrc=owned.source
        AND language.lanname='plpgsql' AND NOT p.prosecdef AND p.proconfig IS NULL
        AND p.pronargs=0 AND p.prorettype='pg_catalog.trigger'::regtype
        AND t.tgenabled='O' AND pg_get_triggerdef(t.oid, true)=owned.definition
    ) LIMIT 1`,
    [tables, JSON.stringify(LEGACY_RESTORE_GUARDS)],
  );
  const policies = await client.query(
    `SELECT 1 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='public' AND c.relname=ANY($1::text[]) AND (c.relrowsecurity OR c.relkind<>'r') LIMIT 1`,
    [tables],
  );
  const inheritance = await client.query(
    `SELECT 1 FROM pg_catalog.pg_inherits i JOIN pg_catalog.pg_class parent ON parent.oid=i.inhparent
    JOIN pg_catalog.pg_namespace pn ON pn.oid=parent.relnamespace
    JOIN pg_catalog.pg_class child ON child.oid=i.inhrelid JOIN pg_catalog.pg_namespace cn ON cn.oid=child.relnamespace
    WHERE (pn.nspname='public' AND parent.relname=ANY($1::text[])) OR
      (cn.nspname='public' AND child.relname=ANY($1::text[])) LIMIT 1`,
    [tables],
  );
  if (dependencies.rowCount || triggers.rowCount || policies.rowCount || inheritance.rowCount)
    throw new Error('Application tables have unrecognized external dependencies or triggers.');
}

export async function captureRestoreObjects(
  pool: Pool,
  config: ManagedWorkflowStorageConfig,
): Promise<RestoreObject[]> {
  const tables = await existingRestoreTables(pool);
  await assertRestoreTableBoundary(pool, tables);
  if (
    config.objectStoragePrefix === 'runtime-libraries/' ||
    config.objectStoragePrefix.startsWith('runtime-libraries/') ||
    'runtime-libraries/'.startsWith(config.objectStoragePrefix)
  )
    throw new Error('Storage namespaces overlap.');
  const keys = new Map<string, boolean>();
  const addArtifact = (reference: unknown, expectedRoot: string, required = true) => {
    if (reference == null) return;
    if (typeof reference !== 'string') throw new Error('Invalid artifact reference.');
    if (!reference.startsWith(expectedRoot)) throw new Error('Artifact reference belongs to a different resource.');
    const key = validateRestoreObjectKey(config.objectStoragePrefix, reference, 'workflow');
    keys.set(key, required || keys.get(key) === true);
  };
  const snapshotOwners = new Map<string, string>();
  if (tables.includes('workflow_recording_project_snapshots')) {
    const snapshots = await pool.query<{ workflow_id: string; object_key: string; state: string }>(
      'SELECT workflow_id,object_key,state FROM public.workflow_recording_project_snapshots',
    );
    for (const row of snapshots.rows) {
      if (!isRecordingProjectSnapshotKey(row.object_key)) throw new Error('Invalid recording project snapshot key.');
      addArtifact(row.object_key, `${row.workflow_id}/`, row.state === 'verified');
      snapshotOwners.set(row.object_key, row.workflow_id);
    }
  }
  const addRecordingArtifact = (
    workflowId: string,
    recordingId: string,
    kind: string,
    key: unknown,
    required: boolean,
  ) => {
    if (typeof key === 'string' && isRecordingProjectSnapshotKey(key)) {
      if (kind !== 'replay_project_blob_key' || snapshotOwners.get(key) !== workflowId)
        throw new Error('Shared recording project belongs to a different resource.');
      addArtifact(key, `${workflowId}/`, required);
    } else {
      addArtifact(key, `${workflowId}/recordings/${recordingId}/`, required);
    }
  };
  const sources: Array<[string, string[]]> = [
    ['workflow_revisions', ['project_blob_key', 'dataset_blob_key']],
    ['workflow_recordings', ['recording_blob_key', 'replay_project_blob_key', 'replay_dataset_blob_key']],
  ];
  for (const [table, columns] of sources) {
    if (!tables.includes(table)) continue;
    // Column names come exclusively from this owner's closed declaration.
    const identity = table === 'workflow_revisions' ? 'workflow_id, revision_id' : 'workflow_id, recording_id';
    const rows = await pool.query(`SELECT ${identity}, ${columns.join(',')} FROM public.${table}`);
    for (const row of rows.rows) {
      const expectedRoot = `${row.workflow_id}/${table === 'workflow_revisions' ? 'revisions' : 'recordings'}/${row.revision_id ?? row.recording_id}/`;
      for (const column of columns) {
        if (table === 'workflow_recordings')
          addRecordingArtifact(row.workflow_id, row.recording_id, column, row[column], true);
        else addArtifact(row[column], expectedRoot);
      }
    }
  }
  if (snapshotOwners.size && tables.includes('workflow_run_evidence')) {
    // Uploads can still be incomplete at a frozen backup point. Capture
    // the objects that survived under the pending shared manifest.
    const pending = await pool.query<{
      workflow_id: string;
      run_id: string;
      project_key: string;
      recording_key: string;
      dataset_key: string | null;
    }>(
      `SELECT workflow_id,run_id,manifest_json->'row'->>'replayProjectBlobKey' AS project_key,
              manifest_json->'row'->>'recordingBlobKey' AS recording_key,
              manifest_json->'row'->>'replayDatasetBlobKey' AS dataset_key
       FROM public.workflow_run_evidence WHERE availability IN ('pending','unavailable')
         AND manifest_json ? 'replayProjectDigest'`,
    );
    for (const row of pending.rows) {
      addRecordingArtifact(row.workflow_id, row.run_id, 'replay_project_blob_key', row.project_key, false);
      addRecordingArtifact(row.workflow_id, row.run_id, 'recording_blob_key', row.recording_key, false);
      addRecordingArtifact(row.workflow_id, row.run_id, 'replay_dataset_blob_key', row.dataset_key, false);
    }
  }
  if (tables.includes('workflow_endpoint_release_projects')) {
    // A pin outlives its source revision. The manifest identifies its original project.
    const { rows } = await pool.query<{
      workflow_id: string | null;
      revision_id: string;
      project_blob_key: string;
      dataset_blob_key: string | null;
    }>(`
      SELECT owner.workflow_id, pin.revision_id, pin.project_blob_key, pin.dataset_blob_key
      FROM public.workflow_endpoint_release_projects pin
      JOIN public.workflow_endpoint_releases release USING (release_id)
      LEFT JOIN LATERAL (
        SELECT min(project->>'projectId') AS workflow_id
        FROM jsonb_array_elements(release.manifest->'projects') AS projects(project)
        WHERE release.manifest->'version' = '1'::jsonb AND project->>'artifactId' = pin.revision_id
        HAVING count(*) = 1
      ) owner ON true
    `);
    for (const row of rows) {
      if (!row.workflow_id) throw new Error('Captured endpoint artifact has no unique project owner.');
      const expectedRoot = `${row.workflow_id}/revisions/${row.revision_id}/`;
      addArtifact(row.project_blob_key, expectedRoot);
      addArtifact(row.dataset_blob_key, expectedRoot);
    }
  }
  if (!keys.size) return [];
  const s3 = new S3Client(createManagedWorkflowS3ClientConfig(config));
  try {
    const objects: RestoreObject[] = [];
    for (const key of [...keys.keys()].sort()) {
      const head = await s3
        .send(new HeadObjectCommand({ Bucket: config.objectStorageBucket, Key: key }))
        .catch((error: unknown) => {
          if (
            !keys.get(key) &&
            (error as { $metadata?: { httpStatusCode?: number } })?.$metadata?.httpStatusCode === 404
          )
            return null;
          throw error;
        });
      if (!head) continue;
      if (!head.ETag) throw new Error('Referenced artifact has no stable identity.');
      if (
        head.ObjectLockLegalHoldStatus === 'ON' ||
        (head.ObjectLockRetainUntilDate && head.ObjectLockRetainUntilDate.getTime() > Date.now())
      )
        throw new Error('Referenced artifact is protected by object retention.');
      // Capture only the authoritative current version. Never enumerate or delete unrelated historical versions.
      objects.push({ key, etag: head.ETag, ...(head.VersionId ? { versionId: head.VersionId } : {}) });
    }
    return objects;
  } finally {
    s3.destroy();
  }
}

export async function clearRestoreObjects(
  config: ManagedWorkflowStorageConfig,
  objects: readonly RestoreObject[],
): Promise<void> {
  for (const object of objects) {
    const family = object.key.startsWith('runtime-libraries/') ? 'runtime' : 'workflow';
    const prefix = family === 'runtime' ? 'runtime-libraries/' : config.objectStoragePrefix;
    if (
      !object.key.startsWith(prefix) ||
      validateRestoreObjectKey(prefix, object.key.slice(prefix.length), family) !== object.key
    )
      throw new Error('Deletion inventory escapes this installation.');
  }
  // Runtime archives have a fixed bucket-global prefix and may use content-derived migration IDs.
  // Catalog references cannot prove exclusive installation ownership; reset their rows, never these objects.
  const deleting = objects.filter((object) => !object.key.startsWith('runtime-libraries/'));
  if (!deleting.length) return;
  const s3 = new S3Client(createManagedWorkflowS3ClientConfig(config));
  try {
    for (const object of deleting) {
      const head = await s3
        .send(
          new HeadObjectCommand({
            Bucket: config.objectStorageBucket,
            Key: object.key,
            ...(object.versionId ? { VersionId: object.versionId } : {}),
          }),
        )
        .catch((error) => {
          if (error?.$metadata?.httpStatusCode === 404) return null;
          throw error;
        });
      if (head && head.ETag !== object.etag) throw new Error('Artifact changed after restore inventory.');
      if (head)
        await s3.send(
          new DeleteObjectCommand({
            Bucket: config.objectStorageBucket,
            Key: object.key,
            ...(object.versionId ? { VersionId: object.versionId } : { IfMatch: object.etag }),
          }),
        );
    }
  } finally {
    s3.destroy();
  }
}

export async function clearRestoreTables(pool: Pool): Promise<void> {
  const client = await pool.connect();
  let discard = false;
  try {
    await client.query('BEGIN');
    const tables = await existingRestoreTables(client);
    if (tables.length)
      await client.query(`LOCK TABLE ${tables.map((t) => `public."${t}"`).join(', ')} IN ACCESS EXCLUSIVE MODE`);
    await assertRestoreTableBoundary(client, tables);
    if (tables.length) await client.query(`TRUNCATE TABLE ${tables.map((t) => `public."${t}"`).join(', ')} RESTRICT`);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {
      discard = true;
    });
    throw error;
  } finally {
    client.release(discard);
  }
}
