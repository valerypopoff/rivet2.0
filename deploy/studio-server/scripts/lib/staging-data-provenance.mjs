import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { acknowledgeStagingRecoveryCheckpoint, assertRecoveryCheckpoint } from './staging-recovery-checkpoint.mjs';
import { stagingDataProvenanceOrigin } from './staging-bootstrap-origin.mjs';
export { stagingDataProvenanceOrigin } from './staging-bootstrap-origin.mjs';
import { qualificationHash } from './runtime-qualification-execution.mjs';
import { imageReference } from './kubernetes-managed-provider-gate-config.mjs';
import { fixtureNamespaceReceiptIds } from './fixture-namespace-receipts.mjs';
import { KubernetesExecFailed, KubernetesExecOutcomeUnknown } from './execution-autoscaler-kubernetes.mjs';
import { selectHaBrowserContract } from './ha-release-evidence.mjs';
import {
  checkedRetainedDataHistory,
  retainedDataHistoryFromProof,
  retainedHistoryTables,
} from './retained-data-history.mjs';
import {
  assertOwnedStagingOutbox,
  liveStagingProjectScopes,
  stagingArtifactIdentity,
  stagingConfigurationTables,
  stagingOwnershipDiagnostic,
} from './staging-object-ownership.mjs';

// The same explicit classification governs collection and settlement. These
// observations never establish application data ownership or preservation.
export const stagingObservationTables = Object.freeze([
  'resource_monitoring_instances',
  'resource_monitoring_minutes',
  'managed_maintenance_leases',
  'managed_reconciliation_state',
  // Scanner observations, including diagnostic subject keys, are not blob
  // references or deletion authority. Actual data and outbox checks stay separate.
  'managed_reconciliation_findings',
  'runtime_library_replica_status',
]);
export const isStagingObservationTable = (table) => stagingObservationTables.includes(table);

