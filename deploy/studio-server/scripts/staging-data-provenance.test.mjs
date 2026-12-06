import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describeBuild } from '../../../packages/studio-server-web/production/assets.mjs';
import { fixtureNamespaceReceiptIds } from './lib/fixture-namespace-receipts.mjs';
import {
  stagingDataMetadata,
  stagingWebAssetScript,
  assertStagingDataProvenance,
  readStagingDataProvenance,
  captureStagingDataProvenance,
  preserveRetainedDataHistory,
} from './lib/staging-data-provenance.mjs';
import { checkedRetainedDataHistory, retainedDataHistoryFromSnapshot } from './lib/retained-data-history.mjs';
import { removeOwnedFixtureFolder } from './lib/retained-staging-cleanup.mjs';

test('unavailable recovery metadata cannot fail a rollout or issue a fallback journal write', async () => {
  const state = {
    read: async () => {
      throw Error('cancelled or unavailable journal');
    },
    change: async () => assert.fail('Optional diagnostics must not issue a fallback mutation'),
  };
  assert.deepEqual(await captureStagingDataProvenance(state, 'unused', 'settled'), {
    outcome: 'unavailable',
    phase: 'settled',
  });
});

async function collect({
  extraPage = false,
  columns = { workflow_id: 'fixture', project_blob_key: 'project', secret: 'not-for-diagnostics' },
  tables = { workflows: [columns] },
  historyOwners = [],
} = {}) {
  const commands = [],
    require = createRequire(import.meta.url);
  let output,
    ended = false,
    destroyed = false;
  class Client {
    async connect() {}
    async end() {
      ended = true;
    }
    async query(sql) {
      commands.push(sql);
      if (sql.includes('FROM pg_tables')) return { rows: Object.keys(tables).map((tablename) => ({ tablename })) };
      if (sql.startsWith('SELECT to_jsonb'))
        return { rows: tables[sql.match(/public\."([^"]+)"/)[1]].map((row) => ({ row })) };
      return { rows: [] };
    }
  }
  class ListBucketsCommand {}
  class ListObjectsV2Command {
    constructor(input) {
      this.input = input;
    }
  }
  class S3Client {
    destroy() {
      destroyed = true;
    }
    async send(command) {
      if (command instanceof ListBucketsCommand) return { Buckets: [{ Name: 'rivet-release-gate' }] };
      return {
        Contents: [{ Key: 'workflows/project', Size: 1, ETag: 'etag' }],
        IsTruncated: extraPage,
        ...(extraPage ? { NextContinuationToken: 'repeated' } : {}),
      };
    }
  }
  const run = vm.runInNewContext(`(${stagingDataMetadata.toString()})(${JSON.stringify(historyOwners)})`, {
    require: (name) =>
      name === 'pg'
        ? { Client }
        : name === '@aws-sdk/client-s3'
          ? { S3Client, ListBucketsCommand, ListObjectsV2Command }
          : require(name),
    process: {
      env: {
        RIVET_DEPLOYMENT_DATABASE_HOST: 'release-gate-postgres',
        RIVET_DEPLOYMENT_DATABASE_NAME: 'rivet',
        RIVET_DEPLOYMENT_STORAGE_ENDPOINT: 'http://release-gate-minio:9000',
        RIVET_DEPLOYMENT_STORAGE_BUCKET: 'rivet-release-gate',
      },
    },
    URL,
    Buffer,
    AbortSignal,
    console: {
      log: (value) => {
        output = value;
      },
    },
  });
  return { run, commands, output: () => output, closed: () => ended && destroyed };
}
test('the actual serialized backend reader uses a read-only transaction and returns no row values or credentials', async () => {
  const f = await collect();
  await f.run;
  assert.equal(f.commands[0], 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  assert.equal(f.commands.at(-1), 'ROLLBACK');
  assert.ok(f.commands.every((s) => /^(SELECT|BEGIN|SET LOCAL|ROLLBACK)/.test(s)));
  assert.ok(!f.output().includes('not-for-diagnostics'));
  assert.deepEqual(JSON.parse(f.output()).tables.workflows[0].objects, ['workflows/project']);
  assert.ok(f.closed());
});

test('web-app ownership is derived from the exact saved app and revision without exposing its private principal', async () => {
  const tables = {
    workflow_revisions: [{ workflow_id: 'fixture', revision_id: 'revision' }],
    workflow_web_apps: [{ workflow_id: 'fixture', slug: 'app', revision_id: 'revision' }],
    web_app_action_runs: [{ run_id: 'run', owner_scope: 'oauth:private-person:published:app:managed:revision' }],
  };
  const f = await collect({ tables });
  await f.run;
  assert.equal(JSON.parse(f.output()).tables.web_app_action_runs[0].workflow_id, 'fixture');
  assert.ok(!f.output().includes('private-person'));
  tables.web_app_action_runs[0].owner_scope = 'oauth:private-person:published:other:managed:revision';
  const foreign = await collect({ tables });
  await assert.rejects(foreign.run, (error) => {
    assert.match(error.message, /Unowned web-app action/);
    assert.deepEqual(
      { ...error.rivetStagingContext },
      { stage: 'action-ownership', table: 'web_app_action_runs', rows: 1, totalRows: 3, objects: 0 },
    );
    assert.ok(!JSON.stringify(error.rivetStagingContext).includes('private-person'));
    return true;
  });
  assert.equal(foreign.output(), undefined);
  assert.ok(foreign.closed());
});

test('serialized metadata failures retain only the reader and source location', async () => {
  const messages = [];
  let exitCode;
  await vm.runInNewContext(
    stagingWebAssetScript(),
    {
      require() {
        throw Error('private credential must not be reported');
      },
      process: {
        set exitCode(value) {
          exitCode = value;
        },
      },
      console: { error: (message) => messages.push(message) },
    },
    { filename: '[eval]' },
  );
  assert.equal(exitCode, 1);
  assert.equal(messages.length, 1);
  const report = JSON.parse(messages[0]);
  assert.equal(report.rivetStagingReaderError, 1);
  assert.equal(report.reader, 'web');
  assert.equal(report.name, 'Error');
  assert.ok(report.site.line > 0 && report.site.column > 0);
  assert.ok(!messages[0].includes('private credential'));
});

test('run-result ownership uses the schema root project field and new web assets need matching content identity', async () => {
  const record = {
    operation: { operationId: 'test' },
    namespaceUid: 'namespace',
    fixtureCreations: [{ kind: 'project', requestId: 'request', receipt: { id: 'fixture' } }],
  };
  const row = (fields) => ({ hash: 'a'.repeat(64), objects: [], ...fields });
  const baseline = {
    protocol: 1,
    operationId: 'test',
    namespaceUid: 'namespace',
    objects: [],
    tables: { workflows: [row({ workflow_id: 'fixture' })] },
  };
  const current = structuredClone(baseline);
  current.tables.workflow_event_run_results = [row({ root_project_id: 'fixture' })];
  current.webAssets = [{ key: 'asset', etag: 'content', size: 10 }];
  current.objects = structuredClone(current.webAssets);
  assert.doesNotThrow(() => assertStagingDataProvenance(current, record, baseline));
  current.objects[0].etag = 'changed';
  assert.throws(() => assertStagingDataProvenance(current, record, baseline), /Unreferenced staging object/);
  current.objects = [];
  current.tables.workflow_event_run_results[0].root_project_id = 'foreign';
  assert.throws(() => assertStagingDataProvenance(current, record, baseline), /Foreign workflow_event_run_results/);
});

test('reused staging accepts verified prior receipts and cleanup writes but rejects unknown receipts', () => {
  const record = {
    operation: { operationId: 'current' },
    namespaceUid: 'namespace',
    inheritedNamespaceReceiptIds: ['prior-create', 'prior-delete'],
    fixtureFolderIntent: 'current-folder',
    fixtureCreations: [{ kind: 'project', requestId: 'current-project', receipt: { id: 'fixture' } }],
  };
  const row = (fields) => ({ hash: 'a'.repeat(64), objects: [], ...fields });
  const snapshot = {
    protocol: 1,
    operationId: 'current',
    namespaceUid: 'namespace',
    objects: [],
    tables: {
      workflows: [row({ workflow_id: 'fixture' })],
      workflow_namespace_receipts: ['prior-create', 'prior-delete', 'current-folder', 'current-project'].map(
        (operation_id) => row({ operation_id }),
      ),
    },
  };
  assert.doesNotThrow(() => assertStagingDataProvenance(snapshot, record, snapshot));
  snapshot.tables.workflow_namespace_receipts.push(row({ operation_id: 'foreign' }));
  assert.throws(() => assertStagingDataProvenance(snapshot, record, snapshot));
  assert.equal(fixtureNamespaceReceiptIds({ inheritedNamespaceReceiptIds: 'not-an-array' }), null);
  assert.equal(fixtureNamespaceReceiptIds({ inheritedNamespaceReceiptIds: Array(10001).fill(null) }), null);
  assert.equal(
    fixtureNamespaceReceiptIds({ inheritedNamespaceReceiptIds: Array.from({ length: 10001 }, (_, n) => String(n)) }),
    null,
  );
});

// test-style: fixture-write: Build two temporary public web assets to compare the publisher with the private inspector.
test('the serialized asset reader proves the actual publisher manifest and compressed objects', async (t) => {
  const require = createRequire(import.meta.url);
  const files = { 'index.html': Buffer.from('<head></head>'), 'main.js': Buffer.from('export const x=1;') };
  let output;
  const finished = new Promise((resolve) => {
    const source = stagingWebAssetScript();
    vm.runInNewContext(source, {
      require: (name) =>
        name === 'node:fs/promises'
          ? {
              readdir: async () =>
                Object.keys(files).map((name) => ({ name, isSymbolicLink: () => false, isDirectory: () => false })),
              lstat: async (filename) => ({ isFile: () => true, size: files[filename.split(/[\\/]/).at(-1)].length }),
              readFile: async (filename) => files[filename.split(/[\\/]/).at(-1)],
            }
          : require(name),
      process: {
        env: {
          RIVET_DEPLOYMENT_STORAGE_ENDPOINT: 'http://release-gate-minio:9000',
          RIVET_DEPLOYMENT_STORAGE_BUCKET: 'rivet-release-gate',
          RIVET_WEB_ASSETS_INSTALLATION: 'installation',
        },
        set exitCode(value) {
          resolve(new Error('Asset collection failed: ' + value));
        },
      },
      Buffer,
      URL,
      console: {
        log: (value) => {
          output = JSON.parse(value);
          resolve();
        },
      },
    });
  });
  assert.equal(await finished, undefined);
  assert.equal(output.length, 3); // The manifest plus both content objects.
  const id = createHash('sha256').update(files['main.js']).digest('hex');
  const compressed = gzipSync(files['main.js']);
  assert.deepEqual(
    output.find((o) => o.key.endsWith(`/${id}.gz`)),
    {
      key: `workflows/web-assets/${createHash('sha256').update('installation').digest('hex')}/${id}.gz`,
      size: compressed.length,
      etag: '"' + createHash('md5').update(compressed).digest('hex') + '"',
    },
  );
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'rivet-provenance-assets-'));
  t.after(() => fs.rm(folder, { recursive: true, force: true }));
  await Promise.all(Object.entries(files).map(([name, bytes]) => fs.writeFile(path.join(folder, name), bytes)));
  const manifest = await describeBuild(folder);
  const published = output.find((o) => o.key.endsWith(`/${manifest.id}.gz`));
  assert.equal(published?.size, gzipSync(manifest.body).length);
  assert.equal(published.etag, '"' + createHash('md5').update(gzipSync(manifest.body)).digest('hex') + '"');
});

