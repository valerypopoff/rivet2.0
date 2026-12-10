import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { assertNodeChecks, runNodeChecks } from './local-test-checks.mjs';
import { runLocalCommand } from './local-command.mjs';
import { collectLocalFixtureDiagnostics } from './local-fixture-diagnostics.mjs';
import {
  assertResources,
  checkoutSource,
  containerArguments,
  executePhases,
  failureMessage,
  makeDeadline,
  readJsonArtifact,
  runContainer,
  saveFinalResult,
} from './rehearse-source-contracts.mjs';

export const transitionOwnerLabel = 'com.rivet.local-transition.run';
export const storageLifecycleTestFiles = Object.freeze([
  'src/tests/managed-operations.test.ts',
  'src/tests/workflow-storage-services.test.ts',
  'src/tests/managed-maintenance.test.ts',
  'src/tests/managed-storage-readiness.test.ts',
  'src/tests/managed-fixture-cleanup-failure.test.ts',
  'src/tests/managed-fixture-lifecycle.test.ts',
  'src/tests/managed-history-cleanup-native.test.ts',
  'src/tests/managed-fixture-unsettled.test.ts',
  'src/tests/writer-fixture-database.test.ts',
  'src/tests/process-retirement.test.ts',
  'src/tests/lifecycle-boundaries.test.ts',
  'src/tests/workflow-events.test.ts',
  'src/tests/web-app-action-coordinator.test.ts',
]);
export const transitionLimits = Object.freeze({
  total: 20 * 60_000,
  checkout: 300_000,
  install: 180_000,
  build: 600_000,
  tests: 300_000,
});
export const transitionImages = Object.freeze({
  postgres: 'postgres:16.8-alpine',
  minio:
    'alpine/minio:RELEASE.2025-10-15T17-29-55Z@sha256:cf23643a6cf9ce159c57643ceb88279e431262282428c9e0bf3a7ef1a97e84b4',
  reader: 'node:24.22.1-alpine@sha256:06d7adf3e0ef61a13f1d28682726366f97a15aa1888c934d3ecec86c33918b53',
});
const builds = [
  'rivet2-core',
  'rivet2-node',
  'rivet2-evaluations',
  'rivet-studio-server-shared',
  'rivet-studio-server-bootstrap',
  'rivet-studio-server-api',
];
const pilot = 'packages/studio-server-api/dist/studio-server-api/src/scripts/hosted-isolation/endpoint-pilot.js';
// One owner for Core selection, execution and acceptance. Other lifecycle
// checks keep their existing contracts; this is not a second workflow engine.
export const coreCheck = Object.freeze({
  id: 'core-tests',
  command: Object.freeze(['workspace', '@valerypopoff/rivet2-core', 'run', 'test:files']),
  cwd: 'packages/core',
  config: 'packages/core/tsconfig.json',
  runtime: 'v24.22.1',
  fileArgs: Object.freeze(['test/**/*.test.ts']),
  log: 'core-tests.tap',
  required: (changed) =>
    changed.some((file) =>
      /^(?:packages\/core\/|(?:package\.json|yarn\.lock|\.yarnrc\.yml|\.pnp\.[^/]+|tsconfig\.base\.json)$|\.github\/(?:workflows\/build\.yml|actions\/setup-yarn\/)|scripts\/checks\/(?:core-test-command\.test|import-boundaries)\.mjs$|scripts\/ci\/(?:validate-commit|rehearse-source-contracts|rehearse-release-contracts|local-test-checks(?:\.test)?|local-test-report|local-core-check\.test)\.mjs$)/.test(
        file,
      ),
    ),
  async files(git, sha) {
    const files = (await git(['ls-tree', '-r', '--name-only', '-z', sha, '--', 'packages/core/test']))
      .split('\0')
      .filter((file) => file.startsWith('packages/core/test/') && file.endsWith('.test.ts'))
      .sort();
    assert.ok(files.length > 0, 'Core suite inventory is empty');
    return files;
  },
});

