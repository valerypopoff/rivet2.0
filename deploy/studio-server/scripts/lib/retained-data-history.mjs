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

export function checkedRetainedDataHistory(record) {
  const history = record.retainedDataHistory;
  if (history === undefined) return null;
  assert.equal(history.protocol, 1, 'Unknown retained data history');
  assert.ok(record.namespaceUid && record.retainedApplication?.uid && record.creationNonce);
  assert.equal(history.namespaceUid, record.namespaceUid, 'Retained history namespace changed');
  assert.equal(history.applicationUid, record.retainedApplication.uid, 'Retained history application changed');
  assert.equal(history.applicationNonce, record.creationNonce, 'Retained history owner changed');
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
  if (record.retainedDataHistorySeal)
    assert.equal(
      record.retainedDataHistorySeal,
      qualificationHash(history),
      'Retained history acknowledgement changed',
    );
  return history;
}

/** Snapshot must already pass the normal provenance validator. Only stable
 * identities and owned object names survive; mutable row hashes do not. */
export function retainedDataHistoryFromSnapshot(snapshot, record) {
  const previous = checkedRetainedDataHistory(record);
  const rows = {};
  for (const table of retainedHistoryTables) {
    const entries = (snapshot.tables[table] ?? []).map((row) => {
      assert.match(row.identity, /^[a-f0-9]{64}$/, 'Missing retained row identity');
      const owner = row.workflow_id ?? row.project_id ?? row.root_project_id;
      assert.ok(typeof owner === 'string' && owner, 'Missing retained row owner');
      return [row.identity, owner];
    });
    if (entries.length) rows[table] = entries.sort(([a], [b]) => a.localeCompare(b));
  }
  const references = new Set(Object.values(snapshot.tables).flatMap((items) => items.flatMap((row) => row.objects)));
  const present = new Set([...references, ...snapshot.objects.map((item) => item.key)]);
  const objects = new Set((previous?.objects ?? []).filter((key) => present.has(key)));
  const releases = new Set((snapshot.tables.workflow_endpoint_releases ?? []).map((row) => row.release_id));
  for (const [table, items] of Object.entries(snapshot.tables))
    for (const row of items)
      if (
        row.workflow_id ||
        row.project_id ||
        row.root_project_id ||
        (table === 'workflow_endpoint_release_projects' && releases.has(row.release_id))
      )
        for (const key of row.objects) objects.add(key);
  const history = {
    protocol: 1,
    namespaceUid: record.namespaceUid,
    applicationUid: record.retainedApplication.uid,
    applicationNonce: record.creationNonce,
    rows,
    objects: [...objects].sort(),
  };
  checkedRetainedDataHistory({ ...record, retainedDataHistory: history, retainedDataHistorySeal: undefined });
  return history;
}
