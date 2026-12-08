import test from 'node:test';
import assert from 'node:assert/strict';
import { sharedStagingSettings } from './test-fixtures/shared-staging.mjs';
import { stagingIsolationObjects, verifyStagingIsolation } from './lib/staging-isolation-policy.mjs';
import { stagingJanitorObjects } from './package-reusable-staging.mjs';
import { ReusableStagingState } from './lib/reusable-staging-state.mjs';
import { stagingActorRole } from './lib/reusable-staging-coordinator.mjs';
import { verifyStagingCleanup } from './lib/reusable-staging-cleanup.mjs';

test('shared staging grants Secrets and exec only through namespace bindings; policy drift stops admission', async () => {
  const settings = sharedStagingSettings();
  const objects = stagingJanitorObjects(settings, {
    image: 'image@sha256:' + 'a'.repeat(64),
    code: '',
    driverDigest: 'b'.repeat(64),
    googleServiceAccount: settings.sharedProjectAccess.workloadServiceAccounts[0],
  });
  for (const binding of objects.filter((o) => o.kind === 'ClusterRoleBinding')) {
    const role = objects.find((o) => o.kind === 'ClusterRole' && o.metadata.name === binding.roleRef.name);
    assert.ok(role);
    assert.ok(!role.rules.some((r) => r.resources.includes('secrets') || r.resources.includes('pods/exec')));
    assert.ok(!role.rules.some((r) => r.resources.includes('persistentvolumes') && r.verbs.includes('create')));
  }
  const identityRole = objects.find((o) => o.kind === 'Role' && o.metadata.namespace === 'default');
  const inspector = objects.find((o) => o.kind === 'ClusterRole' && o.metadata.name === 'rivet-staging-inspector');
  assert.deepEqual(
    inspector.rules.filter((r) => r.resources.includes('storageclasses')),
    [
      {
        apiGroups: ['storage.k8s.io'],
        resources: ['storageclasses'],
        resourceNames: [settings.storageClassName],
        verbs: ['get'],
      },
    ],
  );
  assert.deepEqual(identityRole.rules, [
    { apiGroups: [''], resources: ['services'], resourceNames: ['kubernetes'], verbs: ['get'] },
  ]);
  const identityBinding = objects.find((o) => o.kind === 'RoleBinding' && o.metadata.namespace === 'default');
  assert.deepEqual(identityBinding.roleRef, {
    apiGroup: 'rbac.authorization.k8s.io',
    kind: 'Role',
    name: identityRole.metadata.name,
  });
  assert.deepEqual(identityBinding.subjects, [
    { kind: 'ServiceAccount', name: 'rivet-qualification-actor', namespace: settings.runnerNamespace },
    { kind: 'ServiceAccount', name: 'rivet-qualification-janitor', namespace: settings.controlNamespace },
  ]);
  const janitorRole = objects.find(
    (o) => o.kind === 'ClusterRole' && o.metadata.name === 'rivet-qualification-janitor-namespaced',
  );
  assert.deepEqual(
    janitorRole.rules.filter((rule) => rule.resources.includes('rolebindings')),
    [
      {
        apiGroups: ['rbac.authorization.k8s.io'],
        resources: ['roles', 'rolebindings'],
        resourceNames: ['rivet-qualification-autoscaler'],
        verbs: ['get'],
      },
      {
        apiGroups: ['rbac.authorization.k8s.io'],
        resources: ['rolebindings'],
        resourceNames: ['rivet-qualification-actor', 'rivet-qualification-janitor-namespaced'],
        verbs: ['get'],
      },
    ],
  );
  const policies = stagingIsolationObjects(settings);
  const read = async (path) => {
    const policy = structuredClone(
      policies.find(
        (p) =>
          path.endsWith('/' + p.metadata.name) &&
          path.includes(
            p.kind === 'ValidatingAdmissionPolicy'
              ? '/validatingadmissionpolicies/'
              : '/validatingadmissionpolicybindings/',
          ),
      ),
    );
    return { ...policy, metadata: { ...policy.metadata, uid: path } };
  };
  await verifyStagingIsolation(settings, read);
  for (const excluded of [
    'kube-system',
    'gke-managed-cim',
    settings.productionExclusion.namespace,
    settings.runnerNamespace,
    'cert-manager',
  ]) {
    const verify = verifyStagingIsolation(settings, async (path) => {
      const actual = await read(path);
      if (actual.kind === 'ValidatingAdmissionPolicy')
        actual.spec.matchConstraints.namespaceSelector = {
          matchExpressions: [{ key: 'kubernetes.io/metadata.name', operator: 'NotIn', values: [excluded] }],
        };
      return actual;
    });
    if (excluded.startsWith('gke-') || excluded === 'kube-system') await verify;
    else await assert.rejects(verify);
  }
  const scope = policies.find((p) => p.kind === 'ValidatingAdmissionPolicy' && p.metadata.name.endsWith('-scope'));
  assert.deepEqual(
    stagingActorRole('test').rules.filter((r) => r.resources.includes('networkpolicies')),
    [
      {
        apiGroups: ['networking.k8s.io'],
        resources: ['networkpolicies'],
        verbs: ['get', 'list', 'watch', 'create', 'update', 'patch', 'delete'],
      },
    ],
  );
  for (const permission of stagingActorRole('test').rules.filter((r) =>
    r.verbs.some((v) => ['create', 'update', 'patch', 'delete'].includes(v)),
  )) {
    for (const group of permission.apiGroups)
      for (const resource of permission.resources) {
        assert.ok(
          scope.spec.matchConstraints.resourceRules.some(
            (r) => r.apiGroups.includes(group) && r.resources.includes(resource),
          ),
          `${group}/${resource} lacks namespace protection`,
        );
      }
  }
  await assert.rejects(
    verifyStagingIsolation(settings, async (path) => {
      const actual = await read(path);
      if (actual.kind === 'ValidatingAdmissionPolicyBinding') actual.spec.validationActions = ['Warn'];
      return actual;
    }),
    /differs/,
  );
  await assert.rejects(
    verifyStagingIsolation(settings, async () => null),
    /missing/,
  );
});

