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
  assertPreservedInstallation,
  assertRecoverySnapshot,
  assertPreserved,
  recoveryPreservationDifference,
  RETAINED_REUSE_RESUME,
} from './lib/retained-staging-reuse-maintenance.mjs';
import { completedRetainedReceipt } from './lib/retained-staging-application.mjs';
import { assertRetainedPreparationOrigin, retainedReuseCompletion } from './lib/retained-staging-reuse.mjs';
import { qualificationHash as hash } from './lib/runtime-qualification-execution.mjs';
import { assertStagingDataProvenance, provenanceBytesHash } from './lib/staging-data-provenance.mjs';
import { fixtureNamespaceReceiptIds } from './lib/fixture-namespace-receipts.mjs';
import { executeProviderPhase } from './qualification/provider-entry.mjs';
import { verifyRetainedStagingCleanup } from './lib/retained-staging-cleanup.mjs';
import { providerProgressStep } from './lib/provider-progress.mjs';
import {
  maintainRetainedReuse,
  readRetainedWriterProof,
  readRetainedReuseSnapshot,
  readRetainedRecoveryProvenance,
  observePreservedInstallation,
  inspectRetainedReuse,
  verifyRetainedReuse,
  RetainedReuseContext,
} from './maintain-retained-staging-reuse.mjs';
import { objectDigest } from './lib/guarded-kubernetes-patch.mjs';
import { proveStagingWriterExit, stagingWriterPath } from './lib/staging-actor-observation.mjs';
import { stagingVmDeletionFixture } from './test-fixtures/staging-vm-deletion.mjs';
import { stagingWriterStopped } from './lib/staging-recovery-contract.mjs';
import { verifyHostedRetainedReuse } from './lib/hosted-staging-setup.mjs';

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

function evidenceExpiryInventory() {
  const before = {
    pendingPersistence: 0,
    tables: {
      workflow_recordings: [
        { recording_id: 'run', workflow_id: 'project', hash: 'a'.repeat(64), objects: ['recording'] },
      ],
      workflow_run_evidence: [{ run_id: 'run', workflow_id: 'project', hash: 'b'.repeat(64), objects: [] }],
    },
    objects: [{ key: 'recording', size: 2, etag: 'original' }],
  };
  const after = structuredClone(before);
  after.tables.workflow_run_evidence = [];
  return { before, after };
}

test('expired evidence metadata preserves its exact recording without changing historical snapshots', () => {
  const { before, after } = evidenceExpiryInventory();
  const bytes = JSON.stringify(before);
  assert.deepEqual(assertPreserved(before, after), { absentEvidenceRows: 1 });
  assert.deepEqual(assertPreserved(before, after, { allowCompletedRetention: true }), { absentEvidenceRows: 1 });
  assert.equal(JSON.stringify(before), bytes);
});

