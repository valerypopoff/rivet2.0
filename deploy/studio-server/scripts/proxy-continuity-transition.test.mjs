import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { ResourceVersionConflict } from './lib/guarded-kubernetes-patch.mjs';
import {
  buildProxyBridge,
  createProxyContinuityTransition,
  proxyContinuitySettled,
} from './lib/proxy-continuity-transition.mjs';
import { createComputeBackendObserver, createKubernetesProxyContinuity } from './lib/proxy-continuity-kubernetes.mjs';
import { proxyInventoryItems, readProxyInventory } from './lib/proxy-kubernetes-inventory.mjs';
import { assertContinuityAcceptance } from './lib/request-continuity.mjs';
import { withManagedGateSignal } from './lib/managed-gate-command.mjs';
import {
  assertGkeProxyBackendHealth,
  hasReadyGkeNegGate,
  assertGkeProxyServingFloor,
  ProxyPoolNotReady,
} from './lib/gke-proxy-health.mjs';

const profile = {
  protocol: 1,
  maxProtectedRequestSeconds: 300,
  backendServiceDrainSeconds: 600,
  propagationSeconds: 60,
  proxyPreStopDelaySeconds: 660,
  proxyTerminationGracePeriodSeconds: 900,
};
const config = {
  profile,
  network: {
    routeName: 'route',
    backendPolicyName: 'policy',
    gatewayName: 'gateway',
    gcpProject: 'fixture-project',
    gcpRegion: 'europe-central2',
  },
  release: 'rivet',
  namespace: 'fixture',
  proxyName: 'rivet-proxy',
  proxyImage: `proxy@sha256:${'b'.repeat(64)}`,
  hpaSpec: {
    scaleTargetRef: { kind: 'Deployment', name: 'rivet-proxy' },
    minReplicas: 2,
    maxReplicas: 4,
    behavior: { scaleDown: { selectPolicy: 'Max' } },
  },
};
const object = (kind, name, spec) => ({
  apiVersion:
    {
      Deployment: 'apps/v1',
      NetworkPolicy: 'networking.k8s.io/v1',
      HTTPRoute: 'gateway.networking.k8s.io/v1',
      Gateway: 'gateway.networking.k8s.io/v1',
      GCPBackendPolicy: 'networking.gke.io/v1',
      HealthCheckPolicy: 'networking.gke.io/v1',
      HorizontalPodAutoscaler: 'autoscaling/v2',
      PodDisruptionBudget: 'policy/v1',
    }[kind] ?? 'v1',
  kind,
  metadata: { name, namespace: 'fixture', uid: `uid-${name}`, resourceVersion: '1' },
  spec,
});

test('proxy inventories accept typed API and generic kubectl lists without rewriting resources', () => {
  for (const [kind, apiVersion] of [
    ['Service', 'v1'],
    ['NetworkPolicy', 'networking.k8s.io/v1'],
    ['Pod', 'v1'],
    ['ReplicaSet', 'apps/v1'],
    ['Node', 'v1'],
    ['HTTPRoute', 'gateway.networking.k8s.io/v1'],
  ]) {
    const scope = kind === 'Node' ? {} : { namespace: 'fixture' };
    const item = { kind, apiVersion, metadata: { name: 'member', uid: 'uid', ...scope } };
    for (const envelope of [
      { kind: 'List', apiVersion: 'v1' },
      { kind: `${kind}List`, apiVersion },
    ]) {
      const items = [item];
      assert.equal(proxyInventoryItems({ ...envelope, metadata: { continue: '' }, items }, kind, scope), items);
      assert.deepEqual(proxyInventoryItems({ ...envelope, items: [] }, kind, scope), []);
    }
    const untyped = { metadata: item.metadata };
    assert.equal(proxyInventoryItems({ kind: `${kind}List`, apiVersion, items: [untyped] }, kind, scope)[0], untyped);
  }
  const pod = {
    apiVersion: 'v1',
    kind: 'Pod',
    metadata: { name: 'retiring', uid: 'retiring', namespace: 'fixture', deletionTimestamp: '2026-01-01T00:00:00Z' },
  };
  assert.equal(
    proxyInventoryItems({ apiVersion: 'v1', kind: 'List', items: [pod] }, 'Pod', { namespace: 'fixture' })[0],
    pod,
  );
});

test('proxy inventories reject malformed, foreign and incomplete observations', () => {
  const valid = {
    apiVersion: 'v1',
    kind: 'List',
    metadata: {},
    items: [{ apiVersion: 'v1', kind: 'Service', metadata: { name: 'service', uid: 'uid', namespace: 'fixture' } }],
  };
  assert.equal(proxyInventoryItems(valid, 'Service', { namespace: 'fixture' }).length, 1);
  const faults = [
    [
      (x) => {
        x.kind = 'PodList';
      },
      /collection envelope/,
    ],
    [
      (x) => {
        x.apiVersion = 'wrong/v1';
      },
      /expected v1\/List or v1\/ServiceList; got wrong\/v1\/List/,
    ],
    [
      (x) => {
        delete x.items;
      },
      /missing items/,
    ],
    [
      (x) => {
        x.items = {};
      },
      /missing items/,
    ],
    [
      (x) => {
        x.metadata = [];
      },
      /malformed collection metadata/,
    ],
    ...['next', 0, false, null].map((value) => [
      (x) => {
        x.metadata.continue = value;
      },
      /incomplete pagination/,
    ]),
    [
      (x) => {
        x.metadata.remainingItemCount = 1;
      },
      /remaining items/,
    ],
    [
      (x) => {
        delete x.items[0].kind;
      },
      /item kind/,
    ],
    [
      (x) => {
        delete x.items[0].apiVersion;
      },
      /item API version/,
    ],
    [
      (x) => {
        x.items[0].kind = 'Pod';
      },
      /item kind/,
    ],
    [
      (x) => {
        x.items[0].apiVersion = 'apps/v1';
      },
      /item API version/,
    ],
    [
      (x) => {
        x.items[0].metadata.namespace = 'foreign';
      },
      /item namespace/,
    ],
    [
      (x) => {
        delete x.items[0].metadata.uid;
      },
      /item identity/,
    ],
    [
      (x) => {
        delete x.items[0].metadata.name;
      },
      /item identity/,
    ],
    [
      (x) => {
        x.items.push(structuredClone(x.items[0]));
      },
      /duplicate item identity/,
    ],
    [
      (x) => {
        x.items.push({ ...structuredClone(x.items[0]), metadata: { ...x.items[0].metadata, name: 'other' } });
      },
      /duplicate item identity/,
    ],
    [
      (x) => {
        x.items[0].items = [];
      },
      /malformed item/,
    ],
    [
      (x) => {
        x.items = [null];
      },
      /malformed item/,
    ],
  ];
  for (const [change, message] of faults) {
    const input = structuredClone(valid);
    change(input);
    assert.throws(() => proxyInventoryItems(input, 'Service', { namespace: 'fixture' }), message);
  }
});

test('proxy inventory requests are scoped and preserve command failures', async () => {
  const commands = [];
  const kube = async (args) => {
    commands.push(args);
    return { stdout: JSON.stringify({ apiVersion: 'v1', kind: 'List', items: [] }) };
  };
  await readProxyInventory(kube, 'Pod', { namespace: 'fixture', selector: 'app=owned' });
  await readProxyInventory(kube, 'Node');
  assert.deepEqual(commands, [
    ['--namespace', 'fixture', 'get', 'pods', '-l', 'app=owned', '-o', 'json'],
    ['get', 'nodes', '-o', 'json'],
  ]);
  for (const [kind, options] of [
    ['__proto__', {}],
    ['Service', {}],
    ['Node', { namespace: 'foreign' }],
    ['Pod', { namespace: 'fixture', selector: 'bad\nselector' }],
  ])
    await assert.rejects(readProxyInventory(() => assert.fail('Invalid request reached transport'), kind, options));
  const original = new Error('kubectl failed');
  await assert.rejects(
    readProxyInventory(
      async () => {
        throw original;
      },
      'Service',
      { namespace: 'fixture' },
    ),
    (error) => error === original,
  );
});
function admitRouteDefaults(resource) {
  if (resource.kind === 'HTTPRoute')
    for (const rule of resource.spec.rules)
      for (const backend of rule.backendRefs ?? []) {
        backend.group ??= '';
        backend.kind ??= 'Service';
        backend.weight ??= 1;
      }
  return resource;
}
function fixture() {
  const route = admitRouteDefaults(
    object('HTTPRoute', 'route', {
      parentRefs: [{ name: 'gateway' }],
      hostnames: ['fixture.example.test'],
      rules: [
        {
          matches: [{ path: { type: 'PathPrefix', value: '/' } }],
          backendRefs: [{ name: 'rivet-proxy', port: 80 }],
        },
      ],
    }),
  );
  const policy = object('GCPBackendPolicy', 'policy', {
    default: { timeoutSec: 3600, connectionDraining: { drainingTimeoutSec: 60 } },
    targetRef: { group: '', kind: 'Service', name: 'rivet-proxy' },
  });
  const template = {
    metadata: { labels: { 'app.kubernetes.io/instance': 'rivet', 'app.kubernetes.io/component': 'proxy' } },
    spec: {
      terminationGracePeriodSeconds: 270,
      containers: [
        {
          name: 'proxy',
          image: `proxy@sha256:${'a'.repeat(64)}`,
          ports: [{ name: 'http', containerPort: 8080 }],
          lifecycle: { preStop: { exec: { command: ['/bin/sh', '-c', 'sleep 120'] } } },
        },
      ],
    },
  };
  const deployment = object('Deployment', 'rivet-proxy', {
    replicas: 2,
    selector: { matchLabels: template.metadata.labels },
    template,
  });
  const service = object('Service', 'rivet-proxy', {
    selector: template.metadata.labels,
    ports: [{ port: 80, targetPort: 'http' }],
  });
  const gateway = object('Gateway', 'gateway', { gatewayClassName: 'gke-l7-regional-external-managed' });
  const hpa = object('HorizontalPodAutoscaler', 'rivet-proxy', config.hpaSpec);
  const baseline = {
    namespaceUid: 'ns-uid',
    route,
    policy,
    deployment,
    service,
    gateway,
    hpa,
    proxyPods: [template, template],
    backendServiceDrainSeconds: 60,
  };
  const key = (r) => `${r.kind}/${r.name ?? r.metadata.name}`;
  const live = new Map([route, policy, deployment, service, gateway, hpa].map((r) => [key(r), structuredClone(r)]));
  let clock = 0;
  const events = [];
  const operation = {
    record: { token: '00000000-0000-4000-8000-000000000001' },
    assertLease() {},
    async checkpoint(patch) {
      Object.assign(this.record, structuredClone(patch));
    },
  };
  const io = {
    async bridgeAccess() {
      return { policies: [], basis: { policies: [], services: [] } };
    },
    async namespaceUid() {
      return 'ns-uid';
    },
    async baseline() {
      return structuredClone(baseline);
    },
    async read(r, { optional = false } = {}) {
      const found = live.get(key(r));
      if (!found && !optional) throw Error('NotFound');
      return found && structuredClone(found);
    },
    async admit(r) {
      events.push(['admit', r.kind]);
      return structuredClone(r);
    },
    async create(r) {
      assert.ok(!live.has(key(r)));
      const v = admitRouteDefaults(structuredClone(r));
      v.metadata.uid = `new-${key(r)}`;
      v.metadata.resourceVersion = '1';
      live.set(key(r), v);
      events.push(['create', r.kind]);
    },
    async beforeCreate(r) {
      events.push(['beforeCreate', r.kind]);
    },
    async ready() {},
    async sourceReady() {},
    async normalReady() {
      events.push(['normalReady', clock]);
    },
    async patch(r, spec, annotations) {
      const v = live.get(key(r));
      assert.equal(v.metadata.resourceVersion, r.metadata.resourceVersion);
      v.spec = structuredClone(spec);
      admitRouteDefaults(v);
      v.metadata.annotations = structuredClone(annotations);
      v.metadata.resourceVersion = String(Number(v.metadata.resourceVersion) + 1);
      events.push(['patch', r.kind, clock]);
    },
    async observe({ probe }) {
      const routedTo = probe
        ? 'bridge'
        : live.get('HTTPRoute/route').spec.rules[0].filters?.at(-1).responseHeaderModifier.set[0].value;
      return { healthy: true, routedTo, backendServiceDrainSeconds: 600 };
    },
    async remove(r) {
      events.push(['remove', r.kind, clock]);
      live.delete(key(r));
    },
    async absent(entry) {
      assert.ok(!live.has(key(entry.desired)));
    },
  };
  const transition = () =>
    createProxyContinuityTransition({
      config,
      io,
      timeoutMs: 1200000,
      now: () => clock,
      wait: async () => {
        clock += 60000;
      },
    });
  const restore = async () => {
    const t = transition();
    await t.beforeRestoreAutoscalers(operation);
    const current = await io.read(hpa);
    // Helm restores its declared spec and preserves the operator's annotation.
    await io.patch(current, hpa.spec, current.metadata.annotations);
    await t.afterRestoreAutoscalers(operation);
  };
  return {
    baseline,
    live,
    io,
    operation,
    events,
    transition,
    restore,
    advance: (n) => {
      clock += n;
    },
  };
}

