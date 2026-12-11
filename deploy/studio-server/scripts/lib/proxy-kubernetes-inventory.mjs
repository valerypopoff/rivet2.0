import assert from 'node:assert/strict';

// Only the collections used by proxy continuity. Transport, pagination and
// command ownership stay with the existing kubectl runner.
const collections = {
  Service: ['services', 'v1', true],
  NetworkPolicy: ['networkpolicies.networking.k8s.io', 'networking.k8s.io/v1', true],
  Pod: ['pods', 'v1', true],
  ReplicaSet: ['replicasets.apps', 'apps/v1', true],
  Node: ['nodes', 'v1', false],
  HTTPRoute: ['httproutes.gateway.networking.k8s.io', 'gateway.networking.k8s.io/v1', true],
};

function descriptor(kind, namespace) {
  assert.ok(Object.hasOwn(collections, kind), 'Unsupported proxy inventory kind');
  const [resource, apiVersion, namespaced] = collections[kind];
  if (namespaced)
    assert.match(namespace ?? '', /^[a-z0-9](?:[-a-z0-9]*[a-z0-9])?$/, 'Missing proxy inventory namespace');
  else assert.equal(namespace, undefined, 'Cluster inventory cannot have a namespace');
  return { resource, apiVersion, namespaced };
}

export function proxyInventoryItems(value, kind, { namespace } = {}) {
  const { apiVersion, namespaced } = descriptor(kind, namespace);
  const label = `Proxy ${kind} inventory`;
  const generic = value?.kind === 'List' && value.apiVersion === 'v1';
  const typed = value?.kind === `${kind}List` && value.apiVersion === apiVersion;
  assert.ok(
    generic || typed,
    `${label}: unsupported collection envelope (expected v1/List or ${apiVersion}/${kind}List; got ${String(value?.apiVersion).slice(0, 64)}/${String(value?.kind).slice(0, 64)})`,
  );
  assert.ok(Array.isArray(value.items), `${label}: missing items`);
  assert.ok(
    value.metadata === undefined ||
      (value.metadata && typeof value.metadata === 'object' && !Array.isArray(value.metadata)),
    `${label}: malformed collection metadata`,
  );
  assert.ok(
    value.metadata?.continue === undefined || value.metadata.continue === '',
    `${label}: incomplete pagination`,
  );
  assert.ok(
    value.metadata?.remainingItemCount === undefined || value.metadata.remainingItemCount === 0,
    `${label}: remaining items`,
  );
  const names = new Set(),
    uids = new Set();
  for (const item of value.items) {
    assert.ok(
      item && typeof item === 'object' && !Array.isArray(item) && !Object.hasOwn(item, 'items'),
      `${label}: malformed item`,
    );
    assert.ok(item.kind === kind || (typed && item.kind === undefined), `${label}: unexpected item kind`);
    assert.ok(
      item.apiVersion === apiVersion || (typed && item.apiVersion === undefined),
      `${label}: unexpected item API version`,
    );
    const meta = item.metadata;
    assert.ok(
      typeof meta?.name === 'string' && meta.name && typeof meta.uid === 'string' && meta.uid,
      `${label}: missing item identity`,
    );
    assert.equal(meta.namespace, namespaced ? namespace : undefined, `${label}: unexpected item namespace`);
    assert.ok(!names.has(meta.name) && !uids.has(meta.uid), `${label}: duplicate item identity`);
    names.add(meta.name);
    uids.add(meta.uid);
  }
  // Preserve objects, including deletion timestamps. The caller decides which
  // live or retiring resources are admissible for its operation.
  return value.items;
}

export async function readProxyInventory(kube, kind, { namespace, selector } = {}) {
  const { resource, namespaced } = descriptor(kind, namespace);
  if (selector !== undefined)
    assert.ok(
      typeof selector === 'string' && selector && !/[\r\n\0]/.test(selector),
      'Invalid proxy inventory selector',
    );
  const args = [
    ...(namespaced ? ['--namespace', namespace] : []),
    'get',
    resource,
    ...(selector === undefined ? [] : ['-l', selector]),
    '-o',
    'json',
  ];
  const { stdout } = await kube(args);
  return proxyInventoryItems(JSON.parse(stdout), kind, { namespace });
}
