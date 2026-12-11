import assert from 'node:assert/strict';
import { qualificationHash as hash } from './runtime-qualification-execution.mjs';
import { assertStagingHandoffComplete } from './staging-recovery-contract.mjs';
import {
  assertStagingDataOwnership,
  assertStagingConfiguration,
  assertStagingProvenanceArchive,
  stagingConfiguration,
  provenanceBytesHash,
} from './staging-data-provenance.mjs';
import { retainedDataHistoryFromProof, retainedHistoryTables } from './retained-data-history.mjs';
import { fixtureNamespaceReceiptIds } from './fixture-namespace-receipts.mjs';
import { retainedStagingOriginProof, assertStagingOriginStores } from './staging-bootstrap-origin.mjs';
import { cleanQuarantinedStagingFixtures } from './retained-staging-cleanup.mjs';
import { RETAINED_REUSE, retainedStagingReuseEvidence } from './retained-staging-reuse.mjs';
import { stagingArtifactIdentity } from './staging-object-ownership.mjs';
import { assertStagingWriterExitProof } from './staging-actor-observation.mjs';

function assertFailed(original, current) {
  const record = original.record;
  assertStagingHandoffComplete(record);
  assert.ok(record.closed && record.cleanupVerified && record.acceptedWorkSettled && record.phase === 'cleaned');
  assert.ok(
    record.workers?.length && record.workers.every((w) => w.closed) && record.processes?.length === 0,
    'Original workers and accepted work must be settled before preservation planning',
  );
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

/** An inventory is preservation evidence, not a claim that every background writer stopped. */
export function assertRecoveryProvenance(record, baseline, settled, snapshot, registryUid) {
  assert.equal(snapshot.pendingPersistence, 0, 'Recording persistence is pending or unobserved');
  const retention = [];
  for (const [phase, value] of [
    ['baseline', baseline],
    ['settled', settled],
  ]) {
    const ref = record.dataProvenance?.[phase];
    if (!ref) {
      assert.equal(value, undefined, 'Unexpected original provenance');
      continue;
    }
    assertStagingProvenanceArchive(value, record, phase, registryUid);
    const changes = assertPreserved(value, snapshot, { allowCompletedRetention: true });
    if (changes) retention.push({ archive: phase, ...changes });
  }
  return retention;
}

/** Only the previously observed single runtime-setting discrepancy can be proposed
 * for explicit review. A proposal is not permission to execute or a write receipt. */
function configurationReview(baseline, snapshot) {
  try {
    assertStagingConfiguration(snapshot, baseline);
    return undefined;
  } catch (error) {
    const before = new Map(stagingConfiguration(baseline)),
      after = new Map(stagingConfiguration(snapshot));
    const others = (map) => [...map].filter(([name]) => name !== 'app_settings');
    if (JSON.stringify(others(before)) !== JSON.stringify(others(after))) throw error;
    const oldRows = before.get('app_settings'),
      newRows = after.get('app_settings');
    if (!oldRows || !newRows || oldRows.length !== newRows.length) throw error;
    const removed = oldRows.filter((hash) => !newRows.includes(hash));
    const added = newRows.filter((hash) => !oldRows.includes(hash));
    if (removed.length !== 1 || added.length !== 1) throw error;
    const changed = snapshot.tables.app_settings.find((row) => row.hash === added[0]);
    const previous = baseline.tables.app_settings.find((row) => row.hash === removed[0]);
    if (
      changed?.setting_key !== 'runtime limit' ||
      (previous?.setting_key !== undefined && previous.setting_key !== 'runtime limit')
    )
      throw error;
    return {
      kind: 'unattributed-runtime-limit-change',
      settingKey: 'runtime limit',
      previousRowHash: removed[0],
      currentRowHash: added[0],
    };
  }
}

/** One fresh observation, one ownership proof. The reviewed reference never moves. */
export function assertRecoverySnapshot(snapshot, record, { baseline, reviewed }) {
  assert.ok(reviewed, 'Reviewed recovery snapshot is required');
  assert.equal(reviewed.operationId, record.operation.operationId, 'Reviewed recovery operation changed');
  assertStagingConfiguration(snapshot, reviewed);
  const proof = assertStagingDataOwnership(snapshot, record, baseline ?? reviewed);
  const preservation = assertPreserved(reviewed, snapshot);
  return preservation ? { ...proof, preservation } : proof;
}

export function assertPreservedInstallation(observed, expected, idle) {
  assert.equal(observed?.manifestDigest, expected.manifestDigest, 'Installed predecessor changed');
  assert.ok(Number.isSafeInteger(observed.version) && observed.version > 0, 'Installed revision is unconfirmed');
  assert.match(observed.valuesDigest ?? '', /^[a-f0-9]{64}$/);
  if (expected.version !== undefined) {
    if (idle) {
      assert.equal('canonical-sha256:' + observed.valuesDigest, idle.valuesDigest, 'Idle values changed');
      assert.equal(observed.version, expected.version + 1, 'Unexpected idle Helm revision');
    } else assert.deepEqual(observed, expected, 'Installed predecessor changed after review');
  }
}

/** One preservation planner; legacy import never invents an empty-store acknowledgement.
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
  baseline,
  settled,
  installation,
}) {
  assertFailed(original, current);
  assert.equal(current.record.phase, 'quarantined');
  const r = original.record;
  const acknowledged = r.dataProvenance?.baseline !== undefined;
  if (snapshot.pendingPersistence !== undefined)
    assert.equal(snapshot.pendingPersistence, 0, 'Recording persistence is pending or unobserved');
  let b, originProof, review, retention;
  if (acknowledged) {
    assert.equal(r.testPhases?.prepare?.state, 'acknowledged', 'Baseline lacks an acknowledged preparation');
    assert.equal(
      r.testPhases?.upgrade?.state,
      'intent',
      'Only a failed pre-install upgrade can use preservation recovery',
    );
    assert.ok(r.workers.some((w) => w.phase === 'upgrade' && w.failed && w.closed));
    assert.ok(!r.retainedApplication.bootstrap, 'Fresh installation requires its own recovery');
    assert.ok(!(r.helmWrites ?? []).length, 'An application Helm write requires separate reconciliation');
    retention = assertRecoveryProvenance(r, baseline, settled, snapshot, original.object.metadata.uid);
    review = configurationReview(baseline, snapshot);
    originProof = retainedStagingOriginProof(r);
    assertStagingOriginStores(originProof, stores);
    assertPreservedInstallation(installation, {
      manifestDigest: current.record.manifestDigest,
    });
    assert.equal(
      installation.manifestDigest,
      r.retainedCleanup.manifestDigest ?? r.operation.predecessorManifestDigest,
      'Preservation recovery requires the unchanged predecessor',
    );
  } else {
    assert.equal(baseline, undefined, 'An unacknowledged baseline cannot confer recovery authority');
    assert.equal(settled, undefined);
    assert.equal(installation, undefined);
    assert.ok(r.testPhases?.prepare?.state === 'intent', 'Only the observed partial preparation is admitted');
    assert.ok(
      bootstrap?.metadata.uid && !bootstrap.metadata.deletionTimestamp,
      'Original bootstrap identity is required',
    );
    b = JSON.parse(bootstrap.data.record);
    assert.ok(b.retainedApplication?.bootstrap, 'Original bootstrap identity is required');
    assert.equal(b.namespaceUid, r.namespaceUid);
    assert.equal(b.retainedApplication.uid, r.retainedApplication.uid);
    assert.equal(b.creationNonce, r.creationNonce);
    assert.equal(b.operation.projectNumber, r.operation.projectNumber);
    assert.equal(b.operation.staging.clusterUid, r.operation.staging.clusterUid);
  }
  assert.equal(snapshot.operationId, r.operation.operationId);
  assert.equal(snapshot.namespaceUid, r.namespaceUid);
  const revisions = new Map((snapshot.tables.workflow_revisions ?? []).map((row) => [row.revision_id, row]));
  for (const project of snapshot.tables.workflows ?? [])
    assert.equal(
      revisions.get(project.current_draft_revision_id)?.treeNeedsBackfill,
      false,
      'A tree read would backfill legacy statistics; separate preparation is required',
    );
  const proof = assertStagingDataOwnership(snapshot, r, baseline ?? snapshot);
  const history = retainedDataHistoryFromProof(proof, r);
  const namespaceReceiptIds = fixtureNamespaceReceiptIds(r);
  assert.ok(namespaceReceiptIds, 'Partial preparation has incomplete namespace history');
  for (const row of snapshot.tables.workflow_namespace_receipts ?? []) namespaceReceiptIds.push(row.operation_id);
  const allIds = fixtureNamespaceReceiptIds({ fixtureNamespaceReceiptIds: namespaceReceiptIds });
  assert.ok(allIds, 'Live namespace history is incomplete');
  assertStagingWriterExitProof(writerExit, r.actor, r.actorNode);
  assert.match(lockGeneration, /^[1-9][0-9]*$/);
  const origin = originProof?.origin ?? {
    namespaceUid: b.namespaceUid,
    registryUid: bootstrap.metadata.uid,
    operationId: b.operation.operationId,
  };
  const plan = {
    protocol: acknowledged ? 2 : 1,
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
    ...(review ? { configurationReview: review } : {}),
    ...(acknowledged
      ? {
          preservation: {
            baselineHash: provenanceBytesHash(baseline),
            settledHash: settled ? provenanceBytesHash(settled) : null,
            originProof,
            installation,
            ...(retention.length ? { retention } : {}),
          },
        }
      : { bootstrapRecordHash: hash(b) }),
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

/** Existing lineage is immutable; current maintenance authority lives in the plan/journal. */
function originForPlan(plan, record) {
  if (plan.protocol === 2) {
    const proof = retainedStagingOriginProof(record);
    assert.deepEqual(plan.preservation.originProof, proof, 'Recovery changed the acknowledged data origin');
    assert.deepEqual(plan.origin, proof.origin);
    return proof;
  }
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
  // The existing planHash covers configurationReview and the fixed snapshot.
  return window;
}

const preservationDifferences = new WeakMap();
export const recoveryPreservationDifference = (error) => preservationDifferences.get(error);
function preservationFailure(message, difference) {
  const error = new assert.AssertionError({ message });
  preservationDifferences.set(error, { protocol: 1, ...difference });
  throw error;
}

function reconcileHistoricalRetention(before, after, objects) {
  const result = {
    rows: new Set(),
    objects: new Set(),
    changes: { recordings: 0, projectSnapshots: 0, evidenceUpdates: 0, legacyEvidenceUpdates: 0 },
  };
  const oldOutbox = before.tables.managed_object_deletion_outbox,
    newOutbox = after.tables.managed_object_deletion_outbox;
  if (!Array.isArray(oldOutbox) || !Array.isArray(newOutbox)) return result;
  const index = (rows, keyOf) => {
    const map = new Map(rows.map((row) => [keyOf(row), row]));
    assert.ok(!map.has(undefined) && map.size === rows.length, 'Preserved inventory has ambiguous identities');
    return map;
  };
  const receiptKey = (row) => (row.objects?.length === 1 ? row.objects[0] : undefined);
  const previousReceipts = index(oldOutbox, receiptKey),
    receipts = index(newOutbox, receiptKey);
  const completed = (key, domain) => {
    const previous = previousReceipts.get(key),
      receipt = receipts.get(key);
    // A durable queue transition establishes ordering without comparing clocks
    // from the database, actor and operator. Never reuse an old completion.
    return (
      (!previous || ['pending', 'blocked'].includes(previous.status)) &&
      receipt?.status === 'completed' &&
      receipt.domain === domain &&
      typeof receipt.completed_at === 'string' &&
      Number.isFinite(Date.parse(receipt.completed_at))
    );
  };
  const recordingDomain = 'workflow-recording-retention',
    snapshotDomain = 'workflow-recording-snapshot-retention';
  const currentRecordings = index(after.tables.workflow_recordings ?? [], (row) => row.recording_id);
  const recordingIdentities = new Set([...currentRecordings.values()].map((row) => row.identity));
  const oldEvidence = index(before.tables.workflow_run_evidence ?? [], (row) => row.run_id);
  const currentEvidence = index(after.tables.workflow_run_evidence ?? [], (row) => row.run_id);
  // Only retained consumers survive recovery. Catalog references are removed
  // by fixture cleanup; a snapshot's own registry entry is not a consumer.
  const references = new Set(
    Object.entries(after.tables)
      .filter(([table]) => retainedHistoryTables.has(table) && table !== 'workflow_recording_project_snapshots')
      .flatMap(([, rows]) => rows.flatMap((row) => row.objects)),
  );
  const artifact = (key) => stagingArtifactIdentity(key, before.storagePrefix ?? 'workflows/');
  const retired = (key) =>
    completed(key, recordingDomain) ||
    (artifact(key)?.collection === 'recording-project-snapshots' && completed(key, snapshotDomain));
  const settled = (key) => (objects.has(key) ? references.has(key) : !references.has(key) && retired(key));

  for (const row of before.tables.workflow_recordings ?? []) {
    if (!row.identity || currentRecordings.has(row.recording_id) || recordingIdentities.has(row.identity)) continue;
    const primary = row.objects.filter(
      (key) =>
        artifact(key)?.project === row.workflow_id &&
        artifact(key)?.collection === 'recordings' &&
        key.slice(key.lastIndexOf('/') + 1).startsWith('recording.'),
    );
    if (
      primary.length !== 1 ||
      objects.has(primary[0]) ||
      !completed(primary[0], recordingDomain) ||
      !row.objects.every(settled)
    )
      continue;
    const old = oldEvidence.get(row.recording_id),
      current = currentEvidence.get(row.recording_id);
    if (old || current) {
      if (
        !current ||
        current.workflow_id !== row.workflow_id ||
        current.retentionDeleted !== true ||
        !/^[a-f0-9]{64}$/.test(current.retentionHash ?? '') ||
        (old &&
          (old.workflow_id !== row.workflow_id ||
            old.identity !== current.identity ||
            (old.retentionHash !== undefined && old.retentionHash !== current.retentionHash)))
      )
        continue;
      if (old && old.hash !== current.hash) {
        result.rows.add(old);
        result.changes.evidenceUpdates++;
        // Original archives remain immutable; expose their comparison limit.
        if (old.retentionHash === undefined) result.changes.legacyEvidenceUpdates++;
      }
    }
    result.rows.add(row);
    row.objects.filter((key) => !objects.has(key)).forEach((key) => result.objects.add(key));
    result.changes.recordings++;
  }
  const snapshots = new Set((after.tables.workflow_recording_project_snapshots ?? []).map((row) => row.identity));
  for (const row of before.tables.workflow_recording_project_snapshots ?? []) {
    const [key] = row.objects;
    if (
      !row.identity ||
      snapshots.has(row.identity) ||
      row.objects.length !== 1 ||
      objects.has(key) ||
      references.has(key) ||
      !completed(key, snapshotDomain)
    )
      continue;
    result.rows.add(row);
    result.objects.add(key);
    result.changes.projectSnapshots++;
  }
  return result;
}

// Old snapshots need no new fields. An absent metadata mirror is harmless only
// when its exact recording survives. Missing identities cannot prove that case.
function preservationIndex(rows, key) {
  const result = new Map();
  let complete = true;
  for (const row of rows) {
    const id = row[key];
    if (typeof id !== 'string' || !id) {
      complete = false;
      continue;
    }
    assert.ok(!result.has(id), 'Preserved inventory has ambiguous identities');
    result.set(id, row);
  }
  return complete ? result : null;
}

/** Only historical inspection reconciles recording deletion. Every caller can
 * recognize an expired metadata mirror; recording rows and objects stay strict. */
export function assertPreserved(before, after, { allowCompletedRetention = false } = {}) {
  assert.equal(after.pendingPersistence, 0, 'Recording persistence is pending or unobserved');
  const objects = new Map(after.objects.map((o) => [o.key, o]));
  assert.equal(objects.size, after.objects.length, 'Preserved object inventory has duplicates');
  const retention = allowCompletedRetention ? reconcileHistoricalRetention(before, after, objects) : null;
  const evidenceRows = after.tables.workflow_run_evidence;
  const evidence = Array.isArray(evidenceRows) ? preservationIndex(evidenceRows, 'run_id') : null;
  preservationIndex(before.tables.workflow_run_evidence ?? [], 'run_id');
  const previousRecordings = preservationIndex(before.tables.workflow_recordings ?? [], 'recording_id');
  const currentRecordings = preservationIndex(after.tables.workflow_recordings ?? [], 'recording_id');
  let absentEvidenceRows = 0;
  const preservedMirror = (row) => {
    if (before.pendingPersistence !== 0 || !evidence || evidence.has(row.run_id) || row.objects.length) return false;
    const previous = previousRecordings?.get(row.run_id),
      current = currentRecordings?.get(row.run_id);
    if (!previous || !current || previous.workflow_id !== row.workflow_id || current.workflow_id !== row.workflow_id)
      return false;
    if (!/^[a-f0-9]{64}$/.test(previous.hash ?? '') || previous.hash !== current.hash || !previous.objects?.length)
      return false;
    absentEvidenceRows++;
    return true;
  };
  const requiredObjects = new Set();
  for (const table of retainedHistoryTables) {
    const previous = before.tables[table] ?? [],
      current = after.tables[table] ?? [];
    const live = new Set(current.map((row) => row.hash));
    const unmatched = previous.filter(
      (row) =>
        !live.has(row.hash) &&
        !retention?.rows.has(row) &&
        !(table === 'workflow_run_evidence' && preservedMirror(row)),
    );
    for (const row of previous) if (!retention?.rows.has(row)) row.objects.forEach((key) => requiredObjects.add(key));
    if (unmatched.length)
      preservationFailure('Preserved ' + table + ' row is missing or changed', {
        code: 'preserved-rows-changed',
        table,
        baselineRows: previous.length,
        currentRows: current.length,
        unmatchedRows: unmatched.length,
        rowHashes: unmatched.slice(0, 8).map((row) => row.hash),
      });
  }
  const prior = new Map(before.objects.map((o) => [o.key, o]));
  assert.equal(prior.size, before.objects.length, 'Original object inventory has duplicates');
  const preservedKeys = new Set(
    [...retainedHistoryTables].flatMap((table) => (before.tables[table] ?? []).flatMap((row) => row.objects)),
  );
  for (const key of preservedKeys) {
    assert.ok(prior.has(key), 'Original recording/object inventory is incomplete');
    if (!objects.has(key) && retention?.objects.has(key) && !requiredObjects.has(key)) continue;
    if (hash(objects.get(key) ?? null) !== hash(prior.get(key)))
      preservationFailure('Preserved recording/object changed', {
        code: 'preserved-object-changed',
        keyHash: hash(key),
        previousHash: hash(prior.get(key)),
        currentHash: hash(objects.get(key) ?? null),
      });
  }
  const changes = retention?.changes;
  const retainedChanges = changes?.recordings || changes?.projectSnapshots ? changes : undefined;
  return absentEvidenceRows ? { ...retainedChanges, absentEvidenceRows } : retainedChanges;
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
  baseline,
  settled,
  inspectInstallation,
  bootstrap,
  toolingSource,
  inspectOnly = false,
  now = Date.now,
}) {
  assert.equal(typeof inspectIdle, 'function', 'Read-only idle admission is required before cleanup');
  assert.equal(typeof assertWriterExit, 'function', 'Live writer-exit verification is required before cleanup');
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
    baseline,
    settled,
    installation: plan.preservation?.installation,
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
    ...(plan.preservation ? { preservation: plan.preservation } : {}),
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
  if (plan.protocol === 2) {
    assert.equal(typeof inspectInstallation, 'function', 'Installed predecessor observation is required');
    assertPreservedInstallation(
      await inspectInstallation(maintenanceState),
      plan.preservation.installation,
      cached.executionProfileTransitions?.idle,
    );
  }
  await inspectIdle(maintenanceState);
  const admittedSnapshot = await readData(cached.historyAcknowledged ? maintenanceState : original);
  assertRecoverySnapshot(admittedSnapshot, cached.historyAcknowledged ? view() : originalView.record, {
    baseline,
    reviewed: beforeSnapshot,
  });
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
    const liveProof = assertRecoverySnapshot(snapshot, originalView.record, { baseline, reviewed: beforeSnapshot });
    const expectedRows = structuredClone(plan.retainedDataHistory.rows);
    if (liveProof.preservation?.absentEvidenceRows) {
      // The comparison above proved these absences. Keep the sealed plan and
      // acknowledged history intact; only this equality view excludes them.
      const present = new Set((snapshot.tables.workflow_run_evidence ?? []).map((row) => row.identity));
      const previous = expectedRows.workflow_run_evidence ?? [];
      const remaining = previous.filter(([identity]) => present.has(identity));
      assert.equal(previous.length - remaining.length, liveProof.preservation.absentEvidenceRows);
      if (remaining.length) expectedRows.workflow_run_evidence = remaining;
      else delete expectedRows.workflow_run_evidence;
    }
    assert.deepEqual(liveProof.retained.rows, expectedRows, 'Retained records changed after review');
    assert.ok(
      liveProof.retained.objects.every((key) => plan.retainedDataHistory.objects.includes(key)),
      'New objects appeared after the reviewed inventory',
    );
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
  if (plan.protocol === 2)
    assertPreservedInstallation(
      await inspectInstallation(maintenanceState),
      plan.preservation.installation,
      (await journal.read()).record.executionProfileTransitions?.idle,
    );
  const snapshot = await readData(maintenanceState);
  assertRecoverySnapshot(snapshot, view(), { baseline, reviewed: beforeSnapshot });
  let progress = await journal.read();
  if (!progress.record.reuseCompletion)
    await change((r) => {
      r.reuseCompletion = {
        protocol: plan.protocol,
        kind: RETAINED_REUSE,
        ...(plan.preservation ? { preservation: plan.preservation } : {}),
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
