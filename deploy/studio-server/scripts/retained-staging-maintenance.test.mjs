import assert from 'node:assert/strict';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import {
  inspectRetainedReset,
  executeRetainedReset,
  RETAINED_RESET,
  verifyResetData,
  resetDataDifference,
  assertResetApproval,
  maintenanceFetch,
} from './lib/retained-staging-maintenance.mjs';
import { provenanceBytesHash, assertStagingDataProvenance } from './lib/staging-data-provenance.mjs';
import { maintenanceJournal } from './maintain-retained-staging.mjs';
import { ciRetainedDiagnostic } from './lib/ci-retained-diagnostics.mjs';

test('the real maintenance journal carries the inspected release name through creation and guarded changes', async () => {
  const f = await planned();
  let stored;
  const api = {
    json: async (method, _path, object) => {
      if (method !== 'GET')
        stored = { ...structuredClone(object), metadata: { ...object.metadata, uid: 'journal', resourceVersion: '1' } };
      return structuredClone(stored);
    },
  };
  const journal = await maintenanceJournal(api, 'control', f.plan, { create: true });
  assert.equal((await journal.read()).record.release, 'rivet');
  await journal.change((r) => {
    r.phase = 'settling';
  });
  assert.equal((await journal.read()).record.release, 'rivet');
  const bad = structuredClone(f.plan);
  delete bad.scope.release;
  await assert.rejects(
    maintenanceJournal({ json: () => assert.fail('must not issue a write') }, 'control', bad, { create: true }),
  );
});

test('changing reconciliation observations cannot hide a changed stored object or rewrite the original snapshot', () => {
  const f = fixture();
  f.snapshot.tables.managed_reconciliation_findings = [{ hash: 'c'.repeat(64), objects: [] }];
  const original = JSON.stringify(f.snapshot);
  f.record.dataProvenance.baseline.sha256 = provenanceBytesHash(f.snapshot);
  f.record.dataProvenance.settled.sha256 = provenanceBytesHash(f.snapshot);
  const current = structuredClone(f.snapshot);
  current.tables.managed_reconciliation_findings = [
    { hash: 'd'.repeat(64), objects: [] },
    { hash: 'e'.repeat(64), objects: [] },
  ];
  verifyResetData(f.record, f.snapshot, f.snapshot, current);
  assert.equal(JSON.stringify(f.snapshot), original);
  current.objects[0].etag = 'changed-object';
  assert.throws(() => verifyResetData(f.record, f.snapshot, f.snapshot, current), /Staging data changed/);
});

test('maintenance cloud reads keep the operation deadline through response bodies and caller cancellation', async () => {
  let remaining = 10;
  let calls = 0;
  const bounded = maintenanceFetch(
    () => remaining,
    async (_url, { signal }) => {
      calls++;
      return { json: () => delay(10000, {}, { signal }) };
    },
  );
  const response = await bounded('https://example.invalid');
  await assert.rejects(response.json(), { name: 'AbortError' });
  remaining = 10000;
  const abort = new AbortController();
  const cancelled = await bounded('https://example.invalid', { signal: abort.signal });
  abort.abort();
  await assert.rejects(cancelled.json(), { name: 'AbortError' });
  remaining = 0;
  assert.throws(() => bounded('https://example.invalid'), /deadline expired/);
  assert.equal(calls, 2, 'Expired maintenance must not start another cloud read');
});