for (const [name, change] of [
  [
    'missing evidence inventory',
    (_b, a) => {
      delete a.tables.workflow_run_evidence;
    },
  ],
  [
    'null evidence inventory',
    (_b, a) => {
      a.tables.workflow_run_evidence = null;
    },
  ],
  [
    'changed present evidence',
    (b, a) => a.tables.workflow_run_evidence.push({ ...b.tables.workflow_run_evidence[0], hash: 'c'.repeat(64) }),
  ],
  [
    'replacement evidence owner',
    (b, a) =>
      a.tables.workflow_run_evidence.push({
        ...b.tables.workflow_run_evidence[0],
        workflow_id: 'foreign',
        hash: 'c'.repeat(64),
      }),
  ],
  [
    'missing recording',
    (_b, a) => {
      a.tables.workflow_recordings = [];
    },
  ],
  [
    'changed recording',
    (_b, a) => {
      a.tables.workflow_recordings[0].hash = 'c'.repeat(64);
    },
  ],
  [
    'incomplete recording hash',
    (b, a) => {
      delete b.tables.workflow_recordings[0].hash;
      delete a.tables.workflow_recordings[0].hash;
    },
  ],
  [
    'recording without artifacts',
    (b, a) => {
      b.tables.workflow_recordings[0].objects = [];
      a.tables.workflow_recordings[0].objects = [];
    },
  ],
  [
    'wrong recording owner',
    (b, a) => {
      b.tables.workflow_recordings[0].workflow_id = a.tables.workflow_recordings[0].workflow_id = 'foreign';
    },
  ],
  ['duplicate original recording', (b) => b.tables.workflow_recordings.push({ ...b.tables.workflow_recordings[0] })],
  ['duplicate current recording', (_b, a) => a.tables.workflow_recordings.push({ ...a.tables.workflow_recordings[0] })],
  ['duplicate original evidence', (b) => b.tables.workflow_run_evidence.push({ ...b.tables.workflow_run_evidence[0] })],
  [
    'duplicate current evidence',
    (b, a) =>
      a.tables.workflow_run_evidence.push(...[b.tables.workflow_run_evidence[0], b.tables.workflow_run_evidence[0]]),
  ],
  [
    'original pending persistence',
    (b) => {
      b.pendingPersistence = 1;
    },
  ],
  [
    'current pending persistence',
    (_b, a) => {
      a.pendingPersistence = 1;
    },
  ],
  [
    'unknown original persistence',
    (b) => {
      delete b.pendingPersistence;
    },
  ],
  [
    'independent artifact reference',
    (b) => {
      b.tables.workflow_run_evidence[0].objects = ['recording'];
    },
  ],
  [
    'missing recording object',
    (_b, a) => {
      a.objects = [];
    },
  ],
  [
    'changed recording object',
    (_b, a) => {
      a.objects[0].etag = 'changed';
    },
  ],
  ['duplicate object', (_b, a) => a.objects.push({ ...a.objects[0] })],
  [
    'unrelated history loss',
    (b, a) => {
      b.tables.workflow_events = [{ hash: 'd'.repeat(64), objects: [] }];
      a.tables.workflow_events = [];
    },
  ],
])
  test('evidence expiry cannot hide ' + name, () => {
    const { before, after } = evidenceExpiryInventory();
    change(before, after);
    assert.throws(() => assertPreserved(before, after), { code: 'ERR_ASSERTION' });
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

async function failedFixture(
  t,
  failure,
  toolingSource,
  {
    acknowledged = false,
    imported = false,
    settled = false,
    expired = false,
    metadataOnly = false,
    observeWriterExit,
    secretIdentities,
  } = {},
) {
  const f = await retained(t),
    state = f.state;
  await state.arm(actor);
  await state.namespace({ create: true });
  const folder = { relativePath: state.operation.operationId, namespaceId: 'folder' };
  const project = {
    id: expired ? '11111111-1111-4111-8111-111111111111' : 'project',
    relativePath: folder.relativePath + '/fixture' + (expired ? '.rivet-project' : ''),
    revisionId: 'revision',
  };
  const recordingKey = expired
    ? `workflows/${project.id}/recordings/22222222-2222-4222-8222-222222222222/recording.rivet-recording`
    : 'recording.json';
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
    if (secretIdentities) r.secrets = secretIdentities;
  });
  await state.application.finish({
    healthy: false,
    dataCleaned: false,
    manifestDigest: state.operation.predecessorManifestDigest,
  });
  const original = await state.read(),
    current = await state.application.read();
  const snapshot = {
    pendingPersistence: 0,
    protocol: 1,
    operationId: state.operation.operationId,
    namespaceUid: original.record.namespaceUid,
    tables: {
      workflows: [
        {
          hash: 'a'.repeat(64),
          workflow_id: project.id,
          relative_path: project.relativePath,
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
          objects: [recordingKey],
        },
      ],
    },
    objects: [
      { key: 'project.json', size: 1, etag: 'project' },
      { key: recordingKey, size: 2, etag: 'recording' },
    ],
  };
  if (expired || metadataOnly) {
    snapshot.observedAt = '2026-12-10T01:00:00.000Z';
    snapshot.tables.managed_object_deletion_outbox = [];
    snapshot.tables.workflow_run_evidence = [
      {
        hash: '5'.repeat(64),
        identity: '6'.repeat(64),
        workflow_id: project.id,
        run_id: 'original-run',
        retentionHash: '7'.repeat(64),
        retentionDeleted: false,
        objects: [],
      },
    ];
  }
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
  let writerExit = {
    protocol: 1,
    kind: 'absent-on-ready-node',
    writer: original.record.actor,
    node: original.record.actorNode,
    observedAt: new Date().toISOString(),
  };
  if (observeWriterExit) writerExit = await observeWriterExit(original.record, state.settings);
  const baseline = acknowledged ? structuredClone(snapshot) : undefined;
  const installation = acknowledged
    ? {
        manifestDigest: state.operation.predecessorManifestDigest,
        version: 2,
        valuesDigest: objectDigest({
          release: { production: { manifestDigest: state.operation.predecessorManifestDigest } },
        }),
      }
    : undefined;
  const settledSnapshot = settled ? structuredClone(snapshot) : undefined;
  if (acknowledged) {
    const origin = {
      namespaceUid: original.record.namespaceUid,
      registryUid: bootstrap.metadata.uid,
      operationId: bootstrapRecord.operation.operationId,
    };
    const native = {
      protocol: 1,
      ...origin,
      observedAt: new Date().toISOString(),
      stores: stores.map((s) => ({
        ...s,
        empty: true,
        deploymentUid: s.name + '-deploy',
        podUid: s.name + '-pod',
        containerId: 'container',
      })),
    };
    const evidence = {
      origin,
      namespaceUid: origin.namespaceUid,
      applicationUid: current.object.metadata.uid,
      applicationNonce: original.record.creationNonce,
      originalRecordHash: hash(bootstrapRecord),
      snapshotHash: hash(snapshot),
      ownershipHash: 'c'.repeat(64),
      planHash: 'd'.repeat(64),
      stores,
    };
    const originProof = {
      protocol: 1,
      kind: imported ? 'reviewed-legacy-import' : 'native-bootstrap',
      origin,
      applicationUid: current.object.metadata.uid,
      applicationNonce: original.record.creationNonce,
      ...(imported ? { evidence, evidenceHash: hash(evidence) } : { native, evidenceHash: hash(native) }),
    };
    await state.change((r) => {
      r.testPhases = { prepare: { state: 'acknowledged' }, upgrade: { state: 'intent' } };
      r.workers = [
        { id: 'prepare', phase: 'prepare', closed: true },
        { id: 'upgrade', phase: 'upgrade', closed: true, failed: true },
      ];
      r.dataProvenance = {
        baseline: { file: 'staging-data-baseline.json', sha256: provenanceBytesHash(baseline) },
        ...(settled
          ? { settled: { file: 'staging-data-settled.json', sha256: provenanceBytesHash(settledSnapshot) } }
          : {}),
      };
      r.dataProvenanceOrigin = origin;
      r.dataProvenanceOriginProof = originProof;
    });
    Object.assign(original, await state.read());
  }
  if (expired) {
    snapshot.observedAt = '2026-12-10T03:00:00.000Z';
    snapshot.tables.workflow_recordings = [];
    snapshot.objects = snapshot.objects.filter((o) => o.key !== recordingKey);
    Object.assign(snapshot.tables.workflow_run_evidence[0], { hash: '8'.repeat(64), retentionDeleted: true });
    snapshot.tables.managed_object_deletion_outbox = [
      {
        hash: '9'.repeat(64),
        domain: 'workflow-recording-retention',
        status: 'completed',
        completed_at: '2026-12-10T02:00:00.000Z',
        objects: [recordingKey],
      },
    ];
  }
  const plan = planRetainedReuse({
    original,
    current,
    bootstrap,
    snapshot,
    stores,
    writerExit,
    lockGeneration: '123',
    ...(toolingSource ? { toolingSource } : {}),
    baseline,
    settled: settledSnapshot,
    installation,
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
    baseline,
    settled: settledSnapshot,
    inspectInstallation: async () => structuredClone(installation),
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
  return {
    ...f,
    original,
    plan,
    input,
    calls,
    snapshot,
    installation,
    planning: {
      original,
      current,
      bootstrap,
      snapshot,
      stores,
      writerExit,
      lockGeneration: '123',
      toolingSource,
      baseline,
      settled: settledSnapshot,
      installation,
    },
  };
}

async function plannedVmRecovery(t, acknowledged = true) {
  let vm;
  const f = await failedFixture(t, undefined, undefined, {
    acknowledged,
    observeWriterExit: async (record, settings) => {
      vm = stagingVmDeletionFixture({
        writer: record.actor,
        node: record.actorNode,
        settings: { ...settings, clusterName: 'staging' },
      });
      const file = await writerProofFile(t, { at: vm.proof.observedAt, proof: vm.proof });
      return proveStagingWriterExit(
        vm.api,
        vm.proof.writer,
        vm.proof.node,
        await readRetainedWriterProof(file),
        vm.verify,
      );
    },
  });
  const inspected = await inspectRetainedReuse({
    ...f.planning,
    writerExit: f.plan.writerExit,
    evidence: {
      read: async (_name, options) => {
        assert.equal(options.sha256, provenanceBytesHash(f.input.baseline));
        return { bytes: Buffer.from(JSON.stringify(f.input.baseline)) };
      },
    },
    readBootstrap: async () => {
      assert.equal(acknowledged, false, 'An acknowledged baseline cannot fall back to bootstrap');
      return f.planning.bootstrap;
    },
    inspectInstallation: f.input.inspectInstallation,
    readStores: f.input.readStores,
    readData: f.input.readData,
  });
  assert.deepEqual(inspected.plan, f.plan);
  const input = {
    ...f.input,
    plan: inspected.plan,
    beforeSnapshot: inspected.snapshot,
    approval: { ...f.input.approval, planHash: hash(inspected.plan) },
    assertWriterExit: (proof) => proveStagingWriterExit(vm.api, vm.proof.writer, vm.proof.node, proof, vm.verify),
  };
  return { f, vm, inspected, input };
}

for (const acknowledged of [false, true])
  test(`VM deletion proof crosses saved input, observer, CLI planning, executor and next admission (${acknowledged ? 'acknowledged' : 'legacy'})`, async (t) => {
    const { f, vm, inspected, input } = await plannedVmRecovery(t, acknowledged);
    assert.deepEqual(inspected.plan.writerExit, vm.proof);
    assert.equal((await executeRetainedReuse(input)).outcome, 'reusable');
    assert.deepEqual(f.calls, ['project', 'folder', 'idle', 'guards', 'lock']);
    assert.ok(vm.calls() > 3, 'Every execution guard must re-observe authenticated provider evidence');
    const current = await f.state.application.read();
    await f.state.application.verifyReuseContract();
    const next = f.make('rivet-q-124-1');
    assert.ok((await next.application.matchingPredecessor(current)).dataProvenanceOrigin);
    assert.equal(hash((await f.state.read()).record), hash(f.original.record), 'Original failure stays immutable');
  });

for (const failure of ['actor-present', 'deletion-failed', 'verifier-missing'])
  test(`VM deletion planning never replaces live execution verification: ${failure}`, async (t) => {
    const { f, vm, input } = await plannedVmRecovery(t);
    if (failure === 'actor-present') vm.pod({ metadata: vm.proof.writer });
    if (failure === 'deletion-failed') vm.last.protoPayload.status = { code: 7 };
    if (failure === 'verifier-missing') delete input.assertWriterExit;
    await assert.rejects(
      executeRetainedReuse(input),
      /live or paused cleanup owner|VM deletion failed|Live writer-exit verification/,
    );
    assert.deepEqual(f.calls, [], 'Failed verification cannot perform even the first cleanup action');
    assert.equal((await f.state.application.read()).record.phase, 'quarantined');
  });

test('a returning original writer blocks the next recovery action after one acknowledged action', async (t) => {
  const { f, vm, input } = await plannedVmRecovery(t);
  const request = input.gate.requestWorkflow;
  input.gate.requestWorkflow = async (...args) => {
    const result = await request(...args);
    if (f.calls.includes('project')) vm.pod({ metadata: vm.proof.writer });
    return result;
  };
  await assert.rejects(executeRetainedReuse(input), /live or paused cleanup owner/);
  assert.deepEqual(f.calls, ['project']);
});

test('a provider proof does not widen the separate automatic actor-loss takeover contract', () => {
  const proof = stagingVmDeletionFixture().proof;
  const record = {
    actor: proof.writer,
    actorNode: proof.node,
    operation: { recovery: {} },
    writerStopped: { ...proof, actor: proof.writer },
  };
  assert.equal(stagingWriterStopped(record), false);
});

test('the planner checks proof protocol, time and bound identities for both proof types', async (t) => {
  const f = await failedFixture(t);
  for (const change of [
    (p) => {
      p.protocol = 2;
    },
    (p) => {
      p.observedAt = 0;
    },
    (p) => {
      p.writer.uid = 'foreign';
    },
    (p) => {
      p.node.uid = 'foreign';
    },
    (p) => {
      p.kind = 'unsupported';
    },
  ]) {
    const writerExit = structuredClone(f.planning.writerExit);
    change(writerExit);
    assert.throws(() => planRetainedReuse({ ...f.planning, writerExit }), /Verified writer/);
  }
  assert.deepEqual(f.calls, []);
});

async function completedVerification(t, acknowledged) {
  const secrets = {
    'rivet-release-gate-postgres': { password: 'test-password' },
    'rivet-release-gate-object-storage': { accessKeyId: 'test-access', secretAccessKey: 'test-secret' },
    'rivet-release-gate-settings': { encryptionKey: 'test-encryption' },
    'rivet-release-gate-auth': { RIVET_KEY: 'test-key' },
  };
  const identities = Object.fromEntries(Object.keys(secrets).map((name) => [name, name + '-uid']));
  const f = await failedFixture(t, undefined, undefined, { acknowledged, secretIdentities: identities });
  await executeRetainedReuse(f.input);
  const current = await f.state.application.read();
  assert.equal(current.record.phase, 'idle');
  assert.equal(current.record.owner, undefined);
  for (const [name, data] of Object.entries(secrets))
    f.objects.set(`/api/v1/namespaces/${f.original.record.namespace}/secrets/${name}`, {
      metadata: { name, uid: identities[name] },
      data: Object.fromEntries(Object.entries(data).map(([k, v]) => [k, Buffer.from(v).toString('base64')])),
    });
  const calls = [],
    methods = [];
  const readApi = {
    json: (method, ...args) => {
      methods.push(method);
      assert.equal(method, 'GET', 'Verification must never change Kubernetes');
      return f.api.json(method, ...args);
    },
  };
  const state = Object.create(f.state);
  state.api = readApi;
  state.application = Object.create(f.state.application);
  state.application.state = state;
  const owned = state.application.owned.bind(state.application);
  state.application.owned = async () => {
    calls.push('owned');
    return owned();
  };
  const image = { repository: 'registry.test/api', digest: 'sha256:' + 'a'.repeat(64) };
  const images = {
    api: image,
    web: { ...image, repository: 'registry.test/web' },
    proxy: { ...image, repository: 'registry.test/proxy' },
  };
  state.operation = { ...state.operation, candidate: { images } };
  const values = { release: { production: { manifestDigest: f.plan.scope.manifestDigest } } };
  let context;
  const options = {
    original: state,
    current,
    plan: f.plan,
    reviewed: f.snapshot,
    assertOriginal: f.input.assertOriginal,
    assertReleased: f.input.assertLockReleased,
    observeAccepted: async () => {
      calls.push('accepted');
    },
    readData: f.input.readData,
    readStores: f.input.readStores,
    createContext: (assertFenced) => {
      context = new RetainedReuseContext(state, {
        directory: os.tmpdir(),
        remaining: () => 120000,
        wait: async (_label, check) => check(),
        kubeconfig: 'unused',
        token: async () => 'test-token',
        assertFenced,
      });
      context.cleanupManifest = { images };
      context.verifyRetainedInstallation = async () => {
        context.lastVerifiedHelmVersion = 2;
        return values;
      };
      context.pods = async () =>
        Object.entries({
          backend: ['api', 'backend'],
          execution: ['api', 'api'],
          web: ['web', 'web'],
          proxy: ['proxy', 'proxy'],
          autoscaler: ['api', 'autoscaler'],
        }).map(([role, [name, container]]) => ({
          metadata: { uid: role, labels: { 'app.kubernetes.io/component': role } },
          spec: { containers: [{ name: container, image: images[name].repository + '@' + images[name].digest }] },
        }));
      context.verifyReady = async () => {
        calls.push('ready');
      };
      return context;
    },
  };
  return { f, options, calls, methods, secrets, context: () => context, readApi };
}

for (const acknowledged of [false, true])
  test(`completed recovery verifier reads bound secrets without acquiring an idle application (${acknowledged ? 'acknowledged' : 'legacy'})`, async (t) => {
    const v = await completedVerification(t, acknowledged);
    assert.equal((await verifyRetainedReuse(v.options)).outcome, 'reusable');
    assert.deepEqual(v.calls, ['ready', 'accepted']);
    assert.ok(v.methods.length > 0 && v.methods.every((m) => m === 'GET'));
    assert.equal(v.context().secrets.rivetKey, 'test-key');
    // This is the exact former verify-branch call: it must still reject an idle
    // application rather than be weakened to make read-only verification pass.
    await assert.rejects(v.context().retainedSecrets(), /Expected values to be strictly deep-equal/);
    await assert.rejects(v.options.original.application.owned(), 'Normal ownership checks must still reject idle');
  });

test('a new owner appearing during secret reads invalidates completed verification', async (t) => {
  const v = await completedVerification(t, true);
  const read = v.readApi.json;
  v.readApi.json = async (method, url, ...args) => {
    const result = await read(method, url, ...args);
    if (url.endsWith('/secrets/rivet-release-gate-auth'))
      await v.f.state.application.change((r) => {
        r.owner = { operationId: 'new-owner' };
        r.phase = 'owned';
      });
    return result;
  };
  await assert.rejects(verifyRetainedReuse(v.options), /Application changed during verification/);
  assert.ok(!v.calls.includes('ready'));
  assert.ok(v.methods.every((method) => method === 'GET'));
});

test('completed verification overlaps independent fence reads and still refreshes later fences', async (t) => {
  const v = await completedVerification(t, true);
  let release;
  const held = new Promise((resolve) => {
    release = resolve;
  });
  let began;
  const firstStarted = new Promise((resolve) => {
    began = resolve;
  });
  const started = [];
  let checking = false,
    applicationReads = 0;
  const original = v.options.assertOriginal,
    unlocked = v.options.assertReleased;
  const read = v.options.original.application.read.bind(v.options.original.application);
  v.options.assertOriginal = async () => {
    checking = true;
    started.push('original');
    began();
    await held;
    return original();
  };
  v.options.assertReleased = async () => {
    started.push('lock');
    return unlocked();
  };
  v.options.original.application.read = async () => {
    if (checking) {
      started.push('application');
      applicationReads++;
    }
    return read();
  };
  const pending = verifyRetainedReuse(v.options);
  try {
    await Promise.race([firstStarted, pending]);
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(started.slice(0, 3), ['original', 'lock', 'application']);
  } finally {
    release();
    await pending;
  }
  assert.ok(applicationReads > 1, 'Later fences must still request fresh application state');
  assert.ok(v.methods.every((method) => method === 'GET'));
});

for (const fault of [
  'secret-replaced',
  'new-owner',
  'completion-changed',
  'lock-reacquired',
  'settings-changed',
  'readiness-failed',
])
  test(`completed recovery verification rejects ${fault} without writing`, async (t) => {
    const v = await completedVerification(t, true);
    if (fault === 'secret-replaced')
      v.f.objects.get(
        `/api/v1/namespaces/${v.f.original.record.namespace}/secrets/rivet-release-gate-auth`,
      ).metadata.uid = 'foreign';
    if (fault === 'new-owner')
      await v.f.state.application.change((r) => {
        r.owner = { operationId: 'another-operation' };
        r.phase = 'owned';
      });
    if (fault === 'completion-changed') v.options.current.record.reuseCompletion.completionHash = 'a'.repeat(64);
    if (fault === 'lock-reacquired')
      v.options.assertReleased = async () => {
        throw Error('Lock reacquired');
      };
    if (fault === 'settings-changed')
      v.options.readData = async () => {
        const data = await v.f.input.readData();
        data.tables.app_settings = [{ hash: 'f'.repeat(64), objects: [] }];
        return data;
      };
    if (fault === 'readiness-failed') {
      const create = v.options.createContext;
      v.options.createContext = (fence) => {
        const c = create(fence);
        c.verifyReady = async () => {
          throw Error('Readiness failed');
        };
        return c;
      };
    }
    const expected = {
      'secret-replaced': /foreign/,
      'new-owner': /Retained staging must complete recovery/,
      'completion-changed': /Reuse completion changed/,
      'lock-reacquired': /Lock reacquired/,
      'settings-changed': /configuration/,
      'readiness-failed': /Readiness failed/,
    };
    await assert.rejects(verifyRetainedReuse(v.options), expected[fault]);
    assert.ok(!v.calls.includes('owned'));
    assert.ok(v.methods.every((m) => m === 'GET'));
  });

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

for (const imported of [false, true])
  for (const settled of [false, true])
    for (const failure of [undefined, 'folder', 'readiness', 'application', 'lock'])
      test(
        'acknowledged preparation -> failed pre-install upgrade -> preservation -> next owner (' +
          [
            imported ? 'imported' : 'native',
            settled ? 'original-settled' : 'fresh-preservation',
            failure ?? 'ordinary',
          ].join(', ') +
          ')',
        async (t) => {
          const f = await failedFixture(t, failure, undefined, { acknowledged: true, imported, settled });
          assert.equal(f.plan.protocol, 2);
          assert.equal(f.plan.bootstrapRecordHash, undefined, 'Normal recovery must not manufacture a legacy import');
          const origin = structuredClone(f.original.record.dataProvenanceOriginProof);
          const before = hash(f.original.record);
          if (failure) await assert.rejects(executeRetainedReuse(f.input), /lost /);
          assert.equal((await executeRetainedReuse(f.input)).outcome, 'reusable');
          assert.deepEqual(f.calls, ['project', 'folder', 'idle', 'guards', 'lock']);
          assert.equal(hash((await f.state.read()).record), before);
          const current = await f.state.application.read();
          const next = f.make('rivet-q-124-1');
          next.operation.recovery = { contract: 'actor-loss-recovery-v1' };
          const inherited = await next.application.matchingPredecessor(current);
          assert.deepEqual(inherited.dataProvenanceOriginProof, origin);
          assert.equal(inherited.retainedDataHistory.rows.workflow_recordings.length, 1);
          assert.equal(JSON.parse(current.completion.data.record).reuseCompletion.protocol, 2);
          assert.equal(JSON.parse(current.completion.data.record).reuseCompletion.qualificationPassed, false);
          const hostedReads = [];
          const hosted = await verifyHostedRetainedReuse(
            f.state.settings,
            (kind, name, namespace, selector, timeout) => {
              assert.equal(kind, 'configmap');
              assert.equal(namespace, f.state.settings.controlNamespace);
              assert.equal(selector, undefined);
              assert.ok(timeout > 0 && timeout <= 15000);
              hostedReads.push(name);
              return f.state.api.json('GET', `/api/v1/namespaces/${namespace}/configmaps/${name}`);
            },
          );
          assert.equal(hosted.bootstrap, false);
          assert.ok(hostedReads.includes(current.record.reuseCompletion.journalName));
          assert.equal(
            hash((await f.state.read()).record),
            before,
            'Hosted admission must preserve the original failure',
          );
          assert.equal((await verifyRetainedStagingCleanup(f.state)).retainedApplication.phase, 'quarantined');
        },
      );

for (const fault of [
  'baseline',
  'settled',
  'recording',
  'object',
  'helm-write',
  'prepare',
  'upgrade',
  'origin',
  'installation',
])
  test('acknowledged recovery rejects ' + fault + ' before fixture changes', async (t) => {
    const f = await failedFixture(t, undefined, undefined, { acknowledged: true, settled: true });
    const data = f.planning;
    if (fault === 'baseline') data.baseline = { ...data.baseline, namespaceUid: 'foreign' };
    if (fault === 'settled') data.settled = undefined;
    if (fault === 'recording') data.snapshot.tables.workflow_recordings = [];
    if (fault === 'object') data.snapshot.objects = data.snapshot.objects.filter((o) => o.key !== 'recording.json');
    if (fault === 'helm-write') data.original.record.helmWrites = [{ state: 'intent' }];
    if (fault === 'prepare') data.original.record.testPhases.prepare.state = 'intent';
    if (fault === 'upgrade') data.original.record.testPhases.upgrade.state = 'acknowledged';
    if (fault === 'origin') data.original.record.dataProvenanceOriginProof.evidenceHash = '0'.repeat(64);
    if (fault === 'installation') data.installation.manifestDigest = 'sha256:' + '0'.repeat(64);
    assert.throws(() => planRetainedReuse(data));
    assert.deepEqual(f.calls, []);
  });

test('changed live images block recovery before cleanup, even with an approved plan', async (t) => {
  const f = await failedFixture(t, undefined, undefined, { acknowledged: true });
  f.input.inspectInstallation = async () => ({ ...f.installation, valuesDigest: '0'.repeat(64) });
  await assert.rejects(executeRetainedReuse(f.input), /after review/);
  assert.deepEqual(f.calls, []);
});

test('original provenance loader requests exact acknowledged files only', async () => {
  const record = {
    operation: { operationId: 'rivet-q-123-1' },
    dataProvenance: { baseline: { file: 'staging-data-baseline.json', sha256: 'a'.repeat(64) } },
  };
  const calls = [];
  const evidence = {
    read: async (name, options) => {
      calls.push({ name, options });
      return { bytes: Buffer.from('{"protocol":1}') };
    },
  };
  assert.deepEqual(await readRetainedRecoveryProvenance(record, evidence), { baseline: { protocol: 1 } });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].name, 'rivet-q-123-1/staging-data-baseline.json');
  assert.equal(calls[0].options.sha256, record.dataProvenance.baseline.sha256);
  record.dataProvenance.baseline.file = '../foreign';
  await assert.rejects(readRetainedRecoveryProvenance(record, evidence));
  assert.equal(calls.length, 1);
});

