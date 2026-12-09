import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import net from 'node:net';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { performance } from 'node:perf_hooks';
import { runLocalCommand } from './local-command.mjs';
import {
  assertManagedDataReport,
  assertFixtureStartupReport,
  cleanupTransitionFixtures,
  prepareTransitionImages,
} from './rehearse-release-contracts.mjs';
import {
  checkoutSource,
  cleanupContainers,
  clientEnvironment,
  executePhases,
  failureMessage,
  makeDeadline,
  ownershipLabel,
  readJsonArtifact,
  saveFinalResult,
} from './rehearse-source-contracts.mjs';

export const browserLimits = Object.freeze({
  total: 35 * 60_000,
  checkout: 300_000,
  install: 180_000,
  build: 15 * 60_000,
  prepare: 240_000,
  tests: 12 * 60_000,
});
const recipes = {
  '.github/workflows/studio-server-verification-jobs.yml':
    'e811fe279714e540d60cbbd5d642c15dd6bb25fe23c534a972f05d6422826c32',
  'packages/studio-server-web/playwright.ci.config.ts':
    'a8955163d84a8590fabf9faa3e1a24daf1f2aee7da77f7d7dd117ceb4e9f94c7',
};

export function assertBrowserSelection(shard, node = process.versions.node) {
  assert.match(shard ?? '', /^[1-7]\/7$/, 'Select one complete CI browser shard, for example 1/7');
  assert.equal(node.split('.')[0], '24', 'Local Playwright checks require Node 24, matching the CI browser host');
}

export function assertBrowserRecipe(contents) {
  for (const [file, hash] of Object.entries(recipes)) {
    assert.equal(
      crypto
        .createHash('sha256')
        .update(String(contents[file] ?? '').replaceAll('\r\n', '\n'))
        .digest('hex'),
      hash,
      `Unsupported browser job contract: ${file}`,
    );
  }
  const workflow = contents['.github/workflows/studio-server-verification-jobs.yml'];
  const image = workflow.match(
    /RIVET_CI_BROWSER_IMAGE:\s+(mcr\.microsoft\.com\/playwright:v([\d.]+)-noble@sha256:[a-f0-9]{64})/,
  );
  assert.ok(image, 'Missing pinned browser image');
  return { image: image[1], version: image[2] };
}

export function assertBrowserReport(report, selectedFiles) {
  assert.ok(Array.isArray(selectedFiles) && selectedFiles.length > 0, 'Missing selected test files');
  const fileName = (file) => {
    assert.ok(typeof file === 'string' && file.length > 0, 'Invalid selected test files');
    return path.posix.basename(file.replaceAll('\\', '/'));
  };
  const expected = selectedFiles.map(fileName).sort();
  assert.equal(new Set(expected).size, expected.length, 'Duplicate selected test files');
  assert.ok(
    report && Number.isSafeInteger(report.stats?.expected) && report.stats.expected > 0,
    'No passing browser tests were reported',
  );
  assert.equal(report.stats.unexpected, 0, 'Browser tests failed');
  assert.equal(report.stats.flaky, 0, 'Browser retries are not a clean local result');
  assert.equal(report.stats.skipped, 0, 'This local browser shard skipped tests; its coverage is incomplete');
  assert.ok(Array.isArray(report.errors) && report.errors.length === 0, 'Browser infrastructure errors were reported');
  const actual = new Set();
  let executed = 0;
  const visit = (suites) => {
    for (const suite of suites ?? []) {
      for (const spec of suite.specs ?? []) {
        for (const test of spec.tests ?? []) {
          assert.equal(test.status, 'expected', 'Browser test did not pass');
          assert.equal(test.results?.length, 1, 'Browser test was retried or has no result');
          assert.equal(test.results[0].status, 'passed', 'Browser test did not pass');
          assert.equal(test.results[0].retry, 0, 'Browser test was retried');
          assert.equal(test.results[0].errors?.length, 0, 'Browser test reported errors');
          actual.add(fileName(spec.file ?? suite.file));
          executed++;
        }
      }
      visit(suite.suites);
    }
  };
  visit(report.suites);
  assert.deepEqual([...actual].sort(), expected, 'Browser report does not cover the selected test files');
  assert.equal(executed, report.stats.expected, 'Browser report count does not match executed tests');
  return { passed: report.stats.expected, skipped: report.stats.skipped, durationMs: report.stats.duration };
}

