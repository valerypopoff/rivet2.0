import assert from 'node:assert/strict';
import { appendFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { requireId } from './desktop-release-inputs.mjs';

const workflow = 'desktop-release.yml';
const acquisitionFailure = 'The job was not acquired by Runner of type hosted even after multiple attempts';
const validId = (id) => Number.isSafeInteger(id) && id > 0;
const pendingStatuses = new Set(['requested', 'queued', 'waiting', 'pending', 'in_progress']);

function github(env, request, wait) {
  const headers = {
    Authorization: `Bearer ${env.GITHUB_TOKEN}`,
    Accept: 'application/vnd.github+json',
    'Content-Type': 'application/json',
    // This version returns the new run ID directly from dispatch.
    'X-GitHub-Api-Version': '2026-03-10',
  };
  return async (path, body) => {
    const url = `${env.GITHUB_API_URL}/repos/${env.GITHUB_REPOSITORY}/${path}`;
    for (let attempt = 1; ; attempt++) {
      // Never replay a dispatch. A lost response may still have started a build.
      const retry = !body && attempt < 3;
      let response;
      try {
        response = await request(url, {
          method: body ? 'POST' : 'GET',
          headers,
          body: JSON.stringify(body),
          redirect: 'error',
          signal: AbortSignal.timeout(30_000),
        });
      } catch (error) {
        if (!retry || !(error.name === 'TimeoutError' || error.cause?.code)) throw error;
        await wait(5000);
        continue;
      }
      if (response.ok) {
        assert.ok(!response.headers.get('link')?.includes('rel="next"'), 'Incomplete GitHub evidence.');
        return response.status === 204 ? {} : response.json();
      }
      await response.body?.cancel();
      if (!retry || ![404, 429, 500, 502, 503, 504].includes(response.status)) {
        throw new Error(`GitHub ${path} returned HTTP ${response.status}.`);
      }
      const retryAfter = Number(response.headers.get('retry-after')) || 0;
      await wait(Math.max(5000, retryAfter * 1000));
    }
  };
}

export async function resolveArm64(env, request = fetch, wait = sleep) {
  const api = github(env, request, wait);
  const { GITHUB_SHA: sha, GITHUB_REF: ref, BUILD_RUN_ID: build, BUILD_RUN_ATTEMPT: attempt } = env;
  assert.ok(['refs/heads/main', 'refs/heads/develop'].includes(ref), 'Expected a release branch.');
  assert.match(sha, /^[a-f0-9]{40}$/);
  requireId(build, 'Build run ID');
  requireId(attempt, 'Build attempt');
  const branch = ref.slice('refs/heads/'.length);
  const { workflow_run_id: id } = await api(`actions/workflows/${workflow}/dispatches`, {
    ref: branch,
    inputs: { source_sha: sha, build_run_id: build, build_run_attempt: attempt },
  });
  assert.ok(validId(id), 'Missing dispatch run ID. Inspect Actions before retrying.');
  if (env.GITHUB_STEP_SUMMARY) {
    const url = `${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}/actions/runs/${id}`;
    appendFileSync(env.GITHUB_STEP_SUMMARY, `[Native Apple Silicon build](${url})\n`);
  }

  const path = `actions/runs/${id}`;
  async function readRun() {
    const run = await api(path);
    assert.ok(
      run.id === id &&
        run.run_attempt === 1 &&
        run.path === `.github/workflows/${workflow}` &&
        run.event === 'workflow_dispatch' &&
        run.head_branch === branch &&
        run.head_sha === sha &&
        run.repository?.full_name === env.GITHUB_REPOSITORY &&
        validId(run.repository.id) &&
        run.head_repository?.id === run.repository.id,
      'Native run, commit or attempt changed. Rerun the parent release.',
    );
    return run;
  }

  // The parent job timeout bounds the wait, including time queued for macOS.
  let run = await readRun();
  while (run.status !== 'completed') {
    assert.ok(pendingStatuses.has(run.status) && run.conclusion === null, 'Unexpected native run status.');
    await wait(20_000);
    run = await readRun();
  }
  const job = await nativeJob(api, run);
  const result =
    run.conclusion === 'success' ? await nativeBundle(api, run, job) : await confirmedShortage(api, run, job);

  // Artifacts and annotations must still belong to the completed first attempt.
  const final = await readRun();
  assert.ok(
    final.status === 'completed' && final.conclusion === run.conclusion,
    'Native result changed during verification.',
  );
  return result;
}

async function nativeJob(api, run) {
  const { jobs, total_count } = await api(`actions/runs/${run.id}/attempts/1/jobs?per_page=100`);
  assert.equal(jobs.length, total_count, 'Incomplete native job list.');
  const active = jobs.filter((job) => job.conclusion !== 'skipped');
  assert.equal(active.length, 1, 'Expected one native job.');
  const [job] = active;
  assert.ok(
    job.name === 'Native Apple Silicon' &&
      validId(job.id) &&
      job.run_id === run.id &&
      job.run_attempt === 1 &&
      job.head_sha === run.head_sha &&
      job.status === 'completed',
    'Unexpected native job identity or status.',
  );
  assert.deepEqual(job.labels, ['macos-15'], 'Unexpected native runner labels.');

  return job;
}

async function nativeBundle(api, run, job) {
  assert.equal(job.conclusion, 'success', 'Native build did not succeed.');
  const { artifacts, total_count } = await api(`actions/runs/${run.id}/artifacts?per_page=100`);
  assert.equal(artifacts.length, total_count, 'Incomplete native artifact list.');
  const bundles = artifacts.filter((artifact) => artifact.name === 'rivet-native-macos-aarch64-bundles');
  assert.equal(bundles.length, 1, 'Expected one native ARM64 bundle.');
  const [bundle] = bundles;
  const owner = bundle.workflow_run;
  assert.ok(
    validId(bundle.id) &&
      bundle.expired === false &&
      Number.isSafeInteger(bundle.size_in_bytes) &&
      bundle.size_in_bytes > 0 &&
      owner?.id === run.id &&
      owner.head_sha === run.head_sha &&
      owner.head_branch === run.head_branch &&
      owner.repository_id === run.repository.id &&
      owner.head_repository_id === run.repository.id,
    'Invalid native ARM64 artifact or owner.',
  );
  return { source: 'native', run_id: run.id, artifact_id: bundle.id };
}

async function confirmedShortage(api, run, job) {
  assert.ok(
    ['failure', 'cancelled'].includes(run.conclusion) &&
      ['failure', 'cancelled'].includes(job.conclusion) &&
      job.runner_id === 0 &&
      (job.runner_name === '' || job.runner_name === null) &&
      Array.isArray(job.steps) &&
      job.steps.length === 0,
    'Native build failed or started. Refusing to bypass native tests.',
  );
  const annotations = await api(`check-runs/${job.id}/annotations?per_page=100`);
  const failures = annotations.filter(({ annotation_level }) => !['warning', 'notice'].includes(annotation_level));
  assert.ok(
    failures.length > 0 &&
      failures.every(({ annotation_level, message }) => annotation_level === 'failure' && message === acquisitionFailure),
    'GitHub did not confirm runner acquisition as the sole failure. Refusing to skip native tests.',
  );
  return { source: 'intel' };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const result = await resolveArm64(process.env);
  if (result.source === 'intel') {
    console.warn(
      '::warning::GitHub could not allocate an Apple Silicon runner. Building ARM64 on Intel without ARM runtime tests.',
    );
    appendFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      'GitHub could not assign a runner. Using Intel for ARM64 without native runtime tests.\n',
    );
  }
  for (const [key, value] of Object.entries(result)) appendFileSync(process.env.GITHUB_OUTPUT, `${key}=${value}\n`);
}