test('the CLI inspection path selects original baseline evidence without a legacy-bootstrap lookup', async (t) => {
  const f = await failedFixture(t, undefined, undefined, { acknowledged: true });
  const calls = [];
  const result = await inspectRetainedReuse({
    ...f.planning,
    evidence: {
      read: async (name, options) => {
        calls.push(name);
        assert.equal(options.sha256, f.plan.preservation.baselineHash);
        return { bytes: Buffer.from(JSON.stringify(f.input.baseline)) };
      },
    },
    readBootstrap: async () => assert.fail('Acknowledged recovery must preserve its existing origin'),
    inspectInstallation: f.input.inspectInstallation,
    readStores: f.input.readStores,
    readData: f.input.readData,
  });
  assert.deepEqual(result.plan, f.plan);
  assert.deepEqual(result.baseline, f.input.baseline);
  assert.deepEqual(calls, [f.original.record.operation.operationId + '/staging-data-baseline.json']);
});

test('installed observation rejects mixed application images and incomplete Pod inventory', async () => {
  const images = Object.fromEntries(
    ['api', 'web', 'proxy'].map((name) => [name, { repository: name, digest: 'sha256:' + 'a'.repeat(64) }]),
  );
  const roles = {
    backend: ['api', 'backend'],
    execution: ['api', 'api'],
    web: ['web', 'web'],
    proxy: ['proxy', 'proxy'],
    autoscaler: ['api', 'autoscaler'],
  };
  const pods = Object.entries(roles).map(([role, [image, name]]) => ({
    metadata: { uid: role, labels: { 'app.kubernetes.io/component': role } },
    spec: { containers: [{ name, image: images[image].repository + '@' + images[image].digest }] },
  }));
  const gate = {
    cleanupManifest: { images },
    lastVerifiedHelmVersion: 2,
    verifyRetainedInstallation: async () => ({
      release: { production: { manifestDigest: 'sha256:' + 'b'.repeat(64) } },
    }),
    pods: async () => pods,
  };
  assert.equal((await observePreservedInstallation(gate)).version, 2);
  pods[0].spec.containers[0].image = 'foreign';
  await assert.rejects(observePreservedInstallation(gate), /images changed/);
  pods.shift();
  await assert.rejects(observePreservedInstallation(gate), /Incomplete installed/);
});

