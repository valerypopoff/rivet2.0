// Manual regression coverage for the historical monorepo import and HA jobs.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { prepareMigrationHistory } from './prepare-migration-history.mjs';
import { migrationCommitParents } from '../../deploy/studio-server/migration/evidence.mjs';
import { classifyChangedPaths } from './ci-change-policy.mjs';

test('migration history prepares exact evidence from a shallow checkout without changing HEAD or fetching other refs', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'rivet-migration-history-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const remote = path.join(root, 'remote');
  const checkout = path.join(root, 'checkout');
  await fs.mkdir(remote);
  const git = (cwd, args, options = {}) =>
    execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe', ...options }).trim();
  git(remote, ['init', '--quiet']);
  git(remote, ['config', 'user.name', 'CI fixture']);
  git(remote, ['config', 'user.email', 'fixture@example.invalid']);
  await fs.writeFile(path.join(remote, 'source.txt'), 'fixture');
  git(remote, ['add', '.']);
  git(remote, ['-c', 'commit.gpgsign=false', 'commit', '--quiet', '-m', 'source']);
  const sourceCommit = git(remote, ['rev-parse', 'HEAD']);
  const sourceTree = git(remote, ['rev-parse', 'HEAD^{tree}']);
  const sourceBlob = git(remote, ['rev-parse', 'HEAD:source.txt']);
  const commit = (tree, ...parents) =>
    git(remote, ['-c', 'commit.gpgsign=false', 'commit-tree', tree, ...parents.flatMap((sha) => ['-p', sha])], {
      input: 'fixture\n',
    });
  const base = commit(sourceTree);
  const subtree = git(remote, ['mktree'], { input: `040000 tree ${sourceTree}\tstudio-server\n` });
  const importTree = git(remote, ['mktree'], { input: `040000 tree ${subtree}\t_import\n` });
  const importCommit = commit(importTree, base, sourceCommit);
  const currentBlob = git(remote, ['hash-object', '-w', '--stdin'], { input: 'current content' });
  const currentTree = git(remote, ['mktree'], { input: `100644 blob ${currentBlob}\tsource.txt\n` });
  const migrationCommit = commit(currentTree, importCommit);
  let latest = migrationCommit;
  for (let index = 0; index < 5; index++) latest = commit(currentTree, latest);
  git(remote, ['update-ref', 'refs/heads/main', latest]);
  git(remote, ['update-ref', 'refs/heads/unrelated', base]);
  git(remote, ['update-ref', 'refs/tags/unrelated', base]);
  git(remote, ['config', 'uploadpack.allowFilter', 'true']);
  git(root, [
    'clone',
    '--quiet',
    '--filter=blob:none',
    '--depth=1',
    '--no-tags',
    '--branch',
    'main',
    pathToFileURL(remote).href,
    checkout,
  ]);
  assert.equal(git(checkout, ['rev-parse', '--is-shallow-repository']), 'true');
  assert.throws(() =>
    git(checkout, ['cat-file', '-e', migrationCommit], {
      env: { ...process.env, GIT_ALLOW_PROTOCOL: '' },
    }),
  );
  const evidence = { sourceCommit, sourceTree, importCommit, importPrefix: '_import/studio-server', migrationCommit };
  assert.deepEqual(prepareMigrationHistory({ cwd: checkout, evidence }), { fetched: true });
  assert.deepEqual(prepareMigrationHistory({ cwd: checkout, evidence }), { fetched: false });
  assert.equal(git(checkout, ['rev-parse', 'HEAD']), latest);
  assert.equal(git(checkout, ['status', '--porcelain']), '');
  assert.equal(git(checkout, ['tag', '--list']), '');
  assert.equal(git(checkout, ['branch', '-r']), 'origin/main');
  assert.deepEqual(migrationCommitParents(git(checkout, ['cat-file', 'commit', importCommit])), [base, sourceCommit]);
  assert.equal(git(checkout, ['rev-parse', `${importCommit}:_import/studio-server`]), sourceTree);
  assert.throws(
    () =>
      git(checkout, ['cat-file', '-e', sourceBlob], {
        env: { ...process.env, GIT_ALLOW_PROTOCOL: '' },
      }),
    'Historical content is unnecessary; neither inspection nor the bounded fetch may download it.',
  );
  assert.throws(
    () =>
      prepareMigrationHistory({
        cwd: checkout,
        evidence: { ...evidence, sourceTree: importTree },
        execute(args, options) {
          if (args.includes('fetch')) assert.fail('Mismatched immutable evidence must fail before any transfer.');
          return execFileSync('git', args, { cwd: checkout, ...options });
        },
      }),
    /strictly equal/,
  );
});

