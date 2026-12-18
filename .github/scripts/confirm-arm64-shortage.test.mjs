import assert from 'node:assert/strict';
import test from 'node:test';
import { confirmArm64Shortage } from './confirm-arm64-shortage.mjs';

const env = {
  GITHUB_API_URL: 'https://api.github.com',
  GITHUB_REPOSITORY: 'owner/repo',
  GITHUB_RUN_ID: '42',
  GITHUB_RUN_ATTEMPT: '2',
  GITHUB_SHA: 'a'.repeat(40),
  CHANNEL_LABEL: 'Stable',
};
const unassigned = {
  name: 'release / Stable macOS Apple Silicon desktop bundle',
  id: 27,
  run_id: 42,
  run_attempt: 2,
  head_sha: env.GITHUB_SHA,
  labels: ['macos-15'],
  status: 'completed',
  conclusion: 'cancelled',
  runner_id: 0,
  runner_name: '',
  steps: [],
};
const failure = {
  annotation_level: 'failure',
  message: 'The job was not acquired by Runner of type hosted even after multiple attempts',
};

function github(jobs, annotations = [failure], headers) {
  return async (url) => {
    switch (url) {
      case 'https://api.github.com/repos/owner/repo/actions/runs/42/attempts/2/jobs?per_page=100':
        return Response.json({ jobs, total_count: jobs.length });
      case 'https://api.github.com/repos/owner/repo/check-runs/27/annotations?per_page=100':
        return Response.json(annotations, { headers });
      default:
        throw new Error(`Unexpected request: ${url}`);
    }
  };
}

test('confirms a runner allocation failure for either release channel', async () => {
  const intel = { ...unassigned, id: 26, name: 'release / Stable macOS Intel desktop bundle' };
  const notice = { annotation_level: 'notice', message: 'Capacity constraints' };
  await confirmArm64Shortage(env, github([intel, unassigned], [notice, failure]));
  const developer = { ...unassigned, name: 'release / Developer macOS Apple Silicon desktop bundle', conclusion: 'failure' };
  await confirmArm64Shortage({ ...env, CHANNEL_LABEL: 'Developer' }, github([developer]));
});

test('rejects assigned runners, started jobs and mismatched release evidence before reading annotations', async (t) => {
  for (const override of [
    { runner_id: 54 },
    { runner_id: null },
    { runner_name: 'GitHub Actions' },
    { steps: [{ name: 'Checkout', conclusion: 'failure' }] },
    { steps: null },
    { conclusion: 'success' },
    { status: 'queued' },
    { labels: ['macos-15-intel'] },
    { head_sha: 'b'.repeat(40) },
    { run_id: 41 },
    { run_attempt: 1 },
    { id: null },
  ]) {
    const request = t.mock.fn(github([{ ...unassigned, ...override }]));
    await assert.rejects(confirmArm64Shortage(env, request), assert.AssertionError);
    assert.equal(request.mock.callCount(), 1);
  }
});

test('rejects missing, ambiguous or unavailable release records', async () => {
  for (const jobs of [[], [unassigned, unassigned]]) {
    await assert.rejects(confirmArm64Shortage(env, github(jobs)), /Expected one native/);
  }
  await assert.rejects(confirmArm64Shortage(env, async () => new Response(null, { status: 403 })), /HTTP 403/);
  const partial = { jobs: [unassigned], total_count: 2 };
  await assert.rejects(confirmArm64Shortage(env, async () => Response.json(partial)), /Incomplete/);
  const headers = { link: '<https://api.github.com/next>; rel="next"' };
  await assert.rejects(confirmArm64Shortage(env, github([unassigned], [failure], headers)), /Incomplete/);
});

test('cancellation, a notice alone or a conflicting failure cannot authorize a cross-build', async () => {
  const cancelled = { ...failure, message: 'The operation was canceled.' };
  for (const annotations of [[], [{ ...failure, annotation_level: 'notice' }], [cancelled], [failure, cancelled]]) {
    await assert.rejects(confirmArm64Shortage(env, github([unassigned], annotations)), /did not confirm/);
  }
});
