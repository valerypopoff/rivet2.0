import assert from 'node:assert/strict';
import { readConcurrently } from './read-concurrently.mjs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { sendGuardedPatch } from './guarded-kubernetes-patch.mjs';
import { performance } from 'node:perf_hooks';
import { assertProtectedProxyTemplate, installedProxyTemplate } from './request-continuity.mjs';
import { parseReleaseResources } from './deployment-readiness.mjs';
import { managedGateSignal, runManagedGateCommand } from './managed-gate-command.mjs';
import { planProxyBridgeAccess, probeProxyApplicationPaths } from './proxy-bridge-access.mjs';
import { readProxyInventory } from './proxy-kubernetes-inventory.mjs';
import {
  createProxyContinuityTransition,
  assertProxyContinuityBaseline,
  buildProxyBridge,
  requiresProxyBridge,
} from './proxy-continuity-transition.mjs';
import {
  hasReadyGkeNegGate,
  assertGkeProxyBackendHealth,
  assertGkeProxyPoolReady,
  assertGkeProxyServingFloor,
  ProxyPoolNotReady,
} from './gke-proxy-health.mjs';

const exec = promisify(execFile);
const marker = 'rivet.dev/continuity-operation';
const resources = {
  ConfigMap: 'configmaps',
  Service: 'services',
  Deployment: 'deployments.apps',
  Gateway: 'gateways.gateway.networking.k8s.io',
  HTTPRoute: 'httproutes.gateway.networking.k8s.io',
  GCPBackendPolicy: 'gcpbackendpolicies.networking.gke.io',
  HealthCheckPolicy: 'healthcheckpolicies.networking.gke.io',
  PodDisruptionBudget: 'poddisruptionbudgets.policy',
  HorizontalPodAutoscaler: 'horizontalpodautoscalers.autoscaling',
  NetworkPolicy: 'networkpolicies.networking.k8s.io',
};
const paths = {
  Service: '/api/v1',
  Deployment: '/apis/apps/v1',
  Gateway: '/apis/gateway.networking.k8s.io/v1',
  HTTPRoute: '/apis/gateway.networking.k8s.io/v1',
  GCPBackendPolicy: '/apis/networking.gke.io/v1',
  HealthCheckPolicy: '/apis/networking.gke.io/v1',
  PodDisruptionBudget: '/apis/policy/v1',
  NetworkPolicy: '/apis/networking.k8s.io/v1',
};
const negReady = (p) => hasReadyGkeNegGate(p, { allowStandalone: true });

async function defaultAccessToken() {
  const bin = process.env.RIVET_GCLOUD_BIN || 'gcloud';
  // SDK Windows entrypoints are batch files. Only this fixed, read-only command
  // enters cmd.exe; no cloud identifiers or request data become shell text.
  const batch = process.platform === 'win32' && !/\.exe$/i.test(bin);
  if (batch) assert.match(bin, /^[\w :\\/.()-]+$/, 'Unsafe gcloud launcher path');
  const result = await exec(
    batch ? 'cmd.exe' : bin,
    batch ? ['/d', '/s', '/c', `""${bin}" auth print-access-token"`] : ['auth', 'print-access-token'],
    { windowsHide: true, timeout: 15000, maxBuffer: 65536 },
  );
  const token = result.stdout.trim();
  assert.ok(token && !/\s/.test(token), 'Cloud access token missing');
  return token;
}

/** Read the actual regional backend, never infer provider state from a policy.
 * getHealth is a read-only Compute operation despite its HTTP POST verb. */
