import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { retained } from './test-fixtures/retained-staging.mjs';
import { actor, settings as stagingSettings } from './test-fixtures/reusable-staging.mjs';
import { maintenanceJournal } from './maintain-retained-staging.mjs';
import {
  planRetainedReuse,
  executeRetainedReuse,
  assertReuseApproval,
  RETAINED_REUSE_RESUME,
} from './lib/retained-staging-reuse-maintenance.mjs';
import { completedRetainedReceipt } from './lib/retained-staging-application.mjs';
import { assertRetainedPreparationOrigin } from './lib/retained-staging-reuse.mjs';
import { qualificationHash as hash } from './lib/runtime-qualification-execution.mjs';
import { assertStagingDataProvenance } from './lib/staging-data-provenance.mjs';
import { fixtureNamespaceReceiptIds } from './lib/fixture-namespace-receipts.mjs';
import { executeProviderPhase } from './qualification/provider-entry.mjs';
import { verifyRetainedStagingCleanup } from './lib/retained-staging-cleanup.mjs';
import { providerProgressStep } from './lib/provider-progress.mjs';
import { maintainRetainedReuse, readRetainedWriterProof } from './maintain-retained-staging-reuse.mjs';
import { proveStagingWriterExit, stagingWriterPath } from './lib/staging-actor-observation.mjs';

async function writerProofFile(t, contents) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'rivet-writer-proof-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const file = path.join(directory, 'WRITER-EXIT.private.json');
  await fs.writeFile(file, JSON.stringify(contents), { mode: 0o600 });
  return file;
}

const savedWriterProof = () => ({
  protocol: 1,
  kind: 'absent-on-ready-node',
  writer: { namespace: 'rivet-staging-runners', name: 'original-writer', uid: 'original-writer-uid' },
  node: { name: 'original-node', uid: 'original-node-uid' },
  observedAt: '2026-12-09T10:28:42.037Z',
});

for (const wrapped of [false, true])
  test(`saved writer proof ${wrapped ? 'receipt' : 'object'} survives node deletion with a fresh Pod check`, async (t) => {
    const proof = savedWriterProof();
    const file = await writerProofFile(t, wrapped ? { at: proof.observedAt, proof } : proof);
    const calls = [];
    let currentPod = null;
    const api = {
      json: async (method, resource) => {
        calls.push({ method, resource });
        assert.equal(method, 'GET');
        assert.equal(resource, stagingWriterPath(proof.writer), 'A saved exit must not depend on a surviving node');
        return currentPod;
      },
    };
    const input = await readRetainedWriterProof(file);
    assert.deepEqual(await proveStagingWriterExit(api, proof.writer, proof.node, input), proof);
    assert.equal(calls.length, 1);
    currentPod = { metadata: { ...proof.writer } };
    await assert.rejects(proveStagingWriterExit(api, proof.writer, proof.node, input), /live or paused cleanup owner/);
    currentPod.metadata.uid = 'replacement-writer';
    assert.deepEqual(await proveStagingWriterExit(api, proof.writer, proof.node, input), proof);
    assert.equal(calls.length, 3);
  });

test('saved writer receipts cannot change writer, node or proof authority', async (t) => {
  const proof = savedWriterProof();
  const api = {
    json: async (method, resource) => {
      assert.equal(method, 'GET');
      assert.equal(resource, stagingWriterPath(proof.writer));
      return null;
    },
  };
  for (const [alter, message] of [
    [
      (p) => {
        p.writer.uid = 'another-writer';
      },
      /Verified writer identity changed/,
    ],
    [
      (p) => {
        p.node.uid = 'another-node';
      },
      /Verified writer node changed/,
    ],
    [
      (p) => {
        p.kind = 'deleted-in-google-cloud';
      },
      /Verified writer proof kind changed/,
    ],
    [
      (p) => {
        p.protocol = 2;
      },
      /Verified writer proof protocol changed/,
    ],
    [
      (p) => {
        p.observedAt = 'unknown';
      },
      /Verified writer observation time is invalid/,
    ],
  ]) {
    const changed = structuredClone(proof);
    alter(changed);
    const file = await writerProofFile(t, { at: changed.observedAt, proof: changed });
    const input = await readRetainedWriterProof(file);
    assert.deepEqual(input, changed, 'Normalize the saved receipt before testing proof authority');
    await assert.rejects(proveStagingWriterExit(api, proof.writer, proof.node, input), message);
  }
});