function fixture() {
  const snapshot = {
    protocol: 1,
    operationId: 'rivet-q-123-1',
    namespaceUid: 'namespace',
    tables: {
      workflows: [{ hash: 'a'.repeat(64), workflow_id: 'project', objects: ['project.json'] }],
      workflow_folders: [{ hash: 'b'.repeat(64), namespace_id: 'folder', objects: [] }],
    },
    objects: [{ key: 'project.json', size: 10, etag: 'immutable' }],
  };
  const record = {
    operation: { operationId: snapshot.operationId },
    namespace: 'rivet-staging-test',
    namespaceUid: 'namespace',
    release: 'rivet',
    fixtureFolder: { namespaceId: 'folder' },
    fixtureCreations: [{ kind: 'project', requestId: 'request', receipt: { id: 'project' } }],
    dataProvenance: {
      baseline: { sha256: provenanceBytesHash(snapshot) },
      settled: { sha256: provenanceBytesHash(snapshot) },
      writerSettlement: {
        protocol: 1,
        namespaceUid: 'namespace',
        snapshotHash: provenanceBytesHash(snapshot),
        owners: [{ uid: 'backend', incarnation: 'one', operationId: 'frozen-retirement' }],
      },
    },
  };
  const settings = {
    controlNamespace: 'control',
    clusterUid: 'cluster',
    projectNumber: '1234',
    retainedApplication: { namespace: record.namespace, recordName: 'app' },
  };
  const inspection = {
    outcome: 'quarantine-observed',
    qualificationPassed: false,
    resetAuthorized: false,
    observedZeroActiveRuns: true,
    operationId: snapshot.operationId,
    inputHash: 'input',
    registryUid: 'registry',
    applicationUid: 'application',
    namespace: record.namespace,
    namespaceUid: 'namespace',
    lockGeneration: '3',
    originalTerminalHash: 'terminal',
  };
  const nsPath = '/api/v1/namespaces/' + record.namespace;
  const objects = new Map([
    [nsPath, { metadata: { uid: 'namespace', resourceVersion: '1' } }],
    ['/api/v1/namespaces/control/configmaps/app', { metadata: { uid: 'application', resourceVersion: '2' } }],
  ]);
  const calls = [],
    state = {
      maintenanceKind: RETAINED_RESET,
      namespace: record.namespace,
      namespaceUid: 'namespace',
      release: 'rivet',
      processes: [],
      phase: 'prepared',
      closed: true,
      retired: true,
      retirementId: 'frozen-retirement',
    };
  let lock = true,
    loseDelete = false,
    loseLock = false,
    residualDisk = false;
  const api = {
    async json(method, url) {
      calls.push([method, url]);
      if (method === 'GET') {
        if (url.endsWith('/jobs')) return { items: [] };
        if (url.endsWith('/pods'))
          return {
            items: [
              { metadata: { name: 'backend', uid: 'backend', labels: { 'app.kubernetes.io/component': 'backend' } } },
            ],
          };
        if (url.endsWith('/pods/backend')) return { metadata: { uid: 'backend' } };
        return objects.get(url) ?? null;
      }
      assert.equal(method, 'DELETE');
      objects.delete(url);
      if (url === nsPath && loseDelete) {
        loseDelete = false;
        throw Error('DELETE reply lost');
      }
      return { status: 'Success' };
    },
    async exec(_url, args) {
      const modifying = args.length > 2;
      return JSON.stringify({
        state: modifying ? 'drained' : state.retired ? 'drained' : 'serving',
        incarnation: 'one',
        ...(state.retired ? { operationId: state.retirementId } : {}),
      });
    },
  };
  api.exec = async (_url, args) => {
    calls.push(['exec', args]);
    if (args.length > 2) {
      state.retired = true;
      state.retirementId = args[2];
    }
    return JSON.stringify({
      protocol: 1,
      writerSettlementProtocol: 1,
      state: state.retired ? 'drained' : 'serving',
      incarnation: 'one',
      ...(state.retired ? { operationId: state.retirementId } : {}),
    });
  };
  const original = {
    operation: record.operation,
    settings,
    api,
    read: async () => ({ record }),
    namespace: () => api.json('GET', nsPath),
  };
  const resources = [
    { kind: 'namespace', uid: 'namespace', id: 'namespace', namespaceUid: 'namespace', apiPath: nsPath },
    { kind: 'disk', id: 'disk', namespaceUid: 'namespace', resource: 'disk', cloudId: '10' },
  ];
  const cloud = {
    get: async () => (residualDisk ? { id: '10' } : null),
    release: async () => {
      calls.push(['release']);
      lock = false;
      if (loseLock) {
        loseLock = false;
        throw Error('lost lock reply');
      }
    },
    assertReleased: async () => assert.equal(lock, false),
  };
  const journal = {
    read: async () => ({ record: structuredClone(state) }),
    change: async (fn) => {
      const next = structuredClone(state);
      await fn(next);
      Object.assign(state, next);
    },
  };
  return {
    snapshot,
    record,
    inspection,
    settings,
    resources,
    state,
    calls,
    original,
    journal,
    cloud,
    loseDelete: () => {
      loseDelete = true;
    },
    loseLock: () => {
      loseLock = true;
    },
    residual: () => {
      residualDisk = true;
    },
    input: {
      inspection,
      settings,
      original,
      baseline: snapshot,
      settled: snapshot,
      readData: async () => structuredClone(snapshot),
      readResources: async () => structuredClone(resources),
      assertOriginal: async () => {},
    },
  };
}
async function planned() {
  const f = fixture();
  f.plan = await inspectRetainedReset(f.input);
  f.state.scope = f.plan.scope;
  f.state.writerSettlement = structuredClone(f.plan.writerSettlement);
  f.approval = {
    kind: RETAINED_RESET,
    scope: f.plan.scope,
    provenance: f.plan.provenance,
    approved: true,
    startsAt: new Date(Date.now() - 1000).toISOString(),
    expiresAt: new Date(Date.now() + 60000).toISOString(),
  };
  f.execute = () =>
    executeRetainedReset({
      ...f.input,
      plan: f.plan,
      approval: f.approval,
      journal: f.journal,
      cloud: f.cloud,
      wait: async (_label, check) => {
        const value = await check();
        assert.ok(value, 'not settled');
        return value;
      },
    });
  return f;
}

