import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import test from 'node:test';
import { prepareCheckout, validateCommit } from './validate-commit.mjs';

function fixture(t, mode = 'switch-original') {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'rivet-isolated-validator-'));
  const repository = path.join(directory, 'ordinary checkout');
  fs.mkdirSync(repository);
  const git = (...args) =>
    execFileSync(
      'git',
      [
        '-c',
        'core.hooksPath=' + (process.platform === 'win32' ? 'NUL' : '/dev/null'),
        '-c',
        'user.name=Fixture',
        '-c',
        'user.email=fixture@example.test',
        ...args,
      ],
      { cwd: repository, encoding: 'utf8', stdio: 'pipe' },
    ).trim();
  git('init', '-q');
  fs.writeFileSync(path.join(repository, '.gitignore'), 'artifacts/\n');
  fs.writeFileSync(path.join(repository, 'source.txt'), 'original\n');
  git('add', '.');
  git('commit', '-qm', 'before validator');
  const base = git('rev-parse', 'HEAD');
  const scripts = path.join(repository, 'scripts', 'ci');
  fs.mkdirSync(scripts, { recursive: true });
  // test-style: fixture-read: bundle the launcher as executable fixture input;
  // the old revision deliberately lacks it and its late-loaded helpers.
  fs.copyFileSync(new URL('./validate-commit.mjs', import.meta.url), path.join(scripts, 'validate-commit.mjs'));
  fs.writeFileSync(path.join(scripts, 'late-helper.mjs'), "export const identity = 'selected commit';\n");
  fs.writeFileSync(
    path.join(scripts, 'rehearse-source-contracts.mjs'),
    `
    import fs from 'node:fs';
    import path from 'node:path';
    import { fileURLToPath } from 'node:url';
    import { execFileSync } from 'node:child_process';
    const root = fileURLToPath(new URL('../../', import.meta.url));
    const mode = ${JSON.stringify(mode)};
    const git = (args, cwd = root) => execFileSync('git', args, {cwd, encoding:'utf8', stdio:'pipe'}).trim();
    export const clientEnvironment = () => process.env;
    export async function runLocal(options) {
      fs.mkdirSync(options.output, {recursive:true});
      fs.writeFileSync(path.join(options.output, 'profile-ran'), 'yes');
      if (mode === 'switch-original') git(['checkout','--detach',${JSON.stringify(base)}], ${JSON.stringify(repository)});
      if (mode === 'dirty') fs.appendFileSync(path.join(root,'source.txt'), 'changed');
      const tree = git(['rev-parse','HEAD^{tree}']);
      if (mode === 'head-changed') git(['checkout','--detach',${JSON.stringify(base)}]);
      if (mode === 'profile-failed-evidence') fs.mkdirSync(path.join(options.output.slice(0, -'-profile'.length), 'summary.json.tmp'));
      return {outcome: mode.startsWith('profile-failed') ? 'failed' : 'passed',
        ...(['profile-failed-detail','profile-failed-evidence'].includes(mode) ? {failure:'Original profile command failure'} : {}), source:{
        sha: mode === 'wrong-receipt' ? ${JSON.stringify(base)} : options.sha, tree }};
    }
  `,
  );
  fs.writeFileSync(
    path.join(scripts, 'local-command.mjs'),
    `
    import assert from 'node:assert/strict';
    import fs from 'node:fs';
    import path from 'node:path';
    import { fileURLToPath } from 'node:url';
    const root = fileURLToPath(new URL('../../', import.meta.url));
    export async function runLocalCommand(program, args, options) {
      const helper = await import('./late-helper.mjs');
      assert.equal(helper.identity, 'selected commit');
      assert.ok(path.resolve(options.cwd).startsWith(path.resolve(root)));
      fs.appendFileSync(path.join(root,'artifacts','calls.jsonl'), JSON.stringify({program,args,cwd:options.cwd})+'\\n');
      if (options.log) fs.writeFileSync(options.log, 'output before completion\\n');
      if (${JSON.stringify(mode)}.startsWith('audit-evidence-') && args.includes('security:audit')) {
        fs.mkdirSync(path.join(path.dirname(options.log), 'summary.json.tmp'));
        if (${JSON.stringify(mode)} === 'audit-evidence-failure') throw Error('Original audit failure');
      }
      if (${JSON.stringify(mode)} === 'audit-throws' && args.includes('security:audit'))
        throw Error('Simulated audit timeout');
      return {exitCode:${mode === 'audit-failed' ? "args.includes('security:audit') ? 3 : 0" : mode === 'install-failed' ? "args.includes('install') ? 3 : 0" : '0'},stdout:'{}',stderr:''};
    }
  `,
  );
  git('add', '.');
  git('commit', '-qm', 'selected validator');
  const sha = git('rev-parse', 'HEAD');
  t.after(() => {
    assert.ok(directory.startsWith(path.join(os.tmpdir(), 'rivet-isolated-validator-')));
    fs.rmSync(directory, { recursive: true, force: true });
  });
  return { repository, directory, base, sha, git, worktreeRoot: path.join(directory, 'worktrees') };
}