test('saved writer exit rejects incomplete and misrouted Pod observations', async () => {
  const proof = savedWriterProof();
  for (const [pod, message] of [
    [undefined, /Writer Pod observation name is not confirmed/],
    [{}, /Writer Pod observation name is not confirmed/],
    [{ metadata: { ...proof.writer, name: 'unrelated-pod' } }, /Writer Pod observation name is not confirmed/],
    [
      { metadata: { ...proof.writer, namespace: 'unrelated-namespace' } },
      /Writer Pod observation namespace is not confirmed/,
    ],
    [{ metadata: { ...proof.writer, uid: undefined } }, /Writer Pod observation UID is not confirmed/],
    [{ metadata: { ...proof.writer, uid: '' } }, /Writer Pod observation UID is not confirmed/],
  ]) {
    let reads = 0;
    const api = {
      json: async (method, resource) => {
        reads++;
        assert.equal(method, 'GET');
        assert.equal(resource, stagingWriterPath(proof.writer));
        return pod;
      },
    };
    await assert.rejects(proveStagingWriterExit(api, proof.writer, proof.node, proof), message);
    assert.equal(reads, 1);
  }
});

test('a bare saved writer proof requires an observation time string', async () => {
  const proof = savedWriterProof();
  proof.observedAt = 0; // Date.parse coerces this to a valid date; the canonical receipt is a string.
  const api = { json: async () => null };
  await assert.rejects(
    proveStagingWriterExit(api, proof.writer, proof.node, proof),
    /Verified writer observation time is invalid/,
  );
});

test('malformed saved writer input fails before credentials or Kubernetes setup', async (t) => {
  const proof = savedWriterProof();
  const file = await writerProofFile(t, { at: 'different-observation', proof });
  const directory = path.dirname(file);
  const settingsFile = path.join(directory, 'settings.json');
  await fs.writeFile(settingsFile, JSON.stringify({ ...stagingSettings(), evidenceBucket: 'fixture-evidence' }));
  await assert.rejects(
    maintainRetainedReuse({
      mode: 'inspect',
      operation: 'rivet-q-123-1',
      'bootstrap-operation': 'rivet-q-120-1',
      settings: settingsFile,
      bucket: 'fixture-evidence',
      'writer-proof': file,
      kubeconfig: path.join(directory, 'unavailable.kubeconfig'),
      output: path.join(directory, 'must-not-be-created.json'),
    }),
    /Invalid saved writer receipt observation time/,
  );
  await assert.rejects(fs.stat(path.join(directory, 'must-not-be-created.json')), { code: 'ENOENT' });
});

test('writer proof file rejects malformed or ambiguous receipt envelopes', async (t) => {
  const proof = savedWriterProof();
  for (const input of [
    null,
    [],
    { at: proof.observedAt, proof: null },
    { at: 'another-observation', proof },
    { at: proof.observedAt, proof, protocol: 1, writer: proof.writer },
  ]) {
    const file = await writerProofFile(t, input);
    await assert.rejects(readRetainedWriterProof(file), /Invalid saved writer/);
  }
});

test('a missing node without an earlier exit proof never authorizes recovery', async () => {
  const proof = savedWriterProof();
  const calls = [];
  const api = {
    json: async (method, resource) => {
      assert.equal(method, 'GET');
      calls.push(resource);
      return null;
    },
  };
  await assert.rejects(
    proveStagingWriterExit(api, proof.writer, proof.node),
    /Original writer node is not confirmed; supply its previously saved writer-exit observation/,
  );
  assert.deepEqual(calls, [stagingWriterPath(proof.writer), '/api/v1/nodes/' + proof.node.name]);
});

