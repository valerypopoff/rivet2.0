import assert from 'node:assert/strict';
import test from 'node:test';
import { diskFixture, retainedClaimFixture } from './test-fixtures/staging-disks.mjs';
import {
  assertAdmittedRecovery,
  assertChartDiskClaims,
  recoveryBytes,
  stagingDataDisks,
} from './lib/staging-disk-claims.mjs';
import { readInstalledRecovery } from './lib/staging-disk-observation.mjs';
import { renderedKubernetesResources } from './kubernetes-runtime-control-local.mjs';
import { installedRegionalDiskInputs } from '../../../scripts/ci/qualification-capacity-disk-reader.mjs';
import { ReusableProviderGate } from './qualification/provider-gate.mjs';
const settings = {
  storageClassName: 'standard-rwo',
  projectId: 'project-test',
  projectNumber: '1234',
  region: 'europe-central2',
  clusterUid: 'stage',
  controlNamespace: 'control',
  context: 'staging',
  retainedApplication: { namespace: 'retained', recordName: 'owner' },
};
const recovery = 'rivet-qualification-legacy-restore',
  names = ['release-gate-postgres', 'release-gate-minio', recovery];
const observed = (claim, i) => ({
  name: claim,
  pvcUid: 'claim-' + i,
  pvUid: 'volume-' + i,
  diskId: String(100 + i),
  request: i === 2 ? '64Gi' : '2Gi',
  allocatedGiB: i === 2 ? 64 : 2,
});
function fixture(size = '64Gi', count = 3) {
  const diskInputs = diskFixture(size),
    claims = names.slice(0, count).map(observed);
  if (count) diskInputs.retained = { namespace: 'retained', namespaceUid: 'ns', claims };
  const review = {
    stagingNamespaceUid: 'ns',
    ownedClaims: claims.map(({ name, pvcUid, pvUid, diskId }) => ({ name, pvcUid, pvUid, diskId })),
  };
  return { settings, diskInputs, review };
}
test('quota uses the current requests and counts only reusable GiB for each reviewed claim', () => {
  for (const [size, count, gross, credit] of [
    ['64Gi', 0, 68, 0],
    ['64Gi', 3, 68, 68],
    ['96Gi', 2, 100, 4],
    ['96Gi', 3, 100, 68], // Only existing capacity is credited during expansion.
    ['32Gi', 0, 36, 0],
    ['64.000000000000000001Gi', 0, 69, 0], // A fractional byte crosses a whole-GiB boundary.
    ['64G', 0, 64, 0],
  ]) {
    const plan = stagingDataDisks(fixture(size, count));
    assert.deepEqual(
      [plan.grossGiB, plan.creditedGiB, plan.additionalGiB],
      [gross, credit, gross - credit],
      `${size}, ${count} retained`,
    );
  }
  const f = fixture('96Gi', 1);
  f.diskInputs.retained.claims[0].allocatedGiB = 16;
  assert.equal(stagingDataDisks(f).creditedGiB, 2, 'Surplus on one store cannot fund another claim');
});

test('installed recovery requires a positive supported quantity', () => {
  assert.equal(recoveryBytes({ enabled: true, size: '1e6' }), '1000000');
  assert.equal(recoveryBytes({ enabled: true, size: '64Ti' }), (64n * 1024n ** 4n).toString());
  for (const size of ['0', '-1Gi', '64 GB', '1e999999', '65537Gi', '9Ei', null])
    assert.throws(() => recoveryBytes({ enabled: true, size }), /quantity/);
  assert.throws(() => recoveryBytes({ enabled: false, size: '64Gi' }), /requires installed recovery/);
});