// Runs only in the isolated staging backend. No values, credentials or event
// bodies are returned. A future table is not automatically deletion-owned.
export async function stagingDataMetadata(historyOwners = [], observationTables = stagingObservationTables) {
  const load = globalThis['require']; // Resolved by node -e in the backend, never by the actor bundler.
  const { Client } = load('pg');
  const { S3Client, ListObjectsV2Command, ListBucketsCommand } = load('@aws-sdk/client-s3');
  const { createHash } = load('node:crypto');
  const a = load('node:assert/strict'),
    e = process.env;
  a.equal(e.RIVET_DEPLOYMENT_DATABASE_HOST, 'release-gate-postgres');
  a.equal(e.RIVET_DEPLOYMENT_DATABASE_NAME, 'rivet');
  const u = new URL(e.RIVET_DEPLOYMENT_STORAGE_ENDPOINT);
  a.equal(u.hostname, 'release-gate-minio');
  a.equal(e.RIVET_DEPLOYMENT_STORAGE_BUCKET, 'rivet-release-gate');
  const prefix = e.RIVET_DEPLOYMENT_STORAGE_PREFIX || 'workflows/';
  a.ok(!prefix.startsWith('/') && !prefix.includes('\\') && prefix.endsWith('/'));
  a.ok(
    prefix
      .slice(0, -1)
      .split('/')
      .every((part) => part && part !== '.' && part !== '..'),
  );
  const db = new Client({
    host: 'release-gate-postgres',
    database: 'rivet',
    port: 5432,
    user: e.RIVET_DEPLOYMENT_DATABASE_USERNAME,
    password: e.RIVET_DEPLOYMENT_DATABASE_PASSWORD,
    connectionTimeoutMillis: 5000,
    query_timeout: 10000,
  });
  const s3 = new S3Client({
    endpoint: u.origin,
    region: e.RIVET_DEPLOYMENT_STORAGE_REGION,
    forcePathStyle: true,
    maxAttempts: 1,
    credentials: {
      accessKeyId: e.RIVET_DEPLOYMENT_STORAGE_ACCESS_KEY_ID,
      secretAccessKey: e.RIVET_DEPLOYMENT_STORAGE_ACCESS_KEY,
    },
  });
  const result = { storagePrefix: prefix, tables: {}, objects: [], pendingPersistence: 0 },
    deadline = AbortSignal.timeout(90000);
  const actions = [];
  a.ok(Array.isArray(historyOwners) && historyOwners.length <= 50000);
  const retainedActions = new Map(historyOwners);
  a.equal(retainedActions.size, historyOwners.length, 'Duplicate retained action identity');
  for (const [key, owner] of retainedActions) {
    a.match(key, /^[a-f0-9]{64}$/);
    a.ok(typeof owner === 'string' && owner && owner.length <= 128);
  }
  let count = 0;
  let stage = 'database-connect',
    table = null,
    rowsRead = 0;
  let serializedBytes;
  const hash = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
  try {
    await db.connect();
    await db.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    await db.query("SET LOCAL statement_timeout='5s'");
    stage = 'table-inventory';
    const names = (await db.query("SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename")).rows;
    a.ok(names.length > 0 && names.length <= 128);
    a.ok(
      names.some(({ tablename }) => tablename === 'workflow_run_evidence'),
      'Missing recording persistence ledger',
    );
    for (const { tablename } of names) {
      deadline.throwIfAborted();
      a.match(tablename, /^[a-z][a-z0-9_]*$/);
      stage = 'table-rows';
      table = tablename;
      rowsRead = 0;
      if (observationTables.includes(tablename)) {
        stage = 'table-schema';
        const columns = (
          await db.query(
            "SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name=$1",
            [tablename],
          )
        ).rows;
        a.ok(columns.length > 0 && columns.length <= 128, 'Incomplete observation table schema');
        a.ok(
          columns.every(
            ({ column_name }) =>
              typeof column_name === 'string' &&
              /^[a-z][a-z0-9_]{0,62}$/.test(column_name) &&
              !column_name.endsWith('_blob_key') &&
              column_name !== 'object_key',
          ),
          'Unexpected object reference column in observation table',
        );
        if (tablename === 'managed_reconciliation_findings') {
          a.equal(
            columns
              .map(({ column_name }) => column_name)
              .sort()
              .join(','),
            [
              'domain',
              'kind',
              'subject_key',
              'first_seen_at',
              'last_seen_at',
              'last_observed_generation',
              'last_completed_observed_generation',
              'consecutive_complete_scans',
              'resolved_at',
            ]
              .sort()
              .join(','),
            'Reconciliation findings schema changed',
          );
        }
        result.tables[tablename] = [];
        continue;
      }
      const rows = (await db.query(`SELECT to_jsonb(t) AS row FROM public."${tablename}" t LIMIT 10001`)).rows;
      rowsRead = rows.length;
      count += rows.length;
      a.ok(rows.length <= 10000 && count <= 50000, 'Incomplete staging database inventory');
      result.tables[tablename] = rows
        .map(({ row }) => {
          const metadata = { hash: hash(row) };
          if (tablename === 'workflow_run_evidence') {
            a.ok(
              ['pending', 'available', 'unavailable', 'deleted'].includes(row.availability),
              'Unknown recording persistence state',
            );
            if (row.availability === 'pending') result.pendingPersistence++;
          }
          const identityFields = {
            web_app_action_runs: ['run_id', 'owner_scope'],
            workflow_recordings: ['recording_id', 'workflow_id'],
            workflow_run_evidence: ['run_id', 'workflow_id'],
            workflow_recording_project_snapshots: ['workflow_id', 'digest', 'object_key'],
            workflow_events: ['event_id', 'project_id', 'root_project_id', 'operation_id'],
            workflow_event_run_results: ['source', 'root_project_id', 'root_run_id'],
          }[tablename];
          if (identityFields) {
            a.ok(
              identityFields.every((key) => row[key] !== undefined && row[key] !== null),
              'Incomplete history identity',
            );
            metadata.identity = hash([tablename, ...identityFields.map((key) => row[key])]);
          }
          for (const field of [
            'workflow_id',
            'project_id',
            'root_project_id',
            'revision_id',
            'current_draft_revision_id',
            'slug',
            'namespace_id',
            'relative_path',
            'parent_relative_path',
            'recording_id',
            'run_id',
            'release_id',
            'operation_id',
            'expires_at',
          ])
            if (row[field] !== undefined) metadata[field] = row[field];
          if (tablename === 'app_settings' && row.setting_key === 'runtime limit')
            metadata.setting_key = 'runtime limit'; // Only this known reconciliation key; never values.
          if (tablename === 'workflow_revisions')
            metadata.treeNeedsBackfill = ['stats_graph_count', 'stats_total_node_count', 'stats_web_app_count'].some(
              (field) => row[field] === null || row[field] === undefined,
            );
          metadata.objects = Object.entries(row)
            .filter(([k, v]) => typeof v === 'string' && (k.endsWith('_blob_key') || k === 'object_key'))
            .map(([, v]) => prefix + v.replace(/^\/+/, '').replace(/\\/g, '/'));
          if (
            tablename === 'workflow_run_evidence' &&
            ['pending', 'unavailable'].includes(row.availability) &&
            row.manifest_json
          ) {
            a.ok(Array.isArray(row.manifest_json.artifacts) && row.manifest_json.artifacts.length <= 16);
            for (const artifact of row.manifest_json.artifacts) {
              a.ok(typeof artifact.key === 'string' && artifact.key);
              metadata.objects.push(prefix + artifact.key.replace(/^\/+/, '').replace(/\\/g, '/'));
            }
          }
          if (tablename === 'managed_object_deletion_outbox') {
            metadata.domain = row.domain;
            metadata.status = row.status;
            metadata.completed_at = row.completed_at;
          }
          if (tablename === 'workflow_run_evidence') {
            // The deletion trigger changes only these four fields. Keep a
            // comparable hash for everything retention must leave untouched.
            metadata.retentionHash = hash({
              ...row,
              availability: 'deleted',
              manifest_json: null,
              pending_bytes: 0,
              updated_at: null,
            });
            metadata.retentionDeleted =
              row.availability === 'deleted' && row.manifest_json === null && Number(row.pending_bytes) === 0;
          }
          if (tablename === 'web_app_action_runs') actions.push({ metadata, scope: row.owner_scope });
          return metadata;
        })
        .sort((x, y) => x.hash.localeCompare(y.hash));
    }
    // Socket ownership includes a private principal; return only its verified
    // project relation, never the principal or raw owner scope.
    stage = 'action-ownership';
    table = 'web_app_action_runs';
    rowsRead = actions.length;
    const revisions = new Map((result.tables.workflow_revisions ?? []).map((r) => [r.revision_id, r.workflow_id]));
    const apps = new Map((result.tables.workflow_web_apps ?? []).map((r) => [r.slug, r.workflow_id]));
    for (const { metadata, scope } of actions) {
      const match = typeof scope === 'string' && scope.match(/^.+:(?:published|latest):(.+):managed:([^:]+)$/);
      const project = match && apps.get(match[1]);
      const retained = retainedActions.get(metadata.identity);
      if (project && revisions.get(match[2]) === project) {
        a.ok(!retained || retained === project, 'Retained action owner changed');
        metadata.workflow_id = project;
      } else {
        a.ok(
          match && retained && (!revisions.has(match[2]) || revisions.get(match[2]) === retained),
          'Unowned web-app action',
        );
        metadata.workflow_id = retained;
      }
    }
    stage = 'database-close';
    table = null;
    await db.query('ROLLBACK');
    const options = { abortSignal: deadline };
    stage = 'bucket-inventory';
    const buckets = (await s3.send(new ListBucketsCommand({}), options)).Buckets ?? [];
    a.ok(
      buckets.every((b) => b.Name === 'rivet-release-gate'),
      'Unexpected staging bucket',
    );
    let token;
    const seen = new Set();
    stage = 'object-inventory';
    do {
      const page = await s3.send(
        new ListObjectsV2Command({ Bucket: 'rivet-release-gate', MaxKeys: 1000, ContinuationToken: token }),
        options,
      );
      a.ok(Array.isArray(page.Contents ?? []) && (page.Contents ?? []).length <= 1000);
      for (const o of page.Contents ?? []) {
        a.ok(o.Key && o.ETag && Number.isSafeInteger(o.Size) && o.Size >= 0);
        result.objects.push({ key: o.Key, etag: o.ETag, size: o.Size });
      }
      a.ok(result.objects.length <= 20000 && seen.size < 20, 'Incomplete staging object inventory');
      token = page.NextContinuationToken;
      a.equal(Boolean(token), page.IsTruncated === true);
      if (token) {
        a.ok(!seen.has(token));
        seen.add(token);
      }
    } while (token);
    result.objects.sort((x, y) => x.key.localeCompare(y.key));
    a.equal(new Set(result.objects.map((o) => o.key)).size, result.objects.length);
    stage = 'inventory-serialization';
    rowsRead = 0;
    const serialized = JSON.stringify(result);
    serializedBytes = Buffer.byteLength(serialized);
    a.ok(serializedBytes <= 2 * 1024 * 1024, 'Staging inventory byte bound exceeded');
    console.log(serialized);
  } catch (error) {
    if (error && typeof error === 'object')
      error.rivetStagingContext = {
        stage,
        table,
        rows: rowsRead,
        totalRows: count,
        objects: result.objects.length,
        ...(serializedBytes === undefined ? {} : { bytes: serializedBytes, limitBytes: 2 * 1024 * 1024 }),
      };
    throw error;
  } finally {
    await db.end();
    s3.destroy();
  }
}

const workflowTables = new Set([
  'workflows',
  'workflow_revisions',
  'workflow_published_versions',
  'workflow_endpoints',
  'workflow_web_apps',
  'workflow_recordings',
  'workflow_run_evidence',
  'workflow_recording_project_snapshots',
  'workflow_endpoint_releases',
  'web_app_action_runs',
  'workflow_events',
  'workflow_event_run_results',
]);

