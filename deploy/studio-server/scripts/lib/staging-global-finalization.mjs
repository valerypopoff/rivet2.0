import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import {
  stagingCleanupStatus,
  stagingRecoveryAdmission,
  stagingRecoveryDeadline,
  stagingReceiptHash,
} from './staging-recovery-contract.mjs';

/** One conditional finalizer after the janitor's immutable handoff. It never
 * claims application cleanup or replays an uncertain cloud DELETE. */
export async function finalizeStagingGlobalAdmission(state, cloud, ownerBytes) {
  let record = (await state.read()).record;
  const admission = stagingRecoveryAdmission(state.operation);
  assert.ok(
    admission && stagingCleanupStatus(record).idle && (record.recoveryReceipt || record.cleanupReceipt),
    'Clean-idle handoff is required before admission release',
  );
  const end = record.recovery
    ? stagingRecoveryDeadline(state.operation, record.recovery)
    : Date.parse(admission.cleanupDeadline);
  const remaining = () => assert.ok(Date.now() < end, 'Original cleanup deadline expired');
  remaining();
  const receiptHash = stagingReceiptHash(record.recoveryReceipt ?? record.cleanupReceipt),
    generation = admission.lockGeneration;
  const prior = record.globalFinalization;
  if (prior) {
    assert.equal(prior.receiptHash, receiptHash);
    assert.equal(prior.generation, generation);
    const observed = await cloud.lockMetadata();
    remaining();
    assert.ok(
      !observed || observed.generation !== generation,
      'Original global DELETE remains uncertain; no replay is permitted',
    );
  } else {
    await cloud.assertOwner(generation, ownerBytes);
    remaining();
    const intent = { id: randomUUID(), generation, receiptHash, state: 'intent' };
    await state.change((r) => {
      assert.ok(stagingCleanupStatus(r).idle && !r.globalFinalization);
      assert.equal(stagingReceiptHash(r.recoveryReceipt ?? r.cleanupReceipt), receiptHash);
      r.globalFinalization = intent;
    });
    remaining();
    // A lost reply is reconciled against the original generation. A successor
    // lock is never a deletion target and does not invalidate the old closure.
    let failure;
    try {
      await cloud.release(generation);
    } catch (error) {
      failure = error;
    }
    const observed = await cloud.lockMetadata();
    remaining();
    if (observed?.generation === generation) throw failure ?? Error('Original global admission is still held');
  }
  await state.change((r) => {
    assert.equal(r.globalFinalization.receiptHash, receiptHash);
    assert.equal(r.globalFinalization.generation, generation);
    r.globalFinalization.state = 'closed';
  });
  return { handoffComplete: true, idle: true, originalAdmissionClosed: true };
}
