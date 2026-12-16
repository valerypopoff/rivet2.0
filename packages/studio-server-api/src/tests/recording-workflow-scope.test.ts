import assert from 'node:assert/strict';
import test from 'node:test';
import { recordingWorkflowScopeClause } from '../routes/workflows/recording-workflow-scope.js';
import {
  createWorkflowRecordingInputAfter,
  parseWorkflowRecordingInputAfter,
} from '../routes/workflows/recording-input-filter.js';

test('recording input continuation cannot cross the direct and related-child scopes', () => {
  const scope = {
    workflowId: 'a',
    statusFilter: 'all',
    filter: { path: '$.value', operator: '==' as const, value: '1' },
  };
  const cursor = { createdAt: '2026-10-03T00:00:00.000Z', recordingId: 'child', legacyCursor: 1 };
  const related = createWorkflowRecordingInputAfter(cursor, { ...scope, includeSubgraphRuns: true });
  assert.deepEqual(parseWorkflowRecordingInputAfter(related, { ...scope, includeSubgraphRuns: true }), cursor);
  assert.throws(() => parseWorkflowRecordingInputAfter(related, scope), /does not match/);
  const direct = createWorkflowRecordingInputAfter(cursor, scope);
  assert.throws(
    () => parseWorkflowRecordingInputAfter(direct, { ...scope, includeSubgraphRuns: true }),
    /does not match/,
  );
  // Any already includes every recording and does not acquire a second scope.
  const any = createWorkflowRecordingInputAfter(cursor, { ...scope, workflowId: '', includeSubgraphRuns: true });
  assert.deepEqual(parseWorkflowRecordingInputAfter(any, { ...scope, workflowId: '' }), cursor);
  const payload = JSON.parse(Buffer.from(related, 'base64url').toString('utf8'));
  for (const malformed of ['true', 'false', 1, 0, null, {}]) {
    const token = Buffer.from(JSON.stringify({ ...payload, includeSubgraphRuns: malformed })).toString('base64url');
    assert.throws(
      () => parseWorkflowRecordingInputAfter(token, { ...scope, includeSubgraphRuns: true }),
      /does not match/,
    );
  }
});

test('managed recording scope respects parameter positions in direct, related and Any queries', () => {
  assert.equal(recordingWorkflowScopeClause('', true, 3), '$3::text IS NOT NULL');
  assert.equal(recordingWorkflowScopeClause('a', false, 3), 'workflow_id = $3');
  const related = recordingWorkflowScopeClause('a', true, 3);
  assert.match(related, /workflow_id = \$3/);
  assert.doesNotMatch(related, /\$1/);
});
