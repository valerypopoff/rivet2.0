import assert from 'node:assert/strict';
import test from 'node:test';
import { readRetainedApplication, verifyRetainedPrerequisite } from './verify-retained-prerequisite.mjs';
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