test('branch switching cannot change the runner, late audit helpers or selected source', async (t) => {
  const f = fixture(t);
  const result = await validateCommit(f);
  assert.equal(result.outcome, 'passed');
  assert.equal(result.source.sha, f.sha);
  assert.equal(f.git('rev-parse', 'HEAD'), f.base);
  assert.equal(fs.existsSync(path.join(f.repository, 'scripts/ci/local-command.mjs')), false);
  assert.deepEqual(
    result.steps.map((s) => [s.name, s.status]),
    [
      ['pre-push-profile', 'passed'],
      ['audit-dependencies', 'passed'],
      ['npm-audit', 'passed'],
      ['rust-audit', 'passed'],
    ],
  );
  const calls = fs
    .readFileSync(path.join(result.checkout, 'artifacts/calls.jsonl'), 'utf8')
    .trim()
    .split('\n')
    .map(JSON.parse);
  assert.equal(calls.length, 5);
  assert.ok(calls.every((call) => call.cwd.startsWith(result.checkout)));
  assert.ok(calls.every((call) => !call.args.some((arg) => /push|workflow_dispatch/.test(arg))));
});

test('a sparse ordinary checkout cannot omit files from the validation checkout', async (t) => {
  const f = fixture(t);
  f.git('config', 'core.sparseCheckout', 'true');
  fs.writeFileSync(path.join(f.repository, '.git/info/sparse-checkout'), '/source.txt\n');
  f.git('read-tree', '-mu', 'HEAD');
  assert.equal(fs.existsSync(path.join(f.repository, 'scripts/ci/local-command.mjs')), false);
  const result = await validateCommit(f);
  assert.equal(result.outcome, 'passed');
  assert.equal(fs.existsSync(path.join(result.checkout, 'scripts/ci/local-command.mjs')), true);
  assert.equal(f.git('config', 'core.sparseCheckout'), 'true');
});

for (const [mode, message] of [
  ['audit-evidence-failure', /Original audit failure/],
  ['audit-evidence-only', /EISDIR/],
  ['profile-failed-evidence', /Original profile command failure/],
])
  test(`${mode} fails validation without masking errors or retaining signal handlers`, async (t) => {
    const f = fixture(t, mode);
    const selected = prepareCheckout(f);
    const worker = await import(pathToFileURL(path.join(selected.checkout, 'scripts/ci/validate-commit.mjs')).href);
    const before = ['SIGINT', 'SIGTERM'].map((signal) => process.listenerCount(signal));
    await assert.rejects(worker.runValidation(selected), message);
    assert.deepEqual(
      ['SIGINT', 'SIGTERM'].map((signal) => process.listenerCount(signal)),
      before,
    );
    const root = path.join(selected.checkout, 'artifacts/local-ci');
    const directory = fs.readdirSync(root).find((name) => !name.endsWith('-profile'));
    assert.equal(JSON.parse(fs.readFileSync(path.join(root, directory, 'summary.json'), 'utf8')).outcome, 'failed');
    const calls = path.join(selected.checkout, 'artifacts/calls.jsonl');
    if (mode === 'profile-failed-evidence') assert.equal(fs.existsSync(calls), false);
    else assert.equal(fs.readFileSync(calls, 'utf8').trim().split('\n').length, 2);
  });