test('provider admission cannot silently shorten bridge lifetime or leave partial bridge resources', async () => {
  const f = fixture();
  f.io.admit = async (desired) => {
    const admitted = structuredClone(desired);
    admitted.spec.template.spec.terminationGracePeriodSeconds = 600;
    return admitted;
  };
  await assert.rejects(f.transition().prepare(f.operation), /Provider admission/);
  assert.equal(f.operation.record.proxyContinuity, undefined);
  assert.equal(f.live.size, 6);
  assert.ok(!f.events.some(([action]) => ['create', 'patch', 'beforeCreate'].includes(action)));
});

test('first transition keeps predecessors through both full drain windows and cleans only its bridge', async () => {
  const f = fixture(),
    t = f.transition();
  const observations = [];
  f.io.onPublicRouteObserved = (target) => {
    const route = f.live.get('HTTPRoute/route');
    assert.equal(route.spec.rules[0].filters.at(-1).responseHeaderModifier.set[0].value, target);
    observations.push(target);
  };
  await t.prepare(f.operation);
  assert.equal(f.operation.record.proxyContinuity.phase, 'bridge-serving');
  assert.equal(proxyContinuitySettled(f.operation.record), false);
  assert.ok(f.events.some((e) => e[0] === 'beforeCreate' && e[1] === 'Deployment'));
  assert.equal(f.events[0][0], 'admit');
  assert.ok(!f.events.some((e) => e[0] === 'remove'));
  assert.equal(f.events.filter((e) => e[0] === 'patch' && e[1] === 'HTTPRoute')[0][2], 60000);
  await assert.rejects(t.finish(f.operation), /HPA must be restored/);
  await f.restore();
  await t.finish(f.operation);
  assert.deepEqual(observations, ['bridge', 'normal'], 'A probe-only route or write intent is not a public handoff');
  assert.ok(proxyContinuitySettled(f.operation.record));
  assert.equal(f.live.size, 6);
  assert.deepEqual(f.live.get('HTTPRoute/route').spec, f.baseline.route.spec);
  assert.deepEqual(f.live.get('GCPBackendPolicy/policy').metadata.annotations, {});
  assert.equal(f.live.get('GCPBackendPolicy/policy').spec.default.connectionDraining.drainingTimeoutSec, 600);
  assert.ok(f.events.find((e) => e[0] === 'remove')[2] >= 780000);
});

test('lost route acknowledgement is observed on recovery without a duplicate patch', async () => {
  const f = fixture(),
    patch = f.io.patch;
  let lost = false;
  f.io.patch = async (...args) => {
    await patch(...args);
    if (args[0].kind === 'HTTPRoute' && !lost) {
      lost = true;
      throw Error('lost response');
    }
  };
  await assert.rejects(f.transition().prepare(f.operation), /lost response/);
  assert.ok(!proxyContinuitySettled(f.operation.record));
  await f.transition().prepare(f.operation);
  assert.equal(f.events.filter((e) => e[0] === 'patch' && e[1] === 'HTTPRoute').length, 1);
  const patch2 = f.io.patch;
  f.io.patch = async (...args) => {
    await patch2(...args);
    if (args[0].kind === 'HTTPRoute' && !args[2]['rivet.dev/continuity-operation']) throw Error('lost restore');
  };
  await assert.rejects(f.restore(), /lost restore/);
  f.io.patch = patch;
  await f.restore();
  await f.transition().finish(f.operation);
  assert.ok(proxyContinuitySettled(f.operation.record));
});

test('recovery observes HPA marker removal without ever resending an uncertain release', async () => {
  for (const committed of [false, true]) {
    const f = fixture(),
      t = f.transition(),
      patch = f.io.patch;
    await t.prepare(f.operation);
    let releases = 0;
    f.io.patch = async (r, spec, annotations) => {
      if (r.kind !== 'HorizontalPodAutoscaler' || annotations['rivet.dev/continuity-operation'])
        return patch(r, spec, annotations);
      releases++;
      if (committed) await patch(r, spec, annotations);
      throw Error('lost marker release reply');
    };
    await assert.rejects(f.restore(), /lost marker release reply/);
    const observe = f.transition().afterRestoreAutoscalers(f.operation);
    if (committed) await observe;
    else await assert.rejects(observe, /release is unconfirmed/);
    assert.equal(!!f.operation.record.proxyContinuity.hpaReleased, committed);
    assert.equal(releases, 1);
  }
});

test('a healthy observation that completes after the handoff deadline cannot authorize a route switch', async () => {
  const f = fixture();
  const observe = f.io.observe;
  let reads = 0;
  f.io.observe = (options) => {
    if (options.probe && ++reads === 2) f.advance(1200000);
    return observe(options);
  };
  await assert.rejects(f.transition().prepare(f.operation), /propagation\/drain was not confirmed/);
  assert.equal(reads, 2);
  assert.ok(!f.operation.record.proxyContinuity.mutations.bridge);
  assert.deepEqual(f.live.get('HTTPRoute/route'), f.baseline.route);
});

test('one route dispatch tolerates a Gateway status update during qualification but rejects an ownership edit', async () => {
  for (const foreign of [false, true]) {
    const f = fixture();
    const checkpoint = f.operation.checkpoint.bind(f.operation);
    let updated = false;
    f.operation.checkpoint = async (patch) => {
      await checkpoint(patch);
      if (patch.proxyContinuity.mutations?.bridge && !updated) {
        updated = true;
        const route = f.live.get('HTTPRoute/route');
        route.status = { parents: [] };
        route.metadata.resourceVersion = String(Number(route.metadata.resourceVersion) + 1);
        route.metadata.managedFields = [{ manager: 'gateway-controller', subresource: 'status' }];
        if (foreign) route.metadata.ownerReferences = [{ uid: 'another-owner' }];
      }
    };
    const pending = f.transition().prepare(f.operation);
    const routePatches = () => f.events.filter(([action, kind]) => action === 'patch' && kind === 'HTTPRoute').length;
    if (foreign) {
      await assert.rejects(pending, /Route changed during qualification/);
      assert.equal(routePatches(), 0);
    } else {
      await pending;
      assert.equal(routePatches(), 1);
      assert.equal(f.operation.record.proxyContinuity.phase, 'bridge-serving');
    }
  }
});

test('the proxy HPA freeze uses the post-checkpoint version only when the captured owner and config still match', async () => {
  for (const change of ['status', 'configuration', 'ownership']) {
    const f = fixture();
    const checkpoint = f.operation.checkpoint.bind(f.operation);
    let updated = false;
    f.operation.checkpoint = async (patch) => {
      await checkpoint(patch);
      if (updated || !patch.proxyContinuity.hpaFreezeIntent) return;
      updated = true;
      const hpa = f.live.get('HorizontalPodAutoscaler/rivet-proxy');
      hpa.metadata.resourceVersion = '2';
      hpa.metadata.managedFields = [{ manager: 'autoscaler', subresource: 'status' }];
      hpa.status = { currentReplicas: 2 };
      if (change === 'configuration') hpa.spec.maxReplicas++;
      if (change === 'ownership') hpa.metadata.ownerReferences = [{ uid: 'another-owner' }];
    };
    const pending = f.transition().prepare(f.operation);
    if (change === 'status') {
      await pending;
      assert.equal(f.operation.record.proxyContinuity.phase, 'bridge-serving');
      assert.equal(
        f.events.filter(([action, kind]) => action === 'patch' && kind === 'HorizontalPodAutoscaler').length,
        1,
      );
    } else {
      await assert.rejects(pending, /Proxy HPA changed/);
      assert.ok(!f.events.some(([action]) => action === 'patch' || action === 'create'));
    }
    assert.ok(updated);
  }
});

test('freeze dispatch reconciles only its owned effect and retries only one status conflict within the deadline', async () => {
  for (const mode of ['status', 'again', 'changed', 'expired', 'lost', 'unknown', 'lookalike']) {
    const f = fixture(),
      patch = f.io.patch,
      hpa = f.live.get('HorizontalPodAutoscaler/rivet-proxy');
    let writes = 0;
    f.io.patch = async (r, spec, annotations) => {
      if (r.kind !== 'HorizontalPodAutoscaler') return patch(r, spec, annotations);
      writes++;
      if (mode === 'lost') {
        await patch(r, spec, annotations);
        throw Error('lost reply');
      }
      if (mode === 'unknown' || mode === 'lookalike') {
        if (mode === 'lookalike') await patch(r, spec, { 'fixture.example/other-operation': 'true' });
        throw Error('unknown reply');
      }
      if (writes === 1 || mode === 'again') {
        hpa.metadata.resourceVersion = String(Number(hpa.metadata.resourceVersion) + 1);
        hpa.status = { currentReplicas: writes };
        if (mode === 'changed') hpa.metadata.ownerReferences = [{ uid: 'foreign' }];
        if (mode === 'expired') f.advance(1200000);
        throw new ResourceVersionConflict('stale');
      }
      return patch(r, spec, annotations);
    };
    const run = () => f.transition().prepare(f.operation);
    if (mode === 'status' || mode === 'lost') {
      await run();
      assert.equal(f.operation.record.proxyContinuity.phase, 'bridge-serving');
      assert.equal(hpa.metadata.annotations['rivet.dev/continuity-operation'], f.operation.record.token);
    } else {
      await assert.rejects(
        run(),
        {
          again: /stale/,
          changed: /ownership changed/,
          expired: /deadline expired/,
          unknown: /unknown reply/,
          lookalike: /unknown reply/,
        }[mode],
      );
      assert.ok(!f.events.some(([action]) => action === 'create'));
      await assert.rejects(run(), /Proxy HPA changed/);
    }
    assert.equal(writes, ['status', 'again'].includes(mode) ? 2 : 1);
  }
});

for (const target of ['bridge', 'normal']) {
  test(`loss of ${target} capacity during the qualification checkpoint leaves the serving route untouched`, async () => {
    const f = fixture(),
      transition = f.transition();
    if (target === 'normal') await transition.prepare(f.operation);
    const initialRoute = structuredClone(f.live.get('HTTPRoute/route'));
    const checkpoint = f.operation.checkpoint.bind(f.operation);
    const observe = f.io.observe;
    f.operation.checkpoint = async (patch) => {
      await checkpoint(patch);
      if (patch.proxyContinuity.mutations?.[target])
        f.io.observe = async (options) => ({ ...(await observe(options)), healthy: false });
    };
    await assert.rejects(
      target === 'normal' ? transition.beforeRestoreAutoscalers(f.operation) : transition.prepare(f.operation),
      /unhealthy|health confirmation/,
    );
    assert.deepEqual(f.live.get('HTTPRoute/route'), initialRoute);
  });
}

test('equivalent HTTPRoute backend defaults survive handoff, verification and restoration', async () => {
  const f = fixture(),
    read = f.io.read;
  f.io.read = async (...args) => {
    const resource = await read(...args);
    if (resource?.kind === 'HTTPRoute')
      for (const rule of resource.spec.rules)
        for (const backend of rule.backendRefs ?? []) {
          if (backend.group === '') delete backend.group;
          if (backend.kind === 'Service') delete backend.kind;
          if (backend.weight === 1) delete backend.weight;
          backend.namespace ??= resource.metadata.namespace;
        }
    return resource;
  };
  const t = f.transition();
  await t.prepare(f.operation);
  await t.verify(f.operation);
  await f.restore();
  await t.finish(f.operation);
  assert.ok(proxyContinuitySettled(f.operation.record));
});

