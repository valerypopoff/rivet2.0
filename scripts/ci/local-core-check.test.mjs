import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import test from 'node:test';
import { coreCheck } from './rehearse-release-contracts.mjs';
import { assertNodeCheck, runNodeChecks } from './local-test-checks.mjs';
import { makeDeadline } from './rehearse-source-contracts.mjs';

const run = promisify(execFile);
const reporter = new URL('./local-test-report.mjs', import.meta.url).href;
const source = { sha: 'a'.repeat(40), tree: 'b'.repeat(40) };
const runId = '12345678-1234-1234-1234-123456789abc';

async function runCore({ root, reportFile, execute, ...scope }) {
  return (
    await runNodeChecks(
      [{ ...scope, check: coreCheck, platform: process.platform, runtime: scope.runtime ?? process.version }],
      {
        root,
        reportDirectory: path.dirname(reportFile),
        deadline: makeDeadline(15000),
        execute: (args, options) => execute(args, options.env),
      },
    )
  )[0];
}

async function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rivet-core-check-'));
  t.after(() => {
    assert.equal(path.dirname(fs.realpathSync(root)), fs.realpathSync(os.tmpdir()));
    fs.rmSync(root, { recursive: true, force: true });
  });
  const cwd = path.join(root, 'packages/core');
  fs.mkdirSync(path.join(cwd, 'test'), { recursive: true });
  const files = ['first', 'second'].map((name) => `packages/core/test/${name}.test.mjs`);
  for (const file of files)
    fs.writeFileSync(path.join(root, file), `import {test} from 'node:test'; test(${JSON.stringify(file)},()=>{});`);
  const env = {
    ...process.env,
    RIVET_CHECK_ID: coreCheck.id,
    RIVET_CHECK_ROOT: root,
    RIVET_CHECK_SHA: source.sha,
    RIVET_CHECK_TREE: source.tree,
    RIVET_LOCAL_TRANSITION_OWNER: runId,
    TSX_TSCONFIG_PATH: path.join(cwd, 'tsconfig.json'),
  };
  delete env.NODE_TEST_CONTEXT;
  const execute = async (selected = files, extra = []) => {
    const result = await run(
      process.execPath,
      ['--test', '--test-reporter', reporter, ...extra, ...selected.map((file) => path.join(root, file))],
      { cwd, env, signal: t.signal, timeout: 10_000, maxBuffer: 128 * 1024, windowsHide: true },
    );
    return { ...JSON.parse(result.stdout), command: [...coreCheck.command], durationMs: 0 };
  };
  return { root, cwd, files, env, execute };
}

test('native report identifies completed files independently of their test names', { timeout: 15_000 }, async (t) => {
  const f = await fixture(t);
  const result = await f.execute();
  const scope = {
    check: coreCheck,
    platform: process.platform,
    source,
    runId,
    files: f.files,
    runtime: process.version,
  };
  assert.equal(assertNodeCheck(result, scope), result);
  assert.deepEqual(result.files.map(({ file }) => file).sort(), f.files);
  assert.deepEqual(result.source, source);
  assert.equal(result.runId, runId);
  assert.equal(result.cwd, 'packages/core');
  assert.equal(result.config, 'packages/core/tsconfig.json');
  assert.equal(result.summary.success, true);
  assert.equal(result.summary.counts.passed, 2);
  fs.writeFileSync(path.join(f.root, f.files[0]), "import {test} from 'node:test'; test('renamed freely',()=>{});");
  const renamed = await f.execute();
  assert.equal(assertNodeCheck(renamed, scope), renamed);
  assert.deepEqual(renamed.files.map(({ file }) => file).sort(), f.files);
  assert.equal(renamed.summary.counts.passed, 2);
});

test(
  'native completion identifies entry files when tests are defined in an imported module',
  { timeout: 15_000 },
  async (t) => {
    const f = await fixture(t);
    fs.writeFileSync(
      path.join(f.cwd, 'test/shared.mjs'),
      "import {test} from 'node:test'; test('shared definition',()=>{});",
    );
    fs.writeFileSync(path.join(f.root, f.files[0]), "import './shared.mjs';");
    const report = await f.execute();
    assert.doesNotThrow(() =>
      assertNodeCheck(report, {
        check: coreCheck,
        platform: process.platform,
        source,
        runId,
        files: f.files,
        runtime: process.version,
      }),
    );
  },
);

for (const [name, body] of [
  ['test body', "import {test} from 'node:test'; test('unfinished',()=>process.exit(0));"],
  ['after hook', "import {test,after} from 'node:test'; test('done',()=>{}); after(()=>process.exit(0));"],
]) {
  test(`exit zero from a ${name} cannot replace a completed file`, { timeout: 15_000 }, async (t) => {
    const f = await fixture(t);
    fs.writeFileSync(path.join(f.root, f.files[0]), body);
    const report = await f.execute(); // The native process exits zero.
    assert.throws(
      () =>
        assertNodeCheck(report, {
          check: coreCheck,
          platform: process.platform,
          source,
          runId,
          files: f.files,
          runtime: process.version,
        }),
      /core-tests|Node/,
    );
  });
}

