// Runs inside the exact published actor, with only an owned disposable Kind
// kubeconfig. No cloud credentials, Docker socket or hosted certificate path.
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { collectCiRetainedDiagnostic, ciRetainedProgress } from './lib/ci-retained-diagnostics.mjs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import { parseAllDocuments } from 'yaml';
import { RuntimeControlLocalGate } from './kubernetes-runtime-control-local.mjs';
import { ReusableProviderGate } from './qualification/provider-gate.mjs';
import { renderDependencies, renderSecrets, runManagedGateCommand as run } from './kubernetes-managed-release-gate.mjs';
import { RetainedStagingApplication } from './lib/retained-staging-application.mjs';
import { assertCiKindConfig, assertCiKindOwner, installCiKindMetrics } from './lib/ci-kind-target.mjs';
import { assertCiKubernetesToolchain } from './lib/ci-kubernetes-toolchain.mjs';
import { autoscalerPolicy } from './lib/execution-autoscaler.mjs';
import { applyExecutionProfile } from './lib/execution-profile.mjs';
import { assertRuntimeUpgradePair, waitForOrdinaryRuntime } from './lib/runtime-upgrade-qualification.mjs';
import {
  assertReleaseManifestMatchesCurrentChart,
  getStudioServerReleaseManifestDigest as digest,
} from './lib/studio-server-release-manifest.mjs';
import { qualificationHash } from './lib/runtime-qualification-execution.mjs';
import { releaseOperationJournalName } from './lib/release-operation-journal.mjs';
import { createDeploymentSafety } from './lib/deployment-safety.mjs';
import { pollManagedStagingReadiness } from './lib/staging-readiness-poll.mjs';
import { managedGateSignal, withManagedGateSignal, waitForManagedGateCommands } from './lib/managed-gate-command.mjs';
import { removeOwnedFixtureFolder, waitForRetainedAcceptedWork } from './lib/retained-staging-cleanup.mjs';
import { startHaBrowserProbe } from './lib/ha-browser-probe.mjs';
import { startHaWorkflowTraffic, startHaWebAppTraffic } from './lib/ha-workflow-traffic.mjs';
import { startCiHandoffProbe, ciProxyRetirement, ciCompletedUpdate } from './lib/ci-handoff-probe.mjs';
import { matchesKubernetesTemplate } from './lib/kubernetes-template-match.mjs';
import { restoreHaBaselineChart } from './lib/ha-baseline-chart.mjs';
import {
  CI_RETAINED_FIXTURE,
  CI_RETAINED_CONTRACT,
  CI_RETAINED_TRAFFIC_INTERVAL_MS,
  assertCiRetainedRuntime,
  ciRetainedActorArguments,
} from './lib/ci-retained-validation.mjs';
import { qualifyCiRetainedRecovery } from './lib/ci-retained-recovery.mjs';
import { finishCiRetainedIdle } from './lib/ci-retained-idle.mjs';
import { captureStagingDataProvenance, stagingDataProvenanceOrigin } from './lib/staging-data-provenance.mjs';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const chart = path.join(root, 'deploy/studio-server/helm');
const profile = { minReplicas: 1, maxActiveRunsPerPod: 4, requests: { cpu: '500m', memory: '1Gi' } };
const wait = (name, check, timeoutMs = 180000) =>
  pollManagedStagingReadiness(check, {
    timeoutMs,
    intervalMs: 500,
    timeoutMessage: `Compact Kind lifecycle: ${name}`,
    signal: managedGateSignal(),
  });

// Resume once, after any changed frontends are replaced but before retiring
// the execution owner. Waiting for the entire rollout would deadlock a paused run.
export function createCiBrowserResume(gate, browser, before, templates, wait, proxyChanged) {
  const changed = templates.filter((template) => {
    if (!['Deployment', 'StatefulSet'].includes(template.kind)) return false;
    const role = template.metadata.labels?.['app.kubernetes.io/component'];
    return (
      ['web', 'proxy'].includes(role) &&
      before.some(
        (pod) =>
          pod.metadata.labels?.['app.kubernetes.io/component'] === role &&
          !matchesKubernetesTemplate(pod.spec, template.spec.template.spec),
      )
    );
  });
  let completion;
  return () =>
    (completion ??= (async () => {
      if (changed.length)
        await wait('changed frontends before browser Resume', async () =>
          ciCompletedUpdate(before, await gate.pods(), changed),
        );
      await browser.resumeAfterFrontendReplacement(before, { replacedProxy: proxyChanged });
    })());
}