test('the placement review must identify each eligible retained disk once', () => {
  const f = fixture(),
    { ownedClaims } = f.review;
  const withReview = (changes) => stagingDataDisks({ ...f, review: { ...f.review, ...changes } });
  assert.throws(() => withReview({ ownedClaimsGiB: 68 }), /aggregate/);
  assert.throws(() => withReview({ stagingNamespaceUid: 'replaced' }), /namespace/);
  assert.throws(
    () => withReview({ ownedClaims: [ownedClaims[0], ownedClaims[0]] }),
    /duplicate reviewed staging claim/,
  );
  assert.throws(() => withReview({ ownedClaims: [{ ...ownedClaims[0], name: 'unrelated-claim' }] }), /Unknown/);
  assert.throws(
    () => withReview({ ownedClaims: [{ ...ownedClaims[0], pvcUid: 'different' }, ...ownedClaims.slice(1)] }),
    /identity/,
  );
  f.review.ownedClaims[1].diskId = f.diskInputs.retained.claims[1].diskId = ownedClaims[0].diskId;
  assert.throws(() => stagingDataDisks(f), /credited twice/);
});

test('retained recovery cannot shrink or expand on an incompatible class', () => {
  assert.throws(() => stagingDataDisks(fixture('32Gi')), /reconciliation/);
  const f = fixture('96Gi');
  f.diskInputs.storageClass.allowVolumeExpansion = false;
  assert.throws(() => stagingDataDisks(f), /reconciliation/);
  for (const parameters of [{ type: 'pd-standard' }, { type: 'pd-balanced', 'replication-type': 'regional-pd' }]) {
    const fresh = fixture('64Gi', 0);
    fresh.diskInputs.storageClass.parameters = parameters;
    assert.throws(() => stagingDataDisks(fresh), /zonal/);
  }
});
test('disk observation is scoped to reviewed staging objects and never returns raw Helm values', async () => {
  const f = fixture('96Gi', 1),
    reads = [];
  const { disk, ...objects } = retainedClaimFixture(settings);
  objects.storageclass = f.diskInputs.storageClass;
  objects.storageclass.metadata.annotations = { private: 'unrelated-setting' };
  const args = {
    settings,
    production: { context: 'prod', namespace: 'prod-ns', release: 'prod-release' },
    review: f.review,
    readHelm: (args) => {
      assert.deepEqual(args, [
        '--kube-context',
        'prod',
        'get',
        'values',
        'prod-release',
        '-n',
        'prod-ns',
        '--all',
        '-o',
        'json',
      ]);
      return JSON.stringify({
        legacyRestore: { enabled: true, size: '96Gi', private: 'unrelated-setting' },
        secret: 'unrelated-setting',
      });
    },
    kube: (context, type, name, ...rest) => {
      assert.equal(context, 'staging');
      const object = objects[type];
      assert.equal(name, object.metadata.name);
      const namespace = object.metadata.namespace;
      assert.deepEqual(rest, [...(namespace ? ['-n', namespace] : []), '--ignore-not-found']);
      reads.push(type);
      return object;
    },
    readGoogle: (url) => {
      const parsed = new URL(url);
      assert.equal(
        parsed.origin + parsed.pathname,
        'https://compute.googleapis.com/compute/v1/' + objects.pv.spec.csi.volumeHandle,
      );
      reads.push('disk');
      const fields = parsed.searchParams.get('fields').split(',');
      return Object.fromEntries(Object.entries(disk).filter(([key]) => fields.includes(key)));
    },
  };
  const input = await installedRegionalDiskInputs(args);
  assert.deepEqual(input.retained.claims, [observed(names[0], 0)]);
  assert.deepEqual([...reads].sort(), ['configmap', 'disk', 'namespace', 'pv', 'pvc', 'storageclass']);
  assert.ok(!JSON.stringify(input).includes('unrelated-setting'));
  reads.length = 0;
  await installedRegionalDiskInputs({ ...args, review: undefined });
  assert.deepEqual(reads, ['storageclass']);
  const ownerMark = objects.namespace.metadata.annotations;
  delete objects.namespace.metadata.annotations;
  await assert.rejects(installedRegionalDiskInputs(args), /namespace changed/);
  objects.namespace.metadata.annotations = ownerMark;
  const handle = objects.pv.spec.csi.volumeHandle;
  objects.pv.spec.csi.volumeHandle = handle.replace('projects/' + settings.projectId, 'projects/other');
  await assert.rejects(installedRegionalDiskInputs(args), /Foreign/);
  objects.pv.spec.csi.volumeHandle = handle;
  objects.pvc.status.phase = 'Pending';
  await assert.rejects(installedRegionalDiskInputs(args), /not bound/);
  await assert.rejects(
    readInstalledRecovery(args.production, () => {
      throw Error('forbidden secret-value');
    }),
    (e) => e.message === 'Permission denied reading installed recovery settings' && !e.cause,
  );
});
test('admission compares exact installation and chart sizes using Kubernetes quantity semantics', () => {
  const f = fixture('64Gi', 0),
    receipt = { dataDisks: stagingDataDisks(f) };
  const installed = (size) => ({ qualificationValues: { legacyRestore: { enabled: true, size } } });
  assertAdmittedRecovery(receipt, installed('65536Mi'));
  assert.throws(() => assertAdmittedRecovery(receipt, installed('65535Mi')), /changed/);
  const options = {
    namespace: 'retained',
    storageClassName: 'standard-rwo',
    legacyRestore: f.diskInputs.legacyRestore,
  };
  // A historical chart can emit a bare scalar. Future templates may quote it.
  for (const [scalar, bytes, wrong] of [
    ['010', '8', '10'],
    ['"010"', '10', '9'],
  ]) {
    const resources = renderedKubernetesResources(`kind: PersistentVolumeClaim
metadata: {name: ${recovery}}
spec: {storageClassName: standard-rwo, resources: {requests: {storage: ${scalar}}}}`);
    const check = (size) => assertChartDiskClaims(resources, { ...options, legacyRestore: { enabled: true, size } });
    check(bytes);
    assert.throws(() => check(wrong), /differs/);
  }
});