export function hostCheckEnvironment(context, source = process.env) {
  assert.ok(typeof context === 'string' && context.length > 0, 'A validated Docker context is required');
  const env = clientEnvironment(source);
  const originalPath = Object.entries(env).find(([key]) => key.toUpperCase() === 'PATH')?.[1] ?? '';
  for (const key of Object.keys(env)) if (key.toUpperCase() === 'PATH') delete env[key];
  env.PATH = path.dirname(process.execPath) + path.delimiter + originalPath;
  env.DOCKER_CONTEXT = context;
  return env;
}

export function availablePreviewPort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      server.close((error) => (error ? reject(error) : resolve(port)));
    });
  });
}

/** Build and test a selected CI shard from a fresh host checkout. Chromium is
 * the pinned Linux runtime; Node stays on the host so real-service fixtures
 * can use Docker without exposing its socket inside the test container. */
export async function runBrowserPhase({
  snapshot,
  source,
  output,
  context,
  shard,
  signal,
  getCleanupDeadline,
  managedData = false,
}) {
  if (shard !== undefined) assertBrowserSelection(shard);
  else assert.ok(managedData && process.versions.node.split('.')[0] === '24', 'Managed local checks require Node 24');
  const prefix = shard === undefined ? 'managed' : 'browser';
  const work = path.join(output, `${prefix}-checkout`);
  fs.mkdirSync(work);
  const artifacts = path.join(output, `${prefix}-artifacts`);
  fs.mkdirSync(artifacts);
  const runId = crypto.randomUUID();
  const state = {
    runId,
    source,
    shard,
    phases: [],
    outcome: 'failed',
    localDiagnosticOnly: true,
    host: { platform: process.platform, node: process.version, processors: os.availableParallelism() },
  };
  const save = () =>
    fs.writeFileSync(path.join(output, `${prefix}-result.json`), `${JSON.stringify(state, null, 2)}\n`);
  const started = performance.now();
  const deadline = makeDeadline(browserLimits.total, { signal });
  const expired = deadline.signal();
  expired.addEventListener('abort', getCleanupDeadline, { once: true });
  const env = hostCheckEnvironment(context);
  Object.assign(env, {
    CI: 'true',
    PLAYWRIGHT_HEADLESS: '1',
    PLAYWRIGHT_SLOW_MO: '0',
    PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD: '1',
    RIVET_API_TEST_RUNTIME: 'prebuilt',
    PW_TEST_CONNECT_WS_ENDPOINT: 'ws://127.0.0.1:3100/',
    PW_TEST_CONNECT_EXPOSE_NETWORK: '<loopback>',
    PLAYWRIGHT_JSON_OUTPUT_NAME: path.join(artifacts, 'report.json'),
  });
  if (shard !== undefined) env.RIVET_EDITOR_TEST_SHARD = shard;
  if (managedData) {
    state.managedOwner = crypto.randomUUID();
    env.RIVET_LOCAL_TRANSITION_OWNER = state.managedOwner;
  }
  const command = async (program, args, time, { log, allowFailure = false } = {}) => {
    const result = await runLocalCommand(program, args, {
      cwd: work,
      env,
      log: log && path.join(artifacts, log),
      phaseDeadline: time,
      maxOutputBytes: 16 * 1024 * 1024,
      allowFailure: true,
    });
    if (!allowFailure && result.exitCode !== 0)
      throw new Error(`${program} ${args.join(' ')} exited ${result.exitCode}${log ? `; see ${log}` : ''}`);
    return result;
  };
  const docker = (args, time, options = {}) =>
    command('docker', ['--context', context, ...args], time, { ...options, allowFailure: true });
  const yarn = (args, time, log) =>
    command(process.execPath, ['.yarn/releases/yarn-4.17.1.cjs', ...args], time, { log });
  let creationAttempted = false,
    uncertainCreate = false;
  try {
    await executePhases(
      [
        {
          name: `${prefix}-checkout`,
          cap: browserLimits.checkout,
          run: async (time) => {
            await checkoutSource({
              sha: source.sha,
              tree: source.tree,
              snapshot,
              command: async (bin, args) => (await command(bin, args, time)).stdout,
            });
            state.recipe = assertBrowserRecipe(
              Object.fromEntries(
                Object.keys(recipes).map((file) => [file, fs.readFileSync(path.join(work, file), 'utf8')]),
              ),
            );
            const manifest = JSON.parse(fs.readFileSync(path.join(work, 'package.json'), 'utf8'));
            assert.equal(
              manifest.scripts['studio-server:ui:ci'],
              'node .yarn/releases/yarn-4.17.1.cjs workspace @valerypopoff/rivet-studio-server-web exec playwright test -c playwright.ci.config.ts',
            );
            if (managedData)
              assert.equal(
                JSON.parse(fs.readFileSync(path.join(work, 'packages/studio-server-api/package.json'), 'utf8')).scripts[
                  'test:retained-provenance-managed'
                ],
                'tsx src/tests/retained-data-provenance.integration.ts',
              );
            if (shard !== undefined) {
              const { selectEditorCiShard } = await import(
                pathToFileURL(path.join(work, 'scripts/ci/editor-test-shards.mjs')).href
              );
              state.selection = selectEditorCiShard(shard);
              assert.ok(state.selection.specs.length > 0);
            }
            for (const file of ['.yarn/install-state.gz', '.yarn/unplugged', 'packages/studio-server-web/dist'])
              assert.ok(!fs.existsSync(path.join(work, file)), `Inherited browser state: ${file}`);
          },
        },
        {
          name: `${prefix}-install`,
          cap: browserLimits.install,
          run: async (time) => {
            await yarn(['install', '--immutable', '--immutable-cache'], time, 'install.log');
            await command(process.execPath, ['scripts/checks/check-pnp-install-state.mjs', '--fresh'], time);
          },
        },
        {
          name: `${prefix}-ha-browser-dependencies`,
          cap: browserLimits.install,
          run: async (time) => {
            assert.ok(
              !fs.existsSync(path.join(work, 'packages/core/dist')),
              'HA browser prerequisite must start without a compiled Core',
            );
            const control = await command(
              process.execPath,
              [
                '.yarn/releases/yarn-4.17.1.cjs',
                'node',
                '--input-type=module',
                '-e',
                "import { loadHaBrowserRuntime } from './deploy/studio-server/scripts/lib/ha-browser-probe.mjs'; loadHaBrowserRuntime(process.cwd());",
              ],
              time,
              { log: 'ha-browser-cold-control.log', allowFailure: true },
            );
            assert.equal(
              control.exitCode,
              1,
              'The cold HA control did not return the expected missing-dependency error',
            );
            assert.match(control.stderr, /packages[\\/]core[\\/]dist[\\/]cjs[\\/]bundle\.cjs/);
            await yarn(['node', 'scripts/ci/ha-browser-runtime.mjs'], time, 'ha-browser-dependencies.log');
            state.haBrowserDependencies = { coldCoreAbsent: true, prepared: true };
          },
        },
        {
          name: `${prefix}-build`,
          cap: browserLimits.build,
          run: (time) => yarn(['studio-server:build'], time, 'build.log'),
        },
        ...(managedData
          ? [
              {
                name: 'fixture-startup',
                cap: 60000,
                run: async (time) => {
                  state.managedImages = await prepareTransitionImages(docker, time, false);
                  save();
                  const result = await yarn(
                    [
                      'workspace',
                      '@valerypopoff/rivet-studio-server-api',
                      'exec',
                      'tsx',
                      'src/tests/managed-fixture-startup.integration.ts',
                    ],
                    time,
                    'fixture-startup.log',
                  );
                  state.fixtureStartup = assertFixtureStartupReport(result.stdout);
                },
              },
              {
                name: 'managed-data',
                cap: 180_000,
                run: async (time) => {
                  state.managedImages = await prepareTransitionImages(docker, time);
                  const result = await yarn(
                    ['workspace', '@valerypopoff/rivet-studio-server-api', 'run', 'test:retained-provenance-managed'],
                    time,
                    'managed-data.log',
                  );
                  state.managedData = assertManagedDataReport(result.stdout);
                  state.managedCleanup = await cleanupTransitionFixtures({
                    docker,
                    runId: state.managedOwner,
                    images: Object.values(state.managedImages),
                    deadline: time,
                  });
                  assert.equal(state.managedCleanup.confirmed, true, state.managedCleanup.error);
                  assert.equal(
                    state.managedCleanup.removed.length + state.managedCleanup.networks.length,
                    0,
                    'Managed fixture left resources after success',
                  );
                },
              },
            ]
          : []),
        ...(shard === undefined
          ? []
          : [
              {
                name: 'browser-runtime',
                cap: browserLimits.prepare,
                run: async (time) => {
                  env.RIVET_CI_PLAYWRIGHT_VERSION = state.recipe.version;
                  const pull = await docker(['pull', state.recipe.image], time, { log: 'image.log' });
                  assert.equal(pull.exitCode, 0, 'Pinned browser image is unavailable');
                  const inspected = await docker(['image', 'inspect', state.recipe.image], time);
                  assert.equal(inspected.exitCode, 0);
                  const [image] = JSON.parse(inspected.stdout);
                  assert.equal(image.Os, 'linux');
                  assert.equal(image.Architecture, 'amd64');
                  state.image = image.Id;
                  save();
                  creationAttempted = true;
                  uncertainCreate = true;
                  const created = await docker(
                    [
                      'create',
                      '--pull=never',
                      '--init',
                      '--ipc=host',
                      '--memory=16g',
                      '--log-driver=json-file',
                      '--log-opt=max-size=8m',
                      '--log-opt=max-file=1',
                      '--label',
                      `${ownershipLabel}=${runId}`,
                      '--name',
                      `rivet-local-browser-${runId}`,
                      '--publish',
                      '127.0.0.1:3100:3100',
                      '--mount',
                      `type=bind,source=${work},target=/workspace,readonly`,
                      '--workdir',
                      '/workspace',
                      '--env',
                      'PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1',
                      state.image,
                      'node',
                      '.yarn/releases/yarn-4.17.1.cjs',
                      'workspace',
                      '@valerypopoff/rivet-studio-server-web',
                      'exec',
                      'playwright',
                      'run-server',
                      '--host',
                      '0.0.0.0',
                      '--port',
                      '3100',
                    ],
                    time,
                  );
                  assert.equal(created.exitCode, 0, created.stderr);
                  assert.match(created.stdout.trim(), /^[a-f0-9]{64}$/);
                  state.containerId = created.stdout.trim();
                  save();
                  uncertainCreate = false;
                  assert.equal((await docker(['start', state.containerId], time)).exitCode, 0);
                  const ready = makeDeadline(Math.min(time.remaining(), 30000), { signal });
                  while (true) {
                    const logs = await docker(['logs', state.containerId], ready);
                    if ((logs.stdout + logs.stderr).includes('Listening on ws://0.0.0.0:3100/')) break;
                    assert.equal(
                      (
                        await docker(['inspect', '--format', '{{.State.Running}}', state.containerId], ready)
                      ).stdout.trim(),
                      'true',
                    );
                    await new Promise((resolve) => setTimeout(resolve, 200));
                  }
                  await yarn(['node', 'scripts/ci/verify-browser-environment.mjs'], time, 'environment.log');
                },
              },
              {
                name: 'browser-tests',
                cap: browserLimits.tests,
                run: async (time) => {
                  state.previewPort = await availablePreviewPort();
                  env.PLAYWRIGHT_CI_PORT = String(state.previewPort);
                  save();
                  await yarn(
                    ['studio-server:ui:ci', '--reporter=list,json', '--output', path.join(artifacts, 'test-results')],
                    time,
                    'tests.log',
                  );
                  const file = path.join(artifacts, 'report.json');
                  state.tests = assertBrowserReport(readJsonArtifact(file, 16 * 1024 * 1024), state.selection.specs);
                },
              },
            ]),
        {
          name: `${prefix}-integrity`,
          run: async (time) => {
            const status = await command(
              'git',
              ['--no-replace-objects', '-c', 'core.fsmonitor=false', 'status', '--porcelain', '--untracked-files=all'],
              time,
            );
            assert.equal(status.stdout.trim(), '', 'Browser verification changed tracked source');
          },
        },
      ],
      { state, deadline, save },
    );
    state.outcome = 'passed';
  } catch (error) {
    state.failure = failureMessage(error);
  } finally {
    expired.removeEventListener('abort', getCleanupDeadline);
    state.cleanup = creationAttempted
      ? await cleanupContainers({
          docker,
          runId,
          image: state.image,
          deadline: getCleanupDeadline(),
          created: state.containerId,
          uncertainCreate,
        })
      : { confirmed: true, removed: [] };
    if (!state.cleanup.confirmed) {
      state.outcome = 'failed';
      state.failure ??= state.cleanup.error ?? 'Browser container cleanup is unconfirmed';
    }
    if (managedData) {
      state.managedCleanup = await cleanupTransitionFixtures({
        docker,
        runId: state.managedOwner,
        images: Object.values(state.managedImages ?? {}),
        deadline: getCleanupDeadline(),
      });
      if (!state.managedCleanup.confirmed) {
        state.outcome = 'failed';
        state.failure ??= state.managedCleanup.error ?? 'Managed fixture cleanup is unconfirmed';
      }
    }
    state.durationMs = Math.round(performance.now() - started);
    saveFinalResult(state, save);
  }
  return state;
}