async function failedFixture(t, failure, toolingSource) {
  const f = await retained(t),
    state = f.state;
  await state.arm(actor);
  await state.namespace({ create: true });
  const folder = { relativePath: state.operation.operationId, namespaceId: 'folder' };
  const project = { id: 'project', relativePath: folder.relativePath + '/fixture', revisionId: 'revision' };
  await state.change((r) => {
    r.closed = true;
    r.phase = 'cleaned';
    r.cleanupVerified = true;
    r.acceptedWorkSettled = true;
    r.workers = [{ id: 'prepare', phase: 'prepare', closed: true, failed: true }];
    r.processes = [];
    r.testPhases = { prepare: { state: 'intent' } };
    r.retainedApplication.bootstrap = false;
    r.fixtureFolder = folder;
    r.fixtureCreations = [{ kind: 'project', requestId: 'request', receipt: project }];
    r.retainedCleanup = { phase: 'quarantined', healthy: false, dataCleaned: false };
  });
  await state.application.change((r) => {
    r.manifestDigest = state.operation.predecessorManifestDigest;
  });
  await state.application.finish({
    healthy: false,
    dataCleaned: false,
    manifestDigest: state.operation.predecessorManifestDigest,
  });
  const original = await state.read(),
    current = await state.application.read();
  const snapshot = {
    protocol: 1,
    operationId: state.operation.operationId,
    namespaceUid: original.record.namespaceUid,
    tables: {
      workflows: [
        {
          hash: 'a'.repeat(64),
          workflow_id: project.id,
          current_draft_revision_id: 'revision',
          objects: ['project.json'],
        },
      ],
      workflow_revisions: [
        {
          hash: 'e'.repeat(64),
          workflow_id: project.id,
          revision_id: 'revision',
          treeNeedsBackfill: false,
          objects: [],
        },
      ],
      workflow_folders: [{ hash: 'b'.repeat(64), namespace_id: folder.namespaceId, objects: [] }],
      workflow_recordings: [
        {
          hash: 'c'.repeat(64),
          identity: 'd'.repeat(64),
          workflow_id: project.id,
          recording_id: 'original-run',
          objects: ['recording.json'],
        },
      ],
    },
    objects: [
      { key: 'project.json', size: 1, etag: 'project' },
      { key: 'recording.json', size: 2, etag: 'recording' },
    ],
  };
  const stores = ['release-gate-minio', 'release-gate-postgres'].map((name) => ({
    name,
    claimUid: name + '-pvc',
    volumeUid: name + '-pv',
  }));
  const bootstrap = structuredClone(original.object);
  bootstrap.metadata.uid = 'original-bootstrap-registry';
  const bootstrapRecord = structuredClone(original.record);
  bootstrapRecord.retainedApplication.bootstrap = true;
  bootstrapRecord.operation.operationId = 'rivet-q-120-1';
  bootstrap.data.record = JSON.stringify(bootstrapRecord);
  const writerExit = {
    protocol: 1,
    kind: 'absent-on-ready-node',
    writer: original.record.actor,
    node: original.record.actorNode,
    observedAt: new Date().toISOString(),
  };
  const plan = planRetainedReuse({
    original,
    current,
    bootstrap,
    snapshot,
    stores,
    writerExit,
    lockGeneration: '123',
    ...(toolingSource ? { toolingSource } : {}),
  });
  const journal = await maintenanceJournal(f.api, state.settings.controlNamespace, plan, { create: true });
  const calls = [];
  let liveFolder = true,
    liveProject = true,
    lock = true,
    injected = false;
  const maybeFail = (stage) => {
    if (failure === stage && !injected) {
      injected = true;
      throw Error('lost ' + stage);
    }
  };
  const gate = {
    config: { baseUrl: 'https://staging.invalid' },
    requestWorkflow: async (_base, route, options = {}) => {
      if (route.endsWith('/tree'))
        return {
          projects: [],
          folders: liveFolder ? [{ ...folder, folders: [], projects: liveProject ? [project] : [] }] : [],
        };
      if (route.includes('/web-apps?'))
        return {
          projectId: project.id,
          draftRevisionId: project.revisionId,
          publicationVersion: 'v1',
          webApps: [],
          project: { settings: { status: 'unpublished' } },
        };
      const body = JSON.parse(options.body);
      calls.push(body.command.itemType);
      if (body.command.itemType === 'project') liveProject = false;
      else {
        liveFolder = false;
        maybeFail('folder');
      }
      return {};
    },
  };
  const changeApp = state.application.change.bind(state.application);
  state.application.change = async (...args) => {
    const result = await changeApp(...args);
    maybeFail('application');
    return result;
  };
  const approval = {
    approved: true,
    planHash: hash(plan),
    startsAt: new Date(Date.now() - 1000).toISOString(),
    expiresAt: new Date(Date.now() + 600000).toISOString(),
    preserveAllRecordings: true,
    newDeployment: false,
  };
  const input = {
    plan,
    approval,
    toolingSource,
    journal,
    original: state,
    application: state.application,
    beforeSnapshot: snapshot,
    bootstrap,
    gate,
    readData: async () => {
      const s = structuredClone(snapshot);
      if (!liveProject) s.tables.workflows = [];
      if (!liveProject) s.tables.workflow_revisions = [];
      if (!liveFolder) s.tables.workflow_folders = [];
      return s;
    },
    readStores: async () => stores,
    assertOriginal: async () => assert.equal(hash((await state.read()).record), hash(original.record)),
    assertWriterExit: async (p) => assert.deepEqual(p, writerExit),
    assertLock: async () => assert.ok(lock),
    assertLockReleased: async () => assert.equal(lock, false),
    releaseLock: async () => {
      calls.push('lock');
      lock = false;
      maybeFail('lock');
    },
    inspectIdle: async () => {},
    restoreIdle: async () => {
      calls.push('idle');
    },
    releaseGuards: async () => {
      calls.push('guards');
    },
    verifyReady: async () => {
      maybeFail('readiness');
    },
  };
  return { ...f, original, plan, input, calls, snapshot };
}

