import assert from 'node:assert/strict';
import test from 'node:test';
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const run = promisify(execFile);
const root = fileURLToPath(new URL('../../', import.meta.url));
const env = { ...process.env };
// This child owns a new test runner, not the current runner's IPC/reporting.
delete env.NODE_TEST_CONTEXT;
delete env.TSX_TSCONFIG_PATH;

test('all Core test entry points declare the package compiler configuration', () => {
  // test-style: fixture-read: package scripts are the command contract under test.
  const manifest = JSON.parse(readFileSync(path.join(root, 'packages/core/package.json'), 'utf8'));
  for (const name of ['test', 'test:files', 'test:shard']) {
    assert.match(manifest.scripts[name] ?? '', /^tsx --tsconfig tsconfig\.json --test\b/, name);
    assert.match(manifest.scripts[name], /--test-concurrency=4\b/, name);
  }
  for (const name of ['test', 'test:shard'])
    assert.ok(
      manifest.scripts[name].includes('"test/**/*.test.ts"'),
      `${name} must not expand beyond the Windows shell limit`,
    );
  assert.ok(
    !manifest.scripts['test:files'].includes('test/'),
    'test:files must accept Node options before positional files',
  );
});

for (const cwd of [root, path.join(root, 'packages/core')]) {
  test(
    `focused Core command preserves compiler semantics from ${path.relative(root, cwd) || 'root'}`,
    { timeout: 20_000 },
    async (t) => {
      const { stdout } = await run(
        process.execPath,
        [
          path.join(root, '.yarn/releases/yarn-4.17.1.cjs'),
          'workspace',
          '@valerypopoff/rivet2-core',
          'run',
          'test:files',
          'test/imports/CompilerConfiguration.test.ts',
        ],
        { cwd, env, signal: t.signal, timeout: 15_000, maxBuffer: 128 * 1024, windowsHide: true },
      );
      assert.match(stdout, /Core tests select the package compiler configuration/);
      assert.match(stdout, /# pass 1\b/);
      assert.match(stdout, /# fail 0\b/);
    },
  );
}

test('a failed focused Core command preserves its nonzero exit', { timeout: 20_000 }, async (t) => {
  await assert.rejects(
    run(
      process.execPath,
      [
        path.join(root, '.yarn/releases/yarn-4.17.1.cjs'),
        'workspace',
        '@valerypopoff/rivet2-core',
        'run',
        'test:files',
        'test/does-not-exist.test.ts',
      ],
      { cwd: root, env, signal: t.signal, timeout: 15_000, maxBuffer: 128 * 1024, windowsHide: true },
    ),
    (error) => typeof error.code === 'number' && error.code !== 0 && /does-not-exist/.test(error.stderr),
  );
});

test('the real Core shard command accepts a quoted glob on the local host', { timeout: 25_000 }, async (t) => {
  // The first of many shards executes one real file without repeating the full suite.
  const { stdout } = await run(
    process.execPath,
    [path.join(root, '.yarn/releases/yarn-4.17.1.cjs'), 'workspace', '@valerypopoff/rivet2-core', 'run', 'test:shard'],
    {
      cwd: root,
      env: { ...env, RIVET_CORE_TEST_SHARD: '1/65536' },
      signal: t.signal,
      timeout: 20_000,
      maxBuffer: 128 * 1024,
      windowsHide: true,
    },
  );
  assert.match(stdout, /# tests [1-9]\d*/);
  assert.match(stdout, /# fail 0\b/);
});

test('root tsx without the package config cannot masquerade as Core validation', { timeout: 20_000 }, async (t) => {
  await assert.rejects(
    run(
      process.execPath,
      [
        path.join(root, '.yarn/releases/yarn-4.17.1.cjs'),
        'exec',
        'tsx',
        '--test',
        'packages/core/test/imports/CompilerConfiguration.test.ts',
      ],
      { cwd: root, env, signal: t.signal, timeout: 15_000, maxBuffer: 128 * 1024, windowsHide: true },
    ),
    (error) =>
      typeof error.code === 'number' &&
      error.code !== 0 &&
      /must select its tsconfig explicitly/.test(error.stdout + error.stderr),
  );
});