export class CiRetainedKindGate extends RuntimeControlLocalGate {
  get probeHeaders() {
    const headers = Reflect.get(ReusableProviderGate.prototype, 'probeHeaders', this);
    if (headers.cookie === undefined) delete headers.cookie; // The local edge may not require a UI session.
    return headers;
  }
  get proxyCount() {
    return 1;
  }
  async assertLocalContext() {
    return this.assertProofContext();
  }
  async assertProofContext() {
    await this.assertClusterContext();
    if (this.namespaceUid) assert.equal((await this.state.namespace())?.metadata.uid, this.namespaceUid);
  }
  async assertClusterContext() {
    assertCiKindConfig(await fs.readFile(process.env.KUBECONFIG, 'utf8'), this.binding);
    await assertCiKindOwner(this.binding, (p) => this.api.json('GET', p));
  }
  async deleteOwnedNamespace() {
    await this.assertProofContext();
    const ns = await this.state.namespace();
    assert.equal(ns.metadata.uid, this.namespaceUid);
    assert.ok(ns.metadata.resourceVersion && !ns.metadata.deletionTimestamp);
    const deleted = await this.api.json('DELETE', `/api/v1/namespaces/${this.config.namespace}`, {
      apiVersion: 'v1',
      kind: 'DeleteOptions',
      preconditions: { uid: this.namespaceUid, resourceVersion: ns.metadata.resourceVersion },
    });
    assert.ok(deleted);
    await wait('owned compact namespace removal', async () => !(await this.state.namespace()));
  }
  deploymentSafety(mode, manifestDigest) {
    const manifest = [this.config.previousManifest, this.config.candidateManifest].find(
      (m) => digest(m) === manifestDigest,
    );
    assert.ok(manifest);
    return createDeploymentSafety({
      mode,
      scope: 'local',
      checkBaseline: () => this.assertProofContext(),
      localIdentity: {
        release: this.config.release,
        namespace: this.config.namespace,
        context: this.config.context,
        namespaceUid: this.namespaceUid,
        candidateManifestDigest: digest(manifest),
      },
    });
  }
  rollManifestDigest(images) {
    const manifest = [this.config.previousManifest, this.config.candidateManifest].find(
      (m) => qualificationHash(m.images) === qualificationHash(images),
    );
    assert.ok(manifest);
    return digest(manifest);
  }
  values(images = this.config.images) {
    const values = applyExecutionProfile(super.values(images, true), profile);
    values.ha.namespaceUid = this.namespaceUid;
    values.release.production.manifestDigest = this.rollManifestDigest(images);
    // Keep the chart's singleton/compact guards. The GKE resources themselves
    // are provider-owned; this fixture opens the existing local Service edge.
    // The one-proxy edge uses one domain; execution templates separately
    // enforce two domains. Kind supplies both rather than weakening either.
    values.availability.topologySpread.minDomains = 1;
    values.autoscaling.proxy = { enabled: false };
    values.postgres.maxConnections = 250;
    values.resources.backend.requests = { cpu: '250m', memory: '1Gi' };
    values.legacyRestore.storageClassName = 'standard';
    return values;
  }
  async installDependencies() {
    this.secrets = Object.fromEntries(
      ['postgresPassword', 'objectStorageSecretKey', 'settingsEncryptionKey', 'rivetKey'].map((k) => [
        k,
        randomBytes(36).toString('base64url'),
      ]),
    );
    this.secrets.objectStorageAccessKey = 'release-gate';
    await this.kube(['create', '-f', '-'], { input: renderSecrets(this.config.namespace, this.secrets) });
    const objects = parseAllDocuments(renderDependencies(this.config.namespace)).map((d) => {
      assert.equal(d.errors.length, 0);
      return d.toJS();
    });
    for (const o of objects.filter((o) => o.kind === 'Deployment')) {
      const pod = o.spec.template.spec;
      delete pod.nodeSelector;
      delete pod.tolerations;
      o.spec.strategy = { type: 'Recreate' };
      pod.containers[0].resources = { requests: { cpu: '250m', memory: '1Gi' } };
      await this.kube(['create', '-f', '-'], {
        input: JSON.stringify({
          apiVersion: 'v1',
          kind: 'PersistentVolumeClaim',
          metadata: { name: o.metadata.name },
          spec: {
            accessModes: ['ReadWriteOnce'],
            storageClassName: 'standard',
            resources: { requests: { storage: '2Gi' } },
          },
        }),
      });
      pod.volumes = [{ name: 'data', persistentVolumeClaim: { claimName: o.metadata.name } }];
    }
    await this.kube(['create', '-f', '-'], {
      input: JSON.stringify({ apiVersion: 'v1', kind: 'List', items: objects }),
    });
    for (const name of ['postgres', 'minio'])
      await this.kube(['rollout', 'status', `deployment/release-gate-${name}`, '--timeout=180s']);
  }
  initialRetainedValues(images) {
    const values = this.values(images);
    values.ha.stagingSingleExecution = true;
    values.autoscaling.execution.minReplicas = 1;
    values.replicaCount.execution = 1;
    return values;
  }
  async prepareRetainedFixture() {
    return ReusableProviderGate.prototype.prepareRetainedFixture.call(this);
  }
  requestWorkflow(...args) {
    return ReusableProviderGate.prototype.requestWorkflow.apply(this, args);
  }
  async verifyRetainedInstallation(...args) {
    return ReusableProviderGate.prototype.verifyRetainedInstallation.apply(this, args);
  }
  async readRetainedHelmRelease() {
    return ReusableProviderGate.prototype.readRetainedHelmRelease.call(this);
  }
  async retainedExecutionPool(...args) {
    return ReusableProviderGate.prototype.retainedExecutionPool.apply(this, args);
  }
  async waitRetainedExecutionProfile(...args) {
    return ReusableProviderGate.prototype.waitRetainedExecutionProfile.apply(this, args);
  }
  async prepareRetainedExecutionProfile() {
    return ReusableProviderGate.prototype.prepareRetainedExecutionProfile.call(this);
  }
  async idleRetainedExecutionProfile() {
    return ReusableProviderGate.prototype.idleRetainedExecutionProfile.call(this);
  }
}