test('inspection is read-only and approval binds the exact installation and original evidence', async () => {
  const f = await planned();
  assert.ok(f.calls.every(([method, value]) => method === 'GET' || (method === 'exec' && value.length === 2)));
  assert.equal(f.plan.qualificationPassed, false);
  assertResetApproval(f.approval, f.plan);
  for (const change of [
    (a) => {
      a.scope.namespaceUid = 'foreign';
    },
    (a) => {
      a.expiresAt = a.startsAt;
    },
    (a) => {
      a.provenance.settled = 'foreign';
    },
    (a) => {
      a.approved = false;
    },
  ]) {
    const bad = structuredClone(f.approval);
    change(bad);
    assert.throws(() => assertResetApproval(bad, f.plan));
  }
});

test('a reset requires the original frozen writer proof and keeps it bound through approval and journal reads', async () => {
  const missing = fixture();
  delete missing.record.dataProvenance.writerSettlement;
  await assert.rejects(inspectRetainedReset(missing.input), /frozen writer proof/);
  assert.deepEqual(missing.calls, []);
  for (const where of ['original', 'plan', 'journal', 'approval']) {
    const f = await planned();
    f.calls.length = 0;
    if (where === 'original') f.record.dataProvenance.writerSettlement.owners[0].incarnation = 'changed';
    if (where === 'plan') f.plan.writerSettlement.owners[0].incarnation = 'changed';
    if (where === 'journal') f.state.writerSettlement.owners[0].incarnation = 'changed';
    if (where === 'approval') f.approval.provenance = { ...f.approval.provenance, writerSettlement: 'changed' };
    await assert.rejects(f.execute());
    assert.ok(
      !f.calls.some(
        ([method, args]) => method === 'DELETE' || method === 'release' || (method === 'exec' && args.length > 2),
      ),
      where,
    );
  }
});
test('unknown projects, unacknowledged writes, unreferenced blobs and changed data block maintenance', () => {
  const f = fixture();
  assertStagingDataProvenance(f.snapshot, f.record, f.snapshot);
  for (const mutate of [
    (s) => {
      s.tables.workflows[0].workflow_id = 'foreign';
    },
    (s) => {
      s.tables.unreviewed = [{ hash: 'c'.repeat(64), objects: [] }];
    },
    (s) => {
      s.objects.push({ key: 'unknown' });
    },
    (s) => {
      s.tables.workflows[0].hash = 'd'.repeat(64);
    },
  ]) {
    const s = structuredClone(f.snapshot);
    mutate(s);
    assert.throws(() => verifyResetData(f.record, f.snapshot, f.snapshot, s));
  }
  f.record.fixtureCreations[0].receipt = null;
  assert.throws(() => assertStagingDataProvenance(f.snapshot, f.record, f.snapshot));
});
test('reset rejects changed global configuration against its original baseline', () => {
  const f = fixture();
  f.snapshot.tables.app_settings = [{ hash: 'a'.repeat(64), objects: [] }];
  const baselineHash = provenanceBytesHash(f.snapshot);
  f.record.dataProvenance = { baseline: { sha256: baselineHash }, settled: { sha256: baselineHash } };
  const current = structuredClone(f.snapshot);
  current.tables.app_settings[0].hash = 'b'.repeat(64);
  assert.throws(() => verifyResetData(f.record, f.snapshot, f.snapshot, current), /Changed app_settings configuration/);
  current.tables.app_settings = [];
  assert.throws(() => verifyResetData(f.record, f.snapshot, f.snapshot, current));
});

test('reset differences identify changed inventory without publishing its contents', () => {
  const f = fixture();
  const current = structuredClone(f.snapshot);
  current.tables.workflows[0].hash = 'f'.repeat(64);
  current.objects[0].etag = 'private-new-object-etag';
  let error;
  assert.throws(
    () => verifyResetData(f.record, f.snapshot, f.snapshot, current),
    (cause) => {
      error = cause;
      return cause instanceof assert.AssertionError;
    },
  );
  const difference = resetDataDifference(error);
  assert.equal(difference.reason, 'changed-since-settlement');
  assert.equal(difference.tableCount, 1);
  assert.equal(difference.tables[0].table, 'workflows');
  assert.equal(difference.tables[0].added, 1);
  assert.equal(difference.tables[0].removed, 1);
  assert.equal(difference.objects.changed, 1);
  assert.equal(difference.truncated, false);
  const diagnostic = ciRetainedDiagnostic(error, { items: [] }, { items: [] });
  assert.deepEqual(diagnostic.dataDifference, difference);
  assert.doesNotMatch(JSON.stringify(diagnostic), /project\.json|private-new-object-etag|workflow_id/);
  assert.equal(error.actual, undefined, 'The safety error must not retain a raw inventory');
  const unrelated = Object.assign(Error('private'), { dataDifference: difference });
  assert.equal(ciRetainedDiagnostic(unrelated, { items: [] }, { items: [] }).dataDifference, undefined);
});