test('routing comparisons still reject changed destinations, traffic policy and invalid defaults', async () => {
  const changes = [
    (r) => {
      r.spec.rules[0].backendRefs[1].name = 'foreign';
    },
    (r) => {
      r.spec.rules[0].backendRefs[1].group = 'foreign.example';
    },
    (r) => {
      r.spec.rules[0].backendRefs[1].kind = 'OtherBackend';
    },
    (r) => {
      r.spec.rules[0].backendRefs[1].namespace = 'foreign';
    },
    (r) => {
      r.spec.rules[0].backendRefs[1].port = 9999;
    },
    (r) => {
      r.spec.rules[0].backendRefs[1].weight = 0;
    },
    (r) => {
      r.spec.rules[0].backendRefs[1].kind = null;
    },
    (r) => {
      r.spec.rules[0].backendRefs[1].namespace = null;
    },
    (r) => {
      r.spec.rules[0].matches[0].path.value = '/foreign';
    },
    (r) => {
      r.spec.rules[0].filters[0].responseHeaderModifier.set[0].value = 'foreign';
    },
    (r) => {
      r.spec.parentRefs[0].name = 'foreign';
    },
  ];
  for (const change of changes) {
    const f = fixture(),
      t = f.transition();
    await t.prepare(f.operation);
    const before = f.events.length;
    change(f.live.get('HTTPRoute/route'));
    await assert.rejects(t.verify(f.operation), /Foreign routing specification/);
    await assert.rejects(f.restore(), /Foreign routing specification/);
    await assert.rejects(t.finish(f.operation), /Foreign routing specification/);
    assert.equal(f.events.length, before, 'Changed routes must not be overwritten or their serving pool removed');
  }
});
test('every bridge creation fences an unapplied intent and observes a committed lost acknowledgement', async () => {
  for (const kind of [
    'NetworkPolicy',
    'Service',
    'GCPBackendPolicy',
    'HealthCheckPolicy',
    'HTTPRoute',
    'Deployment',
    'PodDisruptionBudget',
  ])
    for (const committed of [false, true]) {
      const f = fixture(),
        create = f.io.create;
      if (kind === 'NetworkPolicy')
        f.io.bridgeAccess = async (bridge) => ({
          policies: [
            {
              apiVersion: 'networking.k8s.io/v1',
              kind,
              metadata: {
                ...structuredClone(bridge.entries[0].desired.metadata),
                name: bridge.name + '-access-0',
              },
              spec: { podSelector: {}, policyTypes: ['Ingress'], ingress: [] },
            },
          ],
          basis: { policies: [], services: [] },
        });
      let dispatched = 0;
      f.io.create = async (resource) => {
        if (resource.kind !== kind) return create(resource);
        dispatched++;
        if (committed) await create(resource);
        throw Error('lost create acknowledgement');
      };
      await assert.rejects(f.transition().prepare(f.operation), /lost create/);
      if (committed) {
        await f.transition().prepare(f.operation);
        assert.equal(f.operation.record.proxyContinuity.phase, 'bridge-serving');
      } else await assert.rejects(f.transition().prepare(f.operation), /NotFound/);
      assert.equal(dispatched, 1, `${kind} must never replay an unknown create`);
      assert.ok(!f.events.some((e) => e[0] === 'remove'), 'Uncertain capacity is retained');
    }
});

test('bridge access ownership is rechecked and permission is removed only after the bridge', async () => {
  const f = fixture();
  f.io.bridgeAccess = async (bridge) => ({
    policies: [
      {
        apiVersion: 'networking.k8s.io/v1',
        kind: 'NetworkPolicy',
        metadata: {
          ...structuredClone(bridge.entries[0].desired.metadata),
          name: bridge.name + '-access-0',
        },
        spec: { podSelector: {}, policyTypes: ['Ingress'], ingress: [] },
      },
    ],
    basis: { policies: [], services: [] },
  });
  const t = f.transition();
  await t.prepare(f.operation);
  const entry = f.operation.record.proxyContinuity.entries.find((e) => e.desired.kind === 'NetworkPolicy');
  const live = f.live.get('NetworkPolicy/' + entry.desired.metadata.name),
    uid = live.metadata.uid;
  live.metadata.uid = 'replacement';
  await assert.rejects(t.verify(f.operation), /replaced|changed/);
  assert.ok(!f.events.some((e) => e[0] === 'remove'));
  live.metadata.uid = uid;
  await f.restore();
  await t.finish(f.operation);
  assert.equal(f.events.filter((e) => e[0] === 'remove').at(-1)[1], 'NetworkPolicy');
  assert.equal(proxyContinuitySettled(f.operation.record), true);
});

test('unapplied unknown intent, foreign route edits and replacement UIDs retain serving capacity', async () => {
  for (const fault of ['unapplied', 'foreign', 'uid']) {
    const f = fixture();
    if (fault === 'unapplied') {
      f.io.patch = async () => {
        throw Error('transport failed');
      };
      await assert.rejects(f.transition().prepare(f.operation));
    } else {
      await f.transition().prepare(f.operation);
      const route = f.live.get('HTTPRoute/route');
      if (fault === 'foreign') route.spec.hostnames = ['foreign.example.test'];
      else route.metadata.uid = 'replacement';
    }
    await assert.rejects(f.transition().prepare(f.operation));
    await assert.rejects(f.transition().finish(f.operation));
    assert.ok(!f.events.some((e) => e[0] === 'remove'));
    assert.ok(!proxyContinuitySettled(f.operation.record));
  }
});

test('lost delete response is observed, while a replacement bridge object is never deleted', async () => {
  const f = fixture();
  await f.transition().prepare(f.operation);
  await f.restore();
  const remove = f.io.remove;
  let lost = false;
  f.io.remove = async (r) => {
    await remove(r);
    if (!lost) {
      lost = true;
      throw Error('lost delete');
    }
  };
  await assert.rejects(f.transition().finish(f.operation), /lost delete/);
  await f.transition().finish(f.operation);
  assert.ok(proxyContinuitySettled(f.operation.record));
  const g = fixture();
  await g.transition().prepare(g.operation);
  const entry = g.operation.record.proxyContinuity.entries.at(-1);
  g.live.get(`${entry.desired.kind}/${entry.desired.metadata.name}`).metadata.uid = 'replacement';
  await assert.rejects(g.transition().finish(g.operation), /replacement/);
  assert.ok(!g.events.some((e) => e[0] === 'remove'));
});

test('a committed return-route write with a lost response resumes without expecting the old bridge route', async () => {
  const f = fixture(),
    patch = f.io.patch;
  await f.transition().prepare(f.operation);
  let lost = false;
  f.io.patch = async (...args) => {
    await patch(...args);
    if (args[0].kind === 'HTTPRoute' && args[1].rules[0].backendRefs[0].weight === 1 && !lost) {
      lost = true;
      throw Error('lost return-route response');
    }
  };
  await assert.rejects(f.restore(), /lost return-route response/);
  await f.transition().verify(f.operation);
  await f.restore();
  await f.transition().finish(f.operation);
  assert.ok(proxyContinuitySettled(f.operation.record));
  assert.equal(
    f.events.filter((e) => e[0] === 'patch' && e[1] === 'HTTPRoute').length,
    3,
    'Handoff, return and restoration each dispatch once',
  );
});

test('bridge uses the candidate proxy image and retains the captured installation configuration', () => {
  const f = fixture();
  f.baseline.deployment.spec.template.spec.containers[0].env = [
    { name: 'RIVET_KEY', valueFrom: { secretKeyRef: { name: 'fixture-auth', key: 'key' } } },
  ];
  const original = structuredClone(f.baseline.deployment);
  const bridge = buildProxyBridge(f.baseline, config, 'token');
  const deployment = bridge.entries.find((e) => e.desired.kind === 'Deployment').desired;
  assert.notEqual(original.spec.template.spec.containers[0].image, config.proxyImage);
  assert.equal(deployment.spec.template.spec.containers[0].image, config.proxyImage);
  assert.deepEqual(deployment.spec.template.spec.containers[0].ports, original.spec.template.spec.containers[0].ports);
  assert.deepEqual(deployment.spec.template.spec.containers[0].env, original.spec.template.spec.containers[0].env);
  assert.deepEqual(f.baseline.deployment, original, 'Building the bridge must not alter the predecessor');
  for (const proxyImage of [undefined, 'proxy:latest', `proxy@sha256:${'b'.repeat(63)}`])
    assert.throws(() => buildProxyBridge(f.baseline, { ...config, proxyImage }, 'token'), /candidate proxy image/);
});

test('bridge recovery refuses a different candidate proxy image', async () => {
  const f = fixture();
  await f.transition().prepare(f.operation);
  const changed = createProxyContinuityTransition({
    config: { ...config, proxyImage: `proxy@sha256:${'c'.repeat(64)}` },
    io: f.io,
    timeoutMs: 1200000,
  });
  await assert.rejects(changed.verify(f.operation), /Ingress recovery inputs changed/);
});

test('bridge placement preserves unrelated peer selector constraints', () => {
  const f = fixture();
  f.baseline.deployment.spec.template.spec.topologySpreadConstraints = [
    {
      labelSelector: {
        matchLabels: { ...f.baseline.deployment.spec.selector.matchLabels, 'installation-pool': 'reviewed' },
      },
    },
  ];
  const bridge = buildProxyBridge(f.baseline, config, 'token');
  const deployment = bridge.entries.find((e) => e.desired.kind === 'Deployment').desired;
  assert.equal(
    deployment.spec.template.spec.topologySpreadConstraints[0].labelSelector.matchLabels['installation-pool'],
    'reviewed',
  );
  assert.equal(deployment.spec.replicas, 4);
});

test('unsupported shared routes and plaintext credentials fail before any creation', () => {
  const f = fixture();
  f.baseline.route.spec.rules[0].backendRefs.push({ name: 'foreign', port: 80 });
  assert.throws(() => buildProxyBridge(f.baseline, config, 'token'), /Unsupported public route/);
  f.baseline.route.spec.rules[0].backendRefs.pop();
  f.baseline.route.spec.rules[0].filters = [
    { type: 'RequestMirror', requestMirror: { backendRef: { name: 'foreign', port: 80 } } },
  ];
  assert.throws(() => buildProxyBridge(f.baseline, config, 'token'), /Mirrored routes/);
  delete f.baseline.route.spec.rules[0].filters;
  f.baseline.route.spec.rules[0].backendRefs[0].port = 9999;
  assert.throws(() => buildProxyBridge(f.baseline, config, 'token'), /unknown proxy port/);
  f.baseline.route.spec.rules[0].backendRefs[0].port = 80;
  f.baseline.deployment.spec.template.spec.containers[0].env = [{ name: 'RIVET_KEY_SECRET', value: 'private' }];
  assert.throws(() => buildProxyBridge(f.baseline, config, 'token'), /Plaintext/);
});

