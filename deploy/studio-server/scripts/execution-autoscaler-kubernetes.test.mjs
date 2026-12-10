import test from 'node:test';
import assert from 'node:assert/strict';
import { assertOnlineEditorResources, onlineEditorTemplates } from './lib/online-editor-kubernetes.mjs';
import { exerciseOnlineEditorKubernetes } from './test-fixtures/online-editor-cluster.mjs';
import { createServer } from 'node:http';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { parseAllDocuments } from 'yaml';
import { resolveHelmBinOrThrow } from './lib/k8s-tools.mjs';
import {
  readHelmChartIdentity,
  readManagedWorkflowSchemaReleaseContract,
} from './lib/studio-server-release-manifest.mjs';
import { prepareExecutionPoolResources, alignSettledExecutionPoolResources } from './lib/execution-pool-resources.mjs';
import { exerciseExecutionPoolRollout } from './test-fixtures/execution-pool-cluster.mjs';
import { assertOrdinaryRuntimeResources } from './lib/ha-release-evidence.mjs';
import {
  createKubernetesTransport,
  KubernetesExecFailed,
  createExecutionAutoscalerIO,
  cpuQuantity,
} from './lib/execution-autoscaler-kubernetes.mjs';
import {
  autoscalerPolicy,
  autoscalerPolicyDigest,
  autoscalerPolicyFromConfig,
  reconcileExecutionAutoscaling,
} from './lib/execution-autoscaler.mjs';
import {
  prepareExecutionFenceRepair,
  applyExecutionFenceRepair,
  fenceRepairDigest,
} from './lib/execution-fence-recovery.mjs';
import { releaseOperationJournalName } from './lib/release-operation-journal.mjs';
import {
  getHaConfigurationDigest,
  haFrozenAutoscalingValues,
  haRolloutAutoscalingValues,
} from './lib/ha-kubernetes-rollout.mjs';
import { childEnvironments } from '../images/api/backend-supervisor.mjs';
import { mergeRuntimeControlGuards } from './kubernetes-runtime-control-local.mjs';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const { WebSocket, WebSocketServer } = createRequire(
  new URL('../../../packages/studio-server-api/package.json', import.meta.url),
)('ws');
// Preserve the same resource-version fences as the real Helm writes.
const rolloutVersions = (guards) =>
  Object.entries(guards.ha.rolloutResourceVersions).map(([k, v]) => 'ha.rolloutResourceVersions.' + k + '=' + v);

function render(...overrides) {
  return parseAllDocuments(
    execFileSync(
      resolveHelmBinOrThrow(root),
      [
        'template',
        'rivet',
        'deploy/studio-server/helm',
        '-f',
        'deploy/studio-server/helm/overlays/local-kubernetes.yaml',
        '-f',
        'deploy/studio-server/helm/overlays/gke-ha.yaml',
        '-f',
        'deploy/studio-server/helm/overlays/gke-runtime-ha.yaml',
        '-f',
        'deploy/studio-server/helm/overlays/gke-compact-edge.yaml',
        '-f',
        'deploy/studio-server/helm/overlays/gke-runtime-autoscaling.yaml',
        '--set',
        'objectStorage.bucket=fixture',
        '--set',
        'postgres.maxConnections=500',
        ...overrides.flatMap((v) => (Array.isArray(v) ? v : ['--set', v])),
      ],
      { cwd: root, encoding: 'utf8', stdio: 'pipe' },
    ),
  )
    .map((d) => {
      if (d.errors.length) throw d.errors[0];
      return d.toJSON();
    })
    .filter(Boolean);
}

const protectedValues = [
  'requestContinuity.enabled=true',
  'requestContinuity.backendServiceDrainSeconds=360',
  'requestContinuity.routeName=fixture',
  'requestContinuity.backendPolicyName=fixture',
  'requestContinuity.gatewayName=fixture',
  'requestContinuity.gcpProject=isolated-staging',
  'requestContinuity.gcpRegion=europe-central2',
  'lifecycle.proxy.preStopDelaySeconds=420',
  'lifecycle.proxy.terminationGracePeriodSeconds=600',
];

test('default rendered schema window matches the source-owned migration contract', () => {
  const resources = render();
  const { version } = readManagedWorkflowSchemaReleaseContract(root);
  const servingContainers = resources
    .filter((resource) => ['Deployment', 'StatefulSet'].includes(resource.kind))
    .flatMap((resource) => resource.spec.template.spec.containers)
    .filter((container) =>
      container.env?.some(
        (entry) => entry.name === 'RIVET_API_PROFILE' && ['control', 'execution'].includes(entry.value),
      ),
    );
  const profiles = new Set();
  for (const container of servingContainers) {
    const env = new Map(container.env.map((entry) => [entry.name, entry.value]));
    profiles.add(env.get('RIVET_API_PROFILE'));
    assert.equal(env.get('RIVET_DEPLOYMENT_MANAGED_WORKFLOW_SCHEMA_MIN_VERSION'), String(version));
    assert.equal(env.get('RIVET_DEPLOYMENT_MANAGED_WORKFLOW_SCHEMA_MAX_VERSION'), String(version));
  }
  assert.deepEqual([...profiles].sort(), ['control', 'execution']);
});

test('paired editor overlap preserves the published layout within the installed database allowance', async () => {
  const { name, version, contentDigest } = readHelmChartIdentity(root);
  const schema = readManagedWorkflowSchemaReleaseContract(root);
  const manifestDigest = `sha256:${'c'.repeat(64)}`;
  const common = [
    ...protectedValues,
    'ha.executionPools.enabled=true,ha.executionPools.maxSurgeReplicas=7',
    'autoscaling.execution.maxReplicas=7',
    'postgres.maxConnections=305,postgres.reservedConnections=30,postgres.poolMaxPerApiPod=10',
    'workflowSchema.migrationJob.enabled=false',
    'release.production.enabled=true',
    `release.production.manifestDigest=${manifestDigest},release.production.sourceSha=${'a'.repeat(40)}`,
    'release.production.verification.workflow=fixture,release.production.verification.runId=1,release.production.verification.runAttempt=1',
    `release.production.chart.name=${name},release.production.chart.version=${version}`,
    `release.production.database.managedWorkflowSchemaVersion=${schema.version}`,
    ...['api', 'executor', 'proxy', 'web'].map((role) => `images.${role}.digest=sha256:${'d'.repeat(64)}`),
    ...['web', 'api', 'backend', 'backendOverlap', 'execution', 'proxy'].flatMap((role) => [
      `resources.${role}.limits.memory=4Gi`,
      `resources.${role}.requests.ephemeral-storage=128Mi`,
      `resources.${role}.limits.ephemeral-storage=2Gi`,
    ]),
  ];
  const overlap = [
    'ha.controlPlane.mode=singleton-overlap',
    'ha.namespaceUid=f70a25bb-0c5f-44e4-9da4-3b347f87331d',
    'resources.backendOverlap.limits.memory=3Gi,resources.backendOverlap.limits.ephemeral-storage=2Gi',
  ];
  const singleton = render(
    ...common,
    'ha.controlPlane.mode=singleton',
    `release.production.chart.contentDigest=sha256:${'b'.repeat(64)}`,
  );
  const targetIdentity = `release.production.chart.contentDigest=${contentDigest}`;
  const desired = render(...common, ...overlap, targetIdentity);
  const settledIdentity = desired.find(
    (resource) =>
      resource.kind === 'ConfigMap' && resource.metadata.labels?.['app.kubernetes.io/component'] === 'release-identity',
  );
  assert.equal(settledIdentity.data['ha-control-plane-mode'], 'singleton-overlap');
  assert.equal(settledIdentity.data['chart-content-digest'], contentDigest);
  assert.equal(settledIdentity.data['release-manifest-digest'], manifestDigest);
  const { source, backend, active, inactive } = assertOnlineEditorResources(singleton, desired);
  assert.equal(active.spec.replicas, 2);
  assert.equal(inactive.spec.replicas, 0);
  const templates = onlineEditorTemplates(source, backend);
  assert.match(templates.bootstrap.spec.containers[0].args[0], /-0\) export RIVET_HA_CONTROL_PLANE_MODE=singleton/);
  assert.match(
    templates.bootstrap.spec.containers[0].args[0],
    /exec \/sbin\/tini -s -- node \/opt\/rivet\/backend-supervisor\.mjs$/,
  );
  assert.ok(
    templates.fenced.spec.containers[0].env.some(
      (entry) => entry.name === 'RIVET_EXECUTION_STARTUP_FENCE' && entry.value === `${backend.metadata.name}-0`,
    ),
  );
  assert.throws(
    () => render(...common, ...overlap, targetIdentity, 'postgres.maxConnections=303'),
    /requires 304 connections/,
  );
  assert.throws(
    () => render(...common, ...overlap, targetIdentity, 'replicaCount.backend=2,ha.executionPools.retiringReplicas=2'),
    /Editor and paired execution surges must be separate/,
  );
  await exerciseOnlineEditorKubernetes(singleton, desired);
  await exerciseOnlineEditorKubernetes(singleton, desired, { loseAdmission: true });
  await exerciseOnlineEditorKubernetes(singleton, desired, { abortAfterFence: true });
  const original = settledIdentity.data['release-manifest-digest'];
  settledIdentity.data['release-manifest-digest'] = `sha256:${'d'.repeat(64)}`;
  assert.throws(() => assertOnlineEditorResources(singleton, desired), /changes a non-editor resource/);
  settledIdentity.data['release-manifest-digest'] = original;
  active.spec.template.spec.containers[0].image = 'changed';
  assert.throws(() => assertOnlineEditorResources(singleton, desired), /changes a non-editor resource/);
});

test('online editor adoption preserves each supported launcher and rejects modified commands', () => {
  const command = ['node', '/opt/rivet/backend-supervisor.mjs'];
  const fixture = (launcher) => ({
    metadata: { name: 'rivet-backend' },
    spec: { template: { spec: { containers: [{ name: 'backend', command: launcher, env: [] }] } } },
  });
  for (const launcher of [command, ['/sbin/tini', '-s', '--', ...command]]) {
    const backend = fixture(launcher);
    const original = structuredClone(backend);
    const templates = onlineEditorTemplates(backend, backend);
    assert.equal(templates.bootstrap.spec.containers[0].args[0].split('\n').at(-1), `exec ${launcher.join(' ')}`);
    assert.deepEqual(templates.final.spec.containers[0].command, launcher);
    assert.deepEqual(backend, original);
  }
  for (const launcher of [
    ['/sbin/tini', '-g', '--', ...command],
    [...command, '--unexpected'],
    ['node', '/tmp/other.mjs'],
  ])
    assert.throws(() => onlineEditorTemplates(fixture(command), fixture(launcher)), /known backend launcher/);
});

test('monitoring receives admitted reservations without inventing omitted limits or requiring cluster credentials', () => {
  const resources = render();
  const api = resources.find((r) => r.kind === 'Service' && r.metadata.name.endsWith('-api'));
  const roles = new Set();
  for (const r of resources.filter((r) => ['Deployment', 'StatefulSet'].includes(r.kind))) {
    for (const container of r.spec.template.spec.containers) {
      const env = container.env ?? [];
      const raw = env.find((e) => e.name === 'RIVET_DEPLOYMENT_RESOURCE_MONITORING');
      const role = env.find((e) => e.name === 'RIVET_API_PROFILE')?.value;
      if (!['control', 'execution'].includes(role)) {
        assert.equal(raw, undefined);
        continue;
      }
      assert.ok(raw, `${role} must collect resources automatically`);
      roles.add(role);
      const config = JSON.parse(raw.value);
      assert.equal(config.enabled, true);
      assert.equal(config.containerized, true);
      assert.equal(
        config.reportUrl,
        `http://${api.metadata.name}.default.svc.cluster.local:${api.spec.ports[0].port}/internal/resource-monitoring`,
      );
      for (const field of ['CPU', 'MEMORY']) {
        const reference = env.find((e) => e.name === `RIVET_RESOURCE_${field}_REQUEST`);
        assert.equal(reference.valueFrom.resourceFieldRef.containerName, container.name);
      }
      assert.equal(config.allocation.cpuLimitMillicores, null);
      assert.equal(config.allocation.memoryLimitBytes, null);
      assert.ok(!env.some((e) => e.name === 'GOOGLE_APPLICATION_CREDENTIALS'));
    }
  }
  assert.deepEqual([...roles].sort(), ['control', 'execution']);
});