test('live metadata binds both executable pods to their owned controllers and rejects an unknown image or restart', async () => {
  const image = { repository: 'registry.test/web', digest: 'sha256:' + 'a'.repeat(64) };
  const record = {
    namespace: 'fixture',
    namespaceUid: 'ns',
    release: 'rivet',
    operation: { operationId: 'run', previous: { images: { web: image } }, candidate: { images: { web: image } } },
  };
  const labels = (component) => ({ 'app.kubernetes.io/component': component, 'app.kubernetes.io/instance': 'rivet' });
  const pod = (name, component, kind, uid) => ({
    metadata: {
      name,
      uid: name,
      labels: labels(component),
      ownerReferences: [{ controller: true, kind, uid, name: uid }],
    },
    spec: { containers: [{ name: component, image: `${image.repository}@${image.digest}` }] },
    status: { containerStatuses: [{ name: component, containerID: name + '-container', state: { running: {} } }] },
  });
  const backend = pod('backend', 'backend', 'StatefulSet', 'backend-controller');
  const web = pod('web', 'web', 'ReplicaSet', 'web-rs');
  let restart = false;
  const selectors = { owned: 'fixture' };
  const execs = [];
  const state = {
    read: async () => ({ record }),
    namespace: async () => ({ metadata: { uid: 'ns' } }),
    api: {
      json: async (_method, url) => {
        if (url.includes('/services/')) return { metadata: { uid: 'service' }, spec: { selector: selectors } };
        if (url.endsWith('/deployments/release-gate-postgres') || url.endsWith('/deployments/release-gate-minio'))
          return { metadata: { uid: 'store' }, spec: { selector: { matchLabels: selectors } } };
        if (url.includes('/pods?')) return { items: [backend, web] };
        if (url.endsWith('/statefulsets/rivet-ha-backend')) return { metadata: { uid: 'backend-controller' } };
        if (url.endsWith('/replicasets/web-rs'))
          return {
            metadata: {
              uid: 'web-rs',
              ownerReferences: [{ controller: true, kind: 'Deployment', uid: 'web-controller', name: 'rivet-ha-web' }],
            },
          };
        if (url.endsWith('/deployments/rivet-ha-web'))
          return { metadata: { uid: 'web-controller', labels: labels('web') } };
        if (url.endsWith('/pods/backend')) return backend;
        if (url.endsWith('/pods/web')) {
          const result = structuredClone(web);
          if (restart) result.status.containerStatuses[0].containerID = 'restarted';
          return result;
        }
        throw Error('Unexpected request ' + url);
      },
      exec: async (_url, _args, { container }) => {
        execs.push(container);
        return container === 'backend' ? '{"tables":{},"objects":[]}' : '[]';
      },
    },
  };
  assert.equal((await readStagingDataProvenance(state)).namespaceUid, 'ns');
  assert.deepEqual(execs, ['backend', 'web']);
  web.spec.containers[0].image = 'registry.test/unknown:latest';
  await assert.rejects(readStagingDataProvenance(state), /Unexpected staging web image/);
  assert.deepEqual(execs, ['backend', 'web', 'backend']);
  web.spec.containers[0].image = `${image.repository}@${image.digest}`;
  restart = true;
  await assert.rejects(readStagingDataProvenance(state));
});
test('a repeated object page fails closed and both readers are closed', async () => {
  const f = await collect({ extraPage: true });
  await assert.rejects(f.run);
  assert.equal(f.output(), undefined);
  assert.ok(f.closed());
});

