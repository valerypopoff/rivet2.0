import assert from 'node:assert/strict';
import { qualificationHash as hash } from './runtime-qualification-execution.mjs';
import { assertStagingHandoffComplete } from './staging-recovery-contract.mjs';
import { assertStagingDataProvenance } from './staging-data-provenance.mjs';
import { retainedDataHistoryFromProof, retainedHistoryTables } from './retained-data-history.mjs';
import { fixtureNamespaceReceiptIds } from './fixture-namespace-receipts.mjs';
import { retainedStagingOriginProof, assertStagingOriginStores } from './staging-bootstrap-origin.mjs';
import { cleanQuarantinedStagingFixtures } from './retained-staging-cleanup.mjs';
import { RETAINED_REUSE, retainedStagingReuseEvidence } from './retained-staging-reuse.mjs';

function assertFailed(original, current) {
  const record = original.record;
  assertStagingHandoffComplete(record);
  assert.equal(record.retainedCleanup?.phase, 'quarantined');
  assert.equal(record.retainedApplication?.uid, current.object.metadata.uid);
  assert.equal(record.creationNonce, current.record.nonce);
  assert.equal(record.namespaceUid, current.record.namespaceUid);
  assert.equal(record.operation.operationId, current.record.lastOperationId);
  assert.equal(current.record.lastReceipt?.operationId, record.operation.operationId);
  assert.equal(current.record.lastReceipt.healthy, false);
  assert.equal(current.record.lastReceipt.dataCleaned, false);
  assert.ok(!current.record.owner, 'An active owner prevents maintenance');
  assert.ok(
    !record.fixtureFolderDelete && !Object.keys(record.fixtureProjectWrites ?? {}).length,
    'Original uncertain fixture writes require their own reconciliation',
  );
}

/** Explicit legacy import, never a retrospective empty-store acknowledgement.
 * Inputs are observed through the same native reader and ownership validator
 * used by normal qualification. Inspection performs no writes. */
export function planRetainedReuse({
  original,
  current,
  bootstrap,
  snapshot,
  stores,
  writerExit,
  lockGeneration,
  toolingSource,
}) {
  assertFailed(original, current);
  assert.equal(current.record.phase, 'quarantined');
  const r = original.record,
    b = JSON.parse(bootstrap.data.record);
  assert.ok(!r.dataProvenance?.baseline, 'Use the acknowledged-baseline recovery path for a completed prepare');
  assert.ok(r.testPhases?.prepare?.state === 'intent', 'Only the observed partial preparation is admitted');
  assert.ok(b.retainedApplication?.bootstrap, 'Original bootstrap identity is required');
  assert.equal(b.namespaceUid, r.namespaceUid);
  assert.equal(b.retainedApplication.uid, r.retainedApplication.uid);
  assert.equal(b.creationNonce, r.creationNonce);
  assert.equal(b.operation.projectNumber, r.operation.projectNumber);
  assert.equal(b.operation.staging.clusterUid, r.operation.staging.clusterUid);
  assert.ok(bootstrap.metadata.uid && !bootstrap.metadata.deletionTimestamp);
  assert.equal(snapshot.operationId, r.operation.operationId);
  assert.equal(snapshot.namespaceUid, r.namespaceUid);
  const revisions = new Map((snapshot.tables.workflow_revisions ?? []).map((row) => [row.revision_id, row]));
  for (const project of snapshot.tables.workflows ?? [])
    assert.equal(
      revisions.get(project.current_draft_revision_id)?.treeNeedsBackfill,
      false,
      'A tree read would backfill legacy statistics; separate preparation is required',
    );
  const proof = assertStagingDataProvenance(snapshot, r, snapshot);
  const history = retainedDataHistoryFromProof(proof, r);
  const namespaceReceiptIds = fixtureNamespaceReceiptIds(r);
  assert.ok(namespaceReceiptIds, 'Partial preparation has incomplete namespace history');
  for (const row of snapshot.tables.workflow_namespace_receipts ?? []) namespaceReceiptIds.push(row.operation_id);
  const allIds = fixtureNamespaceReceiptIds({ fixtureNamespaceReceiptIds: namespaceReceiptIds });
  assert.ok(allIds, 'Live namespace history is incomplete');
  assert.equal(writerExit?.kind, 'absent-on-ready-node');
  assert.deepEqual(writerExit.writer, r.actor);
  assert.deepEqual(writerExit.node, r.actorNode);
  assert.match(lockGeneration, /^[1-9][0-9]*$/);
  const origin = {
    namespaceUid: b.namespaceUid,
    registryUid: bootstrap.metadata.uid,
    operationId: b.operation.operationId,
  };
  const plan = {
    protocol: 1,
    kind: RETAINED_REUSE,
    ...(toolingSource ? { toolingSource } : {}),
    scope: {
      operationId: r.operation.operationId,
      inputHash: r.operation.inputHash,
      registryUid: original.object.metadata.uid,
      originalRecordHash: hash(r),
      applicationUid: current.object.metadata.uid,
      applicationNonce: r.creationNonce,
      namespace: r.namespace,
      namespaceUid: r.namespaceUid,
      release: r.release,
      clusterUid: r.operation.staging.clusterUid,
      projectNumber: r.operation.projectNumber,
      manifestDigest: current.record.manifestDigest,
      lockGeneration,
    },
    applicationBeforeHash: hash(current.record),
    bootstrapRecordHash: hash(b),
    origin,
    stores,
    snapshotHash: hash(snapshot),
    ownershipHash: proof.digest,
    retainedDataHistory: history,
    retainedDataHistorySeal: hash(history),
    namespaceReceiptIds: allIds,
    writerExit,
    fixtureFolder: r.fixtureFolder,
    fixtureProjects: (r.fixtureCreations ?? []).filter((i) => i.kind === 'project').map((i) => i.receipt),
  };
  for (const [key, value] of Object.entries(plan.scope))
    assert.ok(typeof value === 'string' && value, `Missing recovery scope ${key}`);
  // Exercise the real proof shape at planning time, before approval or writes.
  originForPlan(plan, r);
  return plan;
}

