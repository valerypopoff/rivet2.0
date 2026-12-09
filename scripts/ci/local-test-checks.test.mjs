import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath, pathToFileURL } from 'node:url';
import test from 'node:test';
import { assertNodeCheck, assertNodeChecks, runNodeChecks } from './local-test-checks.mjs';
import { makeDeadline, prepareToolImage } from './rehearse-source-contracts.mjs';
import { processNodeScopes, workerCheck } from './rehearse-release-contracts.mjs';

const run = promisify(execFile);
const repository = fileURLToPath(new URL('../../', import.meta.url));
const reporter = new URL('./local-test-report.mjs', import.meta.url).href;
const source = { sha: 'a'.repeat(40), tree: 'b'.repeat(40) };
const runId = '12345678-1234-1234-1234-123456789abc';
const cleanEnvironment = () => {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  delete env.TSX_TSCONFIG_PATH;
  return env;
};

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rivet-node-check-'));
  t.after(() => {
    assert.equal(path.dirname(fs.realpathSync(root)), fs.realpathSync(os.tmpdir()));
    fs.rmSync(root, { recursive: true, force: true });
  });
  fs.mkdirSync(path.join(root, 'scripts/ci'), { recursive: true });
  fs.writeFileSync(
    path.join(root, 'scripts/ci/local-test-report.mjs'),
    `export {default} from ${JSON.stringify(reporter)};`,
  );
  const cwd = 'packages/api';
  const files = ['a', 'b'].map((name) => `${cwd}/test/${name}/same.test.mjs`);
  for (const file of files) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), "import {test} from 'node:test'; test('passes',()=>{});");
  }
  const check = { id: 'worker', cwd, config: null, command: ['--test', '--test-reporter=tap'] };
  const scope = { check, source, runId, files, platform: process.platform, runtime: process.version };
  const execute = (args, options) =>
    run(process.execPath, args, {
      cwd: path.join(root, cwd),
      env: { ...cleanEnvironment(), ...options.env },
      signal: options.deadline.signal(),
      timeout: options.deadline.remaining(),
      maxBuffer: 256 * 1024,
      windowsHide: true,
    });
  return { root, scope, execute };
}

test('invalid check batches fail before starting a command', async (t) => {
  const f = fixture(t);
  let calls = 0;
  const options = {
    root: f.root,
    reportDirectory: f.root,
    deadline: makeDeadline(10000),
    execute: async () => {
      calls++;
    },
  };
  for (const scopes of [[], [f.scope, f.scope], [f.scope, { ...f.scope, files: [] }]])
    await assert.rejects(runNodeChecks(scopes, options));
  assert.equal(calls, 0);
});

test('a command failure wins over its completed native report', { timeout: 15000 }, async (t) => {
  const f = fixture(t),
    results = [];
  const failure = Error('original command failure after report');
  await assert.rejects(
    runNodeChecks([f.scope], {
      root: f.root,
      reportDirectory: f.root,
      deadline: makeDeadline(10000, { signal: t.signal }),
      results,
      execute: async (args, options) => {
        await f.execute(args, options);
        throw failure;
      },
    }),
    (error) => error === failure,
  );
  // test-style: fixture-read: inspect the native report produced by this test's owned child process.
  assert.equal(JSON.parse(fs.readFileSync(path.join(f.root, 'worker.json'), 'utf8')).summary.success, true);
  assert.equal(results.length, 0);
});

test('a late successful reply does not publish a passed check or start the next one', { timeout: 15000 }, async (t) => {
  const f = fixture(t),
    results = [];
  let now = 0,
    calls = 0;
  const deadline = makeDeadline(10000, { now: () => now, signal: t.signal });
  await assert.rejects(
    runNodeChecks([f.scope, { ...f.scope, check: { ...f.scope.check, id: 'compiled' } }], {
      root: f.root,
      reportDirectory: f.root,
      deadline,
      results,
      execute: async (args, options) => {
        calls++;
        await f.execute(args, options);
        now = 10000;
      },
    }),
    /deadline expired/,
  );
  assert.equal(calls, 1);
  assert.equal(results.length, 0);
});

