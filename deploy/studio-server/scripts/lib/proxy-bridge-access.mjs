import assert from 'node:assert/strict';
import { readConcurrently } from './read-concurrently.mjs';

const identityKeys = ['app.kubernetes.io/name', 'app.kubernetes.io/instance', 'app.kubernetes.io/component'];
const upstreams = ['API', 'WEB', 'EXECUTION', 'EXECUTOR'];
const clone = structuredClone;

/** Execution readiness alone cannot establish control-plane or web access. */
export async function probeProxyApplicationPaths({ origin, headers, fetchImpl = fetch, signal }) {
  const serving = await readConcurrently(
    ['/readyz', '/api/config', '/'].map((pathname) => async () => {
      const response = await fetchImpl(new URL(pathname, origin), {
        method: 'GET',
        redirect: 'error',
        headers,
        signal,
      });
      try {
        assert.equal(response.status, 200, `Proxy application path failed: ${pathname}`);
        if (pathname === '/api/config') {
          const bytes = await response.arrayBuffer();
          assert.ok(bytes.byteLength <= 65536, 'Proxy API configuration response exceeds its bound');
          const config = JSON.parse(Buffer.from(bytes).toString());
          assert.equal(config.hostedMode, true, 'Proxy did not reach the hosted API');
          assert.equal(config.apiBaseUrl, '/api');
        }
        return response.headers.get('X-Rivet-Continuity-Serving');
      } finally {
        try {
          await response.body?.cancel();
        } catch {
          /* Already consumed bodies need no further cleanup. */
        }
      }
    }),
  );
  assert.ok(
    serving.every((value) => value === serving[0]),
    'Proxy paths reached different serving pools',
  );
  return ['bridge', 'normal'].includes(serving[0]) ? serving[0] : undefined;
}

// Only known labels may establish that every selected destination was already
// ingress-isolated. Unknown extra Pod labels cannot justify creating a policy.
function guaranteedSelector(selector, labels) {
  for (const [key, value] of Object.entries(selector.matchLabels ?? {})) if (labels[key] !== value) return false;
  for (const expression of selector.matchExpressions ?? []) {
    const value = labels[expression.key];
    if (value === undefined) return false;
    if (expression.operator === 'In' && !expression.values?.includes(value)) return false;
    if (expression.operator === 'NotIn' && expression.values?.includes(value)) return false;
    if (!['In', 'NotIn', 'Exists'].includes(expression.operator)) return false;
  }
  return true;
}
const ingressPolicy = (policy) => (policy.spec.policyTypes ?? ['Ingress']).includes('Ingress');
function possiblySelected(selector, labels) {
  for (const [key, value] of Object.entries(selector.matchLabels ?? {}))
    if (labels[key] !== undefined && labels[key] !== value) return false;
  for (const expression of selector.matchExpressions ?? []) {
    const value = labels[expression.key];
    if (value === undefined) continue;
    if (expression.operator === 'In' && !expression.values?.includes(value)) return false;
    if (expression.operator === 'NotIn' && expression.values?.includes(value)) return false;
    if (expression.operator === 'DoesNotExist') return false;
  }
  return true;
}

/** Derive permission from the proxy's actual four upstreams. Creating an
 * ingress policy for a previously open destination would isolate it, so only
 * already-isolated roles receive an additive, operation-owned permission. */
