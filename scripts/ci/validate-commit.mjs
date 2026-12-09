import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

// Bootstrap deliberately imports no repository helpers. They are loaded only
// from the selected commit after its dedicated checkout exists.
const entry = 'scripts/ci/validate-commit.mjs';
const root = fileURLToPath(new URL('../../', import.meta.url));
const nullPath = process.platform === 'win32' ? 'NUL' : '/dev/null';
function git(directory, args) {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) => !key.toUpperCase().startsWith('GIT_') && !['NODE_OPTIONS', 'NODE_PATH'].includes(key.toUpperCase()),
    ),
  );
  Object.assign(env, {
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: nullPath,
    GIT_NO_REPLACE_OBJECTS: '1',
    GIT_TERMINAL_PROMPT: '0',
  });
  const result = spawnSync(
    'git',
    [
      '--no-replace-objects',
      '-c',
      'core.longpaths=true',
      '-c',
      'core.autocrlf=false',
      '-c',
      'core.sparseCheckout=false',
      '-c',
      'core.fsmonitor=false',
      '-c',
      'core.attributesFile=',
      '-c',
      `core.hooksPath=${nullPath}`,
      ...args,
    ],
    {
      cwd: directory,
      env,
      encoding: 'utf8',
      windowsHide: true,
      timeout: 60000,
      maxBuffer: 1024 * 1024,
    },
  );
  if (result.error) throw result.error;
  assert.equal(result.status, 0, result.stderr || 'Git command failed');
  return result.stdout.trim();
}

export function assertCheckout(directory, sha, tree) {
  assert.equal(git(directory, ['rev-parse', 'HEAD']), sha, 'Validation checkout commit changed');
  assert.equal(git(directory, ['rev-parse', 'HEAD^{tree}']), tree, 'Validation checkout tree changed');
  assert.equal(git(directory, ['rev-parse', '--abbrev-ref', 'HEAD']), 'HEAD', 'Validation requires detached HEAD');
  assert.equal(git(directory, ['status', '--porcelain', '--untracked-files=all']), '', 'Validation checkout is dirty');
}

export function prepareCheckout({
  repository = root,
  sha,
  base,
  worktreeRoot = path.join(os.homedir(), '.codex', 'worktrees'),
}) {
  for (const value of [sha, base]) assert.match(value ?? '', /^[a-f0-9]{40}$/, 'Use full commit IDs');
  repository = fs.realpathSync(repository);
  const tree = git(repository, ['rev-parse', `${sha}^{tree}`]);
  git(repository, ['merge-base', '--is-ancestor', base, sha]);
  fs.mkdirSync(worktreeRoot, { recursive: true });
  const parent = fs.mkdtempSync(path.join(fs.realpathSync(worktreeRoot), 'validate-commit-'));
  const checkout = path.join(parent, 'Rivet2.0');
  console.log(`Validation checkout: ${checkout}`);
  // Retain this directory on failure. No force, branch update or cleanup of
  // another working tree is part of local validation.
  git(repository, ['worktree', 'add', '--detach', checkout, sha]);
  assertCheckout(checkout, sha, tree);
  return { checkout, sha, tree, base };
}

export async function validateCommit(options) {
  const selected = prepareCheckout(options);
  const worker = await import(pathToFileURL(path.join(selected.checkout, entry)).href);
  return worker.runValidation({ ...selected, browserShard: options.browserShard, context: options.context });
}