test('failure to persist the final passed summary rejects and releases signal handlers', async (t) => {
  const f = fixture(t);
  const selected = prepareCheckout(f);
  const worker = await import(pathToFileURL(path.join(selected.checkout, 'scripts/ci/validate-commit.mjs')).href);
  const rename = fs.renameSync;
  t.mock.method(fs, 'renameSync', (from, to) => {
    if (
      path.dirname(to).startsWith(path.join(selected.checkout, 'artifacts', 'local-ci') + path.sep) &&
      path.basename(to) === 'summary.json' &&
      JSON.parse(fs.readFileSync(from, 'utf8')).outcome === 'passed'
    )
      throw Error('Final summary persistence failed');
    return rename(from, to);
  });
  const before = ['SIGINT', 'SIGTERM'].map((signal) => process.listenerCount(signal));
  await assert.rejects(worker.runValidation(selected), /Final summary persistence failed/);
  assert.deepEqual(
    ['SIGINT', 'SIGTERM'].map((signal) => process.listenerCount(signal)),
    before,
  );
  const root = path.join(selected.checkout, 'artifacts/local-ci');
  const directory = fs.readdirSync(root).find((name) => !name.endsWith('-profile'));
  const summary = JSON.parse(fs.readFileSync(path.join(root, directory, 'summary.json'), 'utf8'));
  assert.equal(summary.outcome, 'failed');
  assert.equal(summary.steps.length, 4);
  assert.ok(summary.steps.every((step) => step.status === 'passed'));
});

for (const [mode, message] of [
  ['dirty', /Validation checkout is dirty/],
  ['head-changed', /Validation checkout commit changed/],
  ['wrong-receipt', /Pre-push profile tested another source/],
  ['profile-failed', /Pre-push profile failed/],
  ['profile-failed-detail', /Original profile command failure/],
  ['audit-failed', /npm-audit failed/],
  ['install-failed', /audit-dependencies failed/],
  ['audit-throws', /Simulated audit timeout/],
])
  test(`${mode} stops validation and retains its checkout and failure evidence`, async (t) => {
    const f = fixture(t, mode);
    const selected = prepareCheckout(f);
    const worker = await import(pathToFileURL(path.join(selected.checkout, 'scripts/ci/validate-commit.mjs')).href);
    await assert.rejects(worker.runValidation(selected), message);
    const artifacts = path.join(selected.checkout, 'artifacts/local-ci');
    const directory = fs.readdirSync(artifacts).find((name) => !name.endsWith('-profile'));
    const result = JSON.parse(fs.readFileSync(path.join(artifacts, directory, 'summary.json'), 'utf8'));
    assert.equal(result.outcome, 'failed');
    assert.equal(result.steps.at(-1).status, 'failed');
    assert.equal(fs.existsSync(selected.checkout), true);
    const trace = path.join(selected.checkout, 'artifacts/calls.jsonl');
    assert.equal(fs.existsSync(trace), ['audit-failed', 'install-failed', 'audit-throws'].includes(mode));
    if (fs.existsSync(trace))
      assert.equal(fs.readFileSync(trace, 'utf8').trim().split('\n').length, mode === 'install-failed' ? 1 : 2);
    if (mode === 'audit-throws')
      assert.equal(
        fs.readFileSync(path.join(artifacts, directory, 'npm-audit.log'), 'utf8'),
        'output before completion\n',
      );
  });

test('the bootstrap rejects symbolic revisions before creating a checkout', (t) => {
  const f = fixture(t);
  assert.throws(() => prepareCheckout({ ...f, sha: 'HEAD' }), /Use full commit IDs/);
  assert.equal(fs.existsSync(f.worktreeRoot), false);
});

test('checkout bytes stay consistent when the repository enables automatic CRLF conversion', (t) => {
  const f = fixture(t);
  f.git('config', 'core.autocrlf', 'true');
  const selected = prepareCheckout(f);
  assert.equal(fs.readFileSync(path.join(selected.checkout, 'source.txt'), 'utf8'), 'original\n');
  assert.equal(
    execFileSync('git', ['-c', 'core.autocrlf=false', 'status', '--porcelain'], {
      cwd: selected.checkout,
      encoding: 'utf8',
    }).trim(),
    '',
  );
});

for (const [variable, value] of [
  ['NODE_OPTIONS', '--no-warnings'],
  ['NODE_PATH', os.tmpdir()],
])
  test(`CLI refuses ${variable} before preparing a checkout`, (t) => {
    const f = fixture(t);
    const result = spawnSync(
      process.execPath,
      [
        fileURLToPath(new URL('./validate-commit.mjs', import.meta.url)),
        '--repository',
        f.repository,
        '--sha',
        f.sha,
        '--base',
        f.base,
        '--worktree-root',
        f.worktreeRoot,
      ],
      {
        env: { ...process.env, NODE_OPTIONS: '', NODE_PATH: '', [variable]: value },
        encoding: 'utf8',
        timeout: 10000,
      },
    );
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Start the launcher with plain Node/);
    assert.equal(fs.existsSync(f.worktreeRoot), false);
  });
