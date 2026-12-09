import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import net from 'node:net';
import { once } from 'node:events';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { checkoutSource, clientEnvironment } from './rehearse-source-contracts.mjs';
import { runManagedGateCommand } from '../../deploy/studio-server/scripts/lib/managed-gate-command.mjs';
import {
  assertBrowserRecipe,
  assertBrowserReport,
  assertBrowserSelection,
  browserLimits,
  hostCheckEnvironment,
  availablePreviewPort,
} from './rehearse-browser-contracts.mjs';

test('local preview selects a free loopback port without reusing or closing an occupied listener', async () => {
  const occupied = net.createServer();
  const probe = net.createServer();
  try {
    occupied.listen(0, '127.0.0.1');
    await once(occupied, 'listening');
    const original = occupied.address().port;
    const port = await availablePreviewPort();
    assert.ok(Number.isInteger(port) && port > 0 && port <= 65535);
    assert.notEqual(port, original);
    probe.listen(port, '127.0.0.1');
    await once(probe, 'listening');
    assert.equal(occupied.address().port, original);
  } finally {
    await Promise.all([occupied, probe].map((server) => new Promise((resolve) => server.close(resolve))));
  }
});

test('fixture subprocesses use the validated local Docker context instead of ambient defaults', () => {
  const env = hostCheckEnvironment('selected-local', {
    PATH: 'fixture-path',
    DOCKER_CONTEXT: 'foreign-default',
    DOCKER_HOST: 'tcp://remote.invalid:2375',
    NODE_OPTIONS: '--require=ambient-hook',
    AWS_ACCESS_KEY_ID: 'ambient-credential',
  });
  assert.equal(env.DOCKER_CONTEXT, 'selected-local');
  for (const key of ['DOCKER_HOST', 'NODE_OPTIONS', 'AWS_ACCESS_KEY_ID']) assert.equal(env[key], undefined);
  assert.ok(env.PATH.startsWith(path.dirname(process.execPath) + path.delimiter));
  assert.throws(() => hostCheckEnvironment(''), /validated Docker context/);
});

test('browser selection is explicit and requires the CI Node major', () => {
  for (const shard of ['1/7', '7/7']) assert.doesNotThrow(() => assertBrowserSelection(shard, '24.22.1'));
  for (const shard of [undefined, '', 'all', '1', '0/7', '8/7', '1/6', '1/5'])
    assert.throws(() => assertBrowserSelection(shard, '24.22.1'));
  assert.throws(() => assertBrowserSelection('1/7', '22.22.3'), /Node 24/);
});

test('the local browser adapter refuses unsupported CI recipes and retains the pinned browser', () => {
  // test-style: fixture-read: the serialized CI recipes are inputs to the adapter's admission contract.
  const contents = Object.fromEntries(
    ['.github/workflows/studio-server-verification-jobs.yml', 'packages/studio-server-web/playwright.ci.config.ts'].map(
      (file) => [file, fs.readFileSync(fileURLToPath(new URL('../../' + file, import.meta.url)), 'utf8')],
    ),
  );
  const result = assertBrowserRecipe(contents);
  assert.match(result.image, /^mcr\.microsoft\.com\/playwright:v1\.62\.1-noble@sha256:[a-f0-9]{64}$/);
  assert.equal(result.version, '1.62.1');
  for (const file of Object.keys(contents))
    assert.throws(
      () => assertBrowserRecipe({ ...contents, [file]: contents[file] + '\n# changed\n' }),
      /Unsupported browser job contract/,
    );
});

test('a browser report cannot credit errors, skips, retries or an empty selection', () => {
  const selected = ['fixture.spec.ts'];
  const report = {
    stats: { expected: 1, unexpected: 0, flaky: 0, skipped: 0, duration: 1000 },
    errors: [],
    suites: [
      {
        file: selected[0],
        specs: [{ tests: [{ status: 'expected', results: [{ status: 'passed', retry: 0, errors: [] }] }] }],
      },
    ],
  };
  assert.deepEqual(assertBrowserReport(report, selected), { passed: 1, skipped: 0, durationMs: 1000 });
  for (const change of [{ expected: 0 }, { unexpected: 1 }, { flaky: 1 }, { skipped: 1 }])
    assert.throws(() => assertBrowserReport({ ...report, stats: { ...report.stats, ...change } }, selected));
  assert.throws(
    () => assertBrowserReport({ ...report, errors: [{ message: 'Server did not start' }] }, selected),
    /infrastructure/,
  );
  assert.equal(browserLimits.install, 180000);
  assert.equal(browserLimits.prepare, 240000);
  assert.equal(browserLimits.tests, 720000);
});

