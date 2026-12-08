import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';

// These programs produce or accept mandatory evidence attached to the application build.
const applicationBuildChecks = new Set([
  'scripts/ci/scan-container-images.mjs',
  'scripts/ci/verify-container-scan.mjs',
  'scripts/ci/ha-candidate-admission.mjs',
  'scripts/ci/ha-scenario-run.mjs',
  'scripts/ci/ha-job-budget.mjs',
  'scripts/ci/run-retained-lifecycle.mjs',
  'deploy/studio-server/scripts/ci-retained-lifecycle.mjs',
  'deploy/studio-server/scripts/lib/ci-kind-target.mjs',
  'deploy/studio-server/scripts/kind-metrics-server.yaml',
  'deploy/studio-server/scripts/lib/ci-retained-validation.mjs',
  'deploy/studio-server/scripts/lib/ha-browser-compatibility.mjs',
  'deploy/studio-server/scripts/lib/ci-retained-recovery.mjs',
  'deploy/studio-server/scripts/lib/ci-actor-lifecycle.mjs',
  'deploy/studio-server/scripts/lib/ci-handoff-probe.mjs',
  'deploy/studio-server/scripts/lib/ci-kubernetes-toolchain.mjs',
  'scripts/ci/install-native-provider-tools.sh',
  'deploy/studio-server/scripts/kind-retained-budget.mjs',
]);

// Preserve the application tree fingerprint used in existing certificates. It
// includes the autoscaler modules shipped in the API image alongside deployment tools.
function isApplicationInput(file) {
  if (file.startsWith('deploy/studio-server/scripts/'))
    return /^deploy\/studio-server\/scripts\/lib\/(?:execution-autoscaler[^/]*|release-operation-(?:journal|state)|read-concurrently|kubernetes-response-error)\.mjs$/.test(
      file,
    );
  return !(
    [
      'developer-docs/',
      'docs/',
      'scripts/ci/',
      'deploy/studio-server/images/qualification/',
      'packages/studio-server-api/src/tests/',
    ].some((p) => file.startsWith(p)) ||
    [
      'README.md',
      'AGENTS.md',
      '.github/workflows/studio-server-qualify-release.yml',
      '.github/workflows/studio-server-runtime-qualification.yml',
      '.github/workflows/studio-server-publish-qualification-images.yml',
      '.github/workflows/studio-server-actor-recovery.yml',
      '.github/workflows/studio-server-finalize-tooling.yml',
      '.github/workflows/studio-server-retained-budget-pilot.yml',
      '.github/workflows/studio-server-source-contracts.yml',
      '.github/workflows/studio-server-verify.yml',
      '.github/workflows/studio-server-verification-jobs.yml',
      'scripts/checks/check-ci-workflows.mjs',
      'scripts/checks/check-rollout-entrypoints.mjs',
      // Desktop audit metadata cannot change the hosted application binaries.
      'security/rust-audit-exceptions.json',
      'scripts/build-and-publish-qualification-images.mjs',
      'scripts/qualification-image-publication.mjs',
      // A separately built/scanned cleanup image, never an application input.
      'deploy/studio-server/images/janitor/Dockerfile',
    ].includes(file)
  );
}

export function isToolingOnlyPath(file) {
  return !isApplicationInput(file) && !applicationBuildChecks.has(file);
}

/** Compare committed trees, not timestamps or a claim that images are unchanged.
 * Both commits are independently bound to successful main workflow runs. Only
 * the two trees are needed, so shallow fetches need not download Git history. */
export function assertToolingCompatibleSource(root, applicationSha, toolingSha, exec = execFileSync) {
  for (const sha of [applicationSha, toolingSha]) assert.match(sha ?? '', /^[a-f0-9]{40}$/);
  const applicationInputsDigest = applicationInputDigest(root, applicationSha, exec);
  const files = exec(
    'git',
    [
      '--no-replace-objects',
      '-c',
      'core.fsmonitor=false',
      'diff',
      '--name-only',
      '--no-renames',
      '-z',
      applicationSha,
      toolingSha,
      '--',
    ],
    { cwd: root, encoding: 'utf8', stdio: 'pipe', maxBuffer: 16 * 1024 * 1024 },
  )
    .split('\0')
    .filter(Boolean);
  const changed = files.filter((file) => !isToolingOnlyPath(file));
  if (changed.length) {
    const reason = changed.every((file) => applicationBuildChecks.has(file))
      ? 'Required application verification changed'
      : 'Application inputs changed';
    throw Object.assign(Error(`${reason}; build application images first: ${changed.slice(0, 8).join(', ')}`), {
      code: 'RIVET_APPLICATION_REBUILD_REQUIRED',
    });
  }
  assert.equal(applicationInputDigest(root, toolingSha, exec), applicationInputsDigest);
  return { applicationSha, toolingSha, applicationInputsDigest };
}