test('chart admission rejects unaccounted claims, templates and storage-class drift', () => {
  const options = {
    namespace: 'retained',
    storageClassName: 'standard-rwo',
    legacyRestore: { enabled: true, size: '64Gi' },
  };
  const claim = {
    kind: 'PersistentVolumeClaim',
    metadata: { name: recovery },
    spec: { storageClassName: options.storageClassName, resources: { requests: { storage: '64Gi' } } },
  };

  assert.throws(
    () => assertChartDiskClaims([claim, { kind: 'StatefulSet', spec: { volumeClaimTemplates: [{}] } }], options),
    /template/,
  );
  const pod = { volumes: [{ ephemeral: { volumeClaimTemplate: {} } }] };
  for (const extra of [
    { kind: 'Pod', spec: pod },
    { kind: 'Deployment', spec: { template: { spec: pod } } },
    { kind: 'CronJob', spec: { jobTemplate: { spec: { template: { spec: pod } } } } },
  ])
    assert.throws(() => assertChartDiskClaims([claim, extra], options), /template/);
  const extraClaim = { ...claim, metadata: { name: 'extra-data' } };
  for (const list of [
    { kind: 'List', items: [extraClaim] },
    { kind: 'PersistentVolumeClaimList', items: [extraClaim] },
    { kind: 'StatefulSetList', items: null },
    { kind: 'ImportedResources', items: [extraClaim] },
  ])
    assert.throws(() => assertChartDiskClaims([claim, list], options), /resource list/);
  assert.throws(() => assertChartDiskClaims([claim], { ...options, storageClassName: 'replacement' }), /class changed/);
});
test('the provider creates the admitted store claims and rejects unexpected chart disks before mutation', async () => {
  const created = [];
  const gate = {
    config: { namespace: 'retained' },
    settings,
    state: {},
    operation: {
      installed: {
        qualificationValues: { postgres: { maxConnections: 250 }, legacyRestore: { enabled: true, size: '64Gi' } },
      },
      staging: { dataDisks: {} },
    },
    assertProofContext: async () => {},
    kube: async (args, options) => {
      if (options?.input?.startsWith('{')) created.push(JSON.parse(options.input));
    },
  };
  await ReusableProviderGate.prototype.installDependencies.call(gate);
  const pvcs = created.filter((r) => r.kind === 'PersistentVolumeClaim');
  assert.deepEqual(
    pvcs
      .map((r) => [r.metadata.namespace, r.metadata.name, r.spec.storageClassName, r.spec.resources.requests.storage])
      .sort(),
    names
      .slice(0, 2)
      .map((n) => ['retained', n, 'standard-rwo', '2Gi'])
      .sort(),
  );
  const deployments = created.find((r) => r.kind === 'List').items.filter((r) => r.kind === 'Deployment');
  assert.deepEqual(
    deployments
      .map((r) => [
        r.metadata.name,
        ...r.spec.template.spec.volumes.flatMap((v) =>
          v.persistentVolumeClaim ? [v.persistentVolumeClaim.claimName] : [],
        ),
      ])
      .sort(),
    names
      .slice(0, 2)
      .map((name) => [name, name])
      .sort(),
  );
  const commands = [];
  await assert.rejects(
    ReusableProviderGate.prototype.verifyAdmission.call(
      {
        ...gate,
        resources: async () => [...pvcs, ...deployments],
        kube: async (args) => commands.push(args),
      },
      {},
    ),
    /exactly one/,
  );
  assert.deepEqual(commands, []);
});
test('an uncredited retained store must still exist and credited identities must still match', async () => {
  const f = fixture('96Gi');
  f.review.ownedClaims = [f.review.ownedClaims[2]];
  f.diskInputs.retained.claims = [{ ...f.diskInputs.retained.claims[2], allocatedGiB: 80 }];
  const plan = stagingDataDisks(f);
  const objects = new Map();
  const claims = names.map((name, index) =>
    retainedClaimFixture(settings, {
      name,
      index,
      request: index === 2 ? '64Gi' : '2Gi',
      allocatedGiB: index === 2 ? 80 : 2,
    }),
  );
  for (const { pvc } of claims)
    objects.set('/api/v1/namespaces/retained/persistentvolumeclaims/' + pvc.metadata.name, pvc);
  const { pv, disk } = claims[2],
    diskReads = [];
  const cloud = {
    get: (path) => {
      diskReads.push(path);
      return disk;
    },
  };
  objects.set('/api/v1/persistentvolumes/pv-2', pv);
  const gate = {
    settings,
    config: { namespace: 'retained' },
    state: {
      read: async () => ({ record: { namespaceUid: 'ns' } }),
      api: {
        json: (method, key) => {
          assert.equal(method, 'GET');
          return objects.get(key);
        },
      },
    },
  };
  const check = (receipt = plan) => ReusableProviderGate.prototype.verifyRetainedDisks.call(gate, receipt, cloud);
  await check(stagingDataDisks(fixture('64Gi', 0)));
  assert.deepEqual(diskReads, []);
  await check();
  assert.deepEqual(diskReads, [pv.spec.csi.volumeHandle]);
  for (const [field, value, reason] of [
    ['id', '101', /identity/],
    ['status', 'DELETING', /ready/i],
    ['sizeGb', '63', /capacity/],
    ['sizeGb', '64', /admitted credit/],
  ]) {
    const previous = disk[field];
    disk[field] = value;
    await assert.rejects(check(), reason);
    disk[field] = previous;
  }
  pv.metadata.uid = 'replacement';
  await assert.rejects(check(), /identity/);
  pv.metadata.uid = 'volume-2';
  objects.delete('/api/v1/namespaces/retained/persistentvolumeclaims/' + names[1]);
  await assert.rejects(check(), /missing or not bound/i);
});
