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

/** Read the actual editor artifacts, not just the browser's POST acknowledgement.
 * The caller supplies the production recording decoder and its original wait. */
export async function verifyBrowserRecordings(gate, baseUrl, recordings, expectedOutputs, decode, wait) {
  assert.ok(recordings.length === 1 || recordings.length === 2);
  assert.equal(expectedOutputs.length, recordings.length);
  const workflowId = recordings[0].body.projectId;
  assert.ok(typeof workflowId === 'string' && workflowId);
  const expected = new Map();
  for (const recording of recordings) {
    assert.ok(
      (recording.status === 201 && recording.result.availability === 'available') ||
        (recording.status === 202 && recording.result.availability === 'pending'),
      'The browser must have a confirmed recording or durable handoff',
    );
    assert.equal(recording.body.status, 'succeeded');
    assert.equal(recording.body.projectId, workflowId);
    const correlation = recording.body.executionIdentity?.correlationId;
    assert.ok(correlation && recording.result.recordingId && !expected.has(correlation));
    expected.set(correlation, recording.result.recordingId);
  }
  assert.equal(new Set(expected.values()).size, recordings.length);
  await wait('complete stored browser recordings', async (remaining) => {
    const options = () => ({ timeoutMs: Math.min(30000, remaining()) });
    const page = await gate.requestWorkflow(
      baseUrl,
      `/api/workflows/recordings/workflows/${encodeURIComponent(workflowId)}/runs?page=1&pageSize=100&status=all&includeEvidence=true`,
      options(),
    );
    const matches = completedRecordings(page, workflowId, expected);
    if (!matches) return false;
    assert.deepEqual(
      [...matches].sort(),
      [...expected].sort(),
      'Stored identities differ from recording acknowledgements',
    );
    for (const row of page.runs) {
      if (row.evidence?.availability === 'pending') return false;
      if (row.evidence) assert.equal(row.evidence.availability, 'available');
      assert.ok(Number.isSafeInteger(row.recordingUncompressedBytes) && row.recordingUncompressedBytes > 0);
    }
    for (let index = 0; index < recordings.length; index++) {
      const serialized = await gate.requestWorkflow(
        baseUrl,
        `/api/workflows/recordings/${encodeURIComponent(recordings[index].result.recordingId)}/recording`,
        options(),
      );
      // requestWorkflow parses JSON even for text/plain recording downloads.
      // The production decoder still owns validation of the recording format.
      const events = decode(typeof serialized === 'string' ? serialized : JSON.stringify(serialized));
      const terminals = events.filter((event) => event.type === 'done');
      assert.equal(terminals.length, 1, 'A complete browser recording needs one terminal event');
      assert.deepEqual(terminals[0].data.results, expectedOutputs[index]);
      assert.ok(!events.some((event) => event.type === 'error'));
    }
    return true;
  });
  return [...expected.values()];
}