const apiDirectory = 'packages/studio-server-api';
const apiTestCommand = Object.freeze([
  'workspace',
  '@valerypopoff/rivet-studio-server-api',
  'run',
  'test:files',
  '--test-reporter=tap',
]);
export const workerCheck = Object.freeze({
  id: 'worker-scheduling',
  cwd: apiDirectory,
  config: null,
  command: apiTestCommand,
  fileArgs: Object.freeze(['src/tests/hosted-execution-pool.test.ts']),
  log: 'worker-tests.tap',
});
export const storageSourceCheck = Object.freeze({
  id: 'storage-source',
  cwd: apiDirectory,
  config: null,
  command: apiTestCommand,
  fileArgs: storageLifecycleTestFiles,
  log: 'storage-lifecycle-tests.tap',
});
export const storageCompiledCheck = Object.freeze({
  id: 'storage-compiled',
  cwd: apiDirectory,
  config: null,
  command: Object.freeze([
    'workspace',
    '@valerypopoff/rivet-studio-server-api',
    'exec',
    'node',
    '--test',
    '--test-reporter=tap',
  ]),
  fileArgs: Object.freeze([
    'dist/studio-server-api/src/tests/managed-storage-readiness.test.js',
    'dist/studio-server-api/src/tests/managed-history-cleanup-native.test.js',
  ]),
  log: 'compiled-readiness.tap',
});

export function processNodeScopes({ source, runId, coreFiles, runtime = coreCheck.runtime, platform = 'linux' }) {
  const checks = [
    ...(coreFiles === undefined ? [] : [coreCheck]),
    workerCheck,
    storageSourceCheck,
    storageCompiledCheck,
  ];
  return checks.map((check) => ({
    check,
    source,
    runId,
    runtime,
    platform,
    files: check === coreCheck ? coreFiles : check.fileArgs.map((file) => path.posix.join(check.cwd, file)),
  }));
}

export async function prepareTransitionImages(docker, deadline, includeReader = true) {
  const resolved = {};
  for (const [role, reference] of Object.entries(transitionImages).filter(
    ([role]) => includeReader || role !== 'reader',
  )) {
    let result = await docker(['image', 'inspect', reference], deadline);
    if (result.exitCode) {
      assert.match(result.stderr, /No such (image|object)/i);
      assert.equal((await docker(['pull', reference], deadline)).exitCode, 0, 'Fixture image pull failed');
      result = await docker(['image', 'inspect', reference], deadline);
    }
    assert.equal(result.exitCode, 0);
    const [image] = JSON.parse(result.stdout);
    assert.equal(image.Os, 'linux');
    assert.equal(image.Architecture, 'amd64');
    assert.match(image.Id, /^sha256:[a-f0-9]{64}$/);
    resolved[role] = image.Id;
  }
  return resolved;
}

export function assertPrePushSelection({ base, sha, changed, browserShard }) {
  assert.match(base ?? '', /^[a-f0-9]{40}$/, 'Pre-push requires an explicit full base commit');
  assert.match(sha ?? '', /^[a-f0-9]{40}$/);
  assert.ok(Array.isArray(changed));
  const ui = changed.filter((file) =>
    /^(?:packages\/(?:app|app-executor|studio-server-web|studio-server-shared|core|node|evaluations)\/|packages\/studio-server-api\/src\/(?!tests\/|scripts\/)|scripts\/ci\/(?:rehearse-browser|editor-test)|\.github\/workflows\/studio-server-verification-jobs\.yml|(?:package\.json|yarn\.lock|\.pnp\.|\.yarnrc|tsconfig\.base\.json))/.test(
      file,
    ),
  );
  if (ui.length)
    assert.match(browserShard ?? '', /^[1-7]\/7$/, 'UI changes require an explicit complete --browser-shard');
  return {
    base,
    changed,
    ui,
    required: [
      'source',
      'native',
      'managed-data',
      'linux-worker',
      ...(coreCheck.required(changed) ? [coreCheck.id] : []),
      ...(browserShard ? ['browser'] : []),
    ],
  };
}

