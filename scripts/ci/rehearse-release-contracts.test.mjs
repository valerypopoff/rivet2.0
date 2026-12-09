import assert from 'node:assert/strict';
import test from 'node:test';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  assertPrePushSelection,
  readPrePushSelection,
  assertManagedDataReport,
  assertFixtureStartupReport,
  assertProcessReport,
  assertProcessStages,
  assertWriterProcessReport,
  assertWorkerTests,
  assertStorageLifecycleTests,
  assertCompiledStorageTests,
  storageLifecycleTestFiles,
  assertPrePushResult,
  cleanupTransitionFixtures,
  transitionOwnerLabel,
  transitionLimits,
  runProcessPhase,
} from './rehearse-release-contracts.mjs';
import { makeDeadline, clientEnvironment } from './rehearse-source-contracts.mjs';

const sha = 'a'.repeat(40),
  base = 'b'.repeat(40),
  owner = '12345678-1234-1234-1234-123456789abc';
const pilot = {
  platform: 'linux',
  runtime: 'v24.22.1',
  productionRuntime: true,
  replacementWithoutReplay: true,
  loopIsolationAndConfirmedExit: true,
  productionQualified: false,
};
const data = {
  contract: 'retained-data-provenance-v1',
  outcome: 'passed',
  ownersVerified: 4,
  writerSettlementVerified: true,
  volumeRuns: 751,
  inventoryBytes: 1212834,
  actionId: 'action',
  recordingId: 'recording',
  historyTables: ['workflow_recordings'],
  recoveryToNextOwner: {
    outcome: 'passed',
    preservedRecordings: 751,
    failedOperationId: 'rivet-q-125-1',
    nextOperationId: 'rivet-q-126-1',
  },
};
const writerSettlement = {
  contract: 'api-writer-settlement-v2',
  outcome: 'passed',
  platform: 'linux',
  runtime: 'v24.22.1',
  writerSettlementProtocol: 1,
  observationMs: 16000,
  processExitConfirmed: true,
  eventCompletionVerified: true,
  cancellationCoordinatorJoined: true,
};
const processResult = () => ({
  outcome: 'passed',
  phases: [
    'environment',
    'checkout',
    'install',
    'build',
    'worker-scheduling',
    'storage-lifecycle',
    'fixture-admission',
    'endpoint-process',
    'storage-writer-process',
    'integrity',
  ].map((name) => ({ name, status: 'passed' })),
  workerTests: { passed: 2, skipped: 0 },
  storageLifecycleTests: { passed: 4, skipped: 0, files: [...storageLifecycleTestFiles] },
  compiledReadiness: { passed: 11, skipped: 0 },
  pilot,
  writerSettlement,
});

test('process stage admission requires both lifecycle and writer tests without missing or reordered execution', () => {
  assert.doesNotThrow(() => assertProcessStages(processResult()));
  for (const stage of ['storage-lifecycle', 'storage-writer-process'])
    for (const change of ['missing', 'failed', 'reordered']) {
      const result = processResult();
      const index = result.phases.findIndex((phase) => phase.name === stage);
      if (change === 'missing') result.phases.splice(index, 1);
      if (change === 'failed') result.phases[index].status = 'failed';
      if (change === 'reordered') result.phases.reverse();
      assert.throws(() => assertProcessStages(result));
    }
  for (const value of [
    undefined,
    { passed: 0, skipped: 0 },
    { passed: 4, skipped: 1 },
    { passed: 4, skipped: 0, files: [] },
  ]) {
    assert.throws(() => assertProcessStages({ ...processResult(), storageLifecycleTests: value }));
  }
  for (const compiledReadiness of [undefined, { passed: 0, skipped: 0 }, { passed: 1, skipped: 1 }])
    assert.throws(() => assertProcessStages({ ...processResult(), compiledReadiness }));
});