/** Canonical metadata only; absent tables remain different from present empty tables. */
export function stagingConfiguration(snapshot) {
  assert.ok(snapshot?.tables && typeof snapshot.tables === 'object' && !Array.isArray(snapshot.tables));
  return [...stagingConfigurationTables].sort().flatMap((table) => {
    if (!Object.hasOwn(snapshot.tables, table)) return [];
    const rows = snapshot.tables[table];
    assert.ok(Array.isArray(rows) && rows.length <= 10000, 'Incomplete configuration inventory');
    const hashes = rows
      .map((row) => {
        assert.match(row.hash, /^[a-f0-9]{64}$/);
        return row.hash;
      })
      .sort();
    assert.equal(new Set(hashes).size, hashes.length, 'Duplicate configuration row');
    return [[table, hashes]];
  });
}

/** Compare against a fixed admitted reference, never against the observation itself. */
export function assertStagingConfiguration(snapshot, reference) {
  assert.ok(reference, 'Configuration reference is required');
  assert.equal(snapshot.protocol, reference.protocol, 'Configuration protocol changed');
  assert.equal(snapshot.namespaceUid, reference.namespaceUid, 'Configuration namespace changed');
  const previous = new Map(stagingConfiguration(reference)),
    current = new Map(stagingConfiguration(snapshot));
  for (const table of stagingConfigurationTables) {
    const before = previous.get(table),
      after = current.get(table);
    if (JSON.stringify(before) === JSON.stringify(after)) continue;
    const error = new assert.AssertionError({ message: 'Changed ' + table + ' configuration' });
    error.stagingOwnership = {
      protocol: 1,
      code: 'changed-configuration',
      table,
      rowHash: after?.find((hash) => !before?.includes(hash)) ?? before?.find((hash) => !after?.includes(hash)) ?? null,
      baselineRows: before?.length ?? 0,
      currentRows: after?.length ?? 0,
    };
    throw error;
  }
}

/** Authenticate an already validated capture, without applying a later project's scope. */
export function assertStagingProvenanceArchive(snapshot, record, phase, registryUid) {
  assert.ok(['baseline', 'settled'].includes(phase));
  const ref = record.dataProvenance?.[phase];
  assert.ok(ref, 'Original ' + phase + ' acknowledgement is required');
  assert.equal(ref.file, 'staging-data-' + phase + '.json');
  assert.match(ref.sha256 ?? '', /^[a-f0-9]{64}$/);
  assert.equal(snapshot?.protocol, 1);
  assert.equal(snapshot.operationId, record.operation.operationId);
  assert.equal(snapshot.namespaceUid, record.namespaceUid);
  assert.equal(provenanceBytesHash(snapshot), ref.sha256, 'Original ' + phase + ' evidence changed');
  assert.ok(Buffer.byteLength(JSON.stringify(snapshot)) <= 2 * 1024 * 1024, 'Original inventory exceeds its bound');
  if (ref.observedAt !== undefined) assert.equal(snapshot.observedAt, ref.observedAt);
  assert.ok(snapshot.tables && typeof snapshot.tables === 'object' && !Array.isArray(snapshot.tables));
  const tables = Object.entries(snapshot.tables);
  assert.ok(tables.length > 0 && tables.length <= 128);
  let count = 0;
  for (const [table, rows] of tables) {
    assert.match(table, /^[a-z][a-z0-9_]{0,62}$/);
    assert.ok(Array.isArray(rows) && rows.length <= 10000);
    count += rows.length;
    assert.ok(count <= 50000);
    for (const row of rows) {
      assert.match(row.hash, /^[a-f0-9]{64}$/);
      assert.ok(Array.isArray(row.objects) && row.objects.every((key) => typeof key === 'string' && key));
    }
  }
  stagingConfiguration(snapshot);
  assert.ok(Array.isArray(snapshot.objects) && snapshot.objects.length <= 20000);
  assert.equal(new Set(snapshot.objects.map((o) => o.key)).size, snapshot.objects.length);
  for (const object of snapshot.objects)
    assert.ok(
      typeof object.key === 'string' &&
        object.key &&
        typeof object.etag === 'string' &&
        object.etag &&
        Number.isSafeInteger(object.size) &&
        object.size >= 0,
    );
  const checkpoint = record.recoveryCheckpoints?.['staging-data-baseline.json'];
  if (phase === 'baseline' && checkpoint) {
    assertRecoveryCheckpoint(checkpoint, record.operation, registryUid);
    assert.equal(checkpoint.namespaceUid, record.namespaceUid);
    assert.equal(checkpoint.actorUid, record.actor?.uid);
    assert.equal(checkpoint.sha256, ref.sha256, 'Original recovery checkpoint changed');
    assert.equal(checkpoint.bytes, Buffer.byteLength(JSON.stringify(snapshot)));
  }
  return snapshot;
}

export function assertStagingDataProvenance(snapshot, record, baseline) {
  if (baseline) assertStagingConfiguration(snapshot, baseline);
  return assertStagingDataOwnership(snapshot, record, baseline);
}

export function assertStagingBrowserAssets(record, storagePrefix) {
  const value = record.browserAssetProvenance;
  if (value === undefined) return [];
  const { seal, ...proof } = value;
  assert.equal(seal, qualificationHash(proof), 'Browser asset acknowledgement changed');
  assert.equal(proof.protocol, 1);
  assert.equal(proof.operationId, record.operation.operationId);
  assert.equal(proof.namespaceUid, record.namespaceUid);
  assert.ok(
    typeof proof.storagePrefix === 'string' &&
      proof.storagePrefix.endsWith('/') &&
      proof.storagePrefix
        .split('/')
        .slice(0, -1)
        .every((p) => p && p !== '.' && p !== '..'),
  );
  if (storagePrefix !== undefined) assert.equal(proof.storagePrefix, storagePrefix);
  assert.deepEqual(
    proof.image,
    selectHaBrowserContract(record.operation.candidate, record.operation.previous).baseline.image,
  );
  assert.ok(
    proof.publisherUid && Array.isArray(proof.assets) && proof.assets.length > 0 && proof.assets.length <= 4097,
  );
  assert.ok(Buffer.byteLength(JSON.stringify(value)) <= 512 * 1024, 'Browser asset receipt exceeds its bound');
  assert.equal(new Set(proof.assets.map((a) => a.key)).size, proof.assets.length);
  const installation = createHash('sha256').update(`${record.namespace}/${record.release}`).digest('hex');
  for (const asset of proof.assets) {
    assert.ok(typeof asset.key === 'string' && asset.key.endsWith('.gz'));
    assert.ok(
      asset.key.startsWith(`${proof.storagePrefix}web-assets/${installation}/`),
      'Foreign browser asset installation',
    );
    assert.match(asset.key.split('/').at(-1), /^[a-f0-9]{64}\.gz$/);
    assert.match(asset.etag, /^"[a-f0-9]{32}"$/);
    assert.ok(Number.isSafeInteger(asset.size) && asset.size > 0);
  }
  return proof.assets;
}

/** A short, sealed acknowledgement of bytes read from the exact immutable
 * publisher image. Unknown assets remain forbidden, including during recovery. */