test('automatic monitoring preserves separate staging and production execution profiles', () => {
  for (const [profile, namespace, cpu, memory, runs] of [
    ['production', 'rivet', '2', '8Gi', 32],
    ['staging', 'rivet-staging-persistent', '500m', '1Gi', 4],
  ]) {
    const resources = render([
      '-f',
      `deploy/studio-server/examples/execution-${profile}.values.example.yaml`,
      '--namespace',
      namespace,
    ]);
    const execution = resources
      .filter((r) => ['Deployment', 'StatefulSet'].includes(r.kind))
      .flatMap((r) => r.spec.template.spec.containers)
      .filter((c) => c.env?.some((e) => e.name === 'RIVET_API_PROFILE' && e.value === 'execution'));
    assert.ok(execution.length > 0);
    for (const container of execution) {
      const env = new Map(container.env.map((e) => [e.name, e]));
      const config = JSON.parse(env.get('RIVET_DEPLOYMENT_RESOURCE_MONITORING').value);
      assert.equal(config.enabled, true);
      assert.equal(String(container.resources.requests.cpu), cpu);
      assert.equal(container.resources.requests.memory, memory);
      assert.equal(env.get('RIVET_RESOURCE_CPU_REQUEST').valueFrom.resourceFieldRef.containerName, container.name);
      assert.equal(env.get('RIVET_RESOURCE_MEMORY_REQUEST').valueFrom.resourceFieldRef.containerName, container.name);
      assert.equal(
        JSON.parse(env.get('RIVET_DEPLOYMENT_PUBLISHED_EXECUTION_DEFAULTS').value).maxActiveRunsPerPod,
        runs,
      );
    }
  }
});

test('idle staging supports one protected worker without allowing a production floor change', () => {
  const overrides = [
    'replicaCount.execution=1',
    'autoscaling.execution.minReplicas=1',
    'ha.stagingSingleExecution=true',
  ];
  const resources = render(['--namespace', 'rivet-staging-persistent'], ...overrides);
  const controller = resources.find(
    (r) => r.kind === 'Deployment' && r.metadata.labels['app.kubernetes.io/component'] === 'autoscaler',
  );
  const config = JSON.parse(
    controller.spec.template.spec.containers[0].env.find((e) => e.name === 'RIVET_AUTOSCALER_CONFIG').value,
  );
  assert.equal(autoscalerPolicyFromConfig(config).minReplicas, 1);
  assert.equal(config.stagingSingleExecution, true);
  assert.equal(
    resources.find(
      (r) => r.kind === 'PodDisruptionBudget' && r.metadata.labels['app.kubernetes.io/component'] === 'execution',
    ).spec.minAvailable,
    '100%',
  );
  assert.throws(() => render(...overrides), /rivet-staging/);
  assert.throws(
    () => render(['--namespace', 'rivet-staging-persistent'], ...overrides, 'ha.stagingSingleExecution=false'),
    /minimum of two|>=2 execution/,
  );
  const prod = render(
    'resources.execution.requests.cpu=2',
    'resources.execution.requests.memory=4Gi',
    'publishedExecutionAdmission.maxActiveRunsPerPod=32',
  );
  const api = prod
    .find((r) => r.kind === 'StatefulSet' && r.metadata.labels['app.kubernetes.io/component'] === 'execution')
    .spec.template.spec.containers.find((c) => c.name === 'api');
  assert.equal(String(api.resources.requests.cpu), '2');
  assert.equal(api.resources.requests.memory, '4Gi');
  assert.equal(api.env.find((e) => e.name === 'RIVET_DEPLOYMENT_PUBLISHED_EXECUTION_MAX_ACTIVE_RUNS').value, '32');
  for (const resource of prod.filter((r) => ['Deployment', 'StatefulSet'].includes(r.kind))) {
    const env = resource.spec.template.spec.containers.find((c) => c.name === 'api')?.env;
    if (!env) continue;
    assert.deepEqual(JSON.parse(env.find((e) => e.name === 'RIVET_DEPLOYMENT_PUBLISHED_EXECUTION_DEFAULTS').value), {
      mode: 'enforce',
      maxActiveRunsPerPod: 32,
    });
    if (resource.metadata.labels['app.kubernetes.io/component'] !== 'execution') {
      assert.equal(
        env.some((e) => e.name === 'RIVET_DEPLOYMENT_PUBLISHED_EXECUTION_MAX_ACTIVE_RUNS'),
        false,
      );
    }
  }
  assert.throws(() => render('env.RIVET_DEPLOYMENT_PUBLISHED_EXECUTION_DEFAULTS=shadow'), /chart-owned/);
});

test('serial paired-pool recovery preserves its original configuration with a live surge owner', () => {
  const original = render(...protectedValues, 'ha.executionPools.enabled=true');
  const inventory = original
    .filter((resource) => resource.kind === 'StatefulSet')
    .map((resource, index) => ({
      ...structuredClone(resource),
      metadata: { ...resource.metadata, uid: `controller-${index}` },
    }));
  const initial = structuredClone(original);
  const selected = prepareExecutionPoolResources({
    resources: initial,
    inventory,
    journal: null,
    controlPlaneMode: 'singleton',
  });
  assert.equal(selected.plan, null);
  assert.equal(selected.strategyReason, 'candidate-image-unchanged');
  const active = inventory.find((resource) => resource.metadata.name === selected.active.metadata.name);
  const journal = {
    phase: 'owners',
    workloads: [
      { name: active.metadata.name, uid: active.metadata.uid, role: 'execution', replicas: active.spec.replicas },
    ],
  };
  active.spec.replicas++;
  const recovered = structuredClone(original);
  prepareExecutionPoolResources({ resources: recovered, inventory, journal, controlPlaneMode: 'singleton' });
  assert.equal(getHaConfigurationDigest(recovered), getHaConfigurationDigest(initial));
  assert.equal(
    active.spec.replicas,
    journal.workloads[0].replicas + 1,
    'Surge capacity is observed without mutating it',
  );
  for (const workloads of [[], [{ ...journal.workloads[0], uid: 'foreign-controller' }]]) {
    assert.throws(
      () =>
        prepareExecutionPoolResources({
          resources: structuredClone(original),
          inventory,
          journal: { ...journal, workloads },
          controlPlaneMode: 'singleton',
        }),
      'Missing or foreign original capacity must not be inferred from live replicas',
    );
  }
});

for (const liveLimit of [undefined, 1])
  test(`same-image profile replacement preserves live override ${liveLimit ?? 'absent'}`, async () => {
    const immutableImage = 'images.api.digest=sha256:' + 'd'.repeat(64);
    const previous = render(...protectedValues, immutableImage, 'ha.executionPools.enabled=true');
    const target = [
      'publishedExecutionAdmission.maxActiveRunsPerPod=32',
      'resources.execution.requests.cpu=2',
      'resources.execution.requests.memory=4Gi',
    ];
    const candidate = render(...protectedValues, immutableImage, 'ha.executionPools.enabled=true', ...target);
    const inventory = previous
      .filter((resource) => resource.kind === 'StatefulSet')
      .map((resource, i) => ({
        ...structuredClone(resource),
        metadata: { ...resource.metadata, uid: `owner-${i}` },
      }));
    const selection = prepareExecutionPoolResources({
      resources: structuredClone(candidate),
      inventory,
      controlPlaneMode: 'singleton',
    });
    assert.ok(selection.plan, 'A serial update would mix admission limits and block the headroom guard');
    assert.throws(
      () =>
        prepareExecutionPoolResources({
          resources: structuredClone(candidate),
          inventory,
          controlPlaneMode: 'singleton',
          allowTransition: false,
        }),
      /qualified paired replacement/,
    );
    const sharedDisk = structuredClone(inventory);
    sharedDisk
      .find((item) => item.spec.replicas > 0 && item.metadata.labels['app.kubernetes.io/component'] === 'execution')
      .spec.template.spec.volumes.push({ name: 'shared', persistentVolumeClaim: { claimName: 'old-shared-disk' } });
    assert.throws(
      () =>
        prepareExecutionPoolResources({
          resources: structuredClone(candidate),
          inventory: sharedDisk,
          controlPlaneMode: 'singleton',
        }),
      /qualified paired replacement/,
    );
    const result = await exerciseExecutionPoolRollout({
      previous,
      candidate,
      executionSample: () => (liveLimit === undefined ? {} : { liveLimit }),
      renderFinal: async (guards) =>
        render(
          ...rolloutVersions(guards),
          ...protectedValues,
          immutableImage,
          ...target,
          'ha.executionPools.enabled=true',
          'ha.executionPools.active=' + guards.ha.executionPools.active,
          'ha.executionPools.retiringReplicas=' + guards.ha.executionPools.retiringReplicas,
          'replicaCount.execution=' + guards.replicaCount.execution,
        ),
    });
    assert.equal(result.result.phase, 'complete');
    assert.equal(result.result.executionPool.phase, 'complete');
    assert.equal(
      result.mutations.some((mutation) => mutation.startsWith('recreate:') && mutation.includes('execution')),
      false,
    );
  });