function originForPlan(plan, record) {
  const evidence = {
    origin: plan.origin,
    namespaceUid: plan.scope.namespaceUid,
    applicationUid: plan.scope.applicationUid,
    applicationNonce: plan.scope.applicationNonce,
    originalRecordHash: plan.bootstrapRecordHash,
    snapshotHash: plan.snapshotHash,
    ownershipHash: plan.ownershipHash,
    stores: plan.stores,
    planHash: hash(plan),
  };
  const proof = {
    protocol: 1,
    kind: 'reviewed-legacy-import',
    origin: plan.origin,
    applicationUid: plan.scope.applicationUid,
    applicationNonce: plan.scope.applicationNonce,
    evidence,
    evidenceHash: hash(evidence),
  };
  assertStagingOriginStores(proof, plan.stores);
  return retainedStagingOriginProof({ ...record, dataProvenanceOrigin: plan.origin, dataProvenanceOriginProof: proof });
}

export const RETAINED_REUSE_RESUME = 'retained-staging-reuse-tooling-resume-v1';

/** A repaired tool may resume the same plan/journal only through a distinct
 * approval envelope. Old tools reject it because approved is not top-level. */
export function assertReuseApproval(approval, plan, now = Date.now(), toolingSource) {
  assert.equal(plan.kind, RETAINED_REUSE);
  assert.equal(approval.planHash, hash(plan), 'Reviewed maintenance plan changed');
  let window = approval;
  if (approval.kind !== undefined) {
    assert.equal(approval.kind, RETAINED_REUSE_RESUME, 'Unknown maintenance approval kind');
    assert.equal(Object.hasOwn(approval, 'approved'), false, 'Tooling resume requires the versioned approval envelope');
    assert.equal(typeof approval.journalUid, 'string');
    assert.ok(approval.journalUid, 'Reviewed maintenance journal UID is required');
    assert.match(approval.journalRecordHash ?? '', /^[a-f0-9]{64}$/, 'Reviewed journal state is required');
    assert.equal(approval.toolingSource?.clean, true, 'Tooling resume requires clean source');
    assert.match(approval.toolingSource?.sha ?? '', /^[a-f0-9]{40}$/);
    assert.equal(plan.toolingSource?.clean, true, 'Original plan source is required for tooling resume');
    assert.match(plan.toolingSource?.sha ?? '', /^[a-f0-9]{40}$/);
    assert.deepEqual(toolingSource, approval.toolingSource, 'Recovery tooling differs from the resume approval');
    window = approval.authorization;
  } else {
    assert.deepEqual(toolingSource, plan.toolingSource, 'Recovery tooling differs from the reviewed plan');
  }
  assert.equal(window?.approved, true, 'Explicit in-place maintenance approval is required');
  assert.equal(typeof window.startsAt, 'string');
  assert.equal(typeof window.expiresAt, 'string');
  const start = Date.parse(window.startsAt),
    end = Date.parse(window.expiresAt);
  assert.ok(
    start <= now && now < end && end - start <= 20 * 60000,
    'In-place maintenance requires its own bounded twenty-minute approval',
  );
  assert.equal(window.preserveAllRecordings, true);
  assert.equal(window.newDeployment, false);
  return window;
}

