import assert from 'node:assert/strict';
import { qualificationHash } from './runtime-qualification-execution.mjs';

// These tables retain history after the mutable project catalog is deleted.
// Catalog tables deliberately never inherit an old operation's project scope.
export const retainedHistoryTables = new Set([
  'web_app_action_runs',
  'workflow_recordings',
  'workflow_run_evidence',
  'workflow_recording_project_snapshots',
  'workflow_events',
  'workflow_event_run_results',
]);

function checkHistoryStructure(history, record) {
  assert.equal(history.protocol, 1, 'Unknown retained data history');
  assert.ok(record.namespaceUid && record.retainedApplication?.uid && record.creationNonce);
  assert.equal(history.namespaceUid, record.namespaceUid, 'Retained history namespace changed');
  assert.equal(history.applicationUid, record.retainedApplication.uid, 'Retained history application changed');
  assert.equal(history.applicationNonce, record.creationNonce, 'Retained history owner changed');
  if (history.capturedByOperationId !== undefined)
    assert.ok(
      typeof history.capturedByOperationId === 'string' &&
        history.capturedByOperationId &&
        history.capturedByOperationId.length <= 128,
      'Invalid retained history capture owner',
    );
  assert.ok(history.rows && typeof history.rows === 'object' && !Array.isArray(history.rows));
  let count = 0;
  for (const [table, rows] of Object.entries(history.rows)) {
    assert.ok(retainedHistoryTables.has(table) && Array.isArray(rows), 'Unknown retained history table');
    count += rows.length;
    assert.ok(count <= 50000, 'Retained history row bound exceeded');
    const keys = new Set();
    for (const entry of rows) {
      assert.ok(Array.isArray(entry) && entry.length === 2);
      assert.match(entry[0], /^[a-f0-9]{64}$/);
      assert.ok(typeof entry[1] === 'string' && entry[1] && entry[1].length <= 128);
      assert.ok(!keys.has(entry[0]), 'Duplicate retained history identity');
      keys.add(entry[0]);
    }
  }
  assert.ok(Array.isArray(history.objects) && history.objects.length <= 20000);
  assert.ok(history.objects.every((key) => typeof key === 'string' && key && key.length <= 4096));
  assert.equal(new Set(history.objects).size, history.objects.length, 'Duplicate retained object identity');
  // This is the existing operation-registry limit, not a second archive store.
  assert.ok(Buffer.byteLength(JSON.stringify(history)) < 800000, 'Bounded retained history exhausted');
  return history;
}

export function checkedRetainedDataHistory(record) {
  const history = record.retainedDataHistory;
  if (history === undefined) {
    assert.equal(record.retainedDataHistorySeal, undefined, 'Retained history acknowledgement has no data');
    return null;
  }
  checkHistoryStructure(history, record);
  assert.match(record.retainedDataHistorySeal ?? '', /^[a-f0-9]{64}$/, 'Retained history is not acknowledged');
  assert.equal(record.retainedDataHistorySeal, qualificationHash(history), 'Retained history acknowledgement changed');
  return history;
}

/** Bind the validator's ownership projection. Never reinterpret a raw snapshot
 * with a second set of ownership rules. */
export function retainedDataHistoryFromProof(proof, record) {
  assert.equal(proof.operationId, record.operation.operationId);
  assert.equal(proof.namespaceUid, record.namespaceUid);
  assert.match(proof.digest, /^[a-f0-9]{64}$/);
  assert.ok(proof.retained, 'A validated ownership projection is required');
  const history = {
    protocol: 1,
    namespaceUid: record.namespaceUid,
    applicationUid: record.retainedApplication.uid,
    applicationNonce: record.creationNonce,
    capturedByOperationId: proof.operationId,
    rows: structuredClone(proof.retained.rows),
    objects: [...proof.retained.objects],
  };
  checkHistoryStructure(history, record);
  return history;
}
