import { stagingReleasePair as pair } from './test-fixtures/release-pair.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { RuntimeControlLocalGate } from './kubernetes-runtime-control-local.mjs';
import { ManagedReleaseGate } from './kubernetes-managed-release-gate.mjs';
import { resolveHelmBinOrThrow } from './lib/k8s-tools.mjs';
import {
  runOrdinaryRuntimeUpgrade,
  assertRuntimeUpgradePair,
  runtimeQualificationPurpose,
  assertOrdinaryRuntimePods,
  waitForOrdinaryRuntime,
} from './lib/runtime-upgrade-qualification.mjs';

import { assertOrdinaryRuntimeResources, ordinaryRuntimeReplicaBounds } from './lib/ha-release-evidence.mjs';
import { autoscalerPolicy, autoscalerPolicyDigest } from './lib/execution-autoscaler.mjs';

const rootDir = fileURLToPath(new URL('../../../', import.meta.url));
function pods(images, replicas = {}) {
  return Object.entries({ proxy: 2, web: 1, backend: 1, execution: 2, autoscaler: 1, ...replicas }).flatMap(
    ([role, count]) =>
      Array.from({ length: count }, (_, ordinal) => ({
        metadata: { uid: `${role}-${ordinal}`, labels: { 'app.kubernetes.io/component': role } },
        status: { conditions: [{ type: 'Ready', status: 'True' }] },
        spec: {
          containers: [
            {
              name: role === 'execution' ? 'api' : role,
              image: `${images[['backend', 'execution', 'autoscaler'].includes(role) ? 'api' : role].repository}@${images[['backend', 'execution', 'autoscaler'].includes(role) ? 'api' : role].digest}`,
            },
          ],
        },
      })),
  );
}

test('ordinary default pins predecessor/schema/policy; adoption remains a separate explicit purpose', () => {
  const { previous, candidate } = pair();
  assert.equal(runtimeQualificationPurpose(), 'ordinary-upgrade');
  assert.equal(runtimeQualificationPurpose('adoption'), 'adoption');
  assert.throws(() => runtimeQualificationPurpose('typo'));
  assertRuntimeUpgradePair(previous, candidate);
  const wrong = structuredClone(candidate);
  wrong.lineage.predecessor.manifestDigest = 'sha256:' + 'c'.repeat(64);
  assert.throws(() => assertRuntimeUpgradePair(previous, wrong));
  const gate = Object.create(RuntimeControlLocalGate.prototype);
  gate.config = {
    images: candidate.images,
    previousManifest: previous,
    candidateManifest: candidate,
    managedWorkflowSchema: candidate.database.managedWorkflowSchema,
    runtimeEdgeProfile: 'compact',
    runtimeQualificationPurpose: 'ordinary-upgrade',
    registry: { secretName: 'fixture' },
  };
  const values = gate.values(Object.fromEntries(Object.entries(previous.images).reverse()));
  assert.deepEqual(values.replicaCount, { proxy: 2, web: 1, backend: 1, execution: 2 });
  assert.equal(values.ha.controlPlane.mode, 'singleton');
  assert.equal(values.autoscaling.executionController.enabled, true);
  assert.deepEqual(values.resources.execution.requests, { cpu: '500m', memory: '1Gi' });
  assert.deepEqual(values.resources.backend.requests, { cpu: '500m', memory: '1Gi' });
  values.resources.execution.requests.cpu = '1m';
  assert.equal(
    gate.values(previous.images).resources.execution.requests.cpu,
    '500m',
    'fixture overrides must not mutate the cached chart defaults',
  );
  assert.deepEqual(values.autoscaling.proxy, {
    enabled: true,
    minReplicas: 2,
    maxReplicas: 4,
    targetCPUUtilizationPercentage: 75,
  });
  assert.equal(values.workflowSchema.compatibility.maximumVersion, previous.database.managedWorkflowSchema.version);
  assert.throws(() => gate.values({ ...candidate.images, api: previous.images.api }), /exact ordinary/);
  for (const policy of [{ minReplicas: 3 }, { maxReplicas: 2 }]) {
    gate.config.runtimeAutoscalerPolicy = policy;
    assert.throws(() => gate.values(previous.images), /baseline|surge/);
  }
  assertOrdinaryRuntimePods(pods(previous.images), previous.images, { baseline: true });
  const incomplete = pods(previous.images).slice(1);
  assert.throws(() => assertOrdinaryRuntimePods(incomplete), /floor/);
  assert.throws(() =>
    assertOrdinaryRuntimePods([...pods(previous.images), pods(previous.images)[0]], previous.images, {
      baseline: true,
    }),
  );
});

