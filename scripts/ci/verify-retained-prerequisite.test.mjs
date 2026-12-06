import assert from 'node:assert/strict';
import test from 'node:test';
import {
  readRetainedApplication,
  readRecoveryDiagnosticApplication,
  verifyRetainedPrerequisite,
} from './verify-retained-prerequisite.mjs';
import { focusedBrowserFixture } from '../../deploy/studio-server/scripts/test-fixtures/ci-retained-validation.mjs';

function fixture() {
  const { input, env, records } = focusedBrowserFixture();
  const run = {
    id: 456,
    repository: { full_name: env.GITHUB_REPOSITORY },
    head_sha: env.GITHUB_SHA,
    run_attempt: 1,
    event: 'workflow_dispatch',
    status: 'completed',
    conclusion: 'success',
    path: '.github/workflows/studio-server-retained-budget-pilot.yml',
  };
  const jobs = {
    total_count: 2,
    jobs: [
      { name: 'retained-focused-pilot', conclusion: 'success' },
      { name: 'lifecycle-source / source', conclusion: 'success' },
    ],
  };
  const archive = {
    id: 789,
    digest: 'sha256:' + 'e'.repeat(64),
    value: {
      'retained-focused/results/focused-result.json': records.result,
      'retained-focused/results/focused-settlement.json': records.settlement,
      'focused-cluster.json': records.cleanup,
    },
  };
  let reads = 0;
  return {
    input,
    env,
    run,
    jobs,
    archive,
    source: {
      verifySource(root, application, tooling) {
        assert.equal(root, process.cwd());
        assert.equal(application, input.manifest.source.sha);
        assert.equal(tooling, env.GITHUB_SHA);
      },
    },
    io: {
      async get(resource) {
        assert.ok(resource === 'actions/runs/456' || resource === 'actions/runs/456/attempts/1/jobs?per_page=100');
        return resource.endsWith('jobs?per_page=100') ? jobs : run;
      },
      async artifact(id, name, members) {
        reads++;
        assert.equal(reads, 1, 'Read the same bounded archive once');
        assert.equal(id, '456');
        assert.equal(name, 'retained-focused-browser-456-1');
        assert.deepEqual(members, Object.keys(archive.value));
        return archive;
      },
    },
  };
}

test('manual admission verifies the trusted producer, exact attempt, source, purpose and owned settlement before granting a prerequisite', async () => {
  const valid = fixture();
  assert.equal(
    (await verifyRetainedPrerequisite(valid.io, '456', valid.input, valid.env, valid.source)).releaseEligible,
    false,
  );
  const incompatible = Error('Existing application verification requires a fresh build');
  await assert.rejects(
    verifyRetainedPrerequisite(
      { get: () => assert.fail('Reject before downloading more evidence') },
      '456',
      valid.input,
      valid.env,
      {
        verifySource: () => {
          throw incompatible;
        },
      },
    ),
    (error) => error === incompatible,
  );
  for (const change of [
    (f) => {
      f.run.repository.full_name = 'foreign/rivet';
    },
    (f) => {
      f.run.head_sha = 'd'.repeat(40);
    },
    (f) => {
      f.run.path = '.github/workflows/build.yml';
    },
    (f) => {
      f.run.run_attempt = 2;
    },
    (f) => {
      f.jobs.jobs[0].conclusion = 'skipped';
    },
    (f) => {
      f.jobs.jobs[1].conclusion = 'cancelled';
    },
    (f) => {
      f.jobs.total_count++;
    },
    (f) => {
      f.archive.value['focused-cluster.json'].retainedLifecycle.settled = false;
    },
    (f) => {
      f.input.manifest = f.input.previous;
    },
  ]) {
    const invalid = fixture();
    change(invalid);
    await assert.rejects(verifyRetainedPrerequisite(invalid.io, '456', invalid.input, invalid.env, invalid.source));
  }
  await assert.rejects(verifyRetainedPrerequisite(valid.io, '', valid.input, valid.env, valid.source));
});