test('a browser report must cover every selected file with executed tests', () => {
  const selected = ['first.spec.ts', 'second.spec.ts'];
  const report = {
    stats: { expected: 2, unexpected: 0, flaky: 0, skipped: 0, duration: 1000 },
    errors: [],
    suites: selected.map((file) => ({
      file,
      specs: [{ file, tests: [{ status: 'expected', results: [{ status: 'passed', retry: 0, errors: [] }] }] }],
    })),
  };
  assert.equal(assertBrowserReport(report, selected).passed, 2);
  for (const suites of [
    report.suites.slice(0, 1),
    [],
    [report.suites[0], { file: selected[1], specs: [] }],
    [
      ...report.suites,
      { ...report.suites[0], file: 'other.spec.ts', specs: [{ ...report.suites[0].specs[0], file: 'other.spec.ts' }] },
    ],
  ])
    assert.throws(() => assertBrowserReport({ ...report, suites }, selected), /selected.*files/);
  for (const result of [
    { status: 'failed', retry: 0, errors: [] },
    { status: 'passed', retry: 1, errors: [] },
  ]) {
    const bad = structuredClone(report);
    bad.suites[0].specs[0].tests[0].results = [result];
    assert.throws(() => assertBrowserReport(bad, selected), /did not pass|retried/);
  }
});

test('the shared host checkout includes the complete shallow tree without dirty source', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rivet-browser-checkout-'));
  const repository = path.join(root, 'original'),
    snapshot = path.join(root, 'snapshot.git'),
    work = path.join(root, 'work');
  const env = clientEnvironment();
  const git = (args, cwd = repository) =>
    execFileSync('git', ['--no-replace-objects', '-c', 'core.fsmonitor=false', ...args], {
      cwd,
      env,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  try {
    fs.mkdirSync(repository);
    fs.mkdirSync(work);
    git(['init', '--template=', '-q']);
    const files = {
      tracked: 'committed',
      '.codex/environments/environment.toml': 'fixture environment',
      '.yarn/cache/fixture.zip': 'fixture archive',
      'packages/app/sidecars/pnpm/pnpm-x86_64-unknown-linux-gnu': 'fixture sidecar',
    };
    for (const [file, content] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(repository, file)), { recursive: true });
      fs.writeFileSync(path.join(repository, file), content);
    }
    git(['add', '.']);
    git(['-c', 'user.name=Fixture', '-c', 'user.email=fixture@invalid', 'commit', '-qm', 'source']);
    const sha = git(['rev-parse', 'HEAD']),
      tree = git(['rev-parse', 'HEAD^{tree}']);
    git(['init', '--bare', '--template=', snapshot]);
    fs.mkdirSync(path.join(snapshot, 'no-hooks'));
    git(['-c', 'protocol.file.allow=always', 'fetch', '--depth=1', repository, `${sha}:refs/heads/source`], snapshot);
    fs.writeFileSync(path.join(repository, 'tracked'), 'dirty');
    fs.writeFileSync(path.join(repository, 'ignored-build'), 'not committed');
    await checkoutSource({
      sha,
      tree,
      snapshot,
      command: async (bin, args) => {
        const result = await runManagedGateCommand(bin, args, {
          cwd: work,
          env,
          maxOutputBytes: 1024 * 1024,
          signal: AbortSignal.timeout(10000),
        });
        return result.stdout;
      },
    });
    // test-style: fixture-read: these files were generated by this test's isolated Git repository.
    for (const [file, content] of Object.entries(files))
      assert.equal(fs.readFileSync(path.join(work, file), 'utf8'), content);
    assert.equal(fs.existsSync(path.join(work, 'ignored-build')), false);
    assert.equal(git(['rev-parse', 'HEAD'], work), sha);
    assert.equal(git(['rev-parse', 'HEAD^{tree}'], work), tree);
    assert.equal(git(['rev-parse', '--is-shallow-repository'], work), 'true');
    assert.equal(fs.readFileSync(path.join(repository, 'tracked'), 'utf8'), 'dirty');
  } finally {
    assert.equal(path.dirname(fs.realpathSync(root)), fs.realpathSync(os.tmpdir()));
    fs.rmSync(root, { recursive: true, force: true });
  }
});