test('native Helm paired pools preserve the old selector and declare exact read/exec/scale capabilities', async () => {
  const previous = render(...protectedValues).filter((resource) => resource.kind === 'StatefulSet');
  previous.forEach((resource, index) => {
    resource.metadata.uid = `controller-${index}`;
  });
  const resources = render(...protectedValues, 'ha.executionPools.enabled=true');
  const pair = prepareExecutionPoolResources({
    resources,
    inventory: previous,
    journal: null,
    controlPlaneMode: 'singleton',
  });
  assert.ok(pair.plan);
  assert.equal(pair.strategyReason, 'ready-candidates-before-retirement');
  assert.equal(pair.slot, 'b');
  assert.equal(Object.hasOwn(pair.config, 'maxSurgeReplicas'), false, 'Zero surge preserves predecessor config');
  assert.equal(pair.config.workload, pair.other.metadata.name);
  const old = previous.find((resource) => resource.metadata.labels['app.kubernetes.io/component'] === 'execution');
  assert.deepEqual(pair.prior.spec.selector, old.spec.selector, 'Legacy StatefulSet selector is immutable');
  const actual = render(
    ...protectedValues,
    'ha.executionPools.enabled=true',
    'ha.executionPools.active=b',
    'ha.executionPools.retiringReplicas=2',
  );
  const connectionService = actual.find(
    (resource) => resource.kind === 'Service' && resource.metadata.name === pair.config.service + '-connections',
  );
  assert.equal(connectionService.spec.type, 'ClusterIP');
  assert.equal(connectionService.spec.clusterIP, undefined, 'Headless Services do not retain a load-balancer backend');
  assert.equal(connectionService.spec.publishNotReadyAddresses, true);
  assert.deepEqual(
    connectionService.spec.selector,
    actual.find((resource) => resource.kind === 'Service' && resource.metadata.name === pair.config.service).spec
      .selector,
  );
  assert.deepEqual(
    connectionService.spec.ports,
    actual.find((resource) => resource.kind === 'Service' && resource.metadata.name === pair.config.service).spec.ports,
  );
  const role = actual.find((resource) => resource.kind === 'Role' && resource.metadata.name.endsWith('-autoscaler'));
  assert.deepEqual(role.rules.find((rule) => rule.resources.includes('statefulsets/scale')).resourceNames, [
    pair.other.metadata.name,
  ]);
  assert.ok(
    role.rules.find((rule) => rule.resources.includes('pods/exec')).resourceNames.includes(old.metadata.name + '-0'),
  );
  assert.ok(
    !role.rules
      .find((rule) => rule.resources.includes('pods') && rule.verbs.includes('delete'))
      .resourceNames.includes(old.metadata.name + '-0'),
  );
  assert.deepEqual(
    actual.find((resource) => resource.kind === 'Service' && resource.metadata.name === pair.config.service).metadata
      .annotations['rivet.dev/active-execution-workload'],
    pair.other.metadata.name,
  );
  assert.throws(
    () =>
      render(
        ...protectedValues,
        'ha.executionPools.enabled=true',
        'ha.executionPools.retiringReplicas=2',
        'autoscaling.execution.maxReplicas=3',
      ),
    /approved total capacity/,
  );
  for (const invalid of ['ha.executionPools.enabled=0', 'ha.executionPools.retiringReplicas=1.5'])
    assert.throws(() => render(...protectedValues, 'ha.executionPools.enabled=true', invalid));
  const oldResources = render(...protectedValues, 'images.api.digest=sha256:' + 'a'.repeat(64));
  const executionProfile = [
    'resources.execution.requests.cpu=2',
    'resources.execution.requests.memory=4Gi',
    'publishedExecutionAdmission.maxActiveRunsPerPod=32',
  ];
  const newResources = render(
    ...protectedValues,
    ...executionProfile,
    'ha.executionPools.enabled=true',
    'images.api.digest=sha256:' + 'b'.repeat(64),
  );
  const options = {
    previous: oldResources,
    candidate: newResources,
    renderFinal: async (guards) =>
      render(
        ...rolloutVersions(guards),
        ...protectedValues,
        ...executionProfile,
        'ha.executionPools.enabled=true',
        'images.api.digest=sha256:' + 'b'.repeat(64),
        'ha.executionPools.active=' + guards.ha.executionPools.active,
        'ha.executionPools.retiringReplicas=' + guards.ha.executionPools.retiringReplicas,
        'replicaCount.execution=' + guards.replicaCount.execution,
      ),
  };
  const exercised = await exerciseExecutionPoolRollout(options);
  const legacy = await exerciseExecutionPoolRollout({ ...options, bufferedResponseSafe: false });
  assert.equal(legacy.result.phase, 'complete');
  const handoff = legacy.mutations.indexOf('service-handoff:b');
  const withdraw = legacy.mutations.findIndex(
    (mutation) => mutation.startsWith('--withdraw-only:') && mutation.includes('execution'),
  );
  const remove = legacy.mutations.findIndex((mutation) => mutation.startsWith('pool-scale-zero:'));
  const restore = legacy.mutations.indexOf('service-handoff:restore');
  assert.ok(handoff >= 0 && handoff < withdraw && withdraw < remove && remove < restore);
  assert.equal(legacy.result.executionPool.legacyHttp.settled, true);
  assert.ok(!exercised.mutations.some((mutation) => mutation.startsWith('service-handoff:')));
  assert.equal(exercised.result.phase, 'complete');
  assert.equal(exercised.result.executionPool.phase, 'complete');
  assert.ok(
    !exercised.mutations.some((mutation) => mutation.startsWith('recreate:') && mutation.includes('execution')),
  );
  assert.equal(exercised.guards.at(-1).ha.executionPools.retiringReplicas, 0);
  const back = await exerciseExecutionPoolRollout({
    previous: render(
      ...protectedValues,
      ...executionProfile,
      'ha.executionPools.enabled=true',
      'ha.executionPools.active=b',
      'replicaCount.execution=3',
      'images.api.digest=sha256:' + 'b'.repeat(64),
    ),
    candidate: render(
      ...protectedValues,
      'ha.executionPools.enabled=true',
      'images.api.digest=sha256:' + 'c'.repeat(64),
    ),
    renderFinal: async (guards) =>
      render(
        ...rolloutVersions(guards),
        ...protectedValues,
        'ha.executionPools.enabled=true',
        'images.api.digest=sha256:' + 'c'.repeat(64),
        'ha.executionPools.active=' + guards.ha.executionPools.active,
        'ha.executionPools.retiringReplicas=' + guards.ha.executionPools.retiringReplicas,
        'replicaCount.execution=' + guards.replicaCount.execution,
      ),
  });
  assert.equal(back.result.phase, 'complete');
  assert.equal(back.result.executionPool.owners.length, 3);
  assert.equal(back.guards.at(-1).ha.executionPools.active, 'a');
  const rollbackCapacity = (active) =>
    exerciseExecutionPoolRollout({
      previous: render(
        ...protectedValues,
        ...executionProfile,
        'ha.executionPools.enabled=true',
        'ha.executionPools.active=b',
        'replicaCount.execution=3',
        'images.api.digest=sha256:' + 'b'.repeat(64),
      ),
      candidate: render(
        ...protectedValues,
        'ha.executionPools.enabled=true',
        'images.api.digest=sha256:' + 'c'.repeat(64),
      ),
      renderFinal: async (guards) =>
        render(
          ...rolloutVersions(guards),
          ...protectedValues,
          'ha.executionPools.enabled=true',
          'images.api.digest=sha256:' + 'c'.repeat(64),
          'ha.executionPools.active=' + guards.ha.executionPools.active,
          'ha.executionPools.retiringReplicas=' + guards.ha.executionPools.retiringReplicas,
          'replicaCount.execution=' + guards.replicaCount.execution,
        ),
      executionSample: (pod) => ({ active: pod.metadata.name.includes('execution-next-') ? active : 0 }),
      timeoutMs: 2000,
    });
  await assert.rejects(
    rollbackCapacity(20),
    /"condition":"insufficient-headroom"/,
    'Larger old workers must not be retired when their accepted runs exceed candidate capacity',
  );
  const expected = render(...protectedValues, 'ha.executionPools.enabled=true');
  const settled = render(...protectedValues, 'ha.executionPools.enabled=true', 'ha.executionPools.active=b');
  alignSettledExecutionPoolResources(expected, settled);
  assert.deepEqual(expected, settled, 'Final verification aligns only the live active slot');
  const invalid = structuredClone(settled);
  invalid.find(
    (resource) => resource.kind === 'StatefulSet' && resource.metadata.labels['rivet.dev/execution-pool'] === 'a',
  ).spec.replicas = 2;
  assert.throws(() => alignSettledExecutionPoolResources(expected, invalid), /one active/);
  const oversized = render(
    ...protectedValues,
    'ha.executionPools.enabled=true',
    'replicaCount.execution=3',
    'images.api.digest=sha256:' + 'a'.repeat(64),
  );
  oversized
    .filter((resource) => resource.kind === 'StatefulSet')
    .forEach((resource) => {
      resource.metadata.uid = 'uid-' + resource.metadata.name;
    });
  const grown = prepareExecutionPoolResources({
    resources: render(
      ...protectedValues,
      'ha.executionPools.enabled=true',
      'images.api.digest=sha256:' + 'b'.repeat(64),
    ),
    inventory: oversized.filter((resource) => resource.kind === 'StatefulSet'),
    controlPlaneMode: 'singleton',
  });
  assert.equal(grown.plan.previous.replicas, 3);
  assert.equal(grown.active.spec.replicas, 3);
  assert.equal(grown.prior.spec.replicas, 3);
  assert.equal(grown.strategyReason, 'ready-candidates-before-retirement');
  const parallel = await exerciseExecutionPoolRollout({
    previous: render(...protectedValues, 'replicaCount.execution=3', 'images.api.digest=sha256:' + 'a'.repeat(64)),
    candidate: render(
      ...protectedValues,
      'ha.executionPools.enabled=true',
      'images.api.digest=sha256:' + 'b'.repeat(64),
    ),
    renderFinal: async (guards) =>
      render(
        ...rolloutVersions(guards),
        ...protectedValues,
        'ha.executionPools.enabled=true',
        'images.api.digest=sha256:' + 'b'.repeat(64),
        'ha.executionPools.active=' + guards.ha.executionPools.active,
        'ha.executionPools.retiringReplicas=' + guards.ha.executionPools.retiringReplicas,
        'replicaCount.execution=' + guards.replicaCount.execution,
      ),
  });
  assert.equal(parallel.result.phase, 'complete');
  assert.equal(parallel.result.executionPool.owners.length, 3);
  assert.equal(parallel.result.executionPools, true);
  assert.equal(parallel.guards[0].ha.executionPools.retiringReplicas, 3);
  assert.equal(parallel.guards[0].replicaCount.execution, 3);
  assert.equal(parallel.guards.at(-1).ha.executionPools.retiringReplicas, 0);
  assert.ok(!parallel.mutations.some((mutation) => mutation.startsWith('recreate:') && mutation.includes('execution')));
  const full = structuredClone(oversized);
  full.find(
    (resource) =>
      resource.metadata.labels?.['app.kubernetes.io/component'] === 'execution' && resource.spec.replicas > 0,
  ).spec.replicas = 4;
  assert.throws(
    () =>
      prepareExecutionPoolResources({
        resources: render(
          ...protectedValues,
          'ha.executionPools.enabled=true',
          'autoscaling.execution.maxReplicas=7',
          'images.api.digest=sha256:' + 'b'.repeat(64),
        ),
        inventory: full.filter((resource) => resource.kind === 'StatefulSet'),
        controlPlaneMode: 'singleton',
      }),
    /needs room for 8 execution workers/,
  );
  const certifiedSerial = await exerciseExecutionPoolRollout({
    previous: oldResources,
    candidate: render(
      ...protectedValues,
      'ha.executionPools.enabled=true',
      'images.api.digest=sha256:' + 'b'.repeat(64),
    ),
    allowExecutionPoolTransition: false,
    renderFinal: async (guards) =>
      render(
        ...rolloutVersions(guards),
        ...protectedValues,
        'ha.executionPools.enabled=true',
        'images.api.digest=sha256:' + 'b'.repeat(64),
        'ha.executionPools.active=' + guards.ha.executionPools.active,
        'ha.executionPools.retiringReplicas=' + guards.ha.executionPools.retiringReplicas,
        'replicaCount.execution=' + guards.replicaCount.execution,
      ),
  });
  assert.equal(certifiedSerial.result.phase, 'complete');
  assert.equal(certifiedSerial.result.executionPool, undefined);
  assert.equal(
    certifiedSerial.guards.at(-1).ha.executionPools.active,
    'a',
    'A serial-only qualification cannot authorize the parallel pool handoff even at a two-worker floor',
  );
  const layout = render(...protectedValues, 'ha.executionPools.enabled=true');
  const proof = { protocol: 5, autoscalerPolicyDigest: autoscalerPolicyDigest(pair.config.policy) };
  assert.throws(() => assertOrdinaryRuntimeResources(proof, layout), /own observed layout/);
  assert.doesNotThrow(() => assertOrdinaryRuntimeResources({ ...proof, executionPools: true }, layout));
});
test('chart has exactly one execution writer, six baseline pods, fixed developers and tightly scoped controller capability', () => {
  const resources = render();
  assert.equal(resources.filter((r) => r.kind === 'HorizontalPodAutoscaler').length, 1);
  assert.equal(
    resources.find((r) => r.kind === 'HorizontalPodAutoscaler').metadata.labels['app.kubernetes.io/component'],
    'proxy',
  );
  const workloads = resources.filter((r) => ['Deployment', 'StatefulSet'].includes(r.kind));
  assert.equal(
    workloads.reduce((sum, w) => sum + w.spec.replicas, 0),
    6,
  );
  assert.equal(workloads.find((w) => w.metadata.labels['app.kubernetes.io/component'] === 'backend').spec.replicas, 1);
  assert.equal(workloads.find((w) => w.metadata.labels['app.kubernetes.io/component'] === 'web').spec.replicas, 1);
  const controller = workloads.find((w) => w.metadata.labels['app.kubernetes.io/component'] === 'autoscaler');
  const config = JSON.parse(controller.spec.template.spec.containers[0].env[0].value);
  assert.equal(config.policy.minReplicas, 2);
  assert.equal(config.policy.maxReplicas, 10);
  assert.equal(config.service, 'rivet-rivet-execution');
  assert.equal(controller.spec.strategy.type, 'Recreate');
  assert.equal(controller.spec.template.spec.containers[0].env.length, 1);
  const role = resources.find((r) => r.kind === 'Role' && r.metadata.name.endsWith('-autoscaler'));
  assert.equal(
    role.rules.some((rule) => rule.resources.includes('secrets')),
    false,
  );
  const exec = role.rules.find((rule) => rule.resources.includes('pods/exec'));
  assert.deepEqual(exec.resources, ['pods/exec'], 'Exec CREATE must never grant Pod creation');
  assert.deepEqual(exec.verbs, ['get', 'create'], 'Kubernetes 1.35+ authorizes WebSocket upgrades with CREATE too');
  assert.deepEqual(
    exec.resourceNames,
    Array.from({ length: config.policy.maxReplicas + 1 }, (_, i) => `${config.workload}-${i}`),
  );
  assert.equal(
    role.rules.some((rule) => rule.resources.includes('pods') && rule.verbs.includes('create')),
    false,
  );
  assert.deepEqual(
    role.rules.find((rule) => rule.resources.includes('pods') && rule.verbs.includes('patch')).resourceNames,
    exec.resourceNames,
  );
  assert.deepEqual(
    role.rules.find((rule) => rule.resources.includes('configmaps') && rule.verbs.includes('update')).resourceNames,
    [releaseOperationJournalName('rivet')],
  );
  const pdb = resources.find(
    (r) => r.kind === 'PodDisruptionBudget' && r.metadata.labels['app.kubernetes.io/component'] === 'execution',
  );
  assert.equal(pdb.spec.minAvailable, '100%');
  assert.equal(pdb.spec.maxUnavailable, undefined);
  const changed = render('images.api.digest=sha256:' + 'e'.repeat(64)).find(
    (r) => r.kind === 'Deployment' && r.metadata.labels['app.kubernetes.io/component'] === 'autoscaler',
  );
  assert.notEqual(
    JSON.parse(changed.spec.template.spec.containers[0].env[0].value).manifestDigest,
    config.manifestDigest,
  );
});
test('HA operational pause retains execution retirement protection and fences preserved frontend capacity', () => {
  const overrides = Object.entries(haFrozenAutoscalingValues.autoscaling).flatMap(([role, fields]) =>
    Object.entries(fields).map(([key, value]) => `autoscaling.${role}.${key}=${value}`),
  );
  const resources = render(
    ...overrides,
    'replicaCount.proxy=4',
    'ha.rolloutResourceVersions.rivet-rivet-proxy=42',
    'ha.rolloutResourceVersions.rivet-rivet-web=43',
  );
  const role = (component) =>
    resources.find((r) => r.kind === 'Deployment' && r.metadata.labels['app.kubernetes.io/component'] === component);
  assert.equal(role('autoscaler').spec.replicas, 0);
  assert.equal(role('proxy').spec.replicas, 4);
  assert.equal(role('proxy').metadata.resourceVersion, '42');
  assert.equal(role('web').metadata.resourceVersion, '43');
  assert.equal(
    resources.some((r) => r.kind === 'HorizontalPodAutoscaler'),
    false,
  );
  const execution = resources.find(
    (r) => r.kind === 'StatefulSet' && r.metadata.labels['app.kubernetes.io/component'] === 'execution',
  );
  assert.ok(
    execution.spec.template.spec.containers
      .find((c) => c.name === 'api')
      .env.some((e) => e.name === 'RIVET_EXECUTION_STARTUP_FENCE'),
  );
  assert.equal(
    resources.find(
      (r) => r.kind === 'PodDisruptionBudget' && r.metadata.labels['app.kubernetes.io/component'] === 'execution',
    ).spec.minAvailable,
    '100%',
  );
});