export async function readPrePushSelection({ git, base, sha, browserShard }) {
  await git(['merge-base', '--is-ancestor', base, sha]);
  const changed = (await git(['diff', '--no-renames', '--name-only', '-z', base, sha])).split('\0').filter(Boolean);
  const selection = assertPrePushSelection({ base, sha, changed, browserShard });
  if (selection.required.includes(coreCheck.id)) selection.coreFiles = await coreCheck.files(git, sha);
  return selection;
}

export function assertManagedDataReport(log) {
  const reports = String(log)
    .split(/\r?\n/)
    .filter((line) => line.startsWith('{'))
    .map((line) => {
      try {
        return JSON.parse(line);
      } catch {
        return null;
      }
    })
    .filter((value) => value?.contract === 'retained-data-provenance-v1');
  assert.equal(reports.length, 1, 'Missing or duplicated managed lifecycle result');
  return assertManagedDataResult(reports[0]);
}

function assertManagedDataResult(report) {
  assert.equal(report?.contract, 'retained-data-provenance-v1', 'Missing managed lifecycle result');
  assert.equal(report.outcome, 'passed');
  assert.equal(report.ownersVerified, 5);
  assert.equal(report.writerSettlementVerified, true, 'Real storage writer settlement was not verified');
  assert.ok(
    Number.isSafeInteger(report.volumeRuns) && report.volumeRuns >= 751 && report.volumeRuns <= 1000,
    'Maximum recording volume was not exercised',
  );
  assert.ok(
    Number.isSafeInteger(report.inventoryBytes) &&
      report.inventoryBytes > 0 &&
      report.inventoryBytes <= 2 * 1024 * 1024,
  );
  for (const key of ['actionId', 'recordingId'])
    assert.ok(typeof report[key] === 'string' && report[key].length > 0 && report[key].length <= 256);
  assert.ok(Array.isArray(report.historyTables) && report.historyTables.includes('workflow_recordings'));
  assert.ok(report.historyTables.every((name) => typeof name === 'string' && name.length > 0));
  assert.equal(new Set(report.historyTables).size, report.historyTables.length);
  assert.equal(report.recoveryToNextOwner?.outcome, 'passed', 'Missing recovered-next-owner evidence');
  assert.equal(report.recoveryToNextOwner.preservedRecordings, report.volumeRuns);
  for (const key of ['failedOperationId', 'nextOperationId'])
    assert.match(report.recoveryToNextOwner[key] ?? '', /^rivet-q-\d+-\d+$/);
  assert.notEqual(report.recoveryToNextOwner.failedOperationId, report.recoveryToNextOwner.nextOperationId);
  const preserved = report.acknowledgedRecoveryToNextOwner;
  assert.equal(preserved?.outcome, 'passed', 'Missing acknowledged-baseline preservation recovery');
  assert.equal(preserved.preservedRecordings, report.volumeRuns + 1);
  for (const field of [
    'originalRunRecordingPreserved',
    'originPreserved',
    'interruptedCompletionResumed',
    'nextPreparationVerified',
  ])
    assert.equal(preserved[field], true, 'Incomplete preservation recovery evidence');
  assert.equal(preserved.failedOperationId, report.recoveryToNextOwner.nextOperationId);
  assert.match(preserved.nextOperationId ?? '', /^rivet-q-\d+-\d+$/);
  assert.notEqual(preserved.failedOperationId, preserved.nextOperationId);
  return report;
}

export function assertFixtureStartupReport(log) {
  const reports = String(log)
    .split(/\r?\n/)
    .filter((line) => line.startsWith('{'))
    .map((line) => {
      try {
        return JSON.parse(line);
      } catch {
        return null;
      }
    })
    .filter((report) => report?.contract === 'managed-fixture-startup-v1');
  assert.equal(reports.length, 1, 'Missing or duplicated cold fixture startup proof');
  const report = reports[0];
  assert.equal(report.outcome, 'passed');
  assert.ok(['win32', 'linux', 'darwin'].includes(report.platform));
  assert.match(report.runtime, /^v24\./);
  for (const flag of ['probeWhileHeld', 'readyAfterRelease', 'cleanupConfirmed'])
    assert.equal(report[flag], true, `Missing cold fixture proof: ${flag}`);
  return report;
}