for (const pending of [undefined, 1])
  test('pending persistence ' + pending + ' cannot admit preservation', async (t) => {
    const f = await failedFixture(t, undefined, undefined, { acknowledged: true });
    f.planning.snapshot = { ...f.snapshot, pendingPersistence: pending };
    assert.throws(() => planRetainedReuse(f.planning), /persistence is pending or unobserved/);
    assert.deepEqual(f.calls, []);
  });

test('pending persistence appearing after review blocks cleanup', async (t) => {
  const f = await failedFixture(t, undefined, undefined, { acknowledged: true });
  f.input.readData = async () => ({ ...f.snapshot, pendingPersistence: 1 });
  await assert.rejects(executeRetainedReuse(f.input), /persistence is pending or unobserved/);
  assert.deepEqual(f.calls, []);
});

test('installed proof permits only the one owned idle revision and exact values', () => {
  const before = { manifestDigest: 'sha256:' + 'a'.repeat(64), version: 2, valuesDigest: 'b'.repeat(64) };
  const idle = { valuesDigest: 'canonical-sha256:' + 'c'.repeat(64) };
  const after = { ...before, version: 3, valuesDigest: 'c'.repeat(64) };
  assertPreservedInstallation(after, before, idle);
  for (const change of [
    { version: 2 },
    { version: 4 },
    { valuesDigest: 'd'.repeat(64) },
    { manifestDigest: 'foreign' },
  ])
    assert.throws(() => assertPreservedInstallation({ ...after, ...change }, before, idle));
  assert.throws(() => assertPreservedInstallation(after, before));
});