export async function acknowledgeStagingBrowserAssets(state, publisher) {
  await state.application.owned();
  const { record } = await state.read();
  const endpoint = `/api/v1/namespaces/${record.namespace}/pods/${publisher.name}`;
  const before = await state.api.json('GET', endpoint);
  const check = (pod) => {
    assert.equal(pod?.metadata.uid, publisher.uid);
    assert.equal(pod.metadata.labels?.['rivet.dev/browser-publisher'], publisher.owner);
    assert.equal(pod.spec.containers[0].image, imageReference(publisher.image));
    assert.ok(!pod.metadata.deletionTimestamp);
    const status = pod.status.containerStatuses.find((s) => s.name === 'web');
    assert.ok(status?.state?.running && status.containerID);
    return status.containerID;
  };
  const container = check(before);
  const raw = await readStagingMetadata(
    state,
    `${endpoint}/exec`,
    stagingWebAssetScript(),
    { container: 'web' },
    'web',
  );
  const assets = decodeStagingWebAssets(raw, 512 * 1024);
  assert.equal(check(await state.api.json('GET', endpoint)), container, 'Publisher restarted during asset observation');
  const proof = {
    protocol: 1,
    operationId: record.operation.operationId,
    namespaceUid: record.namespaceUid,
    storagePrefix:
      before.spec.containers[0].env?.find((e) => e.name === 'RIVET_DEPLOYMENT_STORAGE_PREFIX')?.value || 'workflows/',
    image: publisher.image,
    publisherUid: publisher.uid,
    assets,
  };
  const value = { ...proof, seal: qualificationHash(proof) };
  assertStagingBrowserAssets({ ...record, browserAssetProvenance: value });
  await state.change((current) => {
    assert.equal(current.namespaceUid, record.namespaceUid);
    assert.equal(current.operation.operationId, record.operation.operationId);
    assert.equal(current.browserAssetProvenance, undefined, 'Browser publication must not be replayed');
    current.browserAssetProvenance = value;
  });
}

export function assertStagingDataOwnership(snapshot, record, baseline) {
  assert.equal(snapshot.protocol, 1);
  assert.equal(snapshot.operationId, record.operation.operationId);
  assert.equal(snapshot.namespaceUid, record.namespaceUid);
  stagingConfiguration(snapshot);
  const creations = record.fixtureCreations ?? [];
  assert.ok(creations.length && creations.every((c) => c.receipt), 'Missing fixture creation acknowledgement');
  const projects = new Set(creations.filter((c) => c.kind === 'project').map((c) => c.receipt.id));
  const history = checkedRetainedDataHistory(record);
  const historyRows = new Map(Object.entries(history?.rows ?? {}).map(([table, rows]) => [table, new Map(rows)]));
  const historyObjects = new Set(history?.objects ?? []);
  const references = new Set(
    Object.entries(snapshot.tables)
      .filter(([table]) => workflowTables.has(table) || table === 'workflow_endpoint_release_projects')
      .flatMap(([, rows]) => rows.flatMap((row) => row.objects)),
  );
  const projectScopes = liveStagingProjectScopes(snapshot, record);
  const requestIds = fixtureNamespaceReceiptIds(record);
  assert.ok(requestIds, 'Incomplete namespace receipt history');
  const requests = new Set(requestIds);
  const releases = new Set((snapshot.tables.workflow_endpoint_releases ?? []).map((r) => r.release_id));
  const actionRuns = new Set((snapshot.tables.web_app_action_runs ?? []).map((r) => r.run_id));
  const acknowledgedBaseline =
    baseline &&
    baseline.operationId === record.operation.operationId &&
    baseline.namespaceUid === record.namespaceUid &&
    record.dataProvenance?.baseline?.sha256 === provenanceBytesHash(baseline);
  const objects = new Set([...(acknowledgedBaseline ? baseline.objects.map((o) => o.key) : []), ...historyObjects]);
  const retainedRows = {};
  const retainedObjects = new Set();
  const presentObjects = new Set(snapshot.objects.map((object) => object.key));
  assert.ok(projects.size && Object.keys(snapshot.tables).length <= 128);
  const presentProjects = new Set(snapshot.tables.workflows?.map((r) => r.workflow_id));
  const expectedProjects = new Set(projects);
  for (const creation of creations.filter((c) => c.kind === 'project')) {
    if (presentProjects.has(creation.receipt.id)) continue;
    const deletion = record.fixtureProjectWrites?.[`${creation.receipt.id}:delete`];
    if (
      deletion?.route === '/api/workflows/namespace/mutate' &&
      deletion.body?.command?.kind === 'delete' &&
      deletion.body.command.itemType === 'project' &&
      deletion.body.command.relativePath === creation.receipt.relativePath &&
      deletion.body.expectedSource?.id === creation.receipt.id &&
      deletion.body.expectedSource.revisionId === creation.receipt.revisionId
    )
      expectedProjects.delete(creation.receipt.id);
  }
  assert.deepEqual(presentProjects, expectedProjects, 'Project inventory is incomplete');
  assert.ok(Array.isArray(snapshot.objects) && snapshot.objects.length <= 20000);
  assert.equal(
    new Set(snapshot.objects.map((o) => o.key)).size,
    snapshot.objects.length,
    'Repeated object inventory page',
  );
  let total = 0;
  for (const [table, rows] of Object.entries(snapshot.tables)) {
    assert.ok(Array.isArray(rows) && rows.length <= 10000);
    total += rows.length;
    assert.ok(total <= 50000, 'Staging data inventory limit reached');
    for (const row of rows) {
      let allowsObjectReferences = false;
      assert.match(row.hash, /^[a-f0-9]{64}$/);
      if (workflowTables.has(table)) {
        allowsObjectReferences = true;
        const owner = row.workflow_id ?? row.project_id ?? row.root_project_id;
        assert.ok(typeof owner === 'string' && owner && owner.length <= 128, `Missing ${table} owner`);
        if (!projects.has(owner)) {
          assert.ok(owner && historyRows.get(table)?.get(row.identity) === owner, `Foreign ${table} row`);
          assert.ok(
            row.objects.every((key) => historyObjects.has(key)),
            `Changed historical ${table} object`,
          );
        }
        if (retainedHistoryTables.has(table)) {
          assert.match(row.identity, /^[a-f0-9]{64}$/, `Missing stable ${table} identity`);
          (retainedRows[table] ??= []).push([row.identity, owner]);
        }
      } else if (table === 'workflow_folders') assert.equal(row.namespace_id, record.fixtureFolder.namespaceId);
      else if (table === 'workflow_endpoint_release_projects') {
        allowsObjectReferences = true;
        assert.ok(releases.has(row.release_id));
      } else if (['web_app_action_run_events', 'web_app_action_cancel_commands'].includes(table))
        assert.ok(actionRuns.has(row.run_id));
      else if (table === 'workflow_namespace_receipts') assert.ok(requests.has(row.operation_id));
      else if (table === 'managed_object_deletion_outbox') {
        allowsObjectReferences = true;
        assertOwnedStagingOutbox(row, {
          prefix: snapshot.storagePrefix ?? 'workflows/',
          references,
          historyObjects,
          projectScopes,
        });
      } else if (stagingConfigurationTables.has(table)) {
        // Configuration is never fixture-owned; equality is checked separately.
      } else if (!isStagingObservationTable(table)) throw Error(`Unowned nonempty staging table: ${table}`);
      assert.ok(Array.isArray(row.objects) && row.objects.every((k) => typeof k === 'string' && k));
      if (!allowsObjectReferences) assert.equal(row.objects.length, 0, `Unexpected object reference in ${table}`);
      for (const key of row.objects) {
        objects.add(key);
        presentObjects.add(key);
        // Every admitted object enters the same handoff projection. A new
        // supported reference shape must not need a second retention rule.
        retainedObjects.add(key);
      }
    }
  }
  // Exports have immutable request IDs in the fixture journal. Baseline assets
  // belong to the fresh installation (or its independently verified idle predecessor).
  const exports = creations.filter((c) => c.kind === 'export').map((c) => c.receipt.id);
  const assets = new Map((snapshot.webAssets ?? []).map((o) => [o.key, o]));
  const browserAssets = assertStagingBrowserAssets(record, snapshot.storagePrefix);
  const baselineAssets = new Map(
    [...(acknowledgedBaseline ? baseline.webAssets ?? [] : []), ...browserAssets].map((o) => [o.key, o]),
  );
  for (const object of snapshot.objects) {
    assert.ok(
      typeof object.key === 'string' &&
        object.key &&
        object.etag &&
        Number.isSafeInteger(object.size) &&
        object.size >= 0,
    );
    const currentAsset = assets.get(object.key),
      baselineAsset = baselineAssets.get(object.key);
    // A known asset must retain an exact published representation. A baseline
    // key alone must not mask a changed body. Shared content may have either
    // old or new gzip bytes when the publishers use different runtimes.
    const matchesAsset = (asset) => asset?.etag === object.etag && asset?.size === object.size;
    const admitted =
      currentAsset || baselineAsset
        ? matchesAsset(currentAsset) || matchesAsset(baselineAsset)
        : objects.has(object.key) ||
          exports.some((id) => object.key.includes('/ha-exports/') && object.key.split('/').includes(id));
    if (!admitted) {
      const error = new assert.AssertionError({ message: 'Unreferenced staging object requires inspection' });
      error.stagingOwnership = {
        protocol: 1,
        code: 'unreferenced-stored-object',
        keyHash: createHash('sha256').update(object.key).digest('hex'),
        family: object.key.startsWith((snapshot.storagePrefix ?? 'workflows/') + 'web-assets/')
          ? 'web-assets'
          : stagingArtifactIdentity(object.key, snapshot.storagePrefix ?? 'workflows/')?.collection ?? 'other',
        objectCount: snapshot.objects.length,
        acknowledgedBaseline: Boolean(acknowledgedBaseline),
        baselineReference: Boolean(acknowledgedBaseline && baseline.objects.some((entry) => entry.key === object.key)),
        liveReference: references.has(object.key),
        historicalReference: historyObjects.has(object.key),
        currentAsset: Boolean(currentAsset),
        baselineAsset: Boolean(baselineAsset),
      };
      throw error;
    }
    retainedObjects.add(object.key);
  }
  for (const key of historyObjects) if (presentObjects.has(key)) retainedObjects.add(key);
  return {
    projects: projects.size,
    objects: snapshot.objects.length,
    digest: qualificationHash(snapshot),
    operationId: record.operation.operationId,
    namespaceUid: record.namespaceUid,
    retained: {
      rows: Object.fromEntries(
        Object.entries(retainedRows).map(([table, rows]) => [table, rows.sort(([a], [b]) => a.localeCompare(b))]),
      ),
      objects: [...retainedObjects].sort(),
    },
  };
}

