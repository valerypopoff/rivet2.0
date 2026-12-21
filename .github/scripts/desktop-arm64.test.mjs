import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveArm64 } from './desktop-arm64.mjs';
import { releaseInputs } from './desktop-release-inputs.mjs';

const env = {
  GITHUB_API_URL: 'https://api.github.com',
  GITHUB_SERVER_URL: 'https://github.com',
  GITHUB_REPOSITORY: 'owner/repo',
  GITHUB_SHA: 'a'.repeat(40),
  GITHUB_REF: 'refs/heads/main',
  BUILD_RUN_ID: '45',
  BUILD_RUN_ATTEMPT: '2',
};
const repository = { id: 3, full_name: env.GITHUB_REPOSITORY };
const run = {
  id: 91,
  run_attempt: 1,
  head_sha: env.GITHUB_SHA,
  head_branch: 'main',
  event: 'workflow_dispatch',
  path: '.github/workflows/desktop-release.yml',
  repository,
  head_repository: repository,
  status: 'completed',
  conclusion: 'failure',
};
const native = {
  id: 27,
  name: 'Native Apple Silicon',
  run_id: run.id,
  run_attempt: 1,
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
const bundle = {
  name: 'rivet-native-macos-aarch64-bundles',
  id: 17,
  size_in_bytes: 100,
  expired: false,
  workflow_run: { id: 91, head_sha: env.GITHUB_SHA, head_branch: 'main', repository_id: 3, head_repository_id: 3 },
};

// Responses are consumed in order. An extra dispatch, polling an unrelated
// run or asking for fallback evidence after a real failure breaks the test.
async function resolve(responses) {
  const result = await resolveArm64(
    env,
    async (url, options) => {
      const [path, result] = responses.shift();
      assert.equal(url, `https://api.github.com/repos/owner/repo/${path}`);
      if (path === dispatch[0]) {
        assert.equal(options.method, 'POST');
        assert.deepEqual(JSON.parse(options.body), {
          ref: 'main',
          inputs: { source_sha: env.GITHUB_SHA, build_run_id: '45', build_run_attempt: '2' },
        });
      } else assert.equal(options.method, 'GET');
      if (result instanceof Error) throw result;
      return result instanceof Response ? result : Response.json(result);
    },
    async () => {},
  );
  assert.equal(responses.length, 0, 'Expected all release evidence to be checked.');
  return result;
}

const dispatch = ['actions/workflows/desktop-release.yml/dispatches', { workflow_run_id: 91 }];
const status = (changes = {}) => ['actions/runs/91', { ...run, ...changes }];
const jobs = (...items) => ['actions/runs/91/attempts/1/jobs?per_page=100', { jobs: items, total_count: items.length }];
const annotations = (items) => ['check-runs/27/annotations?per_page=100', items];
const artifacts = (...items) => [
  'actions/runs/91/artifacts?per_page=100',
  { artifacts: items, total_count: items.length },
];
const success = status({ conclusion: 'success' });
const built = jobs({ ...native, conclusion: 'success', runner_id: 7, steps: [{ conclusion: 'success' }] });

const skipped = { result: 'skipped', outputs: {} };
const completed = (outputs = {}) => ({
  result: 'success',
  outputs: Object.fromEntries(Object.entries(outputs).map(([key, value]) => [key, String(value)])),
});
function release(resolution, intel = skipped) {
  return {
    'release-plan': completed({ native: true }),
    'build-desktop-web': completed({ build_run_id: env.BUILD_RUN_ID, build_run_attempt: env.BUILD_RUN_ATTEMPT }),
    'verify-ai-graph-builder-assets': completed(),
    'build-windows': completed(),
    'build-macos-intel': completed(),
    'resolve-arm64': completed(resolution),
    'build-arm64-on-intel': intel,
  };
}

test('dispatches once and publishes the native bundle from the exact independent run', async () => {
  const pending = status({ status: 'queued', conclusion: null });
  const timeout = new DOMException('Request timed out', 'TimeoutError');
  const retry = ['actions/runs/91', new Response(null, { status: 503 })];
  const result = await resolve([
    dispatch,
    retry,
    [pending[0], timeout],
    pending,
    success,
    built,
    artifacts(bundle),
    success,
  ]);
  assert.deepEqual(releaseInputs(release(result), '12'), { run_id: '91', artifact_id: '17' });
  await assert.rejects(
    resolveArm64({ ...env, BUILD_RUN_ID: '1e3' }, () => assert.fail('Unexpected dispatch')),
    /Build run ID/,
  );
  await assert.rejects(resolve([[dispatch[0], new Response(null, { status: 503 })]]), /HTTP 503/);
  await assert.rejects(resolve([[dispatch[0], timeout]]), /Request timed out/);
  await assert.rejects(resolve([[dispatch[0], new Response(null, { status: 204 })]]), /Missing dispatch run ID/);
});

test('only confirmed runner acquisition failure selects the Intel fallback', async () => {
  const notice = { annotation_level: 'notice', message: 'Capacity constraints' };
  for (const conclusion of ['cancelled', 'failure']) {
    const list = jobs({ conclusion: 'skipped' }, { ...native, conclusion });
    const result = await resolve([dispatch, status(), list, annotations([notice, failure]), status()]);
    const parent = release(result, completed({ artifact_id: 29 }));
    assert.deepEqual(releaseInputs(parent, '12'), { run_id: '12', artifact_id: '29' });
  }
  const cancelled = { ...failure, message: 'The operation was canceled.' };
  for (const items of [[], [notice], [cancelled], [failure, cancelled], [failure, { message: 'Unknown failure' }]]) {
    await assert.rejects(resolve([dispatch, status(), jobs(native), annotations(items)]), /did not confirm/);
  }
});

test('missing or conflicting outputs cannot skip publication silently or mix installer sources', () => {
  const nativeOutput = { source: 'native', run_id: 91, artifact_id: 17 };
  const intel = completed({ artifact_id: 29 });
  for (const invalid of [
    release({ ...nativeOutput, run_id: '' }),
    release({ ...nativeOutput, artifact_id: '17,29' }),
    release({ ...nativeOutput, run_id: 12 }),
    release(nativeOutput, intel),
    release({ source: 'intel', run_id: 91 }, intel),
    release({ source: 'intel' }, completed()),
    release({ source: 'intel' }, { result: 'failure', outputs: intel.outputs }),
    { ...release(nativeOutput), 'build-desktop-web': completed() },
    { ...release(nativeOutput), 'build-windows': skipped },
  ])
    assert.throws(() => releaseInputs(invalid, '12'), assert.AssertionError);
});

test('docs-only publication requires the saved baseline and all desktop builds skipped', () => {
  const docs = Object.fromEntries(Object.keys(release()).map((job) => [job, skipped]));
  docs['release-plan'] = completed({ native: false, desktop_commit: env.GITHUB_SHA });
  assert.equal(releaseInputs(docs, '12'), undefined);
  assert.throws(() => releaseInputs({ ...docs, 'build-macos-intel': completed() }, '12'), /build-macos-intel/);
  assert.throws(() => releaseInputs({ ...docs, 'release-plan': completed({ native: false }) }, '12'), /baseline/);
});

test('a started build, a failed signing step or missing runner evidence stops the release', async () => {
  for (const override of [
    { runner_id: 54 },
    { runner_id: null },
    { runner_name: 'GitHub Actions' },
    { runner_name: undefined },
    { conclusion: 'failure', steps: [{ name: 'Sign', conclusion: 'failure' }] },
    { steps: null },
    { conclusion: 'success' },
  ]) {
    await assert.rejects(resolve([dispatch, status(), jobs({ ...native, ...override })]), /Refusing to bypass/);
  }
  await assert.rejects(resolve([dispatch, success, jobs(native)]), /did not succeed/);
});

test('wrong runs, reruns, ambiguous jobs and incomplete API responses fail closed', async () => {
  await assert.rejects(resolve([dispatch, status({ status: undefined })]), /Unexpected native run status/);
  for (const change of [
    { id: 92 },
    { head_sha: 'b'.repeat(40) },
    { head_branch: 'develop' },
    { event: 'push' },
    { head_repository: { id: 4 } },
    { path: 'another.yml' },
    { run_attempt: 2 },
  ]) {
    await assert.rejects(resolve([dispatch, status(change)]), /Native run, commit or attempt/);
  }
  for (const list of [
    jobs(),
    jobs(native, native),
    jobs({ ...native, run_attempt: 2 }),
    jobs({ ...native, labels: ['macos-15-intel'] }),
  ]) {
    await assert.rejects(resolve([dispatch, status(), list]), /native job|native runner/);
  }
  const partial = Response.json([failure], { headers: { link: '<https://api.github.com/next>; rel="next"' } });
  await assert.rejects(resolve([dispatch, status(), jobs(native), annotations(partial)]), /Incomplete/);
  await assert.rejects(
    resolve([dispatch, status(), jobs(native), annotations(new Response(null, { status: 403 }))]),
    /HTTP 403/,
  );
});

test('success cannot authorize a missing, expired, foreign or superseded ARM64 bundle', async () => {
  for (const list of [
    artifacts(),
    artifacts(bundle, bundle),
    artifacts({ ...bundle, expired: true }),
    artifacts({ ...bundle, size_in_bytes: '100' }),
    artifacts({ ...bundle, workflow_run: { ...bundle.workflow_run, id: 85 } }),
  ]) {
    await assert.rejects(resolve([dispatch, success, built, list]), /native ARM64/);
  }
  await assert.rejects(
    resolve([dispatch, success, built, artifacts(bundle), status({ run_attempt: 2 })]),
    /attempt changed/,
  );
});