test('a late asynchronous error cannot hide behind passing tests', { timeout: 15_000 }, async (t) => {
  const f = await fixture(t);
  fs.writeFileSync(
    path.join(f.root, f.files[0]),
    "import {test} from 'node:test'; test('done',t=>{t.after(()=>{setTimeout(()=>{throw Error('late failure')},0);});});",
  );
  await assert.rejects(f.execute(), (error) => {
    assert.equal(error.code, 1);
    const report = { ...JSON.parse(error.stdout), command: [...coreCheck.command], durationMs: 0 };
    assert.equal(report.summary.counts.passed, f.files.length, 'Both tests must finish before the late failure');
    assert.equal(report.summary.success, false);
    assert.throws(
      () =>
        assertNodeCheck(report, {
          check: coreCheck,
          platform: process.platform,
          source,
          runId,
          files: f.files,
          runtime: process.version,
        }),
      /core-tests|Node/,
    );
    return true;
  });
});

test(
  'native file coverage rejects subsets, stale scope, filters and unsuccessful results',
  { timeout: 15_000 },
  async (t) => {
    const f = await fixture(t);
    const scope = {
      check: coreCheck,
      platform: process.platform,
      source,
      runId,
      files: f.files,
      runtime: process.version,
    };
    const result = await f.execute();
    assert.throws(() => assertNodeCheck(result, { ...scope, files: [] }), /files/);
    assert.throws(
      () => assertNodeCheck({ ...result, source: { ...source, sha: 'c'.repeat(40) } }, scope),
      /another source/,
    );
    assert.throws(() => assertNodeCheck({ ...result, runId: 'earlier-run' }, scope), /another run/);
    for (const key of ['cwd', 'config', 'runtime'])
      assert.throws(() => assertNodeCheck({ ...result, [key]: 'wrong' }, scope), /wrong/);
    assert.throws(() => assertNodeCheck({ ...result, command: ['test:files'] }, scope), /wrong command/);
    for (const execArgv of [
      [],
      [null],
      ['--test', '--test-isolation', 'none'],
      ['--test', '--test-isolation=none'],
      ['--test', '--test-shard=1/2'],
      ['--test', '--test-only'],
      ['--test', '--test-skip-pattern=second'],
    ])
      assert.throws(() => assertNodeCheck({ ...result, execArgv }, scope));
    assert.throws(() => assertNodeCheck({ ...result, summary: undefined }, scope), /finish/);
    for (const key of ['failed', 'cancelled', 'skipped', 'todo']) {
      const bad = structuredClone(result);
      bad.summary.counts[key] = 1;
      assert.throws(() => assertNodeCheck(bad, scope));
    }
    const empty = structuredClone(result);
    empty.summary.counts.tests = empty.summary.counts.passed = 0;
    assert.throws(() => assertNodeCheck(empty, scope), /empty/);
    assert.throws(() => assertNodeCheck({ ...result, files: [...result.files, result.files[0]] }, scope), /incomplete/);
    const failedFile = structuredClone(result);
    failedFile.files[0].success = false;
    assert.throws(() => assertNodeCheck(failedFile, scope), /file did not complete/);
    const subset = await f.execute([f.files[0]]);
    assert.throws(() => assertNodeCheck(subset, scope), /incomplete/);
    const filtered = await f.execute(f.files, ['--test-name-pattern=first']);
    assert.throws(() => assertNodeCheck(filtered, scope), /filtered/);
    fs.writeFileSync(path.join(f.root, f.files[1]), '');
    const emptyFile = await f.execute();
    assert.throws(() => assertNodeCheck(emptyFile, scope), /incomplete/);
  },
);

test('every isolation override is checked without rejecting explicit process isolation', async (t) => {
  const f = await fixture(t);
  const report = await f.execute();
  const scope = {
    check: coreCheck,
    platform: process.platform,
    source,
    runId,
    files: f.files,
    runtime: process.version,
  };
  assert.doesNotThrow(() =>
    assertNodeCheck(
      { ...report, execArgv: ['--test', '--test-isolation', 'process', '--test-isolation=process'] },
      scope,
    ),
  );
  assert.throws(
    () =>
      assertNodeCheck(
        { ...report, execArgv: ['--test', '--test-isolation', 'process', '--test-isolation', 'none'] },
        scope,
      ),
    /shared their module cache/,
  );
});

test('a dangling report link blocks execution before any command starts', async (t) => {
  const f = await fixture(t);
  const reportFile = path.join(f.root, 'core-tests.json');
  fs.symlinkSync(path.join(f.root, 'absent'), reportFile, process.platform === 'win32' ? 'junction' : 'file');
  let calls = 0;
  await assert.rejects(
    runCore({
      root: f.root,
      source,
      runId,
      files: f.files,
      reportFile,
      execute: async () => {
        calls++;
      },
    }),
    /Refusing to reuse/,
  );
  assert.equal(calls, 0);
});

