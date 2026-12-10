import assert from 'node:assert/strict';
import { assertStagingHandoffComplete } from './staging-recovery-contract.mjs';
import { fixtureNamespaceReceiptIds } from './fixture-namespace-receipts.mjs';
import { checkedRetainedDataHistory } from './retained-data-history.mjs';
import { retainedStagingOriginProof, stagingDataProvenanceOrigin } from './staging-bootstrap-origin.mjs';
import { qualificationHash } from './runtime-qualification-execution.mjs';

export const RETAINED_REUSE = 'retained-staging-reuse-v1';

/** A later maintenance completion is separate from the original failed result.
 * Its immutable payload lives in the ordinary control-namespace journal. */
export function retainedReuseCompletion(current, original, registryUid) {
  const ref = current.record.reuseCompletion;
  if (!ref) return null;
  assert.match(ref.journalName, /^rivet-maintenance-[a-f0-9]{24}$/);
  assert.equal(current.record.protocol, 2, 'Recovery completion requires a versioned reader');
  const journal = current.completion;
  assert.ok(journal?.metadata.uid && !journal.metadata.deletionTimestamp, 'Reuse completion journal is unavailable');
  assert.equal(journal.metadata.name, ref.journalName);
  assert.equal(journal.metadata.uid, ref.journalUid);
  const record = JSON.parse(journal.data.record);
  assert.equal(record.maintenanceKind, RETAINED_REUSE);
  assert.equal(record.phase, 'complete', 'Recovery closure is not complete');
  assert.equal(record.planDigest, ref.planHash);
  const receipt = record.reuseCompletion;
  assert.equal(qualificationHash(receipt), ref.completionHash, 'Reuse completion changed');
  assert.equal(receipt.kind, RETAINED_REUSE);
  assert.deepEqual(receipt.scope, record.scope, 'Completion scope differs from its journal');
  assert.ok([1, 2].includes(receipt.protocol), 'Unsupported preservation completion protocol');
  assert.equal(receipt.qualificationPassed, false, 'Recovery cannot qualify the failed release');
  assert.equal(receipt.scope.originalRecordHash, qualificationHash(original), 'Original failed record changed');
  assert.equal(receipt.scope.operationId, original.operation.operationId);
  assert.equal(receipt.scope.inputHash, original.operation.inputHash);
  if (registryUid) assert.equal(receipt.scope.registryUid, registryUid);
  assert.equal(receipt.scope.registryUid, ref.registryUid);
  assert.equal(receipt.scope.operationId, current.record.lastOperationId);
  assert.equal(receipt.scope.applicationUid, current.object.metadata.uid);
  assert.equal(receipt.scope.applicationNonce, current.record.nonce);
  assert.equal(receipt.scope.namespaceUid, original.namespaceUid);
  assert.equal(receipt.scope.namespaceUid, current.record.namespaceUid);
  assert.equal(receipt.scope.namespace, current.record.namespace);
  assert.equal(receipt.scope.manifestDigest, current.record.manifestDigest);
  assert.equal(receipt.scope.clusterUid, current.record.clusterUid);
  assert.equal(receipt.scope.projectNumber, current.record.projectNumber);
  assert.equal(receipt.readiness?.fixturesAbsent, true);
  assert.equal(receipt.readiness?.profile, 'idle');
  assert.equal(receipt.readiness?.originalWriterStopped, true);
  assert.equal(receipt.readiness?.guardsReleased, true);
  assert.equal(receipt.readiness?.lockReleased, true);
  assert.ok(Number.isFinite(Date.parse(receipt.completedAt)));
  assert.equal(record.lockReleased, true);
  const inheritance = {
    ...original,
    dataProvenanceOrigin: receipt.originProof?.origin,
    dataProvenanceOriginProof: receipt.originProof,
    fixtureNamespaceReceiptIds: receipt.namespaceReceiptIds,
    retainedDataHistory: receipt.retainedDataHistory,
    retainedDataHistorySeal: receipt.retainedDataHistorySeal,
    fixtureProjectWrites: record.fixtureProjectWrites ?? original.fixtureProjectWrites,
    fixtureFolderDelete: record.fixtureFolderDelete ?? original.fixtureFolderDelete,
  };
  if (receipt.protocol === 1) assert.equal(receipt.originProof?.evidence?.planHash, ref.planHash);
  else {
    assert.equal(original.testPhases?.prepare?.state, 'acknowledged');
    assert.equal(original.testPhases?.upgrade?.state, 'intent');
    assert.ok(!(original.helmWrites ?? []).length);
    assert.equal(receipt.preservation?.baselineHash, original.dataProvenance?.baseline?.sha256);
    assert.match(receipt.preservation.baselineHash, /^[a-f0-9]{64}$/);
    assert.equal(receipt.preservation.settledHash, original.dataProvenance?.settled?.sha256 ?? null);
    assert.deepEqual(receipt.originProof, retainedStagingOriginProof(original));
    assert.deepEqual(receipt.preservation.originProof, receipt.originProof);
    assert.equal(receipt.preservation.installation.manifestDigest, receipt.scope.manifestDigest);
  }
  retainedStagingOriginProof(inheritance);
  assert.ok(fixtureNamespaceReceiptIds(inheritance), 'Recovered namespace history is incomplete');
  checkedRetainedDataHistory(inheritance);
  return { receipt, inheritance };
}

