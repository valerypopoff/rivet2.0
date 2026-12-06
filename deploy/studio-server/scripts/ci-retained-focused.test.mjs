import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { runCiRetainedFocused } from './ci-retained-focused.mjs';
import { prepareCiIdleTransition, finishCiRetainedIdle } from './lib/ci-retained-idle.mjs';
import { prepareFocusedRetained } from '../../../scripts/ci/prepare-focused-retained.mjs';
import { createCiRetainedGate } from './ci-retained-lifecycle.mjs';
import { stagingReleasePair } from './test-fixtures/release-pair.mjs';

// test-style: fixture-read: Read only this test's generated cleanup receipts, never implementation source.

test('focused diagnostics reject full qualification and foreign targets before any operation', async () => {
  for (const scenario of ['full', 'upgrade', '', undefined])
    await assert.rejects(runCiRetainedFocused({}, scenario), /Unknown focused/);
  await assert.rejects(prepareCiIdleTransition({ binding: { cluster: 'production' } }), /rivet-managed-release/);
  for (const record of [{}, { closed: true, acceptedWorkSettled: false, phase: 'settled' }])
    await assert.rejects(finishCiRetainedIdle({ state: { read: async () => ({ record }) } }, {}));
});

test('focused setup verifies its gate transport and owner before toolchain commands', async () => {
  const marker = Error('read-only target admission');
  const { candidate } = stagingReleasePair();
  class TargetAdmission {
    async assertProofContext() {
      throw marker;
    }
    kubectl() {
      assert.fail('Toolchain reads must follow target admission');
    }
  }
  await assert.rejects(
    createCiRetainedGate(
      {
        binding: { cluster: 'rivet-managed-release', context: 'kind-rivet-managed-release' },
        previous: candidate,
        candidate,
      },
      { Gate: TargetAdmission, actorTools: false },
    ),
    (error) => error === marker,
  );
});

test('focused cleanup credits only the original run, cluster and confirmed accepted-work settlement', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'rivet-focused-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const receipt = path.join(directory, 'cluster.json');
  const input = path.join(directory, 'input.json');
  const result = path.join(directory, 'focused-settlement.json');
  const binding = { clusterUid: 'cluster-one', namespace: 'namespace-one' };
  const cluster = {
    state: 'owned',
    cluster: 'rivet-managed-release',
    kubeconfig: path.join(directory, 'config'),
    owner: { repository: 'example/rivet', runId: '123', runAttempt: 1, scenario: 'upgrade' },
    retainedLifecycle: { ...binding, settled: false },
  };
  const env = {
    GITHUB_ACTIONS: 'true',
    GITHUB_REPOSITORY: 'example/rivet',
    GITHUB_RUN_ID: '123',
    GITHUB_RUN_ATTEMPT: '1',
    KUBECONFIG: cluster.kubeconfig,
    RIVET_HA_CLUSTER_RECEIPT: receipt,
  };
  const settlement = { ...binding, acceptedWorkSettled: true };
  await fs.writeFile(input, JSON.stringify({ binding, artifactsDir: directory }));
  const original = JSON.stringify(cluster);
  for (const change of [
    (s) => {
      s.acceptedWorkSettled = false;
    },
    (s) => {
      s.clusterUid = 'replacement';
    },
    (s) => {
      s.namespace = 'replacement';
    },
  ]) {
    await fs.writeFile(receipt, original);
    const invalid = structuredClone(settlement);
    change(invalid);
    await fs.writeFile(result, JSON.stringify(invalid));
    await assert.rejects(prepareFocusedRetained('settle', input, env));
    assert.equal(await fs.readFile(receipt, 'utf8'), original);
  }
  await fs.writeFile(receipt, original);
  await fs.writeFile(result, JSON.stringify(settlement));
  await assert.rejects(prepareFocusedRetained('settle', input, { ...env, GITHUB_RUN_ATTEMPT: '2' }));
  assert.equal(await fs.readFile(receipt, 'utf8'), original);
  await prepareFocusedRetained('settle', input, env);
  assert.deepEqual(JSON.parse(await fs.readFile(receipt, 'utf8')), {
    ...cluster,
    retainedLifecycle: { ...binding, settled: true },
  });
});
