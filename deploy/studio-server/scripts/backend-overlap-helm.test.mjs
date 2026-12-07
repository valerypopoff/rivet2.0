import { ReusableProviderGate } from './qualification/provider-gate.mjs';
import { getStudioServerReleaseManifestDigest } from './lib/studio-server-release-manifest.mjs';
import { stagingReleasePair } from './test-fixtures/release-pair.mjs';
import { serveProtectedRequests } from './test-fixtures/protected-requests.mjs';
import { performance } from 'node:perf_hooks';
import { stringify } from 'yaml';
import { retained } from './test-fixtures/retained-staging.mjs';
import { actor } from './test-fixtures/reusable-staging.mjs';
import { cleanupRetainedStaging, verifyRetainedStagingCleanup } from './lib/retained-staging-cleanup.mjs';
import { focusedContinuityProviderFacts } from './fixtures/continuity-provider-facts.mjs';
import { assertContinuityProviderFacts, compileRequestContinuityEvidence } from './lib/request-continuity-evidence.mjs';
import { continuityAdmissionCode, ProviderRequestContinuity } from './qualification/provider-request-continuity.mjs';
import { assertProtectedProxyTemplate } from './lib/request-continuity.mjs';
import { qualificationExecutionBaseline } from './lib/ha-release-evidence.mjs';
import { qualificationHash } from './lib/runtime-qualification-execution.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { resolveHelmBinOrThrow } from './lib/k8s-tools.mjs';
import { backendUpgradeBudget } from './lib/backend-upgrade-budget.mjs';
import { assertChartDiskClaims, stagingReleaseName } from './lib/staging-disk-claims.mjs';
import { renderedKubernetesResources } from './kubernetes-runtime-control-local.mjs';

const namespaceUid = 'f70a25bb-0c5f-44e4-9da4-3b347f87331d';
const idleValuesPath = 'deploy/studio-server/examples/execution-staging.values.example.yaml';
function render(overrides = [], staging) {
  return spawnSync(
    resolveHelmBinOrThrow(process.cwd()),
    [
      'template',
      staging ? stagingReleaseName : 'rivet',
      'deploy/studio-server/helm',
      '-n',
      staging?.namespace ?? 'fixture',
      '-f',
      'deploy/studio-server/helm/overlays/local-kubernetes.yaml',
      '-f',
      'deploy/studio-server/helm/overlays/gke-ha.yaml',
      '-f',
      'deploy/studio-server/helm/overlays/gke-runtime-ha.yaml',
      '-f',
      'deploy/studio-server/helm/overlays/gke-compact-edge.yaml',
      ...(staging
        ? [
            '-f',
            'deploy/studio-server/helm/overlays/gke-runtime-autoscaling.yaml',
            '-f',
            'deploy/studio-server/helm/overlays/gke-proxy-continuity.yaml',
            '-f',
            idleValuesPath,
            ...(staging.values ? ['-f', '-'] : []),
            '--set',
            'requestContinuity.routeName=fixture-route,requestContinuity.backendPolicyName=fixture-policy,requestContinuity.gatewayName=fixture-gateway,requestContinuity.gcpProject=fixture-project,requestContinuity.gcpRegion=europe-central2',
          ]
        : []),
      '--set',
      `objectStorage.bucket=fixture,postgres.maxConnections=250,ha.controlPlane.mode=singleton-overlap,ha.namespaceUid=${namespaceUid}`,
      ...overrides.flatMap((value) => ['--set', value]),
    ],
    { encoding: 'utf8', windowsHide: true, input: staging?.values && stringify(staging.values) },
  );
}
test('overlap renders one backend, existing RWO storage and backend-only same-node placement', () => {
  // Helm emits a plain number for this valid exponential byte quantity.
  const legacyRestore = { enabled: true, size: '103079215104e0' };
  const result = render([
    `fullnameOverride=${stagingReleaseName}`,
    `legacyRestore.size=${legacyRestore.size}`,
    'legacyRestore.storageClassName=standard-rwo',
  ]);
  assert.equal(result.status, 0, result.stderr);
  const resources = renderedKubernetesResources(result.stdout);
  assertChartDiskClaims(resources, { namespace: 'fixture', storageClassName: 'standard-rwo', legacyRestore });
  const backend = resources.find(
    (r) => r.kind === 'StatefulSet' && r.metadata.labels['app.kubernetes.io/component'] === 'backend',
  );
  assert.equal(backend.spec.replicas, 1);
  assert.equal(backend.spec.updateStrategy.type, 'OnDelete');
  const spec = backend.spec.template.spec;
  assert.equal(
    spec.affinity.podAffinity.requiredDuringSchedulingIgnoredDuringExecution[0].topologyKey,
    'kubernetes.io/hostname',
  );
  assert.equal(spec.affinity.podAntiAffinity, undefined);
  assert.ok(!spec.topologySpreadConstraints?.length);
  assert.equal(spec.containers.find((c) => c.name === 'backend').resources.requests.memory, '1536Mi');
  assert.deepEqual(spec.containers.find((c) => c.name === 'backend').command, [
    '/sbin/tini',
    '-s',
    '--',
    'node',
    '/opt/rivet/backend-supervisor.mjs',
  ]);
  const claim = resources.find((r) => r.kind === 'PersistentVolumeClaim');
  assert.deepEqual(claim.spec.accessModes, ['ReadWriteOnce']);
  assert.equal(
    spec.volumes.find((v) => v.name === 'legacy-restore').persistentVolumeClaim.claimName,
    claim.metadata.name,
  );
  const execution = resources.find(
    (r) => r.kind === 'StatefulSet' && r.metadata.labels['app.kubernetes.io/component'] === 'execution',
  );
  assert.ok(execution.spec.template.spec.affinity.podAntiAffinity);
  const runtime = execution.spec.template.spec.containers.find((c) => c.name === 'api');
  assert.deepEqual(runtime.command, ['/sbin/tini', '-s', '--', 'node', '/opt/rivet/backend-supervisor.mjs']);
  assert.equal(runtime.env.find((entry) => entry.name === 'RIVET_HA_CONTROL_PLANE_MODE').value, 'singleton-overlap');
  assert.equal(
    resources.some((r) => r.metadata.labels?.['app.kubernetes.io/component'] === 'maintenance'),
    false,
  );
  const surge = render([
    `fullnameOverride=${stagingReleaseName}`,
    'replicaCount.backend=2',
    `ha.rolloutResourceVersions.${backend.metadata.name}=123`,
    `ha.rolloutResourceVersions.pdb/${backend.metadata.name}=456`,
  ]);
  assert.equal(surge.status, 0, surge.stderr);
  const budget = (items) =>
    items.find((r) => r.kind === 'PodDisruptionBudget' && r.metadata.name === backend.metadata.name);
  assert.deepEqual(budget(resources).spec, { maxUnavailable: 1, selector: backend.spec.selector });
  const guarded = budget(renderedKubernetesResources(surge.stdout));
  assert.deepEqual(guarded.spec, { maxUnavailable: 0, selector: backend.spec.selector });
  assert.equal(guarded.metadata.resourceVersion, '456');
});

