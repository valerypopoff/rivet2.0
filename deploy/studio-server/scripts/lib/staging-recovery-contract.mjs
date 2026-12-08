import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

export const STAGING_RECOVERY_CONTRACT = 'actor-loss-recovery-v1';
export const STAGING_RECOVERY_MAX_MS = 600000;
export const stagingReceiptHash = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

export function stagingWriterStopped(record) {
  const proof = record.writerStopped;
  return !!(
    proof &&
    typeof proof === 'object' &&
    proof.actor?.uid &&
    proof.node?.uid &&
    isDeepStrictEqual(proof.actor, record.actor) &&
    isDeepStrictEqual(proof.node, record.actorNode) &&
    (!record.operation?.recovery ||
      (proof.protocol === 1 && proof.kind === 'absent-on-ready-node' && Number.isFinite(Date.parse(proof.observedAt))))
  );
}

export function stagingRecoveryAdmission(operation) {
  const value = operation.recovery;
  if (value === undefined) return null;
  assert.equal(value.contract, STAGING_RECOVERY_CONTRACT, 'Unsupported staging recovery contract');
  assert.equal(value.maxRecoveryMs, STAGING_RECOVERY_MAX_MS);
  assert.match(value.evidenceBucket, /^[a-z0-9][a-z0-9._-]{1,220}[a-z0-9]$/);
  assert.match(value.lockGeneration, /^[1-9][0-9]*$/);
  assert.ok(Number.isFinite(Date.parse(value.cleanupDeadline)), 'Original cleanup deadline is required');
  assert.ok(
    Date.parse(value.cleanupDeadline) > Date.parse(operation.expiresAt),
    'Cleanup deadline precedes test expiry',
  );
  assert.ok(
    Date.parse(value.cleanupDeadline) <= Date.parse(operation.expiresAt) + 3600000,
    'Cleanup allowance was extended',
  );
  return value;
}

/** Read-only completion predicates. Physical cleanup never acknowledges itself. */
export function stagingCleanupStatus(record) {
  const admission = stagingRecoveryAdmission(record.operation ?? {});
  const physical =
    record.closed === true &&
    record.phase === 'cleaned' &&
    record.cleanupVerified === true &&
    (!admission || record.acceptedWorkSettled === true);
  const workersClosed =
    Array.isArray(record.workers) &&
    record.workers.every((w) => w.closed === true) &&
    (record.processes ?? []).every((p) => p.state === 'settled');
  const normal = record.cleanupReceipt;
  const recovered = record.recoveryReceipt;
  const bound = (result) =>
    result?.operationId === record.operation?.operationId && result?.inputHash === record.operation?.inputHash;
  const completeResult = (result) =>
    bound(result) &&
    (!admission ||
      (result.protocol === 1 &&
        result.projectId === record.operation.projectId &&
        result.projectNumber === record.operation.projectNumber &&
        result.inventoryComplete === true &&
        result.uncertainWrites === 0 &&
        Array.isArray(result.resources) &&
        result.inventoryHash === stagingReceiptHash(record.inventory ?? []) &&
        isDeepStrictEqual(result.retainedApplication, record.retainedCleanup)));
  let acknowledged = false;
  if (normal) {
    acknowledged =
      completeResult(normal.result) &&
      record.workers?.some(
        (w) => w.id === normal.workerId && w.phase === 'verifyCleanup' && w.closed === true && !w.failed,
      );
  } else if (recovered) {
    acknowledged =
      !!admission &&
      recovered.contract === admission.contract &&
      bound(recovered) &&
      recovered.qualificationOutcome === 'failed' &&
      recovered.owner?.uid === record.cleanupOwner?.uid &&
      recovered.resultHash === stagingReceiptHash(recovered.result) &&
      completeResult(recovered.result) &&
      recovered.writerExitHash === stagingReceiptHash(record.writerStopped) &&
      stagingWriterStopped(record) &&
      !record.workers?.some((w) => w.retired && (!w.failed || w.retirementHash !== recovered.writerExitHash)) &&
      isDeepStrictEqual(recovered.owner, record.cleanupOwner);
  } else if (!admission) {
    // Historical completed records retain their original read contract. They
    // cannot authorize the new recovery path or adopt its capabilities.
    acknowledged = workersClosed; // Explicit legacy read contract only; grants no new recovery authority.
  }
  const handoffComplete = !!(physical && workersClosed && acknowledged);
  const disposition = record.retainedCleanup?.phase ?? (record.retainedApplication ? 'unknown' : 'removed');
  const idle = handoffComplete && ['idle', 'not-acquired', 'removed'].includes(disposition);
  return { physical, workersClosed, acknowledged: !!acknowledged, handoffComplete, disposition, idle };
}

export function assertStagingHandoffComplete(record) {
  const result = stagingCleanupStatus(record);
  assert.ok(result.handoffComplete, 'Staging terminal handoff is incomplete; cleanup flags alone are insufficient');
  return result;
}

export function stagingRecoveryDeadline(operation, recovery) {
  const admission = stagingRecoveryAdmission(operation);
  assert.ok(admission && recovery?.contract === admission.contract, 'Recovery admission is missing');
  const started = Date.parse(recovery.startedAt),
    end = Date.parse(recovery.deadline);
  assert.ok(Number.isFinite(started) && Number.isFinite(end));
  assert.ok(
    end > started && end <= started + admission.maxRecoveryMs && end <= Date.parse(admission.cleanupDeadline),
    'Original recovery window changed',
  );
  return end;
}
