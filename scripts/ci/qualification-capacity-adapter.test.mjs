import assert from 'node:assert/strict';
import test from 'node:test';
import { diskFixture } from '../../deploy/studio-server/scripts/test-fixtures/staging-disks.mjs';
import {
  assertQualifiedCapacityInstallation,
  createInstalledCapacityAdapter,
} from './qualification-capacity-adapter.mjs';

const context = { check() {} };
const scope = {
  sourceSha: 'b'.repeat(40),
  applicationSourceSha: 'a'.repeat(40),
  applicationBuildRunId: 42,
  toolingRunId: 53,
};

function inventory() {
  const projectId = 'installation',
    region = 'shared-region',
    shape = 'e2-standard-8';
  const cluster = (name) => ({
    name,
    location: region,
    nodePools: [{ config: { machineType: shape, diskType: 'pd-balanced', diskSizeGb: 100 } }],
  });
  return {
    diskInputs: diskFixture('96Gi'),
    settings: {
      storageClassName: 'standard-rwo',
      projectId,
      region,
      clusterUid: 'stage',
      clusterName: 'staging',
      productionExclusion: { clusterUid: 'prod' },
    },
    production: { projectId, region, namespaceUid: 'ns', clusterName: 'production' },
    clusters: { staging: cluster('staging'), production: cluster('production') },
    region: {
      name: region,
      selfLink: 'https://www.googleapis.com/compute/v1/projects/' + projectId + '/regions/' + region,
      quotas: [
        { metric: 'CPUS', usage: 96, limit: 100 },
        { metric: 'SSD_TOTAL_GB', usage: 0, limit: 1000 },
      ],
    },
    review: {
      protocol: 1,
      observedAt: new Date().toISOString(),
      target: {
        projectId,
        region,
        stagingClusterUid: 'stage',
        productionClusterUid: 'prod',
        productionNamespaceUid: 'ns',
        sourceSha: scope.sourceSha,
        buildRunId: String(scope.applicationBuildRunId),
      },
      groups: Object.fromEntries(
        ['stagingExecution', 'stagingServices', 'actor', 'replacement'].map((key) => [key, { machineTypes: [shape] }]),
      ),
    },
  };
}

test('installed adapter reads fresh inputs and binds the hosted review to the tooling SHA and application run', async () => {
  const inputs = inventory(),
    actions = [],
    suppliedScope = { ...scope };
  const adapter = createInstalledCapacityAdapter({
    scope: suppliedScope,
    read: async (action, ctx) => {
      assert.equal(ctx, context);
      actions.push(action);
      if (action === 'targets') return 'shared-region';
      if (action === 'regional-disk-inputs') return inputs;
      assert.equal(action, 'regional-inputs');
      const { diskInputs, ...quotaOnly } = inputs;
      return quotaOnly;
    },
  });
  // The caller's copy can change while reading the provider; the approved
  // identities used for this adapter must remain those it was given at creation.
  suppliedScope.sourceSha = scope.applicationSourceSha;
  suppliedScope.applicationBuildRunId = scope.toolingRunId;
  assert.equal(await adapter.inspectTargets(context), 'shared-region');
  const cpu = async () =>
    (await adapter.readCapacity(context)).initialProvisioning.quotas.find((q) => q.metric === 'CPUS');
  assert.equal((await cpu()).shortfall, 4);
  inputs.region.quotas[0].usage = 92;
  assert.equal((await cpu()).shortfall, 0);
  assert.equal(
    (await adapter.readCapacity(context, { final: true })).initialProvisioning.quotas.find(
      (q) => q.metric === 'SSD_TOTAL_GB',
    ).additional,
    200,
  );
  assert.deepEqual(actions, ['targets', 'regional-disk-inputs', 'regional-inputs', 'regional-disk-inputs']);
  inputs.diskInputs.legacyRestore.size = '98303Mi'; // Same rounded GiB, different request.
  assert.equal((await cpu()).shortfall, 0);
  await assert.rejects(adapter.readCapacity(context, { final: true }), /disks changed/);
  inputs.review.target.sourceSha = scope.applicationSourceSha;
  await assert.rejects(cpu(), /different release or target/);
  inputs.review.target.sourceSha = scope.sourceSha;
  inputs.review.target.buildRunId = String(scope.toolingRunId);
  await assert.rejects(cpu(), /different release or target/);
  inputs.review.target.buildRunId = String(scope.applicationBuildRunId);
  await adapter.inspectTargets(context);
  const next = await adapter.readCapacity(context);
  assert.equal(next.dataDisks.recoveryBytes, String(98303 * 1024 ** 2), 'A new attempt takes its own disk observation');
});

test('unverified targets, cross-project data and missing first disk evidence cannot admit a release', async () => {
  const inputs = inventory();
  let target = 'separate-region';
  const adapter = createInstalledCapacityAdapter({
    scope,
    read: async (action) => (action === 'targets' ? target : inputs),
  });
  assert.equal(await adapter.inspectTargets(context), 'separate-region');
  target = 'unknown';
  await assert.rejects(adapter.inspectTargets(context), /Unverified capacity target/);
  inputs.production.projectId = 'different';
  await assert.rejects(adapter.readCapacity(context), /Regional projects differ/);
  inputs.production.projectId = inputs.settings.projectId;
  delete inputs.diskInputs;
  await assert.rejects(adapter.readCapacity(context), /Missing installed staging disk inputs/);
});

test('installation qualification can be reused only for an unchanged installation and grants no operation approval', () => {
  const identity = 'sha256:' + '1'.repeat(64);
  const proof = {
    version: 1,
    identity,
    qualifiedSourceSha: 'a'.repeat(40),
    qualifiedScopeSha256: 'b'.repeat(64),
    qualifiedBuildRunId: 10,
    closedAdmission: true,
    quotaParity: true,
    fullPreflightPassed: true,
    settlementVerified: true,
    pollCaseTestsPassed: true,
  };
  // No current scope, approval or live quota is an input to this proof.
  assert.equal(assertQualifiedCapacityInstallation(proof, identity), undefined);
  assert.throws(() => assertQualifiedCapacityInstallation(proof, 'sha256:' + '2'.repeat(64)), /qualify again/);
  for (const invalid of [
    null,
    { ...proof, identity: null },
    { ...proof, qualifiedSourceSha: 'unknown' },
    { ...proof, qualifiedScopeSha256: undefined },
    { ...proof, qualifiedBuildRunId: 0 },
    { ...proof, settlementVerified: 'true' },
    { ...proof, fullPreflightPassed: false },
  ])
    assert.throws(() => assertQualifiedCapacityInstallation(invalid, identity));
});