test('actual backend observation binds the exact regional NEG groups and checks provider timeout, drain and health', async () => {
  const groups = ['a', 'b'].map(
    (z) =>
      `https://www.googleapis.com/compute/v1/projects/fixture-project/zones/europe-central2-${z}/networkEndpointGroups/fixture-neg`,
  );
  const backend = {
    name: 'actual-backend',
    id: '123',
    healthChecks: [
      'https://www.googleapis.com/compute/v1/projects/fixture-project/regions/europe-central2/healthChecks/check',
    ],
    backends: groups.map((group) => ({ group })),
    loadBalancingScheme: 'EXTERNAL_MANAGED',
    timeoutSec: 3600,
    connectionDraining: { drainingTimeoutSec: 600 },
  };
  const calls = [];
  const observedAt = Date.now();
  const observe = createComputeBackendObserver(config.network, {
    now: () => observedAt,
    accessToken: async () => 'private',
    fetchImpl: async (url, options) => {
      calls.push([url, options.method]);
      return {
        status: 200,
        json: async () =>
          url.endsWith('/getHealth')
            ? {
                healthStatus: [
                  {
                    healthState: 'HEALTHY',
                    port: 8080,
                    ipAddress: JSON.parse(options.body).group.includes('central2-a/') ? '10.0.0.1' : '10.0.0.2',
                  },
                ],
              }
            : { items: [backend] },
      };
    },
  });
  const service = {
    metadata: {
      uid: 'service-uid',
      annotations: {
        'cloud.google.com/neg-status': JSON.stringify({
          zones: ['europe-central2-a', 'europe-central2-b'],
          network_endpoint_groups: { 80: 'fixture-neg' },
        }),
      },
    },
  };
  assert.deepEqual(await observe(service), {
    backendServiceDrainSeconds: 600,
    healthy: true,
    backendService: 'actual-backend',
    backendServiceId: '123',
    serviceUid: 'service-uid',
    observedAt,
    healthyEndpoints: ['a', 'b'].map((zone, i) => ({
      ipAddress: `10.0.0.${i + 1}`,
      port: 8080,
      zone: `europe-central2-${zone}`,
      neg: 'fixture-neg',
    })),
  });
  assert.equal(calls.length, 3);
  const duplicate = structuredClone(service);
  duplicate.metadata.annotations['cloud.google.com/neg-status'] = JSON.stringify({
    zones: ['europe-central2-a', 'europe-central2-a'],
    network_endpoint_groups: { 80: 'fixture-neg' },
  });
  await assert.rejects(observe(duplicate), /Service NEG identity missing/);
  assert.equal(calls.length, 3, 'Duplicate zones are refused before provider calls');
  backend.timeoutSec = 120;
  await assert.rejects(observe(service), /timeout/);
  await assert.rejects(observe(service, { allowPending: true }), /timeout/);
  const bridgeRead = { allowPending: true, awaitingBridgePolicy: true };
  await assert.rejects(observe(service, bridgeRead), {
    message: /bridge backend.*120s.*300s/i,
    constructor: ProxyPoolNotReady,
  });
  backend.timeoutSec = 3600;
  assert.equal((await observe(service, bridgeRead)).healthy, true);
  backend.backends.push({ group: 'foreign' });
  await assert.rejects(observe(service), /foreign endpoint group/);
  backend.backends = [{ group: groups[0] }];
  const singleZone = structuredClone(service);
  singleZone.metadata.annotations['cloud.google.com/neg-status'] = JSON.stringify({
    zones: ['europe-central2-a'],
    network_endpoint_groups: { 80: 'fixture-neg' },
  });
  const singleObservation = await observe(singleZone);
  assert.equal(singleObservation.healthy, false, 'One healthy zone cannot claim two-zone redundancy');
  assert.equal(singleObservation.healthyEndpoints.length, 1);
  assert.equal(singleObservation.healthyEndpoints[0].zone, 'europe-central2-a');
});