// Real Kubernetes CAS, without an optimistic retry of an uncertain write.
export function kindApi(gate) {
  assert.equal(gate.binding.cluster, 'rivet-managed-release');
  assert.equal(gate.binding.context, 'kind-rivet-managed-release');
  return {
    async json(method, resource, body, contentType) {
      const ns = gate.binding.namespace,
        control = gate.binding.controlNamespace;
      assert.ok(
        (method === 'GET' && ['/api/v1/nodes', '/api/v1/namespaces/kube-system'].includes(resource)) ||
          (method === 'GET' && /^\/api\/v1\/persistentvolumes\/[a-z0-9-]+$/.test(resource)) ||
          [ns, control].some(
            (n) =>
              resource === `/api/v1/namespaces/${n}` ||
              resource.startsWith(`/api/v1/namespaces/${n}/`) ||
              ['apps/v1', 'batch/v1', 'rbac.authorization.k8s.io/v1'].some((group) =>
                resource.startsWith(`/apis/${group}/namespaces/${n}/`),
              ),
          ),
        'Foreign Kind API target',
      );
      const controller = `/apis/apps/v1/namespaces/${ns}/deployments/${gate.config.release}-autoscaler`;
      if (method === 'PATCH') {
        assert.equal(resource, controller, 'Only the owned autoscaler can be stopped');
        assert.equal(contentType, 'application/json-patch+json');
        assert.equal(body?.length, 3);
        assert.ok(typeof body[0].value === 'string' && body[0].value);
        assert.ok(typeof body[1].value === 'string' && body[1].value);
        assert.deepEqual(body, [
          { op: 'test', path: '/metadata/uid', value: body[0].value },
          { op: 'test', path: '/metadata/resourceVersion', value: body[1].value },
          { op: 'replace', path: '/spec/replicas', value: 0 },
        ]);
        return JSON.parse(
          (
            await gate.kube([
              'patch',
              'deployment',
              `${gate.config.release}-autoscaler`,
              '--type=json',
              '-p',
              JSON.stringify(body),
              '-o',
              'json',
            ])
          ).stdout,
        );
      }
      const deletable = [
        `/api/v1/namespaces/${ns}`,
        `/api/v1/namespaces/${control}/configmaps/${ns}`,
        `/api/v1/namespaces/${control}/configmaps/ci-maintenance-lock`,
      ];
      if (method === 'DELETE') {
        assert.ok(typeof body?.preconditions?.uid === 'string' && body.preconditions.uid);
        assert.ok(typeof body.preconditions.resourceVersion === 'string' && body.preconditions.resourceVersion);
      }
      const args =
        method === 'GET'
          ? ['get', '--raw', resource]
          : method === 'POST'
            ? ['create', '--raw', resource, '-f', '-']
            : method === 'PUT'
              ? ['replace', '--raw', resource, '-f', '-']
              : method === 'DELETE' && deletable.includes(resource)
                ? ['delete', '--raw', resource, '-f', '-']
                : null;
      assert.ok(args, 'Unsupported Kind mutation');
      const r = await gate.kubectl(args, {
        capture: true,
        allowFailure: method === 'GET',
        ...(body ? { input: JSON.stringify(body) } : {}),
      });
      if (r.exitCode && method === 'GET' && /\(NotFound\)/.test(r.stderr)) return null;
      assert.equal(r.exitCode, 0);
      return JSON.parse(r.stdout);
    },
    async exec(resource, command, { container, maxOutputBytes = 1024 * 1024, signal }) {
      const match = new RegExp(`^/api/v1/namespaces/${gate.binding.namespace}/pods/([a-z0-9-]+)/exec$`).exec(resource);
      assert.ok(match && ['api', 'backend', 'web'].includes(container));
      return (await gate.kube(['exec', match[1], '-c', container, '--', ...command], { maxOutputBytes, signal }))
        .stdout;
    },
  };
}