test('local lifecycle coverage requires the failing shutdown boundary and complete executed tests', () => {
  const tap = [
    'backend drains accepted recording work before closing its evidence owner',
    'backend drain keeps evidence alive until held accepted work finishes',
    'backend dispose keeps evidence alive until held accepted work finishes',
    'a failed recording drain retains the owner and its stores',
    'cancelled import retains its owner until setup settles and blocks overlapping mutation',
    'assertion failure before release still settles the held acquisition and permits the next owner',
    'cancellation before child readiness waits for exit and preserves its reason',
    'restart transfers cancellation to only the replacement process',
    'suite cleanup deadline retains a late acquisition and blocks another owner',
    'native Linux cleanup after slow inspection preserves its original allowance',
    'native Linux cleanup after cancellation preserves its original allowance',
    'native Linux cleanup preserves unconfirmed process evidence without replaying removal',
    '# tests 12',
    '# pass 12',
    '# fail 0',
    '# cancelled 0',
    '# skipped 0',
    '# todo 0',
    '',
  ].join('\n');
  assert.equal(assertStorageLifecycleTests(tap).passed, 12);
  assert.ok(storageLifecycleTestFiles.includes('src/tests/managed-operations.test.ts'));
  assert.ok(storageLifecycleTestFiles.includes('src/tests/managed-history-cleanup-native.test.ts'));
  for (const invalid of [
    tap.replace('# pass 12', '# pass 11'),
    tap.replace('# skipped 0', '# skipped 1'),
    tap.replace('backend drain keeps evidence alive until held accepted work finishes', 'another test'),
    tap.replace(
      'cancelled import retains its owner until setup settles and blocks overlapping mutation',
      'another test',
    ),
    tap.replace('cancellation before child readiness waits for exit and preserves its reason', 'another test'),
    tap.replace('restart transfers cancellation to only the replacement process', 'another test'),
    tap.replace('native Linux cleanup after slow inspection preserves its original allowance', 'another test'),
    tap.replace('native Linux cleanup after cancellation preserves its original allowance', 'another test'),
    tap.replace(
      'native Linux cleanup preserves unconfirmed process evidence without replaying removal',
      'another test',
    ),
    '',
  ]) {
    assert.throws(() => assertStorageLifecycleTests(invalid));
  }
});

test('compiled storage coverage requires actual native cleanup cases without missing or skipped results', () => {
  const witnesses = [
    'late storage readiness cannot pass and closes its client',
    'a readiness cleanup error does not replace the original query failure',
    'native Linux cleanup after slow inspection preserves its original allowance',
    'native Linux cleanup after cancellation preserves its original allowance',
    'native Linux cleanup preserves unconfirmed process evidence without replaying removal',
  ];
  const tap = [...witnesses, '# tests 5', '# pass 5', '# fail 0', '# cancelled 0', '# skipped 0', '# todo 0'].join(
    '\n',
  );
  assert.equal(assertCompiledStorageTests(tap).passed, 5);
  for (const witness of witnesses) assert.throws(() => assertCompiledStorageTests(tap.replace(witness, 'other')));
  assert.throws(() => assertCompiledStorageTests(tap.replace('# skipped 0', '# skipped 1')));
  assert.throws(() => assertCompiledStorageTests(tap.replace('# cancelled 0', '# cancelled 1')));
  const cleanupOnly = [
    ...witnesses.slice(2),
    '# tests 3',
    '# pass 3',
    '# fail 0',
    '# cancelled 0',
    '# skipped 0',
    '# todo 0',
  ].join('\n');
  assert.throws(() => assertCompiledStorageTests(cleanupOnly), /Missing compiled readiness test/);
});

test('writer process evidence requires the compiled Linux runtime and confirmed settlement and exit', () => {
  assert.equal(assertWriterProcessReport(writerSettlement), writerSettlement);
  for (const change of [
    { platform: 'win32' },
    { writerSettlementProtocol: undefined },
    { observationMs: 0 },
    { outcome: 'skipped' },
    { processExitConfirmed: false },
    { eventCompletionVerified: false },
    { cancellationCoordinatorJoined: false },
  ])
    assert.throws(() => assertWriterProcessReport({ ...writerSettlement, ...change }));
});

test('pre-push requires an explicit source range and a browser selection for UI or runner changes', () => {
  const selected = assertPrePushSelection({
    base,
    sha,
    changed: ['deploy/studio-server/scripts/qualification/provider-entry.mjs'],
  });
  assert.deepEqual(selected.required, ['source', 'native', 'managed-data', 'linux-worker']);
  for (const file of [
    'packages/studio-server-web/dashboard/index.ts',
    'packages/app/src/host.ts',
    'scripts/ci/rehearse-browser-contracts.mjs',
  ]) {
    assert.throws(() => assertPrePushSelection({ base, sha, changed: [file] }), /browser-shard/);
    assert.ok(assertPrePushSelection({ base, sha, changed: [file], browserShard: '5/7' }).required.includes('browser'));
  }
  assert.throws(() => assertPrePushSelection({ sha, changed: [] }), /base commit/);
  assert.equal(transitionLimits.total, 1200000);
});

