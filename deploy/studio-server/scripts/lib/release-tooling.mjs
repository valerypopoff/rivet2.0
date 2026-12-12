import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';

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

// Legacy manifest validation for the recording maintenance reader.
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

export function releaseToolingSource(manifest) {
  const tooling = manifest.evidence.runtimeControl?.qualification?.tooling;
  return tooling ? assertToolingIdentity(tooling).sourceSha : manifest.source.sha;
}
