import test from 'node:test';
import assert from 'node:assert/strict';
import { planProxyBridgeAccess, probeProxyApplicationPaths } from './lib/proxy-bridge-access.mjs';

export function bridgeAccessFixture() {
  const identity = { 'app.kubernetes.io/name': 'rivet', 'app.kubernetes.io/instance': 'rivet' };
  const token = '00000000-0000-4000-8000-000000000001';
  const source = {
    ...identity,
    'app.kubernetes.io/instance': 'rivet-pc-test',
    'app.kubernetes.io/component': 'proxy-bridge',
    'rivet.dev/continuity-operation': token,
  };
  const env = [],
    services = [];
  for (const [role, component, targetPort] of [
    ['API', 'backend', 'api-http'],
    ['WEB', 'web', 'web-http'],
    ['EXECUTION', 'execution', 'execution-http'],
    ['EXECUTOR', 'backend', 'executor-http'],
  ]) {
    env.push(
      { name: `RIVET_${role}_UPSTREAM_HOST`, value: `${role.toLowerCase()}.fixture.svc.cluster.local` },
      { name: `RIVET_${role}_UPSTREAM_PORT`, value: '80' },
    );
    services.push({
      kind: 'Service',
      metadata: { name: role.toLowerCase(), namespace: 'fixture', uid: role },
      spec: { selector: { ...identity, 'app.kubernetes.io/component': component }, ports: [{ port: 80, targetPort }] },
    });
  }
  const policy = {
    kind: 'NetworkPolicy',
    metadata: { name: 'private-control-web', namespace: 'fixture', uid: 'policy-uid' },
    spec: {
      podSelector: {
        matchLabels: identity,
        matchExpressions: [{ key: 'app.kubernetes.io/component', operator: 'In', values: ['backend', 'web'] }],
      },
      policyTypes: ['Ingress'],
      ingress: [{ from: [{ podSelector: { matchLabels: identity } }] }],
    },
  };
  return {
    namespace: 'fixture',
    release: 'rivet',
    services,
    policies: [policy],
    baseline: {
      deployment: {
        spec: { template: { metadata: { labels: identity }, spec: { containers: [{ name: 'proxy', env }] } } },
      },
    },
    bridge: {
      name: 'rivet-pc-test',
      entries: [
        {
          desired: {
            kind: 'Service',
            metadata: {
              name: 'rivet-pc-test',
              namespace: 'fixture',
              labels: source,
              annotations: { 'rivet.dev/continuity-operation': token },
            },
          },
        },
        { desired: { kind: 'Deployment', spec: { template: { metadata: { labels: source } } } } },
      ],
    },
  };
}

test('bridge access is limited to its exact token and necessary ports on already-isolated roles', () => {
  const f = bridgeAccessFixture(),
    result = planProxyBridgeAccess(f);
  assert.equal(result.policies.length, 2);
  assert.equal(result.basis.policies.length, 1);
  assert.equal(result.basis.services.length, 3);
  for (const policy of result.policies) {
    assert.equal(policy.metadata.namespace, 'fixture');
    assert.deepEqual(policy.spec.policyTypes, ['Ingress']);
    assert.deepEqual(policy.spec.ingress[0].from, [
      { podSelector: { matchLabels: f.bridge.entries[1].desired.spec.template.metadata.labels } },
    ]);
    assert.equal(policy.spec.podSelector.matchLabels['app.kubernetes.io/instance'], 'rivet');
  }
  const backend = result.policies.find(
    (p) => p.spec.podSelector.matchLabels['app.kubernetes.io/component'] === 'backend',
  );
  assert.deepEqual(backend.spec.ingress[0].ports, [
    { port: 'api-http', protocol: 'TCP' },
    { port: 'executor-http', protocol: 'TCP' },
  ]);
  assert.equal(
    result.policies.some((p) => p.spec.podSelector.matchLabels['app.kubernetes.io/component'] === 'execution'),
    false,
  );
});

test('open destinations are not accidentally isolated by a new ingress policy', () => {
  for (const variant of ['none', 'egress-only', 'different-instance']) {
    const f = bridgeAccessFixture();
    if (variant === 'none') f.policies = [];
    if (variant === 'egress-only') f.policies[0].spec.policyTypes = ['Egress'];
    if (variant === 'different-instance')
      f.policies[0].spec.podSelector.matchLabels['app.kubernetes.io/instance'] = 'other';
    assert.deepEqual(planProxyBridgeAccess(f).policies, []);
  }
});

test('partially isolated roles fail closed instead of accidentally isolating open replicas', () => {
  const f = bridgeAccessFixture();
  f.policies[0].spec.podSelector.matchLabels.tenant = 'unknown';
  assert.throws(() => planProxyBridgeAccess(f), /partial or unknown ingress isolation/);
});

test('foreign upstreams, missing identities, invalid ports and token disagreement fail before resource creation', () => {
  for (const alter of [
    (f) => {
      f.services[0].spec.selector['app.kubernetes.io/instance'] = 'foreign';
    },
    (f) => {
      f.baseline.deployment.spec.template.spec.containers[0].env[0].value = 'api.other.svc.cluster.local';
    },
    (f) => {
      f.services[0].spec.ports[0].targetPort = 0;
    },
    (f) => {
      delete f.policies[0].metadata.uid;
    },
    (f) => {
      f.bridge.entries[0].desired.metadata.annotations['rivet.dev/continuity-operation'] = 'foreign';
    },
  ]) {
    const f = bridgeAccessFixture();
    alter(f);
    assert.throws(() => planProxyBridgeAccess(f));
  }
});

test('healthy execution readiness cannot hide failed API or web access', async () => {
  for (const failedPath of ['/api/config', '/']) {
    const requests = [];
    await assert.rejects(
      probeProxyApplicationPaths({
        origin: 'https://fixture.example.test',
        headers: {},
        signal: AbortSignal.timeout(1000),
        fetchImpl: async (url) => {
          requests.push(url.pathname);
          return new Response(JSON.stringify({ hostedMode: true, apiBaseUrl: '/api' }), {
            status: url.pathname === failedPath ? 503 : 200,
            headers: { 'X-Rivet-Continuity-Serving': 'bridge' },
          });
        },
      }),
      /Proxy application path failed/,
    );
    assert.ok(requests.includes('/readyz'));
    assert.ok(requests.includes(failedPath));
  }
});

test('all three paths must reach the same pool and real API configuration', async () => {
  for (const variant of ['valid', 'wrong-config', 'mixed-pool']) {
    const result = () =>
      probeProxyApplicationPaths({
        origin: 'https://fixture.example.test',
        headers: {},
        signal: AbortSignal.timeout(1000),
        fetchImpl: async (url) =>
          new Response(
            JSON.stringify({
              hostedMode: variant !== 'wrong-config',
              apiBaseUrl: '/api',
            }),
            {
              headers: {
                'X-Rivet-Continuity-Serving': variant === 'mixed-pool' && url.pathname === '/' ? 'normal' : 'bridge',
              },
            },
          ),
      });
    if (variant === 'valid') assert.equal(await result(), 'bridge');
    else await assert.rejects(result());
  }
});