const historyRecord = () => ({
  operation: { operationId: 'first' },
  namespaceUid: 'namespace',
  creationNonce: 'nonce',
  retainedApplication: { uid: 'application' },
  closed: true,
  acceptedWorkSettled: true,
  fixtureFolder: { namespaceId: 'folder', relativePath: 'first' },
  fixtureCreations: [{ kind: 'project', requestId: 'create-first', receipt: { id: 'fixture' } }],
});

async function historyFixture() {
  const record = historyRecord();
  const tables = {
    workflows: [{ workflow_id: 'fixture', project_blob_key: 'project' }],
    workflow_revisions: [{ workflow_id: 'fixture', revision_id: 'revision' }],
    workflow_web_apps: [{ workflow_id: 'fixture', slug: 'app', revision_id: 'revision' }],
    web_app_action_runs: [
      { run_id: 'action', owner_scope: 'oauth:private-person:published:app:managed:revision', status: 'completed' },
    ],
    workflow_recordings: [{ recording_id: 'recording', workflow_id: 'fixture', recording_blob_key: 'project' }],
    workflow_run_evidence: [{ run_id: 'recording', workflow_id: 'fixture', notified: false }],
    workflow_recording_project_snapshots: [{ workflow_id: 'fixture', digest: 'digest', object_key: 'project' }],
    workflow_events: [
      { event_id: 'event', operation_id: 'event-operation', project_id: 'fixture', root_project_id: 'fixture' },
    ],
    workflow_event_run_results: [{ source: 'published', root_project_id: 'fixture', root_run_id: 'recording' }],
  };
  const f = await collect({ tables });
  await f.run;
  const snapshot = { protocol: 1, operationId: 'first', namespaceUid: 'namespace', ...JSON.parse(f.output()) };
  assertStagingDataProvenance(snapshot, record, snapshot);
  return { record, tables, snapshot };
}