/** Shared read-only predecessor facts. Phase/owner and live resource checks
 * remain with their existing owners. Failed qualification is not success. */
export function retainedStagingReuseEvidence(previous, current, { requireProvenance = false } = {}) {
  const record = previous && JSON.parse(previous.data.record);
  assert.ok(record?.closed && record.cleanupVerified, 'Previous retained cleanup acknowledgement is not confirmed');
  assertStagingHandoffComplete(record);
  const message = 'Retained staging differs from installed production; explicit recovery/reseed is required';
  assert.ok(previous.metadata.uid && !previous.metadata.deletionTimestamp, message);
  assert.equal(record.operation.operationId, current.record.lastOperationId, message);
  assert.equal(record.retainedApplication?.uid, current.object.metadata.uid, message);
  assert.equal(record.retainedApplication.nonce, current.record.nonce, message);
  assert.equal(record.namespaceUid, current.record.namespaceUid, message);
  assert.equal(record.creationNonce, current.record.nonce, message);
  assert.equal(current.record.lastReceipt?.operationId, record.operation.operationId, message);
  const recovered = retainedReuseCompletion(current, record, previous.metadata.uid);
  if (!recovered)
    assert.ok(
      current.record.lastReceipt.healthy === true && current.record.lastReceipt.dataCleaned === true,
      'Idle retained application lacks a successful reuse receipt; explicit recovery is required',
    );
  if (record.storeDisruptionGuards && !recovered)
    assert.equal(record.storeDisruptionGuards.phase, 'released', 'Retained store guards still prevent reuse');
  const source = recovered?.inheritance ?? record;
  const namespaceReceiptIds = fixtureNamespaceReceiptIds(source);
  if (requireProvenance) assert.ok(namespaceReceiptIds, 'Incomplete namespace receipt history prevents reuse');
  const result = { namespaceReceiptIds };
  const history = checkedRetainedDataHistory(source);
  if (history) {
    if (history.capturedByOperationId !== undefined)
      assert.equal(
        history.capturedByOperationId,
        record.operation.operationId,
        'Previous operation did not capture its retained history',
      );
    result.retainedDataHistory = history;
    result.retainedDataHistorySeal = source.retainedDataHistorySeal;
  }
  if (source.dataProvenanceOrigin) result.dataProvenanceOrigin = stagingDataProvenanceOrigin(previous, source);
  if (requireProvenance) {
    const proof = retainedStagingOriginProof(source, current.record.dataProvenanceOriginProof);
    result.dataProvenanceOrigin = proof.origin;
    result.dataProvenanceOriginProof = proof;
  } else if (source.dataProvenanceOriginProof) {
    result.dataProvenanceOriginProof = retainedStagingOriginProof(source);
  }
  return result;
}

/** Cheap eligibility only: no fixture, store read, snapshot or journal write. */
export function assertRetainedPreparationOrigin(object, record) {
  assert.ok(fixtureNamespaceReceiptIds(record), 'Incomplete namespace receipt history prevents preparation');
  if (record.operation.recovery) retainedStagingOriginProof(record);
  return stagingDataProvenanceOrigin(object, record);
}