for (const failure of [undefined, 'folder', 'readiness', 'application', 'lock'])
  test(`failed bootstrap -> partial prepare -> supported recovery -> real next admission (${failure ?? 'ordinary'})`, async (t) => {
    const f = await failedFixture(t, failure);
    const originalHash = hash(f.original.record);
    if (failure) await assert.rejects(executeRetainedReuse(f.input), /lost /);
    const result = await executeRetainedReuse(f.input);
    assert.equal(result.outcome, 'reusable');
    assert.equal(result.qualificationPassed, false);
    assert.equal(hash((await f.state.read()).record), originalHash);
    assert.deepEqual(f.calls, ['project', 'folder', 'idle', 'guards', 'lock']);
    const current = await f.state.application.read();
    assert.equal(current.record.protocol, 2);
    assert.equal(completedRetainedReceipt(current, f.original.record, f.state.operation).phase, 'quarantined');
    assert.equal((await verifyRetainedStagingCleanup(f.state)).retainedApplication.phase, 'quarantined');
    assert.equal(await f.state.application.reconcileAcquisition(), true);
    assert.equal(hash((await f.state.read()).record), originalHash);
    const next = f.make('rivet-q-124-1');
    next.operation.recovery = { contract: 'actor-loss-recovery-v1' };
    const inherited = await next.application.matchingPredecessor(current);
    assert.equal(inherited.dataProvenanceOrigin.registryUid, 'original-bootstrap-registry');
    const nextRecord = {
      ...f.original.record,
      operation: next.operation,
      fixtureCreations: [{ kind: 'project', receipt: { id: 'next-project' } }],
      fixtureFolder: undefined,
      dataProvenanceOrigin: inherited.dataProvenanceOrigin,
      dataProvenanceOriginProof: inherited.dataProvenanceOriginProof,
      inheritedNamespaceReceiptIds: inherited.namespaceReceiptIds,
      retainedDataHistory: inherited.retainedDataHistory,
      retainedDataHistorySeal: inherited.retainedDataHistorySeal,
    };
    assertRetainedPreparationOrigin({ metadata: { uid: 'next-registry' } }, nextRecord);
    const data = await f.input.readData();
    data.operationId = next.operation.operationId;
    data.tables.workflows = [{ hash: 'e'.repeat(64), workflow_id: 'next-project', objects: [] }];
    assertStagingDataProvenance(data, nextRecord, data);
    assert.equal(data.tables.workflow_recordings.length, 1);
    assert.throws(() => assert.equal(current.record.protocol, 1), 'Old readers must fail closed');
  });

test('missing origin is reported before provider capacity changes or fixture writes', async (t) => {
  const f = await failedFixture(t);
  const record = {
    ...f.original.record,
    retainedApplication: { ...f.original.record.retainedApplication, bootstrap: false },
  };
  record.workers = [{ id: 'prepare', phase: 'prepare', closed: false }];
  record.testPhases = {};
  const calls = [];
  const state = {
    application: {},
    operation: { recovery: {} },
    read: async () => ({ record, object: f.original.object }),
    admission: async () => {},
    namespace: async () => {},
    change: async (fn) => fn(record),
  };
  await assert.rejects(
    executeProviderPhase({
      phase: 'prepare',
      state,
      operation: { recovery: {}, previous: { images: {} } },
      gate: { config: {}, verifySharedPrerequisites: async () => {} },
      step: async (name, action) => {
        calls.push(name);
        return providerProgressStep(state, 'prepare', 'prepare', Date.now() + 60000)(name, action);
      },
    }),
    /origin/,
  );
  assert.equal(calls.at(-1), 'provenance-origin');
  assert.equal(record.workers[0].progress.step, 'provenance-origin');
});

