import assert from 'node:assert/strict';

export const actorRole = 'rivet-qualification-actor';
export const janitorRole = 'rivet-qualification-janitor-namespaced';
export const sharedStaging = (settings) => settings.productionExclusion?.projectId === settings.projectId;

// Cluster access contains no Secrets, Pod execution, or application mutations.
// The admission policy constrains namespace/binding creation to staging names.
export function stagingBootstrapRole() {
  return {
    apiVersion: 'rbac.authorization.k8s.io/v1',
    kind: 'ClusterRole',
    metadata: { name: `${actorRole}-bootstrap` },
    rules: [
      { apiGroups: [''], resources: ['namespaces'], verbs: ['get', 'list', 'watch', 'create', 'delete'] },
      { apiGroups: [''], resources: ['nodes', 'persistentvolumes'], verbs: ['get', 'list', 'watch'] },
      {
        apiGroups: ['storage.k8s.io'],
        resources: ['storageclasses', 'volumeattachments'],
        verbs: ['get', 'list', 'watch'],
      },
      { apiGroups: ['metrics.k8s.io'], resources: ['nodes'], verbs: ['get', 'list'] },
      { apiGroups: ['rbac.authorization.k8s.io'], resources: ['rolebindings'], verbs: ['get', 'create'] },
      {
        apiGroups: ['rbac.authorization.k8s.io'],
        resources: ['clusterroles'],
        resourceNames: [actorRole, janitorRole],
        verbs: ['bind'],
      },
      {
        apiGroups: ['admissionregistration.k8s.io'],
        resources: ['validatingadmissionpolicies', 'validatingadmissionpolicybindings'],
        verbs: ['get'],
      },
    ],
  };
}

// Both workers verify the in-cluster API Service UID before using the cluster.
// This grants no list access, other Service reads, Secrets, or mutations.
export function stagingApiIdentityObjects(settings) {
  const name = 'rivet-staging-api-identity';
  return [
    {
      apiVersion: 'rbac.authorization.k8s.io/v1',
      kind: 'Role',
      metadata: { name, namespace: 'default' },
      rules: [{ apiGroups: [''], resources: ['services'], resourceNames: ['kubernetes'], verbs: ['get'] }],
    },
    {
      apiVersion: 'rbac.authorization.k8s.io/v1',
      kind: 'RoleBinding',
      metadata: { name, namespace: 'default' },
      roleRef: { apiGroup: 'rbac.authorization.k8s.io', kind: 'Role', name },
      subjects: [
        { kind: 'ServiceAccount', name: actorRole, namespace: settings.runnerNamespace },
        { kind: 'ServiceAccount', name: 'rivet-qualification-janitor', namespace: settings.controlNamespace },
      ],
    },
  ];
}

export function namespaceAccessBindings(settings, namespace, namespaceUid) {
  assert.match(namespace, /^rivet-staging-[a-z0-9-]+$/);
  return [
    [actorRole, actorRole, settings.runnerNamespace],
    [janitorRole, 'rivet-qualification-janitor', settings.controlNamespace],
  ].map(([role, account, accountNamespace]) => ({
    apiVersion: 'rbac.authorization.k8s.io/v1',
    kind: 'RoleBinding',
    metadata: {
      name: role,
      namespace,
      ...(namespaceUid ? { annotations: { 'rivet.dev/namespace-uid': namespaceUid } } : {}),
    },
    roleRef: { apiGroup: 'rbac.authorization.k8s.io', kind: 'ClusterRole', name: role },
    subjects: [{ kind: 'ServiceAccount', name: account, namespace: accountNamespace }],
  }));
}

export function namespacedRules(rules) {
  const clusterResources = new Set(['namespaces', 'nodes', 'persistentvolumes', 'storageclasses', 'volumeattachments']);
  return rules
    .map((rule) => ({ ...rule, resources: rule.resources.filter((resource) => !clusterResources.has(resource)) }))
    .filter((rule) => rule.resources.length);
}