export function assertPrePushResult(state) {
  assert.ok(Array.isArray(state.prePush?.required), 'Missing required-stage manifest');
  assert.equal(new Set(state.prePush.required).size, state.prePush.required.length);
  assert.ok(
    state.prePush.required.every((name) =>
      ['source', 'native', 'managed-data', 'linux-worker', coreCheck.id, 'browser'].includes(name),
    ),
    'Unknown required stage',
  );
  for (const name of ['source', 'native', 'managed-data', 'linux-worker'])
    assert.ok(state.prePush.required.includes(name), `Missing required stage: ${name}`);
  assert.ok(Array.isArray(state.prePush.changed), 'Missing source change list');
  if (coreCheck.required(state.prePush.changed))
    assert.ok(state.prePush.required.includes(coreCheck.id), 'Missing required Core stage');
  assert.equal(state.job?.outcome, 'passed', 'Source/native gate is incomplete');
  for (const name of ['source', 'native'])
    assert.ok(
      state.job.phases?.some((p) => p.name === name && p.status === 'passed'),
      `Missing source result: ${name}`,
    );
  assert.equal(state.process?.outcome, 'passed', 'Linux process gate is incomplete');
  assert.equal(state.process?.cleanup?.confirmed, true);
  assertManagedDataResult(state.managedData);
  const host = state.browser ?? state.managedDataHost;
  assertFixtureStartupReport(JSON.stringify(host?.fixtureStartup));
  assert.equal(host?.haBrowserDependencies?.coldCoreAbsent, true, 'Missing cold HA browser dependency control');
  assert.equal(host?.haBrowserDependencies?.prepared, true, 'HA browser dependencies were not prepared');
  assertProcessStages(state.process.result, {
    source: state.source,
    runId: state.process.runId,
    coreFiles: state.prePush.required.includes(coreCheck.id) ? state.prePush.coreFiles : undefined,
  });
  if (state.prePush?.required.includes('browser')) {
    assert.equal(state.browser?.outcome, 'passed', 'Required browser gate is incomplete');
    assert.ok(state.browser?.tests?.passed > 0 && state.browser.tests.skipped === 0);
  }
}

export function assertWriterProcessReport(report) {
  assert.equal(report?.contract, 'api-writer-settlement-v2', 'Missing compiled API writer-settlement result');
  assert.equal(report.outcome, 'passed');
  assert.equal(report.platform, 'linux');
  assert.equal(report.runtime, 'v24.22.1');
  assert.equal(report.writerSettlementProtocol, 1);
  assert.equal(report.observationMs, 16000);
  assert.equal(report.processExitConfirmed, true);
  assert.equal(report.eventCompletionVerified, true, 'Event completion settlement was not verified');
  assert.equal(report.cancellationCoordinatorJoined, true, 'API cancellation coordinator was not joined');
  return report;
}

export function assertProcessStages(result, context) {
  assert.equal(result?.outcome, 'passed', result?.failure ?? 'Linux process job failed');
  assert.deepEqual(
    result.phases?.map((phase) => [phase.name, phase.status]),
    [
      'environment',
      'checkout',
      'install',
      'build',
      ...(context.coreFiles === undefined ? [] : [coreCheck.id]),
      'worker-scheduling',
      'storage-lifecycle',
      'fixture-admission',
      'endpoint-process',
      'storage-writer-process',
      'integrity',
    ].map((name) => [name, 'passed']),
  );
  assertProcessReport(result.pilot);
  assertNodeChecks(result.nodeChecks, processNodeScopes(context));
  assertWriterProcessReport(result.writerSettlement);
}

