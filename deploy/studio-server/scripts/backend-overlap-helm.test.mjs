import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { resolveHelmBinOrThrow } from './lib/k8s-tools.mjs';
import { assertChartDiskClaims, stagingReleaseName } from './lib/staging-disk-claims.mjs';
import { renderedKubernetesResources } from './kubernetes-runtime-control-local.mjs';

const namespaceUid = 'f70a25bb-0c5f-44e4-9da4-3b347f87331d';
function render(overrides = []) {
  return spawnSync(
    resolveHelmBinOrThrow(process.cwd()),
    [
      'template',
      'rivet',
      'deploy/studio-server/helm',
      '-n',
      'fixture',
      '-f',
      'deploy/studio-server/helm/overlays/local-kubernetes.yaml',
      '-f',
      'deploy/studio-server/helm/overlays/gke-ha.yaml',
      '-f',
      'deploy/studio-server/helm/overlays/gke-runtime-ha.yaml',
      '-f',
      'deploy/studio-server/helm/overlays/gke-compact-edge.yaml',
      '--set',
      `objectStorage.bucket=fixture,postgres.maxConnections=250,ha.controlPlane.mode=singleton-overlap,ha.namespaceUid=${namespaceUid}`,
      ...overrides.flatMap((value) => ['--set', value]),
    ],
    { encoding: 'utf8', windowsHide: true },
  );
}
test('overlap renders one backend, existing RWO storage and backend-only same-node placement', () => {
  // Helm emits a plain number for this valid exponential byte quantity.
  const legacyRestore = { enabled: true, size: '103079215104e0' };
  const result = render([
    `fullnameOverride=${stagingReleaseName}`,
    `legacyRestore.size=${legacyRestore.size}`,
    'legacyRestore.storageClassName=standard-rwo',
  ]);
  assert.equal(result.status, 0, result.stderr);
  const resources = renderedKubernetesResources(result.stdout);
  assertChartDiskClaims(resources, { namespace: 'fixture', storageClassName: 'standard-rwo', legacyRestore });
  const backend = resources.find(
    (r) => r.kind === 'StatefulSet' && r.metadata.labels['app.kubernetes.io/component'] === 'backend',
  );
  assert.equal(backend.spec.replicas, 1);
  assert.equal(backend.spec.updateStrategy.type, 'OnDelete');
  const spec = backend.spec.template.spec;
  assert.equal(
    spec.affinity.podAffinity.requiredDuringSchedulingIgnoredDuringExecution[0].topologyKey,
    'kubernetes.io/hostname',
  );
  assert.equal(spec.affinity.podAntiAffinity, undefined);
  assert.ok(!spec.topologySpreadConstraints?.length);
  assert.equal(spec.containers.find((c) => c.name === 'backend').resources.requests.memory, '1536Mi');
  assert.deepEqual(spec.containers.find((c) => c.name === 'backend').command, [
    '/sbin/tini',
    '-s',
    '--',
    'node',
    '/opt/rivet/backend-supervisor.mjs',
  ]);
  const claim = resources.find((r) => r.kind === 'PersistentVolumeClaim');
  assert.deepEqual(claim.spec.accessModes, ['ReadWriteOnce']);
  assert.equal(
    spec.volumes.find((v) => v.name === 'legacy-restore').persistentVolumeClaim.claimName,
    claim.metadata.name,
  );
  const execution = resources.find(
    (r) => r.kind === 'StatefulSet' && r.metadata.labels['app.kubernetes.io/component'] === 'execution',
  );
  assert.ok(execution.spec.template.spec.affinity.podAntiAffinity);
  const runtime = execution.spec.template.spec.containers.find((c) => c.name === 'api');
  assert.deepEqual(runtime.command, ['/sbin/tini', '-s', '--', 'node', '/opt/rivet/backend-supervisor.mjs']);
  assert.equal(runtime.env.find((entry) => entry.name === 'RIVET_HA_CONTROL_PLANE_MODE').value, 'singleton-overlap');
  assert.equal(
    resources.some((r) => r.metadata.labels?.['app.kubernetes.io/component'] === 'maintenance'),
    false,
  );
  const surge = render([
    `fullnameOverride=${stagingReleaseName}`,
    'replicaCount.backend=2',
    `ha.rolloutResourceVersions.${backend.metadata.name}=123`,
    `ha.rolloutResourceVersions.pdb/${backend.metadata.name}=456`,
  ]);
  assert.equal(surge.status, 0, surge.stderr);
  const budget = (items) =>
    items.find((r) => r.kind === 'PodDisruptionBudget' && r.metadata.name === backend.metadata.name);
  assert.deepEqual(budget(resources).spec, { maxUnavailable: 1, selector: backend.spec.selector });
  const guarded = budget(renderedKubernetesResources(surge.stdout));
  assert.deepEqual(guarded.spec, { maxUnavailable: 0, selector: backend.spec.selector });
  assert.equal(guarded.metadata.resourceVersion, '456');
});
test('unowned surge, namespace, shared cache and insufficient connection budget fail closed', () => {
  for (const override of [
    'replicaCount.backend=2',
    'ha.enabled=false',
    'ha.namespaceUid=',
    'runtimeLibraries.cache.enabled=true',
    'postgres.maxConnections=20',
  ]) {
    const result = render([override]);
    assert.notEqual(result.status, 0, `${override} unexpectedly rendered`);
  }
});

test('overlap cannot reuse the singleton seven-owner database allowance without a capacity decision', () => {
  const blocked = render([
    'postgres.maxConnections=200',
    'autoscaling.execution.enabled=true',
    'autoscaling.execution.maxReplicas=7',
  ]);
  assert.notEqual(blocked.status, 0);
  assert.match(blocked.stderr, /requires 201 connections/);
  // This only verifies an alternative's arithmetic, not approval to change production limits.
  const lowerCeiling = render([
    'postgres.maxConnections=200',
    'autoscaling.execution.enabled=true',
    'autoscaling.execution.maxReplicas=6',
  ]);
  assert.equal(lowerCeiling.status, 0, lowerCeiling.stderr);
});
