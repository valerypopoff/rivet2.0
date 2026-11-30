import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer, request as forwardRequest } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createDeferred } from './helpers/managed-backend-harness.js';
import { Client, Pool } from 'pg';
import {
  SubGraphNodeImpl,
  serializeProject,
  type Project,
  type ProjectId,
  type GraphId,
} from '@valerypopoff/rivet2-node';
import { startManagedHistoryStorage } from './helpers/managed-history-storage.js';
import { migrateManagedWorkflowSchema } from '../routes/workflows/managed/schema-migrations.js';
import { S3ManagedWorkflowBlobStore } from '../routes/workflows/managed/blob-store.js';
import { createManagedWorkflowRevisionFactory } from '../routes/workflows/managed/revision-factory.js';
import { ManagedReferenceRecovery } from '../routes/workflows/managed/reference-recovery.js';
import {
  repairRecoverySummary,
  type RecoveryCandidate,
  type RecoveryQuery,
} from '../routes/workflows/managed/reference-recovery-queries.js';
import { readSavedProjectReferenceOverview } from '../routes/workflows/managed/saved-project-reference-overview.js';
import { readLivePublicationReferenceOverview } from '../routes/workflows/managed/web-app-reference-overview.js';

const storage = await startManagedHistoryStorage();
const config = {
  databaseMode: 'managed' as const,
  databaseSslMode: 'disable' as const,
  databaseUrl: storage.databaseUrl,
  objectStorageBucket: 'rivet-recovery',
  objectStorageRegion: 'us-east-1',
  objectStorageEndpoint: storage.objectStorageUrl,
  objectStorageAccessKeyId: 'rivet-history',
  objectStorageSecretAccessKey: 'local-verification-only',
  objectStorageForcePathStyle: true,
  objectStoragePrefix: 'workflows/',
};
const pool = new Pool({ connectionString: storage.databaseUrl, max: 2, connectionTimeoutMillis: 1000 });
const store = new S3ManagedWorkflowBlobStore(config);
let clock = performance.now();
const recovery = new ManagedReferenceRecovery(config, () => clock);
const signal = new AbortController().signal;
function project(id: string, targets: string[] = []): Project {
  return {
    metadata: { id: id as ProjectId, title: id, description: '' },
    graphs: {
      ['main' as GraphId]: {
        metadata: { id: 'main' as GraphId, name: 'Folder/Main' },
        connections: [],
        nodes: targets.map((target) => {
          const node = SubGraphNodeImpl.create();
          node.data.targetProjectId = target as ProjectId;
          node.data.graphId = 'main' as GraphId;
          return node;
        }),
      },
    },
  };
}
try {
  await migrateManagedWorkflowSchema(pool, { migrationPolicy: 'maintenance', logger: { log() {}, warn() {} } });
  await store.initialize();
  const factory = createManagedWorkflowRevisionFactory({ blobStore: store, queueObjectDeletions: async () => 0 });
  const bundleId = randomUUID();
  await pool.query(
    "INSERT INTO workflow_folders(relative_path,name,parent_relative_path,bundle_id) VALUES('Bundle','Bundle','',$1)",
    [bundleId],
  );
  async function add(value: Project, missing = false) {
    const id = value.metadata.id;
    const revision = await factory.createRevision(id, serializeProject(value) as string, null);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `INSERT INTO workflows(workflow_id,name,file_name,relative_path,folder_relative_path,current_draft_revision_id)
        VALUES($1,$1,$1||'.rivet-project','Bundle/'||$1||'.rivet-project','Bundle',$2)`,
        [id, revision.revision_id],
      );
      await factory.insertRevision(client, revision);
      if (missing)
        await client.query('UPDATE workflow_revisions SET reference_summary=NULL WHERE revision_id=$1', [
          revision.revision_id,
        ]);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
    return revision;
  }
  await add(project('target'));
  const healthy = await add(project('healthy', ['target']), true);
  const brokenProject = project('broken', ['target']);
  const valid = brokenProject.graphs['main' as GraphId]!.nodes[0]!;
  brokenProject.graphs['main' as GraphId]!.nodes.unshift({
    ...valid,
    id: 'missing-code' as typeof valid.id,
    title: 'Missing code',
    type: 'nodePrefabInstance',
    data: { prefabId: 'lost' },
  });
  const broken = await add(brokenProject);
  await add(project('dangling', ['missing-target']));
  const before = await readSavedProjectReferenceOverview(pool);
  assert.equal(before.find((p) => p.projectId === 'healthy')!.complete, false);
  assert.equal(before.find((p) => p.projectId === 'broken')!.complete, false);
  const first = await recovery.run({ kind: 'bundle', bundleId }, signal, () => true);
  assert.equal(first.repaired, 1);
  assert.equal(first.status, 'partial');
  const problem = first.sources.find((s) => s.projectId === 'broken')!;
  assert.deepEqual(problem.targets, ['target']);
  assert.equal(problem.complete, false);
  assert.equal(problem.issues[0]!.nodeId, 'missing-code');
  assert.equal(
    first.sources.find((source) => source.projectId === 'dangling')!.issues[0]!.targetProjectId,
    'missing-target',
  );
  const after = await readSavedProjectReferenceOverview(pool);
  assert.equal(after.find((p) => p.projectId === 'healthy')!.complete, true);
  assert.equal(after.find((p) => p.projectId === 'broken')!.complete, false);
  assert.equal((await recovery.run({ kind: 'bundle', bundleId }, signal, () => true)).status, 'cooldown');

  // Cached immutable analysis can repair a later index gap without rereading
  // its artifact. No runtime/capture/deletion policy trusts this advisory cache.
  await pool.query('UPDATE workflow_revisions SET reference_summary=NULL WHERE revision_id=$1', [healthy.revision_id]);
  await store.delete(healthy.project_blob_key);
  clock += 60_001;
  const cached = await recovery.run(
    { kind: 'references', projectId: 'healthy', revisionId: healthy.revision_id },
    signal,
    () => true,
  );
  assert.equal(cached.repaired, 1);
  assert.equal(cached.sources[0]!.complete, true);
  await pool.query('UPDATE workflow_revisions SET reference_summary=$1::jsonb WHERE revision_id=$2', [
    '{"version":2}',
    healthy.revision_id,
  ]);
  clock += 60_001;
  const future = await recovery.run(
    { kind: 'references', projectId: 'healthy', revisionId: healthy.revision_id },
    signal,
    () => true,
  );
  assert.equal(future.repaired, 0);
  assert.equal(
    future.sources[0]!.issues[0]!.code,
    'unsupported-format',
    'Newer metadata must bypass cached old extractor facts',
  );
  clock += 60_001;
  assert.equal(
    (await recovery.run({ kind: 'references', projectId: 'healthy', revisionId: 'replacement' }, signal, () => true))
      .status,
    'changed',
  );

  // Repaired roots reveal deeper live selections. All rounds share one pass.
  await add(project('chain-c'), true);
  await add(project('chain-b', ['chain-c']), true);
  const root = await add(project('chain-a', ['chain-b']), true);
  await pool.query(
    `INSERT INTO workflow_web_apps(app_id,workflow_id,revision_id,ui_graph_id,slug,slug_lookup_name)
    VALUES('chain-app','chain-a',$1,'ui','chain-app','chain-app')`,
    [root.revision_id],
  );
  clock += 60_001;
  const chain = await recovery.run({ kind: 'contributes', projectId: 'chain-c' }, signal, () => true);
  assert.equal(chain.repaired, 3);
  assert.deepEqual(new Set(chain.sources.map((s) => s.projectId)), new Set(['chain-a', 'chain-b', 'chain-c']));
  const live = await readLivePublicationReferenceOverview(pool);
  assert.equal(live.complete, true);
  assert.deepEqual(live.webApps[0]!.dependencies.map((d) => d.projectId).sort(), ['chain-b', 'chain-c']);

  const observer = new Client({ connectionString: storage.databaseUrl, statement_timeout: 500, query_timeout: 750 });
  await observer.connect();
  try {
    await observer.query('SELECT pg_advisory_lock(8071,24028)');
    clock += 60_001;
    assert.equal((await recovery.run({ kind: 'bundle', bundleId }, signal, () => true)).status, 'busy');
    await observer.query('SELECT pg_advisory_unlock(8071,24028)');
    const query: RecoveryQuery = async (sql, values) => (await observer.query(sql, values)).rows;
    const old = '{"version":0,"large":9007199254740993}';
    await observer.query('UPDATE workflow_revisions SET reference_summary=$1::jsonb WHERE revision_id=$2', [
      old,
      broken.revision_id,
    ]);
    const row = (
      await observer.query(
        `SELECT workflow_id AS project_id,revision_id,project_blob_key AS blob_key,
      reference_summary::text AS previous,false AS omitted,false AS future FROM workflow_revisions WHERE revision_id=$1`,
        [broken.revision_id],
      )
    ).rows[0] as RecoveryCandidate;
    const canonical = JSON.stringify({
      version: 1,
      state: 'complete',
      projectId: 'broken',
      graphCalls: null,
      projectTargets: [],
    });
    await observer.query('UPDATE workflow_revisions SET reference_summary=$1::jsonb WHERE revision_id=$2', [
      '{"version":2}',
      broken.revision_id,
    ]);
    assert.equal(
      await repairRecoverySummary(query, row, canonical),
      false,
      'CAS cannot overwrite concurrent or future metadata',
    );
    row.previous = '{"version": 2}';
    assert.equal(await repairRecoverySummary(query, row, canonical), false, 'Future formats are never downgraded');
    await observer.query('UPDATE workflow_revisions SET reference_summary=$1::jsonb WHERE revision_id=$2', [
      old,
      broken.revision_id,
    ]);
    const exactPrevious = (
      await observer.query('SELECT reference_summary::text AS value FROM workflow_revisions WHERE revision_id=$1', [
        broken.revision_id,
      ])
    ).rows[0].value;
    assert.equal(await repairRecoverySummary(query, { ...row, previous: exactPrevious }, canonical), true);
  } finally {
    await observer.end();
  }
  // Hold a real signed S3 GET while the draft is replaced. The immutable old
  // revision may still be repaired in its published role, but cannot enter the view.
  const switching = await add(project('switching', ['target']), true);
  const arrived = createDeferred<void>();
  const releaseRead = createDeferred<void>();
  const downloadClosed = createDeferred<void>();
  let readGate = releaseRead.promise;
  let hold = true;
  let gets = 0;
  const proxy = createServer(async (req, res) => {
    gets++;
    res.once('close', () => downloadClosed.resolve());
    if (hold) {
      arrived.resolve();
      await readGate;
    }
    if (res.destroyed) return;
    const upstream = forwardRequest(
      new URL(req.url!, storage.objectStorageUrl),
      { method: 'GET', headers: req.headers },
      (response) => {
        res.writeHead(response.statusCode!, response.headers);
        response.pipe(res);
      },
    );
    upstream.on('error', () => {
      if (!res.destroyed) res.writeHead(502).end();
    });
    res.once('close', () => upstream.destroy());
    upstream.end();
  });
  await new Promise<void>((resolve) => proxy.listen(0, '127.0.0.1', resolve));
  const throughProxy = new ManagedReferenceRecovery(
    { ...config, objectStorageEndpoint: `http://127.0.0.1:${(proxy.address() as AddressInfo).port}` },
    () => clock,
  );
  try {
    clock += 60_001;
    const checking = throughProxy.run(
      { kind: 'references', projectId: 'switching', revisionId: switching.revision_id },
      signal,
      () => true,
    );
    await arrived.promise;
    const replacement = await factory.createRevision(
      'switching',
      serializeProject(project('switching')) as string,
      null,
    );
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await factory.insertRevision(client, replacement);
      await client.query(
        'UPDATE workflows SET current_draft_revision_id=$1,published_revision_id=$2 WHERE workflow_id=$3',
        [replacement.revision_id, switching.revision_id, 'switching'],
      );
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
    releaseRead.resolve();
    const changed = await checking;
    assert.equal(changed.status, 'changed');
    assert.deepEqual(changed.sources, []);
    assert.equal(
      (
        await pool.query("SELECT reference_summary->>'state' AS state FROM workflow_revisions WHERE revision_id=$1", [
          switching.revision_id,
        ])
      ).rows[0].state,
      'complete',
      'An old draft still active as a publication retains its correct immutable metadata',
    );
    await downloadClosed.promise;

    const stalled = await add(project('stalled'), true);
    const releaseStall = createDeferred<void>();
    readGate = releaseStall.promise;
    clock += 60_001;
    try {
      const timedOut = await throughProxy.run(
        { kind: 'references', projectId: 'stalled', revisionId: stalled.revision_id },
        signal,
        () => true,
      );
      assert.equal(timedOut.status, 'partial');
      assert.equal(timedOut.sources[0]?.projectId, 'stalled', 'A timed-out source must remain identifiable');
      assert.equal(timedOut.sources[0]!.issues[0]!.code, 'work-limit');
    } finally {
      releaseStall.resolve();
    }

    // Failed legacy reads still consume reserved bytes. Five small metadata
    // records must not turn the 32 MiB attempted-read budget into unlimited GETs.
    hold = false;
    gets = 0;
    const failuresBundle = randomUUID();
    await pool.query(
      "INSERT INTO workflow_folders(relative_path,name,parent_relative_path,bundle_id) VALUES('Failures','Failures','',$1)",
      [failuresBundle],
    );
    let retryRevision = '';
    for (let i = 0; i < 5; i++) {
      const item = await add(project(`failure-${i}`), true);
      if (i === 0) retryRevision = item.revision_id;
      await pool.query('UPDATE workflow_revisions SET project_blob_key=$1 WHERE revision_id=$2', [
        `absent-${i}`,
        item.revision_id,
      ]);
      await pool.query(
        "UPDATE workflows SET folder_relative_path='Failures',relative_path='Failures/'||file_name WHERE workflow_id=$1",
        [`failure-${i}`],
      );
    }
    clock += 60_001;
    const failedReads = await throughProxy.run({ kind: 'bundle', bundleId: failuresBundle }, signal, () => true);
    assert.equal(gets, 4, 'Failed reads retain their conservative byte charge');
    assert.equal(failedReads.sources.find((source) => source.projectId === 'failure-4')!.issues[0]!.code, 'work-limit');

    // A repaired object must become readable after the original failure TTL,
    // even when users inspect the cached failure repeatedly in the meantime.
    const failedAt = clock;
    const retryScope = { kind: 'references' as const, projectId: 'failure-0', revisionId: retryRevision };
    await store.putText('absent-0', serializeProject(project('failure-0')) as string);
    gets = 0;
    for (const elapsed of [60_001, 240_001]) {
      clock = failedAt + elapsed;
      const stillCached = await throughProxy.run(retryScope, signal, () => true);
      assert.equal(stillCached.sources[0]!.issues[0]!.code, 'unreadable-artifact');
      assert.equal(gets, 0, 'Failure cache suppresses reads only within its original cooldown');
    }
    clock = failedAt + 300_002;
    const retried = await throughProxy.run(retryScope, signal, () => true);
    assert.equal(gets, 1, 'Cache hits must not extend a transient failure indefinitely');
    assert.equal(retried.repaired, 1);
    assert.equal(retried.sources[0]!.complete, true);
  } finally {
    releaseRead.resolve();
    await throughProxy.dispose();
    proxy.closeAllConnections();
    await new Promise<void>((resolve) => proxy.close(() => resolve()));
  }
  console.log(
    'Bounded reference recovery passed with real PostgreSQL/MinIO: repair, partial diagnostics, cache, live frontier, CAS and installation admission.',
  );
} finally {
  await recovery.dispose();
  store.dispose();
  await pool.end();
  await storage.close();
}
