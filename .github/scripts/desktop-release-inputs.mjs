import assert from 'node:assert/strict';
import { appendFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export function requireId(value, label) {
  assert.ok(
    typeof value === 'string' && /^[1-9]\d*$/.test(value) && Number.isSafeInteger(Number(value)),
    `Missing or invalid ${label}.`,
  );
}

// Job outputs cross a runner boundary. Require an explicit source and keep the
// artifact ID paired with its producing run, even on a publication-only retry.
export function releaseInputs(jobs, releaseId) {
  const plan = jobs['release-plan'].outputs;
  assert.ok(['true', 'false'].includes(plan.native), 'Missing desktop release plan.');
  const full = plan.native === 'true';
  for (const job of [
    'build-desktop-web',
    'verify-ai-graph-builder-assets',
    'build-windows',
    'build-macos-intel',
    'resolve-arm64',
  ]) {
    assert.equal(jobs[job].result, full ? 'success' : 'skipped', `Unexpected result for ${job}.`);
  }

  const intel = jobs['build-arm64-on-intel'];
  if (!full) {
    assert.equal(intel.result, 'skipped');
    assert.match(plan.desktop_commit, /^[a-f0-9]{40}$/, 'Missing published desktop baseline.');
    return;
  }

  const frontend = jobs['build-desktop-web'].outputs;
  requireId(releaseId, 'desktop release run ID');
  requireId(frontend.build_run_id, 'Build run ID');
  requireId(frontend.build_run_attempt, 'Build attempt');
  const { source, run_id, artifact_id } = jobs['resolve-arm64'].outputs;
  if (source === 'intel') {
    assert.equal(intel.result, 'success', 'Missing successful Intel cross-build.');
    assert.ok(!run_id && !artifact_id, 'Conflicting native and Intel ARM64 results.');
    requireId(intel.outputs.artifact_id, 'Intel-built ARM64 artifact ID');
    return { run_id: releaseId, artifact_id: intel.outputs.artifact_id };
  }

  assert.equal(source, 'native', 'Missing Apple Silicon build source.');
  assert.equal(intel.result, 'skipped', 'Unexpected Intel cross-build.');
  requireId(run_id, 'native run ID');
  requireId(artifact_id, 'native ARM64 artifact ID');
  assert.notEqual(run_id, releaseId, 'Native ARM64 requires an independent run.');
  return { run_id, artifact_id };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const bundle = releaseInputs(JSON.parse(process.env.RELEASE_JOBS), process.env.GITHUB_RUN_ID);
  if (bundle) appendFileSync(process.env.GITHUB_OUTPUT, `run_id=${bundle.run_id}\nartifact_id=${bundle.artifact_id}\n`);
}