test('Kubernetes adapter runs the full owned handoff with NEG admission, live policy observations and UID-preconditioned cleanup', async () => {
  const f = fixture(),
    commands = [];
  const source = f.live.get('Deployment/rivet-proxy');
  source.spec.template.metadata.labels['app.kubernetes.io/name'] = 'rivet';
  source.spec.selector.matchLabels['app.kubernetes.io/name'] = 'rivet';
  f.live.get('Service/rivet-proxy').spec.selector['app.kubernetes.io/name'] = 'rivet';
  source.spec.template.spec.containers[0].env = [];
  for (const [role, component, targetPort] of [
    ['API', 'backend', 'api-http'],
    ['WEB', 'web', 'web-http'],
    ['EXECUTION', 'execution', 'execution-http'],
    ['EXECUTOR', 'backend', 'executor-http'],
  ]) {
    const name = role.toLowerCase();
    source.spec.template.spec.containers[0].env.push(
      { name: `RIVET_${role}_UPSTREAM_HOST`, value: `${name}.fixture.svc.cluster.local` },
      { name: `RIVET_${role}_UPSTREAM_PORT`, value: '80' },
    );
    f.live.set(
      `Service/${name}`,
      object('Service', name, {
        selector: {
          'app.kubernetes.io/name': 'rivet',
          'app.kubernetes.io/instance': 'rivet',
          'app.kubernetes.io/component': component,
        },
        ports: [{ port: 80, targetPort }],
      }),
    );
  }
  f.live.set(
    'NetworkPolicy/private-control-web',
    object('NetworkPolicy', 'private-control-web', {
      podSelector: {
        matchLabels: { 'app.kubernetes.io/name': 'rivet', 'app.kubernetes.io/instance': 'rivet' },
        matchExpressions: [{ key: 'app.kubernetes.io/component', operator: 'In', values: ['backend', 'web'] }],
      },
      policyTypes: ['Ingress'],
      ingress: [],
    }),
  );
  const baselineObjectCount = f.live.size;
  let clock = 0,
    clampAdmissionGrace = true,
    deniedNetworkPermission = false,
    changedNetworkAdmission = false,
    available = true,
    backendHealthy = true,
    pendingNormalReads = 1,
    drainingNormal = true,
    foreignDraining = false,
    replaceOnWait = false,
    recoverCapacityOnWait = false,
    publicStatus = 200,
    bridgePodLimit = Infinity,
    changeServiceOnRead,
    timeoutReadDelay = 0,
    staleServiceRead = false;
  let inventoryFault;
  const types = {
    services: 'Service',
    'deployments.apps': 'Deployment',
    'gateways.gateway.networking.k8s.io': 'Gateway',
    'httproutes.gateway.networking.k8s.io': 'HTTPRoute',
    'gcpbackendpolicies.networking.gke.io': 'GCPBackendPolicy',
    'healthcheckpolicies.networking.gke.io': 'HealthCheckPolicy',
    'poddisruptionbudgets.policy': 'PodDisruptionBudget',
    'horizontalpodautoscalers.autoscaling': 'HorizontalPodAutoscaler',
    'networkpolicies.networking.k8s.io': 'NetworkPolicy',
  };
  const decorate = (r) => {
    r = structuredClone(r);
    if (r.kind === 'Service')
      r.metadata.annotations = {
        ...r.metadata.annotations,
        'cloud.google.com/neg-status': JSON.stringify({
          zones: ['europe-central2-a', 'europe-central2-b'],
          network_endpoint_groups: { 80: `neg-${r.metadata.name}` },
        }),
      };
    if (r.kind === 'Deployment') {
      r.metadata.generation = 1;
      r.status = {
        observedGeneration: 1,
        availableReplicas: available ? r.spec.replicas : 0,
        updatedReplicas: r.spec.replicas,
      };
      r.spec.minReadySeconds = 120;
    }
    return r;
  };
  const kube = async (raw, options = {}) => {
    const args = [...raw];
    commands.push(args);
    if (args[0] === '--namespace') args.splice(0, 2);
    const [action, type, name] = args;
    let result;
    if (action === 'auth') {
      assert.deepEqual(args.slice(0, 2), ['auth', 'can-i']);
      assert.ok(['create', 'delete'].includes(args[2]));
      assert.equal(args[3], 'networkpolicies.networking.k8s.io');
      return { stdout: deniedNetworkPermission ? 'no' : 'yes' };
    }
    if (action === 'get' && type === 'namespace') result = { metadata: { uid: 'ns-uid' } };
    else if (action === 'get' && type === 'nodes')
      result = {
        apiVersion: 'v1',
        kind: 'List',
        metadata: {},
        items: ['a', 'b', 'a', 'b'].map((z, i) => ({
          apiVersion: 'v1',
          kind: 'Node',
          metadata: {
            name: `node${i}`,
            uid: `nodeuid${i}`,
            labels: { 'topology.kubernetes.io/zone': `europe-central2-${z}` },
          },
        })),
      };
    else if (action === 'get' && type === 'pods') {
      const instance = args[args.indexOf('-l') + 1].split('=')[1];
      result = {
        apiVersion: 'v1',
        kind: 'List',
        metadata: {},
        items: [...f.live.values()]
          .filter(
            (r) =>
              r.kind === 'Deployment' && r.spec.template.metadata.labels['app.kubernetes.io/instance'] === instance,
          )
          .flatMap((d) =>
            Array.from({ length: d.spec.replicas }, (_, i) => ({
              apiVersion: 'v1',
              kind: 'Pod',
              metadata: {
                name: `${d.metadata.name}-${i}`,
                namespace: 'fixture',
                uid: `${d.metadata.uid}-pod${i}`,
                labels: d.spec.template.metadata.labels,
                annotations: d.spec.template.metadata.annotations,
                ownerReferences: [{ kind: 'ReplicaSet', controller: true, uid: `${d.metadata.uid}-rs` }],
              },
              spec: {
                ...structuredClone(d.spec.template.spec),
                nodeName: `node${i}`,
                readinessGates: [{ conditionType: 'cloud.google.com/load-balancer-neg-ready' }],
              },
              status: {
                podIP: `10.${d.metadata.name === 'rivet-proxy' ? 0 : 1}.0.${i + 1}`,
                conditions: [
                  { type: 'Ready', status: 'True' },
                  {
                    type: 'cloud.google.com/load-balancer-neg-ready',
                    status: 'True',
                    reason: 'LoadBalancerNegWithoutHealthCheck',
                  },
                ],
              },
            })),
          ),
      };
      if (instance !== 'rivet') result.items = result.items.slice(0, bridgePodLimit);
      if (instance === 'rivet') {
        if (pendingNormalReads-- > 0) result.items[0].status.conditions[0].status = 'False';
        if (drainingNormal) {
          const old = structuredClone(result.items[0]);
          Object.assign(old.metadata, {
            name: 'old-draining',
            uid: 'old-draining',
            deletionTimestamp: '2026-01-01T00:00:00.000Z',
          });
          if (foreignDraining) old.metadata.ownerReferences[0].uid = 'foreign';
          result.items.push(old);
        }
      }
    } else if (action === 'get' && ['services', 'networkpolicies.networking.k8s.io'].includes(type) && name === '-o') {
      result = {
        apiVersion: 'v1',
        kind: 'List',
        metadata: {},
        items: [...f.live.values()].filter((r) => r.kind === types[type]),
      };
    } else if (action === 'get' && type === 'httproutes.gateway.networking.k8s.io' && name === '-o') {
      result = {
        apiVersion: 'v1',
        kind: 'List',
        metadata: {},
        items: [...f.live.values()].filter((r) => r.kind === 'HTTPRoute'),
      };
    } else if (action === 'get' && type === 'replicasets.apps') {
      result = {
        apiVersion: 'v1',
        kind: 'List',
        metadata: {},
        items: [...f.live.values()]
          .filter((r) => r.kind === 'Deployment')
          .map((d) => ({
            apiVersion: 'apps/v1',
            kind: 'ReplicaSet',
            metadata: {
              name: `${d.metadata.name}-rs`,
              namespace: 'fixture',
              uid: `${d.metadata.uid}-rs`,
              ownerReferences: [{ kind: 'Deployment', controller: true, uid: d.metadata.uid }],
            },
          })),
      };
    } else if (action === 'get') {
      const found = f.live.get(`${types[type]}/${name}`);
      if (!found) {
        assert.ok(args.includes('--ignore-not-found'));
        return { stdout: '' };
      }
      result = decorate(found);
      if (
        found.kind === 'Service' &&
        changeServiceOnRead?.name === found.metadata.name &&
        --changeServiceOnRead.remaining === 0
      )
        result.metadata.uid = 'replacement-service';
      if (found.kind === 'Service' && staleServiceRead) {
        staleServiceRead = false;
        const status = JSON.parse(result.metadata.annotations['cloud.google.com/neg-status']);
        status.network_endpoint_groups[80] = 'outdated-neg';
        result.metadata.annotations['cloud.google.com/neg-status'] = JSON.stringify(status);
      }
    } else if (action === 'exec') {
      assert.deepEqual(args.slice(-2), ['cat', '/tmp/nginx/rivet-proxy-timeout.inc']);
      clock += timeoutReadDelay;
      return { stdout: 'proxy_read_timeout 3600s;' };
    } else if (action === 'create') {
      const desired = JSON.parse(options.input),
        key = `${desired.kind}/${desired.metadata.name}`;
      if (args.includes('--dry-run=server')) {
        assert.ok(['Deployment', 'NetworkPolicy'].includes(desired.kind));
        if (desired.kind === 'Deployment' && clampAdmissionGrace)
          desired.spec.template.spec.terminationGracePeriodSeconds = 600;
        if (desired.kind === 'NetworkPolicy' && changedNetworkAdmission) desired.spec.ingress = [];
        return { stdout: JSON.stringify(desired) };
      }
      assert.ok(!f.live.has(key));
      desired.metadata.uid = `new-${key}`;
      desired.metadata.resourceVersion = '1';
      admitRouteDefaults(desired);
      f.live.set(key, desired);
      result = desired;
    } else if (action === 'patch') {
      const current = f.live.get(`${types[type]}/${name}`),
        patch = JSON.parse(args[args.indexOf('-p') + 1]);
      assert.equal(current.metadata.uid, patch[0].value);
      assert.equal(current.metadata.resourceVersion, patch[1].value);
      current.spec = patch[2].value;
      admitRouteDefaults(current);
      current.metadata.annotations = patch[3].value;
      current.metadata.resourceVersion = String(Number(current.metadata.resourceVersion) + 1);
      if (current.kind === 'HorizontalPodAutoscaler') {
        // Model the existing HPA honoring its temporary minimum, not a manual
        // Deployment scale operation from the transition adapter.
        const deployment = f.live.get('Deployment/rivet-proxy');
        deployment.spec.replicas = Math.max(deployment.spec.replicas, current.spec.minReplicas);
      }
      result = current;
    } else if (action === 'delete') {
      assert.equal(type, '--raw');
      const segments = name.split('/'),
        plural = segments.at(-2),
        objectName = segments.at(-1);
      const kind = Object.entries(types).find(([t]) => t.split('.')[0] === plural)[1],
        key = `${kind}/${objectName}`,
        current = f.live.get(key),
        deletion = JSON.parse(options.input);
      assert.deepEqual(deletion.preconditions, {
        uid: current.metadata.uid,
        resourceVersion: current.metadata.resourceVersion,
      });
      assert.equal(deletion.propagationPolicy, 'Foreground');
      f.live.delete(key);
      result = {};
    } else throw Error(`Unexpected fixture command ${action}`);
    if (inventoryFault?.resource === type && action === 'get' && name === '-o')
      result = inventoryFault.change(structuredClone(result));
    return { exitCode: 0, stdout: JSON.stringify(result) };
  };
  const adapterOptions = {
    kube,
    config,
    timeoutMs: 1200000,
    now: () => clock,
    wait: async () => {
      clock += 60000;
      if (replaceOnWait) f.live.get('Deployment/rivet-proxy').metadata.uid = 'replaced-while-waiting';
      if (recoverCapacityOnWait) available = true;
    },
    observeBackend: async (service) => ({
      healthy: backendHealthy,
      serviceUid: service.metadata.uid,
      observedAt: Date.now(),
      backendService: `backend-${service.metadata.name}`,
      backendServiceId: '123',
      healthyEndpoints: Array.from(
        { length: f.live.get(`Deployment/${service.metadata.name}`).spec.replicas },
        (_, i) => ({
          ipAddress: `10.${service.metadata.name === 'rivet-proxy' ? 0 : 1}.0.${i + 1}`,
          port: 8080,
          zone: `europe-central2-${i % 2 ? 'b' : 'a'}`,
          neg: `neg-${service.metadata.name}`,
        }),
      ),
      backendServiceDrainSeconds: f.live.get(
        `GCPBackendPolicy/${service.metadata.name === 'rivet-proxy' ? 'policy' : service.metadata.name}`,
      ).spec.default.connectionDraining.drainingTimeoutSec,
    }),
    fetchImpl: async (url, options) => {
      const probe = options.headers['X-Rivet-Continuity-Probe'];
      const filters = f.live.get('HTTPRoute/route').spec.rules[0].filters;
      const target = probe ? 'bridge' : filters?.at(-1).responseHeaderModifier.set[0].value;
      return new Response(
        new URL(url).pathname === '/api/config' ? JSON.stringify({ hostedMode: true, apiBaseUrl: '/api' }) : '{}',
        {
          status: publicStatus,
          headers: target ? { 'X-Rivet-Continuity-Serving': target } : {},
        },
      );
    },
  };
  const adapter = createKubernetesProxyContinuity(adapterOptions);
  const before = commands.length;
  for (const timeoutMs of [0, -1, 1.5, 1200001])
    await assert.rejects(adapter.inspect({ timeoutMs }), /positive timeout/);
  assert.equal(commands.length, before, 'Invalid inspection bounds cannot start cluster observations');
  assert.equal((await adapter.inspect()).actualBackendServiceDrainSeconds, 60);
  assert.equal(clock, 60000, 'Observe normal growth without rejecting or crediting the draining predecessor');
  for (const [resource, change, reason] of [
    ['services', (list) => ({ ...list, metadata: { continue: 'next' } }), /incomplete pagination/],
    [
      'services',
      (list) => {
        list.items[0].metadata.namespace = 'foreign';
        return list;
      },
      /unexpected item namespace/,
    ],
    [
      'services',
      (list) => {
        list.items[0].metadata.deletionTimestamp = '2026-01-01T00:00:00Z';
        return list;
      },
      /Terminating bridge network resource/,
    ],
    [
      'httproutes.gateway.networking.k8s.io',
      (list) => ({ ...list, items: [] }),
      /Captured proxy route is missing from route inventory/,
    ],
    [
      'httproutes.gateway.networking.k8s.io',
      (list) => {
        list.items[0].metadata.uid = 'replacement-route';
        return list;
      },
      /Captured proxy route is missing from route inventory/,
    ],
  ]) {
    inventoryFault = { resource, change };
    const start = commands.length;
    await assert.rejects(adapter.inspect(), reason);
    assert.ok(
      commands.slice(start).every((raw) => ['get', 'exec'].includes(raw[0] === '--namespace' ? raw[2] : raw[0])),
      'Invalid inventory must fail before authorization checks or writes',
    );
    assert.equal(f.live.size, baselineObjectCount);
  }
  inventoryFault = undefined;
  deniedNetworkPermission = true;
  await assert.rejects(adapter.inspect(), /permission is missing/);
  deniedNetworkPermission = false;
  changedNetworkAdmission = true;
  await assert.rejects(adapter.inspect(), /Admission changed bridge network permission/);
  changedNetworkAdmission = false;
  assert.equal(f.live.size, baselineObjectCount, 'Preflight cannot create a policy or mutate workloads');
  staleServiceRead = true;
  assert.equal(
    (await adapter.inspect()).actualBackendServiceDrainSeconds,
    60,
    'Use the current Service NEG snapshot joined to Compute health, retaining its original UID',
  );
  timeoutReadDelay = 2;
  await assert.rejects(adapter.inspect({ timeoutMs: 1 }), /Timed out/);
  timeoutReadDelay = 0;
  pendingNormalReads = 1;
  const beforeExpiredWait = commands.length;
  await assert.rejects(adapter.inspect({ timeoutMs: 1 }), /Timed out/);
  assert.equal(
    commands.slice(beforeExpiredWait).filter((args) => args.includes('pods')).length,
    1,
    'An expired nested poll must not begin another observation',
  );
  foreignDraining = true;
  await assert.rejects(adapter.inspect(), /not owned/);
  drainingNormal = false;
  foreignDraining = false;
  assert.ok(
    commands.slice(before).every((raw) => {
      const a = raw[0] === '--namespace' ? raw.slice(2) : raw;
      return (
        ['get', 'exec'].includes(a[0]) ||
        (a[0] === 'auth' && a[1] === 'can-i') ||
        (a[0] === 'create' && a.includes('--dry-run=server'))
      );
    }),
  );
  const originalUid = f.live.get('Deployment/rivet-proxy').metadata.uid;
  pendingNormalReads = 1;
  replaceOnWait = true;
  await assert.rejects(adapter.inspect(), /Deployment identity changed/);
  replaceOnWait = false;
  f.live.get('Deployment/rivet-proxy').metadata.uid = originalUid;
  available = false;
  await assert.rejects(adapter.inspect(), /0\/2 required available replicas.*minReadySeconds=120/);
  available = true;
  backendHealthy = false;
  await assert.rejects(adapter.inspect(), /Regional backend is not healthy/);
  backendHealthy = true;
  await assert.rejects(adapter.prepare(f.operation), /Provider admission/);
  assert.equal(f.live.size, baselineObjectCount, 'Rejected admission must not create a partial bridge');
  assert.equal(f.live.get('HorizontalPodAutoscaler/rivet-proxy').spec.minReplicas, 2);
  assert.equal(f.operation.record.proxyContinuity, undefined);
  const attemptedCreates = commands.filter((a) => (a[0] === '--namespace' ? a[2] : a[0]) === 'create');
  assert.ok(attemptedCreates.length > 0);
  assert.ok(attemptedCreates.every((a) => a.includes('--dry-run=server')));
  clampAdmissionGrace = false;
  let pendingPolicyReads = Infinity;
  const waitForBridgePolicy = createKubernetesProxyContinuity({
    ...adapterOptions,
    observeBackend: (service, options) => {
      if (pendingPolicyReads > 0 && service.metadata.name !== 'rivet-proxy') {
        assert.ok(options?.awaitingBridgePolicy, 'Serving bridge request timeout is too short');
        pendingPolicyReads--;
        throw new ProxyPoolNotReady('Bridge backend request timeout is 30s; waiting for at least 300s');
      }
      return adapterOptions.observeBackend(service, options);
    },
  });
  const originalRoute = structuredClone(f.live.get('HTTPRoute/route').spec);
  // Typed API lists may omit item type metadata. Preserve those original
  // objects in the saved policy basis, including across a partial handoff.
  inventoryFault = {
    resource: 'networkpolicies.networking.k8s.io',
    change: (list) => ({
      ...list,
      apiVersion: 'networking.k8s.io/v1',
      kind: 'NetworkPolicyList',
      items: list.items.map(({ kind, apiVersion, ...item }) => item),
    }),
  };
  await assert.rejects(waitForBridgePolicy.prepare(f.operation), /Timed out.*bridge backend request timeout is 30s/i);
  inventoryFault = undefined;
  assert.equal(f.operation.record.proxyContinuity.accessBasis.policies[0].kind, undefined);
  assert.deepEqual(f.live.get('HTTPRoute/route').spec, originalRoute);
  assert.equal(f.operation.record.proxyContinuity.mutations?.bridge, undefined);
  pendingPolicyReads = 1;
  await waitForBridgePolicy.prepare(f.operation);
  assert.equal(pendingPolicyReads, 0);
  pendingPolicyReads = 1;
  const afterSwitch = clock;
  await assert.rejects(waitForBridgePolicy.prepare(f.operation), /Serving bridge request timeout is too short/);
  assert.equal(clock, afterSwitch, 'Recovery after switch intent cannot wait out a serving timeout regression');
  assert.equal(f.live.get('HorizontalPodAutoscaler/rivet-proxy').spec.behavior.scaleDown.selectPolicy, 'Disabled');
  assert.equal(f.live.get('HorizontalPodAutoscaler/rivet-proxy').spec.minReplicas, 4);
  assert.deepEqual(adapter.templateValues(f.operation), {
    autoscaling: { proxy: { minReplicas: 4, scaleDownPaused: true, handoffFromMinReplicas: 2 } },
  });
  await adapter.verify(f.operation);
  const cancelled = new AbortController();
  const cancellationReason = Error('Public proxy observation cancelled');
  const cancelledAdapter = createKubernetesProxyContinuity({
    ...adapterOptions,
    fetchImpl: async (_url, options) => {
      cancelled.abort(cancellationReason);
      assert.equal(options.signal.aborted, true, 'Public proxy requests must share phase cancellation');
      throw options.signal.reason;
    },
  });
  await assert.rejects(
    withManagedGateSignal(cancelled.signal, () => cancelledAdapter.verify(f.operation)),
    (error) => error === cancellationReason,
  );
  // After the initial four-Pod handoff, two remaining healthy zones and a
  // public 200 still do not prove four available serving proxies.
  bridgePodLimit = 2;
  await assert.rejects(adapter.verify(f.operation), /2\/4 required/);
  bridgePodLimit = Infinity;
  available = false;
  await assert.rejects(adapter.verify(f.operation), /0\/4 required available/);
  available = true;
  for (const name of [f.operation.record.proxyContinuity.name, 'rivet-proxy']) {
    // The ownership guard reads first; Compute then sees a different Service
    // with the same name. This also exercises the original pool's drain check.
    changeServiceOnRead = { name, remaining: 2 };
    await assert.rejects(adapter.verify(f.operation), /Service identity changed/);
  }
  changeServiceOnRead = undefined;
  const beforeProfileFailure = clock;
  await assert.rejects(adapter.beforeRestoreAutoscalers(f.operation), /Proxy pod grace is too short/);
  assert.equal(clock, beforeProfileFailure, 'An invalid shutdown profile must fail without readiness retries');
  const template = f.live.get('Deployment/rivet-proxy').spec.template;
  template.spec.terminationGracePeriodSeconds = 900;
  template.spec.containers[0].lifecycle.preStop.exec.command = ['/bin/sh', '-c', 'sleep 660'];
  await assert.rejects(adapter.beforeRestoreAutoscalers(f.operation), /pinned candidate proxy image/);
  assert.ok(!f.operation.record.proxyContinuity.mutations.normal);
  template.spec.containers[0].image = config.proxyImage;
  available = false;
  const routeBeforeTimeout = structuredClone(f.live.get('HTTPRoute/route').spec);
  await assert.rejects(
    adapter.beforeRestoreAutoscalers(f.operation),
    /Timed out waiting for protected current normal proxy capacity.*0\/4 required available replicas/,
  );
  assert.deepEqual(
    f.live.get('HTTPRoute/route').spec,
    routeBeforeTimeout,
    'Keep bridge traffic while normal availability is pending',
  );
  available = true;
  await adapter.beforeRestoreAutoscalers(f.operation);
  assert.deepEqual(f.live.get('HTTPRoute/route').spec, f.baseline.route.spec, 'Traffic returns before HPA restoration');
  assert.deepEqual(adapter.templateValues(f.operation), {});
  f.live.get('HorizontalPodAutoscaler/rivet-proxy').spec = structuredClone(config.hpaSpec);
  await adapter.afterRestoreAutoscalers(f.operation);
  await adapter.finish(f.operation);
  assert.equal(f.live.size, baselineObjectCount);
  assert.ok(proxyContinuitySettled(f.operation.record));
  const receipt = await adapter.inspect();
  assertContinuityAcceptance(receipt, profile);
  assert.throws(
    () => assertContinuityAcceptance({ ...receipt, actualBackendServiceDrainSeconds: 60 }, profile),
    /regressed/,
  );
  assert.throws(() => assertContinuityAcceptance({ ...receipt, protectedProxies: false }, profile), /lifecycle/);
  const next = {
    record: { token: 'next-operation', phase: 'preflight' },
    assertLease() {},
    async checkpoint(patch) {
      Object.assign(this.record, structuredClone(patch));
    },
  };
  await adapter.prepare(next);
  assert.deepEqual(next.record.proxyContinuity.entries, [], 'Ordinary protected updates must not build another bridge');
  next.record.phase = 'owners';
  pendingNormalReads = 1;
  await adapter.verify(next);
  pendingNormalReads = 1;
  await assert.rejects(adapter.verify(next, { settled: true }), /readiness\/NEG gate/);
  drainingNormal = true;
  foreignDraining = true;
  await assert.rejects(adapter.verify(next), /not owned/);
  drainingNormal = false;
  foreignDraining = false;
  f.live.get('Deployment/rivet-proxy').spec.replicas = 2;
  pendingNormalReads = 1;
  available = false;
  recoverCapacityOnWait = true;
  const beforeCapacityRecovery = clock;
  const beforeCapacityCommands = commands.length;
  await adapter.verify(next);
  assert.equal(clock - beforeCapacityRecovery, 60000, 'Wait for a replacement after external proxy eviction');
  assert.ok(
    commands.slice(beforeCapacityCommands).every((args) => args[0] === 'get'),
    'Capacity recovery only observes; it cannot retire or mutate another owner',
  );
  recoverCapacityOnWait = false;
  pendingNormalReads = 1;
  const beforeEndpointRecovery = clock;
  await adapter.verify(next);
  assert.equal(clock - beforeEndpointRecovery, 60000, 'Pending endpoints cannot borrow stale Deployment availability');
  available = false;
  const beforeCapacityTimeout = clock;
  await assert.rejects(
    adapter.verify(next),
    /Timed out waiting for proxy serving capacity.*available serving capacity/,
  );
  assert.equal(clock - beforeCapacityTimeout, 300000, 'An unrecovered pool has a five-minute observation limit');
  backendHealthy = false;
  const beforeFatalHealth = clock;
  await assert.rejects(adapter.verify(next), /readiness\/NEG gate|Regional backend is not healthy/);
  assert.equal(clock, beforeFatalHealth, 'Failed backend health is not a recoverable capacity observation');
  backendHealthy = true;
  publicStatus = 503;
  await assert.rejects(adapter.verify(next), /Proxy application path failed/);
  assert.equal(clock, beforeFatalHealth, 'Public request failures must stop immediately');
  publicStatus = 200;
  replaceOnWait = true;
  await assert.rejects(adapter.verify(next), /Ingress owner replaced|Deployment identity changed/);
  assert.equal(clock - beforeFatalHealth, 60000, 'Recheck captured owner identities while waiting');
  replaceOnWait = false;
  f.live.get('Deployment/rivet-proxy').metadata.uid = originalUid;
  const leaseDeadline = clock + 60000;
  next.assertLease = () => assert.ok(clock < leaseDeadline, 'Fixture lease expired');
  await assert.rejects(adapter.verify(next), /Fixture lease expired/);
  assert.equal(clock, leaseDeadline, 'Recheck the lease before another capacity poll');
  assert.ok(commands.some((a) => a[0] === 'delete' && a[1] === '--raw'));

  // A settled single-proxy installation retains the same ingress/ownership checks.
  available = true;
  backendHealthy = true;
  pendingNormalReads = 0;
  const one = {
    ...config,
    proxyImage: f.live.get('Deployment/rivet-proxy').spec.template.spec.containers[0].image,
    proxyTemplate: structuredClone(f.live.get('Deployment/rivet-proxy').spec.template),
    hpaSpec: { ...config.hpaSpec, minReplicas: 1 },
  };
  adapterOptions.readInstalledTemplate = async () => one.proxyTemplate;
  const policyChange = createKubernetesProxyContinuity({ ...adapterOptions, config: one });
  assertContinuityAcceptance(await policyChange.inspect(), profile);
  const policyOperation = { ...f.operation, record: { token: 'policy-change', phase: 'preflight' } };
  const beforePolicyChange = commands.length;
  await policyChange.prepare(policyOperation);
  assert.deepEqual(policyOperation.record.proxyContinuity.entries, []);
  assert.ok(
    commands.slice(beforePolicyChange).every((args) => args[0] === 'get' || (args[0] === 'exec' && args[5] === 'cat')),
    'Changing the qualified HPA minimum on protected proxies needs no bridge or live policy patch',
  );
  const drain = f.live.get('GCPBackendPolicy/policy').spec.default.connectionDraining;
  drain.drainingTimeoutSec = 60;
  await assert.rejects(policyChange.inspect(), /Changing proxy HPA policy during first adoption/);
  drain.drainingTimeoutSec = 600;
  backendHealthy = false; // The aggregate observer flag reports two-zone redundancy.
  f.live.get('Deployment/rivet-proxy').spec.replicas = 1;
  f.live.get('HorizontalPodAutoscaler/rivet-proxy').spec = structuredClone(one.hpaSpec);
  const single = createKubernetesProxyContinuity({ ...adapterOptions, config: one });
  // A removed Helm field can be invisible in a subset comparison against a
  // live defaulted template. Production must require proof for that handoff.
  const previousTemplate = structuredClone(one.proxyTemplate);
  previousTemplate.metadata.annotations = { ...previousTemplate.metadata.annotations, retired: 'true' };
  const unqualified = createKubernetesProxyContinuity({
    ...adapterOptions,
    config: one,
    readInstalledTemplate: async () => previousTemplate,
    allowProtectedHandoff: false,
  });
  await assert.rejects(unqualified.inspect(), /was not qualified/);
  const blocked = { ...f.operation, record: { token: 'unqualified', phase: 'preflight' } };
  await assert.rejects(unqualified.prepare(blocked), /was not qualified/);
  assert.equal(blocked.record.proxyContinuity, undefined);
  const singleReceipt = await single.inspect();
  assert.equal(singleReceipt.proxyPodUids.length, 1);
  assertContinuityAcceptance(singleReceipt, profile);
  const singleOperation = { ...f.operation, record: { token: 'single-proxy', phase: 'preflight' } };
  await single.prepare(singleOperation);
  assert.deepEqual(singleOperation.record.proxyContinuity.entries, []);
  singleOperation.record.phase = 'owners';
  await single.verify(singleOperation);
  available = false;
  await assert.rejects(single.verify(singleOperation), /available serving capacity/);
});