for (const fault of ['baseline', 'origin', 'scope'])
  test('new completion refuses changed ' + fault + ' authority even with recomputed public hashes', async (t) => {
    const f = await failedFixture(t, undefined, undefined, { acknowledged: true });
    await executeRetainedReuse(f.input);
    const current = await f.state.application.read();
    const journal = JSON.parse(current.completion.data.record);
    if (fault === 'baseline') journal.reuseCompletion.preservation.baselineHash = '0'.repeat(64);
    if (fault === 'origin')
      journal.reuseCompletion.originProof = { ...journal.reuseCompletion.originProof, evidenceHash: '0'.repeat(64) };
    if (fault === 'scope') journal.reuseCompletion.scope.manifestDigest = 'foreign';
    current.completion.data.record = JSON.stringify(journal);
    current.record.reuseCompletion.completionHash = hash(journal.reuseCompletion);
    assert.throws(() => retainedReuseCompletion(current, f.original.record, f.original.object.metadata.uid));
  });

test('legacy plans also reject known pending persistence and require a fresh observed zero before cleanup', async (t) => {
  const f = await failedFixture(t);
  const pending = { ...f.snapshot, pendingPersistence: 1 };
  assert.throws(() => planRetainedReuse({ ...f.planning, snapshot: pending }), /persistence is pending/);
  for (const value of [undefined, 1]) {
    f.input.readData = async () => ({ ...f.snapshot, pendingPersistence: value });
    await assert.rejects(executeRetainedReuse(f.input), /persistence is pending or unobserved/);
  }
  assert.deepEqual(f.calls, []);
});