// Self-contained because the packaged provider serializes this function into
// another process. Its manifest contract is checked against the web publisher.
export async function stagingWebAssetMetadata() {
  const load = globalThis['require'];
  const { readFile, readdir, lstat } = load('node:fs/promises');
  const path = load('node:path');
  const { createHash } = load('node:crypto');
  const { gzipSync } = load('node:zlib');
  const assert = load('node:assert/strict');
  const hash = (value) => createHash('sha256').update(value).digest('hex');
  const e = process.env;
  assert.equal(new URL(e.RIVET_DEPLOYMENT_STORAGE_ENDPOINT).hostname, 'release-gate-minio');
  assert.equal(e.RIVET_DEPLOYMENT_STORAGE_BUCKET, 'rivet-release-gate');
  assert.ok(e.RIVET_WEB_ASSETS_INSTALLATION);
  const prefix = e.RIVET_DEPLOYMENT_STORAGE_PREFIX || 'workflows/';
  assert.ok(!prefix.startsWith('/') && !prefix.includes('\\') && prefix.endsWith('/'));
  assert.ok(
    prefix
      .slice(0, -1)
      .split('/')
      .every((p) => p && p !== '.' && p !== '..'),
  );
  const root = '/app/dist',
    files = [],
    objects = new Map();
  let totalBytes = 0;
  const add = (id, body) => {
    const bytes = gzipSync(body);
    objects.set(id, {
      key: prefix + 'web-assets/' + hash(e.RIVET_WEB_ASSETS_INSTALLATION) + '/' + id + '.gz',
      size: bytes.length,
      etag: '"' + createHash('md5').update(bytes).digest('hex') + '"',
    });
  };
  const visit = async (relative = '') => {
    for (const entry of (await readdir(path.join(root, relative), { withFileTypes: true })).sort((a, b) =>
      a.name.localeCompare(b.name),
    )) {
      const name = relative ? `${relative}/${entry.name}` : entry.name;
      assert.ok(
        name.length <= 240 &&
          /^[a-zA-Z0-9][a-zA-Z0-9._/-]*$/.test(name) &&
          !name.split('/').some((p) => !p || p === '.' || p === '..') &&
          !entry.isSymbolicLink(),
      );
      if (entry.isDirectory()) await visit(name);
      else {
        const info = await lstat(path.join(root, name));
        assert.ok(info.isFile() && info.size <= 64 * 1024 ** 2);
        totalBytes += info.size;
        assert.ok(files.length < 4096 && totalBytes <= 512 * 1024 ** 2);
        const body = await readFile(path.join(root, name)),
          id = hash(body);
        assert.equal(body.length, info.size);
        files.push({ name, sha256: id, bytes: body.length });
        add(id, body);
      }
    }
  };
  await visit();
  assert.ok(files.some((f) => f.name === 'index.html') && files.some((f) => f.name.endsWith('.js')));
  const manifest = Buffer.from(JSON.stringify({ version: 1, files }));
  assert.ok(manifest.length <= 1024 ** 2);
  add(hash(manifest), manifest);
  console.log(JSON.stringify([...objects.values()].sort((a, b) => a.key.localeCompare(b.key))));
}

