import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createDeadline } from './qualification-capacity-wait.mjs';
import { preparationExec, releaseArtifactReader } from './prepare-qualification-packet.mjs';
import { assertToolingCompatibleSource } from '../../deploy/studio-server/scripts/lib/release-tooling.mjs';
import {
  focusedInputBinding,
  assertFocusedBrowserPrerequisite,
} from '../../deploy/studio-server/scripts/lib/ci-retained-evidence.mjs';

const repository = 'valerypopoff/rivet2.0';
const workflow = '.github/workflows/studio-server-retained-budget-pilot.yml';
const members = [
  'retained-focused/results/focused-result.json',
  'retained-focused/results/focused-settlement.json',
  'focused-cluster.json',
];

function assertRun(run, id, file) {
  assert.equal(String(run.id), id);
  assert.equal(run.repository.full_name, repository);
  assert.equal(run.path, file);
  assert.equal(run.status, 'completed');
  assert.equal(run.conclusion, 'success');
  assert.ok(Number.isSafeInteger(run.run_attempt) && run.run_attempt > 0);
  assert.match(run.head_sha, /^[a-f0-9]{40}$/);
}

export async function readRetainedApplication(io, id) {
  assert.match(id, /^[1-9][0-9]*$/);
  const run = await io.get(`actions/runs/${id}`);
  assertRun(run, id, '.github/workflows/studio-server-images.yml');
  assert.equal(run.head_branch, 'main');
  const artifact = await io.artifact(
    id,
    `studio-server-candidate-release-manifest-${id}-${run.run_attempt}`,
    'candidate-release-manifest.json',
  );
  const manifest = artifact.value;
  assert.equal(manifest.source.repository, repository);
  assert.equal(manifest.source.sha, run.head_sha);
  assert.equal(manifest.evidence.candidate.runId, id);
  assert.equal(manifest.evidence.candidate.runAttempt, run.run_attempt);
  return manifest;
}

/** Read-only admission. A protocol-zero diagnostic never substitutes for the
 * later exact-source published actor proof, protected staging or approval. */
export async function verifyRetainedPrerequisite(
  io,
  id,
  input,
  env,
  { verifySource = assertToolingCompatibleSource } = {},
) {
  assert.match(id, /^[1-9][0-9]*$/);
  // A historical image pair can answer a diagnostic question without being
  // eligible for publication under the current source/verification contracts.
  verifySource(process.cwd(), input.manifest.source.sha, env.GITHUB_SHA);
  const run = await io.get(`actions/runs/${id}`);
  assertRun(run, id, workflow);
  assert.equal(run.event, 'workflow_dispatch');
  assert.equal(run.head_sha, env.GITHUB_SHA, 'The browser diagnostic tested another tooling source');
  const jobs = await io.get(`actions/runs/${id}/attempts/${run.run_attempt}/jobs?per_page=100`);
  assert.equal(jobs.jobs.length, jobs.total_count, 'Incomplete prerequisite job inventory');
  const diagnostic = jobs.jobs.filter((job) => job.name === 'retained-focused-pilot');
  assert.equal(diagnostic.length, 1);
  assert.equal(diagnostic[0].conclusion, 'success', 'The targeted diagnostic did not succeed');
  const source = jobs.jobs.filter((job) => job.name.startsWith('lifecycle-source / '));
  assert.ok(
    source.length > 0 && source.every((job) => job.conclusion === 'success'),
    'Source prerequisites did not succeed',
  );
  const expected = focusedInputBinding(
    { ...input, scenario: 'browser' },
    {
      ...env,
      GITHUB_REPOSITORY: repository,
      GITHUB_RUN_ID: id,
      GITHUB_RUN_ATTEMPT: String(run.run_attempt),
    },
  );
  const artifact = await io.artifact(id, `retained-focused-browser-${id}-${run.run_attempt}`, members);
  const [result, settlement, cleanup] = members.map((member) => artifact.value[member]);
  assertFocusedBrowserPrerequisite({ result, settlement, cleanup }, expected);
  return {
    protocol: 1,
    purpose: 'connected-prerequisite',
    producer: expected.producer,
    evidence: expected,
    artifact: { id: artifact.id, digest: artifact.digest },
    releaseEligible: false,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [mode, id, file, previousFile] = process.argv.slice(2);
  assert.ok(mode === 'application' || mode === 'browser');
  const deadline = createDeadline({ durationMs: 60000, label: 'Retained prerequisite' });
  try {
    const io = releaseArtifactReader(process.env.GH_TOKEN, {
      deadline,
      run: (bin, args, options) =>
        preparationExec(deadline)(bin, args, { encoding: 'utf8', stdio: 'pipe', timeout: 15000, ...options }).trimEnd(),
    });
    if (mode === 'application') {
      assert.equal(previousFile, undefined);
      const manifest = await deadline.run(() => readRetainedApplication(io, id));
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.writeFile(file, JSON.stringify(manifest), { flag: 'wx', mode: 0o600, signal: deadline.signal });
    } else {
      const [manifest, previous] = await Promise.all(
        [file, previousFile].map(async (name) =>
          JSON.parse(await fs.readFile(name, { encoding: 'utf8', signal: deadline.signal })),
        ),
      );
      const receipt = await deadline.run(() =>
        verifyRetainedPrerequisite(io, id, { manifest, previous }, process.env, {
          verifySource: (root, application, tooling) =>
            assertToolingCompatibleSource(root, application, tooling, preparationExec(deadline)),
        }),
      );
      console.log(JSON.stringify(receipt)); // Fixed identities/digests only, no capability, approval or request data.
    }
  } finally {
    deadline.dispose();
  }
}
