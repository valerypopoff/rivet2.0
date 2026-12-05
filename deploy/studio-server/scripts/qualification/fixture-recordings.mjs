import assert from 'node:assert/strict';

// Counts and rows come from separate reads while recordings are still being saved.
export function completedRecordings(page, workflowId, expected, facts = {}) {
  const fail = (reason, message) => {
    facts.reason = reason;
    throw Error(message);
  };
  facts.reason = 'invalid-evidence';
  assert.ok(page.workflowId === workflowId && Array.isArray(page.runs) && page.hasMore === false);
  assert.ok(Number.isSafeInteger(page.totalRuns) && page.totalRuns >= 0);
  facts.visible = page.runs.length;
  const matches = new Map(),
    ids = new Set();
  for (const row of page.runs) {
    const correlation = row.executionIdentity?.correlationId;
    if (row.workflowId !== workflowId || !expected.has(correlation)) fail('unexpected', 'Unexpected fixture recording');
    assert.ok(typeof row.id === 'string' && row.id, 'Missing recording identity');
    if (matches.has(correlation) || ids.has(row.id)) fail('duplicate', 'Duplicate fixture recording');
    if (row.status !== 'succeeded') fail('unsuccessful', 'Protected request recording did not succeed');
    matches.set(correlation, row.id);
    ids.add(row.id);
  }
  if (page.totalRuns > expected.size) fail('unexpected', 'Extra fixture invocations');
  return matches.size === expected.size && page.totalRuns === expected.size ? matches : undefined;
}
