import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import {
  buildSelection,
  classifyChangedPaths,
  listChangedPaths,
  ensureDiffCommits,
  resolveDiffRange,
  selectBuildJobs,
} from './ci-change-policy.mjs';

test('pull requests classify the tested merge tree relative to the base', () => {
  const pr = { base: { sha: 'base' }, head: { sha: 'head' } };
  assert.deepEqual(
    resolveDiffRange('pull_request', { pull_request: pr }, { GITHUB_REF: 'refs/pull/123/merge', GITHUB_SHA: 'merge' }),
    ['base', 'merge'],
  );
});

test('build skips only independent suites and keeps manual, unknown and empty changes conservative', () => {
  const both = { product: true, workspace: true, studio: true, audits: true };
  assert.deepEqual(buildSelection(['developer-docs/studio-server/release.md', 'README.md', 'AGENTS.md']), {
    product: false,
    workspace: false,
    studio: false,
    audits: false,
  });
  assert.deepEqual(buildSelection(['packages/studio-server-api/src/server.ts', 'developer-docs/test.md']), {
    ...both,
    workspace: false,
  });
  assert.deepEqual(buildSelection(['deploy/studio-server/helm/values.yaml']), { ...both, workspace: false });
  assert.deepEqual(buildSelection(['packages/docs/docs/x.md', 'packages/cli/src/file.ts']), { ...both, studio: false });
  assert.deepEqual(buildSelection(['packages/cli/package.json']), both);
  assert.deepEqual(buildSelection(['packages/studio-server-web/src/test.ts', 'packages/core/src/index.ts']), both);
  assert.deepEqual(buildSelection(['developer-docs/x.md'], true), both);
  assert.deepEqual(buildSelection(['scripts/new-script.mjs']), both);
  assert.deepEqual(buildSelection([]), both);
});

test('release orchestration alone runs static validation and independent deploy tests', () => {
  const files = [
    ...['deploy', 'smoke', 'images'].flatMap((name) => [
      `deploy/studio-server/${name}.mjs`,
      `deploy/studio-server/${name}.test.mjs`,
    ]),
    'deploy/studio-server/installations/staging-support.yaml',
    'deploy/studio-server/fixtures/ci-smoke.rivet-project',
    '.github/workflows/deploy-studio-server.yml',
    '.github/workflows/studio-server-images.yml',
  ];
  for (const paths of [...files.map((file) => [file]), [...files, 'developer-docs/studio-server/release.md']]) {
    assert.deepEqual(buildSelection(paths), { product: true, workspace: false, studio: false, audits: false });
    assert.equal(classifyChangedPaths(paths).deployTooling, true);
  }
});

test('a mixed release diff, forced run or empty diff keeps all checks', () => {
  const deploy = 'deploy/studio-server/deploy.mjs';
  const all = { product: true, workspace: true, studio: true, audits: true };
  for (const path of [
    'packages/app/src/App.tsx',
    'deploy/studio-server/helm/templates/proxy-deployment.yaml',
    'deploy/studio-server/images/api/Dockerfile',
    'deploy/studio-server/installations-other/file',
    'yarn.lock',
    'unknown',
  ]) {
    assert.deepEqual(buildSelection([deploy, path]), all, path);
  }
  assert.deepEqual(buildSelection([deploy], true), all);
  assert.deepEqual(buildSelection([]), all);
});

test('only develop pushes can skip tests without a matching merge', () => {
  const files = ['scripts/ci/ci-change-policy.mjs'];
  const develop = { eventName: 'push', ref: 'refs/heads/develop' };
  const light = selectBuildJobs(files, develop);
  assert.deepEqual(light, {
    product: true,
    workspace: true,
    studio: false,
    tests: false,
    audits: false,
    deploy_tooling: false,
  });
  for (const options of [
    { ...develop, eventName: 'pull_request' },
    { ...develop, eventName: 'workflow_dispatch', full: true },
    { ...develop, ref: 'refs/heads/main' },
    { ...develop, full: true },
  ])
    assert.ok(Object.values(selectBuildJobs(files, options)).every(Boolean));
  const deploy = ['deploy/studio-server/deploy.mjs'];
  assert.equal(selectBuildJobs(deploy, develop).deploy_tooling, false);
  assert.equal(selectBuildJobs(deploy, { eventName: 'pull_request' }).deploy_tooling, true);
});