export function planProxyBridgeAccess({ bridge, baseline, namespace, release, services, policies }) {
  const env = Object.fromEntries(
    baseline.deployment.spec.template.spec.containers
      .find((c) => c.name === 'proxy')
      .env?.filter((e) => e.value !== undefined)
      .map((e) => [e.name, e.value]) ?? [],
  );
  const basisPolicies = new Map(),
    basisServices = new Map(),
    destinations = new Map();
  for (const role of upstreams) {
    const host = env[`RIVET_${role}_UPSTREAM_HOST`];
    const port = Number(env[`RIVET_${role}_UPSTREAM_PORT`]);
    assert.equal(typeof host, 'string', `Missing ${role} proxy upstream`);
    assert.ok(Number.isInteger(port) && port > 0 && port <= 65535, 'Invalid proxy upstream port');
    const parts = host.split('.');
    assert.ok(parts.length >= 4 && parts[1] === namespace && parts[2] === 'svc', 'Proxy upstream leaves its namespace');
    const selected = services.filter((s) => s.metadata.name === parts[0] && s.metadata.namespace === namespace);
    assert.equal(selected.length, 1, 'Proxy upstream Service is missing or ambiguous');
    const service = selected[0];
    assert.ok(service.metadata.uid && !service.metadata.deletionTimestamp, 'Proxy upstream Service is unavailable');
    const labels = Object.fromEntries(identityKeys.map((key) => [key, service.spec.selector?.[key]]));
    assert.ok(
      identityKeys.every((key) => typeof labels[key] === 'string' && labels[key]),
      'Upstream role identity is incomplete',
    );
    assert.equal(labels['app.kubernetes.io/instance'], release, 'Upstream belongs to another release');
    assert.equal(
      labels['app.kubernetes.io/name'],
      baseline.deployment.spec.template.metadata.labels['app.kubernetes.io/name'],
    );
    const ports = service.spec.ports.filter((p) => p.port === port && (p.protocol ?? 'TCP') === 'TCP');
    assert.equal(ports.length, 1, 'Proxy upstream port is missing or ambiguous');
    const targetPort = ports[0].targetPort ?? ports[0].port;
    assert.ok(
      (Number.isInteger(targetPort) && targetPort > 0 && targetPort <= 65535) ||
        (typeof targetPort === 'string' && /^[a-z][a-z0-9-]{0,14}$/.test(targetPort)),
      'Invalid upstream target port',
    );
    const isolating = policies.filter((p) => ingressPolicy(p) && guaranteedSelector(p.spec.podSelector, labels));
    assert.ok(
      isolating.length || !policies.some((p) => ingressPolicy(p) && possiblySelected(p.spec.podSelector, labels)),
      'Upstream has partial or unknown ingress isolation; inspect its Pod labels before creating bridge permissions',
    );
    if (!isolating.length) continue;
    for (const policy of isolating) {
      assert.ok(
        policy.metadata.uid && !policy.metadata.deletionTimestamp && policy.metadata.namespace === namespace,
        'Ingress-isolation policy is unavailable',
      );
      basisPolicies.set(policy.metadata.uid, clone(policy));
    }
    basisServices.set(service.metadata.uid, {
      kind: 'Service',
      name: service.metadata.name,
      namespace,
      uid: service.metadata.uid,
      ports: clone(service.spec.ports),
      selectorLabels: labels,
    });
    const key = JSON.stringify(identityKeys.map((k) => labels[k]));
    const destination = destinations.get(key) ?? { labels, ports: new Set() };
    destination.ports.add(targetPort);
    destinations.set(key, destination);
  }
  const source = bridge.entries.find((e) => e.desired.kind === 'Deployment').desired.spec.template.metadata.labels;
  const sourceLabels = Object.fromEntries(
    [...identityKeys, 'rivet.dev/continuity-operation'].map((key) => [key, source[key]]),
  );
  assert.ok(Object.values(sourceLabels).every((v) => typeof v === 'string' && v));
  assert.equal(sourceLabels['app.kubernetes.io/instance'], bridge.name);
  assert.equal(sourceLabels['app.kubernetes.io/component'], 'proxy-bridge');
  const metadata = bridge.entries[0].desired.metadata;
  assert.equal(metadata.namespace, namespace);
  assert.equal(
    sourceLabels['rivet.dev/continuity-operation'],
    metadata.annotations?.['rivet.dev/continuity-operation'],
  );
  assert.equal(sourceLabels['rivet.dev/continuity-operation'], metadata.labels?.['rivet.dev/continuity-operation']);
  return {
    policies: [...destinations.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([, target], index) => ({
        apiVersion: 'networking.k8s.io/v1',
        kind: 'NetworkPolicy',
        metadata: { ...clone(metadata), name: `${bridge.name}-access-${index}` },
        spec: {
          podSelector: { matchLabels: target.labels },
          policyTypes: ['Ingress'],
          ingress: [
            {
              from: [{ podSelector: { matchLabels: sourceLabels } }],
              ports: [...target.ports]
                .sort((a, b) => String(a).localeCompare(String(b)))
                .map((port) => ({ port, protocol: 'TCP' })),
            },
          ],
        },
      })),
    basis: { policies: [...basisPolicies.values()], services: [...basisServices.values()] },
  };
}
