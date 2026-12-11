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
  stagingObservationTables,
  stagingWebAssetScript,
  assertStagingDataProvenance,
  assertStagingDataOwnership,
  assertStagingConfiguration,
  assertStagingProvenanceArchive,
  readStagingDataProvenance,
  captureStagingDataProvenance,
  preserveRetainedDataHistory,
  provenanceBytesHash,
  stagingDataProvenanceOrigin,
  acknowledgeStagingBrowserAssets,
  assertStagingBrowserAssets,
} from './lib/staging-data-provenance.mjs';
import { stagingProvenanceFixture } from './test-fixtures/staging-provenance.mjs';
import { stagingReleasePair } from './test-fixtures/release-pair.mjs';
import { checkedRetainedDataHistory, retainedDataHistoryFromProof } from './lib/retained-data-history.mjs';
import { removeOwnedFixtureFolder } from './lib/retained-staging-cleanup.mjs';
import { stagingArtifactIdentity, stagingOwnershipDiagnostic } from './lib/staging-object-ownership.mjs';
import { ciRetainedDiagnostic } from './lib/ci-retained-diagnostics.mjs';
import { qualificationHash } from './lib/runtime-qualification-execution.mjs';
import { createKubernetesTransport, KubernetesExecFailed } from './lib/execution-autoscaler-kubernetes.mjs';
import { stagingReadFailureDiagnostic, sanitizeStagingReadFailure } from './lib/staging-data-provenance.mjs';

test('serialized metadata diagnostics retain only the native safe fields', () => {
  const input = {
    phase: 'backend-metadata',
    outcome: 'unknown',
    exitCode: 1,
    secret: 'PRIVATE',
    reader: {
      reader: 'backend',
      name: 'Error',
      site: { line: 5, column: 2 },
      context: { stage: 'table-rows', table: 'workflow_run_evidence', rows: 3, totalRows: 4, secret: 'PRIVATE' },
    },
  };
  const result = sanitizeStagingReadFailure(input);
  assert.equal(result.reader.context.table, 'workflow_run_evidence');
  assert.equal(result.outcome, 'unknown');
  assert.equal(result.exitCode, 1);
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE|secret/);
  assert.deepEqual(sanitizeStagingReadFailure(result), result);
  assert.equal(sanitizeStagingReadFailure({ ...input, exitCode: null }).exitCode, null);
  assert.equal(sanitizeStagingReadFailure({ ...input, exitCode: 'PRIVATE' }).exitCode, null);
  assert.equal(sanitizeStagingReadFailure({ phase: 'PRIVATE' }), undefined);
});