export async function createCiRetainedRegistry(gate, previous, candidate, suffix) {
  const operationId = `rivet-staging-ci-${gate.binding.namespace.slice(-12)}-${suffix}`;
  const operation = {
    operationId,
    inputHash: qualificationHash({ operationId, previous, candidate }),
    previous,
    candidate,
    predecessorManifestDigest: digest(previous),
    candidateManifestDigest: digest(candidate),
    retainedApplication: { protocol: 1, namespace: gate.binding.namespace, recordName: gate.binding.namespace },
    stagingExecutionProfile: profile,
    policy: autoscalerPolicy({ minReplicas: 2, maxReplicas: 3 }),
    qualification: { tier: 'focused' },
    installed: { qualificationValues: { replicaCount: { proxy: 1 }, availability: { gkeGatewayProfile: 'compact' } } },
  };
  const state = {
    operation,
    acquisitionPending: true,
    api: gate.api,
    settings: {
      clusterUid: gate.binding.clusterUid,
      projectId: 'kind-only',
      projectNumber: 'kind-only',
      controlNamespace: gate.binding.controlNamespace,
      retainedApplication: operation.retainedApplication,
    },
    namespace: () => gate.api.json('GET', `/api/v1/namespaces/${gate.binding.namespace}`),
  };
  const endpoint = `/api/v1/namespaces/${gate.binding.controlNamespace}/configmaps`;
  const initial = {
    apiVersion: 'v1',
    kind: 'ConfigMap',
    metadata: { name: operationId },
    data: {
      record: JSON.stringify({
        operation,
        namespace: gate.binding.namespace,
        release: gate.config.release,
        processes: [],
        workers: [],
      }),
    },
  };
  state.read = async () => {
    const object = await gate.api.json('GET', `${endpoint}/${operationId}`);
    return { object, record: JSON.parse(object.data.record) };
  };
  let pending = Promise.resolve();
  state.change = (fn) => {
    pending = pending.then(async () => {
      const { object, record } = await state.read();
      await fn(record);
      assert.ok(Buffer.byteLength(JSON.stringify(record)) < 800000, 'Bounded lifecycle journal exhausted');
      await gate.api.json('PUT', `${endpoint}/${operationId}`, { ...object, data: { record: JSON.stringify(record) } });
    });
    pending.catch(() => {}); // A failed CAS fences subsequent writes; never retry.
    return pending;
  };
  state.application = new RetainedStagingApplication(state);
  // Retain this operation even if creation/acquisition has an uncertain reply.
  // Settlement must never fall back to the preceding registry's receipt.
  gate.state = state;
  gate.operation = operation;
  await gate.api.json('POST', endpoint, initial);
  await state.application.acquire((await state.read()).object.metadata.uid);
  state.acquisitionPending = false;
  return state;
}