export function applicationInputDigest(root, sha, exec = execFileSync) {
  assert.match(sha ?? '', /^[a-f0-9]{40}$/);
  const tree = exec(
    'git',
    ['--no-replace-objects', '-c', 'core.fsmonitor=false', 'ls-tree', '-rz', '--full-tree', sha],
    { cwd: root, encoding: 'utf8', stdio: 'pipe', maxBuffer: 16 * 1024 * 1024 },
  );
  const inputs = tree
    .split('\0')
    .filter(Boolean)
    .filter((entry) => {
      assert.match(entry, /^\d{6} (?:blob|commit) [a-f0-9]{40}\t/);
      return isApplicationInput(entry.slice(entry.indexOf('\t') + 1));
    })
    .sort();
  assert.ok(inputs.length, 'Application input tree is empty');
  return 'sha256:' + createHash('sha256').update(JSON.stringify(inputs)).digest('hex');
}

export function assertToolingIdentity(value) {
  assert.deepEqual(
    Object.keys(value ?? {}).sort(),
    ['sourceSha', 'runId', 'runAttempt', 'publicationDigest', 'applicationInputsDigest'].sort(),
  );
  assert.match(value.sourceSha ?? '', /^[a-f0-9]{40}$/);
  assert.match(value.runId ?? '', /^[1-9][0-9]*$/);
  assert.ok(Number.isSafeInteger(value.runAttempt) && value.runAttempt > 0);
  assert.match(value.publicationDigest ?? '', /^sha256:[a-f0-9]{64}$/);
  assert.match(value.applicationInputsDigest ?? '', /^sha256:[a-f0-9]{64}$/);
  return { ...value };
}

export function assertToolingRun(run, { repository, sourceSha, runId }) {
  assert.match(String(runId), /^[1-9][0-9]*$/);
  assert.equal(String(run.id), String(runId));
  assert.equal(run.repository?.full_name, repository);
  assert.equal(run.head_repository?.full_name, repository);
  assert.equal(run.head_sha, sourceSha);
  assert.equal(run.head_branch, 'main');
  assert.equal(run.path, '.github/workflows/studio-server-publish-qualification-images.yml');
  assert.equal(run.event, 'workflow_dispatch');
  assert.equal(run.status, 'completed');
  assert.equal(run.conclusion, 'success');
  assert.ok(Number.isSafeInteger(run.run_attempt) && run.run_attempt > 0);
  return run;
}

const canonical = (x) =>
  Array.isArray(x)
    ? x.map(canonical)
    : x && typeof x === 'object'
      ? Object.fromEntries(
          Object.keys(x)
            .sort()
            .map((key) => [key, canonical(x[key])]),
        )
      : x;
export function toolingPublicationIdentity(publication, run, applicationInputsDigest) {
  assert.equal(publication.protocol, 1);
  assert.equal(publication.sourceSha, run.head_sha);
  assert.equal(publication.runId, String(run.id));
  assert.equal(publication.runAttempt, run.run_attempt);
  return assertToolingIdentity({
    sourceSha: publication.sourceSha,
    runId: publication.runId,
    applicationInputsDigest,
    runAttempt: publication.runAttempt,
    publicationDigest:
      'sha256:' +
      createHash('sha256')
        .update(JSON.stringify(canonical(publication)))
        .digest('hex'),
  });
}

export function releaseToolingSource(manifest) {
  const tooling = manifest.evidence.runtimeControl?.qualification?.tooling;
  return tooling ? assertToolingIdentity(tooling).sourceSha : manifest.source.sha;
}

export function operationToolingSource(operation) {
  const source = operation.qualification?.tooling?.sourceSha ?? operation.candidate.source.sha;
  assert.match(source ?? '', /^[a-f0-9]{40}$/);
  return source;
}

export function assertQualificationImageReferences(publication, repository) {
  for (const [name, image] of [
    ['qualification', publication.actor.image],
    ['qualification-minio', publication.minio.image],
    ['qualification-janitor', publication.janitor.image],
  ]) {
    const prefix = `ghcr.io/${repository.toLowerCase()}-studio-server/${name}@`;
    assert.ok(image.startsWith(prefix));
    assert.match(image.slice(prefix.length), /^sha256:[a-f0-9]{64}$/);
  }
}