test('unavailable namespace receipt history is not an empty history', () => {
  assert.deepEqual(fixtureNamespaceReceiptIds({}), []);
  for (const value of [null, {}, 'unknown', Array(10001).fill('id')])
    assert.equal(fixtureNamespaceReceiptIds({ fixtureNamespaceReceiptIds: value }), null);
});

for (const fault of ['history', 'store', 'writer', 'snapshot', 'expired'])
  test(`recovery rejects ${fault} before fixture or application writes`, async (t) => {
    const f = await failedFixture(t);
    if (fault === 'history') {
      f.plan.retainedDataHistory.objects.push('foreign');
      f.input.approval.planHash = hash(f.plan); // A hash alone must not confer ownership.
    }
    if (fault === 'store') f.input.readStores = async () => [{ name: 'replacement' }];
    if (fault === 'writer')
      f.input.assertWriterExit = async () => {
        throw Error('Writer returned');
      };
    if (fault === 'snapshot') f.input.beforeSnapshot = { ...f.snapshot, namespaceUid: 'foreign' };
    if (fault === 'expired') f.input.approval.expiresAt = new Date(Date.now() - 1).toISOString();
    await assert.rejects(executeRetainedReuse(f.input));
    assert.deepEqual(f.calls, []);
    assert.equal(hash((await f.state.read()).record), hash(f.original.record));
    assert.equal((await f.state.application.read()).record.phase, 'quarantined');
  });

test('completion cannot be reused after its journal, operation or evidence changes', async (t) => {
  const f = await failedFixture(t);
  await executeRetainedReuse(f.input);
  const next = f.make('rivet-q-124-1');
  const current = await next.application.read();
  for (const alter of [
    (c) => {
      c.record.lastOperationId = 'rivet-q-999-1';
    },
    (c) => {
      c.completion.metadata.uid = 'replacement';
    },
    (c) => {
      const r = JSON.parse(c.completion.data.record);
      r.phase = 'prepared';
      c.completion.data.record = JSON.stringify(r);
    },
    (c) => {
      const r = JSON.parse(c.completion.data.record);
      r.reuseCompletion.originProof.origin.registryUid = 'foreign';
      c.completion.data.record = JSON.stringify(r);
    },
  ]) {
    const changed = structuredClone(current);
    alter(changed);
    const before = f.requests.length;
    await assert.rejects(next.application.matchingPredecessor(changed));
    assert.ok(f.requests.slice(before).every((r) => r.method === 'GET'));
  }
});

function resumeApproval(plan, journal, toolingSource) {
  return {
    kind: RETAINED_REUSE_RESUME,
    planHash: hash(plan),
    toolingSource,
    journalUid: journal.object.metadata.uid,
    journalRecordHash: hash(journal.record),
    authorization: {
      approved: true,
      startsAt: new Date(Date.now() - 1000).toISOString(),
      expiresAt: new Date(Date.now() + 600000).toISOString(),
      preserveAllRecordings: true,
      newDeployment: false,
    },
  };
}

test('idle feasibility blocks cleanup before any fixture or application mutation', async (t) => {
  const f = await failedFixture(t);
  f.input.inspectIdle = async (state) => {
    assert.equal((await state.read()).record.cleanupOwner.kind, 'maintenance-journal');
    throw Error('Missing deployed budget');
  };
  await assert.rejects(executeRetainedReuse(f.input), /Missing deployed budget/);
  assert.deepEqual(f.calls, []);
  const progress = (await f.input.journal.read()).record;
  assert.equal(progress.historyAcknowledged, undefined);
  assert.equal(progress.fixturesRemoved, undefined);
});