test('a singleton proxy replacement cannot apply templates before a provider-confirmed handoff', async () => {
  const f = fixture();
  const old = f.baseline.deployment.spec.template;
  old.spec.terminationGracePeriodSeconds = profile.proxyTerminationGracePeriodSeconds;
  old.spec.containers[0].lifecycle.preStop.exec.command = ['/bin/sh', '-c', 'sleep 660'];
  f.baseline.deployment.spec.replicas = 1;
  f.baseline.proxyPods = [old];
  f.baseline.backendServiceDrainSeconds = profile.backendServiceDrainSeconds;
  f.baseline.policy.spec.default.connectionDraining.drainingTimeoutSec = profile.backendServiceDrainSeconds;
  f.baseline.hpa.spec = { ...config.hpaSpec, minReplicas: 1 };
  for (const obj of [f.baseline.deployment, f.baseline.policy, f.baseline.hpa])
    f.live.set(`${obj.kind}/${obj.metadata.name}`, structuredClone(obj));
  const endpoints = regionalEndpointFixture();
  const [original, replacement] = endpoints.pods;
  const [oldEndpoint, newEndpoint] = endpoints.backend.healthyEndpoints;
  endpoints.backend.healthyEndpoints = [oldEndpoint];
  endpoints.backend.healthy = false;
  // Kubernetes reports Ready and LoadBalancerNegWithoutHealthCheck for both Pods.
  // Old traffic can still return 200 while Compute knows only the departing IP.
  assert.deepEqual(
    assertGkeProxyServingFloor([original, replacement], endpoints.service, endpoints.backend, 1).map((p) => p.podUid),
    [original.metadata.uid],
  );
  f.io.ready = () =>
    assertGkeProxyBackendHealth([replacement], endpoints.service, endpoints.backend, { minimumZones: 1 });
  const t = createProxyContinuityTransition({
    config: {
      ...config,
      hpaSpec: f.baseline.hpa.spec,
      proxyTemplate: {
        ...old,
        spec: {
          ...old.spec,
          containers: [{ ...old.spec.containers[0], image: config.proxyImage }],
        },
      },
    },
    io: f.io,
    timeoutMs: 1200000,
    now: () => time,
    wait: async () => {
      time += 60000;
    },
  });
  let time = 0;
  await assert.rejects(t.prepare(f.operation), /healthy regional endpoint/);
  assert.deepEqual(f.live.get('HTTPRoute/route'), f.baseline.route);
  assert.equal(f.operation.record.proxyContinuity.phase, 'creating');
  endpoints.backend.healthyEndpoints.push(newEndpoint);
  endpoints.backend.healthy = true;
  await t.prepare(f.operation);
  assert.equal(f.operation.record.proxyContinuity.phase, 'bridge-serving');
  const servingRoute = structuredClone(f.live.get('HTTPRoute/route'));
  endpoints.backend.healthyEndpoints = [oldEndpoint];
  endpoints.backend.healthy = false;
  f.io.normalReady = f.io.ready;
  await assert.rejects(t.beforeRestoreAutoscalers(f.operation), /healthy regional endpoint/);
  assert.deepEqual(f.live.get('HTTPRoute/route'), servingRoute);
  assert.equal(f.operation.record.proxyContinuity.phase, 'bridge-serving');
  endpoints.backend.healthyEndpoints.push(newEndpoint);
  endpoints.backend.healthy = true;
  await t.beforeRestoreAutoscalers(f.operation);
  assert.deepEqual(f.live.get('HTTPRoute/route').spec, f.baseline.route.spec);
});