test('rendered ordinary scope rejects topology, suspended controller and proxy HPA drift', () => {
  const counts = { backend: 1, web: 1, proxy: 2, execution: 2, autoscaler: 1 };
  const resources = Object.entries(counts).map(([role, count]) => ({
    kind: ['backend', 'execution'].includes(role) ? 'StatefulSet' : 'Deployment',
    metadata: { name: role, labels: { 'app.kubernetes.io/component': role } },
    spec: {
      replicas: count,
      template: {
        spec: {
          containers: [
            {
              name: role,
              env:
                role === 'backend'
                  ? [{ name: 'RIVET_HA_CONTROL_PLANE_MODE', value: 'singleton' }]
                  : role === 'autoscaler'
                    ? [{ name: 'RIVET_AUTOSCALER_CONFIG', value: JSON.stringify({ policy: {} }) }]
                    : [],
            },
          ],
        },
      },
    },
  }));
  resources.push({
    kind: 'HorizontalPodAutoscaler',
    spec: {
      scaleTargetRef: { name: 'proxy', kind: 'Deployment', apiVersion: 'apps/v1' },
      minReplicas: 2,
      maxReplicas: 4,
      metrics: [
        { type: 'Resource', resource: { name: 'cpu', target: { type: 'Utilization', averageUtilization: 75 } } },
      ],
    },
  });
  const proof = { protocol: 2, autoscalerPolicyDigest: autoscalerPolicyDigest({}) };
  assertOrdinaryRuntimeResources(proof, resources);
  const single = structuredClone(resources);
  single.find((r) => r.metadata?.name === 'proxy').spec.replicas = 1;
  single.find((r) => r.kind === 'HorizontalPodAutoscaler').spec.minReplicas = 1;
  assertOrdinaryRuntimeResources(proof, single);
  const grown = structuredClone(resources);
  grown.find((r) => r.metadata?.name === 'execution').spec.replicas = 7;
  grown.find((r) => r.metadata?.name === 'proxy').spec.replicas = 4;
  assertOrdinaryRuntimeResources(proof, grown);
  grown.find((r) => r.metadata?.name === 'execution').spec.replicas = 11;
  assert.throws(() => assertOrdinaryRuntimeResources(proof, grown), /policy/);
  const suspended = structuredClone(resources);
  suspended[4].spec.replicas = 0;
  assert.throws(() => assertOrdinaryRuntimeResources(proof, suspended), /baseline/);
  const drift = structuredClone(resources);
  drift.at(-1).spec.maxReplicas = 6;
  assert.throws(() => assertOrdinaryRuntimeResources(proof, drift), /HPA/);
  assert.throws(() => assertOrdinaryRuntimeResources(proof, resources.slice(0, -1)), /HPA/);
  for (const role of ['backend', 'autoscaler']) {
    const misleading = structuredClone(resources);
    const containers = misleading.find((r) => r.metadata?.name === role).spec.template.spec.containers;
    containers.push({ ...structuredClone(containers[0]), name: 'unrelated-sidecar' });
    containers[0].env = [];
    assert.throws(() => assertOrdinaryRuntimeResources(proof, misleading), /topology|policy/);
  }
});