export async function runValidation({ checkout, sha, tree, base, browserShard, context }) {
  assert.equal(fs.realpathSync(checkout), fs.realpathSync(root), 'Worker is outside the selected checkout');
  assertCheckout(checkout, sha, tree);
  assert.equal(process.versions.node.split('.')[0], '24', 'Validation requires Node 24');
  const directory = path.join(checkout, 'artifacts', 'local-ci', `validate-${randomUUID()}`);
  fs.mkdirSync(directory, { recursive: true });
  const profileDirectory = `${directory}-profile`;
  const state = {
    source: { sha, tree },
    base,
    checkout,
    profileDirectory,
    startedAt: new Date().toISOString(),
    outcome: 'failed',
    steps: [],
  };
  const save = () => {
    const file = path.join(directory, 'summary.json');
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(state, null, 2) + '\n', { mode: 0o600 });
    fs.renameSync(`${file}.tmp`, file);
  };
  save();
  const controller = new AbortController();
  const cancel = () => controller.abort(Error('Local validation cancelled'));
  process.once('SIGINT', cancel);
  process.once('SIGTERM', cancel);
  let failure;
  try {
    const profile = await import('./rehearse-source-contracts.mjs');
    const { runLocalCommand } = await import('./local-command.mjs');
    const runCommand = (program, args, options) =>
      runLocalCommand(program, args, {
        ...options,
        env: profile.clientEnvironment(),
        signal: controller.signal,
        capture: true,
        maxOutputBytes: 8 * 1024 * 1024,
        settleTree: true,
        allowFailure: true,
      });
    const step = async (name, action) => {
      controller.signal.throwIfAborted();
      assertCheckout(checkout, sha, tree);
      const record = { name, status: 'running', startedAt: new Date().toISOString() };
      state.steps.push(record);
      try {
        save();
        await action();
        controller.signal.throwIfAborted();
        assertCheckout(checkout, sha, tree);
        record.status = 'passed';
      } catch (error) {
        record.status = 'failed';
        record.error = error.message;
        throw error;
      } finally {
        record.finishedAt = new Date().toISOString();
      }
      save();
    };
    const command = async (name, program, args, { cwd = checkout, timeoutMs = 120000, accepted = [0] } = {}) => {
      const result = await runCommand(program, args, { cwd, timeoutMs, log: path.join(directory, `${name}.log`) });
      assert.ok(accepted.includes(result.exitCode), `${name} failed (exit ${result.exitCode}); see ${directory}`);
      return result;
    };
    await step('pre-push-profile', async () => {
      const result = await profile.runLocal({
        sha,
        base,
        prePush: true,
        browserShard,
        context,
        output: profileDirectory,
        signal: controller.signal,
      });
      assert.equal(result.outcome, 'passed', result.failure ?? 'Pre-push profile failed');
      assert.deepEqual(result.source, { sha, tree }, 'Pre-push profile tested another source');
    });
    await step('audit-dependencies', () =>
      command(
        'audit-dependencies',
        process.execPath,
        [path.join(checkout, '.yarn/releases/yarn-4.17.1.cjs'), 'install', '--immutable', '--mode=skip-build'],
        { timeoutMs: 180000 },
      ),
    );
    await step('npm-audit', () =>
      command(
        'npm-audit',
        process.execPath,
        [path.join(checkout, '.yarn/releases/yarn-4.17.1.cjs'), 'security:audit'],
        { timeoutMs: 600000 },
      ),
    );
    await step('rust-audit', async () => {
      const audit = await command(
        'rust-audit',
        'cargo',
        ['audit', '--json', '--file', path.join(checkout, 'packages/app/src-tauri/Cargo.lock')],
        { accepted: [0, 1] },
      );
      const report = path.join(directory, 'rust-audit.json');
      fs.writeFileSync(report, audit.stdout, { mode: 0o600 });
      await command('rust-policy', process.execPath, [
        path.join(checkout, 'scripts/checks/check-rust-audit-exceptions.mjs'),
        '--audit-report',
        report,
      ]);
      await command('rust-no-fetch', 'cargo', ['audit', '--no-fetch'], {
        cwd: path.join(checkout, 'packages/app/src-tauri'),
      });
    });
    assertCheckout(checkout, sha, tree);
    state.outcome = 'passed';
    return state;
  } catch (error) {
    failure = error;
    state.error = error.message;
    throw error;
  } finally {
    state.finishedAt = new Date().toISOString();
    try {
      save();
    } catch (error) {
      state.outcome = 'failed';
      if (!failure) throw error;
      console.error(`Cannot save validation summary: ${error.message}`);
    } finally {
      process.removeListener('SIGINT', cancel);
      process.removeListener('SIGTERM', cancel);
      console.log(`${state.outcome}: ${path.join(directory, 'summary.json')}`);
    }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  for (const name of ['NODE_OPTIONS', 'NODE_PATH'])
    assert.equal(process.env[name] ?? '', '', `Start the launcher with plain Node, without ${name}`);
  assert.ok(
    !process.execArgv.some((arg) => /^(--(require|import|loader|experimental-loader)(=|$)|-r)/.test(arg)),
    'Start the launcher without preloaded modules',
  );
  const { values } = parseArgs({
    options: {
      sha: { type: 'string' },
      base: { type: 'string' },
      repository: { type: 'string' },
      'worktree-root': { type: 'string' },
      'browser-shard': { type: 'string' },
      context: { type: 'string' },
      help: { type: 'boolean' },
    },
  });
  if (values.help)
    console.log(
      'Validate only: --sha FULL_SHA --base FULL_SHA [--repository PATH] [--worktree-root PATH] [--browser-shard N/7] [--context CONTEXT]. No push, CI dispatch, recovery or deployment.',
    );
  else
    validateCommit({ ...values, worktreeRoot: values['worktree-root'], browserShard: values['browser-shard'] }).catch(
      (error) => {
        console.error(error.message);
        process.exitCode = 1;
      },
    );
}