export function assertProcessReport(report) {
  assert.equal(report.platform, 'linux');
  assert.equal(report.runtime, 'v24.22.1');
  for (const flag of ['productionRuntime', 'replacementWithoutReplay', 'loopIsolationAndConfirmedExit'])
    assert.equal(report[flag], true, `Missing process proof: ${flag}`);
  assert.equal(report.productionQualified, false);
  return report;
}

/** Only this gate's labelled fixtures may be reclaimed. A foreign image or
 * network, or any failed observation/removal, leaves cleanup unconfirmed. */
export async function cleanupTransitionFixtures({ docker, runId, images, deadline, uncertainNetwork = false }) {
  const result = { confirmed: false, removed: [], networks: [] };
  try {
    const list = async (kind) => {
      const r = await docker(
        kind === 'container'
          ? ['ps', '-aq', '--no-trunc', '--filter', `label=${transitionOwnerLabel}=${runId}`]
          : ['network', 'ls', '-q', '--no-trunc', '--filter', `label=${transitionOwnerLabel}=${runId}`],
        deadline,
      );
      assert.equal(r.exitCode, 0, `Cannot observe transition ${kind}s`);
      const ids = r.stdout.trim().split(/\s+/).filter(Boolean);
      assert.ok(
        ids.length <= 8 && ids.every((id) => /^[a-f0-9]{64}$/.test(id)),
        'Invalid transition resource inventory',
      );
      return ids;
    };
    for (const id of await list('container')) {
      const r = await docker(['inspect', id], deadline);
      assert.equal(r.exitCode, 0);
      const [item] = JSON.parse(r.stdout);
      assert.equal(item.Id, id);
      assert.equal(item.Config.Labels[transitionOwnerLabel], runId);
      assert.ok(images.includes(item.Image), 'Foreign transition image');
      assert.equal((await docker(['rm', '--force', '--volumes', id], deadline)).exitCode, 0, 'Fixture removal failed');
      result.removed.push(id);
    }
    const networks = await list('network');
    if (uncertainNetwork && !networks.length)
      throw Error('Network creation was uncertain and no owned network was observed');
    for (const id of networks) {
      const r = await docker(['network', 'inspect', id], deadline);
      assert.equal(r.exitCode, 0);
      const [item] = JSON.parse(r.stdout);
      assert.equal(item.Id, id);
      assert.equal(item.Labels[transitionOwnerLabel], runId);
      assert.equal(item.Driver, 'bridge');
      assert.deepEqual(item.Containers ?? {}, {});
      assert.equal((await docker(['network', 'rm', id], deadline)).exitCode, 0, 'Fixture network removal failed');
      result.networks.push(id);
    }
    assert.deepEqual(await list('container'), []);
    assert.deepEqual(await list('network'), []);
    result.confirmed = true;
  } catch (error) {
    result.error = failureMessage(error);
  }
  return result;
}

