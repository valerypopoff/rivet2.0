import assert from 'node:assert/strict';
import { sharedStaging, actorRole, janitorRole } from './shared-staging-access.mjs';

const quote = JSON.stringify;
const policyPath = '/apis/admissionregistration.k8s.io/v1/';

/** Native, administrator-owned policies. No webhook, secret, or mutable parameter store. */
export function stagingIsolationObjects(settings) {
  if (!sharedStaging(settings)) return [];
  const access = settings.sharedProjectAccess;
  assert.deepEqual(Object.keys(access ?? {}).sort(), [
    'actorServiceAccount',
    'coordinatorServiceAccount',
    'workloadServiceAccounts',
  ]);
  const account = (value) =>
    assert.match(value, new RegExp(`^rivet-staging-[a-z0-9-]+@${settings.projectId}\\.iam\\.gserviceaccount\\.com$`));
  assert.match(
    access.coordinatorServiceAccount,
    /^rivet-staging-[a-z0-9-]+@[a-z][a-z0-9-]+\.iam\.gserviceaccount\.com$/,
  );
  assert.ok(
    Array.isArray(access.workloadServiceAccounts) &&
      access.workloadServiceAccounts.length > 0 &&
      access.workloadServiceAccounts.length <= 8,
  );
  assert.equal(new Set(access.workloadServiceAccounts).size, access.workloadServiceAccounts.length);
  access.workloadServiceAccounts.forEach(account);
  account(access.actorServiceAccount);
  assert.ok(access.workloadServiceAccounts.includes(access.actorServiceAccount));
  const objects = [];
  const add = (suffix, rules, validations, { variables = [], matchConditions = [] } = {}) => {
    const name = `rivet-staging-isolation-${suffix}`;
    objects.push(
      {
        apiVersion: 'admissionregistration.k8s.io/v1',
        kind: 'ValidatingAdmissionPolicy',
        metadata: { name },
        spec: {
          failurePolicy: 'Fail',
          matchConstraints: {
            matchPolicy: 'Equivalent',
            namespaceSelector: {},
            objectSelector: {},
            resourceRules: rules,
          },
          ...(variables.length ? { variables } : {}),
          ...(matchConditions.length ? { matchConditions } : {}),
          validations: validations.map(([expression, message]) => ({ expression, message })),
        },
      },
      {
        apiVersion: 'admissionregistration.k8s.io/v1',
        kind: 'ValidatingAdmissionPolicyBinding',
        metadata: { name },
        spec: { policyName: name, validationActions: ['Deny'] },
      },
    );
  };
  const rule = (apiGroups, resources, operations = ['CREATE', 'UPDATE']) => ({
    apiGroups,
    apiVersions: ['*'],
    resources,
    operations,
    scope: '*',
  });
  const stagingNamespace = { name: 'staging-namespace', expression: "request.namespace.startsWith('rivet-staging-')" };
  const stagingCaller = `request.userInfo.username.startsWith('system:serviceaccount:rivet-staging-') || request.userInfo.username == ${quote(access.coordinatorServiceAccount)}`;
  add(
    'scope',
    // Autopilot rejects wildcard policies that could intercept managed nodes/PVs.
    // Cover each mutation-capable actor resource explicitly; RBAC denies other writes.
    [
      rule(
        [''],
        [
          'namespaces',
          'pods',
          'pods/exec',
          'pods/log',
          'pods/eviction',
          'pods/ephemeralcontainers',
          'services',
          'endpoints',
          'events',
          'persistentvolumeclaims',
          'secrets',
          'configmaps',
          'serviceaccounts',
        ],
        ['CREATE', 'UPDATE', 'DELETE', 'CONNECT'],
      ),
      rule(
        ['apps'],
        ['deployments', 'deployments/scale', 'statefulsets', 'statefulsets/scale', 'replicasets'],
        ['CREATE', 'UPDATE', 'DELETE'],
      ),
      rule(['batch'], ['jobs'], ['CREATE', 'UPDATE', 'DELETE']),
      rule(['rbac.authorization.k8s.io'], ['roles', 'rolebindings'], ['CREATE', 'UPDATE', 'DELETE']),
      rule(['gateway.networking.k8s.io'], ['gateways', 'httproutes'], ['CREATE', 'UPDATE', 'DELETE']),
      rule(['networking.gke.io'], ['healthcheckpolicies', 'gcpbackendpolicies'], ['CREATE', 'UPDATE', 'DELETE']),
      rule(['networking.k8s.io'], ['networkpolicies'], ['CREATE', 'UPDATE', 'DELETE']),
      rule(['autoscaling'], ['horizontalpodautoscalers'], ['CREATE', 'UPDATE', 'DELETE']),
      rule(['policy'], ['poddisruptionbudgets'], ['CREATE', 'UPDATE', 'DELETE']),
    ],
    [
      [
        `(request.namespace.startsWith('rivet-staging-') && request.namespace != ${quote(settings.productionExclusion.namespace)}) || (request.resource.group == '' && request.resource.resource == 'namespaces' && (request.operation == 'DELETE' ? oldObject : object).metadata.name.startsWith('rivet-staging-') && (request.operation == 'DELETE' ? oldObject : object).metadata.name != ${quote(settings.productionExclusion.namespace)})`,
        'Staging identities cannot mutate or execute outside staging namespaces',
      ],
    ],
    {
      matchConditions: [
        {
          name: 'staging-identity',
          expression: stagingCaller,
        },
      ],
    },
  );
  const containers =
    'variables.pod.containers + (has(variables.pod.initContainers) ? variables.pod.initContainers : []) + (has(variables.pod.ephemeralContainers) ? variables.pod.ephemeralContainers : [])';
  add(
    'pods',
    [
      rule([''], ['pods', 'pods/ephemeralcontainers']),
      rule(['apps'], ['deployments', 'statefulsets', 'replicasets']),
      rule(['batch'], ['jobs', 'cronjobs']),
    ],
    [
      [
        '(!has(variables.pod.hostNetwork) || !variables.pod.hostNetwork) && (!has(variables.pod.hostPID) || !variables.pod.hostPID) && (!has(variables.pod.hostIPC) || !variables.pod.hostIPC)',
        'Host namespaces are not permitted in staging',
      ],
      [
        '!has(variables.pod.volumes) || variables.pod.volumes.all(v, has(v.emptyDir) || has(v.persistentVolumeClaim) || has(v.secret) || has(v.configMap) || has(v.projected) || has(v.downwardAPI))',
        'Use new staging PVCs; direct provider volumes and host paths are forbidden',
      ],
      [
        `(${containers}).all(c, !has(c.securityContext) || ((!has(c.securityContext.privileged) || !c.securityContext.privileged) && (!has(c.securityContext.allowPrivilegeEscalation) || !c.securityContext.allowPrivilegeEscalation)))`,
        'Privileged staging containers are forbidden',
      ],
    ],
    {
      matchConditions: [stagingNamespace],
      variables: [
        {
          name: 'pod',
          expression:
            "request.resource.resource == 'pods' ? object.spec : (request.resource.resource == 'cronjobs' ? object.spec.jobTemplate.spec.template.spec : object.spec.template.spec)",
        },
      ],
    },
  );
  add(
    'storage',
    [rule([''], ['persistentvolumeclaims'])],
    [
      [
        `has(object.spec.storageClassName) && object.spec.storageClassName == ${quote(settings.storageClassName)}`,
        'Use the approved dynamic staging storage class',
      ],
      [
        "request.operation != 'CREATE' || (!has(object.spec.volumeName) && !has(object.spec.selector) && !has(object.spec.dataSource) && !has(object.spec.dataSourceRef))",
        'Static volumes and snapshot imports are forbidden',
      ],
      [
        `request.operation != 'UPDATE' || !(${stagingCaller}) || ((!has(oldObject.spec.volumeName) && !has(object.spec.volumeName)) || (has(oldObject.spec.volumeName) && has(object.spec.volumeName) && oldObject.spec.volumeName == object.spec.volumeName))`,
        'Only the storage controller may bind a new volume',
      ],
    ],
    { matchConditions: [stagingNamespace] },
  );
  add(
    'accounts',
    [rule([''], ['serviceaccounts'])],
    [
      [
        `!has(object.metadata.annotations) || !('iam.gke.io/gcp-service-account' in object.metadata.annotations) || object.metadata.annotations['iam.gke.io/gcp-service-account'] in ${quote(access.workloadServiceAccounts)}`,
        'Only approved staging cloud identities may be used',
      ],
    ],
    { matchConditions: [stagingNamespace] },
  );
  add(
    'bindings',
    [rule(['rbac.authorization.k8s.io'], ['rolebindings'])],
    [
      [
        `object.roleRef.kind != 'ClusterRole' || object.roleRef.name in ${quote([actorRole, janitorRole])}`,
        'Only the approved staging ClusterRoles may be bound',
      ],
      [
        `!has(object.subjects) || object.subjects.all(s, (s.kind == 'ServiceAccount' && (!has(s.namespace) || s.namespace == request.namespace || (s.name == ${quote(actorRole)} && s.namespace == ${quote(settings.runnerNamespace)}) || (s.name == 'rivet-qualification-janitor' && s.namespace == ${quote(settings.controlNamespace)}))) || (s.kind == 'User' && s.name == ${quote(access.coordinatorServiceAccount)} && object.roleRef.kind == 'Role' && object.roleRef.name == 'rivet-release-ci' && request.namespace in ${quote([settings.controlNamespace, settings.runnerNamespace])}))`,
        'Staging bindings cannot grant access to outside identities',
      ],
    ],
    { matchConditions: [stagingNamespace] },
  );
  add(
    'services',
    [rule([''], ['services'])],
    [
      ["!has(object.spec.type) || object.spec.type == 'ClusterIP'", 'Use the approved shared staging Gateway'],
      ['!has(object.spec.externalIPs) || size(object.spec.externalIPs) == 0', 'Staging cannot adopt external IPs'],
      [
        "!has(object.metadata.annotations) || (!('networking.gke.io/load-balancer-ip-addresses' in object.metadata.annotations) && !('kubernetes.io/ingress.global-static-ip-name' in object.metadata.annotations))",
        'Staging cannot adopt existing load-balancer addresses',
      ],
      [
        '!has(object.metadata.annotations) || !(\'cloud.google.com/neg\' in object.metadata.annotations) || object.metadata.annotations[\'cloud.google.com/neg\'] in [\'{"ingress":true}\', \'{"exposed_ports":{"80":{}}}\', \'{"exposed_ports":{"3000":{}}}\', \'{"exposed_ports":{"8089":{}}}\']',
        'Staging cannot name a pre-existing NEG',
      ],
    ],
    { matchConditions: [stagingNamespace] },
  );
  add(
    'routes',
    [rule(['gateway.networking.k8s.io'], ['httproutes'])],
    [
      [
        `has(object.spec.parentRefs) && object.spec.parentRefs.all(p, p.name == ${quote(settings.gatewayName)} && has(p.namespace) && p.namespace == ${quote(settings.gatewayNamespace)})`,
        'Route must use the exact staging Gateway',
      ],
      [
        `has(object.spec.hostnames) && object.spec.hostnames.all(h, h.endsWith(${quote('.' + settings.domain)}))`,
        'Route hostname must remain in the staging domain',
      ],
      [
        '!has(object.spec.rules) || object.spec.rules.all(r, !has(r.backendRefs) || r.backendRefs.all(b, !has(b.namespace) || b.namespace == request.namespace))',
        'Route backends must stay in their staging namespace',
      ],
    ],
    { matchConditions: [stagingNamespace] },
  );
  return objects;
}