/** Reconcile only this attempted owner before crediting its work settlement. */
export async function settleCiRetainedAcceptedWork(gate, wait) {
  const state = gate.state;
  if (!state) return;
  if (state.acquisitionPending) {
    const acquired = await state.application.reconcileAcquisition();
    state.acquisitionPending = false;
    if (!acquired) return;
  }
  await waitForRetainedAcceptedWork(state, wait);
}

export async function runCiRetainedLifecycle(input) {
  const cancellation = new AbortController();
  const signal = AbortSignal.any([managedGateSignal(), cancellation.signal].filter(Boolean));
  return withManagedGateSignal(signal, () => executeCiRetainedLifecycle(input, cancellation));
}

export async function createCiRetainedGate(
  { binding, previous, candidate, artifactsDir },
  {
    kubectlBin = '/usr/local/bin/kubectl',
    helmBin = '/usr/local/bin/helm',
    Gate = CiRetainedKindGate,
    actorTools = true,
  } = {},
) {
  assertReleaseManifestMatchesCurrentChart(candidate, root, { requirePromoted: false });
  const config = {
    context: binding.context,
    allowedContext: binding.context,
    namespace: binding.namespace,
    release: 'rivet',
    artifactsDir,
    images: previous.images,
    previousManifest: previous,
    candidateManifest: candidate,
    managedWorkflowSchema: previous.database.managedWorkflowSchema,
    runtimeQualificationPurpose: 'ordinary-upgrade',
    runtimeEdgeProfile: 'compact',
    runtimeAutoscalerPolicy: autoscalerPolicy({ minReplicas: 2, maxReplicas: 3 }),
    registry: {
      secretName: 'rivet-release-gate-registry',
      username: process.env.RIVET_CI_REGISTRY_USERNAME,
      password: process.env.RIVET_CI_REGISTRY_PASSWORD,
      server: 'ghcr.io',
    },
    imagePullPolicy: 'IfNotPresent',
    keepNamespace: true,
    deploymentTimeoutSeconds: 180,
  };
  const gate = new Gate(config, kubectlBin, helmBin);
  gate.binding = binding;
  gate.api = kindApi(gate);
  gate.journalName = releaseOperationJournalName(config.release);
  // Validate the selected transport and live owner before any toolchain read.
  // The actor admits only its internal address; host diagnostics additionally
  // admit their exact loopback address through their own gate implementation.
  await gate.assertProofContext();
  const version = JSON.parse((await gate.kubectl(['version', '-o', 'json'], { capture: true })).stdout);
  const toolchain = assertCiKubernetesToolchain({
    kind: binding.kindVersion,
    server: version.serverVersion.gitVersion,
    client: version.clientVersion.gitVersion,
    helm: (await run(gate.helmBin, ['version', '--template', '{{.Version}}'], { capture: true })).stdout.trim(),
    actor: actorTools,
  });
  await gate.assertProofContext();
  await fs.mkdir(artifactsDir, { recursive: true });
  return { gate, toolchain };
}

export async function installCiRetainedBaseline(gate, manifest, predecessorChart, phase = () => {}) {
  if (!predecessorChart) assertReleaseManifestMatchesCurrentChart(manifest, root, { requirePromoted: false });
  await installCiKindMetrics(gate, wait);
  phase('create-retained-installation');
  await gate.kubectl(['create', 'namespace', gate.binding.controlNamespace]);
  const seed = await createCiRetainedRegistry(gate, manifest, manifest, 'seed');
  await gate.createNamespace();
  await seed.application.namespaceCreated(gate.namespaceUid);
  const { object } = await seed.read();
  await seed.change((r) => {
    r.namespaceUid = gate.namespaceUid;
    r.dataProvenanceOrigin = stagingDataProvenanceOrigin(object, r);
  });
  await gate.createRegistrySecret();
  phase('start-owned-stores');
  await gate.installDependencies();
  const values = gate.initialRetainedValues(manifest.images);
  const baselineChart = predecessorChart
    ? await restoreHaBaselineChart({ packet: predecessorChart, manifest, artifactsDir: gate.config.artifactsDir })
    : chart; // Focused checks install the candidate's verified current chart.
  phase('install-exact-predecessor');
  await gate.apply(values, 'initial-idle.json', { chartDirectory: baselineChart });
  await gate.verifyRetainedInstallation(manifest);
  await seed.application.finish({ healthy: true, dataCleaned: true, manifestDigest: digest(manifest) });
  await seed.change((r) => {
    r.closed = true;
    r.cleanupVerified = true;
    r.phase = 'cleaned';
    r.acceptedWorkSettled = true; // No fixture work is admitted during the baseline install.
  });
  return values;
}