function assertPreserved(before, after, history) {
  for (const table of retainedHistoryTables) {
    const live = new Set((after.tables[table] ?? []).map((row) => row.hash));
    for (const row of before.tables[table] ?? [])
      assert.ok(live.has(row.hash), `Preserved ${table} row is missing or changed`);
  }
  const objects = new Map(after.objects.map((o) => [o.key, o]));
  const prior = new Map(before.objects.map((o) => [o.key, o]));
  const preservedKeys = new Set(
    [...retainedHistoryTables].flatMap((table) => (before.tables[table] ?? []).flatMap((row) => row.objects)),
  );
  for (const key of preservedKeys)
    if (prior.has(key)) assert.deepEqual(objects.get(key), prior.get(key), 'Preserved recording/object changed');
}

/** Separate maintenance journal; the failed registry is strictly read-only.
 * Adapters provide the existing cleanup/context/guard primitives. No step can
 * create a fixture, execute a workflow, install a release or delete recordings. */
export async function executeRetainedReuse({
  plan,
  approval,
  journal,
  original,
  application,
  readData,
  readStores,
  assertOriginal,
  assertWriterExit,
  assertLock,
  releaseLock,
  assertLockReleased,
  gate,
  inspectIdle,
  restoreIdle,
  releaseGuards,
  verifyReady,
  beforeSnapshot,
  bootstrap,
  toolingSource,
  inspectOnly = false,
  now = Date.now,
}) {
  assert.equal(typeof inspectIdle, 'function', 'Read-only idle admission is required before cleanup');
  const originalView = await original.read();
  const applicationSnapshot = await application.read();
  assert.equal(hash(originalView.record), plan.scope.originalRecordHash);
  assert.equal(hash(beforeSnapshot), plan.snapshotHash);
  const saved = (await journal.read()).record;
  const checkedPlan = planRetainedReuse({
    original: originalView,
    current: { ...applicationSnapshot, record: saved.applicationBefore ?? applicationSnapshot.record },
    bootstrap,
    snapshot: beforeSnapshot,
    stores: plan.stores,
    writerExit: plan.writerExit,
    lockGeneration: plan.scope.lockGeneration,
    toolingSource: plan.toolingSource,
  });
  assert.deepEqual(checkedPlan, plan, 'Maintenance plan is not the canonical inspected plan');
  const originProof = originForPlan(plan, originalView.record);
  const resume = !inspectOnly && approval.kind === RETAINED_REUSE_RESUME;
  const approvalHash = inspectOnly ? null : hash(approval);
  let resumeRecorded = resume && saved.toolingResumptions?.some((r) => r.approvalHash === approvalHash);
  const assertResume = (progress, uid) => {
    if (!resume) return;
    assert.equal(uid, approval.journalUid, 'Reviewed maintenance journal changed');
    const receipts = (progress.toolingResumptions ?? []).filter((r) => r.approvalHash === approvalHash);
    assert.ok(receipts.length <= 1, 'Conflicting tooling approval receipts');
    const [receipt] = receipts;
    if (resumeRecorded) assert.deepEqual(receipt?.approval, approval, 'Recorded tooling approval changed');
    else
      assert.equal(hash(progress), approval.journalRecordHash, 'Reviewed journal state changed before tooling resume');
  };
  const guard = async () => {
    if (!inspectOnly) assertReuseApproval(approval, plan, now(), toolingSource);
    await assertOriginal();
    const latest = await original.read();
    assert.equal(latest.object.metadata.uid, plan.scope.registryUid);
    assert.equal(hash(latest.record), plan.scope.originalRecordHash, 'Failed operation is immutable');
    const current = await application.read();
    assertFailed(latest, current);
    assert.equal(current.object.metadata.uid, plan.scope.applicationUid);
    const journalView = await journal.read();
    const progress = journalView.record;
    assertResume(progress, journalView.object.metadata.uid);
    if (progress.applicationWriteIssued) {
      const expected = {
        ...structuredClone(progress.applicationBefore),
        protocol: 2,
        phase: 'idle',
        reuseCompletion: progress.applicationTarget,
      };
      assert.ok(
        hash(current.record) === plan.applicationBeforeHash || hash(current.record) === hash(expected),
        'Retained application changed during maintenance',
      );
    } else assert.equal(hash(current.record), plan.applicationBeforeHash);
    await assertWriterExit(plan.writerExit);
    assertStagingOriginStores(originProof, await readStores());
    if (progress.lockReleaseIssued) await assertLockReleased();
    else await assertLock(plan.scope.lockGeneration);
  };
  await guard();
  const journalIdentity = (await journal.read()).object.metadata.uid;
  const change = async (fn) => {
    await guard();
    return journal.change(fn);
  };
  const view = () => ({
    ...structuredClone(originalView.record),
    ...(cached ?? {}),
    operation: originalView.record.operation,
    retainedApplication: originalView.record.retainedApplication,
    creationNonce: originalView.record.creationNonce,
    namespaceUid: plan.scope.namespaceUid,
    phase: 'settled',
    closed: true,
    acceptedWorkSettled: true,
    cleanupOwner: { kind: 'maintenance-journal', uid: journalIdentity },
    dataProvenanceOrigin: plan.origin,
    dataProvenanceOriginProof: originProof,
  });
  let cached = (await journal.read()).record;
  const maintenanceState = {
    ...original,
    operation: original.operation,
    settings: original.settings,
    read: async () => {
      const value = await journal.read();
      cached = value.record;
      return { object: value.object, record: view() };
    },
    change: async (fn) =>
      change(async (record) => {
        cached = record;
        const projected = view();
        await fn(projected);
        for (const key of [
          'fixtureProjectWrites',
          'fixtureFolderDelete',
          'executionProfileTransitions',
          'storeDisruptionGuards',
        ])
          if (projected[key] !== undefined) record[key] = projected[key];
      }),
    namespace: () => original.namespace(),
    application: {
      owned: async () => {
        await guard();
        return application.read();
      },
    },
    cluster: () => original.cluster(),
  };
  await gate.bindMaintenanceState?.(maintenanceState, guard);
  await inspectIdle(maintenanceState);
  const admittedSnapshot = await readData(cached.historyAcknowledged ? maintenanceState : original);
  assertStagingDataProvenance(
    admittedSnapshot,
    cached.historyAcknowledged ? view() : originalView.record,
    beforeSnapshot,
  );
  assertPreserved(beforeSnapshot, admittedSnapshot, plan.retainedDataHistory);
  await guard();
  if (inspectOnly) {
    const admitted = await journal.read();
    return {
      outcome: 'admitted',
      qualificationPassed: false,
      toolingSource,
      planHash: hash(plan),
      journalUid: admitted.object.metadata.uid,
      journalRecordHash: hash(admitted.record),
    };
  }
  if (resume && !resumeRecorded) {
    await journal.change((r) => {
      assert.equal(hash(r), approval.journalRecordHash, 'Reviewed journal state changed before tooling resume');
      r.toolingResumptions ??= [];
      r.toolingResumptions.push({ approvalHash, approval });
    });
    resumeRecorded = true;
  }
  if (!cached.historyAcknowledged) {
    const snapshot = await readData(original);
    const liveProof = assertStagingDataProvenance(snapshot, originalView.record, beforeSnapshot);
    assert.deepEqual(liveProof.retained.rows, plan.retainedDataHistory.rows, 'Retained records changed after review');
    assert.ok(
      liveProof.retained.objects.every((key) => plan.retainedDataHistory.objects.includes(key)),
      'New objects appeared after the reviewed inventory',
    );
    assertPreserved(beforeSnapshot, snapshot, plan.retainedDataHistory);
    await change((r) => {
      r.retainedDataHistory = plan.retainedDataHistory;
      r.retainedDataHistorySeal = plan.retainedDataHistorySeal;
      r.fixtureFolder = plan.fixtureFolder;
      r.fixtureProjects = plan.fixtureProjects;
      r.historyAcknowledged = true;
    });
  }
  cached = (await journal.read()).record;
  if (!cached.fixturesRemoved) {
    await cleanQuarantinedStagingFixtures({
      state: maintenanceState,
      gate,
      failed: originalView.record,
      retained: (await application.read()).record,
      assertFenced: guard,
    });
    await change((r) => {
      r.fixturesRemoved = true;
    });
  }
  cached = (await journal.read()).record;
  if (!cached.idleRestored) {
    await restoreIdle(maintenanceState);
    await change((r) => {
      r.idleRestored = true;
    });
  }
  cached = (await journal.read()).record;
  if (!cached.guardsReleased) {
    await releaseGuards(maintenanceState);
    await change((r) => {
      r.guardsReleased = true;
    });
  }
  // Read-back is repeated after interruptions; previously dispatched mutations
  // are reconciled by their original helpers, never replayed by this driver.
  await verifyReady(maintenanceState);
  const snapshot = await readData(maintenanceState);
  assertStagingDataProvenance(snapshot, view(), beforeSnapshot);
  assertPreserved(beforeSnapshot, snapshot, plan.retainedDataHistory);
  let progress = await journal.read();
  if (!progress.record.reuseCompletion)
    await change((r) => {
      r.reuseCompletion = {
        protocol: 1,
        kind: RETAINED_REUSE,
        scope: plan.scope,
        qualificationPassed: false,
        originProof,
        namespaceReceiptIds: fixtureNamespaceReceiptIds({
          ...view(),
          inheritedNamespaceReceiptIds: plan.namespaceReceiptIds,
        }),
        retainedDataHistory: plan.retainedDataHistory,
        retainedDataHistorySeal: plan.retainedDataHistorySeal,
        readiness: {
          fixturesAbsent: true,
          profile: 'idle',
          originalWriterStopped: true,
          guardsReleased: true,
          lockReleased: true,
        },
        postCleanupHash: hash(snapshot),
        completedAt: new Date(now()).toISOString(),
      };
    });
  progress = await journal.read();
  const reference = {
    journalName: progress.object.metadata.name,
    journalUid: progress.object.metadata.uid,
    registryUid: plan.scope.registryUid,
    planHash: hash(plan),
    completionHash: hash(progress.record.reuseCompletion),
  };
  if (!progress.record.applicationWriteIssued)
    await change((r) => {
      r.applicationBefore = applicationSnapshot.record;
      r.applicationTarget = reference;
      r.applicationWriteIssued = true;
    });
  // Only the first invocation may send this CAS. A lost response is observed.
  progress = await journal.read();
  const current = await application.read();
  if (!current.record.reuseCompletion && !progress.record.applicationWriteSent) {
    await change((r) => {
      r.applicationWriteSent = true;
    });
    await application.change((r) => {
      r.protocol = 2;
      r.phase = 'idle';
      r.reuseCompletion = reference;
    }, current.object);
  }
  const confirmed = await application.read();
  assert.deepEqual(confirmed.record.reuseCompletion, reference, 'Recovery finish is uncertain; observe without replay');
  await guard();
  progress = await journal.read();
  if (!progress.record.lockReleaseIssued) {
    await change((r) => {
      r.lockReleaseIssued = true;
    });
    await releaseLock(plan.scope.lockGeneration);
  }
  await assertLockReleased();
  await journal.change((r) => {
    r.lockReleased = true;
    r.phase = 'complete';
  });
  const completed = await application.read();
  retainedStagingReuseEvidence(originalView.object, completed, { requireProvenance: true });
  return { kind: RETAINED_REUSE, outcome: 'reusable', qualificationPassed: false, completion: reference };
}