export function createComputeBackendObserver(
  network,
  { fetchImpl = fetch, accessToken = defaultAccessToken, now = Date.now, minimumRequestSeconds = 300 } = {},
) {
  assert.ok(Number.isSafeInteger(minimumRequestSeconds) && minimumRequestSeconds >= 0);
  const project = network.gcpProject,
    region = network.gcpRegion;
  for (const value of [project, region]) assert.match(value, /^[a-z][a-z0-9-]{0,62}$/);
  let token,
    expires = 0;
  const request = async (path, body) => {
    const owner = managedGateSignal();
    owner?.throwIfAborted();
    if (!token || now() >= expires) {
      token = await accessToken();
      expires = now() + 300000;
    }
    // This private helper only lists backends or invokes read-only getHealth.
    // Reuse its original 15-second request budget, never replay a cloud mutation.
    const deadline = performance.now() + 15000;
    for (let attempt = 0; ; attempt++) {
      owner?.throwIfAborted();
      const remaining = deadline - performance.now();
      assert.ok(remaining > 0, 'Compute backend observation failed: request deadline exceeded');
      try {
        const timeout = AbortSignal.timeout(Math.max(1, Math.ceil(remaining)));
        const response = await fetchImpl(`https://compute.googleapis.com/compute/v1/projects/${project}/${path}`, {
          method: body ? 'POST' : 'GET',
          redirect: 'error',
          signal: owner ? AbortSignal.any([owner, timeout]) : timeout,
          headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
          ...(body ? { body: JSON.stringify(body) } : {}),
        });
        if (response.status === 200) {
          const result = await response.json();
          owner?.throwIfAborted();
          return result;
        }
        await response.body?.cancel().catch(() => {});
        assert.ok(
          attempt < 2 && [429, 500, 502, 503, 504].includes(response.status),
          'Compute backend observation failed',
        );
      } catch (error) {
        owner?.throwIfAborted();
        const code = error.cause?.code ?? error.code;
        if (
          attempt >= 2 ||
          !['ETIMEDOUT', 'ECONNRESET', 'EAI_AGAIN', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_SOCKET'].includes(code)
        )
          throw error;
      }
      const delay = Math.min(250 * 2 ** attempt, deadline - performance.now());
      assert.ok(delay > 0, 'Compute backend observation failed: request deadline exceeded');
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  };
  return async (service, { allowPending = false, awaitingBridgePolicy = false } = {}) => {
    const observedAt = now();
    assert.ok(service.metadata.uid, 'Service identity missing');
    const status = JSON.parse(service.metadata.annotations?.['cloud.google.com/neg-status'] ?? '{}');
    assert.ok(
      status.zones?.length >= 1 &&
        new Set(status.zones).size === status.zones.length &&
        Object.keys(status.network_endpoint_groups ?? {}).length === 1,
      'Service NEG identity missing',
    );
    const neg = Object.values(status.network_endpoint_groups)[0];
    assert.match(neg, /^[a-z0-9-]+$/);
    const groups = status.zones.map((zone) => {
      assert.match(zone, new RegExp(`^${region}-[a-z]$`));
      return `projects/${project}/zones/${zone}/networkEndpointGroups/${neg}`;
    });
    const all = [],
      pages = new Set();
    let page;
    do {
      const result = await request(
        `regions/${region}/backendServices${page ? `?pageToken=${encodeURIComponent(page)}` : ''}`,
      );
      assert.ok(
        result &&
          typeof result === 'object' &&
          !Array.isArray(result) &&
          (result.items === undefined ||
            (Array.isArray(result.items) &&
              result.items.every((item) => item && typeof item === 'object' && !Array.isArray(item)))),
        'Invalid regional backend inventory page',
      );
      assert.ok(
        result.nextPageToken === undefined || typeof result.nextPageToken === 'string',
        'Invalid regional backend page token',
      );
      assert.ok(!result.nextPageToken || !pages.has(result.nextPageToken), 'Repeated regional backend page token');
      if (result.nextPageToken) pages.add(result.nextPageToken);
      all.push(...(result.items ?? []));
      page = result.nextPageToken;
    } while (page);
    const matches = all.filter(
      (b) =>
        b.backends?.length >= groups.length && groups.every((g) => b.backends.some((v) => v.group.endsWith(`/${g}`))),
    );
    assert.ok(matches.length <= 1, 'Service must resolve to exactly one actual regional backend');
    const pending = () => ({
      healthy: false,
      serviceUid: service.metadata.uid,
      observedAt,
      healthyEndpoints: [],
      backendServiceDrainSeconds: 0,
    });
    if (allowPending && (!matches.length || !matches[0].healthChecks?.length)) return pending();
    assert.equal(matches.length, 1, 'Service must resolve to exactly one actual regional backend');
    const backend = matches[0];
    // Regional Gateways may retain an empty zone beyond the Service's active
    // NEG zones. Accept only additional groups for this same Service identity.
    const groupIdentity = new RegExp(
      `(?:^|/)(projects/${project}/zones/${region}-[a-z]/networkEndpointGroups/${neg})$`,
    );
    const attachedGroups = backend.backends.map(({ group }) => {
      const identity = group.match(groupIdentity)?.[1];
      assert.ok(identity, 'Regional backend contains a foreign endpoint group');
      return identity;
    });
    assert.equal(
      new Set(attachedGroups).size,
      attachedGroups.length,
      'Regional backend contains a duplicate endpoint group',
    );
    assert.match(backend.name, /^[a-z0-9-]+$/);
    assert.match(String(backend.id), /^[1-9][0-9]*$/);
    assert.ok(backend.healthChecks?.length, 'Regional backend health checks are not attached');
    assert.equal(backend.loadBalancingScheme, 'EXTERNAL_MANAGED');
    // The new bridge and its policy reconcile separately. Its private readiness
    // loop may wait for the policy; observations of serving traffic stay strict.
    if (
      awaitingBridgePolicy &&
      Number.isSafeInteger(backend.timeoutSec) &&
      backend.timeoutSec > 0 &&
      backend.timeoutSec < minimumRequestSeconds
    )
      throw new ProxyPoolNotReady(
        `Bridge backend request timeout is ${backend.timeoutSec}s; waiting for at least ${minimumRequestSeconds}s`,
      );
    assert.ok(
      backend.timeoutSec >= minimumRequestSeconds,
      'Provider request timeout is shorter than the protected request',
    );
    const health = await readConcurrently(
      attachedGroups.map((group) => async () => {
        const result = await request(`regions/${region}/backendServices/${backend.name}/getHealth`, {
          group: `https://www.googleapis.com/compute/v1/${group}`,
        });
        return (result.healthStatus ?? [])
          .filter((h) => h.healthState === 'HEALTHY')
          .map((h) => ({
            ipAddress: h.ipAddress,
            port: h.port,
            zone: group.split('/')[3],
            neg,
          }));
      }),
    );
    return {
      backendServiceDrainSeconds: backend.connectionDraining?.drainingTimeoutSec ?? 0,
      healthy: health.filter((endpoints) => endpoints.length).length >= 2,
      backendService: backend.name,
      backendServiceId: String(backend.id),
      serviceUid: service.metadata.uid,
      observedAt,
      healthyEndpoints: health.flat(),
    };
  };
}

export async function readInstalledProxyTemplate(
  helmBin,
  context,
  namespace,
  release,
  name,
  remainingMs = 30000,
  commandOptions = {},
) {
  assert.ok(context && namespace && release && name, 'Installed proxy observation requires an exact Helm target');
  const { stdout } = await runManagedGateCommand(
    helmBin,
    ['--kube-context', context, 'get', 'manifest', release, '--namespace', namespace],
    {
      capture: true,
      ...commandOptions,
      signal: commandOptions.signal
        ? AbortSignal.any([commandOptions.signal, AbortSignal.timeout(Math.min(30000, remainingMs))])
        : AbortSignal.timeout(Math.min(30000, remainingMs)),
    },
  );
  return installedProxyTemplate(parseReleaseResources(stdout), name);
}

export function createKubernetesProxyContinuity({
  kube,
  config,
  readInstalledTemplate,
  allowProtectedHandoff,
  onPublicRouteObserved,
  timeoutMs,
  observeBackend = createComputeBackendObserver(config.network),
  fetchImpl = fetch,
  now = () => performance.now(),
  wait = (ms = 5000) => new Promise((r) => setTimeout(r, ms)),
}) {
  const { namespace, network, proxyName, profile } = config;
  const read = async (object, { optional = false } = {}) => {
    assert.ok(resources[object.kind], 'Unsupported ingress resource');
    const raw = (
      await kube([
        '--namespace',
        object.namespace ?? object.metadata?.namespace ?? namespace,
        'get',
        resources[object.kind],
        object.name ?? object.metadata.name,
        ...(optional ? ['--ignore-not-found'] : []),
        '-o',
        'json',
      ])
    ).stdout;
    return raw.trim() ? JSON.parse(raw) : undefined;
  };
  const nsUid = async () => JSON.parse((await kube(['get', 'namespace', namespace, '-o', 'json'])).stdout).metadata.uid;
  const inventory = (kind, selector) =>
    readProxyInventory(kube, kind, {
      ...(kind === 'Node' ? {} : { namespace }),
      ...(selector === undefined ? {} : { selector }),
    });
  const pods = (instance) => inventory('Pod', `app.kubernetes.io/instance=${instance}`);
  const until = async (label, check, deadline = now() + timeoutMs) => {
    let pending;
    const withinDeadline = () =>
      assert.ok(
        now() < deadline,
        `Timed out waiting for ${label}; serving capacity retained${pending ? `: ${pending.message}` : ''}`,
      );
    for (;;) {
      withinDeadline();
      let ready;
      try {
        ready = await check();
      } catch (error) {
        if (!(error instanceof ProxyPoolNotReady)) throw error;
        pending = error;
      }
      withinDeadline();
      if (ready) return;
      await wait(Math.min(5000, deadline - now()));
    }
  };
  const publicProbe = async (state, probe, token) => {
    const owner = managedGateSignal();
    owner?.throwIfAborted();
    const route = state.route ?? (await read({ kind: 'HTTPRoute', name: network.routeName }));
    assert.equal(route.spec.hostnames.length, 1);
    const url = new URL(`https://${route.spec.hostnames[0]}`);
    assert.ok(!url.username && !url.password && url.pathname === '/');
    const timeout = AbortSignal.timeout(15000);
    return probeProxyApplicationPaths({
      origin: url,
      fetchImpl,
      signal: owner ? AbortSignal.any([owner, timeout]) : timeout,
      headers: probe ? { 'X-Rivet-Continuity-Probe': token } : {},
    });
  };
  const assertCandidateProxy = (pod) => {
    assertProtectedProxyTemplate(pod, profile);
    assert.equal(
      pod.spec.containers.find((c) => c.name === 'proxy')?.image,
      config.proxyImage,
      'Protected handoff pool is not running the pinned candidate proxy image',
    );
  };
  const healthyPool = async (name, protectedPool, minimum = config.hpaSpec?.minReplicas ?? 2, backendOptions) => {
    const deployment = await read({ kind: 'Deployment', name });
    // Normal release and Deployment names differ; use its exact selector instead.
    const observed = (await pods(deployment.spec.template.metadata.labels['app.kubernetes.io/instance'])).filter((p) =>
      Object.entries(deployment.spec.selector.matchLabels).every(([k, v]) => p.metadata.labels?.[k] === v),
    );
    // Draining predecessors retain ownership checks but cannot supply capacity.
    const selected = observed.filter((p) => !p.metadata.deletionTimestamp);
    if (selected.length < minimum)
      throw new ProxyPoolNotReady(`Proxy Deployment ${name} has ${selected.length}/${minimum} required Pods`);
    if (selected.some((p) => !negReady(p)))
      throw new ProxyPoolNotReady(`Proxy Deployment ${name} has Pods without Ready/NEG readiness`);
    if (new Set(selected.map((p) => p.spec.nodeName)).size < Math.min(minimum, 2))
      throw new ProxyPoolNotReady(`Proxy Deployment ${name} is not spread across two nodes`);
    const sets = await inventory('ReplicaSet');
    const owned = new Set(
      sets
        .filter((r) =>
          r.metadata.ownerReferences?.some(
            (o) => o.controller && o.kind === 'Deployment' && o.uid === deployment.metadata.uid,
          ),
        )
        .map((r) => r.metadata.uid),
    );
    assert.ok(
      observed.every((p) =>
        p.metadata.ownerReferences?.some((o) => o.controller && o.kind === 'ReplicaSet' && owned.has(o.uid)),
      ),
      'Proxy pod is not owned by the captured Deployment',
    );
    const nodes = await inventory('Node');
    const zones = selected.map(
      (p) => nodes.find((n) => n.metadata.name === p.spec.nodeName)?.metadata.labels?.['topology.kubernetes.io/zone'],
    );
    if (zones.some((z) => !z) || new Set(zones).size < Math.min(minimum, 2))
      throw new ProxyPoolNotReady(`Proxy Deployment ${name} is not spread across two provider zones`);
    if (protectedPool) for (const p of selected) assertCandidateProxy(p);
    const service = await read({ kind: 'Service', name });
    const backend = await observeBackend(service, { allowPending: true, ...backendOptions });
    try {
      assertGkeProxyPoolReady(selected, service, backend, { deployment, minimum });
    } catch (error) {
      if (error.code !== 'ERR_ASSERTION') throw error;
      throw new ProxyPoolNotReady(error.message, { cause: error });
    }
    return { deployment, proxyPods: selected, service, backend };
  };
  const io = {
    onPublicRouteObserved,
    readInstalledTemplate,
    allowProtectedHandoff,
    namespaceUid: nsUid,
    read,
    async bridgeAccess(bridge, baseline) {
      const [services, policies] = await readConcurrently([
        () => inventory('Service'),
        () => inventory('NetworkPolicy'),
      ]);
      assert.ok(
        [...services, ...policies].every((item) => !item.metadata.deletionTimestamp),
        'Terminating bridge network resource',
      );
      const access = planProxyBridgeAccess({
        bridge,
        baseline,
        namespace,
        release: config.release,
        services,
        policies,
      });
      if (access.policies.length) {
        await readConcurrently(
          ['create', 'delete'].map((verb) => async () => {
            const result = await kube(['auth', 'can-i', verb, 'networkpolicies.networking.k8s.io']);
            assert.equal(result.stdout.trim(), 'yes', `Bridge NetworkPolicy ${verb} permission is missing`);
          }),
        );
        await readConcurrently(
          access.policies.map((policy) => async () => {
            const admitted = JSON.parse(
              (
                await kube(['create', '--dry-run=server', '-f', '-', '-o', 'json'], {
                  input: JSON.stringify(policy),
                })
              ).stdout,
            );
            assert.deepEqual(admitted.spec, policy.spec, 'Admission changed bridge network permission');
          }),
        );
      }
      return access;
    },
    async baseline({ deadline } = {}) {
      const route = await read({ kind: 'HTTPRoute', name: network.routeName });
      const routes = await inventory('HTTPRoute');
      assert.ok(
        routes.some((item) => item.metadata.uid === route.metadata.uid),
        'Captured proxy route is missing from route inventory',
      );
      assert.ok(
        routes
          .filter((r) =>
            r.spec.rules?.some((rule) =>
              rule.backendRefs?.some((b) => b.name === proxyName && (!b.namespace || b.namespace === namespace)),
            ),
          )
          .every((r) => r.metadata.uid === route.metadata.uid),
        'All public proxy routes must be covered by the handoff',
      );
      const gateway = await read({
        kind: 'Gateway',
        name: network.gatewayName,
        namespace: route.spec.parentRefs?.[0]?.namespace ?? namespace,
      });
      const policy = await read({ kind: 'GCPBackendPolicy', name: network.backendPolicyName });
      let service = await read({ kind: 'Service', name: policy.spec.targetRef.name });
      let deployment = await read({ kind: 'Deployment', name: proxyName });
      const hpa = await read({ kind: 'HorizontalPodAutoscaler', name: proxyName });
      assert.equal(gateway.spec.gatewayClassName, 'gke-l7-regional-external-managed');
      assert.equal(service.metadata.name, proxyName);
      let pool;
      await until(
        'normal serving proxy capacity',
        async () => {
          pool = await healthyPool(proxyName, false);
          return true;
        },
        deadline,
      );
      assert.equal(pool.deployment.metadata.uid, deployment.metadata.uid, 'Proxy Deployment identity changed');
      assert.equal(pool.service.metadata.uid, service.metadata.uid, 'Proxy Service identity changed');
      deployment = pool.deployment;
      service = pool.service;
      const { proxyPods, backend } = pool;
      await readConcurrently(
        proxyPods.map((p) => async () => {
          const include = (
            await kube(['exec', p.metadata.name, '-c', 'proxy', '--', 'cat', '/tmp/nginx/rivet-proxy-timeout.inc'])
          ).stdout;
          const timeout = /proxy_read_timeout\s+(\d+)s;/.exec(include);
          assert.ok(
            timeout && Number(timeout[1]) >= 360,
            'Set installation runtime proxyReadTimeoutSeconds to at least 360 before adopting 300-second continuity',
          );
        }),
      );
      assertGkeProxyBackendHealth(proxyPods, service, backend, { minimumZones: Math.min(hpa.spec.minReplicas, 2) });
      if (config.configName) {
        const existing = await read({ kind: 'ConfigMap', name: config.configName }, { optional: true });
        if (existing) {
          assert.deepEqual(JSON.parse(existing.data.profile), profile, 'Installed continuity profile changed');
          assert.deepEqual(JSON.parse(existing.data.network), network, 'Installed ingress identities changed');
          for (const p of [...proxyPods, deployment.spec.template]) assertProtectedProxyTemplate(p, profile);
          assert.ok(
            backend.backendServiceDrainSeconds >= profile.backendServiceDrainSeconds &&
              policy.spec.default?.connectionDraining?.drainingTimeoutSec >= profile.backendServiceDrainSeconds,
            'Adopted provider drain has regressed',
          );
        }
      }
      return { namespaceUid: await nsUid(), route, gateway, policy, service, deployment, hpa, proxyPods, ...backend };
    },
    async admit(resource) {
      return JSON.parse(
        (await kube(['create', '--dry-run=server', '-f', '-', '-o', 'json'], { input: JSON.stringify(resource) }))
          .stdout,
      );
    },
    async create(resource) {
      await kube(['create', '-f', '-'], { input: JSON.stringify(resource) });
    },
    async beforeCreate(resource, state) {
      if (resource.kind !== 'Deployment') return;
      await until('bridge NEG discovery before Pod admission', async () => {
        const service = await read({ kind: 'Service', name: state.name });
        const status = JSON.parse(service.metadata.annotations?.['cloud.google.com/neg-status'] ?? '{}');
        return status.zones?.length >= 1 && Object.keys(status.network_endpoint_groups ?? {}).length === 1;
      });
    },
    async ready(state) {
      await until('protected bridge proxy capacity', () =>
        healthyPool(state.name, true, state.bridgeReplicas, { awaitingBridgePolicy: !state.mutations?.bridge }),
      );
    },
    async sourceReady(state) {
      await until('normal HPA reaches the protected handoff floor', () =>
        healthyPool(proxyName, false, state.bridgeReplicas),
      );
    },
    async normalReady(_config, state) {
      await until('protected current normal proxy capacity', () => healthyPool(proxyName, true, state.bridgeReplicas));
    },
    async observe({ state, target, probe, token, allowUpdating = false, settled = false }) {
      // Bind the very Service passed to Compute. A preceding owner check and
      // the subsequent health read are separate Kubernetes observations.
      const servingService = async (pool) => {
        const bound =
          pool === 'bridge'
            ? state.entries.find((e) => e.desired.kind === 'Service')
            : state.bindings.find((b) => b.kind === 'Service' && b.name === proxyName);
        const service = await read({ kind: 'Service', name: pool === 'bridge' ? state.name : proxyName });
        assert.ok(
          bound?.uid && service.metadata.uid === bound.uid && !service.metadata.deletionTimestamp,
          'Proxy Service identity changed',
        );
        return service;
      };
      const service = await servingService(target);
      const [backend, observedPods, routedTo, sets, deployment, oldBackend] = await readConcurrently([
        () => observeBackend(service),
        () => pods(target === 'bridge' ? state.name : config.release),
        () => publicProbe(state, probe, token),
        () => inventory('ReplicaSet'),
        () => read({ kind: 'Deployment', name: target === 'bridge' ? state.name : proxyName }),
        ...(target === 'bridge' ? [async () => observeBackend(await servingService('normal'))] : []),
      ]);
      const selected = observedPods.filter((p) =>
        Object.entries(service.spec.selector).every(([key, value]) => p.metadata.labels?.[key] === value),
      );
      const expectedUid =
        target === 'bridge'
          ? state.entries.find((entry) => entry.desired.kind === 'Deployment').uid
          : state.bindings.find((bound) => bound.kind === 'Deployment' && bound.name === proxyName).uid;
      assert.equal(deployment.metadata.uid, expectedUid, 'Proxy Deployment identity changed');
      const ownedSets = new Set(
        sets
          .filter((set) =>
            set.metadata.ownerReferences?.some(
              (owner) => owner.controller && owner.kind === 'Deployment' && owner.uid === expectedUid,
            ),
          )
          .map((set) => set.metadata.uid),
      );
      assert.ok(
        selected.every((pod) =>
          pod.metadata.ownerReferences?.some(
            (owner) => owner.controller && owner.kind === 'ReplicaSet' && ownedSets.has(owner.uid),
          ),
        ),
        'Proxy pod is not owned by the captured Deployment',
      );
      const current = selected.filter((pod) => !pod.metadata.deletionTimestamp);
      const frozen = state.hpaFreezeIntent && !state.hpaRestoreIntent;
      const minimum = frozen ? state.bridgeReplicas : config.hpaSpec?.minReplicas ?? 2;
      if (allowUpdating) {
        assert.ok(
          backend.backendServiceDrainSeconds >= profile.backendServiceDrainSeconds,
          'Adopted provider drain has regressed',
        );
        assertGkeProxyServingFloor(current, service, backend, minimum);
        if (!(deployment.status?.availableReplicas >= minimum))
          throw new ProxyPoolNotReady('Proxy rollout is waiting for available serving capacity');
      } else if (frozen || settled) {
        // Retain the frozen floor across both propagation/drain windows and owner
        // retirement. A successful probe can come from a much smaller pool.
        assertGkeProxyPoolReady(current, service, backend, { deployment, minimum });
        if (frozen) current.forEach(assertCandidateProxy);
      } else
        assertGkeProxyBackendHealth(current, service, backend, {
          minimumZones: Math.min(minimum, 2),
        });
      // The old backend must have received its longer drain before switching.
      const original = target === 'bridge' ? oldBackend : backend;
      return {
        healthy: true, // The configured current-Pod serving floor was verified above.
        backendServiceDrainSeconds: Math.min(backend.backendServiceDrainSeconds, original.backendServiceDrainSeconds),
        routedTo,
      };
    },
    async patch(current, spec, annotations) {
      const args = ['--namespace', current.metadata.namespace, 'patch', resources[current.kind], current.metadata.name];
      const changes = [
        { op: 'replace', path: '/spec', value: spec },
        { op: 'add', path: '/metadata/annotations', value: annotations },
      ];
      if (current.kind === 'HorizontalPodAutoscaler') return sendGuardedPatch(kube, args, current, changes);
      await kube([
        ...args,
        '--type=json',
        '-p',
        JSON.stringify([
          { op: 'test', path: '/metadata/uid', value: current.metadata.uid },
          { op: 'test', path: '/metadata/resourceVersion', value: current.metadata.resourceVersion },
          ...changes,
        ]),
      ]);
    },
    async remove(current) {
      const resource = resources[current.kind].split('.')[0];
      const uri = `${paths[current.kind]}/namespaces/${namespace}/${resource}/${current.metadata.name}`;
      await kube(['delete', '--raw', uri, '-f', '-'], {
        input: JSON.stringify({
          apiVersion: 'v1',
          kind: 'DeleteOptions',
          preconditions: { uid: current.metadata.uid, resourceVersion: current.metadata.resourceVersion },
          propagationPolicy: 'Foreground',
        }),
      });
    },
    async absent(entry) {
      await until('owned bridge deletion', async () => {
        const live = await read(entry.desired, { optional: true });
        if (live) {
          assert.equal(live.metadata.uid, entry.uid, 'A replacement bridge object must not be deleted');
          return false;
        }
        if (entry.desired.kind === 'Deployment') {
          const remaining = await pods(entry.desired.metadata.name);
          assert.ok(
            remaining.every((p) => p.metadata.annotations?.[marker] === entry.desired.metadata.annotations[marker]),
            'Foreign bridge pod found',
          );
          return remaining.length === 0;
        }
        return true;
      });
    },
  };
  const transition = createProxyContinuityTransition({ config, io, timeoutMs, now, wait });
  return {
    ...transition,
    async verify(operation, options) {
      // Re-observe only recoverable capacity loss. Each pass revalidates the
      // lease, captured owners, routing and public/backend health before any
      // further retirement. Never replay a transition mutation here.
      await until(
        'proxy serving capacity before owner retirement',
        async () => {
          await transition.verify(operation, options);
          return true;
        },
        now() + Math.min(timeoutMs, 300000),
      );
    },
    async inspect({ timeoutMs: inspectionTimeoutMs = timeoutMs } = {}) {
      assert.ok(
        Number.isSafeInteger(inspectionTimeoutMs) && inspectionTimeoutMs > 0 && inspectionTimeoutMs <= timeoutMs,
        'Proxy inspection requires a positive timeout within its operation deadline',
      );
      const deadline = now() + inspectionTimeoutMs;
      const baseline = await io.baseline({ deadline });
      assert.ok(now() < deadline, 'Timed out inspecting protected proxy availability');
      assertProxyContinuityBaseline(baseline, config);
      let protectedProxies = true;
      try {
        for (const p of [...baseline.proxyPods, baseline.deployment.spec.template])
          assertProtectedProxyTemplate(p, config.profile);
      } catch {
        protectedProxies = false;
      }
      let bridgeAccess;
      if (
        await requiresProxyBridge(baseline, config, protectedProxies, io, Math.max(0, Math.floor(deadline - now())))
      ) {
        const bridge = buildProxyBridge(baseline, config, '00000000-0000-4000-8000-000000000000');
        const access = await io.bridgeAccess(bridge, baseline);
        bridgeAccess = {
          policies: access.policies.length,
          upstreamServices: access.basis.services.map((service) => service.uid),
        };
      }
      assert.ok(now() < deadline, 'Timed out inspecting protected proxy availability');
      return {
        protocol: 1,
        profile: config.profile,
        namespaceUid: baseline.namespaceUid,
        routeUid: baseline.route.metadata.uid,
        policyUid: baseline.policy.metadata.uid,
        gatewayUid: baseline.gateway.metadata.uid,
        proxyUid: baseline.deployment.metadata.uid,
        proxyPodUids: baseline.proxyPods.map((p) => p.metadata.uid),
        hpaUid: baseline.hpa.metadata.uid,
        actualBackendServiceDrainSeconds: baseline.backendServiceDrainSeconds,
        policyBackendServiceDrainSeconds: baseline.policy.spec.default?.connectionDraining?.drainingTimeoutSec ?? 0,
        protectedProxies,
        ...(bridgeAccess ? { bridgeAccess } : {}),
        workloadMutations: false,
      };
    },
  };
}