export async function runProcessPhase({
  docker,
  snapshot,
  source,
  output,
  image,
  signal,
  getCleanupDeadline,
  coreFiles,
}) {
  const runId = crypto.randomUUID(),
    directory = path.join(output, 'process-artifacts'),
    input = path.join(output, 'process-input');
  fs.mkdirSync(directory);
  fs.chmodSync(directory, 0o777);
  fs.mkdirSync(input);
  const state = { runId, source, phases: [], outcome: 'failed', localDiagnosticOnly: true, resources: [] };
  const testContext = { source, runId, coreFiles };
  const save = () => fs.writeFileSync(path.join(output, 'process-result.json'), JSON.stringify(state, null, 2) + '\n');
  const deadline = makeDeadline(transitionLimits.total, { signal });
  const expiry = deadline.signal();
  expiry.addEventListener('abort', getCleanupDeadline, { once: true });
  const expectedImages = [image];
  try {
    await executePhases(
      [
        {
          name: 'process-fixtures',
          cap: 180_000,
          run: async (time) => {
            const resolved = await prepareTransitionImages(docker, time, false);
            expectedImages.push(...Object.values(resolved));
            state.uncertainNetwork = true;
            save();
            const network = await docker(
              ['network', 'create', '--label', `${transitionOwnerLabel}=${runId}`, `rivet-local-process-${runId}`],
              time,
            );
            assert.equal(network.exitCode, 0);
            assert.match(network.stdout.trim(), /^[a-f0-9]{64}$/);
            state.network = network.stdout.trim();
            state.uncertainNetwork = false;
            save();
            for (const [role, alias, args] of [
              ['postgres', 'pg', ['-e', 'POSTGRES_HOST_AUTH_METHOD=trust', '-e', 'POSTGRES_DB=rivet']],
              [
                'minio',
                'objectstore',
                [
                  '-e',
                  'MINIO_ROOT_USER=rivet-history',
                  '-e',
                  'MINIO_ROOT_PASSWORD=local-verification-only',
                  '-e',
                  'MINIO_REGION_NAME=us-east-1',
                ],
              ],
            ]) {
              const created = await docker(
                [
                  'create',
                  '--label',
                  `${transitionOwnerLabel}=${runId}`,
                  '--network',
                  state.network,
                  '--network-alias',
                  alias,
                  ...args,
                  resolved[role],
                  ...(role === 'minio' ? ['server', '/tmp/minio'] : []),
                ],
                time,
              );
              assert.equal(created.exitCode, 0);
              const id = created.stdout.trim();
              assert.match(id, /^[a-f0-9]{64}$/);
              state.resources.push({ role, id, image: resolved[role] });
              save();
              assert.equal((await docker(['start', id], time)).exitCode, 0);
            }
            fs.writeFileSync(
              path.join(input, 'storage.json'),
              JSON.stringify({
                protocol: 1,
                owner: runId,
                storage: {
                  storageMode: 'managed',
                  databaseMode: 'managed',
                  databaseSslMode: 'disable',
                  databaseConnectionString: 'postgres://postgres@pg:5432/rivet',
                  storageUrl: 'http://objectstore:9000/rivet-fixture',
                  objectStorageBucket: 'rivet-fixture',
                  objectStorageEndpoint: 'http://objectstore:9000',
                  objectStorageRegion: 'us-east-1',
                  objectStoragePrefix: 'workflows/',
                  objectStorageForcePathStyle: true,
                  storageAccessKeyId: 'rivet-history',
                  storageAccessKey: 'local-verification-only',
                  artifactsHostPath: '',
                  updatedAt: null,
                  source: 'app-settings',
                },
              }),
              { mode: 0o644 },
            );
          },
        },
        {
          name: 'linux-process-contract',
          run: async (time) => {
            const args = containerArguments({
              runId,
              image,
              snapshot,
              result: directory,
              sha: source.sha,
              tree: source.tree,
              remaining: time.remaining(),
              checkoutRemaining: Math.min(transitionLimits.checkout, time.remaining()),
            });
            args.splice(
              args.length - 1,
              0,
              '--network',
              state.network,
              '--label',
              `${transitionOwnerLabel}=${runId}`,
              '--env',
              `RIVET_LOCAL_TRANSITION_OWNER=${runId}`,
              '--env',
              `RIVET_LOCAL_CORE_TESTS=${coreFiles === undefined ? '0' : '1'}`,
              '--mount',
              `type=bind,source=${input},target=/fixture,readonly`,
            );
            args.push('--process-contract');
            state.container = await runContainer({
              docker,
              args,
              runId,
              image,
              deadline: time,
              getCleanupDeadline,
              onLog: (log) => fs.writeFileSync(path.join(directory, 'job.log'), log),
            });
            const file = path.join(directory, 'result.json');
            if (fs.existsSync(file)) {
              try {
                state.result = readJsonArtifact(file);
              } catch (error) {
                state.resultError = failureMessage(error);
              }
            }
            const reportedFailure =
              state.result?.source?.sha === source.sha &&
              state.result.source.tree === source.tree &&
              state.result.outcome === 'failed'
                ? state.result.failure
                : undefined;
            assert.equal(
              state.container.outcome,
              'passed',
              [reportedFailure, state.container.failure, state.container.cleanup?.error].filter(Boolean).join('\n'),
            );
            assert.ok(state.result, state.resultError ?? 'Missing Linux process result');
            assert.deepEqual(state.result.source, source);
            assertProcessStages(state.result, testContext);
          },
        },
      ],
      { state, deadline, save },
    );
    state.outcome = 'passed';
  } catch (error) {
    state.failure = failureMessage(error);
    try {
      save();
      const cleanup = getCleanupDeadline();
      state.failureDiagnostics = await collectLocalFixtureDiagnostics({
        containers: state.resources,
        ownerLabel: transitionOwnerLabel,
        ownerId: runId,
        remaining: () => cleanup.remaining(),
        run: (args, ms) => docker(args, makeDeadline(ms), { maxOutputBytes: 128 * 1024, killAfterMs: 100 }),
      });
    } catch (diagnosticError) {
      state.diagnosticFailure = failureMessage(diagnosticError);
    }
  } finally {
    expiry.removeEventListener('abort', getCleanupDeadline);
    state.cleanup = await cleanupTransitionFixtures({
      docker,
      runId,
      images: expectedImages,
      deadline: getCleanupDeadline(),
      uncertainNetwork: state.uncertainNetwork,
    });
    if (!state.cleanup.confirmed) {
      state.outcome = 'failed';
      state.failure ??= state.cleanup.error ?? 'Process fixture cleanup is unconfirmed';
    }
    saveFinalResult(state, save);
  }
  return state;
}