export function startCiRetainedWorkflowTraffic(gate, base) {
  // This is continuity sampling, not a throughput test. Bound its durable
  // recording volume even on a fast runner and keep the stream open to the end.
  return startHaWorkflowTraffic(gate, base, undefined, undefined, CI_RETAINED_TRAFFIC_INTERVAL_MS);
}

/** Shared accepted-work and guarded-upgrade phases. The full caller owns all
 * remaining acceptance; a diagnostic can stop at the execution boundary. */
export function createCiRetainedUpgrade(gate, previous, candidate, { phase = () => {}, wait: until = wait } = {}) {
  const probes = { pending: [], clientsMayHaveStarted: false };
  let started = false;
  return {
    probes,
    async run() {
      assert.equal(started, false, 'An uncertain upgrade must not be replayed');
      started = true;
      const state = await createCiRetainedRegistry(gate, previous, candidate, 'upgrade');
      gate.currentManifest = previous;
      phase('prepare-retained-capacity');
      await state.change((r) => {
        r.testPhases = { prepare: { state: 'intent' } };
      });
      await gate.prepareRetainedExecutionProfile();
      await waitForOrdinaryRuntime(gate, previous.images, until);
      const base = await gate.openProxy();
      gate.config.baseUrl = base;
      await gate.waitForDeveloperRoute(base);
      phase('prepare-fixtures-and-accepted-callers');
      await gate.prepareRetainedFixture();
      probes.clientsMayHaveStarted = true;
      phase('exercise-persisted-workflows');
      const persisted = await gate.exercisePersistence(base);
      phase('capture-predecessor-data');
      await captureStagingDataProvenance(state, gate.config.artifactsDir, 'baseline', gate.readStagingDataProvenance, {
        required: true,
      });
      const template = await gate.requestWorkflow(base, '/api/workflows/projects/download', {
        method: 'POST',
        body: JSON.stringify({ relativePath: persisted.relativePath, version: 'live' }),
      });
      phase('prepare-browser-caller');
      probes.browser = await startHaBrowserProbe(gate, base, root, { template, transition: { previous, candidate } });
      assertCiRetainedRuntime(probes.browser.runtime);
      const before = await gate.pods();
      const target = await gate.resources(gate.values(candidate.images), 'compact-target');
      const proxyTarget = target.find(
        (o) =>
          o.metadata.labels?.['app.kubernetes.io/component'] === 'proxy' &&
          ['Deployment', 'StatefulSet'].includes(o.kind),
      );
      assert.ok(proxyTarget);
      const proxyChanged = before
        .filter((p) => p.metadata.labels?.['app.kubernetes.io/component'] === 'proxy')
        .some((p) => !matchesKubernetesTemplate(p.spec, proxyTarget.spec.template.spec));
      const resumeBrowser = createCiBrowserResume(gate, probes.browser, before, target, until, proxyChanged);
      phase('prepare-held-caller');
      probes.handoff = await startCiHandoffProbe(gate, template, until);
      probes.traffic = startCiRetainedWorkflowTraffic(gate, base);
      probes.web = startHaWebAppTraffic(gate, base);
      let handoffProof;
      const proxyRetirement = proxyChanged
        ? (async () => {
            const retirement = await until('original proxy retirement and ready candidate', async () =>
              ciProxyRetirement(before, await gate.pods(), proxyTarget.spec.template),
            );
            handoffProof = await probes.handoff.releaseAfterBoundary(before, {
              proxyChanged,
              retirement,
              candidateTemplate: proxyTarget.spec.template,
            });
          })()
        : Promise.resolve();
      proxyRetirement.catch(() => {});
      phase('guarded-upgrade-and-caller-handoff');
      probes.pending.push(
        proxyRetirement,
        gate.roll(candidate.images, true, {
          beforeRetirement: resumeBrowser,
          afterWithdrawalAcknowledged: async (pod, withdrawal) => {
            if (!proxyChanged && pod.uid === probes.handoff.acceptingUid && !handoffProof)
              handoffProof = await probes.handoff.releaseAfterBoundary(before, { proxyChanged, withdrawal });
          },
        }),
      );
      await Promise.all(probes.pending);
      if (!proxyChanged && !handoffProof) {
        const completedUpdate = ciCompletedUpdate(before, await gate.pods(), target);
        assert.ok(completedUpdate, 'No changed workload was proved across the held caller');
        handoffProof = await probes.handoff.releaseAfterBoundary(before, {
          proxyChanged,
          completedUpdate,
          templates: target,
        });
      }
      assert.ok(handoffProof, 'The original caller did not prove the selected handoff');
      gate.config.images = candidate.images;
      gate.currentManifest = candidate;
      const current = await gate.pods();
      const webReplaced = before
        .filter((p) => p.metadata.labels?.['app.kubernetes.io/component'] === 'web')
        .every((p) => !current.some((c) => c.metadata.uid === p.metadata.uid));
      phase('verify-retained-browser-workflow');
      await resumeBrowser();
      return { before, current, webReplaced, handoffProof };
    },
    async stopTraffic() {
      const [http, apps] = await Promise.all([probes.traffic.stop(), probes.web.stop()]);
      probes.traffic = probes.web = undefined;
      assert.equal(http.failures.length, 0);
      assert.equal(apps.failures.length, 0);
      return { http, apps };
    },
    async settle() {
      await Promise.allSettled(probes.pending);
      const results = await Promise.allSettled(
        [
          () => probes.browser?.close(),
          () => probes.traffic?.stop(),
          () => probes.web?.stop(),
          () => probes.handoff?.settle(),
        ].map((close) => Promise.resolve().then(close)),
      );
      const errors = results.filter((r) => r.status === 'rejected').map((r) => r.reason);
      if (errors.length) throw new AggregateError(errors, 'Compact proof producer settlement is unconfirmed');
    },
  };
}

