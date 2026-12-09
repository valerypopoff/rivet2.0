import assert from 'node:assert/strict';

export const repositoryPolicyEntry = 'scripts/ci/verify-repository-policy.mjs';
export const repositoryPolicyCommands = Object.freeze([
  Object.freeze(['scripts/checks/check-test-style.mjs']),
  Object.freeze(['scripts/checks/check-pnp-install-state.mjs']),
  Object.freeze(['scripts/publish-npm-packages.mjs', '--check-versions']),
  Object.freeze(['scripts/checks/check-file-tree.mjs']),
  Object.freeze(['scripts/checks/check-doc-links.mjs']),
  Object.freeze(['scripts/checks/check-rich-text-sinks.mjs']),
  Object.freeze(['scripts/checks/check-ai-runtime-boundaries.mjs']),
  Object.freeze(['scripts/checks/check-desktop-shell-contract.mjs']),
  Object.freeze(['scripts/checks/check-editor-boundaries.mjs']),
  Object.freeze(['scripts/checks/check-ci-workflows.mjs']),
  Object.freeze(['scripts/checks/check-rollout-entrypoints.mjs']),
]);

export function assertRepositoryPolicyRegistration(rootStyle, sourceCommands) {
  const expected = `node ${repositoryPolicyEntry}`;
  const steps = String(rootStyle)
    .split(/\s*&&\s*/)
    .map((value) => value.trim().replace(/\s+/g, ' '));
  assert.ok(!/[|;`#]|\$\(|(^|[^&])&([^&]|$)/.test(String(rootStyle)), 'Root test:style must be an unmasked && chain');
  assert.equal(steps[0], expected, 'Root test:style must run repository policy first');
  assert.equal(
    steps.filter((value) => value === expected).length,
    1,
    'Root test:style must execute the shared repository policy exactly once without masking failures',
  );
  assert.deepEqual(
    sourceCommands[0],
    [repositoryPolicyEntry],
    'Source validation must execute the same repository policy before type checks and runtime work',
  );
  assert.equal(sourceCommands.filter((args) => args.includes(repositoryPolicyEntry)).length, 1);
  for (const step of steps)
    assert.ok(
      !/^node scripts\/checks\//.test(step),
      'Cheap repository checks belong in the shared policy command list, not a second root-only list',
    );
  assert.ok(!steps.includes('yarn check:file-tree'), 'File-tree policy belongs in the shared command list');
}

export async function runRepositoryPolicy(run) {
  for (const args of repositoryPolicyCommands) {
    const result = await run([...args]);
    if (result.error) throw result.error;
    assert.equal(result.status ?? result.exitCode, 0, `Repository policy failed: ${args[0]}`);
  }
}
