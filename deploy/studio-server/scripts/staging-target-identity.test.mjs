import assert from 'node:assert/strict';
import test from 'node:test';
import { assertStagingTarget } from './lib/staging-target-identity.mjs';

const fixture = () => ({
  projectId: 'wartime-storyteller',
  region: 'europe-central2',
  clusterName: 'rivet-staging',
  clusterUid: 'staging-uid',
  clusterServer: 'https://staging.invalid',
  controlNamespace: 'rivet-staging-control',
  runnerNamespace: 'rivet-staging-runners',
  gatewayNamespace: 'rivet-staging-edge',
  productionExclusion: {
    projectId: 'wartime-storyteller',
    region: 'europe-central2',
    clusterName: 'rivet-cluster',
    clusterUid: 'production-uid',
    clusterServer: 'https://production.invalid',
    namespace: 'rivet',
    namespaceUid: 'production-namespace',
  },
});

test('existing separate-project settings remain compatible; shared-project targets require full separation', () => {
  assert.doesNotThrow(() => assertStagingTarget({ projectId: 'old-staging-project' }));
  assert.doesNotThrow(() => assertStagingTarget(fixture()));
  for (const mutate of [
    (t) => {
      delete t.productionExclusion;
    },
    (t) => {
      t.clusterUid = t.productionExclusion.clusterUid;
    },
    (t) => {
      t.clusterServer = t.productionExclusion.clusterServer + '/';
    },
    (t) => {
      t.clusterName = t.productionExclusion.clusterName;
    },
    (t) => {
      t.productionExclusion.projectId = 'another-project';
    },
    (t) => {
      t.productionExclusion.namespaceUid = '';
    },
    (t) => {
      t.productionExclusion.credentials = 'must-not-enter-the-packet';
    },
    (t) => {
      t.runnerNamespace = 'rivet';
    },
    (t) => {
      t.controlNamespace = 'arbitrary-name';
    },
    (t) => {
      t.retainedApplication = { namespace: 'rivet' };
    },
  ]) {
    const target = fixture();
    mutate(target);
    assert.throws(() => assertStagingTarget(target));
  }
});