async function executeCiRetainedLifecycle(input, cancellation) {
  const { binding, previous, candidate, artifactsDir, predecessorChart } = input;
  assertRuntimeUpgradePair(previous, candidate);
  assert.ok(predecessorChart, 'Connected qualification requires its verified predecessor chart');
  const { gate, toolchain } = await createCiRetainedGate(input);
  let report, failure, diagnostic;
  let acceptedWorkSettled = false,
    cleanupFailure;
  let stage = 'prepare-cluster-metrics';
  const phases = [];
  let stageStart = performance.now();
  const phase = (name) => {
    phases.push({ name: stage, result: 'passed', elapsedMs: performance.now() - stageStart });
    stage = name;
    stageStart = performance.now();
    writeFileSync(path.join(artifactsDir, 'ci-retained-progress.json'), JSON.stringify({ phase: stage }));
  };
  const upgrade = createCiRetainedUpgrade(gate, previous, candidate, { phase });
  try {
    await installCiRetainedBaseline(gate, previous, predecessorChart, phase);
    const { before, webReplaced, handoffProof } = await upgrade.run();
    const state = gate.state;
    const browserProof = await upgrade.probes.browser.finish(before, { frontendReplacement: webReplaced });
    await upgrade.probes.browser.close();
    upgrade.probes.browser = undefined;
    const { http, apps } = await upgrade.stopTraffic();
    await waitForOrdinaryRuntime(gate, candidate.images, wait);
    await gate.verifyRetainedInstallation(candidate);
    phase('settle-fixtures-and-return-to-idle');
    // The data cleanup is the production guarded namespace mutation path.
    await waitForRetainedAcceptedWork(state, wait);
    await state.change((r) => {
      r.closed = true;
      r.acceptedWorkSettled = true;
      r.phase = 'settled';
    });
    await removeOwnedFixtureFolder(state, gate, (await state.read()).record);
    const idle = await finishCiRetainedIdle(gate, candidate);
    const next = new RetainedStagingApplication({
      ...state,
      operation: {
        ...state.operation,
        previous: candidate,
        predecessorManifestDigest: digest(candidate),
      },
    });
    await next.matchingPredecessor(await next.read());
    assert.throws(() => assertRuntimeUpgradePair(candidate, candidate));
    report = {
      protocol: 1,
      contract: CI_RETAINED_CONTRACT,
      fixture: CI_RETAINED_FIXTURE,
      outcome: 'passed',
      clusterUid: binding.clusterUid,
      namespaceUid: gate.namespaceUid,
      predecessorManifestDigest: digest(previous),
      candidateManifestDigest: digest(candidate),
      toolchain,
      browser: browserProof,
      runtime: browserProof.runtime,
      handoff: handoffProof,
      http,
      apps,
      idle,
      reuse: { namespaceUid: gate.namespaceUid, previousReceiptVerified: true },
      substitutions: [
        'Kind local-path storage',
        'HTTP Service test edge instead of GKE Gateway/NEG',
        'public fixture configuration',
      ],
      hostedQualification: false,
    };
    phase('verify-interrupted-maintenance');
    report.recovery = await qualifyCiRetainedRecovery(
      gate,
      () => createCiRetainedRegistry(gate, candidate, candidate, 'recovery'),
      wait,
    );
    phase('cleanup-owned-fixture');
  } catch (error) {
    failure = error;
    cancellation.abort(error);
  } finally {
    try {
      await withManagedGateSignal(AbortSignal.timeout(300000), async () => {
        if (failure)
          diagnostic = await withManagedGateSignal(AbortSignal.timeout(15000), () =>
            collectCiRetainedDiagnostic(gate, failure),
          );
        await upgrade.settle();
        await waitForManagedGateCommands();
        await settleCiRetainedAcceptedWork(gate, wait);
        acceptedWorkSettled = true;
        await gate.artifact(
          'ci-retained-settlement.json',
          JSON.stringify({ clusterUid: binding.clusterUid, namespace: binding.namespace, acceptedWorkSettled }),
        );
        if (!failure && report && !report.recovery?.physicalAbsenceVerified) gate.config.keepNamespace = false;
        await gate.close(); // The host owns exact-ID cluster cleanup separately.
      });
    } catch (error) {
      cleanupFailure = error;
    }
  }
  if (failure || cleanupFailure) {
    phases.push({ name: stage, result: 'failed', elapsedMs: performance.now() - stageStart });
    await gate
      .artifact(
        'ci-retained-failure.json',
        JSON.stringify({
          outcome: 'failed',
          clusterUid: binding.clusterUid,
          namespaceUid: gate.namespaceUid ?? null,
          firstFailedCheck: stage,
          diagnostic,
          progress: ciRetainedProgress(report),
          phases,
          acceptedWorkSettled,
          cleanup: cleanupFailure ? 'unconfirmed' : 'closed',
          qualificationPassed: false,
        }),
      )
      .catch(() => {});
    if (failure && cleanupFailure)
      throw new AggregateError([failure, cleanupFailure], 'Compact lifecycle and cleanup failed');
    throw failure ?? cleanupFailure;
  }
  phases.push({ name: stage, result: 'passed', elapsedMs: performance.now() - stageStart });
  report.phases = phases;
  await gate.artifact('ci-retained-lifecycle.json', JSON.stringify(report, null, 2));
  return report;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { binding, previous, candidate, artifactsDir, timeoutMs } = ciRetainedActorArguments(process.argv.slice(2));
  const read = async (p) => JSON.parse(await fs.readFile(p, 'utf8'));
  const inputs = {
    binding: await read(binding),
    previous: await read(previous),
    candidate: await read(candidate),
    artifactsDir,
    predecessorChart: await read('/qualification/input/predecessor-chart.json'),
  };
  const cancellation = new AbortController();
  process.once('SIGINT', () => cancellation.abort(Error('Portable actor cancelled')));
  process.once('SIGTERM', () => cancellation.abort(Error('Portable actor cancelled')));
  await withManagedGateSignal(AbortSignal.any([cancellation.signal, AbortSignal.timeout(timeoutMs)]), () =>
    runCiRetainedLifecycle(inputs),
  );
}
