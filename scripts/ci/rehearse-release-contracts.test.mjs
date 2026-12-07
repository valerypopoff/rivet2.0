import assert from 'node:assert/strict';
import test from 'node:test';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import {
  assertPrePushSelection,
  assertManagedDataReport,
  assertProcessReport,
  assertWorkerTests,
  assertPrePushResult,
  cleanupTransitionFixtures,
  transitionOwnerLabel,
  transitionLimits,
} from './rehearse-release-contracts.mjs';
import { makeDeadline } from './rehearse-source-contracts.mjs';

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
  ownersVerified: 3,
  volumeRuns: 751,
  inventoryBytes: 1212834,
  actionId: 'action',
  recordingId: 'recording',
  historyTables: ['workflow_recordings'],
};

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
    assert.ok(assertPrePushSelection({ base, sha, changed: [file], browserShard: '5/6' }).required.includes('browser'));
  }
  assert.throws(() => assertPrePushSelection({ sha, changed: [] }), /base commit/);
  assert.equal(transitionLimits.total, 1200000);
});

test('managed result requires the executed maximum-volume three-owner lifecycle', () => {
  assert.deepEqual(assertManagedDataReport(JSON.stringify(data)), data);
  for (const change of [
    { outcome: 'skipped' },
    { ownersVerified: 1 },
    { volumeRuns: 1 },
    { inventoryBytes: 2097153 },
    { actionId: '' },
  ])
    assert.throws(() => assertManagedDataReport(JSON.stringify({ ...data, ...change })));
  assert.throws(() => assertManagedDataReport('0 tests passed'));
  assert.throws(() => assertManagedDataReport(JSON.stringify(data) + '\n' + JSON.stringify(data)));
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
      result: { workerTests: { passed: 2, skipped: 0 }, pilot },
    },
    managedData: data,
    browser: { outcome: 'passed', tests: { passed: 103, skipped: 0 } },
  };
  assert.doesNotThrow(() => assertPrePushResult(result));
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