test('execution and independent verification read only the exact reviewed snapshot', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'rivet-reuse-snapshot-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const file = path.join(directory, 'snapshot.json');
  const snapshot = { protocol: 1, tables: { workflow_recordings: [{ hash: 'original' }] }, objects: [] };
  const plan = { snapshotHash: hash(snapshot) };
  await fs.writeFile(file, JSON.stringify(snapshot));
  assert.deepEqual(await readRetainedReuseSnapshot(file, plan), snapshot);
  await fs.writeFile(file, JSON.stringify({ ...snapshot, tables: { workflow_recordings: [] } }));
  await assert.rejects(readRetainedReuseSnapshot(file, plan), /snapshot changed/);
});

test('later owned projects do not retroactively invalidate the archived preparation', async (t) => {
  const f = await failedFixture(t, undefined, undefined, { acknowledged: true });
  const input = structuredClone(f.planning);
  input.original.record.fixtureCreations.push({
    kind: 'project',
    requestId: 'later-request',
    receipt: { id: 'later', relativePath: input.original.record.operation.operationId + '/later.rivet-project' },
  });
  input.snapshot.tables.workflows.push({
    hash: 'f'.repeat(64),
    workflow_id: 'later',
    current_draft_revision_id: 'later-revision',
    objects: [],
  });
  input.snapshot.tables.workflow_revisions.push({
    hash: '1'.repeat(64),
    workflow_id: 'later',
    revision_id: 'later-revision',
    treeNeedsBackfill: false,
    objects: [],
  });
  assert.equal(input.baseline.tables.workflows.length, 1);
  assert.equal(planRetainedReuse(input).fixtureProjects.length, 2);
  input.snapshot.tables.workflows.pop();
  assert.throws(() => planRetainedReuse(input), /Project inventory is incomplete/);
});

test('completed historical retention is reviewed once, then recovery preserves the remaining data through resumption', async (t) => {
  const f = await failedFixture(t, 'application', undefined, { acknowledged: true, expired: true, settled: true });
  assert.deepEqual(
    f.plan.preservation.retention,
    ['baseline', 'settled'].map((archive) => ({
      archive,
      recordings: 1,
      projectSnapshots: 0,
      evidenceUpdates: 1,
      legacyEvidenceUpdates: 0,
    })),
  );
  const originalHash = hash(f.original.record);
  await assert.rejects(executeRetainedReuse(f.input), /lost application/);
  assert.equal((await executeRetainedReuse(f.input)).outcome, 'reusable');
  assert.equal(hash((await f.state.read()).record), originalHash);
  const next = f.make('rivet-q-124-1');
  next.operation.recovery = { contract: 'actor-loss-recovery-v1' };
  const inherited = await next.application.matchingPredecessor(await f.state.application.read());
  assert.equal(inherited.retainedDataHistory.rows.workflow_recordings?.length ?? 0, 0);
  assert.equal(inherited.retainedDataHistory.rows.workflow_run_evidence.length, 1);
});

test('metadata expiry after review survives planned history admission, resumption and next ownership', async (t) => {
  const f = await failedFixture(t, 'application', undefined, { acknowledged: true, metadataOnly: true });
  const reviewed = JSON.stringify(f.input.beforeSnapshot),
    planHash = hash(f.plan);
  const read = f.input.readData;
  f.input.readData = async () => {
    const snapshot = await read();
    snapshot.tables.workflow_run_evidence = [];
    return snapshot;
  };
  await assert.rejects(executeRetainedReuse(f.input), /lost application/);
  assert.equal((await executeRetainedReuse(f.input)).outcome, 'reusable');
  const next = f.make('rivet-q-124-1');
  next.operation.recovery = { contract: 'actor-loss-recovery-v1' };
  const inherited = await next.application.matchingPredecessor(await f.state.application.read());
  assert.equal(inherited.retainedDataHistory.rows.workflow_run_evidence.length, 1);
  assert.equal(JSON.stringify(f.input.beforeSnapshot), reviewed);
  assert.equal(hash(f.plan), planHash);
});

test('old evidence hashes expose their comparison limit without rewriting archived evidence', async (t) => {
  const f = await failedFixture(t, undefined, undefined, { acknowledged: true, expired: true });
  const before = structuredClone(f.input.baseline);
  delete before.tables.workflow_run_evidence[0].retentionHash;
  const bytes = JSON.stringify(before);
  const result = assertPreserved(before, f.snapshot, { allowCompletedRetention: true });
  assert.equal(result.legacyEvidenceUpdates, 1);
  assert.equal(JSON.stringify(before), bytes);
  assert.throws(() => assertPreserved(before, f.snapshot), /Preserved workflow_recordings/);
});