test(
  'shared checks use observed full paths and reject partial or misattributed results',
  { timeout: 15_000 },
  async (t) => {
    const f = fixture(t);
    const [report] = await runNodeChecks([f.scope], {
      ...f,
      reportDirectory: f.root,
      deadline: makeDeadline(10000, { signal: t.signal }),
    });
    assertNodeChecks([report], [f.scope]);
    assert.deepEqual(report.files.map(({ file }) => file).sort(), f.scope.files);
    for (const key of ['id', 'platform', 'runtime', 'cwd', 'config', 'runId'])
      assert.throws(() => assertNodeCheck({ ...report, [key]: 'wrong' }, f.scope));
    assert.throws(() => assertNodeCheck({ ...report, files: report.files.slice(0, 1) }, f.scope), /incomplete/);
    assert.throws(() => assertNodeChecks([], [f.scope]), /Incomplete/);
    assert.throws(() => assertNodeChecks([report, report], [f.scope]), /duplicated/);
    assert.throws(() => assertNodeChecks([report], [f.scope, f.scope]), /Duplicate required/);
    const sibling = { ...f.scope, check: { ...f.scope.check, id: 'storage' } };
    assert.throws(() => assertNodeChecks([report, { ...report, id: 'storage' }], [f.scope]), /duplicated/);
    assert.throws(() => assertNodeCheck(report, sibling), /identity/);
  },
);

test(
  'a shared storage deadline is not reset between checks and completed evidence survives the next failure',
  { timeout: 15_000 },
  async (t) => {
    const f = fixture(t);
    let now = 0;
    const deadline = makeDeadline(10000, { now: () => now, signal: t.signal });
    const scopes = [f.scope, { ...f.scope, check: { ...f.scope.check, id: 'compiled' } }];
    const budgets = [],
      results = [];
    const failure = Error('compiled check failed');
    await assert.rejects(
      runNodeChecks(scopes, {
        ...f,
        reportDirectory: f.root,
        deadline,
        results,
        execute: async (args, options) => {
          assert.equal(options.deadline, deadline);
          budgets.push(options.deadline.remaining());
          if (budgets.length === 2) throw failure;
          await f.execute(args, options);
          now = 6000;
        },
      }),
      (error) => error === failure,
    );
    assert.deepEqual(budgets, [10000, 4000]);
    assert.deepEqual(
      results.map((report) => report.id),
      ['worker'],
    );
  },
);

test('cancellation after one check prevents the next command from starting', { timeout: 15_000 }, async (t) => {
  const f = fixture(t),
    controller = new AbortController(),
    results = [];
  const reason = Error('cancel before compiled check');
  const base = makeDeadline(10000, { signal: AbortSignal.any([controller.signal, t.signal]) });
  const deadline = {
    ...base,
    remaining() {
      if (results.length) controller.abort(reason);
      return base.remaining();
    },
  };
  let calls = 0;
  await assert.rejects(
    runNodeChecks([f.scope, { ...f.scope, check: { ...f.scope.check, id: 'compiled' } }], {
      ...f,
      reportDirectory: f.root,
      deadline,
      results,
      execute: (args, options) => {
        calls++;
        return f.execute(args, options);
      },
    }),
    (error) => error === reason,
  );
  assert.equal(calls, 1);
  assert.equal(results.length, 1);
});

test('per-check configuration does not leak into the next plain Node invocation', { timeout: 15_000 }, async (t) => {
  const f = fixture(t);
  const explicit = { ...f.scope, check: { ...f.scope.check, config: 'packages/api/tsconfig.json' } };
  const automatic = { ...f.scope, check: { ...f.scope.check, id: 'compiled' } };
  const results = await runNodeChecks([explicit, automatic], {
    ...f,
    reportDirectory: f.root,
    deadline: makeDeadline(10000, { signal: t.signal }),
  });
  assert.deepEqual(
    results.map((report) => report.config),
    ['packages/api/tsconfig.json', null],
  );
});