test('already-protected pools still enforce ingress invariants under the operation lease', async () => {
  for (const [unsupported, error] of [
    [undefined],
    ['route', /Unsupported public route/],
    ['hpa', /foreign-proxy/],
    ['sidecar', /single-container/],
    ['image', /sha256/],
    ['credentials', /Plaintext/],
  ]) {
    const f = fixture(),
      template = f.baseline.deployment.spec.template;
    template.spec.terminationGracePeriodSeconds = 900;
    template.spec.containers[0].lifecycle.preStop.exec.command = ['/bin/sh', '-c', 'sleep 660'];
    f.baseline.backendServiceDrainSeconds = 600;
    f.baseline.policy.spec.default.connectionDraining.drainingTimeoutSec = 600;
    f.live.set('Deployment/rivet-proxy', structuredClone(f.baseline.deployment));
    f.live.set('GCPBackendPolicy/policy', structuredClone(f.baseline.policy));
    if (unsupported === 'route') f.baseline.route.spec.rules[0].backendRefs.push({ name: 'another-service', port: 80 });
    if (unsupported === 'hpa')
      f.baseline.hpa = {
        ...f.baseline.hpa,
        spec: { ...config.hpaSpec, scaleTargetRef: { kind: 'Deployment', name: 'foreign-proxy' } },
      };
    if (unsupported === 'sidecar') template.spec.containers.push(structuredClone(template.spec.containers[0]));
    if (unsupported === 'image') template.spec.containers[0].image = 'proxy:latest';
    if (unsupported === 'credentials') template.spec.containers[0].env = [{ name: 'API_TOKEN', value: 'private' }];
    if (unsupported) {
      await assert.rejects(f.transition().prepare(f.operation), error);
      assert.equal(f.operation.record.proxyContinuity, undefined);
    } else {
      await f.transition().prepare(f.operation);
      assert.ok(proxyContinuitySettled(f.operation.record));
      assert.deepEqual(f.operation.record.proxyContinuity.entries, []);
    }
    assert.deepEqual(f.events, [], 'Validation never creates a bridge for an already-protected pool');
  }
});

test('only first adoption requires the existing HPA policy and bridge capacity', async () => {
  const one = { ...config, hpaSpec: { ...config.hpaSpec, minReplicas: 1 } };
  const f = fixture();
  const transition = createProxyContinuityTransition({
    config: one,
    io: f.io,
    timeoutMs: 1200000,
    now: () => 0,
  });
  await assert.rejects(transition.prepare(f.operation), /Changing proxy HPA policy during first adoption/);
  assert.equal(f.operation.record.proxyContinuity, undefined);
  assert.deepEqual(f.events, []);
});

test('deadlines that cannot cover a protected phase fail before any mutation', () => {
  for (const timeoutMs of [600000, 900000])
    assert.throws(() => createProxyContinuityTransition({ config, io: {}, timeoutMs }), /deadline must exceed/);
  const longPropagation = {
    ...config,
    profile: {
      ...profile,
      propagationSeconds: 1200,
      backendServiceDrainSeconds: 1500,
      proxyPreStopDelaySeconds: 2700,
      proxyTerminationGracePeriodSeconds: 2845,
    },
  };
  assert.throws(
    () => createProxyContinuityTransition({ config: longPropagation, io: {}, timeoutMs: 1500000 }),
    /deadline must exceed/,
  );
});

test('ingress guards deduplicate object reads, bound concurrency, and settle failure before mutation', async () => {
  const f = fixture();
  const template = f.baseline.deployment.spec.template;
  template.spec.terminationGracePeriodSeconds = 900;
  template.spec.containers[0].lifecycle.preStop.exec.command = ['/bin/sh', '-c', 'sleep 660'];
  f.baseline.backendServiceDrainSeconds = 600;
  f.baseline.policy.spec.default.connectionDraining.drainingTimeoutSec = 600;
  f.live.set('Deployment/rivet-proxy', structuredClone(f.baseline.deployment));
  f.live.set('GCPBackendPolicy/policy', structuredClone(f.baseline.policy));
  await f.transition().prepare(f.operation);
  const read = f.io.read;
  const calls = [];
  let active = 0,
    maximum = 0;
  f.io.read = async (reference, options) => {
    maximum = Math.max(maximum, ++active);
    calls.push(reference.kind + '/' + (reference.name ?? reference.metadata.name));
    try {
      await new Promise(setImmediate);
      return await read(reference, options);
    } finally {
      active--;
    }
  };
  await f.transition().verify(f.operation);
  assert.equal(active, 0);
  assert.ok(maximum > 1 && maximum <= 4);
  assert.equal(calls.filter((name) => name === 'HTTPRoute/route').length, 1);
  assert.equal(calls.filter((name) => name === 'GCPBackendPolicy/policy').length, 1);
  f.live.get('HTTPRoute/route').spec.hostnames = ['foreign.test'];
  await assert.rejects(f.transition().verify(f.operation), /Foreign routing specification/);
  assert.equal(active, 0);
  assert.deepEqual(f.events, [], 'No guard may create or patch a resource');
});

function regionalEndpointFixture() {
  const zones = ['europe-central2-a', 'europe-central2-b'];
  const service = object('Service', 'regional-proxy', {
    selector: { pool: 'current' },
    ports: [{ port: 80, targetPort: 'http' }],
  });
  service.metadata.annotations = {
    'cloud.google.com/neg-status': JSON.stringify({ zones, network_endpoint_groups: { 80: 'current-neg' } }),
  };
  const pods = zones.map((zone, i) => ({
    metadata: { name: `proxy-${i}`, uid: `proxy-uid-${i}`, namespace: 'fixture', labels: { pool: 'current' } },
    spec: {
      readinessGates: [{ conditionType: 'cloud.google.com/load-balancer-neg-ready' }],
      containers: [{ name: 'proxy', ports: [{ name: 'http', containerPort: 8080 }] }],
    },
    status: {
      podIP: `10.0.0.${i + 1}`,
      conditions: [
        { type: 'Ready', status: 'True' },
        {
          type: 'cloud.google.com/load-balancer-neg-ready',
          status: 'True',
          reason: 'LoadBalancerNegWithoutHealthCheck',
        },
      ],
    },
  }));
  const backend = {
    healthy: true,
    serviceUid: service.metadata.uid,
    backendService: 'actual-backend',
    backendServiceId: '123',
    observedAt: Date.now(),
    healthyEndpoints: zones.map((zone, i) => ({
      ipAddress: pods[i].status.podIP,
      port: 8080,
      zone,
      neg: 'current-neg',
    })),
  };
  return { service, pods, backend };
}

test('standalone NEG readiness needs fresh exact current-endpoint evidence, not healthy old or surplus Pods', () => {
  const f = regionalEndpointFixture();
  assert.equal(hasReadyGkeNegGate(f.pods[0]), false, 'WithoutHealthCheck alone remains insufficient');
  assert.equal(assertGkeProxyBackendHealth(f.pods, f.service, f.backend).length, 2);
  const changes = [
    (f) => {
      f.backend.healthy = false;
    },
    (f) => {
      f.backend.serviceUid = 'other-service';
    },
    (f) => {
      f.backend.observedAt -= 60001;
    },
    (f) => {
      f.backend.observedAt += 60000;
    },
    (f) => {
      f.backend.healthyEndpoints.pop();
    },
    (f) => {
      f.backend.healthyEndpoints[0].ipAddress = '10.0.0.99';
    },
    (f) => {
      f.backend.healthyEndpoints[0].port = 9090;
    },
    (f) => {
      f.backend.healthyEndpoints[0].zone = 'another-region-a';
    },
    (f) => {
      f.backend.healthyEndpoints[0].neg = 'foreign-neg';
    },
    (f) => {
      f.backend.healthyEndpoints.push({ ...f.backend.healthyEndpoints[0] });
    },
    (f) => {
      f.backend.healthyEndpoints[1].zone = f.backend.healthyEndpoints[0].zone;
    },
    (f) => {
      f.pods[1].metadata.uid = f.pods[0].metadata.uid;
    },
    (f) => {
      f.pods[1].status.podIP = f.pods[0].status.podIP;
    },
    (f) => {
      f.pods[0].metadata.deletionTimestamp = new Date().toISOString();
    },
    (f) => {
      f.pods[0].status.conditions[0].status = 'False';
    },
    (f) => {
      f.pods[0].status.conditions[1].status = 'False';
    },
    (f) => {
      f.pods[0].status.conditions[1].reason = 'LoadBalancerNegTimeout';
    },
    (f) => {
      f.pods[0].spec.readinessGates = [];
    },
    (f) => {
      f.pods[0].metadata.namespace = 'foreign';
    },
    (f) => {
      f.service.spec.selector.pool = 'other';
    },
    (f) => {
      f.service.spec.ports[0].targetPort = 'unknown';
    },
    (f) => {
      f.backend.backendServiceId = '0';
    },
  ];
  for (const change of changes) {
    const f = regionalEndpointFixture();
    change(f);
    assert.throws(() => assertGkeProxyBackendHealth(f.pods, f.service, f.backend));
  }
});

test('native proxy overlap tolerates pending replacements only with an actual zonally healthy serving floor', () => {
  const f = regionalEndpointFixture();
  const replacement = structuredClone(f.pods[0]);
  replacement.metadata.uid = 'pending';
  replacement.status.podIP = '10.0.0.99';
  replacement.status.conditions[0].status = 'False';
  f.pods.push(replacement);
  assert.equal(assertGkeProxyServingFloor(f.pods, f.service, f.backend).length, 2);
  replacement.status.conditions[0].status = 'True';
  assert.equal(
    assertGkeProxyServingFloor(f.pods, f.service, f.backend).length,
    2,
    'NEG attachment lag cannot supply capacity',
  );
  assert.throws(
    () => assertGkeProxyBackendHealth(f.pods, f.service, f.backend),
    /healthy regional endpoint/,
    'Final acceptance must still reject an incomplete replacement',
  );
  for (const [change, recovering] of [
    [
      (f) => {
        f.pods[0].metadata.deletionTimestamp = new Date().toISOString();
      },
      true,
    ],
    [
      (f) => {
        f.backend.healthyEndpoints.pop();
      },
      true,
    ],
    [
      (f) => {
        f.backend.healthy = false;
        f.backend.healthyEndpoints.pop();
      },
      true,
    ],
    [
      (f) => {
        f.backend.observedAt -= 60001;
      },
      false,
    ],
    [
      (f) => {
        f.backend.serviceUid = 'foreign';
      },
      false,
    ],
    [
      (f) => {
        f.backend.healthyEndpoints[1].zone = f.backend.healthyEndpoints[0].zone;
      },
      true,
    ],
    [
      (f) => {
        f.backend.healthyEndpoints = [];
      },
      false,
    ],
  ]) {
    const broken = regionalEndpointFixture();
    change(broken);
    assert.throws(
      () => assertGkeProxyServingFloor(broken.pods, broken.service, broken.backend),
      (error) => (recovering ? error instanceof ProxyPoolNotReady : error.code === 'ERR_ASSERTION'),
    );
  }
});