test('cooperative rollout keeps execution and proxy growth active and pauses only proxy downscale', () => {
  const overlay = haRolloutAutoscalingValues(render());
  const overrides = Object.entries(overlay.autoscaling).flatMap(([role, fields]) =>
    Object.entries(fields).map(([key, value]) => `autoscaling.${role}.${key}=${value}`),
  );
  const resources = render(...overrides);
  assert.equal(
    resources.find((r) => r.kind === 'Deployment' && r.metadata.labels['app.kubernetes.io/component'] === 'autoscaler')
      .spec.replicas,
    1,
  );
  const hpa = resources.find((r) => r.kind === 'HorizontalPodAutoscaler');
  assert.equal(hpa.metadata.labels['app.kubernetes.io/component'], 'proxy');
  assert.equal(hpa.spec.behavior.scaleDown.selectPolicy, 'Disabled');
  assert.notEqual(hpa.spec.behavior.scaleUp?.selectPolicy, 'Disabled');
  assert.equal(
    render().find((r) => r.kind === 'HorizontalPodAutoscaler').spec.behavior.scaleDown.selectPolicy,
    undefined,
  );
});

test('cooperative scale-up cannot apply a demand sample after the workload configuration version changes', async () => {
  const calls = [];
  const io = createExecutionAutoscalerIO({
    release: 'rivet',
    namespace: 'fixture',
    workload: 'execution',
    service: 'execution',
    image: 'candidate',
    port: 8080,
    policy: autoscalerPolicy({}),
    transport: {
      json: async (method, request) => {
        calls.push([method, request]);
        assert.equal(method, 'GET', 'No PATCH is allowed after a stale workload observation');
        return { metadata: { uid: 'workload', resourceVersion: 'new-template' }, spec: { replicas: 3 } };
      },
    },
  });
  await assert.rejects(io.scale('workload', 3, 4, 'sampled-old-template'), /precondition changed/);
  assert.equal(calls.length, 1);
});

test('chart rejects two replica writers, unsafe floors/targets/metrics and a DB budget below the maximum', () => {
  for (const bad of [
    'ha.enabled=false',
    'autoscaling.executionController.enabled=0',
    'autoscaling.executionController.suspended=0',
    'autoscaling.execution.enabled=true',
    'metrics.enabled=false',
    'autoscaling.execution.minReplicas=1',
    'autoscaling.execution.maxReplicas=1',
    'autoscaling.execution.maxReplicas=101',
    'autoscaling.executionController.targetSlotsPercent=91',
    'autoscaling.executionController.withdrawalSeconds=1',
    'autoscaling.executionController.pollSeconds=0',
    'autoscaling.executionController.stabilizationSeconds=1',
    'autoscaling.executionController.cooldownSeconds=1.5',
    'availability.disruptionBudget.enabled=false',
    'publishedExecutionAdmission.mode=observe',
    'workflowSchema.maintenanceValidation=true',
    'postgres.maxConnections=100',
  ])
    assert.throws(() => render(bad), undefined, bad);
});

test('reviewed execution ceiling fits a shared 200-connection allowance without raising it', () => {
  const resources = render('postgres.maxConnections=200', 'autoscaling.execution.maxReplicas=7');
  const controller = resources.find((r) => r.kind === 'Deployment' && r.metadata.name.endsWith('-autoscaler'));
  assert.equal(JSON.parse(controller.spec.template.spec.containers[0].env[0].value).policy.maxReplicas, 7);
  assert.equal(
    Object.hasOwn(JSON.parse(controller.spec.template.spec.containers[0].env[0].value).policy, 'maxSurgeReplicas'),
    false,
    'The zero-surge configuration must still start the predecessor autoscaler',
  );
  for (const max of [8, 10])
    assert.throws(() => render('postgres.maxConnections=200', `autoscaling.execution.maxReplicas=${max}`));
});

test('native Helm renders guarded runtime values with the reviewed surge and connection allowance', () => {
  const values = {
    ha: { executionPools: { enabled: true, maxSurgeReplicas: 7 } },
    replicaCount: { execution: 3 },
  };
  const merged = mergeRuntimeControlGuards(values, {
    ha: { executionPools: { enabled: true, active: 'b', retiringReplicas: 3 } },
    replicaCount: { execution: 3 },
  });
  const overrides = [
    ...protectedValues,
    'autoscaling.execution.maxReplicas=7',
    'postgres.maxConnections=305',
    'legacyRestore.enabled=true',
    ['--set-json', `ha.executionPools=${JSON.stringify(merged.ha.executionPools)}`],
    `replicaCount.execution=${merged.replicaCount.execution}`,
  ];
  const resources = render(...overrides);
  const controller = resources.find((r) => r.kind === 'Deployment' && r.metadata.name.endsWith('-autoscaler'));
  const config = JSON.parse(controller.spec.template.spec.containers[0].env[0].value);
  assert.equal(config.maxSurgeReplicas, 7);
  assert.equal(config.policy.maxReplicas, 7);
  assert.throws(() => render(...overrides, 'postgres.maxConnections=304'), /PostgreSQL capacity/);
});

test('temporary paired surge is budgeted separately and cannot enlarge normal autoscaling or RBAC', async () => {
  const settings = [
    ...protectedValues,
    'ha.executionPools.enabled=true',
    'autoscaling.execution.maxReplicas=7',
    'ha.executionPools.maxSurgeReplicas=7',
    'legacyRestore.enabled=true',
  ];
  const resources = render(...settings, 'postgres.maxConnections=305');
  const controller = resources.find((r) => r.kind === 'Deployment' && r.metadata.name.endsWith('-autoscaler'));
  const config = JSON.parse(controller.spec.template.spec.containers[0].env[0].value);
  assert.equal(config.policy.maxReplicas, 7);
  assert.equal(config.maxSurgeReplicas, 7);
  assert.equal(
    Object.hasOwn(config.policy, 'maxSurgeReplicas'),
    false,
    'Predecessor controllers must retain the same steady policy hash',
  );
  const proof = {
    protocol: 5,
    executionPools: true,
    autoscalerPolicyDigest: autoscalerPolicyDigest(config.policy),
    executionPool: {
      protocol: 1,
      parallelAcceptedWork: true,
      previousPoolRemoved: true,
      minimumReady: 2,
      maxReplicas: 14,
      maximumPhysicalPods: 4,
      acceptedOwners: [0, 1].map((i) => ({
        uid: `owner-${i}`,
        correlationId: `run-${i}`,
        recordingId: `recording-${i}`,
      })),
    },
  };
  assert.doesNotThrow(() => assertOrdinaryRuntimeResources(proof, resources));
  const stale = structuredClone(proof);
  stale.executionPool.maxReplicas = 7;
  assert.throws(() => assertOrdinaryRuntimeResources(stale, resources), /capacity differs from its qualification/);
  const role = resources.find((r) => r.kind === 'Role' && r.metadata.name === controller.metadata.name);
  assert.ok(
    role.rules
      .filter((r) => r.resources.includes('pods/exec'))
      .flatMap((r) => r.resourceNames)
      .every((name) => Number(name.split('-').at(-1)) <= 7),
  );
  for (const budget of [200, 304])
    assert.throws(() => render(...settings, `postgres.maxConnections=${budget}`), /PostgreSQL capacity/);
  for (const bad of [
    'ha.executionPools.maxSurgeReplicas=-1',
    'ha.executionPools.maxSurgeReplicas=8',
    'ha.executionPools.maxSurgeReplicas=1.5',
    ['--set-string', 'ha.executionPools.maxSurgeReplicas=7'],
    'ha.executionPools.enabled=false',
  ])
    assert.throws(() => render(...settings, bad));
  for (const count of [4, 7]) {
    const result = await exerciseExecutionPoolRollout({
      previous: render(...settings, `replicaCount.execution=${count}`, 'images.api.digest=sha256:' + 'a'.repeat(64)),
      candidate: render(...settings, 'images.api.digest=sha256:' + 'b'.repeat(64)),
      renderFinal: async (guards) =>
        render(
          ...rolloutVersions(guards),
          ...settings,
          'images.api.digest=sha256:' + 'b'.repeat(64),
          'ha.executionPools.active=' + guards.ha.executionPools.active,
          'ha.executionPools.retiringReplicas=' + guards.ha.executionPools.retiringReplicas,
          'replicaCount.execution=' + guards.replicaCount.execution,
        ),
    });
    assert.equal(result.result.phase, 'complete');
    assert.equal(result.result.executionPool.plan.maxReplicas, 14);
    assert.equal(result.result.executionPool.owners.length, count);
    assert.equal(result.guards.at(-1).ha.executionPools.retiringReplicas, 0);
    assert.equal(result.guards.at(-1).replicaCount.execution, count);
    assert.ok(!result.mutations.some((m) => m.startsWith('recreate:') && m.includes('execution')));
  }
});

