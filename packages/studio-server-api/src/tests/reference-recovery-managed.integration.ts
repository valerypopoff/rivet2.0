import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer, request as forwardRequest, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { referenceProject as project } from './helpers/reference-project.js';
import { createDeferred } from './helpers/managed-backend-harness.js';
import { Pool } from 'pg';
import { serializeProject, type Project, type GraphId } from '@valerypopoff/rivet2-node';
import { startManagedHistoryStorage } from './helpers/managed-history-storage.js';
import { migrateManagedWorkflowSchema } from '../routes/workflows/managed/schema-migrations.js';
import { S3ManagedWorkflowBlobStore } from '../routes/workflows/managed/blob-store.js';
import { createManagedWorkflowRevisionFactory } from '../routes/workflows/managed/revision-factory.js';
import { createRecoveryClient, ManagedReferenceRecovery } from '../routes/workflows/managed/reference-recovery.js';
import {
  repairRecoverySummary,
  tryAcquireRecoverySession,
  updateWithCommitReceipt,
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
  assert.equal(first.repaired, 1, JSON.stringify(first));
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
  assert.equal(chain.repaired, 3, JSON.stringify(chain));
  assert.equal(chain.status, 'checked');
  assert.deepEqual(new Set(chain.sources.map((s) => s.projectId)), new Set(['chain-a', 'chain-b', 'chain-c']));
  const live = await readLivePublicationReferenceOverview(pool);
  assert.equal(live.complete, true);
  assert.deepEqual(live.webApps[0]!.dependencies.map((d) => d.projectId).sort(), ['chain-b', 'chain-c']);

  const observer = createRecoveryClient({
    databaseSslMode: config.databaseSslMode,
    databaseUrl: `${storage.databaseUrl}?query_timeout=60000&statement_timeout=0&lock_timeout=0&application_name=shared`,
  });
  await observer.connect();
  try {
    const query: RecoveryQuery = async (sql, values) => (await observer.query(sql, values)).rows;
    // Exercise the real session policy without depending on CPU load or planner estimates.
    await observer.query('SET jit = on');
    assert.equal(await tryAcquireRecoverySession(query), true);
    const settings =
      await observer.query(`SELECT current_setting('jit') AS jit, current_setting('lock_timeout') AS lock_timeout,
      current_setting('statement_timeout') AS statement_timeout, current_setting('application_name') AS application_name`);
    assert.deepEqual(settings.rows[0], {
      jit: 'off',
      lock_timeout: '100ms',
      statement_timeout: '500ms',
      application_name: 'rivet-reference-recovery',
    });
    const { connectionParameters } = observer as unknown as { connectionParameters: { query_timeout: number } };
    assert.equal(connectionParameters.query_timeout, 750);
    clock += 60_001;
    assert.equal((await recovery.run({ kind: 'bundle', bundleId }, signal, () => true)).status, 'busy');
    const unlocked = await observer.query('SELECT pg_advisory_unlock(8071,24028) AS released');
    assert.equal(unlocked.rows[0].released, true, 'Recovery must retain the installation lock across statements');
    async function replaceSummary(summary: string) {
      const changed = await updateWithCommitReceipt(
        query,
        'UPDATE workflow_revisions SET reference_summary=$1::jsonb WHERE revision_id=$2',
        [summary, broken.revision_id],
      );
      assert.equal(changed, true);
    }
    const old = '{"version":0,"large":9007199254740993}';
    await replaceSummary(old);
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
    await replaceSummary('{"version":2}');
    assert.equal(
      await repairRecoverySummary(query, row, canonical),
      false,
      'CAS cannot overwrite concurrent or future metadata',
    );
    row.previous = '{"version": 2}';
    assert.equal(await repairRecoverySummary(query, row, canonical), false, 'Future formats are never downgraded');
    await replaceSummary(old);
    const exactPrevious = (
      await observer.query('SELECT reference_summary::text AS value FROM workflow_revisions WHERE revision_id=$1', [
        broken.revision_id,
      ])
    ).rows[0].value;
    const candidate = { ...row, previous: exactPrevious };
    assert.equal(await repairRecoverySummary(query, candidate, canonical), true);

    // Lose only the acknowledgement of real SQL. The same revision already
    // has a successful receipt, which must not confirm a subsequent CAS miss.
    const timeout = new Error('Query read timeout');
    function loseWriteReply(): RecoveryQuery {
      let calls = 0;
      return async (sql, values) => {
        if (++calls > 1) {
          assert.equal(calls, 2, 'Only one confirmation read is allowed');
          assert.match(sql, /^SELECT\b/i, 'An uncertain update must never be replayed');
        }
        const result = await observer.query(sql, values);
        if (calls === 1) throw timeout;
        return result.rows;
      };
    }
    await assert.rejects(repairRecoverySummary(loseWriteReply(), candidate, canonical), (error) => error === timeout);
    await replaceSummary(old);
    assert.equal(await repairRecoverySummary(loseWriteReply(), candidate, canonical), true);
  } finally {
    await observer.end();
  }
  // Hold a real signed S3 GET while the draft is replaced. The immutable old
  // revision may still be repaired in its published role, but cannot enter the view.
  const switching = await add(project('switching', ['target']), true);
  function holdDownload() {
    const arrived = createDeferred<ServerResponse>();
    return {
      arrived,
      release: createDeferred<void>(),
      async waitForRequest(pass: Promise<unknown>) {
        const first = await Promise.race([arrived.promise, pass]);
        if (!(first instanceof ServerResponse)) assert.fail(`Recovery ended before GET: ${JSON.stringify(first)}`);
      },
      async waitForClose() {
        const response = await arrived.promise;
        if (!response.closed) await once(response, 'close', { signal: AbortSignal.timeout(5000) });
      },
    };
  }
  let held: ReturnType<typeof holdDownload> | undefined = holdDownload();
  let gets = 0;
  const proxy = createServer(async (req, res) => {
    gets++;
    const gate = held;
    if (gate) {
      gate.arrived.resolve(res);
      await gate.release.promise;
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
    await held.waitForRequest(checking);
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
    held.release.resolve();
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
    await held.waitForClose();

    const stalled = await add(project('stalled'), true);
    const stalledScope = { kind: 'references' as const, projectId: 'stalled', revisionId: stalled.revision_id };
    held = holdDownload();
    clock += 60_001;
    const stalling = throughProxy.run(stalledScope, signal, () => true);
    await held.waitForRequest(stalling);
    const timedOut = await stalling;
    assert.equal(timedOut.status, 'partial');
    assert.equal(timedOut.sources[0]?.projectId, 'stalled', 'A timed-out source must remain identifiable');
    assert.equal(timedOut.sources[0]!.issues[0]!.code, 'work-limit');
    await held.waitForClose();
    held.release.resolve();

    // After a timeout the next admitted pass must make a fresh GET, exclude
    // competing owners and close the download on cancellation.
    held = holdDownload();
    clock += 60_001;
    const controller = new AbortController();
    const cancelled = throughProxy.run(stalledScope, controller.signal, () => true);
    await held.waitForRequest(cancelled);
    assert.equal((await recovery.run(stalledScope, signal, () => true)).status, 'busy');
    controller.abort();
    await assert.rejects(cancelled, (error) => error === controller.signal.reason);
    await held.waitForClose();
    held.release.resolve();

    // Failed legacy reads still consume reserved bytes. Five small metadata
    // records must not turn the 32 MiB attempted-read budget into unlimited GETs.
    held = undefined;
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
    assert.equal(retried.repaired, 1, JSON.stringify(retried));
    assert.equal(retried.sources[0]!.complete, true);
    const persisted = await pool.query(
      "SELECT reference_summary->>'state' AS state FROM workflow_revisions WHERE revision_id=$1",
      [retryRevision],
    );
    assert.equal(persisted.rows[0].state, 'complete', 'The repaired summary must be visible on a separate connection');
  } finally {
    held?.release.resolve();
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