test('retained rows remain owned after deletion and slug reuse without trusting another row from the old project', async () => {
  const { record, tables, snapshot } = await historyFixture();
  const history = retainedDataHistoryFromSnapshot(snapshot, record);
  const next = {
    ...record,
    operation: { operationId: 'next' },
    retainedDataHistory: history,
    fixtureCreations: [{ kind: 'project', requestId: 'create-next', receipt: { id: 'next-project' } }],
  };
  tables.workflows = [{ workflow_id: 'next-project', project_blob_key: 'project' }];
  tables.workflow_revisions = [{ workflow_id: 'next-project', revision_id: 'next-revision' }];
  tables.workflow_web_apps = [{ workflow_id: 'next-project', slug: 'app', revision_id: 'next-revision' }];
  tables.workflow_run_evidence[0].notified = true;
  const f = await collect({ tables, historyOwners: history.rows.web_app_action_runs });
  await f.run;
  const after = { ...JSON.parse(f.output()), protocol: 1, operationId: 'next', namespaceUid: 'namespace' };
  assertStagingDataProvenance(after, next, snapshot);
  assert.ok(!f.output().includes('private-person'));
  after.tables.workflow_recordings.push({ ...after.tables.workflow_recordings[0], identity: 'e'.repeat(64) });
  assert.throws(() => assertStagingDataProvenance(after, next, snapshot), /Foreign workflow_recordings row/);
  tables.web_app_action_runs[0].owner_scope = 'oauth:changed-person:published:app:managed:revision';
  const changed = await collect({ tables, historyOwners: history.rows.web_app_action_runs });
  await assert.rejects(changed.run, /Unowned web-app action/);
});