for (const fault of [
  'no-receipt',
  'foreign-receipt',
  'pending',
  'blocked',
  'manual-deletion',
  'undated-receipt',
  'changed-survivor',
  'missing-evidence',
  'changed-evidence-content',
  'wrong-evidence-owner',
  'incomplete-evidence-deletion',
  'changed-shared-object',
  'missing-needed-object',
  'unchanged-available-evidence',
  'recording-object-reappeared',
  'partial-artifact-cleanup',
  'only-shared-object-retired',
  'receipt-already-completed',
  'duplicate-receipt',
  'missing-outbox-baseline',
  'only-catalog-reference',
  'unknown-previous-receipt-state',
])
  test('historical retention never admits ' + fault, async (t) => {
    const f = await failedFixture(t, undefined, undefined, { acknowledged: true, expired: true });
    const before = structuredClone(f.input.baseline),
      after = structuredClone(f.snapshot);
    const receipt = after.tables.managed_object_deletion_outbox[0];
    if (fault === 'no-receipt') after.tables.managed_object_deletion_outbox = [];
    if (fault === 'foreign-receipt') receipt.objects = ['unrelated'];
    if (['pending', 'blocked'].includes(fault)) receipt.status = fault;
    if (fault === 'manual-deletion') receipt.domain = 'workflow-recording-deletion';
    if (fault === 'undated-receipt') delete receipt.completed_at;
    if (fault === 'changed-survivor')
      after.tables.workflow_recordings = [{ ...before.tables.workflow_recordings[0], hash: 'f'.repeat(64) }];
    if (fault === 'missing-evidence') after.tables.workflow_run_evidence = [];
    if (fault === 'changed-evidence-content') after.tables.workflow_run_evidence[0].retentionHash = 'f'.repeat(64);
    if (fault === 'wrong-evidence-owner') after.tables.workflow_run_evidence[0].workflow_id = 'foreign';
    if (fault === 'incomplete-evidence-deletion') after.tables.workflow_run_evidence[0].retentionDeleted = false;
    if (fault === 'changed-shared-object') {
      before.tables.workflow_recordings[0].objects.push('project.json');
      after.objects.find((o) => o.key === 'project.json').etag = 'changed';
    }
    if (fault === 'missing-needed-object') {
      const shared = { hash: 'f'.repeat(64), objects: [...before.tables.workflow_recordings[0].objects] };
      before.tables.web_app_action_runs = [shared];
      after.tables.web_app_action_runs = [shared];
    }
    if (fault === 'unchanged-available-evidence')
      after.tables.workflow_run_evidence = structuredClone(before.tables.workflow_run_evidence);
    if (fault === 'recording-object-reappeared') after.objects.push(structuredClone(before.objects[1]));
    if (fault === 'receipt-already-completed')
      before.tables.managed_object_deletion_outbox = [structuredClone(receipt)];
    if (fault === 'unknown-previous-receipt-state') {
      before.tables.managed_object_deletion_outbox = [structuredClone(receipt)];
      delete before.tables.managed_object_deletion_outbox[0].status;
    }
    if (fault === 'duplicate-receipt') after.tables.managed_object_deletion_outbox.push(structuredClone(receipt));
    if (fault === 'missing-outbox-baseline') delete before.tables.managed_object_deletion_outbox;
    if (['partial-artifact-cleanup', 'only-shared-object-retired', 'only-catalog-reference'].includes(fault)) {
      const auxiliary = before.tables.workflow_recordings[0].objects[0].replace(
        'recording.rivet-recording',
        'replay.rivet-data',
      );
      before.tables.workflow_recordings[0].objects.push(auxiliary);
      before.objects.push({ key: auxiliary, etag: 'replay', size: 1 });
      if (fault === 'partial-artifact-cleanup' || fault === 'only-catalog-reference') {
        after.objects.push({ key: auxiliary, etag: 'replay', size: 1 });
        after.tables.managed_object_deletion_outbox.push({ ...receipt, objects: [auxiliary], status: 'pending' });
        if (fault === 'only-catalog-reference') after.tables.workflow_revisions[0].objects.push(auxiliary);
      } else {
        receipt.objects = [auxiliary];
        after.objects.push(structuredClone(before.objects[1]));
      }
    }
    assert.throws(() => assertPreserved(before, after, { allowCompletedRetention: true }), /Preserved/);
  });

test('a newly completed retention receipt does not depend on the operator and database clocks matching', async (t) => {
  const f = await failedFixture(t, undefined, undefined, { acknowledged: true, expired: true });
  const before = structuredClone(f.input.baseline),
    after = structuredClone(f.snapshot);
  before.tables.managed_object_deletion_outbox = [];
  for (const completed of ['2026-12-09T23:00:00.000Z', '2026-12-11T23:00:00.000Z']) {
    after.tables.managed_object_deletion_outbox[0].completed_at = completed;
    assert.equal(assertPreserved(before, after, { allowCompletedRetention: true }).recordings, 1);
  }
  before.tables.managed_object_deletion_outbox = [
    { ...after.tables.managed_object_deletion_outbox[0], status: 'pending', completed_at: null },
  ];
  assert.equal(assertPreserved(before, after, { allowCompletedRetention: true }).recordings, 1);
});

for (const shared of [true, false])
  test(
    'retention accepts a replay snapshot only when it is ' + (shared ? 'still used' : 'fully retired'),
    async (t) => {
      const f = await failedFixture(t, undefined, undefined, { acknowledged: true, expired: true });
      const before = structuredClone(f.input.baseline),
        after = structuredClone(f.snapshot);
      const owner = before.tables.workflow_recordings[0].workflow_id;
      const key = `workflows/${owner}/recording-project-snapshots/33333333-3333-4333-8333-333333333333/replay.rivet-project.artifact-v1.${'a'.repeat(64)}.1.1.identity`;
      before.tables.workflow_recordings[0].objects.push(key);
      before.tables.workflow_recording_project_snapshots = [
        { hash: 'f'.repeat(64), identity: 'e'.repeat(64), workflow_id: owner, objects: [key] },
      ];
      before.objects.push({ key, etag: 'shared', size: 1 });
      if (shared) {
        after.tables.workflow_recording_project_snapshots = structuredClone(
          before.tables.workflow_recording_project_snapshots,
        );
        after.tables.workflow_recordings = [
          {
            ...before.tables.workflow_recordings[0],
            recording_id: 'other-recording',
            identity: '1'.repeat(64),
            objects: [key],
          },
        ];
        after.objects.push({ key, etag: 'shared', size: 1 });
      } else {
        after.tables.managed_object_deletion_outbox.push({
          ...after.tables.managed_object_deletion_outbox[0],
          domain: 'workflow-recording-snapshot-retention',
          objects: [key],
        });
      }
      const result = assertPreserved(before, after, { allowCompletedRetention: true });
      assert.equal(result.recordings, 1);
      assert.equal(result.projectSnapshots, shared ? 0 : 1);
      assert.equal(before.tables.workflow_recording_project_snapshots.length, 1);
    },
  );

