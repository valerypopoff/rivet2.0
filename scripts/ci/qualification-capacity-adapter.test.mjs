import assert from 'node:assert/strict';
import test from 'node:test';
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
    settings: {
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
      return action === 'targets' ? 'shared-region' : inputs;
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
  assert.deepEqual(actions, ['targets', 'regional-inputs', 'regional-inputs']);
  inputs.review.target.sourceSha = scope.applicationSourceSha;
  await assert.rejects(cpu(), /different release or target/);
  inputs.review.target.sourceSha = scope.sourceSha;
  inputs.review.target.buildRunId = String(scope.toolingRunId);
  await assert.rejects(cpu(), /different release or target/);
});

test('unverified topology, cross-project data and incomplete regional inventories cannot admit a release', async () => {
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
  inputs.region.quotas.shift();
  await assert.rejects(adapter.readCapacity(context), /Missing or duplicate regional quota counter: CPUS/);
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