test('retained compact staging carries traffic proof and its guarded policy from idle through upgrade and back to verified idle', async (t) => {
  const f = await retained(t);
  const releases = stagingReleasePair();
  const predecessorManifestDigest = getStudioServerReleaseManifestDigest(releases.previous, { requirePromoted: true });
  const first = f.make('rivet-q-123-1', undefined, { candidateManifestDigest: predecessorManifestDigest });
  await first.arm(actor);
  const namespace = await first.namespace({ create: true });
  await first.claimCleanup(actor);
  await first.change((r) => {
    r.acceptedWorkSettled = true;
  });
  await first.application.finish({
    healthy: true,
    dataCleaned: true,
    manifestDigest: first.operation.candidateManifestDigest,
  });
  assert.equal((await verifyRetainedStagingCleanup(first)).retainedApplication.phase, 'idle');
  const overrides = [`fullnameOverride=${stagingReleaseName}`, 'ha.controlPlane.mode=singleton'];
  const rendered = (values) => {
    const result = render(overrides, { namespace: namespace.metadata.name, values });
    assert.equal(result.status, 0, result.stderr);
    return renderedKubernetesResources(result.stdout);
  };
  const idleResources = rendered();
  const worker = idleResources.find(
    (r) => r.kind === 'StatefulSet' && r.metadata.labels?.['app.kubernetes.io/component'] === 'execution',
  );
  const api = worker.spec.template.spec.containers.find((c) => c.name === 'api');
  const admission = JSON.parse(api.env.find((v) => v.name === 'RIVET_DEPLOYMENT_PUBLISHED_EXECUTION_DEFAULTS').value);
  const { cpu, memory } = api.resources.requests;
  const profile = {
    minReplicas: worker.spec.replicas,
    maxActiveRunsPerPod: admission.maxActiveRunsPerPod,
    requests: { cpu, memory },
  };
  const { operation: proof, upgrade } = focusedContinuityProviderFacts({ adopted: true, singleton: true });
  const next = f.make('rivet-q-124-1', first.operation.candidateManifestDigest, {
    ...proof,
    ...releases,
    predecessorManifestDigest,
    candidateManifestDigest: getStudioServerReleaseManifestDigest(releases.candidate),
    stagingExecutionProfile: profile,
  });
  await next.arm(actor);
  assert.equal((await next.namespace()).metadata.uid, namespace.metadata.uid);
  assert.equal((await next.read()).record.retainedApplication.bootstrap, false);
  const operation = next.operation;
  const budgetFrom = (resources) =>
    resources.find(
      (r) =>
        r.kind === 'PodDisruptionBudget' && r.spec.selector.matchLabels['app.kubernetes.io/component'] === 'backend',
    );
  const live = budgetFrom(idleResources);
  const name = live.metadata.name;
  const marker = 'rivet.io/backend-upgrade';
  const context = {
    backend: { metadata: { name }, spec: { selector: live.spec.selector } },
    namespace: namespace.metadata.name,
    release: stagingReleaseName,
    kube: async (args) => {
      assert.deepEqual(args, ['get', 'pdb', name, '-o', 'json']);
      return { stdout: JSON.stringify(live) };
    },
  };
  Object.assign(live.metadata, {
    namespace: context.namespace,
    uid: 'same-budget',
    resourceVersion: '456',
    annotations: {
      'meta.helm.sh/release-name': context.release,
      'meta.helm.sh/release-namespace': context.namespace,
      [marker]: 'upgrade',
    },
  });
  live.spec.maxUnavailable = 0;
  const held = await backendUpgradeBudget(context).templateGuard({
    record: { token: 'upgrade', backendBudgetUid: live.metadata.uid },
  });
  const candidateValues = {
    resources: { execution: { requests: profile.requests } },
    publishedExecutionAdmission: admission,
    ha: { stagingSingleExecution: false },
    replicaCount: { execution: qualificationExecutionBaseline(operation) },
    autoscaling: { executionController: { enabled: true }, execution: { minReplicas: operation.policy.minReplicas } },
  };
  let deployed;

  // Exercise the handoff observer against the rendered compact proxy. Only an
  // original Pod entering termination may release the accepted synthetic calls.
  const facts = upgrade.requestContinuity;
  const gate = {
    operation,
    config: { release: stagingReleaseName, baseUrl: 'https://fixture.invalid' },
    assertProofContext: async () => {},
    artifact: async () => {},
  };
  const probes = new ProviderRequestContinuity(gate);
  probes.prepared = true;
  probes.endpoint = 'fixture';
  const pod = (uid, deleting = false) => ({
    metadata: {
      uid,
      name: uid,
      labels: { 'app.kubernetes.io/component': 'proxy' },
      ...(deleting ? { deletionTimestamp: 'observed' } : {}),
    },
    status: { conditions: [{ type: 'Ready', status: 'True' }] },
  });
  const executor = {
    metadata: {
      name: 'execution-owner',
      uid: 'execution-owner',
      labels: { 'app.kubernetes.io/component': 'execution' },
    },
    spec: { containers: [{ name: 'api' }] },
  };
  gate.pods = async () => [pod('original'), executor];
  const candidateResources = rendered(candidateValues);
  const old = structuredClone(
    candidateResources.find((r) => r.kind === 'Deployment' && r.metadata.name === `${stagingReleaseName}-proxy`),
  );
  assert.equal(old.spec.replicas, 1);
  assertProtectedProxyTemplate(old.spec.template, operation.requestContinuityProfile);
  old.metadata.uid = facts.replacement.deploymentUid;
  old.spec.template.spec.containers[0].image += '-old';
  const cohort = facts.requests.filter((r) => r.stage === 'protected-roll');
  const dispatch = Date.parse(facts.replacement.dispatchedAt);
  t.mock.timers.enable({ apis: ['Date'], now: dispatch - 1000 });
  t.mock.method(performance, 'now', () => Date.now() - (dispatch - 1000));
  const files = new Map(),
    sleeping = [];
  const fs = {
    writeFileSync: (p, data, { flag }) => {
      assert.equal(flag, 'wx');
      assert.ok(!files.has(p));
      files.set(p, data);
    },
    readFileSync: (p) => files.get(p),
    existsSync: (p) => files.has(p),
  };
  const requireFixture = (module) => {
    if (module === 'node:fs') return fs;
    if (module === 'node:perf_hooks') return { performance };
    assert.equal(module, 'node:timers/promises');
    return { setTimeout: () => new Promise((resolve) => sleeping.push(resolve)) };
  };
  const executeFixture = new Function('inputs', 'require', 'process', continuityAdmissionCode);
  serveProtectedRequests(t, async (body) => {
    if (!body) return 'ready';
    const result = await executeFixture({ input: { value: body } }, requireFixture, {
      env: { HOSTNAME: 'execution-owner' },
    });
    assert.equal(result.delay.value, 0);
    return JSON.stringify({ output: result.output });
  });
  gate.kube = async (args) => {
    if (args[0] === 'get') return { stdout: JSON.stringify(old) };
    assert.deepEqual(args.slice(0, 7), ['exec', 'execution-owner', '-c', 'api', '--', 'node', '-e']);
    let stdout = '';
    new Function('require', 'process', 'console', args[7])(
      requireFixture,
      { argv: ['node', args[8]], env: { HOSTNAME: 'execution-owner' } },
      {
        log: (s) => {
          stdout += s;
        },
      },
    );
    return { stdout };
  };
  gate.continuityProbes = probes;
  gate.currentManifest = operation.previous;
  gate.resources = async (values) => {
    assert.equal(values, candidateValues);
    return candidateResources;
  };
  gate.values = () => candidateValues;
  gate.deploymentSafety = () => ({});
  // Drive the real provider adapter. Substitute only the cluster mutation
  // and its rollout journal for this local test.
  gate.runRollout = async ({ artifact, applyTemplates, restoreAutoscalers }) => {
    await artifact('ha-rollout.json', JSON.stringify({ phase: 'templates', proxyContinuity: { phase: 'prepared' } }));
    assert.equal(sleeping.length, 3);
    assert.equal(probes.replacement.dispatchedAt, undefined);
    t.mock.timers.tick(1000);
    await applyTemplates([], { ha: { rolloutResourceVersions: held } }, { waitForReady: false });
    probes.observeProxyPods([pod('replacement'), executor]);
    assert.equal(probes.replacement.observedAt, undefined);
    t.mock.timers.tick(240000);
    assert.equal(
      probes.requests.some((r) => r.finishedAt),
      false,
    );
    probes.observeProxyPods([pod('original', true), pod('replacement'), executor]);
    t.mock.timers.tick(50);
    sleeping.splice(0).forEach((wake) => wake());
    await probes.settleCohort('protected-roll');
    await restoreAutoscalers([], { ha: { rolloutResourceVersions: held } });
  };
  gate.apply = async (values, label, options) => {
    assert.deepEqual(values.ha.rolloutResourceVersions, held);
    if (label === 'provider-roll-final.json') {
      deployed = values;
      return;
    }
    assert.equal(label, 'provider-roll-template.json');
    assert.equal(options.waitForReady, false);
    const guarded = budgetFrom(rendered(values));
    assert.deepEqual(guarded.spec, live.spec);
    assert.equal(guarded.metadata.resourceVersion, '456');
    await options.beforeWrite();
    assert.ok(probes.replacement.dispatchedAt);
  };
  await ReusableProviderGate.prototype.roll.call(gate, operation.candidate.images);
  facts.replacement = { ...probes.replacement, after: ['replacement'] };
  // Former behavior: complete bodies and recordings, yet no caller spans retirement.
  const checks = {};
  const verify = () =>
    assertContinuityProviderFacts(upgrade, operation, 'upgrade', (key, value) => {
      checks[key] = value;
    });
  assert.throws(verify, /complete after the disruption/);
  assert.deepEqual(checks, {
    'caller-response': 'passed',
    'request-timing': 'passed',
    'five-minute-deadline': 'passed',
    'recording-verification': 'passed',
    'proxy-retirement-overlap': 'failed',
  });
  // The fixture catalog supplies recording IDs. Timestamps and full responses
  // come directly from the three actual provider transport collectors above.
  for (const r of probes.requests) {
    const entry = cohort.find((x) => x.transport === r.transport);
    Object.assign(entry, r);
  }
  verify();
  const recording = cohort[0].recordingId;
  delete cohort[0].recordingId;
  assert.throws(verify);
  assert.equal(checks['recording-verification'], 'failed');
  assert.equal(checks['five-minute-deadline'], 'passed');
  assert.equal(checks['proxy-retirement-overlap'], 'passed');
  cohort[0].recordingId = recording;
  const verified = compileRequestContinuityEvidence(operation, upgrade);
  assert.equal(verified.completedRequests, 15);
  assert.equal(checks['proxy-retirement-overlap'], 'passed');
  t.mock.timers.reset();
  // The release operation restores this same object after its last Helm write.
  live.spec.maxUnavailable = 1;
  delete live.metadata.annotations[marker];
  live.metadata.resourceVersion = '489';
  await next.claimCleanup(actor);
  const folder = { relativePath: next.operation.operationId, namespaceId: 'test-folder' };
  await next.change((r) =>
    Object.assign(r, {
      phase: 'settled',
      acceptedWorkSettled: true,
      testPhases: { upgrade: { state: 'acknowledged' } },
      fixtureFolder: folder,
      fixtureCreations: [],
    }),
  );
  let present = true;
  Object.assign(gate, {
    state: next,
    config: { ...gate.config, namespace: context.namespace },
    kube: context.kube,
    retainedSecrets: async () => {},
    loadWorkflowKey: async () => {},
    requestWorkflow: async (_base, route, options) => {
      if (route === '/api/workflows/tree')
        return { folders: present ? [{ ...folder, projects: [], folders: [] }] : [] };
      assert.equal(route, '/api/workflows/namespace/mutate');
      const command = JSON.parse(options.body);
      assert.deepEqual(command.expectedSource, { id: folder.namespaceId });
      assert.equal(command.command.relativePath, folder.relativePath);
      assert.equal(command.command.kind, 'delete');
      present = false;
    },
    verifyProtectedProxyAvailability: async () => {},
    readyPublic: async () => {},
    releaseStoreProtection: async () => {},
    verifyRetainedInstallation: async (manifest) => {
      assert.deepEqual(manifest, releases.candidate);
      return structuredClone(deployed);
    },
    retainedExecutionPool: async () => ({
      uid: 'pool-uid',
      name: 'pool',
      replicas: 2,
      versions: { pool: '18' },
      frontends: { proxy: 1 },
      backend: context.backend,
    }),
    idleRetainedExecutionProfile: ReusableProviderGate.prototype.idleRetainedExecutionProfile,
    apply: async (values, label) => {
      assert.equal(label, 'retained-execution-idle.json');
      const idle = budgetFrom(rendered(values));
      assert.deepEqual(idle.spec, live.spec);
      assert.equal(idle.metadata.resourceVersion, '489');
      assert.equal(idle.metadata.annotations?.[marker], undefined);
      assert.equal(values.replicaCount.execution, 2, 'Helm must not kill an execution worker to attain the idle floor');
      deployed = structuredClone(values);
    },
    waitRetainedExecutionProfile: async ({ minimum, uid }) => {
      assert.equal(minimum, 1);
      assert.equal(uid, 'pool-uid');
    },
  });
  // This Helm/traffic fixture resumes after the independently tested history
  // preservation boundary; it has no real database or object store.
  await next.change((record) => {
    record.retainedDataHistory = {
      protocol: 1,
      namespaceUid: record.namespaceUid,
      applicationUid: record.retainedApplication.uid,
      applicationNonce: record.creationNonce,
      capturedByOperationId: record.operation.operationId,
      rows: {},
      objects: [],
    };
    record.retainedDataHistorySeal = qualificationHash(record.retainedDataHistory);
  });
  await cleanupRetainedStaging(next, gate, actor, { qualificationPassed: true });
  assert.equal((await next.read()).record.executionProfileTransitions.idle.state, 'settled');
  const closed = await verifyRetainedStagingCleanup(next);
  assert.equal(closed.retainedApplication.phase, 'idle');
  assert.equal(closed.retainedApplication.namespaceUid, namespace.metadata.uid);
  const conflict = render([
    ...overrides,
    `ha.rolloutResourceVersions.pdb/${name}=456,ha.rolloutResourceVersions.restored-pdb/${name}=489`,
  ]);
  assert.notEqual(conflict.status, 0);
  assert.match(conflict.stderr, /Conflicting held and restored/);
});
test('unowned surge, namespace, shared cache and insufficient connection budget fail closed', () => {
  for (const override of [
    'replicaCount.backend=2',
    'ha.enabled=false',
    'ha.namespaceUid=',
    'runtimeLibraries.cache.enabled=true',
    'postgres.maxConnections=20',
  ]) {
    const result = render([override]);
    assert.notEqual(result.status, 0, `${override} unexpectedly rendered`);
  }
});

test('overlap cannot reuse the singleton seven-owner database allowance without a capacity decision', () => {
  const blocked = render([
    'postgres.maxConnections=200',
    'autoscaling.execution.enabled=true',
    'autoscaling.execution.maxReplicas=7',
  ]);
  assert.notEqual(blocked.status, 0);
  assert.match(blocked.stderr, /requires 201 connections/);
  // This only verifies an alternative's arithmetic, not approval to change production limits.
  const lowerCeiling = render([
    'postgres.maxConnections=200',
    'autoscaling.execution.enabled=true',
    'autoscaling.execution.maxReplicas=6',
  ]);
  assert.equal(lowerCeiling.status, 0, lowerCeiling.stderr);
});