test('namespace access reconciles a lost acknowledgement and never repeats an uncertain CREATE', async () => {
  const settings = sharedStagingSettings();
  const state = new ReusableStagingState({}, settings, { operationId: 'rivet-q-123-1' });
  const record = {},
    bindings = new Map();
  state.read = async () => ({ record });
  state.change = async (change) => change(record);
  let lose = true,
    writes = 0;
  state.api.json = async (method, path, value) => {
    if (method === 'GET') return bindings.get(path) ?? null;
    writes++;
    const binding = { ...structuredClone(value), metadata: { ...value.metadata, uid: 'binding-' + writes } };
    bindings.set(path + '/' + value.metadata.name, binding);
    if (lose) {
      lose = false;
      throw Error('lost acknowledgement');
    }
    return binding;
  };
  const namespace = { metadata: { name: 'rivet-staging-application', uid: 'namespace-uid' } };
  await assert.rejects(state.ensureNamespaceAccess(namespace), /lost acknowledgement/);
  await state.ensureNamespaceAccess(namespace);
  assert.equal(writes, 2, 'Each of the two bindings is created once');
  await state.ensureNamespaceAccess(namespace);
  assert.equal(writes, 2);
  delete state.namespaceAccessVerified;
  bindings.clear();
  await assert.rejects(state.ensureNamespaceAccess(namespace), /uncertain/);
  assert.equal(writes, 2);
});

test('owned namespace deletion never recreates access bindings', async () => {
  const settings = sharedStagingSettings();
  const state = new ReusableStagingState({}, settings, { operationId: 'rivet-q-123-1' });
  const record = {
    namespace: 'rivet-staging-test',
    namespaceUid: 'namespace-uid',
    creationNonce: 'nonce',
    closed: true,
    namespaceDeleteIssued: true,
  };
  const namespace = {
    metadata: {
      name: record.namespace,
      uid: record.namespaceUid,
      deletionTimestamp: '2026-12-02T00:00:00Z',
      labels: { 'rivet.dev/qualification-operation': 'rivet-q-123-1' },
      annotations: {
        'rivet.dev/qualification-registry': 'registry-uid',
        'rivet.dev/qualification-input': 'input-hash',
        'rivet.dev/qualification-nonce': 'nonce',
      },
    },
  };
  state.operation.inputHash = 'input-hash';
  state.read = async () => ({ object: { metadata: { uid: 'registry-uid' } }, record });
  state.api.json = async (method) => {
    assert.equal(method, 'GET');
    return namespace;
  };
  state.ensureNamespaceAccess = async () => {
    throw Error('Access must not be recreated during deletion');
  };
  assert.equal(await state.namespace(), namespace);
  await assert.rejects(state.namespace({ create: true }), /not owned cleanup/);
  record.namespaceDeleteIssued = false;
  await assert.rejects(state.namespace(), /not owned cleanup/);
});

test('final namespace absence proves only its scoped inventory; provider and cluster resources remain independently checked', async () => {
  const namespace = 'rivet-staging-test';
  const record = {
    namespace,
    namespaceUid: 'namespace-uid',
    closed: true,
    phase: 'deleting',
    namespaceDeleteIssued: true,
    inventory: [
      { id: 'namespace', kind: 'namespace', uid: 'namespace-uid', apiPath: `/api/v1/namespaces/${namespace}` },
      {
        id: 'secret',
        uid: 'secret-uid',
        namespaceUid: 'namespace-uid',
        apiPath: `/api/v1/namespaces/${namespace}/secrets/private`,
      },
      { id: 'pv', uid: 'pv-uid', apiPath: '/api/v1/persistentvolumes/volume' },
      { id: 'disk', cloudId: 'disk-id', resource: 'projects/project/zones/zone/disks/disk' },
    ],
  };
  const reads = [];
  const state = {
    read: async () => ({ record }),
    namespace: async () => null,
    api: {
      json: async (_method, path) => {
        assert.ok(!path.includes('/secrets/'), 'Deleted namespace permissions no longer exist');
        reads.push(path);
        return null;
      },
    },
    change: async (change) => change(record),
  };
  const cloud = {
    get: async (resource) => {
      reads.push(resource);
      return null;
    },
  };
  const result = await verifyStagingCleanup(state, cloud);
  assert.equal(result.resources.length, 4);
  assert.deepEqual(reads, [
    `/api/v1/namespaces/${namespace}`,
    '/api/v1/persistentvolumes/volume',
    'projects/project/zones/zone/disks/disk',
  ]);
  assert.equal(record.cleanupVerified, true);
  record.inventory[1].apiPath = '/api/v1/namespaces/foreign/secrets/private';
  await assert.rejects(verifyStagingCleanup(state, cloud), /foreign namespace/);
  record.inventory[1].apiPath = `/api/v1/namespaces/${namespace}/secrets/private`;
  record.inventory[1].namespaceUid = 'different-namespace';
  await assert.rejects(verifyStagingCleanup(state, cloud), /namespace identity changed/);
});