test('snapshot retention needs its own completed receipt and cannot mask unrelated history loss', async (t) => {
  const f = await failedFixture(t, undefined, undefined, { acknowledged: true, expired: true });
  const before = structuredClone(f.input.baseline),
    after = structuredClone(f.snapshot);
  before.tables.workflow_recording_project_snapshots = [
    { hash: 'f'.repeat(64), identity: 'e'.repeat(64), objects: ['snapshot'] },
  ];
  before.objects.push({ key: 'snapshot', etag: 'snapshot', size: 1 });
  after.tables.managed_object_deletion_outbox.push({
    domain: 'workflow-recording-snapshot-retention',
    status: 'completed',
    completed_at: '2026-12-10T02:00:00.000Z',
    objects: ['snapshot'],
  });
  assert.equal(assertPreserved(before, after, { allowCompletedRetention: true }).projectSnapshots, 1);
  before.tables.workflow_events = [{ hash: 'a'.repeat(64), objects: [] }];
  assert.throws(() => assertPreserved(before, after, { allowCompletedRetention: true }), /Preserved workflow_events/);
});

test('a completed retention receipt after review cannot move the fixed preservation reference', async (t) => {
  const f = await failedFixture(t, undefined, undefined, { acknowledged: true, expired: true });
  assert.throws(
    () =>
      assertRecoverySnapshot(f.snapshot, f.original.record, {
        baseline: f.input.baseline,
        reviewed: f.input.baseline,
      }),
    /Preserved workflow_recordings/,
  );
});

test('a runtime-setting reconciliation is an explicit proposal and never waives missing recordings', async (t) => {
  const f = await failedFixture(t, undefined, undefined, { acknowledged: true });
  const input = structuredClone(f.planning);
  input.baseline.tables.app_settings = [{ hash: 'a'.repeat(64), objects: [] }];
  input.original.record.dataProvenance.baseline.sha256 = provenanceBytesHash(input.baseline);
  input.snapshot.tables.app_settings = [{ hash: 'b'.repeat(64), setting_key: 'runtime limit', objects: [] }];
  const plan = planRetainedReuse(input);
  assert.equal(plan.configurationReview.kind, 'unattributed-runtime-limit-change');
  const approval = { ...f.input.approval };
  assert.throws(() => assertReuseApproval(approval, plan), /Reviewed maintenance plan changed/);
  approval.planHash = hash(plan);
  assertReuseApproval(approval, plan);
  const changedPlan = structuredClone(plan);
  changedPlan.configurationReview.currentRowHash = 'f'.repeat(64);
  assert.throws(() => assertReuseApproval(approval, changedPlan), /Reviewed maintenance plan changed/);
  input.snapshot.tables.workflow_recordings = [];
  assert.throws(() => planRetainedReuse(input), /Preserved workflow_recordings/);
});

for (const fault of ['other-key', 'multiple-settings', 'missing-setting', 'missing-table']) {
  test('configuration review cannot admit ' + fault, async (t) => {
    const f = await failedFixture(t, undefined, undefined, { acknowledged: true });
    const input = structuredClone(f.planning);
    input.baseline.tables.app_settings = [{ hash: 'a'.repeat(64), objects: [] }];
    input.original.record.dataProvenance.baseline.sha256 = provenanceBytesHash(input.baseline);
    input.snapshot.tables.app_settings = [{ hash: 'b'.repeat(64), setting_key: 'runtime limit', objects: [] }];
    if (fault === 'other-key') input.snapshot.tables.app_settings[0].setting_key = 'web app auth';
    if (fault === 'multiple-settings') input.snapshot.tables.app_settings.push({ hash: 'f'.repeat(64), objects: [] });
    if (fault === 'missing-setting') input.snapshot.tables.app_settings = [];
    if (fault === 'missing-table') delete input.snapshot.tables.app_settings;
    assert.throws(() => planRetainedReuse(input), /configuration/);
  });
}

test('recovery admission and independent verification retain the same configuration reference', async (t) => {
  const f = await failedFixture(t, undefined, undefined, { acknowledged: true });
  const reviewed = structuredClone(f.snapshot);
  reviewed.tables.app_settings = [{ hash: 'a'.repeat(64), objects: [] }];
  const current = structuredClone(reviewed);
  assertRecoverySnapshot(current, f.original.record, { reviewed });
  current.tables.app_settings[0].hash = 'b'.repeat(64);
  assert.throws(() => assertRecoverySnapshot(current, f.original.record, { reviewed }), /configuration/);
  assert.throws(() => assertRecoverySnapshot(current, f.original.record, {}), /Reviewed recovery snapshot/);
});

test('verification cannot replace the reviewed sidecar with a fresh self-reference', async (t) => {
  const f = await failedFixture(t, undefined, undefined, { acknowledged: true });
  const file = await writerProofFile(t, f.snapshot);
  const reviewed = await readRetainedReuseSnapshot(file, f.plan);
  const changed = structuredClone(reviewed);
  changed.tables.app_settings = [{ hash: 'f'.repeat(64), objects: [] }];
  await fs.writeFile(file, JSON.stringify(changed));
  await assert.rejects(readRetainedReuseSnapshot(file, f.plan), /Reviewed recovery snapshot changed/);
});

test('preservation diagnostics identify the failed boundary without recording IDs, keys or bodies', async (t) => {
  const f = await failedFixture(t, undefined, undefined, { acknowledged: true });
  const changed = structuredClone(f.snapshot);
  changed.tables.workflow_recordings = [];
  assert.throws(
    () => assertPreserved(f.snapshot, changed),
    (error) => {
      const d = recoveryPreservationDifference(error);
      assert.equal(d.code, 'preserved-rows-changed');
      assert.equal(d.table, 'workflow_recordings');
      assert.equal(d.unmatchedRows, 1);
      assert.doesNotMatch(JSON.stringify(d), /original-run|recording\.json|project\.json/);
      return true;
    },
  );
  changed.tables.workflow_recordings = structuredClone(f.snapshot.tables.workflow_recordings);
  changed.objects = changed.objects.filter((object) => object.key !== 'recording.json');
  assert.throws(
    () => assertPreserved(f.snapshot, changed),
    (error) => {
      const d = recoveryPreservationDifference(error);
      assert.equal(d.code, 'preserved-object-changed');
      assert.match(d.keyHash, /^[a-f0-9]{64}$/);
      assert.doesNotMatch(JSON.stringify(d), /original-run|recording\.json/);
      return true;
    },
  );
});

test('a fixed recovery reference cannot come from a different operation in the same namespace', async (t) => {
  const f = await failedFixture(t, undefined, undefined, { acknowledged: true });
  const reviewed = structuredClone(f.snapshot);
  reviewed.operationId = 'other-operation';
  assert.throws(
    () => assertRecoverySnapshot(f.snapshot, f.original.record, { reviewed }),
    /Reviewed recovery operation/,
  );
});