test('repaired clean tooling resumes the original journal without replaying completed fixture cleanup', async (t) => {
  const oldSource = { sha: 'a'.repeat(40), clean: true },
    source = { sha: 'b'.repeat(40), clean: true };
  const f = await failedFixture(t, undefined, oldSource);
  const restore = f.input.restoreIdle;
  f.input.restoreIdle = async () => {
    throw Error('Old inherited budget gap');
  };
  await assert.rejects(executeRetainedReuse(f.input), /Old inherited budget gap/);
  assert.deepEqual(f.calls, ['project', 'folder']);
  const reviewed = await f.input.journal.read();
  assert.equal(reviewed.record.fixturesRemoved, true);
  const approval = resumeApproval(f.plan, reviewed, source);
  assert.equal(approval.approved, undefined, 'The old tool must reject this approval form');
  const originalPlan = hash(f.plan),
    originalRecord = hash(f.original.record);
  f.input.approval = approval;
  f.input.toolingSource = source;
  f.input.restoreIdle = restore;
  const result = await executeRetainedReuse(f.input);
  assert.equal(result.outcome, 'reusable');
  assert.deepEqual(f.calls, ['project', 'folder', 'idle', 'guards', 'lock']);
  assert.equal(hash(f.plan), originalPlan);
  assert.equal(hash((await f.state.read()).record), originalRecord);
  const progress = (await f.input.journal.read()).record;
  assert.equal(progress.planDigest, originalPlan);
  assert.deepEqual(progress.toolingResumptions, [{ approvalHash: hash(approval), approval }]);
  assert.equal((await f.input.readData()).tables.workflow_recordings.length, 1);
});

test('tooling resumption rejects changed source, journal, reviewed state and authorization before cleanup', async (t) => {
  for (const fault of [
    'source',
    'dirty',
    'journal',
    'state',
    'plan',
    'expired',
    'duration',
    'top-level',
    'recordings',
    'deployment',
  ]) {
    const oldSource = { sha: 'a'.repeat(40), clean: true },
      source = { sha: 'b'.repeat(40), clean: true };
    const f = await failedFixture(t, undefined, oldSource);
    f.input.toolingSource = source;
    const approval = resumeApproval(f.plan, await f.input.journal.read(), source);
    if (fault === 'source') approval.toolingSource = oldSource;
    if (fault === 'dirty') approval.toolingSource = { ...source, clean: false };
    if (fault === 'journal') approval.journalUid = 'foreign';
    if (fault === 'state') approval.journalRecordHash = 'c'.repeat(64);
    if (fault === 'plan') approval.planHash = 'c'.repeat(64);
    if (fault === 'expired') approval.authorization.expiresAt = new Date(Date.now() - 1).toISOString();
    if (fault === 'duration') approval.authorization.expiresAt = new Date(Date.now() + 21 * 60000).toISOString();
    if (fault === 'top-level') approval.approved = true;
    if (fault === 'recordings') approval.authorization.preserveAllRecordings = false;
    if (fault === 'deployment') approval.authorization.newDeployment = true;
    f.input.approval = approval;
    await assert.rejects(executeRetainedReuse(f.input), undefined, fault);
    assert.deepEqual(f.calls, [], fault);
    assert.equal((await f.input.journal.read()).record.toolingResumptions, undefined, fault);
  }
});

test('old approval cannot authorize repaired source and the resume window is checked during execution', async (t) => {
  const oldSource = { sha: 'a'.repeat(40), clean: true },
    source = { sha: 'b'.repeat(40), clean: true };
  const f = await failedFixture(t, undefined, oldSource);
  assert.throws(() => assertReuseApproval(f.input.approval, f.plan, Date.now(), source), /tooling differs/);
  const approval = resumeApproval(f.plan, await f.input.journal.read(), source);
  f.input.approval = approval;
  f.input.toolingSource = source;
  let now = Date.now();
  f.input.now = () => now;
  f.input.inspectIdle = async () => {
    now = Date.parse(approval.authorization.expiresAt);
  };
  await assert.rejects(executeRetainedReuse(f.input), /bounded twenty-minute approval/);
  assert.deepEqual(f.calls, []);
});