test('retained history is scoped, bounded, acknowledged, and permits only known deletion-outbox objects', async () => {
  const { record, snapshot } = await historyFixture();
  const history = retainedDataHistoryFromSnapshot(snapshot, record);
  const bound = { ...record, retainedDataHistory: history };
  for (const [field, value] of [
    ['namespaceUid', 'other'],
    ['applicationUid', 'other'],
    ['applicationNonce', 'other'],
  ])
    assert.throws(() => checkedRetainedDataHistory({ ...bound, retainedDataHistory: { ...history, [field]: value } }));
  assert.throws(() => checkedRetainedDataHistory({ ...bound, retainedDataHistorySeal: 'wrong' }));
  assert.throws(() =>
    checkedRetainedDataHistory({
      ...bound,
      retainedDataHistory: { ...history, rows: { ...history.rows, workflows: [] } },
    }),
  );
  assert.throws(() =>
    checkedRetainedDataHistory({ ...bound, retainedDataHistory: { ...history, objects: Array(20001).fill('object') } }),
  );
  const withOutbox = structuredClone(snapshot);
  withOutbox.tables.managed_object_deletion_outbox = [{ hash: 'a'.repeat(64), objects: ['workflows/project'] }];
  assertStagingDataProvenance(withOutbox, bound, snapshot);
  withOutbox.tables.managed_object_deletion_outbox[0].objects = ['workflows/foreign'];
  assert.throws(() => assertStagingDataProvenance(withOutbox, bound, snapshot), /Unowned object deletion request/);
});

test('history preservation observes a committed lost reply without repeating its write', async () => {
  const { record, snapshot } = await historyFixture();
  let writes = 0,
    reads = 0;
  const state = {
    application: { owned: async () => {} },
    read: async () => ({ record }),
    change: async (fn) => {
      writes++;
      await fn(record);
      throw Error('lost acknowledgement');
    },
  };
  const readData = async () => {
    reads++;
    return snapshot;
  };
  await assert.rejects(preserveRetainedDataHistory(state, readData), /lost acknowledgement/);
  await preserveRetainedDataHistory(state, readData);
  assert.equal(writes, 1);
  assert.equal(reads, 1);
  assert.ok(checkedRetainedDataHistory(record));
});

test('unconfirmed history prevents the shared cleanup helper from issuing its first unpublish', async () => {
  const { record, snapshot } = await historyFixture();
  let writes = 0;
  const state = {
    application: { owned: async () => {} },
    read: async () => ({ record }),
    change: async () => {
      throw Error('history not acknowledged');
    },
  };
  const gate = {
    config: { baseUrl: 'https://fixture.test' },
    readStagingDataProvenance: async () => snapshot,
    requestWorkflow: async (_base, _route, options) => {
      if (options?.method === 'POST') writes++;
      return { folders: [{ relativePath: 'first', namespaceId: 'folder' }] };
    },
  };
  await assert.rejects(removeOwnedFixtureFolder(state, gate, record), /history not acknowledged/);
  assert.equal(writes, 0);
});

test('retained action evidence cannot exceed the native exec argument before any Kubernetes read', async () => {
  const record = historyRecord();
  record.retainedDataHistory = {
    protocol: 1,
    namespaceUid: record.namespaceUid,
    applicationUid: record.retainedApplication.uid,
    applicationNonce: record.creationNonce,
    rows: {
      web_app_action_runs: Array.from({ length: 1000 }, (_, i) => [i.toString(16).padStart(64, '0'), 'fixture']),
    },
    objects: [],
  };
  await assert.rejects(
    readStagingDataProvenance({
      read: async () => ({ record }),
      namespace: () => assert.fail('Oversized history must fail before Kubernetes access'),
    }),
    /bounded exec argument/,
  );
});
