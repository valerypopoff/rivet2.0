import assert from 'node:assert/strict';
import test from 'node:test';
import {
  assertRepositoryPolicyRegistration,
  repositoryPolicyCommands,
  repositoryPolicyEntry,
  runRepositoryPolicy,
} from './repository-policy.mjs';

test('Build and local source policy registration cannot be omitted, substituted or masked', () => {
  const root = `node ${repositoryPolicyEntry} && yarn later`;
  const source = [[repositoryPolicyEntry], ['type-check']];
  assert.doesNotThrow(() => assertRepositoryPolicyRegistration(root, source));
  assert.doesNotThrow(() => assertRepositoryPolicyRegistration(root.replaceAll(' && ', '\n&&\n'), source));
  for (const bad of [
    '',
    'node another-policy.mjs',
    `node ${repositoryPolicyEntry} || true`,
    `${root} && node ${repositoryPolicyEntry}`,
    `${root} && node scripts/checks/new-policy.mjs`,
    `exit 0 && ${root}`,
    `${root} || true`,
    `${root} | cat`,
  ]) {
    assert.throws(() => assertRepositoryPolicyRegistration(bad, source));
  }
  for (const bad of [
    [],
    source.slice(1),
    [...source].reverse(),
    [[repositoryPolicyEntry, '--ignore-errors']],
    [source[0], source[0]],
  ]) {
    assert.throws(() => assertRepositoryPolicyRegistration(root, bad));
  }
});

test('all required cheap policies are retained in the shared list', () => {
  assert.deepEqual(repositoryPolicyCommands, [
    ['scripts/checks/check-test-style.mjs'],
    ['scripts/checks/check-pnp-install-state.mjs'],
    ['scripts/publish-npm-packages.mjs', '--check-versions'],
    ['scripts/checks/check-file-tree.mjs'],
    ['scripts/checks/check-doc-links.mjs'],
    ['scripts/checks/check-rich-text-sinks.mjs'],
    ['scripts/checks/check-ai-runtime-boundaries.mjs'],
    ['scripts/checks/check-desktop-shell-contract.mjs'],
    ['scripts/checks/check-editor-boundaries.mjs'],
    ['scripts/checks/check-ci-workflows.mjs'],
    ['scripts/checks/check-rollout-entrypoints.mjs'],
  ]);
});

test('the actual policy executor propagates a failing command without crediting completion', async () => {
  const calls = [];
  await assert.rejects(
    runRepositoryPolicy(async (args) => {
      calls.push(args);
      return { status: 1 };
    }),
  );
  assert.deepEqual(calls, [['scripts/checks/check-test-style.mjs']]);
  const reason = Error('spawn failed');
  await assert.rejects(
    runRepositoryPolicy(async () => ({ error: reason })),
    (error) => error === reason,
  );
  await assert.rejects(runRepositoryPolicy(async () => ({})));
  const successful = [];
  await runRepositoryPolicy(async (args) => {
    successful.push(args);
    return { status: 0 };
  });
  assert.deepEqual(successful, repositoryPolicyCommands);
});

test('a failure at any policy step stops every later step', async () => {
  for (let failAt = 0; failAt < repositoryPolicyCommands.length; failAt++) {
    const calls = [];
    await assert.rejects(
      runRepositoryPolicy(async (args) => {
        calls.push(args);
        return { status: calls.length - 1 === failAt ? 1 : 0 };
      }),
    );
    assert.deepEqual(calls, repositoryPolicyCommands.slice(0, failAt + 1));
  }
});