test('focused settlement accepts approved growth and rejects unhealthy, unfinished or foreign extra owners', async () => {
  const { previous, candidate } = pair(),
    policy = autoscalerPolicy({ maxReplicas: 7 });
  const replicaBounds = ordinaryRuntimeReplicaBounds(policy),
    grown = () => pods(previous.images, { proxy: 4, execution: 7 });
  assert.deepEqual(assertOrdinaryRuntimePods(grown(), previous.images, { baseline: true, replicaBounds }), {
    proxy: 4,
    web: 1,
    backend: 1,
    execution: 7,
    autoscaler: 1,
  });
  let observations = 0;
  const gate = {
    operation: { qualification: { tier: 'focused' }, policy },
    pods: async () => {
      observations++;
      return grown();
    },
  };
  const capacity = await waitForOrdinaryRuntime(gate, previous.images, async (_name, check) =>
    assert.equal(await check(), true),
  );
  assert.equal(observations, 1, 'Healthy growth must not wait for scale-down');
  assert.equal(capacity.execution, 7);
  for (const replicas of [
    { proxy: 1 },
    { proxy: 5 },
    { execution: 1 },
    { execution: 8 },
    { backend: 2 },
    { autoscaler: 0 },
  ])
    assert.throws(
      () => assertOrdinaryRuntimePods(pods(previous.images, replicas), previous.images, { replicaBounds }),
      /floor|bounds/,
    );
  for (const change of [
    (p) => {
      p.at(-1).status.conditions = [];
    },
    (p) => {
      p[3].status.conditions = [];
    },
    (p) => {
      p[3].metadata.deletionTimestamp = new Date().toISOString();
    },
    (p) => {
      p[3].spec.containers[0].image = `${candidate.images.proxy.repository}@${candidate.images.proxy.digest}`;
    },
    (p) => {
      p[3].metadata.uid = p[0].metadata.uid;
    },
    (p) => {
      p[3].metadata.labels['app.kubernetes.io/component'] = 'foreign';
    },
  ]) {
    const invalid = grown();
    change(invalid);
    assert.throws(() => assertOrdinaryRuntimePods(invalid, previous.images, { replicaBounds }));
  }
  for (const missing of [undefined, [], {}, { minReplicas: 2 }, { minReplicas: 2, maxReplicas: '7' }])
    assert.throws(() => ordinaryRuntimeReplicaBounds(missing), /policy is missing/);
});

test('fixture admission waits for the actual predecessor owners, not Helm completion or an unrelated sidecar image', async () => {
  const { previous, candidate } = pair();
  let reads = 0;
  const gate = {
    pods: async () => {
      const result = pods(previous.images);
      if (++reads === 1) result[0].status.conditions[0].status = 'False';
      return result;
    },
  };
  await waitForOrdinaryRuntime(gate, previous.images, async (_name, check) => {
    assert.equal(await check(), false);
    assert.equal(await check(), true);
  });
  assert.equal(reads, 2);
  const wrong = pods(previous.images);
  wrong[0].spec.containers.push({ name: 'sidecar', image: wrong[0].spec.containers[0].image });
  wrong[0].spec.containers[0].image = `${candidate.images.proxy.repository}@${candidate.images.proxy.digest}`;
  assert.throws(() => assertOrdinaryRuntimePods(wrong, previous.images, { baseline: true }), /image/);
});

test('real Helm render keeps seven owners, live autoscalers and installed schema bounds', async (t) => {
  const { previous, candidate } = pair();
  const artifactsDir = await fs.mkdtemp(path.join(os.tmpdir(), 'rivet-ordinary-render-'));
  t.after(() => fs.rm(artifactsDir, { recursive: true, force: true }));
  const gate = Object.create(RuntimeControlLocalGate.prototype);
  gate.config = {
    release: 'rivet-ordinary-test',
    namespace: 'rivet-runtime-control-test',
    artifactsDir,
    images: candidate.images,
    previousManifest: previous,
    candidateManifest: candidate,
    managedWorkflowSchema: candidate.database.managedWorkflowSchema,
    runtimeEdgeProfile: 'compact',
    runtimeQualificationPurpose: 'ordinary-upgrade',
    registry: { secretName: 'registry' },
  };
  gate.helmBin = resolveHelmBinOrThrow(rootDir);
  for (const manifest of [previous, candidate]) {
    const resources = await gate.resources(gate.values(manifest.images), manifest.source.sha);
    for (const protocol of [2, 5]) {
      const proof = { protocol, autoscalerPolicyDigest: autoscalerPolicyDigest({}) };
      assertOrdinaryRuntimeResources(proof, resources);
      const invalid = structuredClone(resources);
      invalid.find(
        (r) => r.kind === 'Deployment' && r.metadata.labels['app.kubernetes.io/component'] === 'proxy',
      ).spec.replicas = 1;
      assert.throws(() => assertOrdinaryRuntimeResources(proof, invalid), /seven|replica|runtime|workload/i);
    }
  }
});