test(
  'Core execution refuses old reports and preserves the original command failure',
  { timeout: 15_000 },
  async (t) => {
    const f = await fixture(t);
    const reportFile = path.join(f.root, 'core-tests.json');
    const scope = { root: f.root, source, runId, files: f.files, runtime: process.version, reportFile };
    let calls = 0;
    const failure = new Error('Original command failure');
    const execute = async () => {
      calls++;
      fs.writeFileSync(reportFile, '{}');
      throw failure;
    };
    fs.writeFileSync(reportFile, '{}');
    await assert.rejects(runCore({ ...scope, execute }), /reuse/);
    assert.equal(calls, 0);
    fs.unlinkSync(reportFile);
    await assert.rejects(runCore({ ...scope, execute }), (error) => error === failure);
    fs.unlinkSync(reportFile);
    fs.mkdirSync(path.join(f.root, 'scripts/ci'), { recursive: true });
    fs.writeFileSync(
      path.join(f.root, 'scripts/ci/local-test-report.mjs'),
      `export {default} from ${JSON.stringify(reporter)};`,
    );
    const completed = await runCore({
      ...scope,
      execute: async (args, env) => {
        assert.deepEqual(args.slice(0, 4), coreCheck.command);
        assert.equal(env.RIVET_CHECK_SHA, source.sha);
        assert.equal(env.RIVET_LOCAL_TRANSITION_OWNER, runId);
        await run(
          process.execPath,
          ['--test', '--test-reporter=tap', ...args.slice(4, -1), ...f.files.map((file) => path.join(f.root, file))],
          {
            cwd: f.cwd,
            env: { ...f.env, ...env },
            signal: t.signal,
            timeout: 10_000,
            maxBuffer: 128 * 1024,
            windowsHide: true,
          },
        );
      },
    });
    assert.deepEqual(completed.command, coreCheck.command);
    assert.equal(completed.summary.counts.passed, 2);
    fs.unlinkSync(reportFile);
    await assert.rejects(runCore({ ...scope, execute: async () => fs.writeFileSync(reportFile, '{') }), SyntaxError);
  },
);

test(
  'the real Core workspace command writes native reports before positional files',
  { timeout: 20_000 },
  async (t) => {
    const f = await fixture(t);
    const root = path.resolve(import.meta.dirname, '../..');
    const reportFile = path.join(f.root, 'core-tests.json');
    const file = 'packages/core/test/imports/CompilerConfiguration.test.ts';
    const report = await runCore({
      root,
      source,
      runId,
      files: [file],
      runtime: process.version,
      reportFile,
      execute: async (args, env) => {
        assert.equal(args.at(-1), 'test/**/*.test.ts', 'Core options must precede the complete file scope');
        // Exercise the actual invocation with one cheap compiler-contract file.
        await run(
          process.execPath,
          [
            path.join(root, '.yarn/releases/yarn-4.17.1.cjs'),
            ...args.slice(0, -1),
            'test/imports/CompilerConfiguration.test.ts',
          ],
          {
            cwd: root,
            env: { ...f.env, ...env },
            signal: t.signal,
            timeout: 15_000,
            maxBuffer: 128 * 1024,
            windowsHide: true,
          },
        );
      },
    });
    assert.deepEqual(report.files, [{ file, success: true }]);
  },
);

test('Core inventory belongs to the selected Git tree, not the working directory', { timeout: 15_000 }, async (t) => {
  const f = await fixture(t);
  const env = {
    ...process.env,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
  };
  for (const name of [
    'GIT_DIR',
    'GIT_WORK_TREE',
    'GIT_INDEX_FILE',
    'GIT_OBJECT_DIRECTORY',
    'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  ])
    delete env[name];
  const git = async (args) =>
    (
      await run('git', args, {
        cwd: f.root,
        env,
        signal: t.signal,
        timeout: 5_000,
        maxBuffer: 128 * 1024,
        windowsHide: true,
      })
    ).stdout.trim();
  await git(['init', '--quiet']);
  const file = 'packages/core/test/original.test.ts';
  fs.writeFileSync(path.join(f.root, file), 'committed');
  await git(['add', '.']);
  await git([
    '-c',
    'user.name=Local regression',
    '-c',
    'user.email=local@example.invalid',
    'commit',
    '--quiet',
    '-m',
    'fixture',
  ]);
  const sha = await git(['rev-parse', 'HEAD']);
  assert.deepEqual(await coreCheck.files(git, sha), [file]);
  fs.renameSync(path.join(f.root, file), path.join(f.root, 'packages/core/test/renamed.test.ts'));
  fs.writeFileSync(path.join(f.root, 'packages/core/test/untracked.test.ts'), 'untracked');
  assert.deepEqual(await coreCheck.files(git, sha), [file]);
  await git(['add', '.']);
  await git([
    '-c',
    'user.name=Local regression',
    '-c',
    'user.email=local@example.invalid',
    'commit',
    '--quiet',
    '-m',
    'rename',
  ]);
  assert.deepEqual(await coreCheck.files(git, await git(['rev-parse', 'HEAD'])), [
    'packages/core/test/renamed.test.ts',
    'packages/core/test/untracked.test.ts',
  ]);
  assert.deepEqual(await coreCheck.files(git, sha), [file]);
});
