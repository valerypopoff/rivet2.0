import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  assertRepositoryPolicyRegistration,
  repositoryPolicyCommands,
  repositoryPolicyEntry,
  runRepositoryPolicy,
} from './repository-policy.mjs';

test('documentation links use Git paths even when a retired directory still exists locally', (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'rivet-doc-links-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  execFileSync('git', ['init', '--quiet'], { cwd });
  const checker = join(cwd, 'scripts/checks/check-doc-links.mjs');
  mkdirSync(join(cwd, 'scripts/checks'), { recursive: true });
  copyFileSync(new URL('../checks/check-doc-links.mjs', import.meta.url), checker);
  mkdirSync(join(cwd, 'retired'));
  mkdirSync(join(cwd, 'docs'));
  writeFileSync(join(cwd, 'docs/guide.md'), '# Guide');
  execFileSync('git', ['add', 'docs/guide.md'], { cwd });
  writeFileSync(join(cwd, 'README.md'), '[Docs](docs/) [Guide](docs/guide.md) [Old](retired/)');
  const result = spawnSync(process.execPath, [checker], { cwd, encoding: 'utf8' });
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /broken local link retired\//);
  assert.doesNotMatch(result.stderr, /broken local link docs\//);
});

test('Build policy registration cannot be omitted, substituted or masked', () => {
  const root = `node ${repositoryPolicyEntry} && yarn later`;
  assert.doesNotThrow(() => assertRepositoryPolicyRegistration(root));
  assert.doesNotThrow(() => assertRepositoryPolicyRegistration(root.replaceAll(' && ', '\n&&\n')));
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
    assert.throws(() => assertRepositoryPolicyRegistration(bad));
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