test('a recorded tooling approval survives interruption without adding another receipt or replaying cleanup', async (t) => {
  const oldSource = { sha: 'a'.repeat(40), clean: true },
    source = { sha: 'b'.repeat(40), clean: true };
  const f = await failedFixture(t, 'readiness', oldSource);
  f.input.approval = resumeApproval(f.plan, await f.input.journal.read(), source);
  f.input.toolingSource = source;
  await assert.rejects(executeRetainedReuse(f.input), /lost readiness/);
  const first = await f.input.journal.read();
  assert.equal(first.record.toolingResumptions.length, 1);
  assert.equal(first.record.fixturesRemoved, true);
  assert.equal((await executeRetainedReuse(f.input)).outcome, 'reusable');
  assert.deepEqual(f.calls, ['project', 'folder', 'idle', 'guards', 'lock']);
  assert.equal((await f.input.journal.read()).record.toolingResumptions.length, 1);
});

test('an already-recorded resume approval still expires and cannot authorize another source', async (t) => {
  const oldSource = { sha: 'a'.repeat(40), clean: true },
    source = { sha: 'b'.repeat(40), clean: true };
  const f = await failedFixture(t, 'readiness', oldSource);
  const approval = resumeApproval(f.plan, await f.input.journal.read(), source);
  f.input.approval = approval;
  f.input.toolingSource = source;
  await assert.rejects(executeRetainedReuse(f.input), /lost readiness/);
  const calls = [...f.calls];
  f.input.toolingSource = oldSource;
  await assert.rejects(executeRetainedReuse(f.input), /tooling differs/);
  f.input.toolingSource = source;
  f.input.now = () => Date.parse(approval.authorization.expiresAt);
  await assert.rejects(executeRetainedReuse(f.input), /bounded twenty-minute approval/);
  assert.deepEqual(f.calls, calls);
  assert.equal((await f.input.journal.read()).record.toolingResumptions.length, 1);
});

test('legacy approval cannot execute a plan without its inspected source binding', async (t) => {
  const f = await failedFixture(t);
  assert.throws(
    () => assertReuseApproval(f.input.approval, f.plan, Date.now(), { sha: 'b'.repeat(40), clean: true }),
    /tooling differs/,
  );
});

test('fresh admission reads the actual recovery path without approval, journal changes or cleanup', async (t) => {
  const oldSource = { sha: 'a'.repeat(40), clean: true },
    source = { sha: 'b'.repeat(40), clean: true };
  const f = await failedFixture(t, undefined, oldSource);
  const before = await f.input.journal.read();
  let idleChecks = 0;
  f.input.inspectIdle = async () => {
    idleChecks++;
  };
  const result = await executeRetainedReuse({
    ...f.input,
    approval: undefined,
    toolingSource: source,
    inspectOnly: true,
  });
  assert.equal(result.outcome, 'admitted');
  assert.equal(result.qualificationPassed, false);
  assert.equal(result.journalUid, before.object.metadata.uid);
  assert.equal(result.journalRecordHash, hash(before.record));
  assert.deepEqual(result.toolingSource, source);
  assert.equal(idleChecks, 1);
  assert.deepEqual((await f.input.journal.read()).record, before.record);
  assert.deepEqual(f.calls, []);
});

test('fresh admission rejects missing original recordings before any remaining recovery action', async (t) => {
  const f = await failedFixture(t);
  await f.input.journal.change((r) => {
    r.historyAcknowledged = true;
    r.retainedDataHistory = f.plan.retainedDataHistory;
    r.retainedDataHistorySeal = f.plan.retainedDataHistorySeal;
  });
  f.input.readData = async () => ({ ...f.snapshot, tables: { ...f.snapshot.tables, workflow_recordings: [] } });
  await assert.rejects(
    executeRetainedReuse({ ...f.input, approval: undefined, inspectOnly: true }),
    /missing|changed/i,
  );
  assert.deepEqual(f.calls, []);
});

test('duplicate recorded tooling approvals cannot hide contradictory journal evidence', async (t) => {
  const oldSource = { sha: 'a'.repeat(40), clean: true },
    source = { sha: 'b'.repeat(40), clean: true };
  const f = await failedFixture(t, 'readiness', oldSource);
  f.input.approval = resumeApproval(f.plan, await f.input.journal.read(), source);
  f.input.toolingSource = source;
  await assert.rejects(executeRetainedReuse(f.input), /lost readiness/);
  await f.input.journal.change((r) => r.toolingResumptions.push(structuredClone(r.toolingResumptions[0])));
  const calls = [...f.calls];
  await assert.rejects(executeRetainedReuse(f.input), /Conflicting tooling approval receipts/);
  assert.deepEqual(f.calls, calls);
});
