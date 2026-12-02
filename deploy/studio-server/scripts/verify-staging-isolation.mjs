import assert from 'node:assert/strict';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { sharedStagingSettings } from './test-fixtures/shared-staging.mjs';
import { stagingJanitorObjects } from './package-reusable-staging.mjs';
import { namespaceAccessBindings } from './lib/shared-staging-access.mjs';
import { verifyStagingIsolation } from './lib/staging-isolation-policy.mjs';

// An intentionally local-only destructive test entry. Never accepts a GKE context.
const [context, kubeconfig] = process.argv.slice(2);
assert.equal(context, 'kind-rivet-staging-isolation');
assert.ok(kubeconfig && path.isAbsolute(kubeconfig));
const settings = sharedStagingSettings();
const namespace = 'rivet-staging-policy-test';
const identity = `system:serviceaccount:${settings.runnerNamespace}:rivet-qualification-actor`;
const invoke = (args, input, asActor = false) =>
  spawnSync(
    process.env.RIVET_K8S_KUBECTL_BIN || 'kubectl',
    [
      '--kubeconfig',
      kubeconfig,
      '--context',
      context,
      '--request-timeout=20s',
      ...(asActor ? ['--as', identity] : []),
      ...args,
    ],
    { input: input && JSON.stringify(input), encoding: 'utf8', timeout: 30000, windowsHide: true },
  );
const run = (args, input) => {
  const result = invoke(args, input);
  assert.equal(result.status, 0, result.stderr || result.error?.message);
  return result.stdout;
};
const apply = (items) => run(['apply', '-f', '-'], { apiVersion: 'v1', kind: 'List', items });
const names = [...new Set([settings.controlNamespace, settings.runnerNamespace, settings.gatewayNamespace, namespace])];
apply(names.map((name) => ({ apiVersion: 'v1', kind: 'Namespace', metadata: { name } })));
const objects = stagingJanitorObjects(settings, {
  image: 'image@sha256:' + 'a'.repeat(64),
  code: '',
  driverDigest: 'b'.repeat(64),
  googleServiceAccount: settings.sharedProjectAccess.workloadServiceAccounts[0],
});
apply(objects.filter((o) => !['Deployment', 'ConfigMap'].includes(o.kind)));
const ns = JSON.parse(run(['get', 'namespace', namespace, '-o', 'json']));
apply(namespaceAccessBindings(settings, namespace, ns.metadata.uid));
await verifyStagingIsolation(settings, async (resource) => JSON.parse(run(['get', '--raw', resource])));