test('frozen application selection rejects wrong attempt and provenance before using a downloaded manifest', async () => {
  const { input } = focusedBrowserFixture();
  const run = {
    id: 123,
    repository: { full_name: 'valerypopoff/rivet2.0' },
    path: '.github/workflows/studio-server-images.yml',
    status: 'completed',
    conclusion: 'success',
    head_branch: 'main',
    head_sha: input.manifest.source.sha,
    run_attempt: 1,
  };
  const io = {
    get: async () => run,
    artifact: async (id, name, member) => {
      assert.equal(id, '123');
      assert.equal(name, `studio-server-candidate-release-manifest-123-${run.run_attempt}`);
      assert.equal(member, 'candidate-release-manifest.json');
      return { value: input.manifest };
    },
  };
  assert.deepEqual(await readRetainedApplication(io, '123'), input.manifest);
  run.run_attempt++;
  await assert.rejects(readRetainedApplication(io, '123'));
  run.run_attempt = 1;
  run.head_branch = 'develop';
  await assert.rejects(readRetainedApplication(io, '123'));
});

function recoveryCandidate() {
  const { input } = focusedBrowserFixture();
  const manifest = structuredClone(input.manifest);
  const run = {
    id: 123,
    repository: { full_name: 'valerypopoff/rivet2.0' },
    head_repository: { full_name: 'valerypopoff/rivet2.0' },
    head_branch: 'main',
    head_sha: manifest.source.sha,
    path: '.github/workflows/studio-server-images.yml',
    event: 'workflow_dispatch',
    status: 'completed',
    conclusion: 'failure',
    run_attempt: 1,
  };
  const names = ['source-contracts / source', 'Create candidate release manifest', 'Smoke candidate images'];
  for (const service of ['api', 'executor', 'proxy', 'web'])
    names.push(`build-and-push (${service}, Dockerfile)`, `Scan runtime image (${service})`);
  const jobs = {
    total_count: names.length,
    jobs: names.map((name, index) => ({
      id: index + 1,
      name,
      run_id: run.id,
      run_attempt: 1,
      head_sha: run.head_sha,
      status: 'completed',
      conclusion: 'success',
    })),
  };
  const archive = { id: 789, digest: 'sha256:' + 'e'.repeat(64), value: manifest };
  return {
    run,
    jobs,
    archive,
    io: {
      get: async (resource) => {
        assert.ok(['actions/runs/123', 'actions/runs/123/attempts/1/jobs?per_page=100'].includes(resource));
        return resource.endsWith('jobs?per_page=100') ? jobs : run;
      },
      artifact: async (id, name, member) => {
        assert.equal(id, '123');
        assert.equal(name, 'studio-server-candidate-release-manifest-123-1');
        assert.equal(member, 'candidate-release-manifest.json');
        return archive;
      },
    },
  };
}

test('recovery-only admission can observe exact built and scanned candidate bytes without qualifying the failed producer', async () => {
  const f = recoveryCandidate();
  const selected = await readRecoveryDiagnosticApplication(f.io, '123', 'recovery');
  assert.deepEqual(selected.manifest, f.archive.value);
  assert.equal(selected.recoveryInput.releaseEligible, false);
  assert.equal(selected.recoveryInput.producer.runId, '123');
  assert.equal(selected.recoveryInput.producer.runAttempt, 1);
  assert.deepEqual(selected.recoveryInput.artifact, { id: 789, digest: f.archive.digest });
  await assert.rejects(readRetainedApplication(f.io, '123'));
  await assert.rejects(readRecoveryDiagnosticApplication(f.io, '123', 'browser'), /recovery-only/);
});

test('recovery candidate admission rejects failed components, ambiguous jobs and mismatched artifact provenance', async () => {
  for (const mutate of [
    (f) => {
      f.run.head_repository.full_name = 'foreign/repo';
    },
    (f) => {
      f.run.status = 'in_progress';
    },
    (f) => {
      f.run.conclusion = 'cancelled';
    },
    (f) => {
      f.run.head_branch = 'develop';
    },
    (f) => {
      f.run.event = 'pull_request';
    },
    (f) => {
      f.jobs.total_count++;
    },
    (f) => {
      f.jobs.jobs[0].conclusion = 'failure';
    },
    (f) => {
      f.jobs.jobs[3].run_attempt = 2;
    },
    (f) => {
      f.jobs.jobs[4].head_sha = 'd'.repeat(40);
    },
    (f) => {
      f.jobs.jobs.push({ ...f.jobs.jobs[3], id: 99 });
      f.jobs.total_count++;
    },
    (f) => {
      f.jobs.jobs.splice(3, 1);
      f.jobs.total_count--;
    },
    (f) => {
      f.archive.digest = 'unverified';
    },
    (f) => {
      f.archive.value.evidence.candidate.runAttempt = 2;
    },
  ]) {
    const f = recoveryCandidate();
    mutate(f);
    await assert.rejects(readRecoveryDiagnosticApplication(f.io, '123', 'recovery'));
  }
});