// This crosses real HTTP plus the rollout/probe adapter boundary, not real
// Kubernetes. Staging owns the actual image/topology transition.
for (const scenario of [
  'pass',
  '502',
  'missing-recording',
  'storage-drift',
  'aborted',
  'overlap',
  'overlap-failure',
  'browser-startup-report-failure',
  'late-observer-report-failure',
  'focused',
  'focused-retained',
  'focused-proxy-settings',
  'focused-proxy-recovery',
  'focused-proxy-zero',
  'focused-502',
  'focused-missing-recording',
  'focused-slow-web',
  'focused-grown',
  'focused-grown-parallel',
  'focused-synthetic-stop',
  'focused-truncated-web',
  'focused-cohort-failure',
  'focused-close-failure',
  'focused-502-close-failure',
  'focused-late-growth',
  'focused-late-image-drift',
  'focused-service-config-change',
  'focused-claim-resize',
  'focused-service-address-drift',
  'focused-storage-volume-drift',
  'focused-service-uid-drift',
]) {
  test(`ordinary observation keeps a single truthful window: ${scenario}`, { timeout: 20_000 }, async (t) => {
    const { previous, candidate } = pair();
    const browserCalls = [];
    const startupFailure = Object.freeze(Error('browser sign-in failed'));
    const reportFailure = Error('terminal report write failed');
    const observerFailure = Error('observer failed during cleanup');
    let cleanupStarted = false,
      acknowledgeFailure;
    const failureObserved = new Promise((resolve) => {
      acknowledgeFailure = resolve;
    });
    if (['pass', 'aborted'].includes(scenario))
      t.after(() => {
        assert.equal(browserCalls[0], 'start');
        assert.equal(browserCalls.at(-1), 'close');
        assert.equal(browserCalls.includes('finish'), scenario === 'pass');
      });
    const overlap = scenario.startsWith('overlap'),
      focused = scenario.startsWith('focused'),
      variant = focused
        ? [
            'focused',
            'focused-retained',
            'focused-proxy-settings',
            'focused-proxy-recovery',
            'focused-grown',
            'focused-grown-parallel',
            'focused-late-growth',
          ].includes(scenario)
          ? 'pass'
          : scenario === 'focused-502-close-failure'
            ? '502'
            : scenario.slice(8)
        : scenario === 'late-observer-report-failure'
          ? 'pass'
          : scenario,
      developerCalls = [];
    const archive = Buffer.from('immutable-fixture-archive');
    let failing = false,
      images = previous.images,
      storageUid = 'original',
      storageVolume = 'original-volume',
      storageSize = '1Gi',
      serviceUid = 'original-service',
      serviceAddress = '10.0.0.1',
      servicePort = 8080,
      rolls = 0,
      independence = 0,
      continuityFinished = false;
    let continuityClosed = false,
      cohortStarts = 0,
      rollCompleted = false,
      closeFailed = false,
      dispatchedRequests = 0;
    let proxySettingsPrepared = false;
    let proxyRecoveryArmed = false,
      proxyRecoverySampled = false;
    const requests = [],
      artifacts = new Map(),
      captures = [];
    const failureNotifications = [];
    const controller = new AbortController();
    let failedRequestObserved;
    const failedRequest = new Promise((resolve) => (failedRequestObserved = resolve));
    // Keep real HTTP and request deadlines; shorten only the one-second web
    // sampling pause so the complete 100-response window is testable locally.
    const nativeSetTimeout = globalThis.setTimeout;
    t.mock.method(globalThis, 'setTimeout', (callback, ms, ...args) =>
      nativeSetTimeout(callback, ms === 1000 ? 1 : ms, ...args),
    );
    const server = createServer((req, res) => {
      requests.push({ id: req.headers['x-rivet-ha-probe-id'], method: req.method, route: req.url });
      if (scenario === 'focused-proxy-settings' && !proxySettingsPrepared) {
        res.writeHead(503);
        return res.end('Proxy configuration is still reloading');
      }
      if (req.url.endsWith('/download')) return res.end(archive);
      if (variant === 'slow-web' && req.url === '/apps/release-gate-web-app')
        return nativeSetTimeout(() => res.end('Managed release gate app'), 60);
      if (failing && variant === 'truncated-web' && req.url === '/apps/release-gate-web-app') {
        res.writeHead(200, { 'content-type': 'text/html', 'content-length': 10000 });
        res.write('Managed release gate app');
        return setImmediate(() => res.destroy());
      }
      if (failing && variant !== 'truncated-web' && req.method === 'POST') {
        res.writeHead(502, { server: 'nginx', 'content-type': 'text/html' });
        return res.end('<html>Bad gateway</html>');
      }
      res.end(req.method === 'POST' ? JSON.stringify({ output: 'ok' }) : 'Managed release gate app');
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => {
      server.closeAllConnections();
      server.close();
    });
    const baseUrl = `http://127.0.0.1:${server.address().port}`;
    const probes = {
      background: [],
      bundle: { id: 'bundle', archiveHash: createHash('sha256').update(archive).digest('hex') },
      prepare: async (options) => assert.equal(options.embeddedMaintenance, overlap ? true : 'singleton'),
      beforeRetirement: async (pod) => probes.background.push({ uid: pod.uid }),
      afterWithdrawal: async (pod) => {
        const accepted = probes.background.find((p) => p.uid === pod.uid);
        if (variant !== 'missing-recording' && accepted) accepted.recordingId = pod.uid;
      },
    };
    const gate = {
      edgeProfile: 'compact',
      purpose: 'ordinary-upgrade',
      config: { images },
      secrets: { rivetKey: 'local-test-only-key' },
      assertLocalContext: async () => {},
      pods: async () => {
        if (closeFailed) throw Error('fixture observer stopped after cleanup failure');
        if (cleanupStarted && scenario === 'late-observer-report-failure') {
          acknowledgeFailure();
          throw observerFailure;
        }
        const grown =
          scenario.startsWith('focused-grown') || (continuityFinished && scenario.startsWith('focused-late-'));
        const observed = pods(images, grown ? { proxy: 4, execution: 3 } : {});
        if (proxyRecoveryArmed && !proxyRecoverySampled) {
          proxyRecoverySampled = true;
          let retained = false;
          return observed.filter((p) => {
            if (p.metadata.labels['app.kubernetes.io/component'] !== 'proxy') return true;
            if (scenario === 'focused-proxy-zero' || retained) return false;
            retained = true;
            return true;
          });
        }
        if (continuityFinished && scenario === 'focused-late-image-drift')
          observed[3].spec.containers[0].image = `${previous.images.proxy.repository}@${previous.images.proxy.digest}`;
        return observed;
      },
      kube: async () => ({
        stdout: JSON.stringify({
          items: [
            {
              kind: 'PersistentVolumeClaim',
              metadata: { name: 'restore', uid: storageUid },
              spec: { volumeName: storageVolume, resources: { requests: { storage: storageSize } } },
            },
            {
              kind: 'Service',
              metadata: { name: 'proxy', uid: serviceUid },
              spec: { clusterIP: serviceAddress, ports: [{ port: 80, targetPort: servicePort }] },
            },
          ],
        }),
      }),
      requestWorkflow: async function (...args) {
        dispatchedRequests++;
        try {
          return await ManagedReleaseGate.prototype.requestWorkflow.apply(this, args);
        } catch (error) {
          failedRequestObserved();
          throw error;
        }
      },
      roll: async (_images, singleton, hooks) => {
        rolls++;
        assert.equal(singleton, true);
        if (['focused-proxy-recovery', 'focused-proxy-zero'].includes(scenario)) {
          proxyRecoveryArmed = true;
          while (!proxyRecoverySampled) await new Promise((resolve) => nativeSetTimeout(resolve, 5));
        }
        failing = variant === '502';
        if (failing) {
          await failedRequest;
          await new Promise(setImmediate); // Let traffic record the response before the checkpoint.
        }
        const parallelPool = [
          'focused-grown-parallel',
          'focused-synthetic-stop',
          'focused-truncated-web',
          'focused-cohort-failure',
        ].includes(scenario);
        for (const ordinal of parallelPool ? [0, 1, 2] : [0, 1]) {
          const pod = { name: `fixture-ha-execution-${ordinal}`, uid: `owner-${ordinal}` };
          await hooks.beforeRetirement(pod, { parallelPool });
          await hooks.afterWithdrawalAcknowledged(pod, { uid: pod.uid });
          assert.ok(
            !probes.background.some((entry) => entry.uid === pod.uid),
            'background must not compete with routed public traffic',
          );
          await hooks.afterRoutingWithdrawal(pod, { parallelPool });
          if (
            ['focused-synthetic-stop', 'focused-truncated-web', 'focused-cohort-failure'].includes(scenario) &&
            ordinal === 0
          ) {
            if (variant === 'cohort-failure') {
              gate.continuityProbes.failures.push({ stage: 'execution-retirement', name: 'Error' });
              gate.continuityProbes.onFailure?.();
            } else {
              failing = true;
              await failedRequest;
            }
            await new Promise(setImmediate);
            const dispatchedAtFailure = dispatchedRequests;
            await new Promise((resolve) => nativeSetTimeout(resolve, 50));
            assert.equal(dispatchedRequests, dispatchedAtFailure, 'No new short requests after the first failure');
            assert.equal(continuityClosed, true);
          }
          await hooks.afterWithdrawal(pod);
        }
        images = candidate.images;
        rollCompleted = true;
        if (scenario === 'storage-drift') storageUid = 'replacement';
        if (variant === 'service-config-change') servicePort = 9090;
        if (variant === 'claim-resize') storageSize = '2Gi';
        if (variant === 'service-address-drift') serviceAddress = '10.0.0.2';
        if (variant === 'storage-volume-drift') storageVolume = 'different-volume';
        if (variant === 'service-uid-drift') serviceUid = 'different-service';
        if (scenario === 'aborted') controller.abort(Error('Qualification deadline reached'));
        if (parallelPool) return { executionPools: true, executionPool: { plan: { previous: { replicas: 3 } } } };
      },
      assertAutoscalerActive: async () => ({ policyDigest: autoscalerPolicyDigest({}) }),
      waitForDeveloperRoute: async () => {},
      isolateRuntime: async () => {
        assert.equal(focused, false, 'Focused rollout must not remove developer services or force another proxy roll');
        if (overlap) assert.deepEqual(developerCalls, ['adopt', 'roll', 'finish', 'close']);
        independence++;
        return { browser: true, schedule: true };
      },
      artifact: async (name, value) => {
        if (
          ['browser-startup-report-failure', 'late-observer-report-failure'].includes(scenario) &&
          name === 'runtime-ordinary-upgrade-report.json'
        )
          throw reportFailure;
        artifacts.set(name, value);
      },
      onQualificationFailure: async (details) => {
        failureNotifications.push(details);
        if (scenario === 'focused-cohort-failure') throw Error('fixture progress write failed');
      },
      capture: async (name) => captures.push(name),
    };
    if (focused) {
      gate.operation = { qualification: { tier: 'focused' }, policy: autoscalerPolicy({}) };
      if (scenario === 'focused-retained') {
        gate.operation.retainedApplication = {};
        gate.operation.expiresAt = new Date(Date.now() + 120000).toISOString();
      }
      if (scenario === 'focused-grown-parallel') {
        gate.operation.executionPools = true;
        gate.prepareExecutionBaseline = async () => {
          assert.ok(!requests.some((request) => request.id), 'Prepare three workers before protected traffic starts');
        };
      }
      gate.continuityProbes = {
        failures: [],
        diagnostics() {
          return { protocol: 1, requests: [], failures: structuredClone(this.failures) };
        },
        prepareProxySettings: async () => {
          assert.ok(!requests.some((r) => r.id), 'Configure the proxy before starting protected traffic');
          proxySettingsPrepared = true;
        },
        prepare: async () => {},
        observeExecutionWithdrawal: (pod, status) => assert.equal(status.uid, pod.uid),
        startCohort: async (stage) => {
          assert.equal(continuityClosed, false, 'No new protected cohort after failure');
          cohortStarts++;
          assert.equal(stage, 'execution-retirement');
        },
        stopAdmission: () => {
          continuityClosed = true;
        },
        finish: async () => {
          continuityFinished = true;
          return { protocol: 4 };
        },
        close: async () => {
          if (scenario.endsWith('close-failure')) {
            closeFailed = true;
            throw Error('fixture continuity cleanup failed');
          }
        },
      };
    }
    if (scenario === 'late-observer-report-failure')
      gate.continuityProbes = {
        failures: [],
        prepareProxySettings: async () => {},
        prepare: async () => {},
        startCohort: async () => {},
        observeExecutionWithdrawal: () => {},
        stopAdmission: () => {},
        finish: async () => ({ protocol: 4 }),
        close: async () => {
          cleanupStarted = true;
          await failureObserved;
        },
        diagnostics: () => ({ protocol: 1, requests: [], failures: [] }),
      };
    const until = async (_name, check) => {
      const attempts = continuityFinished && scenario === 'focused-late-image-drift' ? 3 : 2000;
      for (let i = 0; i < attempts; i++) {
        if (await check()) return;
        await new Promise((r) => setTimeout(r, 5));
      }
      throw Error('fixture timeout');
    };
    const work = runOrdinaryRuntimeUpgrade({
      gate,
      previous,
      candidate,
      probes,
      baseUrl,
      until,
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]),
      // Force the checkpoint to see a real 502 before the observer's next tick.
      sampleIntervalMs: ['502', 'cohort-failure'].includes(variant) ? 500 : 5,
      ...(['pass', 'aborted', 'browser-startup-report-failure', 'late-observer-report-failure'].includes(scenario)
        ? {
            startBrowserContinuity: async () => {
              browserCalls.push('start');
              if (scenario === 'browser-startup-report-failure') throw startupFailure;
              return {
                resume: async () => {
                  browserCalls.push('resume');
                },
                finish: async () => {
                  assert.equal(rollCompleted, true, 'Post-save run must wait for actual replacement');
                  browserCalls.push('finish');
                  return { observed: true };
                },
                close: async () => {
                  browserCalls.push('close');
                },
              };
            },
          }
        : {}),
      ...(overlap
        ? {
            prepareDeveloperOverlap: async () => {
              developerCalls.push('adopt');
            },
            startDeveloperOverlap: async () => ({
              roll: async (callbacks) => {
                developerCalls.push('roll');
                await gate.roll(candidate.images, true, callbacks);
              },
              finish: async () => {
                developerCalls.push('finish');
                if (scenario === 'overlap-failure') throw Error('browser continuity failed');
                return { observed: true };
              },
              close: async () => {
                developerCalls.push('close');
              },
            }),
          }
        : {}),
    });
    if (scenario === 'late-observer-report-failure') {
      await assert.rejects(
        work,
        (error) =>
          error instanceof AggregateError &&
          error.cause === observerFailure &&
          error.errors.includes(observerFailure) &&
          error.errors.includes(reportFailure),
      );
      assert.equal(rolls, 1);
      return;
    }
    if (scenario === 'browser-startup-report-failure') {
      await assert.rejects(
        work,
        (error) =>
          error instanceof AggregateError && error.cause === startupFailure && error.errors.includes(reportFailure),
      );
      assert.equal(rolls, 0, 'Startup failure must not install the candidate');
      assert.deepEqual(browserCalls, ['start']);
      assert.ok(captures.includes('ordinary-upgrade-failure'));
      return;
    }
    if (['pass', 'slow-web', 'service-config-change', 'claim-resize'].includes(variant) || scenario === 'overlap') {
      const report = await work;
      assert.equal(report.outcome, 'passed');
      assert.equal(report.qualification, 'local-functional-only');
      assert.ok(report.workflow.samples >= 100);
      assert.ok(report.web.samples >= 100, 'Workflow completions cannot stand in for the independent web samples');
      assert.equal(report.workflow.failures.length, 0);
      if (scenario === 'focused-retained') {
        assert.equal(report.workflow.probeBudget.maximum, 300);
        assert.ok(report.workflow.samples <= 300);
      }
      assert.equal(independence, focused ? 0 : 1);
      assert.equal(rolls, 1);
      if (focused) {
        assert.equal(report.outcomes.independence, undefined);
        assert.ok(!report.phases.includes('candidate-runtime-without-developers'));
        assert.ok(report.phases.includes('bounded-capacity-mixed-image-upgrade'));
        assert.ok(!report.phases.includes('exact-seven-to-seven-mixed-image-upgrade'));
      }
      assert.ok(report.readiness.samples > 0);
      assert.deepEqual(
        report.readiness.minimumReady,
        scenario.startsWith('focused-grown')
          ? { execution: 3, proxy: 4 }
          : { execution: 2, proxy: scenario === 'focused-proxy-recovery' ? 1 : 2 },
      );
      if (scenario.startsWith('focused-grown')) {
        assert.equal(report.initialApplicationPods, 10);
        assert.equal(report.finalApplicationPods, 10);
        assert.deepEqual(report.capacity.initial, report.capacity.final);
        assert.equal(report.capacity.final.proxy, 4);
      }
      if (scenario === 'focused-late-growth') {
        assert.equal(report.initialApplicationPods, 7);
        assert.equal(report.finalApplicationPods, 10);
        assert.equal(report.capacity.initial.proxy, 2);
        assert.equal(report.capacity.final.proxy, 4);
        assert.equal(report.capacity.final.execution, 3);
      }
      assert.equal(probes.background.length, scenario === 'focused-grown-parallel' ? 3 : 2);
      if (overlap) assert.deepEqual(report.outcomes.developerOverlap, { observed: true });
    } else {
      await assert.rejects(
        work,
        scenario === 'focused-502-close-failure'
          ? (error) => {
              assert.ok(error instanceof AggregateError);
              assert.match(error.errors[0].message, /traffic failed/i);
              assert.match(error.errors[1].message, /continuity cleanup failed/);
              return true;
            }
          : variant === 'late-image-drift'
            ? /fixture timeout/
            : undefined,
      );
      const report = JSON.parse(artifacts.get('runtime-ordinary-upgrade-report.json'));
      assert.equal(report.outcome, 'failed');
      assert.equal(rolls, 1);
      assert.equal(independence, 0);
      assert.ok(captures.includes('ordinary-upgrade-failure'));
      if (variant === 'late-image-drift') {
        assert.equal(continuityFinished, true, 'The drift is introduced only after protected requests finish');
        assert.equal(report.finalApplicationPods, undefined, 'Unsettled capacity cannot be reported as final');
      }
      if (overlap) assert.deepEqual(developerCalls, ['adopt', 'roll', 'finish', 'close']);
      if (variant === '502') {
        assert.ok(report.workflow.failedRequests.some((r) => r.error.status === 502));
        assert.ok(report.workflow.failedRequests.some((r) => r.http?.server === 'nginx' && r.http.format === 'html'));
        assert.ok(report.firstFailureDiagnosticsCaptured);
        assert.equal(captures.filter((name) => name === 'ordinary-upgrade-first-failure').length, 1);
        assert.ok(!JSON.stringify(report).includes('<html>'));
      }
      if (['focused-synthetic-stop', 'focused-truncated-web', 'focused-cohort-failure'].includes(scenario)) {
        assert.equal(rollCompleted, true, 'Failure must not interrupt the issued safe rollout');
        assert.equal(cohortStarts, 1);
        assert.deepEqual(probes.background, [{ uid: 'owner-0', recordingId: 'owner-0' }]);
        if (variant === 'truncated-web') {
          assert.ok(report.web.failedRequests.some((request) => request.error.code === 'UND_ERR_SOCKET'));
        } else if (variant !== 'cohort-failure') assert.equal(report.workflow.failedRequests[0].error.status, 502);
        assert.equal(captures.filter((name) => name === 'ordinary-upgrade-first-failure').length, 1);
        const firstFailure = JSON.parse(artifacts.get('first-traffic-failure.json'));
        assert.ok(firstFailure.detectedAt);
        const expectedCheck = {
          'focused-synthetic-stop': 'workflow-traffic',
          'focused-truncated-web': 'web-app-traffic',
          'focused-cohort-failure': 'request-continuity',
        }[scenario];
        assert.deepEqual(failureNotifications, [{ check: expectedCheck }]);
        assert.equal(report.firstFailureDiagnosticsCaptured, scenario !== 'focused-cohort-failure');
        assert.deepEqual(report.requestContinuityFailure, gate.continuityProbes.diagnostics());
        if (scenario === 'focused-cohort-failure') {
          assert.equal(report.workflow.failures.length, 0);
          assert.equal(report.web.failures.length, 0);
          assert.equal(report.requestContinuityFailure.failures[0].stage, 'execution-retirement');
          assert.equal(firstFailure.continuity.failures[0].stage, 'execution-retirement');
        }
      }
    }
    const ids = requests.filter((r) => r.method === 'POST').map((r) => r.id);
    assert.equal(new Set(ids).size, ids.length, 'no modifying request is replayed');
  });
}

test('focused one-proxy settlement follows the installed minimum and still rejects total edge loss', async () => {
  const { previous } = pair(),
    policy = autoscalerPolicy({ maxReplicas: 7 });
  const replicaBounds = ordinaryRuntimeReplicaBounds(policy, 1);
  const owners = pods(previous.images, { proxy: 1 });
  assert.equal(assertOrdinaryRuntimePods(owners, previous.images, { baseline: true, replicaBounds }).proxy, 1);
  const gate = {
    operation: { qualification: { tier: 'focused' }, policy, installed: { baseline: { proxy: 1 } } },
    pods: async () => owners,
  };
  const result = await waitForOrdinaryRuntime(gate, previous.images, async (_label, check) =>
    assert.equal(await check(), true),
  );
  assert.equal(result.proxy, 1);
  assert.throws(
    () => assertOrdinaryRuntimePods(pods(previous.images, { proxy: 0 }), previous.images, { replicaBounds }),
    /floor/,
  );
  assert.throws(() => ordinaryRuntimeReplicaBounds(policy, 0));
});