test('compact HA maintenance validation preserves workload and storage identities while fencing traffic and timers', () => {
  const serving = render();
  const maintenance = [
    'workflowSchema.maintenanceValidation=true',
    'replicaCount.proxy=0',
    'replicaCount.web=0',
    'replicaCount.evaluation=0',
    'autoscaling.execution.enabled=false',
    'autoscaling.executionController.enabled=false',
    'autoscaling.proxy.enabled=false',
    'autoscaling.web.enabled=false',
    'autoscaling.backend.enabled=false',
  ];
  const validation = render(...maintenance);
  assert.equal(
    validation.some((resource) => resource.kind === 'HorizontalPodAutoscaler'),
    false,
  );
  assert.equal(
    validation.some((resource) => resource.metadata?.labels?.['app.kubernetes.io/component'] === 'autoscaler'),
    false,
  );
  for (const component of ['backend', 'execution', 'proxy', 'web']) {
    const workload = (resources) =>
      resources.find(
        (resource) =>
          ['StatefulSet', 'Deployment'].includes(resource.kind) &&
          resource.metadata.labels?.['app.kubernetes.io/component'] === component,
      );
    const before = workload(serving),
      during = workload(validation);
    assert.ok(before && during, component);
    assert.equal(during.metadata.name, before.metadata.name, component);
    assert.equal(during.kind, before.kind, component);
    assert.deepEqual(during.spec.selector, before.spec.selector, component);
    assert.equal(during.spec.serviceName, before.spec.serviceName, component);
    assert.deepEqual(during.spec.template.spec.volumes, before.spec.template.spec.volumes, component);
    assert.equal(during.spec.replicas, ['proxy', 'web'].includes(component) ? 0 : before.spec.replicas, component);
    for (const container of during.spec.template.spec.containers) {
      assert.equal(container.lifecycle.preStop.exec.command.at(-1), 'sleep 0');
      if (['backend', 'execution'].includes(component)) {
        assert.equal(container.env.find((entry) => entry.name === 'RIVET_RELEASE_MAINTENANCE')?.value, 'true');
        assert.equal(
          container.env.find((entry) => entry.name === 'RIVET_RUNTIME_LIBRARIES_JOB_WORKER_ENABLED')?.value,
          'false',
        );
        assert.equal(container.env.find((entry) => entry.name === 'RIVET_MANAGED_MAINTENANCE_ENABLED')?.value, 'false');
      }
    }
    for (const container of before.spec.template.spec.containers)
      assert.equal(
        container.lifecycle.preStop.exec.command.at(-1),
        ['backend', 'execution'].includes(component)
          ? 'node /opt/rivet/prestop-backend.mjs 120 || sleep 120'
          : 'sleep 120',
      );
  }
  assert.throws(() => render('replicaCount.web=0'), /minimum|singleton control requires/);
  assert.throws(() => render(...maintenance, 'replicaCount.web=1'), /maintenance validation requires/);
  assert.throws(() => render(...maintenance, 'replicaCount.execution=1'), /singleton control requires/);
});