test('moving a UI file out of its package still requires browser verification', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rivet-transition-range-'));
  const git = (args) =>
    execFileSync('git', ['-c', 'core.fsmonitor=false', ...args], {
      cwd: root,
      env: clientEnvironment(),
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  try {
    git(['init', '--template=', '-q']);
    const original = 'packages/studio-server-web/renamed.ts',
      moved = 'tools/renamed.ts';
    fs.mkdirSync(path.dirname(path.join(root, original)), { recursive: true });
    fs.mkdirSync(path.join(root, 'tools'));
    fs.writeFileSync(path.join(root, original), 'export const fixture = true;\n');
    git(['add', '.']);
    const commit = () =>
      git(['-c', 'user.name=Fixture', '-c', 'user.email=fixture@invalid', 'commit', '-qm', 'fixture']);
    commit();
    const base = git(['rev-parse', 'HEAD']).trim();
    git(['mv', original, moved]);
    commit();
    const sha = git(['rev-parse', 'HEAD']).trim();
    await assert.rejects(readPrePushSelection({ git, base, sha }), /browser-shard/);
    const selected = await readPrePushSelection({ git, base, sha, browserShard: '5/7' });
    assert.deepEqual(selected.changed, [original, moved]);
    assert.deepEqual(selected.ui, [original]);
  } finally {
    assert.equal(path.dirname(fs.realpathSync(root)), fs.realpathSync(os.tmpdir()));
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('managed result requires the executed recovery and fourth owner with preserved recordings', () => {
  assert.deepEqual(assertManagedDataReport(JSON.stringify(data)), data);
  for (const change of [
    { outcome: 'skipped' },
    { ownersVerified: 1 },
    { writerSettlementVerified: false },
    { volumeRuns: 1 },
    { inventoryBytes: 2097153 },
    { actionId: '' },
    { actionId: true },
    { historyTables: 'workflow_recordings' },
    { historyTables: ['workflow_recordings', 'workflow_recordings'] },
    { recoveryToNextOwner: undefined },
    { recoveryToNextOwner: { ...data.recoveryToNextOwner, outcome: 'failed' } },
    { recoveryToNextOwner: { ...data.recoveryToNextOwner, preservedRecordings: 750 } },
    { recoveryToNextOwner: { ...data.recoveryToNextOwner, nextOperationId: 'rivet-q-125-1' } },
    { ownersVerified: 3 },
  ])
    assert.throws(() => assertManagedDataReport(JSON.stringify({ ...data, ...change })));
  assert.throws(() => assertManagedDataReport('0 tests passed'));
  assert.throws(() => assertManagedDataReport(JSON.stringify(data) + '\n' + JSON.stringify(data)));
});

test('cold fixture admission requires held-probe, release and cleanup evidence', () => {
  const report = {
    contract: 'managed-fixture-startup-v1',
    outcome: 'passed',
    platform: 'win32',
    runtime: 'v24.22.1',
    probeWhileHeld: true,
    readyAfterRelease: true,
    cleanupConfirmed: true,
  };
  assert.deepEqual(assertFixtureStartupReport(JSON.stringify(report)), report);
  for (const change of [
    { probeWhileHeld: false },
    { readyAfterRelease: false },
    { cleanupConfirmed: false },
    { platform: 'unknown' },
    { runtime: 'v22.0.0' },
    { outcome: 'failed' },
  ])
    assert.throws(() => assertFixtureStartupReport(JSON.stringify({ ...report, ...change })));
  assert.throws(() => assertFixtureStartupReport(''));
  assert.throws(() => assertFixtureStartupReport(JSON.stringify(report) + '\n' + JSON.stringify(report)));
});

test('worker proof refuses empty, skipped or failed schedules and non-Linux or incomplete process reports', () => {
  const tap =
    'replacement retry keeps its wake-up\na due replacement blocked by startup capacity\n# tests 2\n# pass 2\n# fail 0\n# cancelled 0\n# skipped 0\n# todo 0\n';
  assert.deepEqual(assertWorkerTests(tap), { passed: 2, skipped: 0 });
  for (const bad of [
    tap.replace('# pass 2', '# pass 1'),
    tap.replace('# skipped 0', '# skipped 1'),
    tap.replace('# tests 2', '# tests 0'),
    tap.replace('replacement retry keeps its wake-up', 'different test'),
  ])
    assert.throws(() => assertWorkerTests(bad));
  assert.equal(assertProcessReport(pilot), pilot);
  for (const change of [
    { platform: 'win32' },
    { replacementWithoutReplay: false },
    { loopIsolationAndConfirmedExit: undefined },
    { productionQualified: true },
  ])
    assert.throws(() => assertProcessReport({ ...pilot, ...change }));
});

test('an aggregate pre-push pass requires every declared stage and explicit browser results', () => {
  const result = {
    prePush: { required: ['source', 'native', 'managed-data', 'linux-worker', 'browser'] },
    job: { outcome: 'passed', phases: ['source', 'native'].map((name) => ({ name, status: 'passed' })) },
    process: {
      outcome: 'passed',
      cleanup: { confirmed: true },
      result: processResult(),
    },
    managedData: data,
    browser: {
      outcome: 'passed',
      tests: { passed: 103, skipped: 0 },
      haBrowserDependencies: { coldCoreAbsent: true, prepared: true },
      fixtureStartup: {
        contract: 'managed-fixture-startup-v1',
        outcome: 'passed',
        platform: 'win32',
        runtime: 'v24.22.1',
        probeWhileHeld: true,
        readyAfterRelease: true,
        cleanupConfirmed: true,
      },
    },
  };
  assert.doesNotThrow(() => assertPrePushResult(result));
  const missingColdProof = structuredClone(result);
  delete missingColdProof.browser.fixtureStartup;
  assert.throws(() => assertPrePushResult(missingColdProof), /cold fixture/);
  const oldResult = structuredClone(result);
  delete oldResult.managedData.recoveryToNextOwner;
  assert.throws(() => assertPrePushResult(oldResult), /recovered-next-owner/);
  for (const key of ['coldCoreAbsent', 'prepared']) {
    const bad = structuredClone(result);
    bad.browser.haBrowserDependencies[key] = false;
    assert.throws(() => assertPrePushResult(bad), /HA browser/);
  }
  const nonUi = structuredClone(result);
  nonUi.prePush.required = nonUi.prePush.required.filter((name) => name !== 'browser');
  nonUi.managedDataHost = nonUi.browser;
  delete nonUi.browser;
  assert.doesNotThrow(() => assertPrePushResult(nonUi));
  for (const key of ['prePush', 'job', 'process', 'managedData', 'browser']) {
    const bad = structuredClone(result);
    delete bad[key];
    assert.throws(() => assertPrePushResult(bad));
  }
  for (const key of ['job', 'process', 'managedData', 'browser']) {
    const bad = structuredClone(result);
    bad[key].outcome = 'skipped';
    assert.throws(() => assertPrePushResult(bad));
  }
});

test('fixture cleanup verifies labels and image identity before removing only owned resources', async () => {
  for (const fault of [undefined, 'image', 'owner', 'network', 'removal']) {
    const id = '1'.repeat(64),
      net = '2'.repeat(64),
      image = 'sha256:' + '3'.repeat(64);
    let containerExists = true,
      networkExists = true;
    const mutations = [];
    const docker = async (args) => {
      const result = (stdout) => ({ exitCode: 0, stdout, stderr: '' });
      if (args[0] === 'ps') return result(containerExists ? id : '');
      if (args[0] === 'inspect')
        return result(
          JSON.stringify([
            {
              Id: id,
              Image: fault === 'image' ? 'foreign' : image,
              Config: { Image: image, Labels: { [transitionOwnerLabel]: fault === 'owner' ? 'foreign' : owner } },
            },
          ]),
        );
      if (args[0] === 'rm') {
        mutations.push('container');
        if (fault === 'removal') return { exitCode: 1, stdout: '', stderr: 'failed' };
        containerExists = false;
        return result('');
      }
      if (args[1] === 'ls') return result(networkExists ? net : '');
      if (args[1] === 'inspect')
        return result(
          JSON.stringify([
            {
              Id: net,
              Labels: { [transitionOwnerLabel]: fault === 'network' ? 'foreign' : owner },
              Driver: 'bridge',
              Containers: {},
            },
          ]),
        );
      if (args[1] === 'rm') {
        mutations.push('network');
        networkExists = false;
        return result('');
      }
      throw Error('Unexpected command');
    };
    const cleaned = await cleanupTransitionFixtures({
      docker,
      runId: owner,
      images: [image],
      deadline: makeDeadline(1000),
    });
    assert.equal(cleaned.confirmed, fault === undefined);
    if (['image', 'owner'].includes(fault)) assert.deepEqual(mutations, []);
    if (fault === 'network') assert.deepEqual(mutations, ['container']);
  }
});

for (const fault of ['malformed-report', 'database-create-unknown', 'diagnostic-cleanup-failure', 'foreign-report'])
  test(`a ${fault} preserves the failed process and closes owned fixtures`, async () => {
    const output = fs.mkdtempSync(path.join(os.tmpdir(), 'rivet-process-evidence-'));
    const image = 'sha256:' + 'f'.repeat(64),
      network = 'e'.repeat(64);
    const resources = new Map();
    let networkOwner,
      next = 0;
    const response = (stdout = '', exitCode = 0) => ({ stdout, stderr: '', exitCode });
    const labels = (args) =>
      Object.fromEntries(args.flatMap((arg, index) => (arg === '--label' ? [args[index + 1].split('=')] : [])));
    const docker = async (args) => {
      if (args[0] === 'image') return response(JSON.stringify([{ Id: image, Os: 'linux', Architecture: 'amd64' }]));
      if (args[0] === 'network') {
        if (args[1] === 'create') {
          networkOwner = labels(args)[transitionOwnerLabel];
          return response(network);
        }
        if (args[1] === 'ls') return response(networkOwner ? network : '');
        if (args[1] === 'inspect')
          return response(
            JSON.stringify([
              { Id: network, Driver: 'bridge', Labels: { [transitionOwnerLabel]: networkOwner }, Containers: {} },
            ]),
          );
        if (args[1] === 'rm') {
          networkOwner = undefined;
          return response();
        }
      }
      if (args[0] === 'create') {
        const id = String(++next).repeat(64);
        resources.set(id, {
          Id: id,
          Image: image,
          Config: { Labels: labels(args) },
          State: { Status: next <= 2 ? 'running' : 'exited', Running: next <= 2, ExitCode: next <= 2 ? 0 : 1 },
        });
        return response(id);
      }
      if (args[0] === 'start') {
        if (args.includes('--attach')) {
          fs.writeFileSync(
            path.join(output, 'process-artifacts/result.json'),
            fault === 'malformed-report'
              ? '{'
              : JSON.stringify({
                  source: { sha: fault === 'foreign-report' ? 'f'.repeat(40) : sha, tree: base },
                  outcome: 'failed',
                  failure: 'database-create: Query read timeout (unknown)',
                }),
          );
          return response('original process failure', 1);
        }
        return response();
      }
      if (args[0] === 'ps') {
        const [key, value] = args
          .find((arg) => arg.startsWith('label='))
          .slice(6)
          .split('=');
        return response(
          [...resources.values()]
            .filter((item) => item.Config.Labels[key] === value)
            .map((item) => item.Id)
            .join('\n'),
        );
      }
      if (args[0] === 'inspect') {
        if (args[1] === '--format') {
          const item = resources.get(args.at(-1));
          return response(
            [item.Id, item.Image, item.Config.Labels[transitionOwnerLabel], item.State]
              .map((value) => JSON.stringify(value))
              .join('\n'),
          );
        }
        return response(JSON.stringify([resources.get(args[1])]));
      }
      if (args[0] === 'exec') return response('{"writerDatabaseExists":true,"waits":[]}');
      if (args[0] === 'logs') {
        if (fault === 'diagnostic-cleanup-failure') return response('unavailable', 1);
        return response('LOG: checkpoint complete');
      }
      if (args[0] === 'rm') {
        if (fault === 'diagnostic-cleanup-failure' && args.at(-1) === '1'.repeat(64))
          return response('remove failed', 1);
        resources.delete(args.at(-1));
        return response();
      }
      throw new Error(`Unexpected fixture command ${args[0]} ${args[1]}`);
    };
    try {
      const result = await runProcessPhase({
        docker,
        output,
        image,
        snapshot: path.join(output, 'snapshot.git'),
        source: { sha, tree: base },
        getCleanupDeadline: () => makeDeadline(60000),
      });
      assert.equal(result.outcome, 'failed');
      assert.match(
        result.failure,
        ['malformed-report', 'foreign-report'].includes(fault)
          ? /Source job container exited 1/
          : /database-create: Query read timeout \(unknown\)/,
      );
      if (fault === 'malformed-report') assert.ok(result.resultError);
      if (fault === 'diagnostic-cleanup-failure') {
        assert.equal(result.cleanup.confirmed, false);
        assert.ok(result.failureDiagnostics.errors.some((error) => error.stage === 'logs'));
        assert.ok(result.failureDiagnostics.containers[0].postgres.writerDatabaseExists);
        assert.ok(resources.size > 0);
      } else {
        assert.equal(result.cleanup.confirmed, true);
        assert.equal(resources.size, 0);
        assert.equal(networkOwner, undefined);
      }
    } finally {
      assert.equal(path.dirname(fs.realpathSync(output)), fs.realpathSync(os.tmpdir()));
      fs.rmSync(output, { recursive: true, force: true });
    }
  });

test(
  'real Docker transition cleanup finds a lost creation reply and preserves another owner',
  { skip: process.env.RIVET_LOCAL_TRANSITION_DOCKER_TESTS !== '1' },
  async () => {
    const image = process.env.RIVET_LOCAL_TRANSITION_TEST_IMAGE;
    assert.match(image ?? '', /^sha256:[a-f0-9]{64}$/);
    const runId = crypto.randomUUID(),
      otherOwner = crypto.randomUUID();
    const context = process.platform === 'win32' ? 'desktop-linux' : 'default';
    const call = (args) =>
      execFileSync('docker', ['--context', context, ...args], {
        encoding: 'utf8',
        timeout: 30000,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      }).trim();
    const docker = async (args) => {
      try {
        return { exitCode: 0, stdout: call(args), stderr: '' };
      } catch (error) {
        return { exitCode: error.status ?? 1, stdout: String(error.stdout ?? ''), stderr: String(error.stderr ?? '') };
      }
    };
    let network, owned, other;
    try {
      network = call([
        'network',
        'create',
        '--label',
        `${transitionOwnerLabel}=${runId}`,
        `rivet-transition-test-${runId}`,
      ]);
      owned = call([
        'create',
        '--network',
        network,
        '--label',
        `${transitionOwnerLabel}=${runId}`,
        '--entrypoint',
        'node',
        image,
        '-e',
        'setInterval(()=>{},1000)',
      ]);
      other = call([
        'create',
        '--label',
        `${transitionOwnerLabel}=${otherOwner}`,
        '--entrypoint',
        'node',
        image,
        '-e',
        'setInterval(()=>{},1000)',
      ]);
      call(['start', owned]);
      call(['start', other]);
      // Cleanup discovers ownership; it receives no acknowledged creation ID.
      const result = await cleanupTransitionFixtures({
        docker,
        runId,
        images: [image],
        deadline: makeDeadline(30000),
        uncertainNetwork: true,
      });
      assert.equal(result.confirmed, true, result.error);
      assert.deepEqual(result.removed, [owned]);
      assert.deepEqual(result.networks, [network]);
      assert.equal(
        call(['inspect', '--format', `{{ index .Config.Labels "${transitionOwnerLabel}" }}`, other]),
        otherOwner,
      );
    } finally {
      for (const [id, label] of [
        [owned, runId],
        [other, otherOwner],
      ]) {
        if (!id) continue;
        const inspected = await docker([
          'inspect',
          '--format',
          `{{ index .Config.Labels "${transitionOwnerLabel}" }}`,
          id,
        ]);
        if (inspected.exitCode === 0) {
          assert.equal(inspected.stdout, label);
          call(['rm', '-f', id]);
        }
      }
      if (network && (await docker(['network', 'inspect', network])).exitCode === 0) {
        assert.equal(
          call(['network', 'inspect', '--format', `{{ index .Labels "${transitionOwnerLabel}" }}`, network]),
          runId,
        );
        call(['network', 'rm', network]);
      }
    }
  },
);