export async function runProcessInside() {
  const source = { sha: process.env.SOURCE_SHA, tree: process.env.SOURCE_TREE },
    work = '/work';
  const state = { source, phases: [], nodeChecks: [], outcome: 'failed' };
  const coreRequired = process.env.RIVET_LOCAL_CORE_TESTS === '1';
  const save = () => fs.writeFileSync('/result/result.json', JSON.stringify(state, null, 2) + '\n');
  const env = {
    PATH: process.env.PATH,
    HOME: '/home/runner',
    CI: 'true',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_TERMINAL_PROMPT: '0',
    GIT_NO_REPLACE_OBJECTS: '1',
    RIVET_LOCAL_TRANSITION_OWNER: process.env.RIVET_LOCAL_TRANSITION_OWNER,
  };
  const deadline = makeDeadline(
    Math.floor(Math.min(Number(process.env.JOB_REMAINING_MS), Number(process.env.JOB_EXPIRES_AT) - Date.now())),
  );
  const command = async (program, args, time, log, extraEnv = {}) => {
    const r = await runLocalCommand(program, args, {
      cwd: work,
      env: { ...env, ...extraEnv },
      log: log && path.join('/result', log),
      phaseDeadline: time,
      maxOutputBytes: 16 * 1024 * 1024,
      allowFailure: true,
    });
    assert.equal(r.exitCode, 0, `${program} ${args.join(' ')} failed; see ${log ?? 'job.log'}`);
    return r.stdout;
  };
  const yarn = (args, time, log, extraEnv) =>
    command(process.execPath, ['.yarn/releases/yarn-4.17.1.cjs', ...args], time, log, extraEnv);
  let testScopes = processNodeScopes({ source, runId: process.env.RIVET_LOCAL_TRANSITION_OWNER });
  const runTests = (ids, time) => {
    const selected = testScopes.filter((scope) => ids.includes(scope.check.id));
    assert.equal(selected.length, ids.length, 'Missing Node check declaration');
    return runNodeChecks(selected, {
      root: work,
      reportDirectory: '/result',
      deadline: time,
      results: state.nodeChecks,
      execute: (args, options) => yarn(args, options.deadline, options.log, options.env),
    });
  };
  try {
    await executePhases(
      [
        {
          name: 'environment',
          run: async () => {
            assert.equal(process.platform, 'linux');
            assert.equal(process.version, coreCheck.runtime);
            assert.equal(process.getuid(), 1001);
            assertResources((await import('./rehearse-source-contracts.mjs')).resourceFacts());
          },
        },
        {
          name: 'checkout',
          cap: transitionLimits.checkout,
          run: (time) =>
            checkoutSource({
              ...source,
              snapshot: '/snapshot.git',
              command: (bin, args) => command(bin, args, time),
            }),
        },
        {
          name: 'install',
          cap: transitionLimits.install,
          run: async (time) => {
            await yarn(['install', '--immutable', '--immutable-cache'], time, 'install.log');
            await command(process.execPath, ['scripts/checks/check-pnp-install-state.mjs', '--fresh'], time);
          },
        },
        {
          name: 'build',
          cap: transitionLimits.build,
          run: async (time) => {
            for (const name of builds)
              await yarn(['workspace', '@valerypopoff/' + name, 'run', 'build'], time, `build-${name}.log`);
          },
        },
        ...(coreRequired
          ? [
              {
                name: coreCheck.id,
                cap: transitionLimits.tests,
                run: async (time) => {
                  const files = await coreCheck.files((args) => command('git', args, time), source.sha);
                  testScopes = processNodeScopes({
                    source,
                    runId: process.env.RIVET_LOCAL_TRANSITION_OWNER,
                    coreFiles: files,
                  });
                  await runTests([coreCheck.id], time);
                },
              },
            ]
          : []),
        {
          name: 'worker-scheduling',
          cap: transitionLimits.tests,
          run: (time) => runTests([workerCheck.id], time),
        },
        {
          name: 'storage-lifecycle',
          cap: transitionLimits.tests,
          run: (time) => runTests([storageSourceCheck.id, storageCompiledCheck.id], time),
        },
        {
          name: 'fixture-admission',
          cap: 60_000,
          run: async (time) => {
            const result = await runLocalCommand(
              process.execPath,
              [
                '.yarn/releases/yarn-4.17.1.cjs',
                'node',
                pilot,
                '--production',
                '--fixture-storage=/fixture/storage.json',
              ],
              {
                cwd: work,
                env: { ...env, RIVET_LOCAL_TRANSITION_OWNER: crypto.randomUUID() },
                log: '/result/fixture-admission.log',
                signal: time.signal(),
                maxOutputBytes: 1024 * 1024,
                allowFailure: true,
              },
            );
            assert.notEqual(result.exitCode, 0);
            assert.match(result.stderr, /Local pilot fixture belongs to another owner/);
          },
        },
        {
          name: 'endpoint-process',
          cap: transitionLimits.tests,
          run: async (time) => {
            await yarn(
              ['node', pilot, '--production', '--fixture-storage=/fixture/storage.json', '--report=/result/pilot.json'],
              time,
              'pilot.log',
            );
            state.pilot = assertProcessReport(readJsonArtifact('/result/pilot.json'));
          },
        },
        {
          name: 'storage-writer-process',
          cap: 120000,
          run: async (time) => {
            await yarn(
              [
                'node',
                'packages/studio-server-api/dist/studio-server-api/src/tests/writer-settlement-process.integration.js',
                '--fixture-storage=/fixture/storage.json',
                '--report=/result/writer-settlement.json',
              ],
              time,
              'writer-settlement.log',
            );
            state.writerSettlement = assertWriterProcessReport(readJsonArtifact('/result/writer-settlement.json'));
          },
        },
        {
          name: 'integrity',
          run: async (time) => {
            assert.equal(
              (
                await command(
                  'git',
                  [
                    '--no-replace-objects',
                    '-c',
                    'core.fsmonitor=false',
                    'status',
                    '--porcelain',
                    '--untracked-files=all',
                  ],
                  time,
                )
              ).trim(),
              '',
            );
            assert.equal((await command('git', ['rev-parse', 'HEAD'], time)).trim(), source.sha);
          },
        },
      ],
      { state, deadline, save },
    );
    state.outcome = 'passed';
  } catch (error) {
    state.failure = failureMessage(error);
  } finally {
    saveFinalResult(state, save);
  }
  if (state.outcome !== 'passed') process.exitCode = 1;
}