test(
  'the actual API workspace command preserves automatic configuration without built dependencies',
  { timeout: 30000 },
  async (t) => {
    const f = fixture(t);
    const declared = processNodeScopes({ source, runId, runtime: process.version, platform: process.platform }).find(
      (value) => value.check.id === workerCheck.id,
    );
    const workspace = path.join(repository, workerCheck.cwd);
    const probe = fs.mkdtempSync(path.join(workspace, '.node-check-'));
    t.after(() => {
      assert.equal(path.dirname(fs.realpathSync(probe)), fs.realpathSync(workspace));
      fs.rmSync(probe, { recursive: true, force: true });
    });
    fs.writeFileSync(path.join(probe, 'types.ts'), 'export type OnlyType = { value: number };\n');
    fs.writeFileSync(
      path.join(probe, 'command.test.ts'),
      "import {test} from 'node:test'; import assert from 'node:assert/strict'; import {OnlyType} from './types.js'; const value: OnlyType = {value: 1}; test('API removes implicit type-only imports',()=>assert.equal(value.value,1));\n",
    );
    const file = path.relative(workspace, path.join(probe, 'command.test.ts')).replaceAll('\\', '/');
    const check = { ...workerCheck, fileArgs: [file] };
    const scope = { ...declared, check, files: [path.posix.join(workerCheck.cwd, file)] };
    const options = {
      cwd: repository,
      env: cleanEnvironment(),
      signal: t.signal,
      timeout: 20000,
      maxBuffer: 2 * 1024 * 1024,
      windowsHide: true,
    };
    const prefix = [path.join(repository, '.yarn/releases/yarn-4.17.1.cjs')];
    const args = [...prefix, ...check.command, ...check.fileArgs];
    // A missing override must fail instead of silently ignoring the requested
    // config. The ordinary API invocation must work without an override.
    await assert.rejects(
      run(process.execPath, args, {
        ...options,
        env: { ...options.env, TSX_TSCONFIG_PATH: path.join(probe, 'missing-tsconfig.json') },
      }),
      (error) => /missing-tsconfig\.json/.test(error.stdout + error.stderr),
    );
    const baseline = await run(process.execPath, args, options);
    const [report] = await runNodeChecks([scope], {
      root: repository,
      reportDirectory: f.root,
      deadline: makeDeadline(20000, { signal: t.signal }),
      execute: (args, checkOptions) =>
        run(process.execPath, [...prefix, ...args], { ...options, env: { ...options.env, ...checkOptions.env } }),
    });
    assert.equal(report.config, null);
    assert.equal(report.cwd, workerCheck.cwd);
    assert.match(baseline.stdout, new RegExp(`^# pass ${report.summary.counts.passed}\\s*$`, 'm'));
    assert.match(baseline.stdout, /^# fail 0\s*$/m);
  },
);

test(
  'prepared tool context imports in isolation and fails when its new helper is missing',
  { timeout: 15000 },
  async (t) => {
    const f = fixture(t),
      context = path.join(f.root, 'tool');
    let recipe;
    const image = 'sha256:' + 'f'.repeat(64);
    const reply = (stdout) => ({ exitCode: 0, stdout, stderr: '' });
    await prepareToolImage({
      buildContext: context,
      deadline: makeDeadline(10000),
      docker: async (args) => {
        if (args[0] === 'build') {
          recipe = args[args.indexOf('--label') + 1].split('=')[1];
          return reply('');
        }
        if (!recipe) return { exitCode: 1, stdout: '', stderr: 'No such image' };
        return reply(
          JSON.stringify([
            {
              Id: image,
              Os: 'linux',
              Architecture: 'amd64',
              Config: { Labels: { 'com.rivet.local-source.recipe': recipe } },
            },
          ]),
        );
      },
    });
    const env = cleanEnvironment();
    delete env.NODE_OPTIONS;
    delete env.NODE_PATH;
    const args = [
      '--input-type=module',
      '-e',
      `await import(${JSON.stringify(pathToFileURL(path.join(context, 'scripts/ci/rehearse-release-contracts.mjs')).href)});`,
    ];
    await run(process.execPath, args, { cwd: context, env, timeout: 5000, signal: t.signal, windowsHide: true });
    fs.unlinkSync(path.join(context, 'scripts/ci/local-test-checks.mjs'));
    await assert.rejects(
      run(process.execPath, args, { cwd: context, env, timeout: 5000, signal: t.signal, windowsHide: true }),
      (error) => error.code !== 0 && /local-test-checks\.mjs/.test(error.stderr),
    );
  },
);