test('main verifies direct, squash, changed, missing-parent and multi-commit pushes in full', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rivet-merge-ci-'));
  const origin = path.join(root, 'origin');
  const checkout = path.join(root, 'checkout');
  fs.mkdirSync(origin);
  const git = (...args) =>
    execFileSync('git', args, { cwd: origin, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  try {
    git('init', '--quiet');
    git('config', 'user.name', 'CI fixture');
    git('config', 'user.email', 'ci@example.invalid');
    const tree = git('write-tree');
    const base = git('commit-tree', tree, '-m', 'base');
    fs.writeFileSync(path.join(origin, 'change'), 'reviewed');
    git('add', 'change');
    const reviewed = git('write-tree');
    const head = git('commit-tree', reviewed, '-p', base, '-m', 'head');
    const merge = git('commit-tree', reviewed, '-p', base, '-p', head, '-m', 'merge');
    const changed = git('commit-tree', tree, '-p', base, '-p', head, '-m', 'changed');
    git('update-ref', 'HEAD', merge);
    const select = (tip, before = base, cwd = origin) =>
      selectBuildJobs(['packages/core/src/index.ts'], {
        eventName: 'push',
        ref: 'refs/heads/main',
        range: [before, tip],
        cwd,
      });
    for (const selected of [select(head), select(changed), select(merge, head), select('0'.repeat(40))])
      assert.ok(Object.values(selected).every(Boolean));
    git('clone', '--quiet', '--no-local', '--depth=1', pathToFileURL(origin).href, checkout);
    assert.ok(Object.values(select(merge, base, checkout)).every(Boolean));
    git('-C', checkout, 'fetch', '--quiet', '--depth=2', 'origin');
    assert.deepEqual(select(merge, base, checkout), {
      product: true,
      workspace: true,
      studio: false,
      tests: false,
      audits: false,
      deploy_tooling: false,
    });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('deployment changes include CI helpers and the schema manifest source', () => {
  for (const file of [
    'deploy/studio-server/smoke.mjs',
    '.github/workflows/build.yml',
    'scripts/ci/install-native-provider-tools.sh',
    'scripts/ci/scan-container-images.mjs',
    'packages/studio-server-api/src/routes/workflows/managed/schema-migrations.ts',
  ])
    assert.equal(classifyChangedPaths([file]).deployTooling, true);
  for (const file of [
    'packages/studio-server-api/src/server.ts',
    'developer-docs/studio-server/release.md',
    'package.json',
  ])
    assert.equal(classifyChangedPaths([file]).deployTooling, false);
});

test('shallow classification fetches exact distant endpoints without downloading intervening history', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rivet-shallow-ci-'));
  const origin = path.join(root, 'origin');
  const checkout = path.join(root, 'checkout');
  fs.mkdirSync(origin);
  const git = (cwd, ...args) =>
    execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, GIT_NO_LAZY_FETCH: '1' },
    }).trim();
  try {
    git(origin, 'init', '--quiet');
    git(origin, 'config', 'user.name', 'CI fixture');
    git(origin, 'config', 'user.email', 'ci@example.invalid');
    git(origin, 'config', 'uploadpack.allowFilter', 'true');
    const commits = [];
    for (let index = 0; index < 5; index++) {
      fs.writeFileSync(path.join(origin, `fixture-${index}.txt`), String(index));
      git(origin, 'add', '.');
      git(origin, '-c', 'commit.gpgsign=false', 'commit', '--quiet', '-m', `fixture ${index}`);
      commits.push(git(origin, 'rev-parse', 'HEAD'));
    }
    git(
      root,
      'clone',
      '--quiet',
      '--no-local',
      '--no-checkout',
      '--depth=1',
      '--filter=blob:none',
      pathToFileURL(origin).href,
      checkout,
    );
    // The runner has already checked out its visible files before classification.
    // Seed that one blob locally so fixture setup never needs a lazy fetch.
    git(checkout, 'hash-object', '-w', path.join(origin, 'fixture-4.txt'));
    git(checkout, 'sparse-checkout', 'set', '--no-cone', '/fixture-4.txt');
    git(checkout, 'checkout', '--quiet', 'HEAD');
    // test-style: fixture-read: Check the visible file written in this test's temporary Git repository.
    assert.equal(fs.readFileSync(path.join(checkout, 'fixture-4.txt'), 'utf8'), '4');
    assert.equal(fs.existsSync(path.join(checkout, 'fixture-1.txt')), false);
    assert.throws(() => git(checkout, 'cat-file', '-e', commits[0]));
    assert.throws(() => ensureDiffCommits(commits[0], '--all', checkout), /full commit SHAs/);
    assert.throws(() => git(checkout, 'cat-file', '-e', commits[0]), 'Validate both endpoints before fetching.');
    ensureDiffCommits(commits[0], commits[4], checkout);
    assert.deepEqual(listChangedPaths(commits[0], commits[4], checkout), [
      'fixture-1.txt',
      'fixture-2.txt',
      'fixture-3.txt',
      'fixture-4.txt',
    ]);
    assert.equal(git(checkout, 'rev-parse', 'HEAD'), commits[4], 'Fetching cannot change the tested checkout.');
    assert.equal(git(checkout, 'rev-list', '--count', commits[0], commits[4]), '2');
    assert.throws(() => git(checkout, 'cat-file', '-e', `${commits[0]}:fixture-0.txt`), 'Diff needs no source blobs.');
    // Both endpoints already exist: a second invocation needs no remote.
    git(checkout, 'remote', 'remove', 'origin');
    ensureDiffCommits(commits[0], commits[4], checkout);
    assert.throws(() => ensureDiffCommits('--all', commits[4], checkout), /full commit SHAs/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('deleted and moved deployment files still require verification of their original location', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'rivet-ci-changes-'));
  const git = (...args) => execFileSync('git', args, { cwd: directory, encoding: 'utf8' }).trim();
  try {
    git('init', '--quiet');
    git('config', 'user.name', 'CI fixture');
    git('config', 'user.email', 'ci@example.invalid');
    const original = 'deploy/studio-server/kubernetes-test/fixture.yaml';
    fs.mkdirSync(path.dirname(path.join(directory, original)), { recursive: true });
    fs.writeFileSync(path.join(directory, original), 'fixture\n');
    git('add', '.');
    git('-c', 'commit.gpgsign=false', 'commit', '--quiet', '-m', 'fixture');
    const base = git('rev-parse', 'HEAD');
    fs.renameSync(path.join(directory, original), path.join(directory, 'moved.yaml'));
    git('add', '-A');
    git('-c', 'commit.gpgsign=false', 'commit', '--quiet', '-m', 'move fixture');
    const moved = listChangedPaths(base, 'HEAD', directory);
    assert.ok(moved.includes(original));
    assert.ok(moved.includes('moved.yaml'));
    assert.equal(classifyChangedPaths(moved).deployTooling, true);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('Yarn runtime changes select dependent packages and deploy fixtures select deployment tests', () => {
  const yarn = classifyChangedPaths(['.yarn/releases/yarn-4.17.1.cjs']);
  assert.equal(yarn.studioServer, true);
  assert.equal(yarn.desktop, true);
  assert.equal(yarn.npm, true);
  assert.equal(
    classifyChangedPaths(['deploy/studio-server/kubernetes-test/local-dependencies.yaml']).deployTooling,
    true,
  );
});

test('Studio Server application changes do not trigger desktop or npm releases', () => {
  assert.deepEqual(classifyChangedPaths(['packages/studio-server-api/src/server.ts']), {
    deployTooling: false,
    studioServer: true,
    studioImages: true,
    desktop: false,
    npm: false,
    fullKubernetes: false,
    kubernetesScheduling: false,
  });
});

test('shared runtime changes trigger every dependent deliverable', () => {
  assert.deepEqual(classifyChangedPaths(['packages/core/src/index.ts']), {
    deployTooling: false,
    studioServer: true,
    studioImages: true,
    desktop: true,
    npm: true,
    fullKubernetes: false,
    kubernetesScheduling: false,
  });
});

test('desktop application changes trigger its hosted and desktop consumers', () => {
  assert.deepEqual(classifyChangedPaths(['packages/app/src/App.tsx']), {
    deployTooling: false,
    studioServer: true,
    studioImages: true,
    desktop: true,
    npm: false,
    fullKubernetes: false,
    kubernetesScheduling: false,
  });
});

test('public documentation changes trigger only the desktop documentation release', () => {
  assert.deepEqual(classifyChangedPaths(['packages/docs/docs/intro.md']), {
    deployTooling: false,
    studioServer: false,
    studioImages: false,
    desktop: true,
    npm: false,
    fullKubernetes: false,
    kubernetesScheduling: false,
  });
});

test('publishable CLI changes trigger npm without rebuilding desktop or Studio Server images', () => {
  assert.deepEqual(classifyChangedPaths(['packages/cli/src/index.ts']), {
    deployTooling: false,
    studioServer: false,
    studioImages: false,
    desktop: false,
    npm: true,
    fullKubernetes: false,
    kubernetesScheduling: false,
  });
});

test('developer documentation does not launch release workflows', () => {
  assert.deepEqual(classifyChangedPaths(['developer-docs/BUILD-AND-CI.md']), {
    deployTooling: false,
    studioServer: false,
    studioImages: false,
    desktop: false,
    npm: false,
    fullKubernetes: false,
    kubernetesScheduling: false,
  });
});