// Used both by the serialized reader and by its receiving process. Remote error
// text and stderr are never trusted as public diagnostics or admission evidence.
function stagingReaderDiagnostic(value, reader) {
  const context = value?.context;
  const count = (value, limit = 1000000) =>
    Number.isSafeInteger(value) && value >= 0 && value <= limit ? value : null;
  return {
    rivetStagingReaderError: 1,
    reader,
    name: ['Error', 'AssertionError', 'TypeError', 'RangeError', 'SyntaxError'].includes(value?.name)
      ? value.name
      : 'Error',
    site:
      count(value?.site?.line) > 0 && count(value?.site?.column) > 0
        ? { line: value.site.line, column: value.site.column }
        : null,
    ...([
      'database-connect',
      'table-inventory',
      'table-schema',
      'table-rows',
      'action-ownership',
      'database-close',
      'bucket-inventory',
      'object-inventory',
      'inventory-serialization',
    ].includes(context?.stage)
      ? {
          context: {
            stage: context.stage,
            table: /^[a-z][a-z0-9_]{0,62}$/.test(context.table ?? '') ? context.table : null,
            rows: count(context.rows),
            totalRows: count(context.totalRows),
            objects: count(context.objects),
            ...(context.stage === 'inventory-serialization'
              ? {
                  bytes: count(context.bytes, 64 * 1024 * 1024),
                  limitBytes: 2 * 1024 * 1024,
                }
              : {}),
          },
        }
      : {}),
  };
}

function stagingReadScript(reader, name, args = '') {
  return `(${reader.toString()})(${args}).catch(error => {
    const location = /\\[eval\\]:(\\d+):(\\d+)/.exec(String(error?.stack ?? ''));
    console.error?.(JSON.stringify((${stagingReaderDiagnostic.toString()})({
      name: error?.name,
      site: location ? { line: Number(location[1]), column: Number(location[2]) } : null,
      context: error?.rivetStagingContext,
    }, ${JSON.stringify(name)})));
    process.exitCode = 1;
  })`;
}

async function readStagingMetadata(state, route, script, options, reader) {
  const stderr = [];
  let bytes = 0;
  try {
    return await state.api.exec(route, ['node', '-e', script], {
      ...options,
      onStderr: (chunk) => {
        bytes += chunk.length;
        if (bytes <= 8192) stderr.push(chunk);
      },
    });
  } catch (error) {
    let report;
    if (bytes <= 8192) {
      const reports = [];
      for (const line of Buffer.concat(stderr).toString('utf8').split('\n')) {
        try {
          const report = JSON.parse(line);
          if (report?.rivetStagingReaderError === 1 && report.reader === reader)
            reports.push(stagingReaderDiagnostic(report, reader));
        } catch {
          /* Non-protocol stderr is private and cannot establish success. */
        }
      }
      if (reports.length === 1) report = reports[0];
    }
    noteStagingReadFailure(error, reader === 'backend' ? 'backend-metadata' : 'web-assets', report);
    throw error;
  }
}

// Diagnostics cannot mutate a shared/frozen cancellation error or mask it.
const stagingReadFailures = new WeakMap();
export function noteStagingReadFailure(error, phase, report) {
  if (!(error instanceof Error) || stagingReadFailures.has(error)) return;
  if (!['accepted-work-metrics', 'backend-metadata', 'web-assets'].includes(phase)) return;
  const reader = phase === 'backend-metadata' ? 'backend' : 'web';
  stagingReadFailures.set(error, {
    phase,
    ...(phase !== 'accepted-work-metrics' && report?.rivetStagingReaderError === 1 && report.reader === reader
      ? { reader: stagingReaderDiagnostic(report, reader) }
      : {}),
  });
}

export function stagingReadFailureDiagnostic(error) {
  const diagnostic = stagingReadFailures.get(error);
  if (!diagnostic) return;
  return sanitizeStagingReadFailure({
    ...diagnostic,
    ...(error instanceof KubernetesExecFailed
      ? {
          exitCode:
            Number.isSafeInteger(error.exitCode) && error.exitCode > 0 && error.exitCode <= 255 ? error.exitCode : null,
        }
      : {}),
    ...(error instanceof KubernetesExecOutcomeUnknown ? { outcome: 'unknown' } : {}),
  });
}

// The same allowlist applies before and after a private reader process hop.
export function sanitizeStagingReadFailure(diagnostic) {
  if (!['accepted-work-metrics', 'backend-metadata', 'web-assets'].includes(diagnostic?.phase)) return;
  const reader = diagnostic.phase === 'backend-metadata' ? 'backend' : 'web';
  return {
    phase: diagnostic.phase,
    ...(diagnostic.phase !== 'accepted-work-metrics' && diagnostic.reader?.reader === reader
      ? { reader: stagingReaderDiagnostic(diagnostic.reader, reader) }
      : {}),
    ...(Object.hasOwn(diagnostic, 'exitCode')
      ? {
          exitCode:
            Number.isSafeInteger(diagnostic.exitCode) && diagnostic.exitCode > 0 && diagnostic.exitCode <= 255
              ? diagnostic.exitCode
              : null,
        }
      : {}),
    ...(diagnostic.outcome === 'unknown' ? { outcome: 'unknown' } : {}),
  };
}

export function stagingWebAssetScript() {
  return stagingReadScript(stagingWebAssetMetadata, 'web');
}

// Only fresh wire payloads pass here. Historical snapshots retain their original
// representation and hash, and are checked by the existing archive readers.
function decodeStagingJson(raw, reader, maxBytes) {
  assert.ok(typeof raw === 'string' && Buffer.byteLength(raw) <= maxBytes, 'Incomplete ' + reader + ' metadata');
  try {
    return JSON.parse(raw);
  } catch {
    throw Error('Invalid ' + reader + ' metadata JSON');
  }
}

function decodeStagingWebAssets(raw, maxBytes) {
  const assets = decodeStagingJson(raw, 'web', maxBytes);
  assert.ok(Array.isArray(assets) && assets.length <= 4097, 'Invalid web asset inventory');
  return assets;
}

