import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { parse } from 'yaml';

/** Internal disposable-proof admission, never a production safety certificate. */
export function assertCiKindConfig(contents, binding, { loopbackServer } = {}) {
  assert.equal(binding.protocol, 1);
  assert.equal(binding.cluster, 'rivet-managed-release');
  assert.equal(binding.context, `kind-${binding.cluster}`);
  assert.ok(binding.clusterUid && binding.namespace && binding.controlNamespace);
  assert.match(binding.namespace, /^rivet-staging-ci-[a-f0-9]{12}$/);
  assert.equal(binding.controlNamespace, `${binding.namespace}-owner`);
  assert.equal(binding.nodeUids.length, 4);
  assert.equal(new Set(binding.nodeUids).size, 4);
  assert.ok(binding.nodeUids.every((uid) => typeof uid === 'string' && uid));
  const config = parse(contents);
  assert.equal(config['current-context'], binding.context);
  for (const key of ['clusters', 'contexts', 'users']) assert.equal(config[key]?.length, 1);
  assert.equal(config.contexts[0].name, binding.context);
  assert.equal(config.contexts[0].context.cluster, config.clusters[0].name);
  assert.equal(config.contexts[0].context.user, config.users[0].name);
  const cluster = config.clusters[0].cluster;
  assert.deepEqual(Object.keys(cluster).sort(), ['certificate-authority-data', 'server']);
  assert.deepEqual(Object.keys(config.contexts[0].context).sort(), ['cluster', 'user']);
  if (loopbackServer) assert.match(loopbackServer, /^https:\/\/127\.0\.0\.1:[1-9][0-9]*\/?$/);
  assert.equal(cluster.server, loopbackServer ?? `https://${binding.cluster}-control-plane:6443`);
  assert.ok(cluster['certificate-authority-data'] && !cluster['insecure-skip-tls-verify']);
  assert.equal(binding.ca, cluster['certificate-authority-data']);
  const user = config.users[0].user;
  assert.deepEqual(Object.keys(user).sort(), ['client-certificate-data', 'client-key-data']);
  assert.ok(user['client-certificate-data'] && user['client-key-data']);
  return config;
}

export async function assertCiKindOwner(binding, get) {
  assert.equal((await get('/api/v1/namespaces/kube-system'))?.metadata.uid, binding.clusterUid);
  const nodes = await get('/api/v1/nodes');
  assert.equal(nodes?.kind, 'NodeList');
  assert.ok(!nodes.metadata?.continue);
  assert.equal(nodes.items.length, 4);
  assert.deepEqual(nodes.items.map((n) => n.metadata.uid).sort(), [...binding.nodeUids].sort());
  assert.ok(nodes.items.every((n) => n.metadata.name.startsWith(`${binding.cluster}-`)));
  const workers = nodes.items.filter((n) => !('node-role.kubernetes.io/control-plane' in (n.metadata.labels ?? {})));
  assert.equal(workers.length, 3, 'The compact fixture needs its three owned worker nodes');
  const domains = workers.map((n) => n.metadata.labels?.['topology.kubernetes.io/zone']);
  assert.ok(
    domains.every((value) => /^rivet-ci-zone-[abc]$/.test(value ?? '')) && new Set(domains).size >= 2,
    'The compact fixture requires labeled topology domains before installing the chart',
  );
}

/** Install real resource metrics only inside the independently owned Kind
 * fixture. Kind's self-signed kubelet certificate exception is in this local
 * manifest, never in the application chart or a hosted-cluster operation. */
export async function installCiKindMetrics(gate, wait) {
  await gate.assertProofContext();
  const nodes = JSON.parse((await gate.kubectl(['get', 'nodes', '-o', 'json'], { capture: true })).stdout);
  assert.deepEqual(nodes.items.map((n) => n.metadata.uid).sort(), [...gate.binding.nodeUids].sort());
  const names = new Set(nodes.items.map((n) => n.metadata.name));
  await gate.kubectl(['create', '-f', '-'], {
    capture: true,
    input: await readFile(new URL('../kind-metrics-server.yaml', import.meta.url), 'utf8'),
  });
  await gate.kubectl(['-n', 'kube-system', 'rollout', 'status', 'deployment/metrics-server', '--timeout=180s']);
  await gate.kubectl(['wait', '--for=condition=Available', 'apiservice/v1beta1.metrics.k8s.io', '--timeout=60s']);
  await wait('fresh metrics from every owned Kind node', async () => {
    const metrics = JSON.parse(
      (await gate.kubectl(['get', '--raw', '/apis/metrics.k8s.io/v1beta1/nodes'], { capture: true })).stdout,
    );
    assert.equal(metrics.kind, 'NodeMetricsList');
    assert.ok(Array.isArray(metrics.items) && !metrics.metadata?.continue);
    assert.ok(
      metrics.items.every((m) => names.has(m.metadata?.name)),
      'Metrics contain a foreign Kind node',
    );
    const now = Date.now();
    return (
      new Set(metrics.items.map((m) => m.metadata.name)).size === names.size &&
      metrics.items.every((m) => {
        const at = Date.parse(m.timestamp);
        return at <= now + 5000 && now - at <= 60000 && m.usage?.cpu && m.usage?.memory;
      })
    );
  });
}