async function clusterFixture(t, policyOverrides = {}) {
  let time = Date.now(),
    journal = null,
    version = 1,
    workloadVersion = '1',
    replicas = 3,
    outputFailure = null,
    fault = null,
    responseFailure = null,
    generation = 1;
  let annotations = {};
  let active = 0;
  const image = 'registry.test/api@sha256:' + 'a'.repeat(64),
    workload = 'rivet-ha-execution',
    release = 'rivet',
    namespace = policyOverrides.minReplicas === 1 ? 'rivet-staging-proof' : 'proof';
  const policy = autoscalerPolicy({
    stabilizationSeconds: 30,
    cooldownSeconds: 10,
    pollSeconds: 10,
    withdrawalSeconds: 1,
    ...policyOverrides,
  });
  const pods = new Map(),
    logs = [];
  const newPod = (ordinal) => {
    const name = `${workload}-${ordinal}`;
    const value = {
      metadata: {
        name,
        uid: `${name}-uid-${version++}`,
        resourceVersion: String(version++),
        annotations: { ...annotations },
        ownerReferences: [{ controller: true, kind: 'StatefulSet', uid: 'sts-uid', name: workload }],
      },
      spec: { containers: [{ name: 'api', resources: { requests: { cpu: '250m' } } }] },
      status: { phase: 'Running', conditions: [{ type: 'Ready', status: 'True' }] },
      retirement: {
        protocol: 1,
        withdrawalProtocol: 1,
        incarnation: `${name}-inc`,
        operationId: null,
        state: 'serving',
      },
    };
    pods.set(name, value);
    return value;
  };
  for (let i = 0; i < replicas; i++) newPod(i);
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost'),
      path = url.pathname;
    logs.push([req.method, path]);
    if (fault && fault(req, res) !== false) return;
    const json = (code, value) => {
      if (responseFailure?.(req.method, path, value)) {
        res.destroy();
        return;
      }
      res.writeHead(code, { 'content-type': 'application/json' });
      res.end(JSON.stringify(value));
    };
    let text = '';
    for await (const chunk of req) text += chunk;
    const body = text ? JSON.parse(text) : null;
    if (path.endsWith('/configmaps') && req.method === 'POST') {
      if (journal) return json(409, {});
      journal = { ...body, metadata: { ...body.metadata, resourceVersion: String(version++) } };
      return json(201, journal);
    }
    if (path.includes('/configmaps/')) {
      if (req.method === 'GET') return journal ? json(200, journal) : json(404, {});
      if (body.metadata.resourceVersion !== journal.metadata.resourceVersion) return json(409, {});
      journal = { ...body, metadata: { ...body.metadata, resourceVersion: String(version++) } };
      return json(200, journal);
    }
    if (path.endsWith(`/statefulsets/${workload}`)) {
      if (req.method === 'PATCH') {
        if (body[0].value !== 'sts-uid' || body[1].value !== workloadVersion) return json(409, {});
        annotations = body[2].value;
        workloadVersion = String(version++);
        generation++;
      }
      return json(200, {
        metadata: {
          uid: 'sts-uid',
          resourceVersion: workloadVersion,
          generation,
          labels: { 'app.kubernetes.io/instance': release },
        },
        status: { observedGeneration: generation },
        spec: {
          replicas,
          updateStrategy: { type: 'OnDelete' },
          template: { metadata: { annotations }, spec: { containers: [{ name: 'api', image }] } },
        },
      });
    }
    if (path.endsWith('/scale')) {
      if (req.method === 'GET')
        return json(200, { metadata: { uid: 'sts-uid', resourceVersion: workloadVersion }, spec: { replicas } });
      assert.equal(req.headers['content-type'], 'application/json-patch+json');
      assert.equal(body[0].value, 'sts-uid');
      assert.equal(body[1].value, workloadVersion);
      assert.equal(body[2].value, replicas);
      const previous = replicas;
      replicas = body[3].value;
      workloadVersion = String(version++);
      for (let i = previous; i < replicas; i++) newPod(i);
      for (let i = replicas; i < previous; i++) pods.delete(`${workload}-${i}`);
      return json(200, { spec: { replicas } });
    }
    if (path.includes('/horizontalpodautoscalers')) return json(200, { items: [] });
    if (path.includes('/endpointslices'))
      return json(200, {
        items: [
          {
            endpoints: [...pods.values()]
              .filter((p) => p.retirement.state === 'serving')
              .map((p) => ({ targetRef: { uid: p.metadata.uid }, conditions: { ready: true } })),
          },
        ],
      });
    if (path.includes('/metrics.k8s.io/'))
      return json(200, {
        items: [...pods.values()].map((p) => ({
          metadata: { name: p.metadata.name },
          timestamp: new Date(time).toISOString(),
          containers: [{ name: 'api', usage: { cpu: '1000000n' } }],
        })),
      });
    if (path.endsWith('/pods')) return json(200, { items: [...pods.values()] });
    if (path.includes('/pods/')) {
      const name = path.split('/').at(-1),
        p = pods.get(name);
      if (req.method === 'PATCH') {
        assert.equal(body[0].value, p.metadata.uid);
        assert.equal(body[1].value, p.metadata.resourceVersion);
        p.metadata.annotations = body[2].value;
        p.metadata.resourceVersion = String(version++);
        return json(200, p);
      }
      if (req.method === 'DELETE') {
        assert.ok(Number(req.headers['content-length']) > 0, 'UID preconditions must actually reach Kubernetes');
        assert.equal(body.preconditions.uid, p.metadata.uid);
        newPod(Number(name.split('-').at(-1)));
        return json(200, {});
      }
      return p ? json(200, p) : json(404, {});
    }
    json(404, {});
  });
  const sockets = new WebSocketServer({ server, handleProtocols: (protocols) => [...protocols][0] });
  sockets.on('connection', (socket, req) => {
    const url = new URL(req.url, 'http://localhost'),
      command = url.searchParams.getAll('command');
    logs.push(['EXEC', url.pathname, command.at(-1)]);
    assert.equal(url.searchParams.get('container'), 'api');
    const p = pods.get(url.pathname.split('/').at(-2));
    if (outputFailure === 'hang') return;
    if (command.includes('/opt/rivet/retire-backend.mjs')) {
      if (command.length > 2) {
        assert.equal(command[3], p.retirement.incarnation);
        p.retirement.operationId = command[2];
        p.retirement.state = command[4] === '--withdraw-only' ? 'withdrawing' : 'draining';
        p.status.conditions[0].status = 'False';
      }
      socket.send(Buffer.concat([Buffer.from([1]), Buffer.from(JSON.stringify(p.retirement))]));
    } else
      socket.send(
        Buffer.concat([
          Buffer.from([1]),
          Buffer.from(
            `rivet_published_execution_active_runs ${active}\nrivet_published_execution_admission_limit{mode="enforce"} 10\n`,
          ),
        ]),
      );
    if (outputFailure !== 'no-status')
      socket.send(
        Buffer.concat([
          Buffer.from([3]),
          Buffer.from(JSON.stringify({ status: outputFailure?.startsWith('exit') ? 'Failure' : 'Success' })),
        ]),
      );
    if (outputFailure !== 'exit-open') socket.close();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    for (const client of sockets.clients) client.terminate();
    sockets.close();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  const origin = `http://127.0.0.1:${server.address().port}`;
  const transport = createKubernetesTransport({
    origin,
    allowLoopbackHttp: true,
    WebSocketClass: WebSocket,
    token: () => 'local-test-only',
    timeoutMs: 150,
  });
  const io = createExecutionAutoscalerIO({
    transport,
    release,
    namespace,
    workload,
    service: 'rivet-execution',
    policy,
    image,
    now: () => time,
  });
  const tick = ({ runner = 'fixture', policy: activePolicy = policy } = {}) =>
    reconcileExecutionAutoscaling({
      io,
      release,
      namespace,
      manifestDigest: 'pinned',
      runner,
      policy: activePolicy,
      now: () => time,
    });
  return {
    io,
    tick,
    logs,
    pods,
    transport,
    origin,
    policy,
    now: () => time,
    responseFailure: (value) => {
      responseFailure = value;
    },
    advance: (seconds = 10) => {
      time += seconds * 1000;
    },
    replicas: () => replicas,
    active: (value) => {
      active = value;
    },
    outputFailure: (value) => {
      outputFailure = value;
    },
    fault: (value) => {
      fault = value;
    },
  };
}

test('Kubernetes retirement confirms the sole remaining staging peer before reaching one worker', async (t) => {
  const f = await clusterFixture(t, { minReplicas: 1 });
  for (let index = 0; index < 45; index++) {
    for (const pod of f.pods.values()) if (pod.retirement.state === 'draining') pod.retirement.state = 'drained';
    await f.tick();
    if (f.replicas() === 1 && (await f.io.readJournal()).phase === 'complete') break;
    f.advance();
  }
  assert.equal(f.replicas(), 1);
  assert.equal(f.pods.size, 1);
  assert.equal((await f.io.readJournal()).phase, 'complete');
  assert.equal([...f.pods.values()][0].retirement.state, 'serving');
});

test('real peer confirmation retains the old floor during a mid-drain staging policy change', async (t) => {
  const f = await clusterFixture(t, { minReplicas: 1 });
  const testPolicy = { ...f.policy, minReplicas: 2 };
  for (let i = 0; i < 10 && (await f.io.readJournal())?.phase !== 'draining'; i++) {
    await f.tick({ policy: testPolicy });
    f.advance();
  }
  const original = await f.io.readJournal();
  assert.equal(original.phase, 'draining');
  const departed = [...f.pods.values()].at(-1);
  departed.retirement.state = 'drained';
  const confirm = f.io.confirmPeers;
  const minimums = [];
  f.io.confirmPeers = async (...args) => {
    minimums.push(args[2]);
    return confirm(...args);
  };
  await f.tick();
  assert.equal(f.replicas(), 2);
  assert.deepEqual(minimums, [2]);
  for (let i = 0; i < 5 && (await f.io.readJournal()).phase !== 'complete'; i++) {
    f.advance();
    await f.tick();
  }
  assert.equal((await f.io.readJournal()).policyDigest, autoscalerPolicyDigest(testPolicy));
  await f.tick();
  assert.equal((await f.io.readJournal()).policyDigest, autoscalerPolicyDigest(f.policy));
});

test('actual HTTP/exec-WebSocket client observes admission demand, CAS scales, withdraws, drains and shrinks without developer calls', async (t) => {
  const f = await clusterFixture(t);
  f.active(10);
  assert.equal((await f.tick()).state, 'scaled-up');
  assert.equal(f.replicas(), 5);
  f.active(0);
  await f.tick();
  for (let i = 0; i < 4; i++) {
    f.advance();
    await f.tick();
  }
  assert.equal(f.logs.filter((l) => l[0] === 'EXEC' && l[2] === '--withdraw-only').length, 1);
  assert.equal((await f.tick()).state, 'waiting-for-routing');
  f.advance();
  assert.equal((await f.tick()).state, 'draining');
  assert.equal((await f.tick()).state, 'waiting-for-work');
  [...f.pods.values()].at(-1).retirement.state = 'drained';
  assert.equal((await f.tick()).state, 'scaled-down');
  assert.equal((await f.tick()).state, 'unfencing');
  assert.equal((await f.tick()).state, 'settled');
  assert.equal(f.replicas(), 4);
  assert.ok(f.logs.some((l) => l[0] === 'PATCH' && l[1].endsWith('/scale')));
  assert.equal(
    f.logs.some((l) => /backend|secrets/.test(l[1])),
    false,
  );
});

test('issued retirement settles during a metrics outage without load sampling or unrelated exec', async (t) => {
  const f = await clusterFixture(t);
  await f.tick();
  for (let i = 0; i < 4; i++) {
    f.advance();
    await f.tick();
  }
  assert.equal((await f.tick()).state, 'waiting-for-routing');
  f.advance();
  await f.tick();
  [...f.pods.values()].at(-1).retirement.state = 'drained';
  assert.equal((await f.tick()).state, 'scaled-down');
  const priorCalls = f.logs.length;
  f.fault((req, res) => {
    if (req.url.includes('/metrics.k8s.io/')) {
      res.writeHead(503);
      res.end('{}');
      return true;
    }
    return false;
  });
  f.outputFailure('hang');
  assert.equal((await f.tick()).state, 'unfencing');
  assert.equal((await f.tick()).state, 'settled');
  const calls = f.logs.slice(priorCalls);
  assert.equal(
    calls.some((call) => call[1].includes('/metrics.k8s.io/') || call[0] === 'EXEC'),
    false,
  );
  await assert.rejects(f.tick(), /Kubernetes/); // Missing metrics still fence a NEW load decision.
});

test('HTTP EndpointSlice delay and failed observation require a new full propagation window before exec begin', async (t) => {
  const f = await clusterFixture(t, { withdrawalSeconds: 60 });
  const targetUid = [...f.pods.values()].at(-1).metadata.uid;
  f.fault((req, res) => {
    if (!req.url.includes('/endpointslices')) return false;
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(
      JSON.stringify({ items: [{ endpoints: [{ targetRef: { uid: targetUid }, conditions: { ready: true } }] }] }),
    );
    return true;
  });
  await f.tick();
  for (let i = 0; i < 4; i++) {
    f.advance();
    await f.tick();
  }
  f.advance(61);
  assert.equal((await f.tick()).state, 'waiting-for-routing');
  f.fault(null);
  assert.equal((await f.tick()).state, 'waiting-for-routing');
  for (let i = 0; i < 3; i++) {
    f.advance();
    await f.tick();
  }
  f.fault((req, res) => {
    if (!req.url.includes('/endpointslices')) return false;
    res.writeHead(503);
    res.end('{}');
    return true;
  });
  await assert.rejects(f.tick(), /Kubernetes/);
  f.fault(null);
  assert.equal((await f.tick()).state, 'waiting-for-routing');
  for (let i = 0; i < 5; i++) {
    f.advance();
    assert.equal((await f.tick()).state, 'waiting-for-routing');
  }
  assert.equal(f.logs.filter((call) => call[0] === 'EXEC' && call[2] === '--begin-only').length, 0);
  f.advance();
  assert.equal((await f.tick()).state, 'draining');
  assert.equal(f.logs.filter((call) => call[0] === 'EXEC' && call[2] === '--begin-only').length, 1);
});

test('lease expiry during real peer queries prevents subsequent Kubernetes fence writes', async (t) => {
  const f = await clusterFixture(t);
  await f.tick();
  for (let i = 0; i < 2; i++) {
    f.advance();
    await f.tick();
  }
  const peers = f.io.confirmPeers;
  f.io.confirmPeers = async (...args) => {
    await peers(...args);
    f.advance(121);
  };
  f.advance();
  await assert.rejects(f.tick(), /lease|ownership/i);
  assert.equal(
    f.logs.some((call) => call[0] === 'PATCH'),
    false,
  );
});

test('an unrecorded replacement at a removed tail keeps the actual Kubernetes template fence intact', async (t) => {
  const f = await clusterFixture(t);
  await f.tick();
  for (let i = 0; i < 4; i++) {
    f.advance();
    await f.tick();
  }
  assert.equal((await f.tick()).state, 'waiting-for-routing');
  f.advance();
  await f.tick();
  const tail = [...f.pods.values()].at(-1);
  tail.retirement.state = 'drained';
  const recreated = structuredClone(tail);
  recreated.metadata.uid = 'unexpected-tail-uid';
  recreated.status.conditions[0].status = 'False';
  assert.equal((await f.tick()).state, 'scaled-down');
  f.pods.set(recreated.metadata.name, recreated);
  const before = f.logs.length;
  await assert.rejects(f.tick(), /ordinal was recreated/);
  assert.equal(
    f.logs.slice(before).some((call) => call[0] === 'PATCH' || call[0] === 'DELETE'),
    false,
  );
  assert.equal(await f.io.isFenced({ name: tail.metadata.name, workloadUid: 'sts-uid' }), true);
});

test('startup fencing covers same-UID container restarts and is retained until that exact pod disappears', async (t) => {
  const f = await clusterFixture(t);
  const target = { ...(await f.io.snapshot()).pods.at(-1), workloadUid: 'sts-uid' };
  await f.io.fence(target);
  assert.equal(await f.io.fenceObserved(target), true);
  const restartEnv = {
    RIVET_RUNNER_SLOT_ID: target.name,
    RIVET_EXECUTION_STARTUP_FENCE: f.pods.get(target.name).metadata.annotations['rivet.dev/execution-retirement-fence'],
  };
  assert.equal(restartEnv.RIVET_EXECUTION_STARTUP_FENCE, target.name);
  assert.throws(() => childEnvironments(restartEnv), /startup-fenced/);
  await f.io.clearFence(target); // Before an interior UID-precondition delete.
  assert.equal(await f.io.isFenced(target), false);
  assert.equal(f.pods.get(target.name).metadata.annotations['rivet.dev/execution-retirement-fence'], target.name);
  assert.throws(() => childEnvironments(restartEnv), /startup-fenced/);
});

test('an unconfirmed live-pod startup fence cannot authorize withdrawal', async (t) => {
  const f = await clusterFixture(t);
  const target = { ...(await f.io.snapshot()).pods.at(-1), workloadUid: 'sts-uid' };
  f.fault((req, res) => {
    if (req.method === 'PATCH' && req.url.includes('/pods/')) {
      res.writeHead(409);
      res.end('{}');
      return true;
    }
    return false;
  });
  await assert.rejects(f.io.fence(target), /409/);
  await assert.rejects(f.io.fenceObserved(target), /Pod startup fence intent/);
  assert.equal(
    f.logs.some((l) => l[0] === 'EXEC' && l[2] === '--withdraw-only'),
    false,
  );
});

test('inherited annotations survive growth and later retirements; partial fence writes converge over real HTTP', async (t) => {
  for (const loss of ['template', 'pod', 'pod-before-write'])
    await t.test(loss, async (t) => {
      const f = await clusterFixture(t);
      const tail = [...f.pods.values()].at(-1);
      tail.metadata.annotations['rivet.dev/execution-retirement-fence'] = 'rivet-ha-execution-1';
      let injected = false;
      if (loss === 'pod-before-write')
        f.fault((req, res) => {
          if (!injected && req.method === 'PATCH' && req.url.includes('/pods/')) {
            injected = true;
            res.writeHead(409);
            res.end('{}');
            return true;
          }
          return false;
        });
      else
        f.responseFailure((method, path) => {
          if (!injected && method === 'PATCH' && path.includes(loss === 'template' ? '/statefulsets/' : '/pods/')) {
            injected = true;
            return true;
          }
          return false;
        });
      await f.tick();
      for (let i = 0; i < 2; i++) {
        f.advance();
        await f.tick();
      }
      f.advance();
      await assert.rejects(f.tick(), /409|socket|hang|reset|request/i);
      assert.equal(injected, true);
      assert.equal((await f.io.readJournal()).phase, 'fencing');
      assert.equal(
        f.logs.some((l) => l[0] === 'EXEC' && l[2] === '--withdraw-only'),
        false,
      );
      // A crash can leave the last acknowledged lease intact, unlike a clean catch/finally.
      const interrupted = await f.io.readJournal();
      await f.io.writeJournal({ ...interrupted, leaseExpiresAt: f.now() + 120000 }, interrupted.resourceVersion);
      const beforeRestart = f.logs.length;
      assert.equal((await f.tick({ runner: 'replacement-controller' })).state, 'leased');
      assert.ok(f.logs.slice(beforeRestart).every((entry) => entry[0] === 'GET'));
      f.advance(121);
      // A new runner resumes from the persisted step intents, without replacing a pod.
      assert.equal((await f.tick({ runner: 'replacement-controller' })).state, 'withdrawing');
      assert.equal((await f.io.readJournal()).runner, 'replacement-controller');
      assert.equal(tail.metadata.annotations['rivet.dev/execution-retirement-fence'], tail.metadata.name);
      const writes = f.logs.filter((l) => l[0] === 'PATCH');
      assert.equal(writes.filter((l) => l[1].includes('/statefulsets/')).length, 1);
      assert.equal(writes.filter((l) => l[1].includes('/pods/')).length, loss === 'pod-before-write' ? 2 : 1);
      // Growth while this ordinal is fenced creates peers carrying its annotation.
      f.active(30);
      f.advance();
      assert.equal((await f.tick()).state, 'scaled-up');
      const grown = [...f.pods.values()].at(-1);
      assert.notEqual(grown.metadata.name, tail.metadata.name);
      assert.equal(grown.metadata.annotations['rivet.dev/execution-retirement-fence'], tail.metadata.name);
      f.active(0);
      f.advance();
      await f.tick();
      f.advance();
      await f.tick();
      tail.retirement.state = 'drained';
      assert.equal((await f.tick()).state, 'replacing-drained-owner');
      await f.tick();
      await f.tick();
      for (let i = 0; i < 8 && (await f.io.readJournal()).phase === 'complete'; i++) {
        f.advance();
        await f.tick();
      }
      assert.equal((await f.io.readJournal()).target.name, grown.metadata.name);
      assert.equal(grown.metadata.annotations['rivet.dev/execution-retirement-fence'], grown.metadata.name);
    });
});

test('fence intents reject foreign metadata, changed UIDs, process incarnations, leases and prior confirmations', async (t) => {
  for (const change of ['foreign', 'malformed', 'uid', 'incarnation', 'lease', 'confirmed'])
    await t.test(change, async (t) => {
      const f = await clusterFixture(t);
      const target = { ...(await f.io.snapshot()).pods.at(-1), workloadUid: 'sts-uid' };
      const pod = f.pods.get(target.name);
      if (change === 'foreign' || change === 'malformed') {
        pod.metadata.annotations['rivet.dev/execution-retirement-fence'] =
          change === 'foreign' ? 'other-2' : 'rivet-ha-execution-01';
        await assert.rejects(f.io.prepareFence(target), /Malformed|foreign/);
        return;
      }
      const intent = await f.io.prepareFence(target);
      if (change === 'uid') pod.metadata.uid = 'replaced';
      if (change === 'incarnation') pod.retirement.incarnation = 'restarted';
      if (change === 'confirmed') intent.steps.template.confirmed = true;
      const before = f.logs.length;
      await assert.rejects(
        f.io.convergeFence(target, intent, {
          authorize: async () => {
            if (change === 'lease') throw Error('lease expired');
          },
          confirm: async () => {},
        }),
        /changed|incarnation|diverged|lease/,
      );
      assert.equal(
        f.logs.slice(before).some((l) => l[0] === 'PATCH'),
        false,
      );
    });
});

test('legacy recovery is dry-run first, lease-bound, metadata-only and observes lost replies', async (t) => {
  const f = await clusterFixture(t);
  const target = {
    ...(await f.io.snapshot()).pods.at(-1),
    workloadUid: 'sts-uid',
    operationId: 'retirement',
    withdrawnAt: f.now(),
  };
  await f.io.fence(target);
  f.pods.get(target.name).metadata.annotations['rivet.dev/execution-retirement-fence'] = 'rivet-ha-execution-1';
  await f.io.writeJournal(
    {
      autoscalingProtocol: 1,
      phase: 'fencing',
      release: 'rivet',
      namespace: 'proof',
      manifestDigest: 'pinned',
      policyDigest: autoscalerPolicyDigest(f.policy),
      target,
      token: 'original-operation',
      runner: 'old-controller',
      leaseExpiresAt: f.now(),
    },
    undefined,
  );
  const binding = {
    release: 'rivet',
    namespace: 'proof',
    workload: 'rivet-ha-execution',
    manifestDigest: 'pinned',
    policyDigest: autoscalerPolicyDigest(f.policy),
  };
  const io = { ...f.io, verifyRepairBinding: async (b) => assert.deepEqual(b, binding) };
  const legacyStart = f.logs.length;
  await assert.rejects(f.tick(), /Pod startup fence intent/);
  assert.equal(
    f.logs.slice(legacyStart).some((l) => l[0] === 'PATCH'),
    false,
    'legacy journals are not silently adopted',
  );
  const before = f.logs.length;
  const plan = await prepareExecutionFenceRepair({ io, binding, now: f.now });
  assert.equal(
    f.logs.slice(before).some((l) => l[0] !== 'GET' && l[0] !== 'EXEC'),
    false,
  );
  await assert.rejects(applyExecutionFenceRepair({ io, plan, confirmation: 'wrong', now: f.now }), /confirmation/);
  let r = await io.readJournal();
  await io.writeJournal({ ...r, leaseExpiresAt: f.now() + 1000 }, r.resourceVersion);
  await assert.rejects(
    applyExecutionFenceRepair({ io, plan, confirmation: fenceRepairDigest(plan), now: f.now }),
    /valid lease/,
  );
  f.advance();
  let lost = false;
  f.responseFailure((method, path) => {
    if (!lost && method === 'PATCH' && path.includes('/pods/')) {
      lost = true;
      return true;
    }
    return false;
  });
  await assert.rejects(
    applyExecutionFenceRepair({ io, plan, confirmation: fenceRepairDigest(plan), now: f.now }),
    /socket|reset|hang/i,
  );
  const patches = f.logs.filter((l) => l[0] === 'PATCH').length;
  const result = await applyExecutionFenceRepair({ io, plan, confirmation: fenceRepairDigest(plan), now: f.now });
  assert.equal(result.outcome, 'metadata-confirmed');
  assert.equal(
    f.logs.filter((l) => l[0] === 'PATCH').length,
    patches,
    'observed successful metadata is never written again',
  );
  r = await io.readJournal();
  assert.equal(r.token, 'original-operation');
  assert.equal(r.phase, 'fencing');
  assert.equal(r.manifestDigest, 'pinned');
  assert.equal(r.fenceRepair.confirmed, true);
  assert.equal(
    f.logs
      .slice(before)
      .some(
        (l) =>
          l[0] === 'DELETE' || l[1].endsWith('/scale') || (l[0] === 'EXEC' && l[2] !== '/opt/rivet/retire-backend.mjs'),
      ),
    false,
  );
});

test('lost recovery-journal acknowledgement retains the lease and expired plans need explicit renewal', async (t) => {
  const f = await clusterFixture(t);
  const target = {
    ...(await f.io.snapshot()).pods.at(-1),
    workloadUid: 'sts-uid',
    operationId: 'retirement',
    withdrawnAt: f.now(),
  };
  await f.io.fence(target);
  f.pods.get(target.name).metadata.annotations['rivet.dev/execution-retirement-fence'] = 'rivet-ha-execution-1';
  const binding = {
    release: 'rivet',
    namespace: 'proof',
    workload: 'rivet-ha-execution',
    manifestDigest: 'pinned',
    policyDigest: autoscalerPolicyDigest(f.policy),
  };
  await f.io.writeJournal(
    {
      autoscalingProtocol: 1,
      phase: 'fencing',
      ...binding,
      target,
      token: 'original',
      runner: 'old',
      leaseExpiresAt: f.now(),
    },
    undefined,
  );
  const io = { ...f.io, verifyRepairBinding: async () => {} };
  const plan = await prepareExecutionFenceRepair({ io, binding, now: f.now });
  const start = f.logs.length;
  let lost = false;
  f.responseFailure((method, path) => {
    if (!lost && method === 'PUT' && path.includes('/configmaps/')) {
      lost = true;
      return true;
    }
    return false;
  });
  await assert.rejects(
    applyExecutionFenceRepair({ io, plan, confirmation: fenceRepairDigest(plan), now: f.now }),
    /socket|reset|hang/i,
  );
  assert.equal(
    f.logs.slice(start).some((l) => l[0] === 'PATCH'),
    false,
  );
  assert.ok((await io.readJournal()).leaseExpiresAt > f.now());
  await assert.rejects(
    applyExecutionFenceRepair({ io, plan, confirmation: fenceRepairDigest(plan), now: f.now }),
    /valid lease/,
  );
  f.advance(901);
  const expiredAt = f.logs.length;
  await assert.rejects(
    applyExecutionFenceRepair({ io, plan, confirmation: fenceRepairDigest(plan), now: f.now }),
    /current exact recovery plan/,
  );
  assert.equal(f.logs.length, expiredAt, 'expired approval must not access the cluster');
  const renewed = await prepareExecutionFenceRepair({ io, binding, now: f.now });
  assert.equal(renewed.supersedes, fenceRepairDigest(plan));
  assert.ok(f.logs.slice(expiredAt).every((l) => l[0] === 'GET' || l[0] === 'EXEC'));
  assert.equal(
    (await applyExecutionFenceRepair({ io, plan: renewed, confirmation: fenceRepairDigest(renewed), now: f.now }))
      .outcome,
    'metadata-confirmed',
  );
  assert.equal(f.logs.slice(start).filter((l) => l[0] === 'PATCH').length, 1);
});

test('conditional fence writes authorize after the last template or pod read, not before slow inspection', async (t) => {
  for (const resource of ['template', 'pod'])
    await t.test(resource, async (t) => {
      const f = await clusterFixture(t);
      const target = { ...(await f.io.snapshot()).pods.at(-1), workloadUid: 'sts-uid', operationId: 'retirement' };
      if (resource === 'pod') {
        await f.io.fence(target);
        f.pods.get(target.name).metadata.annotations['rivet.dev/execution-retirement-fence'] = 'rivet-ha-execution-1';
      }
      const intent = await f.io.prepareFence(target);
      if (resource === 'pod') intent.steps.template.confirmed = true;
      const deadline = f.now() + 120000;
      let reads = 0;
      f.fault((req) => {
        const path = resource === 'template' ? `/statefulsets/rivet-ha-execution` : `/pods/${target.name}`;
        if (req.method === 'GET' && req.url.endsWith(path) && ++reads === (resource === 'template' ? 2 : 6))
          f.advance(121);
        return false;
      });
      const start = f.logs.length;
      await assert.rejects(
        f.io.convergeFence(target, intent, {
          authorize: async () => {
            if (f.now() >= deadline) throw Error('lease expired');
          },
          confirm: async () => {},
        }),
        /lease expired/,
      );
      assert.equal(
        f.logs.slice(start).some((l) => l[0] === 'PATCH'),
        false,
      );
    });
});

test('real HTTP retirement completion cannot poison later growth recovery with old fence steps', async (t) => {
  const f = await clusterFixture(t);
  let retired = false;
  for (let i = 0; i < 30; i++) {
    f.advance();
    for (const pod of f.pods.values()) if (pod.retirement.state === 'draining') pod.retirement.state = 'drained';
    await f.tick();
    if (f.replicas() === 2 && (await f.io.readJournal()).phase === 'complete') {
      retired = true;
      break;
    }
  }
  assert.equal(retired, true);
  assert.equal((await f.io.readJournal()).fence, null);
  f.active(9);
  let lost = false;
  f.responseFailure((method, path) => {
    if (!lost && method === 'PATCH' && path.endsWith('/scale')) {
      lost = true;
      return true;
    }
    return false;
  });
  await assert.rejects(f.tick(), /socket|reset|hang/i);
  assert.equal((await f.io.readJournal()).phase, 'scaling');
  const issued = f.logs.filter((entry) => entry[0] === 'PATCH' && entry[1].endsWith('/scale')).length;
  assert.equal((await f.tick({ runner: 'growth-recovery' })).state, 'scale-observed');
  assert.equal(f.logs.filter((entry) => entry[0] === 'PATCH' && entry[1].endsWith('/scale')).length, issued);
});

test('lost fence response plus journal cleanup outage preserves both failures and the live lease', async (t) => {
  const f = await clusterFixture(t);
  let lost = false,
    cleanupFailed = false;
  f.responseFailure((method, path) => {
    if (!lost && method === 'PATCH' && path.includes('/statefulsets/')) {
      lost = true;
      return true;
    }
    return false;
  });
  f.fault((req, res) => {
    if (lost && !cleanupFailed && req.method === 'GET' && req.url.includes('/configmaps/')) {
      cleanupFailed = true;
      res.writeHead(503);
      res.end('{}');
      return true;
    }
    return false;
  });
  for (let i = 0; i < 3; i++) {
    await f.tick();
    f.advance();
  }
  await assert.rejects(f.tick(), (error) => {
    assert.ok(error instanceof AggregateError);
    assert.match(error.errors[0].message, /socket|reset|hang/i);
    assert.match(error.errors[1].message, /503/);
    return true;
  });
  const record = await f.io.readJournal();
  assert.equal(record.phase, 'fencing');
  assert.ok(record.leaseExpiresAt > f.now());
  assert.equal((await f.tick({ runner: 'replacement-controller' })).state, 'leased');
  f.advance(121);
  assert.equal((await f.tick({ runner: 'replacement-controller' })).state, 'withdrawing');
  assert.equal(f.logs.filter((entry) => entry[0] === 'PATCH' && entry[1].includes('/statefulsets/')).length, 1);
  assert.equal(
    f.logs.some((entry) => entry[0] === 'DELETE'),
    false,
  );
});

test('exec requires an explicit successful exit status and enforces its deadline', async (t) => {
  const f = await clusterFixture(t);
  for (const failure of ['exit', 'exit-open', 'no-status', 'hang']) {
    f.outputFailure(failure);
    await assert.rejects(f.io.snapshot(), (error) => {
      assert.match(error.message, /successful exit|reported failure|exec failed|deadline/);
      if (failure.startsWith('exit')) assert.ok(error instanceof KubernetesExecFailed);
      return true;
    });
  }
});

test('real HTTP JSON, HTML, conflict, permission and timeout failures do not become zero-demand data', async (t) => {
  const f = await clusterFixture(t);
  for (const fault of [
    (_, r) => {
      r.writeHead(503);
      r.end('{"error":"unavailable"}');
    },
    (_, r) => {
      r.writeHead(200);
      r.end('<html>error</html>');
    },
    (_, r) => {
      r.writeHead(409);
      r.end('{}');
    },
    (_, r) => {
      r.writeHead(403);
      r.end('{}');
    },
    () => {},
  ]) {
    f.fault(fault);
    await assert.rejects(f.tick(), /Kubernetes/);
  }
  assert.equal(
    f.logs.some((l) => l[0] === 'PATCH' || l[0] === 'DELETE'),
    false,
  );
});

test('UID and process ownership checks reject foreign execution pods before commands or deletion', async (t) => {
  const f = await clusterFixture(t);
  const p = [...f.pods.values()][0];
  p.metadata.ownerReferences[0].uid = 'foreign';
  await assert.rejects(f.io.snapshot(), /foreign controller/);
  await assert.rejects(
    f.io.remove({ name: p.metadata.name, uid: p.metadata.uid, workloadUid: 'sts-uid' }),
    /UID or controller/,
  );
  assert.equal(
    f.logs.some((l) => l[0] === 'DELETE' || l[0] === 'EXEC'),
    false,
  );
});

test('strict transport rejects remote plaintext and unreachable local connections fail boundedly', async () => {
  assert.throws(() => createKubernetesTransport({ origin: 'http://production.example' }), /HTTPS/);
  assert.throws(
    () => createKubernetesTransport({ origin: 'http://user:pass@127.0.0.1', allowLoopbackHttp: true }),
    /HTTPS/,
  );
  const api = createKubernetesTransport({
    origin: 'http://127.0.0.1:1',
    allowLoopbackHttp: true,
    token: () => 'test',
    timeoutMs: 50,
  });
  await assert.rejects(api.json('GET', '/version'));
  assert.equal(cpuQuantity('250m'), 0.25);
  assert.equal(cpuQuantity('1000000n'), 0.001);
  assert.throws(() => cpuQuantity('garbage'));
});

test('expired credential lookup cannot send Kubernetes writes even if the timeout callback has not run', async (t) => {
  let elapsed = 0;
  t.mock.method(performance, 'now', () => elapsed);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const received = [];
  const server = createServer((request, response) => {
    received.push(request.method);
    response.end('{}');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections();
    return new Promise((resolve) => server.close(resolve));
  });
  const budgets = [];
  const api = createKubernetesTransport({
    origin: `http://127.0.0.1:${server.address().port}`,
    allowLoopbackHttp: true,
    timeoutMs: 50,
    token: (ms) => {
      budgets.push(ms);
      elapsed += 50;
      return 'fixture';
    },
    WebSocketClass: class {
      constructor() {
        received.push('exec');
        throw Error('Unexpected exec dispatch');
      }
    },
  });
  const outcomes = [];
  for (const method of ['POST', 'DELETE', 'exec']) {
    const request = method === 'exec' ? api.exec('/pods/fixture/exec', ['true']) : api.json(method, '/pods/fixture');
    outcomes.push(
      await request.then(
        () => '',
        (error) => error.message,
      ),
    );
  }
  assert.deepEqual(received, []);
  assert.deepEqual(budgets, [50, 50, 50]);
  for (const outcome of outcomes) assert.match(outcome, /deadline/);
});

test('transport retries explicit GET throttling with Retry-After and a bounded fallback', async (t) => {
  for (const retryAfter of ['0', new Date(0).toUTCString(), 'invalid', undefined, '1'])
    await t.test(retryAfter ?? 'missing header', async (child) => {
      let calls = 0;
      const server = createServer((request, response) => {
        calls++;
        assert.equal(request.method, 'GET');
        assert.equal(request.headers.authorization, 'Bearer local-test-only');
        if (calls === 1) {
          response.writeHead(429, retryAfter === undefined ? {} : { 'retry-after': retryAfter });
          response.end('private provider diagnostics');
        } else response.end('{"kind":"APIResourceList","resources":[]}');
      });
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      child.after(() => {
        server.closeAllConnections();
        return new Promise((resolve) => server.close(resolve));
      });
      const api = createKubernetesTransport({
        origin: `http://127.0.0.1:${server.address().port}`,
        allowLoopbackHttp: true,
        token: () => 'local-test-only',
        timeoutMs: 3000,
      });
      const started = performance.now();
      assert.deepEqual(await api.json('GET', '/apis/networking.gke.io/v1'), {
        kind: 'APIResourceList',
        resources: [],
      });
      const elapsed = performance.now() - started;
      assert.equal(calls, 2);
      if (retryAfter === '1') assert.ok(elapsed >= 900, 'Retry-After delay was ignored');
      if (retryAfter === 'invalid' || retryAfter === undefined)
        assert.ok(elapsed >= 200, 'Missing or invalid Retry-After must not hot-loop');
    });
});

test('transport throttling cannot replay writes, retry other failures or exceed read attempt and time limits', async (t) => {
  for (const scenario of [
    { method: 'GET', status: 429, retryAfter: '0', expectedCalls: 3 },
    { method: 'GET', status: 429, retryAfter: '60', expectedCalls: 1 },
    { method: 'GET', status: 429, retryAfter: new Date(Date.now() + 60000).toUTCString(), expectedCalls: 1 },
    { method: 'GET', status: 503, expectedCalls: 1 },
    { method: 'GET', status: 403, expectedCalls: 1 },
    { method: 'POST', status: 429, retryAfter: '0', expectedCalls: 1 },
    { method: 'PATCH', status: 429, retryAfter: '0', expectedCalls: 1 },
    { method: 'DELETE', status: 429, retryAfter: '0', expectedCalls: 1 },
    { method: 'GET', status: 429, retryAfter: '1', hangAfterThrottle: true, expectedCalls: 2 },
    { method: 'GET', reset: true, expectedCalls: 1 },
  ])
    await t.test(JSON.stringify(scenario), async (child) => {
      let calls = 0;
      const server = createServer((request, response) => {
        calls++;
        assert.equal(request.method, scenario.method);
        if (scenario.reset) return request.socket.destroy();
        if (scenario.hangAfterThrottle && calls > 1) return;
        response.writeHead(
          scenario.status,
          scenario.retryAfter === undefined ? {} : { 'retry-after': scenario.retryAfter },
        );
        response.end('private provider diagnostics');
      });
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      child.after(() => {
        server.closeAllConnections();
        return new Promise((resolve) => server.close(resolve));
      });
      const api = createKubernetesTransport({
        origin: `http://127.0.0.1:${server.address().port}`,
        allowLoopbackHttp: true,
        token: () => 'local-test-only',
        timeoutMs: scenario.hangAfterThrottle ? 1500 : 400,
      });
      const started = performance.now();
      await assert.rejects(api.json(scenario.method, '/api/v1/namespaces/fixture/pods'), (error) => {
        assert.ok(!error.message.includes('private provider diagnostics'));
        return scenario.reset || scenario.hangAfterThrottle
          ? /deadline|socket/i.test(error.message)
          : error.message.includes(String(scenario.status));
      });
      assert.equal(calls, scenario.expectedCalls);
      if (scenario.hangAfterThrottle)
        assert.ok(performance.now() - started < 2100, 'Read retries reset the original deadline');
    });
});

test(
  'optional Postman simulation exercises the same real transport and distinct dependency failures',
  { skip: !process.env.RIVET_AUTOSCALER_SIMULATION },
  async () => {
    const api = createKubernetesTransport({
      origin: process.env.RIVET_AUTOSCALER_SIMULATION,
      allowLoopbackHttp: true,
      token: () => 'test',
      timeoutMs: 500,
    });
    assert.deepEqual(await api.json('GET', '/kube/ok'), { kind: 'APIResourceList' });
    assert.equal(await api.json('GET', '/kube/missing'), null);
    await assert.rejects(api.json('GET', '/kube/json-error'), /503/);
    await assert.rejects(api.json('GET', '/kube/html-error'), /502/);
    await assert.rejects(api.json('GET', '/kube/hang'), /deadline/);
  },
);

for (const fail of [false, true])
  test(`snapshot overlaps independent Pod reads and joins failures without mutation: ${fail}`, async (t) => {
    const f = await clusterFixture(t);
    const exec = f.transport.exec.bind(f.transport);
    let active = 0,
      peak = 0;
    f.transport.exec = async (...args) => {
      active++;
      peak = Math.max(peak, active);
      try {
        await new Promise(setImmediate);
        if (fail && args[0].includes('-0/exec')) throw Error('Injected observation failure');
        return await exec(...args);
      } finally {
        active--;
      }
    };
    if (fail) await assert.rejects(f.io.snapshot(), /Injected observation failure/);
    else assert.equal((await f.io.snapshot()).pods.length, 3);
    assert.equal(peak, 3);
    assert.equal(active, 0, 'All started observations must settle before the caller can mutate');
    assert.ok(f.logs.every((entry) => !['PATCH', 'POST', 'DELETE', 'PUT'].includes(entry[0])));
  });

test('removal recovery does not reuse readiness from before the replacement process query', async (t) => {
  const f = await clusterFixture(t);
  const replacement = [...f.pods.values()][0];
  const exec = f.transport.exec.bind(f.transport);
  f.transport.exec = async (...args) => {
    const result = await exec(...args);
    if (args[0].includes(`/${replacement.metadata.name}/exec`)) replacement.status.conditions[0].status = 'False';
    return result;
  };
  const snapshot = await f.io.snapshot({ demand: false, replacement: replacement.metadata.name });
  assert.equal(snapshot.pods.find((pod) => pod.name === replacement.metadata.name).ready, false);
  assert.ok(f.logs.every((entry) => !['PATCH', 'POST', 'DELETE', 'PUT'].includes(entry[0])));
});