function decodeStagingDataMetadata(raw) {
  const metadata = decodeStagingJson(raw, 'backend', 2 * 1024 * 1024);
  assert.ok(metadata && typeof metadata === 'object' && !Array.isArray(metadata), 'Invalid backend metadata object');
  const fields = ['storagePrefix', 'tables', 'objects', 'pendingPersistence'];
  assert.ok(
    Object.keys(metadata).every((key) => fields.includes(key)),
    'Unexpected backend metadata fields',
  );
  assert.ok(
    typeof metadata.storagePrefix === 'string' &&
      metadata.storagePrefix.endsWith('/') &&
      !metadata.storagePrefix.startsWith('/') &&
      !metadata.storagePrefix.includes('\\') &&
      metadata.storagePrefix
        .slice(0, -1)
        .split('/')
        .every((part) => part && part !== '.' && part !== '..'),
    'Invalid backend metadata storage prefix',
  );
  assert.ok(
    metadata.tables && typeof metadata.tables === 'object' && !Array.isArray(metadata.tables),
    'Invalid backend metadata tables',
  );
  const tables = Object.entries(metadata.tables);
  assert.ok(tables.length > 0 && tables.length <= 128, 'Incomplete staging table inventory');
  let rows = 0;
  for (const [name, entries] of tables) {
    assert.ok(/^[a-z][a-z0-9_]{0,62}$/.test(name), 'Invalid staging table name');
    assert.ok(Array.isArray(entries) && entries.length <= 10000, 'Incomplete staging table rows');
    rows += entries.length;
    assert.ok(rows <= 50000, 'Staging row inventory limit reached');
  }
  assert.ok(Array.isArray(metadata.tables.workflow_run_evidence), 'Missing recording persistence ledger');
  assert.ok(
    Number.isSafeInteger(metadata.pendingPersistence) &&
      metadata.pendingPersistence >= 0 &&
      metadata.pendingPersistence <= metadata.tables.workflow_run_evidence.length,
    'Invalid backend pending persistence count',
  );
  assert.ok(Array.isArray(metadata.objects) && metadata.objects.length <= 20000, 'Incomplete staging object inventory');
  for (const object of metadata.objects) {
    assert.ok(
      object &&
        typeof object === 'object' &&
        typeof object.key === 'string' &&
        object.key &&
        typeof object.etag === 'string' &&
        object.etag &&
        Number.isSafeInteger(object.size) &&
        object.size >= 0,
      'Invalid staging object metadata',
    );
  }
  return metadata;
}

export async function readStagingDataProvenance(state) {
  const { record } = await state.read();
  const history = checkedRetainedDataHistory(record);
  const actionOwners = JSON.stringify(history?.rows.web_app_action_runs ?? []);
  assert.ok(Buffer.byteLength(actionOwners) <= 64 * 1024, 'Retained action history exceeds the bounded exec argument');
  const backendScript = stagingReadScript(
    stagingDataMetadata,
    'backend',
    actionOwners + ',' + JSON.stringify(stagingObservationTables),
  );
  const ns = '/api/v1/namespaces/' + record.namespace;
  assert.equal((await state.namespace()).metadata.uid, record.namespaceUid, 'Staging namespace identity changed');
  for (const name of ['release-gate-postgres', 'release-gate-minio']) {
    const service = await state.api.json('GET', `${ns}/services/${name}`);
    const deployment = await state.api.json('GET', `/apis/apps/v1/namespaces/${record.namespace}/deployments/${name}`);
    assert.ok(
      service?.metadata.uid &&
        deployment?.metadata.uid &&
        !service.metadata.deletionTimestamp &&
        !deployment.metadata.deletionTimestamp,
    );
    assert.equal(service.spec.type ?? 'ClusterIP', 'ClusterIP');
    assert.ok(!service.spec.externalName);
    assert.deepEqual(service.spec.selector, deployment.spec.selector.matchLabels, 'Foreign datastore routing');
  }
  const list = await state.api.json(
    'GET',
    `${ns}/pods?labelSelector=${encodeURIComponent('app.kubernetes.io/instance=' + record.release)}`,
  );
  assert.ok(!list.metadata?.continue && Array.isArray(list.items));
  const backends = list.items.filter(
    (p) => p.metadata.labels?.['app.kubernetes.io/component'] === 'backend' && !p.metadata.deletionTimestamp,
  );
  assert.equal(backends.length, 1, 'Provenance needs the exact singleton backend');
  const before = backends[0],
    status = before.status?.containerStatuses?.find((c) => c.name === 'backend');
  const controller = await state.api.json(
    'GET',
    `/apis/apps/v1/namespaces/${record.namespace}/statefulsets/${record.release}-ha-backend`,
  );
  assert.ok(controller?.metadata.uid && !controller.metadata.deletionTimestamp);
  assert.ok(
    before.metadata.ownerReferences?.some((ref) => ref.controller && ref.uid === controller.metadata.uid),
    'Unexpected staging backend owner',
  );
  assert.ok(status?.state?.running && status.containerID && before.metadata.uid);
  const stdout = await readStagingMetadata(
    state,
    `${ns}/pods/${before.metadata.name}/exec`,
    backendScript,
    {
      container: 'backend',
      maxOutputBytes: 2 * 1024 * 1024,
    },
    'backend',
  );
  const metadata = decodeStagingDataMetadata(stdout);
  const after = await state.api.json('GET', `${ns}/pods/${before.metadata.name}`);
  assert.equal(after?.metadata.uid, before.metadata.uid);
  assert.equal(after.status?.containerStatuses?.find((c) => c.name === 'backend')?.containerID, status.containerID);
  assert.ok(!after.metadata.deletionTimestamp);
  const webs = list.items.filter(
    (p) => p.metadata.labels?.['app.kubernetes.io/component'] === 'web' && !p.metadata.deletionTimestamp,
  );
  assert.equal(webs.length, 1, 'Provenance needs the exact singleton web image');
  const web = webs[0],
    webStatus = web.status?.containerStatuses?.find((c) => c.name === 'web');
  assert.ok(web.metadata.ownerReferences?.some((ref) => ref.controller && ref.kind === 'ReplicaSet'));
  const owner = web.metadata.ownerReferences.find((ref) => ref.controller);
  const replicaSet = await state.api.json(
    'GET',
    `/apis/apps/v1/namespaces/${record.namespace}/replicasets/${owner.name}`,
  );
  assert.equal(replicaSet?.metadata.uid, owner.uid);
  const deploymentOwner = replicaSet.metadata.ownerReferences?.find(
    (ref) => ref.controller && ref.kind === 'Deployment',
  );
  assert.ok(deploymentOwner && !replicaSet.metadata.deletionTimestamp);
  const webController = await state.api.json(
    'GET',
    `/apis/apps/v1/namespaces/${record.namespace}/deployments/${deploymentOwner.name}`,
  );
  assert.equal(webController?.metadata.uid, deploymentOwner.uid, 'Unexpected staging web owner');
  assert.equal(webController.metadata.labels?.['app.kubernetes.io/instance'], record.release);
  assert.equal(webController.metadata.labels?.['app.kubernetes.io/component'], 'web');
  assert.ok(!webController.metadata.deletionTimestamp);
  assert.ok(webStatus?.state?.running && webStatus.containerID);
  const image = web.spec.containers.find((c) => c.name === 'web')?.image;
  assert.ok(
    [record.operation.previous.images.web, record.operation.candidate.images.web].map(imageReference).includes(image),
    'Unexpected staging web image',
  );
  const assetJson = await readStagingMetadata(
    state,
    `${ns}/pods/${web.metadata.name}/exec`,
    stagingWebAssetScript(),
    { container: 'web' },
    'web',
  );
  const webAssets = decodeStagingWebAssets(assetJson, 1024 * 1024);
  const webAfter = await state.api.json('GET', `${ns}/pods/${web.metadata.name}`);
  assert.equal(webAfter?.metadata.uid, web.metadata.uid);
  assert.equal(webAfter.status?.containerStatuses?.find((c) => c.name === 'web')?.containerID, webStatus.containerID);
  assert.ok(!webAfter.metadata.deletionTimestamp);
  const snapshot = {
    ...metadata,
    protocol: 1,
    operationId: record.operation.operationId,
    namespaceUid: record.namespaceUid,
    observedAt: new Date().toISOString(),
    webAssets,
  };
  assert.ok(Buffer.byteLength(JSON.stringify(snapshot)) <= 2 * 1024 * 1024, 'Staging inventory byte bound exceeded');
  return snapshot;
}