test('oldest-browser asset ownership is bound to the actual publisher, image, installation and bytes', async () => {
  const { previous, candidate } = stagingReleasePair();
  const installation = createHash('sha256').update('fixture/rivet').digest('hex');
  const assets = [
    { key: `workflows/web-assets/${installation}/${'a'.repeat(64)}.gz`, size: 12, etag: '"' + 'b'.repeat(32) + '"' },
  ];
  const record = {
    namespace: 'fixture',
    namespaceUid: 'ns',
    release: 'rivet',
    operation: { operationId: 'operation', previous, candidate },
  };
  const publisher = { name: 'publisher', uid: 'publisher-uid', owner: 'owner', image: candidate.images.web };
  const pod = {
    metadata: { uid: publisher.uid, labels: { 'rivet.dev/browser-publisher': publisher.owner } },
    spec: { containers: [{ name: 'web', image: `${publisher.image.repository}@${publisher.image.digest}` }] },
    status: { containerStatuses: [{ name: 'web', containerID: 'container', state: { running: {} } }] },
  };
  const state = {
    application: { owned: async () => {} },
    read: async () => ({ record }),
    api: { json: async () => pod, exec: async () => JSON.stringify(assets) },
    change: async (change) => change(record),
  };
  await acknowledgeStagingBrowserAssets(state, publisher);
  assert.deepEqual(assertStagingBrowserAssets(record, 'workflows/'), assets);
  for (const change of [
    (r) => {
      r.browserAssetProvenance.assets[0].etag = 'changed';
    },
    (r) => {
      r.namespaceUid = 'replacement';
    },
    (r) => {
      r.operation.candidate.images.web.digest = 'sha256:' + 'e'.repeat(64);
    },
  ]) {
    const altered = structuredClone(record);
    change(altered);
    assert.throws(() => assertStagingBrowserAssets(altered, 'workflows/'));
  }
  assert.throws(() => assertStagingBrowserAssets(record, 'other-prefix/'));
  await assert.rejects(acknowledgeStagingBrowserAssets(state, publisher), /not be replayed/);
});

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
  tableColumns = {},
  includeLedger = true,
} = {}) {
  if (includeLedger) tables = { workflow_run_evidence: [], ...tables };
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
    async query(sql, parameters) {
      commands.push(sql);
      if (sql.includes('FROM pg_tables')) return { rows: Object.keys(tables).map((tablename) => ({ tablename })) };
      if (sql.includes('FROM information_schema.columns'))
        return {
          rows: (tableColumns[parameters[0]] ?? Object.keys(tables[parameters[0]][0] ?? { counter: 0 })).map(
            (column_name) => ({ column_name }),
          ),
        };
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
  const run = vm.runInNewContext(
    `(${stagingDataMetadata.toString()})(${JSON.stringify(historyOwners)},${JSON.stringify(stagingObservationTables)})`,
    {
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
    },
  );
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

test('retention projection permits only the real deletion trigger changes and exposes no evidence contents', async () => {
  const row = {
    run_id: 'run',
    workflow_id: 'fixture',
    availability: 'available',
    manifest_json: null,
    pending_bytes: '0',
    updated_at: 'before',
    input_json: { private: 'keep-private' },
    outcome_json: { state: 'succeeded' },
  };
  const read = async (value) => {
    const f = await collect({ tables: { workflow_run_evidence: [value] } });
    await f.run;
    assert.ok(!f.output().includes('keep-private'));
    return JSON.parse(f.output()).tables.workflow_run_evidence[0];
  };
  const before = await read(row);
  const deleted = { ...row, availability: 'deleted', updated_at: 'after' };
  const after = await read(deleted);
  assert.notEqual(after.hash, before.hash);
  assert.equal(after.retentionHash, before.retentionHash);
  assert.equal(after.retentionDeleted, true);
  assert.equal(before.retentionDeleted, false);
  assert.notEqual((await read({ ...deleted, input_json: { changed: true } })).retentionHash, before.retentionHash);
  assert.equal((await read({ ...deleted, pending_bytes: '1' })).retentionDeleted, false);
  assert.equal((await read({ ...deleted, manifest_json: {} })).retentionDeleted, false);
});

const reconciliationFinding = () => ({
  domain: 'workflows',
  kind: 'unreferenced-object-candidate',
  subject_key: 'private-recording-key',
  first_seen_at: '2026-01-01T00:00:00Z',
  last_seen_at: '2026-01-01T00:00:00Z',
  last_observed_generation: 1,
  last_completed_observed_generation: 1,
  consecutive_complete_scans: 1,
  resolved_at: null,
});

test('reconciliation findings are observations even when populated with diagnostic object keys', async () => {
  const f = await collect({ tables: { managed_reconciliation_findings: [reconciliationFinding()] } });
  await f.run;
  assert.deepEqual(JSON.parse(f.output()).tables.managed_reconciliation_findings, []);
  assert.ok(
    !f.commands.some((sql) => sql.startsWith('SELECT to_jsonb') && sql.includes('managed_reconciliation_findings')),
  );
  assert.ok(!f.output().includes('private-recording-key'));
  assert.ok(f.closed());
});

test('known observation tables are projected before row and byte limits without querying their contents', async () => {
  const rows = Array.from({ length: 10001 }, () => ({ counter: 1, private_value: 'not-provenance' }));
  const f = await collect({
    tables: Object.fromEntries(stagingObservationTables.map((name) => [name, rows])),
    tableColumns: { managed_reconciliation_findings: Object.keys(reconciliationFinding()) },
  });
  await f.run;
  const metadata = JSON.parse(f.output());
  for (const table of stagingObservationTables) {
    assert.deepEqual(metadata.tables[table], []);
    assert.ok(!f.commands.some((sql) => sql.startsWith('SELECT to_jsonb') && sql.includes('"' + table + '"')));
  }
  assert.equal(metadata.pendingPersistence, 0);
  assert.ok(!f.output().includes('not-provenance'));
  assert.ok(f.closed());
});

for (const change of ['missing', 'extra'])
  test(`reconciliation findings reject a ${change} schema column`, async () => {
    const columns = Object.keys(reconciliationFinding());
    if (change === 'missing') columns.splice(columns.indexOf('subject_key'), 1);
    else columns.push('unreviewed_payload');
    const f = await collect({
      tables: { managed_reconciliation_findings: [reconciliationFinding()] },
      tableColumns: { managed_reconciliation_findings: columns },
    });
    await assert.rejects(f.run, /Reconciliation findings schema changed/);
    assert.equal(f.output(), undefined);
    assert.ok(f.closed());
  });

for (const table of ['workflow_recordings', 'resource_monitoring_unknown'])
  test('protected and unknown table limits remain strict: ' + table, async () => {
    const f = await collect({ tables: { [table]: Array.from({ length: 10001 }, () => ({ counter: 1 })) } });
    await assert.rejects(f.run, /Incomplete staging database inventory/);
    assert.equal(f.output(), undefined);
    assert.ok(f.closed());
  });

for (const column of ['object_key', 'private_blob_key'])
  test('observation projection cannot hide an artifact reference column: ' + column, async () => {
    const f = await collect({ tables: { resource_monitoring_minutes: [{ [column]: 'private-object' }] } });
    await assert.rejects(f.run, (error) => {
      assert.match(error.message, /Unexpected object reference column/);
      assert.equal(error.rivetStagingContext.stage, 'table-schema');
      assert.ok(!JSON.stringify(error.rivetStagingContext).includes('private-object'));
      return true;
    });
    assert.equal(f.output(), undefined);
    assert.ok(f.closed());
  });

test('an incomplete observation schema cannot be treated as an empty data table', async () => {
  const f = await collect({
    tables: { resource_monitoring_minutes: [] },
    tableColumns: { resource_monitoring_minutes: [] },
  });
  await assert.rejects(f.run, /Incomplete observation table schema/);
  assert.equal(f.output(), undefined);
  assert.ok(f.closed());
});

test('oversized inventory fails before output and identifies the byte boundary without row contents', async () => {
  const f = await collect({
    columns: {
      workflow_id: 'fixture',
      relative_path: 'private-path-'.repeat(200000),
    },
  });
  await assert.rejects(f.run, (error) => {
    assert.match(error.message, /Staging inventory byte bound exceeded/);
    const context = error.rivetStagingContext;
    assert.equal(context.stage, 'inventory-serialization');
    assert.equal(context.table, null);
    assert.equal(context.totalRows, 1);
    assert.equal(context.objects, 1);
    assert.equal(context.limitBytes, 2 * 1024 * 1024);
    assert.ok(context.bytes > context.limitBytes);
    assert.doesNotMatch(JSON.stringify(context), /private-path/);
    return true;
  });
  assert.equal(f.output(), undefined);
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
  current.tables.workflow_event_run_results = [row({ root_project_id: 'fixture', identity: 'e'.repeat(64) })];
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

function readerFixture(raw, onExec, webRaw = '[]') {
  const fixture = stagingProvenanceFixture({
    exec: async (target, command, options) => {
      await onExec?.(target, command, options);
      return options.container === 'backend' ? raw : webRaw;
    },
  });
  const image = { repository: 'registry.test/web', digest: 'sha256:' + 'a'.repeat(64) };
  const record = {
    namespace: 'fixture',
    namespaceUid: 'ns',
    release: 'rivet',
    operation: { operationId: 'run', previous: { images: { web: image } }, candidate: { images: { web: image } } },
  };
  return {
    ...fixture,
    record,
    state: { read: async () => ({ record }), namespace: fixture.namespace, api: fixture.api },
  };
}

for (const pending of [false, true])
  test('actual collector output crosses the live reader with pending=' + pending, async () => {
    const f = await collect({
      tables: {
        workflow_run_evidence: pending ? [{ run_id: 'run', workflow_id: 'fixture', availability: 'pending' }] : [],
      },
    });
    await f.run;
    const calls = [];
    const reader = readerFixture(f.output(), (_target, _command, options) => calls.push(options.container));
    const snapshot = await readStagingDataProvenance(reader.state);
    assert.equal(snapshot.pendingPersistence, pending ? 1 : 0);
    assert.equal(snapshot.storagePrefix, 'workflows/');
    assert.equal(snapshot.namespaceUid, 'ns');
    assert.deepEqual(calls, ['backend', 'web']);
  });

test('missing persistence ledger cannot become an observed zero', async () => {
  const f = await collect({ includeLedger: false });
  await assert.rejects(f.run, /persistence ledger/);
  assert.equal(f.output(), undefined);
  assert.ok(f.closed());
});

for (const [label, value] of [
  ['missing', undefined],
  ['null', null],
  ['string', '0'],
  ['fraction', 0.5],
  ['negative', -1],
  ['unsafe', Number.MAX_SAFE_INTEGER + 1],
  ['greater than ledger rows', 1],
])
  test('live decoder rejects a ' + label + ' persistence count before reading web assets', async () => {
    const f = await collect();
    await f.run;
    const payload = { ...JSON.parse(f.output()), pendingPersistence: value };
    const calls = [];
    const reader = readerFixture(JSON.stringify(payload), (_t, _c, o) => calls.push(o.container));
    await assert.rejects(readStagingDataProvenance(reader.state), /pending persistence/);
    assert.deepEqual(calls, ['backend']);
  });

for (const [label, change, expected] of [
  [
    'missing prefix',
    (p) => {
      delete p.storagePrefix;
    },
    /Invalid backend metadata storage prefix/,
  ],
  [
    'unsafe prefix',
    (p) => {
      p.storagePrefix = '../PRIVATE-RAW-CONTENTS/';
    },
    /Invalid backend metadata storage prefix/,
  ],
  [
    'backslash prefix',
    (p) => {
      p.storagePrefix = String.fromCharCode(92) + 'PRIVATE-RAW-CONTENTS/';
    },
    /Invalid backend metadata storage prefix/,
  ],
  [
    'missing tables',
    (p) => {
      delete p.tables;
    },
    /Invalid backend metadata tables/,
  ],
  [
    'table map',
    (p) => {
      p.tables = [];
    },
    /Invalid backend metadata tables/,
  ],
  [
    'table name',
    (p) => {
      p.tables['PRIVATE-RAW-CONTENTS'] = [];
    },
    /Invalid staging table name/,
  ],
  [
    'table rows',
    (p) => {
      p.tables.workflows = {};
    },
    /Incomplete staging table rows/,
  ],
  [
    'missing ledger',
    (p) => {
      delete p.tables.workflow_run_evidence;
    },
    /Missing recording persistence ledger/,
  ],
  [
    'objects',
    (p) => {
      p.objects = {};
    },
    /Incomplete staging object inventory/,
  ],
  [
    'object metadata',
    (p) => {
      p.objects[0].etag = null;
    },
    /Invalid staging object metadata/,
  ],
  ...['protocol', 'operationId', 'namespaceUid', 'observedAt', 'webAssets', 'extra'].map((k) => [
    k,
    (p) => {
      p[k] = 'PRIVATE-RAW-CONTENTS';
    },
    /Unexpected backend metadata fields/,
  ]),
])
  test('live decoder rejects ' + label + ' at its own boundary without exposing contents', async () => {
    const f = await collect();
    await f.run;
    const payload = JSON.parse(f.output());
    payload.tables.workflows[0].workflow_id = 'PRIVATE-RAW-CONTENTS';
    change(payload);
    const calls = [];
    const reader = readerFixture(JSON.stringify(payload), (_target, _command, o) => calls.push(o.container));
    await assert.rejects(readStagingDataProvenance(reader.state), (error) => {
      assert.match(error.message, expected);
      assert.doesNotMatch(String(error) + JSON.stringify(error), /PRIVATE-RAW-CONTENTS/);
      return true;
    });
    assert.deepEqual(calls, ['backend']);
  });

for (const [label, raw, expected] of [
  ['truncated', '{"secret":"PRIVATE-RAW-CONTENTS', /Invalid backend metadata JSON/],
  ['null', 'null', /Invalid backend metadata object/],
  ['array', '[]', /Invalid backend metadata object/],
  ['oversized', ' '.repeat(2 * 1024 * 1024 + 1), /Incomplete backend metadata/],
])
  test('live decoder rejects ' + label + ' output without exposing contents', async () => {
    await assert.rejects(readStagingDataProvenance(readerFixture(raw).state), (error) => {
      assert.match(error.message, expected);
      assert.doesNotMatch(String(error) + JSON.stringify(error), /PRIVATE-RAW-CONTENTS/);
      return true;
    });
  });

for (const [label, raw, expected] of [
  ['truncated', '{"secret":"PRIVATE-RAW-CONTENTS', /Invalid web metadata JSON/],
  ['object', '{}', /Invalid web asset inventory/],
  ['null', 'null', /Invalid web asset inventory/],
  ['oversized', ' '.repeat(1024 * 1024 + 1), /Incomplete web metadata/],
])
  test('live web decoder rejects ' + label + ' output without exposing contents', async () => {
    const f = await collect();
    await f.run;
    const calls = [];
    const reader = readerFixture(f.output(), (_target, _command, o) => calls.push(o.container), raw);
    await assert.rejects(readStagingDataProvenance(reader.state), (error) => {
      assert.match(error.message, expected);
      assert.doesNotMatch(String(error) + JSON.stringify(error), /PRIVATE-RAW-CONTENTS/);
      return true;
    });
    assert.deepEqual(calls, ['backend', 'web']);
  });

test('browser asset acknowledgement uses the same safe live decoder before writing', async () => {
  const reader = readerFixture('', undefined, '{"secret":"PRIVATE-RAW-CONTENTS');
  reader.web.metadata.labels['rivet.dev/browser-publisher'] = 'owned-publisher';
  const state = {
    ...reader.state,
    application: { owned: async () => {} },
    change: () => assert.fail('Malformed publisher metadata must not be acknowledged'),
  };
  await assert.rejects(
    acknowledgeStagingBrowserAssets(state, {
      name: reader.web.metadata.name,
      uid: reader.web.metadata.uid,
      owner: 'owned-publisher',
      image: reader.record.operation.candidate.images.web,
    }),
    (error) => {
      assert.match(error.message, /Invalid web metadata JSON/);
      assert.doesNotMatch(String(error) + JSON.stringify(error), /PRIVATE-RAW-CONTENTS/);
      return true;
    },
  );
});

test('live metadata detects either reader restarting at the container identity check', async () => {
  const f = await collect();
  await f.run;
  for (const field of ['backend', 'web']) {
    const reader = readerFixture(f.output(), (_target, _command, options) => {
      if (options.container === field) reader[field].status.containerStatuses[0].containerID = 'restarted';
    });
    await assert.rejects(readStagingDataProvenance(reader.state), (error) => {
      assert.equal(error.code, 'ERR_ASSERTION');
      assert.equal(error.actual, 'restarted');
      assert.equal(error.expected, field + '-container');
      return true;
    });
  }
});

for (const [label, alter, expected, calls] of [
  [
    'web image',
    (f) => {
      f.web.spec.containers[0].image = 'registry.test/unknown:latest';
    },
    /Unexpected staging web image/,
    ['backend'],
  ],
  [
    'backend owner',
    (f) => {
      f.backend.metadata.ownerReferences[0].uid = 'foreign';
    },
    /Unexpected staging backend owner/,
    [],
  ],
  [
    'web owner',
    (f) => {
      f.webReplicaSet.metadata.ownerReferences[0].uid = 'foreign';
    },
    /Unexpected staging web owner/,
    ['backend'],
  ],
  [
    'store selector',
    (f) => {
      f.stores[0].service.spec.selector = { app: 'foreign' };
    },
    /Foreign datastore routing/,
    [],
  ],
  [
    'namespace',
    (f) => {
      f.record.namespaceUid = 'foreign';
    },
    /Staging namespace identity changed/,
    [],
  ],
])
  test('live metadata rejects a changed ' + label + ' before reading unowned data', async () => {
    const f = await collect();
    await f.run;
    const actualCalls = [];
    const reader = readerFixture(f.output(), (_target, _command, o) => actualCalls.push(o.container));
    alter(reader);
    await assert.rejects(readStagingDataProvenance(reader.state), expected);
    assert.deepEqual(actualCalls, calls);
  });

test('collector process failure stops the reader without a web read or fallback snapshot', async () => {
  const calls = [];
  const failed = Object.freeze(Error('collector exited nonzero'));
  const reader = readerFixture('', (_t, _c, o) => {
    calls.push(o.container);
    throw failed;
  });
  await assert.rejects(readStagingDataProvenance(reader.state), (error) => error === failed);
  assert.deepEqual(stagingReadFailureDiagnostic(failed), { phase: 'backend-metadata' });
  assert.deepEqual(calls, ['backend']);
});

test('actual metadata reader failure survives websocket stderr and nonzero status without exposing private error text', async (t) => {
  const { createServer } = await import('node:http');
  const { once } = await import('node:events');
  const { WebSocket, WebSocketServer } = createRequire(
    new URL('../../../packages/studio-server-api/package.json', import.meta.url),
  )('ws');
  // Exec carries the bounded serialized reader in its URL. Admit that command
  // before testing its status/stderr contract, rather than failing in Node's
  // smaller default HTTP header parser before any WebSocket is established.
  const server = createServer({ maxHeaderSize: 128 * 1024 });
  const sockets = new WebSocketServer({ server });
  t.after(async () => {
    for (const socket of sockets.clients) socket.terminate();
    await new Promise((resolve) => sockets.close(resolve));
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  let calls = 0;
  sockets.on('connection', async (socket, request) => {
    calls++;
    const command = new URL(request.url, 'http://fixture.invalid').searchParams.getAll('command');
    assert.deepEqual(command.slice(0, 2), ['node', '-e']);
    let exitCode = 0;
    await vm.runInNewContext(
      command[2],
      {
        require() {
          throw Object.assign(Error('private credential must not escape'), {
            rivetStagingContext: {
              stage: 'table-rows',
              table: 'workflow_recordings',
              rows: 7,
              totalRows: 9,
              objects: 0,
            },
          });
        },
        process: {
          set exitCode(value) {
            exitCode = value;
          },
        },
        console: {
          error(message) {
            const bytes = Buffer.from(message + '\n');
            socket.send(Buffer.concat([Buffer.from([2]), bytes.subarray(0, 17)]));
            socket.send(Buffer.concat([Buffer.from([2]), bytes.subarray(17)]));
          },
        },
      },
      { filename: '[eval]' },
    );
    socket.send(
      Buffer.concat([
        Buffer.from([3]),
        Buffer.from(
          JSON.stringify({
            status: exitCode ? 'Failure' : 'Success',
            reason: 'NonZeroExitCode',
            details: { causes: [{ reason: 'ExitCode', message: String(exitCode) }] },
          }),
        ),
      ]),
    );
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const transport = createKubernetesTransport({
    origin: `http://127.0.0.1:${server.address().port}`,
    allowLoopbackHttp: true,
    WebSocketClass: WebSocket,
    token: () => 'local-test-only',
    timeoutMs: 3000,
  });
  const reader = readerFixture('');
  reader.state.api.exec = (...args) => transport.exec(...args);
  await assert.rejects(readStagingDataProvenance(reader.state), (error) => {
    assert.ok(error instanceof KubernetesExecFailed, `${error.name}: ${error.message}; connected commands: ${calls}`);
    const diagnostic = stagingReadFailureDiagnostic(error);
    assert.equal(diagnostic.phase, 'backend-metadata');
    assert.equal(diagnostic.exitCode, 1);
    assert.deepEqual(diagnostic.reader.context, {
      stage: 'table-rows',
      table: 'workflow_recordings',
      rows: 7,
      totalRows: 9,
      objects: 0,
    });
    assert.ok(!JSON.stringify(diagnostic).includes('private'));
    return true;
  });
  assert.equal(calls, 1, 'Failed metadata collection must not replay or continue to the web reader');
});

test('reader diagnostics reject malformed, foreign, repeated and oversized stderr without changing the failure', async () => {
  const report = JSON.stringify({ rivetStagingReaderError: 1, reader: 'backend', name: 'Error', message: 'private' });
  for (const stderr of [
    'private invalid JSON',
    report.replace('backend', 'web'),
    report + '\n' + report,
    'x'.repeat(8193),
  ]) {
    const failed = new KubernetesExecFailed(1);
    const reader = readerFixture('', (_target, _command, options) => {
      options.onStderr(Buffer.from(stderr));
      throw failed;
    });
    await assert.rejects(readStagingDataProvenance(reader.state), (error) => {
      assert.equal(error, failed);
      assert.deepEqual(stagingReadFailureDiagnostic(error), { phase: 'backend-metadata', exitCode: 1 });
      return true;
    });
  }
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
    workflow_run_evidence: [
      { run_id: 'recording', workflow_id: 'fixture', availability: 'available', notified: false },
    ],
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
  const history = retainedDataHistoryFromProof(assertStagingDataProvenance(snapshot, record, snapshot), record);
  const next = {
    ...record,
    operation: { operationId: 'next' },
    retainedDataHistory: history,
    retainedDataHistorySeal: qualificationHash(history),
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
  const history = retainedDataHistoryFromProof(assertStagingDataProvenance(snapshot, record, snapshot), record);
  const bound = { ...record, retainedDataHistory: history, retainedDataHistorySeal: qualificationHash(history) };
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
  withOutbox.tables.managed_object_deletion_outbox = [
    { hash: 'a'.repeat(64), objects: ['workflows/project'], domain: 'workflow-project-deletion', status: 'pending' },
  ];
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

for (const legacy of [false, true])
  test(`inherited history captures the next owner's additions exactly once (legacy: ${legacy})`, async () => {
    const { record, snapshot } = await historyFixture();
    let writes = 0;
    const state = {
      application: { owned: async () => {} },
      read: async () => ({ record }),
      change: async (update) => {
        writes++;
        update(record);
        if (writes === 2) throw Error('successor acknowledgement lost');
      },
    };
    await preserveRetainedDataHistory(state, async () => snapshot);
    if (legacy) {
      delete record.retainedDataHistory.capturedByOperationId;
      record.retainedDataHistorySeal = qualificationHash(record.retainedDataHistory);
    }
    record.operation = { operationId: 'next' };
    record.fixtureCreations = [{ kind: 'project', requestId: 'next', receipt: { id: 'next-project' } }];
    const nextSnapshot = structuredClone(snapshot);
    nextSnapshot.operationId = 'next';
    nextSnapshot.tables.workflows = [{ hash: 'a'.repeat(64), workflow_id: 'next-project', objects: [] }];
    nextSnapshot.tables.workflow_revisions = [];
    nextSnapshot.tables.workflow_web_apps = [];
    nextSnapshot.tables.web_app_action_runs.push({
      hash: 'e'.repeat(64),
      identity: 'e'.repeat(64),
      workflow_id: 'next-project',
      objects: [],
    });
    await assert.rejects(
      preserveRetainedDataHistory(state, async () => nextSnapshot),
      /successor acknowledgement lost/,
    );
    const history = await preserveRetainedDataHistory(state, async () => assert.fail('Must not repeat the capture'));
    assert.equal(history.capturedByOperationId, 'next');
    assert.equal(history.rows.web_app_action_runs.length, 2);
    assert.equal(writes, 2);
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
  record.retainedDataHistorySeal = qualificationHash(record.retainedDataHistory);
  await assert.rejects(
    readStagingDataProvenance({
      read: async () => ({ record }),
      namespace: () => assert.fail('Oversized history must fail before Kubernetes access'),
    }),
    /bounded exec argument/,
  );
});

function retiredObjectFixture() {
  const project = '11111111-1111-4111-8111-111111111111';
  const revision = '22222222-2222-4222-8222-222222222222';
  const key = `workflows/${project}/revisions/${revision}/project.rivet-project.artifact-v1.${'a'.repeat(64)}.10.10.identity`;
  const record = historyRecord();
  record.fixtureCreations = [
    { kind: 'project', requestId: 'create', receipt: { id: project, relativePath: 'first/History.rivet-project' } },
  ];
  const snapshot = {
    protocol: 1,
    operationId: 'first',
    namespaceUid: 'namespace',
    storagePrefix: 'workflows/',
    objects: [],
    tables: {
      workflows: [
        { hash: 'b'.repeat(64), workflow_id: project, relative_path: 'first/History.rivet-project', objects: [] },
      ],
      managed_object_deletion_outbox: [
        { hash: 'c'.repeat(64), objects: [key], domain: 'workflow-precommit-blob-cleanup', status: 'pending' },
      ],
    },
  };
  return { record, snapshot, key, project, revision, row: snapshot.tables.managed_object_deletion_outbox[0] };
}

test('retired objects require acknowledged live project scope, not just an artifact-shaped key', () => {
  const f = retiredObjectFixture();
  assertStagingDataProvenance(f.snapshot, f.record, f.snapshot);
  for (const change of [
    (x) => {
      x.record.fixtureCreations[0].receipt.relativePath = 'first/Other.rivet-project';
    },
    (x) => {
      x.record.fixtureFolder.namespaceId = null;
    },
    (x) => {
      x.row.objects = [x.key.replace(x.project, x.revision)];
    },
    (x) => {
      x.row.objects = [x.key.replace('/revisions/', '/unreviewed/')];
    },
    (x) => {
      x.row.objects = [x.key.replace('/revisions/', '/../revisions/')];
    },
    (x) => {
      x.row.objects = [x.key.replace('/revisions/', '\\revisions/')];
    },
    (x) => {
      x.row.objects = [x.key.replace('.10.10.identity', '.10.11.identity')];
    },
    (x) => {
      x.row.domain = 'future-deletion-policy';
    },
    (x) => {
      x.row.status = 'future-state';
    },
    (x) => {
      x.row.domain = 'workflow-recording-deletion';
    },
  ]) {
    const bad = retiredObjectFixture();
    change(bad);
    assert.throws(
      () => assertStagingDataProvenance(bad.snapshot, bad.record, bad.snapshot),
      /Unowned object deletion request/,
    );
  }
});

test('an unacknowledged inventory cannot make an unrelated stored object owned', () => {
  const f = retiredObjectFixture();
  f.snapshot.objects.push({ key: 'workflows/unrelated-private-object', etag: 'etag', size: 1 });
  assert.throws(() => assertStagingDataProvenance(f.snapshot, f.record, f.snapshot), /Unreferenced staging object/);
  f.record.dataProvenance = {
    baseline: { sha256: createHash('sha256').update(JSON.stringify(f.snapshot)).digest('hex') },
  };
  assertStagingDataProvenance(f.snapshot, f.record, f.snapshot);
  const changed = structuredClone(f.snapshot);
  changed.objects[0].etag = 'changed';
  assert.throws(() => assertStagingDataProvenance(changed, f.record, changed), /Unreferenced staging object/);
});

async function assetHistoryFixture(t) {
  const f = retiredObjectFixture();
  const asset = (id) => ({
    key: `workflows/web-assets/${'d'.repeat(64)}/${id.repeat(64)}.gz`,
    etag: `etag-${id}`,
    size: 10,
  });
  const previous = asset('a'),
    current = asset('b');
  const baseline = { ...structuredClone(f.snapshot), objects: [previous], webAssets: [previous] };
  f.record.dataProvenance = {
    baseline: { file: 'staging-data-baseline.json', sha256: provenanceBytesHash(baseline) },
  };
  const snapshot = { ...structuredClone(f.snapshot), objects: [previous, current], webAssets: [current] };
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'rivet-asset-history-'));
  t.after(async () => {
    assert.equal(path.dirname(await fs.realpath(directory)), await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(directory).startsWith('rivet-asset-history-'));
    await fs.rm(directory, { recursive: true, force: true });
  });
  const file = path.join(directory, 'staging-data-baseline.json');
  await fs.writeFile(file, JSON.stringify(baseline));
  let writes = 0;
  const state = {
    application: { owned: async () => {} },
    read: async () => ({ record: structuredClone(f.record) }),
    change: async (update) => {
      update(f.record);
      writes++;
    },
  };
  return { ...f, previous, current, baseline, snapshot, directory, file, state, writes: () => writes };
}

test('acknowledged predecessor web assets survive history capture after a frontend replacement', async (t) => {
  const f = await assetHistoryFixture(t);
  assert.doesNotThrow(() => assertStagingDataProvenance(f.snapshot, f.record, f.baseline));
  const history = await preserveRetainedDataHistory(f.state, async () => f.snapshot, f.directory);
  assert.ok(history.objects.includes(f.previous.key));
  assert.ok(history.objects.includes(f.current.key));
  assert.deepEqual(checkedRetainedDataHistory(f.record), history);
  assert.equal(f.writes(), 1);
});

for (const table of [
  'app_settings',
  'managed_workflow_schema_migrations',
  'rivet_schedule_installation',
  'runtime_library_activation',
  'workflow_recording_project_compaction',
]) {
  test(`fixture history retains assets across ${table} revisions without relaxing reset checks`, async (t) => {
    const f = await assetHistoryFixture(t);
    f.baseline.tables[table] = [{ hash: 'a'.repeat(64), objects: [] }];
    f.record.dataProvenance.baseline.sha256 = provenanceBytesHash(f.baseline);
    await fs.writeFile(f.file, JSON.stringify(f.baseline));
    f.snapshot.tables[table] = [{ hash: 'b'.repeat(64), objects: [] }];
    assert.throws(
      () => assertStagingDataProvenance(f.snapshot, f.record, f.baseline),
      (error) => {
        assert.match(error.message, new RegExp(`Changed ${table} configuration`));
        assert.deepEqual(ciRetainedDiagnostic(error, { items: [] }, { items: [] }).ownership, {
          protocol: 1,
          code: 'changed-configuration',
          table,
          rowHash: 'b'.repeat(64),
          baselineRows: 1,
          currentRows: 1,
        });
        return true;
      },
    );
    const history = await preserveRetainedDataHistory(f.state, async () => f.snapshot, f.directory);
    assert.ok(history.objects.includes(f.previous.key));
    assert.equal(history.rows[table], undefined, 'Global configuration is not fixture history.');
    f.snapshot.tables[table][0].objects = ['workflows/not-a-fixture'];
    delete f.record.retainedDataHistory;
    delete f.record.retainedDataHistorySeal;
    await assert.rejects(
      preserveRetainedDataHistory(f.state, async () => f.snapshot, f.directory),
      /Unexpected object reference/,
    );
  });
}

test('configuration diagnostics reject arbitrary table names, values and unbounded fields', () => {
  assert.deepEqual(
    stagingOwnershipDiagnostic({
      stagingOwnership: {
        protocol: 1,
        code: 'changed-configuration',
        table: 'private-setting-name',
        rowHash: 'private-setting-value',
        baselineRows: 10001,
        currentRows: -1,
        values: 'private-setting-value',
      },
    }),
    {
      protocol: 1,
      code: 'changed-configuration',
      table: null,
      rowHash: null,
      baselineRows: null,
      currentRows: null,
    },
  );
});

test('asset history rejects missing, foreign, tampered and unacknowledged baselines before a history write', async (t) => {
  const cases = {
    missing: async (f) => fs.unlink(f.file),
    directory: async (f) => {
      await fs.unlink(f.file);
      await fs.mkdir(f.file);
    },
    oversized: async (f) => fs.writeFile(f.file, Buffer.alloc(2 * 1024 * 1024 + 1)),
    tampered: async (f) => fs.writeFile(f.file, JSON.stringify({ ...f.baseline, observedAt: 'changed' })),
    path: async (f) => {
      f.record.dataProvenance.baseline.file = '../staging-data-baseline.json';
    },
    hash: async (f) => {
      f.record.dataProvenance.baseline.sha256 = 'invalid';
    },
    unacknowledged: async (f) => {
      delete f.record.dataProvenance;
    },
    operation: async (f) => {
      f.baseline.operationId = 'foreign';
      f.record.dataProvenance.baseline.sha256 = provenanceBytesHash(f.baseline);
      await fs.writeFile(f.file, JSON.stringify(f.baseline));
    },
    namespace: async (f) => {
      f.baseline.namespaceUid = 'foreign';
      f.record.dataProvenance.baseline.sha256 = provenanceBytesHash(f.baseline);
      await fs.writeFile(f.file, JSON.stringify(f.baseline));
    },
  };
  for (const [name, change] of Object.entries(cases))
    await t.test(name, async (t) => {
      const f = await assetHistoryFixture(t);
      await change(f);
      await assert.rejects(preserveRetainedDataHistory(f.state, async () => f.snapshot, f.directory));
      assert.equal(f.writes(), 0);
      assert.equal(f.record.retainedDataHistorySeal, undefined);
    });
});

test('known asset identities require an exact old or current representation and do not admit prefix neighbours', async (t) => {
  const f = await assetHistoryFixture(t);
  const shared = { ...f.previous, etag: 'current-compressor', size: 11 };
  f.snapshot.webAssets.push(shared);
  for (const object of [f.previous, shared]) {
    f.snapshot.objects[0] = object;
    assertStagingDataProvenance(f.snapshot, f.record, f.baseline);
  }
  for (const object of [
    { ...f.previous, etag: 'foreign-compressor' },
    { ...f.previous, size: 12 },
    { ...f.previous, key: f.previous.key.replace(/a{64}/, 'c'.repeat(64)) },
  ]) {
    f.snapshot.objects[0] = object;
    let failure;
    assert.throws(
      () => assertStagingDataProvenance(f.snapshot, f.record, f.baseline),
      (error) => {
        failure = error;
        return /Unreferenced staging object/.test(error.message);
      },
    );
    failure.stagingOwnership.private = object.key;
    const diagnostic = ciRetainedDiagnostic(failure, { items: [] }, { items: [] }).ownership;
    assert.equal(diagnostic.code, 'unreferenced-stored-object');
    assert.equal(diagnostic.family, 'web-assets');
    assert.equal(diagnostic.acknowledgedBaseline, true);
    assert.match(diagnostic.keyHash, /^[a-f0-9]{64}$/);
    assert.ok(!JSON.stringify(diagnostic).includes(object.key));
    assert.ok(!JSON.stringify(diagnostic).includes('private'));
  }
});

test('a changed baseline acknowledgement fences history capture', async (t) => {
  const f = await assetHistoryFixture(t);
  await assert.rejects(
    preserveRetainedDataHistory(
      f.state,
      async () => {
        f.record.dataProvenance.baseline.sha256 = 'f'.repeat(64);
        return f.snapshot;
      },
      f.directory,
    ),
    /Baseline changed during capture/,
  );
  assert.equal(f.writes(), 0);
  assert.equal(f.record.retainedDataHistorySeal, undefined);
});

test('only a fresh installation or its inherited origin can establish provenance', () => {
  const object = { metadata: { uid: 'registry' } };
  const record = { ...historyRecord(), retainedApplication: { uid: 'application', bootstrap: true } };
  const origin = stagingDataProvenanceOrigin(object, record);
  assert.deepEqual(origin, { namespaceUid: 'namespace', registryUid: 'registry', operationId: 'first' });
  record.retainedApplication.bootstrap = false;
  assert.throws(() => stagingDataProvenanceOrigin(object, record), /no complete origin/);
  record.dataProvenanceOrigin = origin;
  assert.deepEqual(stagingDataProvenanceOrigin(object, record), origin);
  record.namespaceUid = 'replaced';
  assert.throws(() => stagingDataProvenanceOrigin(object, record), /no complete origin/);
});

test('non-artifact tables cannot introduce object ownership into the handoff', () => {
  for (const table of [
    'app_settings',
    'resource_monitoring_instances',
    'workflow_namespace_receipts',
    'managed_reconciliation_findings',
  ]) {
    const f = retiredObjectFixture();
    f.snapshot.tables[table] = [
      { hash: 'a'.repeat(64), operation_id: 'create', objects: ['workflows/not-an-artifact'] },
    ];
    assert.throws(() => assertStagingDataProvenance(f.snapshot, f.record, f.snapshot), /Unexpected object reference/);
  }
});

test('historical reconciliation findings never authorize object ownership or rewrite historical bytes', () => {
  const f = retiredObjectFixture();
  f.snapshot.tables.managed_reconciliation_findings = [{ hash: 'd'.repeat(64), objects: [] }];
  const original = JSON.stringify(f.snapshot);
  const proof = assertStagingDataProvenance(f.snapshot, f.record, f.snapshot);
  assert.deepEqual(proof.retained.objects, [f.key]);
  assert.equal(JSON.stringify(f.snapshot), original);
  f.snapshot.tables.managed_reconciliation_findings_archive = [{ hash: 'e'.repeat(64), objects: [] }];
  assert.throws(() => assertStagingDataProvenance(f.snapshot, f.record, f.snapshot), /Unowned nonempty staging table/);
});

test('retired keys survive the real history handoff after their objects disappear', async () => {
  const f = retiredObjectFixture();
  let writes = 0;
  const state = {
    application: { owned: async () => {} },
    read: async () => ({ record: f.record }),
    change: async (update) => {
      writes++;
      update(f.record);
    },
  };
  const history = await preserveRetainedDataHistory(state, async () => f.snapshot);
  const proof = assertStagingDataProvenance(f.snapshot, f.record, f.snapshot);
  assert.deepEqual(history.objects, proof.retained.objects);
  assert.throws(() => retainedDataHistoryFromProof(f.snapshot, f.record));
  assert.throws(() => retainedDataHistoryFromProof(proof, { ...f.record, operation: { operationId: 'another' } }));
  assert.deepEqual(history.objects, [f.key]);
  assert.equal(writes, 1);
  for (const status of ['pending', 'blocked', 'completed']) {
    f.row.status = status;
    const next = { ...f.record, operation: { operationId: 'next' } };
    const snapshot = structuredClone(f.snapshot);
    snapshot.operationId = 'next';
    snapshot.tables.workflows[0].workflow_id = f.revision;
    next.fixtureCreations = [{ kind: 'project', requestId: 'next', receipt: { id: f.revision } }];
    assertStagingDataProvenance(snapshot, next, snapshot);
    snapshot.tables.managed_object_deletion_outbox[0].objects = [f.key.replace('a'.repeat(64), 'f'.repeat(64))];
    assert.throws(() => assertStagingDataProvenance(snapshot, next, snapshot), /Unowned object deletion request/);
  }
});

test('a rejected initial capture cannot acknowledge partial history and exposes only safe diagnostics', async () => {
  const f = retiredObjectFixture();
  f.row.objects = [f.key.replace(f.project, f.revision)];
  const state = {
    application: { owned: async () => {} },
    read: async () => ({ object: { metadata: { uid: 'registry' } }, record: f.record }),
    change: async () => assert.fail('Rejected history must not be acknowledged'),
  };
  let failure;
  await assert.rejects(
    preserveRetainedDataHistory(state, async () => f.snapshot),
    (error) => {
      failure = error;
      return true;
    },
  );
  failure.stagingOwnership.private = 'never-export';
  const diagnostic = ciRetainedDiagnostic(failure, { items: [] }, { items: [] });
  assert.equal(diagnostic.ownership.code, 'unowned-deletion-object');
  assert.equal(diagnostic.ownership.projectScope, false);
  assert.equal(diagnostic.ownership.domain, 'workflow-precommit-blob-cleanup');
  assert.match(diagnostic.ownership.keyHash, /^[a-f0-9]{64}$/);
  assert.ok(!JSON.stringify(diagnostic).includes(f.key));
  assert.ok(!JSON.stringify(diagnostic).includes('never-export'));
  f.record.dataProvenanceOrigin = { namespaceUid: 'namespace', registryUid: 'registry', operationId: 'first' };
  const capture = await captureStagingDataProvenance(state, 'unused', 'baseline', async () => f.snapshot);
  assert.equal(capture.outcome, 'unavailable');
  assert.deepEqual(capture.ownership, diagnostic.ownership);
  assert.equal(f.record.retainedDataHistorySeal, undefined);
});

test('unacknowledged history and orphaned seals cannot become cleanup authority', async () => {
  const f = retiredObjectFixture();
  const proof = assertStagingDataProvenance(f.snapshot, f.record, f.snapshot);
  f.record.retainedDataHistory = retainedDataHistoryFromProof(proof, f.record);
  assert.throws(() => checkedRetainedDataHistory(f.record), /not acknowledged/);
  await assert.rejects(
    preserveRetainedDataHistory(
      {
        application: { owned: async () => {} },
        read: async () => ({ record: f.record }),
        change: async () => assert.fail('Must not re-acknowledge unknown history'),
      },
      async () => assert.fail('Must reject unknown history before reading data'),
    ),
    /not acknowledged/,
  );
  f.record.retainedDataHistorySeal = qualificationHash(f.record.retainedDataHistory);
  assert.ok(checkedRetainedDataHistory(f.record));
  delete f.record.retainedDataHistory;
  assert.throws(() => checkedRetainedDataHistory(f.record), /has no data/);
});

test('serialized ownership inventory includes nested evidence and endpoint-release references', async () => {
  const f = await collect({
    tables: {
      workflow_run_evidence: [
        {
          run_id: 'run',
          workflow_id: 'fixture',
          availability: 'pending',
          manifest_json: { artifacts: [{ key: 'nested' }], secret: 'never-export' },
        },
      ],
      workflow_endpoint_release_projects: [{ release_id: 'release', project_blob_key: 'release-only' }],
    },
  });
  await f.run;
  const snapshot = JSON.parse(f.output());
  assert.deepEqual(snapshot.tables.workflow_run_evidence[0].objects, ['workflows/nested']);
  assert.deepEqual(snapshot.tables.workflow_endpoint_release_projects[0].objects, ['workflows/release-only']);
  assert.ok(!f.output().includes('never-export'));
  const record = historyRecord();
  const row = (fields) => ({ hash: 'a'.repeat(64), objects: [], ...fields });
  const state = {
    protocol: 1,
    operationId: 'first',
    namespaceUid: 'namespace',
    objects: [],
    tables: {
      ...snapshot.tables,
      workflows: [row({ workflow_id: 'fixture' })],
      workflow_endpoint_releases: [row({ release_id: 'release', root_project_id: 'fixture' })],
      managed_object_deletion_outbox: [
        row({ objects: ['workflows/release-only'], domain: 'workflow-project-deletion', status: 'blocked' }),
      ],
    },
  };
  assertStagingDataProvenance(state, record, state);
  state.tables.managed_object_deletion_outbox[0].objects = ['workflows/nested'];
  assertStagingDataProvenance(state, record, state);
  state.tables.workflow_run_evidence[0].workflow_id = 'foreign';
  assert.throws(() => assertStagingDataProvenance(state, record, state), /Foreign workflow_run_evidence/);
});

test('artifact scope parser covers current and legacy generation shapes with bounded descriptors', () => {
  const f = retiredObjectFixture();
  for (const key of [
    f.key,
    f.key.split('.artifact-v1.')[0],
    f.key.replace('/revisions/', '/recordings/').replace('project.rivet-project', 'recording.rivet-recording'),
    `workflows/${f.project}/recordings/1700000000000-${f.revision}/recording.${f.revision}.rivet-recording`,
    f.key
      .replace('/revisions/', '/recording-project-snapshots/')
      .replace('project.rivet-project', 'replay.rivet-project'),
    f.key.replace('.10.10.identity', '.10.20.br'),
  ])
    assert.ok(stagingArtifactIdentity(key));
  assert.equal(stagingArtifactIdentity(f.key.replace('.10.10.identity', '.104857601.104857601.identity')), null);
  assert.equal(stagingArtifactIdentity(f.key, ''), null);
  assert.equal(stagingArtifactIdentity(f.key, '../'), null);
});

// test-style: fixture-read: Verify unchanged bytes of the test-owned historical JSON baseline, never production source.
test('historical baseline without the live counter keeps its original bytes and authority', async (t) => {
  const { record, snapshot } = await historyFixture();
  const legacy = structuredClone(snapshot);
  legacy.tables.resource_monitoring_minutes = [{ hash: 'b'.repeat(64), objects: [] }];
  delete legacy.pendingPersistence;
  const bytes = JSON.stringify(legacy);
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'rivet-legacy-baseline-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const file = path.join(directory, 'staging-data-baseline.json');
  await fs.writeFile(file, bytes);
  record.dataProvenance = { baseline: { file: 'staging-data-baseline.json', sha256: provenanceBytesHash(legacy) } };
  const state = {
    application: { owned: async () => {} },
    read: async () => ({ record }),
    change: async (f) => f(record),
  };
  const history = await preserveRetainedDataHistory(state, async () => snapshot, directory);
  assert.deepEqual(checkedRetainedDataHistory(record), history);
  assert.equal(history.capturedByOperationId, record.operation.operationId);
  assert.ok(history.objects.includes('workflows/project'));
  assert.equal(await fs.readFile(file, 'utf8'), bytes);
  assert.equal(record.dataProvenance.baseline.sha256, provenanceBytesHash(legacy));
  assert.equal(Object.hasOwn(legacy, 'pendingPersistence'), false);
});

for (const availability of ['pending', 'available', 'unavailable', 'deleted'])
  test('persistence count retains the meaning of ' + availability, async () => {
    const f = await collect({
      tables: { workflow_run_evidence: [{ run_id: 'run', workflow_id: 'fixture', availability }] },
    });
    await f.run;
    const snapshot = await readStagingDataProvenance(readerFixture(f.output()).state);
    assert.equal(snapshot.pendingPersistence, availability === 'pending' ? 1 : 0);
  });

test('an unknown ledger state cannot be reported as zero pending persistence', async () => {
  const f = await collect({
    tables: { workflow_run_evidence: [{ run_id: 'run', workflow_id: 'fixture', availability: 'unknown' }] },
  });
  await assert.rejects(f.run, /Unknown recording persistence state/);
  assert.equal(f.output(), undefined);
  assert.ok(f.closed());
});

function configurationFixture() {
  const record = {
    operation: { operationId: 'configuration-fixture' },
    namespaceUid: 'ns',
    fixtureFolder: { namespaceId: 'folder', relativePath: 'configuration-fixture' },
    fixtureCreations: [{ kind: 'project', requestId: 'request', receipt: { id: 'project' } }],
  };
  const snapshot = {
    protocol: 1,
    operationId: record.operation.operationId,
    namespaceUid: 'ns',
    pendingPersistence: 0,
    tables: {
      workflows: [{ hash: 'a'.repeat(64), workflow_id: 'project', objects: [] }],
      app_settings: [{ hash: 'b'.repeat(64), objects: [] }],
    },
    objects: [],
  };
  return { record, snapshot };
}

for (const fault of ['edit', 'addition', 'deletion', 'missing-table', 'duplicate', 'foreign-reference']) {
  test('configuration equality rejects ' + fault + ' independently of fixture ownership', () => {
    const { record, snapshot: baseline } = configurationFixture();
    const current = structuredClone(baseline);
    if (fault === 'edit') current.tables.app_settings[0].hash = 'c'.repeat(64);
    if (fault === 'addition') current.tables.app_settings.push({ hash: 'c'.repeat(64), objects: [] });
    if (fault === 'deletion') current.tables.app_settings = [];
    if (fault === 'missing-table') delete current.tables.app_settings;
    if (fault === 'duplicate') current.tables.app_settings.push(structuredClone(current.tables.app_settings[0]));
    if (fault === 'foreign-reference') current.namespaceUid = 'replacement';
    assert.throws(() => assertStagingConfiguration(current, baseline));
    assert.throws(() => assertStagingDataProvenance(current, record, baseline));
  });
}

test('configuration equality is independent of row order but preserves table presence', () => {
  const { snapshot: baseline } = configurationFixture();
  baseline.tables.app_settings.push({ hash: 'c'.repeat(64), objects: [] });
  const current = structuredClone(baseline);
  current.tables.app_settings.reverse();
  assertStagingConfiguration(current, baseline);
  current.tables.runtime_library_activation = [];
  assert.throws(() => assertStagingConfiguration(current, baseline), /configuration/);
});

test('an authenticated historical archive is not a terminal live inventory', () => {
  const { record, snapshot: baseline } = configurationFixture();
  record.dataProvenance = { baseline: { file: 'staging-data-baseline.json', sha256: provenanceBytesHash(baseline) } };
  record.fixtureCreations.push({ kind: 'project', requestId: 'later-request', receipt: { id: 'later-project' } });
  assertStagingProvenanceArchive(baseline, record, 'baseline');
  assert.throws(() => assertStagingDataOwnership(baseline, record, baseline), /Project inventory is incomplete/);
  const current = structuredClone(baseline);
  current.tables.workflows.push({ hash: 'c'.repeat(64), workflow_id: 'later-project', objects: [] });
  assertStagingDataOwnership(current, record, baseline);
  const altered = structuredClone(baseline);
  altered.tables.workflows = [];
  assert.throws(() => assertStagingProvenanceArchive(altered, record, 'baseline'), /changed/);
  delete record.dataProvenance;
  assert.throws(() => assertStagingProvenanceArchive(baseline, record, 'baseline'), /acknowledgement/);
});

test('configuration can be preserved across retained owners without transferring recovery authority', () => {
  const { record, snapshot } = configurationFixture();
  const previous = structuredClone(snapshot);
  previous.operationId = 'previous-operation';
  assertStagingDataProvenance(snapshot, record, previous);
  previous.tables.app_settings[0].hash = 'c'.repeat(64);
  assert.throws(() => assertStagingDataProvenance(snapshot, record, previous), /configuration/);
});

test('archive authentication checks the actual registry using the shared checkpoint contract', () => {
  const { record, snapshot } = configurationFixture();
  record.actor = { uid: 'actor' };
  record.operation.inputHash = 'c'.repeat(64);
  record.dataProvenance = { baseline: { file: 'staging-data-baseline.json', sha256: provenanceBytesHash(snapshot) } };
  record.recoveryCheckpoints = {
    'staging-data-baseline.json': {
      protocol: 1,
      file: 'staging-data-baseline.json',
      operationId: record.operation.operationId,
      inputHash: record.operation.inputHash,
      registryUid: 'original-registry',
      namespaceUid: record.namespaceUid,
      actorUid: record.actor.uid,
      sha256: provenanceBytesHash(snapshot),
      bytes: Buffer.byteLength(JSON.stringify(snapshot)),
    },
  };
  assertStagingProvenanceArchive(snapshot, record, 'baseline', 'original-registry');
  assert.throws(() => assertStagingProvenanceArchive(snapshot, record, 'baseline', 'different-registry'));
});