test('migration history bounds fetches and fails closed on missing evidence, failed transfer or invalid identities', () => {
  const evidence = {
    sourceCommit: 'a'.repeat(40),
    sourceTree: 'b'.repeat(40),
    importCommit: 'c'.repeat(40),
    migrationCommit: 'd'.repeat(40),
    importPrefix: '_import/studio-server',
  };
  assert.deepEqual(
    migrationCommitParents(
      `tree ${evidence.sourceTree}\nparent ${evidence.sourceCommit}\n\nparent ${evidence.importCommit}\n`,
    ),
    [evidence.sourceCommit],
  );
  for (const transferFails of [false, true]) {
    let fetches = 0;
    assert.throws(
      () =>
        prepareMigrationHistory({
          evidence,
          execute(args, options) {
            if (args.includes('fetch')) {
              fetches++;
              assert.deepEqual(args, [
                '-c',
                'protocol.version=2',
                'fetch',
                '--no-tags',
                '--no-recurse-submodules',
                '--filter=blob:none',
                '--depth=3',
                'origin',
                evidence.migrationCommit,
              ]);
              assert.equal(options.timeout, 180_000);
              assert.equal(options.killSignal, 'SIGKILL');
              if (transferFails) throw Error('transfer failed');
              return '';
            }
            assert.equal(options.timeout, 15_000);
            assert.equal(options.env.GIT_NO_LAZY_FETCH, '1');
            assert.equal(options.env.GIT_ALLOW_PROTOCOL, '');
            throw Error('missing evidence');
          },
        }),
      transferFails ? /transfer failed/ : /missing evidence/,
    );
    assert.equal(fetches, 1, 'A read failure never becomes an unbounded fetch/retry or a passed ledger.');
  }
  for (const key of ['sourceCommit', 'sourceTree', 'importCommit', 'migrationCommit']) {
    assert.throws(
      () =>
        prepareMigrationHistory({
          evidence: { ...evidence, [key]: 'HEAD' },
          execute: () => assert.fail('Invalid evidence must not run Git.'),
        }),
      /exact/,
    );
  }
});

test('only scheduler or chart changes select the thin cluster check', () => {
  for (const file of [
    'packages/studio-server-api/src/serve.ts',
    'packages/app/src/hooks/useRemoteExecutor.ts',
    'package.json',
    'yarn.lock',
    'deploy/studio-server/scripts/lib/proxy-bridge-access.mjs',
  ])
    assert.equal(classifyChangedPaths([file]).kubernetesScheduling, false, file);
  for (const file of [
    'deploy/studio-server/helm/templates/proxy.yaml',
    'deploy/studio-server/scripts/verify-ha-scheduling.mjs',
    'deploy/studio-server/scripts/lib/ha-scheduling-fixture.mjs',
  ])
    assert.equal(classifyChangedPaths([file]).kubernetesScheduling, true, file);
});
test('early HA inputs retain their Studio Server, image and Kubernetes classifications', () => {
  for (const file of [
    '.github/workflows/studio-server-ha-scenario.yml',
    'scripts/ci/ha-scenario-run.mjs',
    'scripts/ci/ha-candidate-admission.mjs',
    'scripts/ci/ha-browser-runtime.mjs',
  ]) {
    const selected = classifyChangedPaths([file]);
    assert.equal(selected.studioServer, true);
    assert.equal(selected.studioImages, true);
    assert.equal(selected.fullKubernetes, true);
  }
});

test('Helm values are classified as Studio Server and Kubernetes inputs', () => {
  const result = classifyChangedPaths(['deploy/studio-server/helm/rivet/values.yaml']);
  assert.equal(result.studioServer, true);
  assert.equal(result.studioImages, true);
  assert.equal(result.fullKubernetes, true);
  assert.equal(result.desktop, false);
});

test('proxy and production Compose inputs retain their image and Kubernetes classifications', () => {
  for (const changedPath of [
    'deploy/studio-server/images/proxy/default.conf.template',
    'deploy/studio-server/compose/docker-compose.yml',
    'deploy/studio-server/scripts/prod-docker.mjs',
  ]) {
    const result = classifyChangedPaths([changedPath]);
    assert.equal(result.studioImages, true, changedPath);
    assert.equal(result.fullKubernetes, true, changedPath);
  }
});