export const provenanceBytesHash = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

// Only a journal acknowledgement can make a private inventory authoritative.
// The fixed filename, byte bound and original operation/namespace binding also
// apply when cleanup consumes it, not only when diagnostics first write it.
async function readAcknowledgedStagingBaseline(record, directory, registryUid) {
  const ref = record.dataProvenance?.baseline;
  if (ref === undefined) return null;
  assert.equal(ref.file, 'staging-data-baseline.json', 'Unexpected baseline file');
  assert.match(ref.sha256 ?? '', /^[a-f0-9]{64}$/, 'Invalid baseline acknowledgement');
  assert.ok(typeof directory === 'string' && directory, 'Baseline directory is required');
  const file = path.join(directory, ref.file);
  assert.ok((await fs.lstat(file)).isFile(), 'Baseline must be a regular file');
  const handle = await fs.open(file, 'r');
  let baseline;
  try {
    const stat = await handle.stat();
    assert.ok(stat.isFile() && stat.size > 0 && stat.size <= 2 * 1024 * 1024, 'Baseline byte bound exceeded');
    const bytes = Buffer.alloc(stat.size + 1);
    let bytesRead = 0;
    while (bytesRead < bytes.length) {
      const part = await handle.read(bytes, bytesRead, bytes.length - bytesRead, bytesRead);
      if (!part.bytesRead) break;
      bytesRead += part.bytesRead;
    }
    assert.equal(bytesRead, stat.size, 'Baseline changed during read');
    baseline = JSON.parse(bytes.subarray(0, bytesRead).toString('utf8'));
  } finally {
    await handle.close();
  }
  return assertStagingProvenanceArchive(baseline, record, 'baseline', registryUid);
}

/** Preserve only the ownership information that normal unpublication removes.
 * A failed/uncertain journal write leaves the existing mutation fence intact. */
export async function preserveRetainedDataHistory(state, readData = readStagingDataProvenance, directory) {
  await state.application.owned();
  const { object, record } = await state.read();
  assert.ok(record.closed && record.acceptedWorkSettled, 'History requires settled accepted work');
  const existing = checkedRetainedDataHistory(record);
  // An inherited seal proves prior ownership, not that this operation's new
  // records were captured. Legacy sealed histories remain readable, but need
  // the same fresh capture before this operation removes its live references.
  if (existing?.capturedByOperationId === record.operation.operationId) return existing;
  const baseline = await readAcknowledgedStagingBaseline(record, directory, object?.metadata?.uid);
  const snapshot = await readData(state);
  // Ordinary fixture removal does not own global configuration. Keep its
  // current metadata while proving retained objects against the acknowledged
  // predecessor. Public/reset checks still compare configuration to baseline.
  const proof = assertStagingDataOwnership(snapshot, record, baseline ?? snapshot);
  const history = retainedDataHistoryFromProof(proof, record);
  await state.change((current) => {
    assert.equal(current.namespaceUid, record.namespaceUid);
    assert.deepEqual(current.retainedApplication, record.retainedApplication);
    assert.equal(current.retainedDataHistorySeal, record.retainedDataHistorySeal, 'History changed during capture');
    assert.deepEqual(current.retainedDataHistory, record.retainedDataHistory, 'History changed during capture');
    assert.deepEqual(
      current.dataProvenance?.baseline,
      record.dataProvenance?.baseline,
      'Baseline changed during capture',
    );
    current.retainedDataHistory = history;
    current.retainedDataHistorySeal = qualificationHash(history);
  });
  const confirmed = (await state.read()).record;
  assert.equal(confirmed.retainedDataHistorySeal, qualificationHash(history), 'History preservation unconfirmed');
  return checkedRetainedDataHistory(confirmed);
}

export async function preserveStagingProvenance(exported, record, directory) {
  for (const phase of ['baseline', 'settled']) {
    const ref = record.dataProvenance?.[phase];
    if (!ref?.sha256) continue;
    assert.equal(ref.file, `staging-data-${phase}.json`);
    const entries = exported.files.filter((f) => f.name === `results/${ref.file}`);
    assert.ok(entries.length <= 1);
    if (!entries.length || entries[0].omitted) continue; // No recovery authority if bounded export omitted it.
    const bytes = Buffer.from(entries[0].bytes, 'base64');
    assert.ok(bytes.length <= 2 * 1024 * 1024);
    assert.equal(provenanceBytesHash(JSON.parse(bytes)), ref.sha256);
    await fs.writeFile(path.join(directory, ref.file), bytes, { flag: 'wx', mode: 0o600 });
  }
}

// Normal provider collection is optional. The compact CI proof requires its
// predecessor capture and preserves the original failure before starting traffic.
export async function captureStagingDataProvenance(
  state,
  directory,
  phase,
  readData = readStagingDataProvenance,
  { required = false } = {},
) {
  assert.ok(['baseline', 'settled'].includes(phase));
  try {
    const { object, record } = await state.read();
    const origin = stagingDataProvenanceOrigin(object, record);
    const snapshot = await readData(state);
    const file = `staging-data-${phase}.json`;
    if (phase === 'settled') {
      const baseline = await readAcknowledgedStagingBaseline(record, directory, object.metadata.uid);
      assert.ok(baseline, 'Missing baseline acknowledgement');
      assertStagingDataProvenance(snapshot, record, baseline);
    } else {
      // The baseline is admitted only for this private installation's fresh
      // origin or a successfully cleaned predecessor carrying that origin.
      assertStagingDataProvenance(snapshot, record, snapshot);
    }
    await fs.writeFile(path.join(directory, file), JSON.stringify(snapshot), { flag: 'wx', mode: 0o600 });
    await state.change((r) => {
      r.dataProvenanceOrigin = origin;
      r.fixtureNamespaceReceiptIds = (snapshot.tables.workflow_namespace_receipts ?? []).map((row) => row.operation_id);
      r.dataProvenance ??= {};
      r.dataProvenance[phase] = { file, sha256: provenanceBytesHash(snapshot), observedAt: snapshot.observedAt };
    });
    if (phase === 'baseline') await acknowledgeStagingRecoveryCheckpoint(state, directory, file);
    return { outcome: 'captured', phase };
  } catch (error) {
    // A missing receipt already means unavailable. Do not send another write
    // after a failed/uncertain diagnostic write or fail the rollout merely to
    // record that its optional recovery metadata could not be collected.
    if (required || (phase === 'baseline' && state.operation?.recovery)) throw error;
    const ownership = stagingOwnershipDiagnostic(error);
    return { outcome: 'unavailable', phase, ...(ownership ? { ownership } : {}) };
  }
}
