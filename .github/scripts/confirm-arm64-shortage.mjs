import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const acquisitionFailure = 'The job was not acquired by Runner of type hosted even after multiple attempts';

// continue-on-error can mask the native job's result. Only GitHub's record
// for this exact attempt may authorize an automatic cross-build.
export async function confirmArm64Shortage(env, request = fetch) {
  const { GITHUB_RUN_ID, GITHUB_RUN_ATTEMPT, GITHUB_SHA, CHANNEL_LABEL } = env;
  async function get(path) {
    const response = await request(`${env.GITHUB_API_URL}/repos/${env.GITHUB_REPOSITORY}/${path}`, {
      headers: { Authorization: `Bearer ${env.GITHUB_TOKEN}`, Accept: 'application/vnd.github+json' },
      redirect: 'error',
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) throw new Error(`Could not verify runner allocation: GitHub returned HTTP ${response.status}.`);
    // A later page could contain a conflicting failure or another matching job.
    assert.ok(!response.headers.get('link')?.includes('rel="next"'), 'Incomplete runner evidence from GitHub.');
    return response.json();
  }

  const { jobs, total_count } = await get(`actions/runs/${GITHUB_RUN_ID}/attempts/${GITHUB_RUN_ATTEMPT}/jobs?per_page=100`);
  assert.equal(jobs.length, total_count, 'Incomplete release job list.');
  const matches = jobs.filter((job) => job.name === `release / ${CHANNEL_LABEL} macOS Apple Silicon desktop bundle`);
  assert.equal(matches.length, 1, 'Expected one native Apple Silicon job in the current release attempt.');
  const [job] = matches;
  assert.equal(String(job.run_id), GITHUB_RUN_ID, 'Wrong release run.');
  assert.equal(String(job.run_attempt), GITHUB_RUN_ATTEMPT, 'Wrong release attempt.');
  assert.equal(job.head_sha, GITHUB_SHA, 'Wrong release commit.');
  assert.deepEqual(job.labels, ['macos-15'], 'Unexpected native runner labels.');
  assert.ok(Number.isSafeInteger(job.id) && job.id > 0, 'Invalid native job ID.');
  assert.ok(
    job.status === 'completed' && ['cancelled', 'failure'].includes(job.conclusion),
    'Expected a cancelled or failed Apple Silicon job.',
  );
  assert.ok(job.runner_id === 0 && !job.runner_name, 'Native runner was assigned or its status is unknown.');
  assert.deepEqual(job.steps, [], 'Native steps ran or their status is unknown. Inspect the native job.');
  const annotations = await get(`check-runs/${job.id}/annotations?per_page=100`);
  const failures = annotations.filter(({ annotation_level }) => annotation_level === 'failure');
  assert.ok(
    failures.length > 0 && failures.every(({ message }) => message === acquisitionFailure),
    'GitHub did not confirm runner acquisition as the sole failure. Refusing to skip native tests.',
  );
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await confirmArm64Shortage(process.env);
  console.warn('::warning::GitHub could not allocate an Apple Silicon runner. Building ARM64 on Intel without ARM runtime tests.');
}