export async function verifyStagingIsolation(settings, read) {
  for (const desired of stagingIsolationObjects(settings)) {
    const collection =
      desired.kind === 'ValidatingAdmissionPolicy'
        ? 'validatingadmissionpolicies'
        : 'validatingadmissionpolicybindings';
    const actual = await read(`${policyPath}${collection}/${desired.metadata.name}`);
    assert.ok(actual?.metadata.uid && !actual.metadata.deletionTimestamp, 'Staging admission protection is missing');
    const spec = structuredClone(actual.spec);
    const selector = spec.matchConstraints?.namespaceSelector;
    if (selector && Object.keys(selector).length) {
      // GKE adds only its protected namespaces. Never accept exclusions of
      // staging, production, or arbitrary user namespaces as normalization.
      assert.deepEqual(Object.keys(selector), ['matchExpressions']);
      assert.equal(selector.matchExpressions.length, 1);
      const expression = selector.matchExpressions[0];
      assert.deepEqual(Object.keys(expression).sort(), ['key', 'operator', 'values']);
      assert.equal(expression.key, 'kubernetes.io/metadata.name');
      assert.equal(expression.operator, 'NotIn');
      assert.ok(Array.isArray(expression.values) && expression.values.length > 0);
      assert.ok(
        expression.values.every(
          (name) =>
            typeof name === 'string' &&
            name !== settings.productionExclusion.namespace &&
            (name === 'kube-system' || name === 'gke-gmp-system' || name.startsWith('gke-managed-')),
        ),
      );
      spec.matchConstraints.namespaceSelector = {};
    }
    assert.deepEqual(spec, desired.spec, 'Staging admission protection differs from the reviewed policy');
    assert.ok(!actual.status?.typeChecking?.expressionWarnings?.length, 'Staging admission policy has type errors');
  }
}