test('reset diagnostics bound changed tables and redact malformed table names', () => {
  const f = fixture();
  const current = structuredClone(f.snapshot);
  for (let i = 0; i < 12; i++) current.tables[`extra_${i}`] = [];
  current.tables['0/private/path'] = [];
  let error;
  assert.throws(
    () => verifyResetData(f.record, f.snapshot, f.snapshot, current),
    (cause) => {
      error = cause;
      return true;
    },
  );
  const difference = resetDataDifference(error);
  assert.equal(difference.tableCount, 13);
  assert.equal(difference.tables.length, 8);
  assert.equal(difference.tables[0].table, null);
  assert.equal(difference.truncated, true);
  assert.ok(Buffer.byteLength(JSON.stringify(difference)) < 8192);
  assert.doesNotMatch(JSON.stringify(difference), /private\/path/);
  const equivalent = structuredClone(f.snapshot);
  equivalent.tables.workflows[0] = { objects: ['project.json'], workflow_id: 'project', hash: 'a'.repeat(64) };
  verifyResetData(f.record, f.snapshot, f.snapshot, equivalent);
});

test('reset drains, persists a deletion intent, verifies physical absence and releases the original lock last', async () => {
  const f = await planned();
  const raw = f.original.api.json;
  f.original.api.json = async (method, url, ...args) => {
    if (method === 'DELETE' && url.includes(f.record.namespace)) {
      assert.equal(f.state.namespaceDeleteIssued, true);
      assert.ok(f.state.deletions[url + ':namespace']);
      assert.ok(f.state.settlement.every((r) => r.state === 'drained'));
    }
    return raw(method, url, ...args);
  };
  assert.equal((await f.execute()).qualificationPassed, false);
  assert.equal(f.state.phase, 'complete');
  assert.equal(f.calls.at(-1)[0], 'release');
});

test('reset keeps the original approval and lock when the server cannot prove writer settlement', async () => {
  const f = await planned();
  const exec = f.original.api.exec;
  f.original.api.exec = async (...args) => {
    const result = JSON.parse(await exec(...args));
    delete result.writerSettlementProtocol;
    return JSON.stringify(result);
  };
  await assert.rejects(f.execute(), /settlement is unsupported/);
  assert.equal(f.state.namespaceDeleteIssued, undefined);
  assert.ok(!f.calls.some(([method]) => ['DELETE', 'release'].includes(method)));
});
test('lost deletion and lock responses are observed without replay', async () => {
  for (const fault of ['loseDelete', 'loseLock']) {
    const f = await planned();
    f[fault]();
    await assert.rejects(f.execute());
    await f.execute();
    assert.equal(f.calls.filter(([method, url]) => method === 'DELETE' && url.includes(f.record.namespace)).length, 1);
    assert.equal(f.calls.filter(([method]) => method === 'release').length, 1);
  }
});
test('remaining disk blocks application deletion and lock release; expired approval prevents every mutation', async () => {
  const f = await planned();
  f.residual();
  await assert.rejects(f.execute());
  assert.ok(!f.calls.some(([method, url]) => method === 'DELETE' && url.includes('/control/')));
  assert.ok(!f.calls.some(([method]) => method === 'release'));
  const expired = await planned();
  expired.calls.length = 0;
  expired.approval.expiresAt = new Date(0).toISOString();
  await assert.rejects(expired.execute());
  assert.deepEqual(expired.calls, []);
});

test('only the explicit expiry of a known namespace receipt explains its removal', () => {
  for (const expired of [true, false]) {
    const f = fixture();
    f.snapshot.tables.workflow_namespace_receipts = [
      {
        hash: 'c'.repeat(64),
        objects: [],
        operation_id: 'request',
        expires_at: expired ? '2000-01-01T00:00:00Z' : '2100-01-01T00:00:00Z',
      },
    ];
    const hash = provenanceBytesHash(f.snapshot);
    f.record.dataProvenance = { baseline: { sha256: hash }, settled: { sha256: hash } };
    const current = structuredClone(f.snapshot);
    current.tables.workflow_namespace_receipts = [];
    if (expired) verifyResetData(f.record, f.snapshot, f.snapshot, current);
    else assert.throws(() => verifyResetData(f.record, f.snapshot, f.snapshot, current));
  }
});