test('Compute inventory rejects malformed or repeating pages instead of reporting a pending backend', async (t) => {
  for (const [name, pages, reason] of [
    ['array page', [[]], /Invalid regional backend inventory page/],
    ['null page', [null], /Invalid regional backend inventory page/],
    ['non-array items', [{ items: {} }], /Invalid regional backend inventory page/],
    ['null items', [{ items: null }], /Invalid regional backend inventory page/],
    ['invalid backend item', [{ items: [null] }], /Invalid regional backend inventory page/],
    ['non-string token', [{ items: [], nextPageToken: 0 }], /Invalid regional backend page token/],
    ['malformed later page', [{ nextPageToken: 'next' }, []], /Invalid regional backend inventory page/],
    ['repeated token', [{ nextPageToken: 'next' }, { nextPageToken: 'next' }], /Repeated regional backend page token/],
  ]) {
    await t.test(name, async () => {
      let calls = 0;
      const observe = createComputeBackendObserver(config.network, {
        accessToken: async () => 'local-only',
        fetchImpl: async (_url, options) => {
          assert.equal(options.method, 'GET', 'Incomplete inventory must not start endpoint health reads');
          // Bound the pre-fix cycle reproducer as well as the repaired path.
          if (calls >= pages.length) return Response.json({}, { status: 403 });
          return Response.json(pages[calls++]);
        },
      });
      await assert.rejects(observe(regionalEndpointFixture().service, { allowPending: true }), reason);
      assert.equal(calls, pages.length);
    });
  }
});

test('Compute observations honor phase cancellation without requesting or retrying more pages', async () => {
  for (const stage of ['before-token', 'after-token', 'after-page', 'transport-failure']) {
    const controller = new AbortController();
    const reason = Error(`cancelled ${stage}`);
    let tokens = 0,
      requests = 0;
    if (stage === 'before-token') controller.abort(reason);
    const observe = createComputeBackendObserver(config.network, {
      accessToken: async () => {
        tokens++;
        if (stage === 'after-token') controller.abort(reason);
        return 'local-only';
      },
      fetchImpl: async (_url, options) => {
        requests++;
        controller.abort(reason);
        if (stage === 'transport-failure') throw Object.assign(Error('reset'), { code: 'ECONNRESET' });
        assert.equal(options.signal.aborted, true, 'The HTTP request must share phase cancellation');
        return Response.json({ nextPageToken: 'next' });
      },
    });
    await assert.rejects(
      withManagedGateSignal(controller.signal, () =>
        observe(regionalEndpointFixture().service, { allowPending: true }),
      ),
      (error) => error === reason,
    );
    assert.equal(tokens, stage === 'before-token' ? 0 : 1);
    assert.equal(requests, ['before-token', 'after-token'].includes(stage) ? 0 : 1);
  }
});

test(
  'Compute health settles concurrent reads before propagating the original failure',
  { timeout: 5000 },
  async (t) => {
    let release;
    const held = new Promise((resolve) => {
      release = resolve;
    });
    t.after(() => release());
    let started;
    const waiting = new Promise((resolve) => {
      started = resolve;
    });
    const original = Error('Endpoint health read failed');
    const groups = ['a', 'b'].map(
      (zone) =>
        `https://www.googleapis.com/compute/v1/projects/fixture-project/zones/europe-central2-${zone}/networkEndpointGroups/current-neg`,
    );
    const observe = createComputeBackendObserver(config.network, {
      accessToken: async () => 'local-only',
      fetchImpl: async (_url, options) => {
        if (options.method === 'GET')
          return Response.json({
            items: [
              {
                name: 'backend',
                id: '123',
                loadBalancingScheme: 'EXTERNAL_MANAGED',
                timeoutSec: 300,
                healthChecks: ['check'],
                backends: groups.map((group) => ({ group })),
              },
            ],
          });
        if (JSON.parse(options.body).group.endsWith(groups[0])) throw original;
        started();
        await held;
        return Response.json({ healthStatus: [] });
      },
    });
    let settled = false;
    const observed = observe(regionalEndpointFixture().service).then(
      () => {
        settled = true;
      },
      (error) => {
        settled = true;
        return error;
      },
    );
    await Promise.race([
      waiting,
      observed.then((error) => {
        throw error ?? Error('Health reads never started');
      }),
    ]);
    await new Promise(setImmediate);
    assert.equal(settled, false, 'One failed endpoint cannot abandon an active sibling read');
    release();
    assert.equal(await observed, original);
  },
);

test('only transient read-only Compute transport failures retry within the original request budget', async () => {
  for (const [code, expected] of [
    ['ECONNRESET', 2],
    ['ETIMEDOUT', 2],
    ['ENOTFOUND', 1],
    ['EACCES', 1],
  ]) {
    let calls = 0;
    const f = regionalEndpointFixture();
    const original = new TypeError('fetch failed', { cause: Object.assign(Error(code), { code }) });
    const observer = createComputeBackendObserver(
      { gcpProject: 'fixture-project', gcpRegion: 'europe-central2' },
      {
        accessToken: async () => 'local-only',
        fetchImpl: async (_url, options) => {
          assert.equal(options.method, 'GET');
          if (++calls === 1) throw original;
          return Response.json({ items: [] });
        },
      },
    );
    if (expected === 2) assert.equal((await observer(f.service, { allowPending: true })).healthy, false);
    else await assert.rejects(observer(f.service, { allowPending: true }), (error) => error === original);
    assert.equal(calls, expected);
  }
  let attempts = 0;
  const observer = createComputeBackendObserver(
    { gcpProject: 'fixture-project', gcpRegion: 'europe-central2' },
    {
      accessToken: async () => 'local-only',
      fetchImpl: async () => {
        attempts++;
        throw Object.assign(Error('reset'), { code: 'ECONNRESET' });
      },
    },
  );
  await assert.rejects(observer(regionalEndpointFixture().service, { allowPending: true }), /reset/);
  assert.equal(attempts, 3, 'No unbounded retry on an unexplained repeated failure');
});

test('real regional Compute HTTP reads distinguish pending attachment, unhealthy replacement, ambiguity and denied access', async (t) => {
  const f = regionalEndpointFixture(),
    calls = [];
  const groups = ['a', 'b'].map(
    (z) =>
      `https://www.googleapis.com/compute/v1/projects/fixture-project/zones/europe-central2-${z}/networkEndpointGroups/current-neg`,
  );
  const extraGroup = groups[0].replace('central2-a/', 'central2-c/');
  let mode = 'healthy';
  const unavailable = new Set();
  const server = createServer(async (request, response) => {
    assert.equal(request.headers.authorization, 'Bearer local-only');
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks)) : undefined;
    calls.push({ path: request.url, method: request.method, body });
    response.setHeader('content-type', 'application/json');
    const observation = request.method + request.url;
    if (mode === 'unavailable' || (mode === 'transient' && !unavailable.has(observation))) {
      unavailable.add(observation);
      response.writeHead(503);
      response.end('{}');
      return;
    }
    if (mode === 'denied') {
      response.writeHead(403);
      response.end('{}');
      return;
    }
    if (request.url.endsWith('/getHealth')) {
      assert.equal(request.method, 'POST');
      assert.ok([...groups, extraGroup].includes(body.group));
      const i = groups.indexOf(body.group);
      response.end(
        JSON.stringify({
          healthStatus:
            i < 0
              ? []
              : [
                  {
                    healthState: mode === 'unhealthy' && i === 1 ? 'UNHEALTHY' : 'HEALTHY',
                    ipAddress: mode === 'old-endpoint' && i === 1 ? '10.0.0.99' : f.pods[i].status.podIP,
                    port: 8080,
                  },
                ],
        }),
      );
    } else {
      assert.equal(request.method, 'GET');
      const page = new URL(request.url, 'http://fixture.invalid').searchParams.get('pageToken');
      const backend = {
        name: 'actual-backend',
        id: '123',
        loadBalancingScheme: 'EXTERNAL_MANAGED',
        timeoutSec: 3600,
        healthChecks: mode === 'no-check' ? [] : ['regional-check'],
        backends: (mode === 'extra-empty-zone'
          ? [...groups, extraGroup]
          : mode === 'foreign-group'
            ? [...groups, extraGroup.replace('current-neg', 'foreign-neg')]
            : mode === 'duplicate-group'
              ? [...groups, groups[0]]
              : mode === 'missing-zone'
                ? [groups[0], extraGroup]
                : groups
        ).map((group) => ({ group })),
      };
      response.end(
        JSON.stringify(
          mode === 'empty'
            ? {}
            : mode === 'paginated' && !page
              ? { nextPageToken: 'next page+/=' }
              : {
                  items:
                    mode === 'missing' ? [] : mode === 'ambiguous' ? [backend, { ...backend, id: '456' }] : [backend],
                },
        ),
      );
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const observe = createComputeBackendObserver(config.network, {
    accessToken: async () => 'local-only',
    fetchImpl: (url, options) =>
      fetch(`http://127.0.0.1:${server.address().port}${new URL(url).pathname}${new URL(url).search}`, options),
  });
  assert.equal(assertGkeProxyBackendHealth(f.pods, f.service, await observe(f.service)).length, 2);
  mode = 'paginated';
  const beforePages = calls.length;
  assert.equal(assertGkeProxyBackendHealth(f.pods, f.service, await observe(f.service)).length, 2);
  assert.deepEqual(
    calls
      .slice(beforePages)
      .filter((c) => c.method === 'GET')
      .map((c) => new URL(c.path, 'http://fixture.invalid').searchParams.get('pageToken')),
    [null, 'next page+/='],
  );
  mode = 'transient';
  assert.equal(assertGkeProxyBackendHealth(f.pods, f.service, await observe(f.service)).length, 2);
  assert.equal(unavailable.size, 2, 'Both backend-list GET and read-only getHealth POST may recover');
  mode = 'unavailable';
  const beforeUnavailable = calls.length;
  await assert.rejects(observe(f.service), /Compute backend observation failed/);
  assert.equal(calls.length - beforeUnavailable, 3, 'Persistent service failure has a fixed attempt bound');
  mode = 'extra-empty-zone';
  assert.equal(assertGkeProxyBackendHealth(f.pods, f.service, await observe(f.service)).length, 2);
  assert.ok(
    calls.some((c) => c.body?.group === extraGroup),
    'Observe all actual same-Service backend groups',
  );
  mode = 'foreign-group';
  await assert.rejects(observe(f.service, { allowPending: true }), /foreign endpoint group/);
  mode = 'duplicate-group';
  await assert.rejects(observe(f.service, { allowPending: true }), /duplicate endpoint group/);
  mode = 'missing-zone';
  assert.equal((await observe(f.service, { allowPending: true })).healthy, false);
  for (const pending of ['missing', 'empty', 'no-check']) {
    mode = pending;
    assert.equal((await observe(f.service, { allowPending: true })).healthy, false);
    await assert.rejects(observe(f.service), /exactly one|health checks/);
  }
  mode = 'unhealthy';
  assert.equal((await observe(f.service)).healthy, false);
  mode = 'old-endpoint';
  const old = await observe(f.service);
  assert.equal(old.healthy, true);
  assert.throws(() => assertGkeProxyBackendHealth(f.pods, f.service, old), /current proxy|Current proxy/);
  mode = 'ambiguous';
  await assert.rejects(observe(f.service, { allowPending: true }), /exactly one/);
  mode = 'denied';
  const beforeDenied = calls.length;
  await assert.rejects(observe(f.service, { allowPending: true }), /Compute backend observation failed/);
  assert.equal(calls.length - beforeDenied, 1, 'Authorization errors are not retried');
  assert.ok(calls.some((c) => c.method === 'POST' && c.body?.group === groups[1]));
});

test('one-proxy serving floor requires a fresh healthy endpoint and never accepts zero ready Pods', () => {
  const f = regionalEndpointFixture();
  f.pods.splice(1);
  f.backend.healthyEndpoints.splice(1);
  f.backend.healthy = false;
  assert.equal(assertGkeProxyServingFloor(f.pods, f.service, f.backend, 1).length, 1);
  assert.throws(() => assertGkeProxyServingFloor(f.pods, f.service, f.backend, 2), /2 healthy/);
  f.pods[0].status.conditions = [];
  assert.throws(() => assertGkeProxyServingFloor(f.pods, f.service, f.backend, 1), /readiness/);
});

test('a Ready standalone replacement reports the actual failed Compute match when the old proxy leaves', () => {
  const { pods, service, backend } = regionalEndpointFixture();
  backend.healthyEndpoints = [backend.healthyEndpoints[0]];
  backend.healthy = false;
  assert.throws(
    () => assertGkeProxyServingFloor([pods[1]], service, backend, 1),
    /proxy-1.*no (?:unique )?healthy regional endpoint/,
  );
  backend.observedAt -= 60001;
  assert.throws(() => assertGkeProxyServingFloor([pods[1]], service, backend, 1), /observation is stale/);
});