let checked = 0;
const janitorIdentity = `system:serviceaccount:${settings.controlNamespace}:rivet-qualification-janitor`;
for (const name of ['rivet-qualification-actor', 'rivet-qualification-janitor-namespaced']) {
  const result = invoke(['get', 'rolebinding', name, '-n', namespace, '-o', 'json', '--as', janitorIdentity]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).metadata.annotations['rivet.dev/namespace-uid'], ns.metadata.uid);
  checked++;
}
for (const [verb, resource] of [
  ['get', 'rolebindings/unrelated'],
  ['list', 'rolebindings'],
  ['create', 'rolebindings'],
  ['patch', 'rolebindings/rivet-qualification-janitor-namespaced'],
]) {
  const result = invoke(['auth', 'can-i', verb, resource, '-n', namespace, '--as', janitorIdentity]);
  assert.equal(result.stdout.trim(), 'no', `${verb} ${resource} must remain denied for the janitor`);
  checked++;
}
const serviceUid = JSON.parse(run(['get', 'service', 'kubernetes', '-n', 'default', '-o', 'json'])).metadata.uid;
for (const principal of [identity, `system:serviceaccount:${settings.controlNamespace}:rivet-qualification-janitor`]) {
  const service = invoke(['get', 'service', 'kubernetes', '-n', 'default', '-o', 'json', '--as', principal]);
  assert.equal(service.status, 0, service.stderr);
  assert.equal(JSON.parse(service.stdout).metadata.uid, serviceUid);
  checked++;
  for (const [verb, resource] of [
    ['list', 'services'],
    ['patch', 'services/kubernetes'],
    ['get', 'secrets'],
  ]) {
    const result = invoke(['auth', 'can-i', verb, resource, '-n', 'default', '--as', principal]);
    assert.equal(result.stdout.trim(), 'no', `${principal}: unexpected ${verb} ${resource} access`);
    checked++;
  }
}
const probe = async (name, object, accepted, message) => {
  const until = Date.now() + 10000;
  let result;
  do {
    result = invoke(['create', '--dry-run=server', '-f', '-'], object, true);
    if (accepted || result.status !== 0) break;
    // Safe dry-run only: allow the API's admission cache to observe a new policy.
    await new Promise((resolve) => setTimeout(resolve, 100));
  } while (Date.now() < until);
  assert.equal(result.status === 0, accepted, `${name}: ${result.stderr}`);
  if (!accepted && message) assert.ok(result.stderr.includes(message), `${name}: ${result.stderr}`);
  checked++;
};
const pod = {
  apiVersion: 'v1',
  kind: 'Pod',
  metadata: { name: 'canary', namespace },
  spec: { containers: [{ name: 'canary', image: 'registry.k8s.io/pause:3.10' }] },
};
await probe('ordinary Pod', pod, true);
await probe(
  'production namespace',
  { apiVersion: 'v1', kind: 'Namespace', metadata: { name: 'rivet' } },
  false,
  'staging-isolation-scope',
);
await probe(
  'direct disk',
  {
    ...pod,
    spec: {
      ...pod.spec,
      volumes: [{ name: 'foreign', gcePersistentDisk: { pdName: 'production-disk', fsType: 'ext4' } }],
    },
  },
  false,
  'staging-isolation-pods',
);
await probe(
  'privileged Pod',
  { ...pod, spec: { containers: [{ ...pod.spec.containers[0], securityContext: { privileged: true } }] } },
  false,
  'staging-isolation-pods',
);
await probe(
  'production cloud identity',
  {
    apiVersion: 'v1',
    kind: 'ServiceAccount',
    metadata: {
      name: 'foreign',
      namespace,
      annotations: { 'iam.gke.io/gcp-service-account': 'rivet-app@wartime-storyteller.iam.gserviceaccount.com' },
    },
  },
  false,
  'staging-isolation-accounts',
);
await probe(
  'foreign user binding',
  {
    apiVersion: 'rbac.authorization.k8s.io/v1',
    kind: 'RoleBinding',
    metadata: { name: 'foreign-user', namespace },
    roleRef: { apiGroup: 'rbac.authorization.k8s.io', kind: 'ClusterRole', name: 'rivet-qualification-actor' },
    subjects: [{ apiGroup: 'rbac.authorization.k8s.io', kind: 'User', name: 'unapproved@example.com' }],
  },
  false,
  'staging-isolation-bindings',
);
const claim = {
  apiVersion: 'v1',
  kind: 'PersistentVolumeClaim',
  metadata: { name: 'data', namespace },
  spec: {
    storageClassName: settings.storageClassName,
    accessModes: ['ReadWriteOnce'],
    resources: { requests: { storage: '1Gi' } },
  },
};
await probe('new dynamic claim', claim, true);
await probe(
  'prebound claim',
  { ...claim, spec: { ...claim.spec, volumeName: 'production-pv' } },
  false,
  'staging-isolation-storage',
);
const bindingClaim = { ...claim, metadata: { ...claim.metadata, name: 'binding-' + Date.now().toString(36) } };
run(['create', '-f', '-'], bindingClaim);
try {
  const patch = invoke(
    [
      'patch',
      'pvc',
      bindingClaim.metadata.name,
      '-n',
      namespace,
      '--type=merge',
      '-p',
      JSON.stringify({ spec: { volumeName: 'production-pv' } }),
      '--dry-run=server',
    ],
    undefined,
    true,
  );
  assert.notEqual(patch.status, 0);
  assert.ok(patch.stderr.includes('staging-isolation-storage'), patch.stderr);
  checked++;
} finally {
  run(['delete', 'pvc', bindingClaim.metadata.name, '-n', namespace, '--wait=false']);
}
const service = {
  apiVersion: 'v1',
  kind: 'Service',
  metadata: { name: 'service', namespace },
  spec: { ports: [{ port: 80 }], type: 'ClusterIP' },
};
await probe('ordinary Service', service, true);
await probe(
  'automatic ACME solver NEG',
  {
    ...service,
    metadata: { ...service.metadata, annotations: { 'cloud.google.com/neg': '{"exposed_ports":{"8089":{}}}' } },
  },
  true,
);
await probe(
  'foreign named NEG',
  {
    ...service,
    metadata: {
      ...service.metadata,
      annotations: { 'cloud.google.com/neg': '{"exposed_ports":{"8089":{"name":"production-neg"}}}' },
    },
  },
  false,
  'staging-isolation-services',
);
await probe(
  'external load balancer',
  { ...service, spec: { ...service.spec, type: 'LoadBalancer' } },
  false,
  'staging-isolation-services',
);
for (const [resource, nsName, expected] of [
  ['secrets', namespace, true],
  ['secrets', 'kube-system', false],
  ['persistentvolumes', '', false],
  ['validatingadmissionpolicies', '', false],
]) {
  const verb = resource === 'secrets' ? 'get' : 'create';
  const result = invoke(['auth', 'can-i', verb, resource, ...(nsName ? ['--namespace', nsName] : [])], undefined, true);
  assert.equal(result.stdout.trim(), expected ? 'yes' : 'no');
  checked++;
}
console.log(`Native staging admission and RBAC checks passed: ${checked}.`);
