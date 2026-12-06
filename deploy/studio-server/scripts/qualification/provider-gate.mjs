import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { randomBytes, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { parseAllDocuments } from 'yaml';
import { RuntimeControlLocalGate, mergeRuntimeControlGuards } from '../kubernetes-runtime-control-local.mjs';
import {
  renderSecrets,
  renderDependencies,
  runManagedGateCommand as run,
  createReleaseGateWebAppOAuthSession,
} from '../kubernetes-managed-release-gate.mjs';
import { runHaKubernetesRollout, haRolloutAutoscalingValues } from '../lib/ha-kubernetes-rollout.mjs';
import { createDeploymentSafety } from '../lib/deployment-safety.mjs';
import { journalFixtureUpload, journalFixtureExport } from './fixture-journal.mjs';
import { releaseOperationJournalName } from '../lib/release-operation-journal.mjs';
import { getStudioServerReleaseManifestDigest } from '../lib/studio-server-release-manifest.mjs';
import { waitForGkeFrontendAvailability } from '../lib/ha-gke-availability.mjs';
import { bootstrapProxyNeg } from '../lib/gke-proxy-health.mjs';
import { resolveHelmBinOrThrow } from '../lib/k8s-tools.mjs';
import { inspectStagingPrerequisites } from '../lib/reusable-staging-prerequisites.mjs';
import { applyOverlapQualificationProfile } from '../lib/qualification-overlap-profile.mjs';
import { requestContinuityProfile, continuityTimeoutMs, continuityFromResources } from '../lib/request-continuity.mjs';
import {
  createKubernetesProxyContinuity,
  createComputeBackendObserver,
  readInstalledProxyTemplate,
} from '../lib/proxy-continuity-kubernetes.mjs';
import { stagingAccessToken, stagingCloudReader } from '../lib/reusable-staging-cloud.mjs';
import { observeStagingInventory } from '../lib/reusable-staging-cleanup.mjs';
import { stagingHostname } from '../lib/reusable-staging-state.mjs';
import { monitorFatalStartup } from '../lib/fatal-startup-monitor.mjs';
import { imageReference } from '../lib/kubernetes-managed-release-gate-config.mjs';
import { createHaProofTiming } from '../lib/ha-proof-timing.mjs';
import { applySizingRequests } from '../lib/resource-sizing.mjs';
import { rootStructuralMutation } from '../lib/structural-fixture-admission.mjs';
import { managedGateSignal } from '../lib/managed-gate-command.mjs';
import { pollStagingReadiness, pollManagedStagingReadiness } from '../lib/staging-readiness-poll.mjs';
import {
  assertChartDiskClaims,
  assertReusableRequest,
  stagingReleaseName,
  stagingStoreClaims,
  verifiedDiskCredit,
} from '../lib/staging-disk-claims.mjs';
import { readRetainedClaim } from '../lib/staging-disk-observation.mjs';
import { protectStagingStores, verifyStagingStores, releaseStagingStores } from '../lib/staging-store-budgets.mjs';
import { qualificationExecutionBaseline } from '../lib/ha-release-evidence.mjs';
import { applyExecutionProfile, assertExecutionProfile } from '../lib/execution-profile.mjs';
import { transitionRetainedExecutionProfile } from '../lib/retained-execution-profile.mjs';
import { autoscalerPolicyFromConfig } from '../lib/execution-autoscaler.mjs';
import { materializeHaBaselineChart, restoreHaBaselineChart } from '../lib/ha-baseline-chart.mjs';

export const root =
  process.env.RIVET_QUALIFICATION_SOURCE_ROOT ?? fileURLToPath(new URL('../../../../', import.meta.url));
const ipaddr = createRequire(path.join(root, 'packages/studio-server-api/package.json'))('ipaddr.js');
export const role = (p) => p.metadata?.labels?.['app.kubernetes.io/component'];
export const ready = (p) =>
  !!p && !p.metadata.deletionTimestamp && p.status?.conditions?.some((c) => c.type === 'Ready' && c.status === 'True');
export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
export function until(label, check, timeoutMs = 1200000) {
  return pollStagingReadiness(check, {
    timeoutMs,
    intervalMs: 1000,
    timeoutMessage: `Staging observation timed out: ${label}`,
    signal: managedGateSignal(),
  });
}
const imageDigest = (manifest) =>
  getStudioServerReleaseManifestDigest(manifest, { requirePromoted: manifest.state === 'promoted' });
export class ReusableProviderGate extends RuntimeControlLocalGate {
  protectStores() {
    return protectStagingStores(this.state, until);
  }

  verifyStoreProtection() {
    return verifyStagingStores(this.state, until);
  }

  releaseStoreProtection(owner) {
    return releaseStagingStores(this.state, owner);
  }

  async predecessorChart(manifest) {
    let packet;
    try {
      packet = JSON.parse(
        await fs.readFile(path.join(path.dirname(this.config.artifactsDir), 'predecessor-chart.json'), 'utf8'),
      );
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      return materializeHaBaselineChart({ rootDir: root, artifactsDir: this.config.artifactsDir, manifest });
    }
    return restoreHaBaselineChart({ packet, manifest, artifactsDir: this.config.artifactsDir });
  }

  constructor(
    operation,
    settings,
    state,
    privateDirectory,
    { runRollout = runHaKubernetesRollout, accessToken = stagingAccessToken } = {},
  ) {
    const namespace = operation.retainedApplication?.namespace ?? `rivet-staging-${operation.operationId}`,
      release = stagingReleaseName;
    const config = {
      context: settings.context,
      allowedContext: settings.context,
      namespace,
      release,
      baseUrl: `https://${stagingHostname(settings, operation)}`,
      artifactsDir: privateDirectory,
      images: operation.candidate.images,
      previousManifest: operation.previous,
      candidateManifest: operation.candidate,
      managedWorkflowSchema: operation.candidate.database.managedWorkflowSchema,
      imagePullPolicy: 'IfNotPresent',
      runtimeQualificationPurpose: 'ordinary-upgrade',
      runtimeEdgeProfile: 'compact',
      runtimeAutoscalerPolicy: operation.policy,
      registry: { secretName: 'rivet-release-gate-registry' },
      imagePullSecrets: settings.registrySecret ? [{ name: 'rivet-release-gate-registry' }] : [],
      keepNamespace: true,
      deploymentTimeoutSeconds: 1200,
    };
    super(config, process.env.RIVET_K8S_KUBECTL_BIN || 'kubectl', resolveHelmBinOrThrow(root));
    this.operation = operation;
    this.settings = settings;
    this.state = state;
    this.profile = 'compact';
    this.singleton = true;
    this.overlap = operation.installed.controlPlaneMode === 'singleton-overlap';
    this.overlapProfilePrepared = this.overlap;
    this.controllerEnabled = true;
    this.manifest = operation.candidate;
    this.currentManifest = operation.previous;
    this.identity = { clusterServer: settings.clusterServer, expiresAt: operation.expiresAt };
    this.journalName = releaseOperationJournalName(release);
    this.runRollout = runRollout;
    this.accessToken = accessToken;
    this.observeProxyBackend = createComputeBackendObserver(
      { gcpProject: settings.projectId, gcpRegion: settings.region },
      { accessToken: this.accessToken, minimumRequestSeconds: 0 },
    );
  }
  async assertLocalContext() {
    await this.assertProofContext();
  }
  async verifySharedPrerequisites() {
    return inspectStagingPrerequisites(this.state);
  }
  async verifyAdmission(values, name = 'candidate', chartDirectory) {
    const resources = await this.resources(values, `provider-admission-${name}`, chartDirectory);
    if (this.operation?.staging?.dataDisks)
      assertChartDiskClaims(resources, {
        namespace: this.config.namespace,
        storageClassName: this.settings.storageClassName,
        legacyRestore: this.operation.installed.qualificationValues.legacyRestore,
      });
    const items = resources.filter((r) => ['Deployment', 'StatefulSet', 'Job'].includes(r.kind));
    assert.ok(items.length > 0, 'Admission requires rendered application workloads');
    // Ask the real admission chain without creating workloads, PVCs or routes.
    // GKE can adjust resources; retain those facts rather than imposing a
    // staging reservation policy on the operator's Helm values.
    // kubectl prints consecutive JSON documents for a List, rather than a JSON
    // List. One workload per command keeps this boundary unambiguous, including
    // command failures partway through admission. Dry-runs are never retried.
    const admittedItems = [];
    const admissionItems = [];
    const identity = (r) => `${r?.kind}/${r?.metadata?.namespace ?? this.config.namespace}/${r?.metadata?.name}`;
    for (const item of items) {
      const request = structuredClone(item);
      let command = 'create';
      if (this.state?.application) {
        const raw = (
          await this.kube(['get', item.kind.toLowerCase(), item.metadata.name, '--ignore-not-found', '-o', 'json'])
        ).stdout;
        const current = raw.trim() ? JSON.parse(raw) : null;
        if (current) {
          assert.equal(current.kind, item.kind);
          assert.equal(current.metadata.namespace, this.config.namespace);
          assert.equal(current.metadata.labels?.['app.kubernetes.io/instance'], this.config.release);
          assert.ok(current.metadata.uid && current.metadata.resourceVersion);
          if (item.kind === 'Job') {
            // Helm recreates this hook; replacing an existing Job would test
            // an immutable-template update that the real rollout never makes.
            assert.ok(
              item.metadata.annotations?.['helm.sh/hook-delete-policy']?.split(',').includes('before-hook-creation'),
            );
            request.metadata.name = `${item.metadata.name.slice(0, 50)}-dry-${randomUUID().slice(0, 8)}`;
          } else {
            assert.ok(!current.metadata.deletionTimestamp);
            command = 'replace';
            Object.assign(request.metadata, {
              uid: current.metadata.uid,
              resourceVersion: current.metadata.resourceVersion,
            });
          }
        }
      }
      const response = await this.kube([command, '--dry-run=server', '-f', '-', '-o', 'json'], {
        input: JSON.stringify(request),
      });
      const admitted = JSON.parse(response.stdout);
      assert.equal(identity(admitted), identity(request), 'Admission workload identities differ');
      admissionItems.push(request);
      admittedItems.push(admitted);
    }
    const summarize = (workloads) =>
      workloads.map((r) => ({
        kind: r.kind,
        name: r.metadata.name,
        containers: r.spec.template.spec.containers.map((c) => ({ name: c.name, resources: c.resources })),
        initContainers: r.spec.template.spec.initContainers?.map((c) => ({ name: c.name, resources: c.resources })),
      }));
    await this.artifact(
      `workload-admission-${name}.json`,
      JSON.stringify({
        requested: summarize(admissionItems),
        admitted: summarize(admittedItems),
      }),
    );
  }
  async verifyOverlapCapacity() {
    if (!this.operation.developerOverlapProfile) return;
    // Render-only identity cannot be used by apply(): that independently reads
    // the real staging namespace. No cluster command or billable write occurs.
    const values = applyOverlapQualificationProfile(
      this.values(this.operation.previous.images),
      this.operation.developerOverlapProfile,
    );
    values.ha = { ...values.ha, namespaceUid: randomUUID(), controlPlane: { mode: 'singleton-overlap' } };
    await this.resources(values, 'overlap-capacity-preflight');
  }
  async verifyLocalBrowserFixture() {
    // Intercepted page/WS only: prove the runner can launch its actual browser
    // and use the shared auth/action journey before creating paid test resources.
    await run(
      process.execPath,
      [
        path.join(root, '.yarn/releases/yarn-4.17.1.cjs'),
        'studio-server:ui:observe',
        'runtime-control-fixture-contract.spec.ts',
      ],
      {
        env: {
          ...process.env,
          PLAYWRIGHT_HEADLESS: '1',
          PLAYWRIGHT_SLOW_MO: '0',
          RIVET_QUALIFICATION_BROWSER_ARTIFACTS: path.join(this.config.artifactsDir, 'browser-setup'),
        },
        capture: true,
      },
    );
  }
  async assertProofContext() {
    if (this.cleanupOwner) {
      const { record } = await this.state.read();
      assert.ok(record.closed && record.cleanupOwner?.uid === this.cleanupOwner.uid);
      await this.state.application.owned();
    } else await this.state.admission();
    const ns = await this.state.namespace();
    assert.ok(ns && !ns.metadata.deletionTimestamp);
    this.namespaceUid = ns.metadata.uid;
    const system = JSON.parse(
      (await super.kubectl(['get', 'namespace', 'kube-system', '-o', 'json'], { capture: true })).stdout,
    );
    assert.equal(system.metadata.uid, this.settings.clusterUid, 'Staging kubectl credential points to another cluster');
  }
  async kubectl(args, options) {
    await this.assertProofContext();
    return super.kubectl(args, options);
  }
  async kube(args, extra = {}) {
    return super.kube(args, extra);
  }
  async observeFatalStartup(controller) {
    return monitorFatalStartup({
      controller,
      images: [...Object.values(this.operation.previous.images), ...Object.values(this.operation.candidate.images)].map(
        imageReference,
      ),
      listPods: async () => {
        const result = await this.kube(
          [
            'get',
            'pods',
            '-l',
            `app.kubernetes.io/instance=${this.config.release}`,
            '-o',
            'json',
            '--request-timeout=5s',
          ],
          { capture: true, allowFailure: true },
        );
        return result.exitCode === 0 ? JSON.parse(result.stdout).items : [];
      },
      readLog: async (pod, container, previous) => {
        const statusOf = (current) =>
          [...(current.status?.initContainerStatuses ?? []), ...(current.status?.containerStatuses ?? [])].find(
            (c) => c.name === container,
          );
        const definitionOf = (current) =>
          [...(current.spec?.initContainers ?? []), ...(current.spec?.containers ?? [])].find(
            (c) => c.name === container,
          );
        const observed = statusOf(pod);
        const unchanged = (current) => {
          assert.equal(current.metadata.uid, pod.metadata.uid);
          assert.ok(!current.metadata.deletionTimestamp);
          assert.deepEqual(current.metadata.ownerReferences, pod.metadata.ownerReferences);
          assert.equal(definitionOf(current)?.image, definitionOf(pod).image);
          const status = statusOf(current);
          assert.equal(status.ready, false);
          assert.equal(status.restartCount, observed.restartCount);
          assert.deepEqual(status.state, observed.state);
          assert.deepEqual(status.lastState, observed.lastState);
        };
        const current = JSON.parse(
          (await this.kube(['get', 'pod', pod.metadata.name, '-o', 'json', '--request-timeout=5s'], { capture: true }))
            .stdout,
        );
        unchanged(current);
        const result = await this.kube(
          [
            'logs',
            pod.metadata.name,
            '-c',
            container,
            '--tail=80',
            '--limit-bytes=16384',
            '--request-timeout=5s',
            ...(previous ? ['--previous'] : []),
          ],
          { capture: true, allowFailure: true },
        );
        const after = JSON.parse(
          (await this.kube(['get', 'pod', pod.metadata.name, '-o', 'json', '--request-timeout=5s'], { capture: true }))
            .stdout,
        );
        unchanged(after);
        return result.exitCode === 0 ? result.stdout : '';
      },
    });
  }
  deploymentSafety(mode, digest) {
    return createDeploymentSafety({
      mode,
      scope: 'rehearsal',
      checkBaseline: () => this.assertProofContext(),
      localIdentity: {
        release: this.config.release,
        namespace: this.config.namespace,
        context: this.config.context,
        namespaceUid: this.namespaceUid,
        candidateManifestDigest: digest,
      },
    });
  }
  values(images = this.config.images, _singleton = true, targetManifest) {
    const values = super.values(images, true);
    const manifest =
      targetManifest ??
      [this.operation.candidate, this.currentManifest, this.operation.previous].find((m) =>
        isDeepStrictEqual(m.images, images),
      );
    assert.ok(manifest);
    assert.deepEqual(manifest.images, images);
    const envelope = this.operation.installed.qualificationValues;
    assert.ok(envelope, 'Production runtime sizing must be explicitly observed');
    this.providerValues = {
      ...values,
      ...structuredClone(envelope),
      replicaCount: {
        ...values.replicaCount,
        ...envelope.replicaCount,
        execution: qualificationExecutionBaseline(this.operation),
      },
      autoscaling: { ...values.autoscaling, proxy: { ...values.autoscaling.proxy, ...envelope.autoscaling?.proxy } },
      availability: {
        ...values.availability,
        topologySpread: { ...values.availability.topologySpread, ...envelope.availability?.topologySpread },
      },
      ha: { ...values.ha, ...envelope.ha, controlPlane: { ...values.ha.controlPlane, ...envelope.ha?.controlPlane } },
      release: {
        production: {
          manifestDigest: imageDigest(manifest),
          database: { managedWorkflowSchemaVersion: manifest.database.managedWorkflowSchema.version },
        },
      },
      postgres: { ...values.postgres, ...envelope.postgres },
      imagePullSecrets: this.settings.registrySecret ? [{ name: 'rivet-release-gate-registry' }] : [],
      legacyRestore: {
        ...values.legacyRestore,
        ...envelope.legacyRestore,
        storageClassName: this.settings.storageClassName,
      },
      podAnnotations: {
        ...values.podAnnotations,
        ...(this.executionRollMarker
          ? { execution: { 'rivet.dev/runtime-cooperative-roll': this.executionRollMarker } }
          : {}),
      },
      env: {
        ...values.env,
        RIVET_SERVER_UI_AUTH_MODE: 'key',
        RIVET_REQUIRE_UI_GATE_KEY: 'true',
        RIVET_ENABLE_DEVELOPMENT_AUTH: 'true',
        RIVET_DEVELOPMENT_AUTH_CLIENTS: this.settings.trustedClients.join(','),
        RIVET_TRUSTED_FORWARDING_PROXIES: this.settings.trustedForwardingProxies.join(','),
        RIVET_CORS_ALLOWED_ORIGINS: this.config.baseUrl,
        RIVET_TRUST_INCOMING_FORWARDED_HEADERS: 'true', // Only the approved Gateway reaches this ClusterIP edge.
      },
    };
    if (this.operation.developerOverlapProfile && this.overlapProfilePrepared)
      this.providerValues = applyOverlapQualificationProfile(
        this.providerValues,
        this.operation.developerOverlapProfile,
      );
    const continuity =
      manifest === this.operation.candidate && !this.operation.sizingRequests
        ? this.operation.requestContinuityProfile
        : requestContinuityProfile(envelope);
    if (continuity) {
      this.providerValues.requestContinuity = {
        enabled: true,
        maxProtectedRequestSeconds: continuity.maxProtectedRequestSeconds,
        backendServiceDrainSeconds: continuity.backendServiceDrainSeconds,
        propagationSeconds: continuity.propagationSeconds,
        routeName: 'qualification',
        backendPolicyName: 'qualification',
        gatewayName: this.settings.gatewayName,
        gcpProject: this.settings.projectId,
        gcpRegion: this.settings.region,
      };
      this.providerValues.lifecycle.proxy = {
        preStopDelaySeconds: continuity.proxyPreStopDelaySeconds,
        terminationGracePeriodSeconds: continuity.proxyTerminationGracePeriodSeconds,
      };
    }
    this.providerValues.ha.controlPlane.mode = this.overlap ? 'singleton-overlap' : 'singleton';
    if (manifest === this.operation.candidate && this.operation.executionPools)
      this.providerValues.ha.executionPools = {
        ...this.providerValues.ha.executionPools,
        enabled: true,
        active: envelope.ha?.executionPools?.active ?? 'a',
        retiringReplicas: 0,
      };
    if (this.operation.stagingExecutionProfile)
      this.providerValues = applyExecutionProfile(this.providerValues, this.operation.stagingExecutionProfile);
    if (this.operation.sizingRequests)
      this.providerValues = applySizingRequests(this.providerValues, this.operation.sizingRequests);
    return this.providerValues;
  }
  async prepareExecutionBaseline() {
    const minimum = qualificationExecutionBaseline(this.operation);
    if (minimum === 2) return;
    await this.assertProofContext();
    const controllers = JSON.parse((await this.kube(['get', 'statefulsets', '-o', 'json'])).stdout).items.filter(
      (item) => role(item) === 'execution' && item.spec.replicas > 0,
    );
    assert.equal(controllers.length, 1, 'Execution baseline requires one settled active pool');
    const current = controllers[0];
    assert.equal(current.metadata.labels?.['app.kubernetes.io/instance'], this.config.release);
    assert.ok(current.metadata.uid && current.metadata.resourceVersion && !current.metadata.deletionTimestamp);
    assert.equal(current.spec.updateStrategy?.type, 'OnDelete');
    assert.ok(Number.isSafeInteger(current.spec.replicas) && current.spec.replicas >= 2);
    const image = this.currentManifest.images.api;
    assert.equal(
      current.spec.template.spec.containers.find((container) => container.name === 'api')?.image,
      `${image.repository}@${image.digest}`,
    );
    if (current.spec.replicas < minimum) {
      await this.artifact(
        'execution-baseline-intent.json',
        JSON.stringify({
          name: current.metadata.name,
          uid: current.metadata.uid,
          resourceVersion: current.metadata.resourceVersion,
          from: current.spec.replicas,
          to: minimum,
        }),
      );
      await this.assertProofContext();
      // Grow only this owner. A lost acknowledgement is never retried; existing
      // larger pools are preserved and the ordinary rollout validates capacity.
      await this.kube([
        'patch',
        'statefulset',
        current.metadata.name,
        '--type=json',
        '-p',
        JSON.stringify([
          { op: 'test', path: '/metadata/uid', value: current.metadata.uid },
          { op: 'test', path: '/metadata/resourceVersion', value: current.metadata.resourceVersion },
          { op: 'test', path: '/spec/replicas', value: current.spec.replicas },
          { op: 'replace', path: '/spec/replicas', value: minimum },
        ]),
      ]);
    }
    await until(
      'three ready execution workers before rollout observation',
      async () => {
        const controller = JSON.parse(
          (await this.kube(['get', 'statefulset', current.metadata.name, '-o', 'json'])).stdout,
        );
        assert.equal(controller.metadata.uid, current.metadata.uid);
        assert.ok(!controller.metadata.deletionTimestamp && controller.spec.replicas >= minimum);
        const pods = (await this.pods()).filter((pod) =>
          pod.metadata.ownerReferences?.some(
            (owner) => owner.controller && owner.kind === 'StatefulSet' && owner.uid === current.metadata.uid,
          ),
        );
        return (
          new Set(pods.filter((pod) => ready(pod) && pod.metadata.uid).map((pod) => pod.metadata.uid)).size >= minimum
        );
      },
      this.config.deploymentTimeoutSeconds * 1000,
    );
    await this.artifact(
      'execution-baseline-ready.json',
      JSON.stringify({ uid: current.metadata.uid, minimumReady: minimum }),
    );
  }
  async verifyDeveloperAcceptance(pod, projectPath) {
    const source = await fs.readFile(
      path.join(root, 'deploy/studio-server/scripts/fixtures/ha-developer-acceptance.mjs'),
      'utf8',
    );
    const result = await this.kube(
      [
        'exec',
        '-i',
        pod.name,
        '-c',
        'backend',
        '--',
        'node',
        '--input-type=module',
        '-',
        pod.uid,
        pod.incarnation,
        ...(projectPath ? [projectPath] : []),
      ],
      { input: source },
    );
    const receipt = JSON.parse(result.stdout);
    assert.equal(receipt.podUid, pod.uid);
    assert.ok(pod.incarnation);
    assert.equal(receipt.incarnation, pod.incarnation);
    assert.equal(receipt.developerApi, true);
    assert.equal(receipt.editorSession, true);
    if (projectPath) assert.equal(receipt.projectSave, true);
    return receipt;
  }
  async apply(values, label = 'provider-values.json', options) {
    await this.assertProofContext();
    return super.apply(values, label, options);
  }
  async roll(images, singleton = true, probes = {}) {
    assert.equal(singleton, true);
    const values = this.values(images);
    if (probes.ownerPoolTransition)
      values.workflowSchema = { ...values.workflowSchema, migrationJob: { enabled: false } };
    const resources = await this.resources(values, `roll-${Date.now()}`);
    if (this.operation.qualification?.tier === 'focused' && this.continuityProbes)
      this.continuityProbes.proxyTemplate = resources.find(
        (r) => r.kind === 'Deployment' && r.metadata.name === `${this.config.release}-proxy`,
      ).spec.template;
    const target = [this.operation.candidate, this.currentManifest, this.operation.previous].find((m) =>
      isDeepStrictEqual(m.images, images),
    );
    const { artifact: observeArtifact, ...rolloutProbes } = probes;
    const timing = createHaProofTiming({ artifact: (...args) => this.artifact(...args), log: () => {} });
    let result;
    try {
      result = await this.runRollout({
        measure: (name, action) =>
          timing.measure(name, () => (this.rolloutStep ? this.rolloutStep(name, action) : action())),
        safety: this.deploymentSafety('rolling', imageDigest(target)),
        kube: (...args) => this.kube(...args),
        namespace: this.config.namespace,
        release: this.config.release,
        manifestDigest: imageDigest(target),
        previousManifestDigest: imageDigest(this.currentManifest),
        resources,
        ...rolloutProbes,
        createProxyContinuity: (args) => this.createProxyContinuity(args),
        timeoutMs: this.operation.requestContinuityProfile
          ? continuityTimeoutMs(this.operation.requestContinuityProfile)
          : 1200000,
        artifact: async (...args) => {
          // The adapter owns persistence. The observer must run after the exact
          // journal is saved, and its failure must stop the qualification.
          await this.artifact(...args);
          if (args[0] === 'ha-rollout.json' && this.operation.requestContinuityProfile) {
            const record = JSON.parse(args[1]),
              continuity = record.proxyContinuity;
            await this.continuityProbes?.observeJournal(record);
            if (continuity?.phase === 'bridge-serving' && !this.continuityInventoryRecorded) {
              await observeStagingInventory(this.state, stagingCloudReader(this.settings));
              this.continuityInventoryRecorded = true;
            }
            if (continuity?.phase === 'cleanup' && !this.continuityInventoryRetiring) {
              const service = JSON.parse((await this.kube(['get', 'service', continuity.name, '-o', 'json'])).stdout);
              assert.equal(service.metadata.uid, continuity.entries.find((e) => e.desired.kind === 'Service').uid);
              const status = JSON.parse(service.metadata.annotations['cloud.google.com/neg-status']);
              const paths = status.zones.flatMap((zone) =>
                Object.values(status.network_endpoint_groups).map(
                  (name) => `projects/${this.settings.projectId}/zones/${zone}/networkEndpointGroups/${name}`,
                ),
              );
              await this.state.change((r) => {
                r.retiringNegIds = [
                  ...new Set([
                    ...(r.retiringNegIds ?? []),
                    ...r.inventory.filter((i) => i.kind === 'neg' && paths.includes(i.resource)).map((i) => i.id),
                  ]),
                ];
              });
              this.continuityInventoryRetiring = true;
            }
          }
          await observeArtifact?.(...args);
        },
        applyTemplates: (_work, guards, options) =>
          this.apply(
            mergeRuntimeControlGuards(mergeRuntimeControlGuards(values, haRolloutAutoscalingValues(resources)), guards),
            'provider-roll-template.json',
            this.operation.qualification?.tier === 'focused' && this.continuityProbes?.prepared
              ? {
                  ...options,
                  beforeWrite: async () => {
                    await options?.beforeWrite?.();
                    this.continuityProbes.dispatchProxyTemplates();
                  },
                }
              : options,
          ),
        restoreAutoscalers: (_work, guards) =>
          this.apply(
            {
              ...mergeRuntimeControlGuards(values, guards),
              workflowSchema: { ...values.workflowSchema, migrationJob: { enabled: false } },
            },
            'provider-roll-final.json',
          ),
      });
    } finally {
      await timing.close();
    }
    this.currentManifest = target;
    return result;
  }
  async assertAutoscalerActive(after) {
    let result;
    await until('fresh live controller observation', async () => {
      const record = JSON.parse(
        JSON.parse((await this.kube(['get', 'configmap', this.journalName, '-o', 'json'])).stdout).data.record,
      );
      if (
        record.phase !== 'complete' ||
        record.leaseExpiresAt > Date.now() ||
        !Number.isFinite(record.lastSampleAt) ||
        record.lastSampleAt < after
      )
        return false;
      assert.equal(record.manifestDigest, imageDigest(this.currentManifest));
      assert.equal(record.policyDigest, this.operation.policyDigest);
      result = { sampleAt: record.lastSampleAt, policyDigest: record.policyDigest };
      return true;
    });
    return result;
  }
  async verifyRetainedDisks(dataDisks, cloud) {
    if (dataDisks.namespaceUid)
      assert.equal(
        (await this.state.read()).record.namespaceUid,
        dataDisks.namespaceUid,
        'Credited staging namespace was replaced',
      );
    const namespace = this.config.namespace;
    const { storageClass } = dataDisks;
    const read = (type, name) =>
      this.state.api.json(
        'GET',
        type === 'pvc'
          ? `/api/v1/namespaces/${namespace}/persistentvolumeclaims/${name}`
          : '/api/v1/persistentvolumes/' + name,
      );
    const readDisk = (zone, name) => cloud.get(`projects/${this.settings.projectId}/zones/${zone}/disks/${name}`);
    for (const claim of dataDisks.claims) {
      const live = await readRetainedClaim({
        settings: this.settings,
        namespace,
        name: claim.name,
        storageClass,
        read,
        readDisk,
        approved: claim.creditedGiB ? claim : undefined,
      });
      if (claim.creditedGiB) {
        assert.ok(
          verifiedDiskCredit(claim, live, claim.requestedBytes, storageClass.expandable) >= claim.creditedGiB,
          'Retained disk no longer covers admitted credit',
        );
      } else {
        assertReusableRequest(claim.name, live.request, claim.requestedBytes, storageClass.expandable);
      }
    }
  }
  async installDependencies() {
    await this.assertProofContext();
    if (this.settings.registrySecret) {
      const source = await this.state.api.json(
        'GET',
        `/api/v1/namespaces/${this.settings.runnerNamespace}/secrets/${this.settings.registrySecret.name}`,
      );
      assert.equal(source?.metadata.uid, this.settings.registrySecret.uid);
      assert.equal(source.type, 'kubernetes.io/dockerconfigjson');
      assert.deepEqual(Object.keys(source.data), ['.dockerconfigjson']);
      await this.kube(['create', '-f', '-'], {
        input: JSON.stringify({
          apiVersion: 'v1',
          kind: 'Secret',
          metadata: { name: 'rivet-release-gate-registry', namespace: this.config.namespace },
          type: source.type,
          data: source.data,
        }),
      });
    }
    const secret = () => randomBytes(36).toString('base64url');
    this.secrets = {
      postgresPassword: secret(),
      objectStorageAccessKey: 'release-gate',
      objectStorageSecretKey: secret(),
      settingsEncryptionKey: secret(),
      rivetKey: secret(),
    };
    await this.kube(['create', '-f', '-'], { input: renderSecrets(this.config.namespace, this.secrets) });
    const objects = parseAllDocuments(renderDependencies(this.config.namespace)).map((d) => {
      assert.equal(d.errors.length, 0);
      return d.toJS();
    });
    const claims = stagingStoreClaims(this.config.namespace, this.settings.storageClassName);
    const deployments = objects.filter((r) => r.kind === 'Deployment');
    assert.deepEqual(
      deployments.map((r) => r.metadata.name).sort(),
      claims.map((r) => r.metadata.name).sort(),
      'Staging store inventory changed',
    );
    for (const item of deployments) {
      const pod = item.spec.template.spec;
      delete pod.nodeSelector;
      delete pod.tolerations;
      // These single-writer stores keep their PVCs between tests. Reserve
      // measured capacity instead of Autopilot defaults, while allowing bursts.
      item.spec.strategy = { type: 'Recreate' };
      pod.containers[0].resources = { requests: { cpu: '250m', memory: '1Gi' } };
      const pg = item.metadata.name === 'release-gate-postgres';
      pod.containers[0].image = pg ? this.settings.postgresImage : this.settings.objectStorageImage;
      if (this.settings.registrySecret) pod.imagePullSecrets = [{ name: 'rivet-release-gate-registry' }];
      if (pg)
        pod.containers[0].args = [
          'postgres',
          '-c',
          `max_connections=${this.operation.installed.qualificationValues.postgres.maxConnections}`,
        ];
      pod.volumes = [{ name: 'data', persistentVolumeClaim: { claimName: item.metadata.name } }];
      const pvc = claims.find((c) => c.metadata.name === item.metadata.name);
      await this.kube(['create', '-f', '-'], { input: JSON.stringify(pvc) });
    }
    await this.kube(['create', '-f', '-'], {
      input: JSON.stringify({ apiVersion: 'v1', kind: 'List', items: objects }),
    });
    for (const name of ['postgres', 'minio'])
      await this.kube(['rollout', 'status', `deployment/release-gate-${name}`, '--timeout=600s']);
    if (this.state.application) {
      const secrets = await this.retainedSecrets();
      await this.state.application.change((record) => {
        record.secrets = secrets.identities;
      });
    }
  }
  async retainedSecrets() {
    const fields = {
      'rivet-release-gate-postgres': { password: 'postgresPassword' },
      'rivet-release-gate-object-storage': {
        accessKeyId: 'objectStorageAccessKey',
        secretAccessKey: 'objectStorageSecretKey',
      },
      'rivet-release-gate-settings': { encryptionKey: 'settingsEncryptionKey' },
      'rivet-release-gate-auth': { RIVET_KEY: 'rivetKey' },
    };
    const identities = {},
      values = {};
    const application = await this.state.application.owned();
    const target = this.operation?.installed?.qualificationValues;
    if (target?.ha?.executionPools?.maxSurgeReplicas > 0 && application.record.secrets) {
      const postgres = await this.state.api.json(
        'GET',
        `/apis/apps/v1/namespaces/${this.config.namespace}/deployments/release-gate-postgres`,
      );
      const args = postgres?.spec?.template?.spec?.containers?.[0]?.args ?? [];
      const configured = args.filter((arg) => /^max_connections=[0-9]+$/.test(arg));
      assert.ok(
        configured.length === 1 && Number(configured[0].split('=')[1]) >= target.postgres.maxConnections,
        'Prepare the retained staging PostgreSQL connection allowance before starting the surge qualification; it is never resized automatically',
      );
      assert.ok(
        !postgres.metadata.deletionTimestamp &&
          postgres.spec.replicas === 1 &&
          postgres.status?.observedGeneration >= postgres.metadata.generation &&
          postgres.status.replicas === 1 &&
          postgres.status.updatedReplicas === 1 &&
          postgres.status.readyReplicas === 1,
        'Wait for the retained staging PostgreSQL preparation to settle before starting qualification',
      );
    }
    for (const [name, mapping] of Object.entries(fields)) {
      const secret = await this.state.api.json('GET', `/api/v1/namespaces/${this.config.namespace}/secrets/${name}`);
      assert.ok(secret?.metadata.uid && !secret.metadata.deletionTimestamp);
      identities[name] = secret.metadata.uid;
      if (application.record.secrets) assert.equal(secret.metadata.uid, application.record.secrets[name]);
      for (const [key, target] of Object.entries(mapping)) {
        assert.ok(secret.data?.[key]);
        values[target] = Buffer.from(secret.data[key], 'base64').toString('utf8');
        assert.ok(values[target]);
      }
    }
    if (this.settings.registrySecret) {
      const name = 'rivet-release-gate-registry';
      const source = await this.state.api.json(
        'GET',
        `/api/v1/namespaces/${this.settings.runnerNamespace}/secrets/${this.settings.registrySecret.name}`,
      );
      assert.equal(source?.metadata.uid, this.settings.registrySecret.uid);
      assert.ok(!source.metadata.deletionTimestamp);
      assert.equal(source.type, 'kubernetes.io/dockerconfigjson');
      assert.deepEqual(Object.keys(source.data), ['.dockerconfigjson']);
      const targetPath = `/api/v1/namespaces/${this.config.namespace}/secrets/${name}`;
      const target = await this.state.api.json('GET', targetPath);
      assert.ok(target?.metadata.uid && !target.metadata.deletionTimestamp);
      assert.equal(target.type, source.type);
      if (application.record.secrets) assert.equal(target.metadata.uid, application.record.secrets[name]);
      identities[name] = target.metadata.uid;
      if (!isDeepStrictEqual(target.data, source.data)) {
        assert.equal(
          target.metadata.uid,
          application.record.secrets?.[name],
          'Registry Secret is not yet identity-bound',
        );
        assert.ok(target.metadata.resourceVersion);
        await this.assertProofContext();
        const updated = await this.state.api.json('PUT', targetPath, { ...target, data: source.data });
        assert.equal(updated.metadata.uid, target.metadata.uid);
      }
    }
    this.secrets = values;
    return { identities };
  }
  async prepareRetainedFixture() {
    const request = { name: this.operation.operationId, parentRelativePath: '', mutation: rootStructuralMutation() };
    await this.state.change((current) => {
      assert.ok(
        !current.fixtureFolderIntent && !current.fixtureFolder && !current.fixtureCreations,
        'Never replay fixture-folder creation',
      );
      current.fixtureFolderIntent = request.mutation.operationId;
    });
    const { folder } = await this.requestWorkflow(this.config.baseUrl, '/api/workflows/folders', {
      method: 'POST',
      headers: { 'X-Rivet-Namespace-Intent': '1' },
      body: JSON.stringify(request),
    });
    assert.equal(folder.relativePath, this.operation.operationId);
    assert.ok(folder.namespaceId);
    const identity = { relativePath: folder.relativePath, namespaceId: folder.namespaceId };
    await this.state.change((current) => {
      assert.equal(current.fixtureFolderIntent, request.mutation.operationId);
      assert.ok(!current.fixtureCreations, 'Cannot replace fixture creation history');
      current.fixtureCreations = [];
      current.fixtureFolder = identity;
    });
    this.fixtureFolder = identity;
  }
  async verifyRetainedInstallation(manifest = this.currentManifest) {
    await this.assertProofContext();
    const release = await this.readRetainedHelmRelease();
    assert.equal(release.name, this.config.release);
    assert.equal(release.namespace, this.config.namespace);
    assert.ok(Number.isSafeInteger(release.version) && release.version > 0);
    assert.equal(release.info?.status, 'deployed', 'Retained Helm release is not successfully deployed');
    const values = release.config;
    assert.equal(
      values?.release?.production?.manifestDigest,
      getStudioServerReleaseManifestDigest(manifest),
      'Retained Helm release differs from the expected immutable release',
    );
    for (const [name, image] of Object.entries(manifest.images)) {
      assert.equal(values.images[name].repository, image.repository);
      assert.equal(values.images[name].digest, image.digest);
    }
    return values;
  }
  async readRetainedHelmRelease() {
    return JSON.parse(
      (
        await run(
          this.helmBin,
          [
            'status',
            this.config.release,
            '--kube-context',
            this.config.context,
            '--namespace',
            this.config.namespace,
            '-o',
            'json',
          ],
          { capture: true },
        )
      ).stdout,
    );
  }
  async prepareRetainedExecutionProfile() {
    return transitionRetainedExecutionProfile(this, { idle: false });
  }
  async idleRetainedExecutionProfile() {
    return transitionRetainedExecutionProfile(this, { idle: true });
  }
  async retainedExecutionPool(values) {
    const workloads = JSON.parse(
      (
        await this.kube([
          'get',
          'statefulsets,deployments',
          '-l',
          `app.kubernetes.io/instance=${this.config.release}`,
          '-o',
          'json',
        ])
      ).stdout,
    ).items;
    const pools = workloads.filter((item) => role(item) === 'execution' && item.spec.replicas > 0);
    assert.equal(pools.length, 1, 'Retained profile requires one settled execution pool');
    const pool = pools[0];
    assert.equal(pool.metadata.labels?.['app.kubernetes.io/instance'], this.config.release);
    assert.ok(pool.metadata.uid && !pool.metadata.deletionTimestamp);
    assert.equal(pool.spec.updateStrategy?.type, 'OnDelete');
    const image = values.images.api;
    assert.equal(
      pool.spec.template.spec.containers.find((item) => item.name === 'api')?.image,
      `${image.repository}@${image.digest}`,
    );
    if (values.ha.executionPools?.enabled)
      assert.equal(pool.metadata.labels?.['rivet.dev/execution-pool'], values.ha.executionPools.active);
    assert.equal(values.ha.executionPools?.retiringReplicas ?? 0, 0);
    const versions = {},
      frontends = {};
    for (const item of workloads.filter((item) => ['execution', 'proxy', 'backend', 'web'].includes(role(item)))) {
      assert.ok(item.metadata.uid && item.metadata.resourceVersion && !item.metadata.deletionTimestamp);
      versions[item.metadata.name] = item.metadata.resourceVersion;
      if (role(item) !== 'execution') {
        assert.ok(!Object.hasOwn(frontends, role(item)), 'Retained frontend owner is ambiguous');
        frontends[role(item)] = item.spec.replicas;
      }
    }
    const controllers = workloads.filter((item) => role(item) === 'autoscaler');
    assert.equal(controllers.length, 1);
    assert.equal(controllers[0].spec.replicas, 1, 'Retained execution controller is suspended');
    assert.equal(
      controllers[0].spec.template.spec.containers.find((item) => item.name === 'autoscaler')?.image,
      `${image.repository}@${image.digest}`,
    );
    const controller = controllers[0].metadata;
    assert.ok(controller.uid && !controller.deletionTimestamp);
    const config = JSON.parse(
      controllers[0].spec.template.spec.containers
        .find((item) => item.name === 'autoscaler')
        .env.find((item) => item.name === 'RIVET_AUTOSCALER_CONFIG').value,
    );
    return {
      uid: pool.metadata.uid,
      name: pool.metadata.name,
      backend: workloads.find((item) => role(item) === 'backend'),
      replicas: pool.spec.replicas,
      versions,
      frontends,
      controller: { name: controller.name, uid: controller.uid, policy: autoscalerPolicyFromConfig(config) },
    };
  }
  async waitRetainedExecutionProfile({
    uid,
    name,
    idle,
    minimum,
    policyDigest,
    profile,
    after,
    manifest = idle ? this.operation.candidate : this.currentManifest,
    timeoutMs = this.config.deploymentTimeoutSeconds * 1000,
  }) {
    assert.ok(Number.isFinite(timeoutMs) && timeoutMs > 0, 'Retained profile wait requires a finite deadline');
    await pollManagedStagingReadiness(
      async () => {
        await this.assertProofContext();
        const journal = await this.state.api.json(
          'GET',
          `/api/v1/namespaces/${this.config.namespace}/configmaps/${this.journalName}`,
        );
        const record = JSON.parse(journal.data.record);
        const observation = {
          phase: record.phase,
          policyMatches: record.policyDigest === policyDigest,
          sampleCurrent: Number.isFinite(record.lastSampleAt) && record.lastSampleAt >= after,
          minimum,
          waitingFor: 'journal',
        };
        this.lastRetainedProfileObservation = observation;
        if (
          record.phase !== 'complete' ||
          record.policyDigest !== policyDigest ||
          record.lastSampleAt < after ||
          !Number.isFinite(record.lastSampleAt)
        )
          return false;
        assert.equal(record.release, this.config.release);
        assert.equal(record.namespace, this.config.namespace);
        assert.equal(record.manifestDigest, imageDigest(manifest));
        const controller = JSON.parse((await this.kube(['get', 'statefulset', name, '-o', 'json'])).stdout);
        observation.waitingFor = 'controller';
        assert.equal(controller.metadata.uid, uid, 'Retained execution controller changed during settlement');
        assert.ok(!controller.metadata.deletionTimestamp);
        if (
          !Number.isSafeInteger(controller.status?.observedGeneration) ||
          controller.status.observedGeneration < controller.metadata.generation
        )
          return false;
        const pods = (await this.pods()).filter((pod) => role(pod) === 'execution');
        observation.waitingFor = 'replicas';
        observation.replicas = pods.length;
        observation.expectedReplicas = controller.spec.replicas;
        // An idle minimum is a floor, not a forced scale command. A fresh healthy
        // observation may retain spare workers during normal stabilization; do
        // not add another stabilization wait to the release critical path.
        if (
          pods.length < (idle ? minimum : qualificationExecutionBaseline(this.operation)) ||
          pods.length > this.operation.policy.maxReplicas
        )
          return false;
        if (pods.length !== controller.spec.replicas) return false;
        observation.waitingFor = 'ready';
        for (const pod of pods) {
          assert.ok(
            pod.metadata.ownerReferences?.some(
              (owner) => owner.controller && owner.kind === 'StatefulSet' && owner.uid === uid,
            ),
            'Retained execution Pod has an unexpected owner',
          );
          if (!ready(pod)) return false;
          const container = pod.spec.containers.find((item) => item.name === 'api');
          const image = manifest.images.api;
          assert.equal(container.image, `${image.repository}@${image.digest}`);
          assertExecutionProfile(
            {
              resources: { execution: container.resources },
              publishedExecutionAdmission: {
                mode: container.env.find((item) => item.name === 'RIVET_DEPLOYMENT_PUBLISHED_EXECUTION_ADMISSION_MODE')
                  ?.value,
                maxActiveRunsPerPod: Number(
                  container.env.find((item) => item.name === 'RIVET_DEPLOYMENT_PUBLISHED_EXECUTION_MAX_ACTIVE_RUNS')
                    ?.value,
                ),
              },
            },
            profile,
          );
        }
        observation.waitingFor = 'settled';
        return true;
      },
      {
        timeoutMs,
        intervalMs: 1000,
        timeoutMessage: 'Staging observation timed out: retained execution profile settlement',
        signal: managedGateSignal(),
      },
    );
  }
  async createPublicRoute() {
    await this.assertProofContext();
    // Create the exact chart Service before any proxy Pod. GKE must discover
    // its NEG before admission can inject readiness gates into those Pods.
    // Helm adopts only this fresh namespace's explicitly labelled Service.
    const serviceName = `${this.config.release}-proxy`;
    const service = (await this.resources(this.values(this.operation.previous.images), 'public-service')).find(
      (r) => r.kind === 'Service' && r.metadata.name === serviceName,
    );
    assert.equal(service?.spec.type, 'ClusterIP');
    service.metadata = {
      ...service.metadata,
      namespace: this.config.namespace,
      labels: { ...service.metadata.labels, 'app.kubernetes.io/managed-by': 'Helm' },
      annotations: {
        ...service.metadata.annotations,
        'meta.helm.sh/release-name': this.config.release,
        'meta.helm.sh/release-namespace': this.config.namespace,
      },
    };
    const created = JSON.parse(
      (await this.kube(['create', '-f', '-', '-o', 'json'], { input: JSON.stringify(service) })).stdout,
    );
    const identity = { uid: created.metadata.uid, region: this.settings.region };
    assert.ok(identity.uid);
    const metadata = { name: 'qualification', namespace: this.config.namespace };
    if (this.operation.requestContinuityProfile)
      await this.kube(['create', '-f', '-'], {
        input: JSON.stringify({
          apiVersion: 'networking.gke.io/v1',
          kind: 'GCPBackendPolicy',
          metadata,
          spec: {
            default: {
              timeoutSec: 3600,
              connectionDraining: {
                drainingTimeoutSec:
                  requestContinuityProfile(this.operation.installed.qualificationValues)?.backendServiceDrainSeconds ??
                  60,
              },
            },
            targetRef: { group: '', kind: 'Service', name: serviceName },
          },
        }),
      });
    await this.kube(['create', '-f', '-'], {
      input: JSON.stringify({
        apiVersion: 'gateway.networking.k8s.io/v1',
        kind: 'HTTPRoute',
        metadata,
        spec: {
          hostnames: [new URL(this.config.baseUrl).hostname],
          parentRefs: [{ name: this.settings.gatewayName, namespace: this.settings.gatewayNamespace }],
          rules: [
            {
              matches: [{ path: { type: 'PathPrefix', value: '/' } }],
              backendRefs: [{ name: `${this.config.release}-proxy`, port: 80 }],
            },
          ],
        },
      }),
    });
    await this.kube(['create', '-f', '-'], {
      input: JSON.stringify({
        apiVersion: 'networking.gke.io/v1',
        kind: 'HealthCheckPolicy',
        metadata,
        spec: {
          default: {
            config: {
              type: 'HTTP',
              httpHealthCheck: { portSpecification: 'USE_SERVING_PORT', requestPath: '/readyz' },
            },
          },
          targetRef: { group: '', kind: 'Service', name: `${this.config.release}-proxy` },
        },
      }),
    });
    // A quiet cluster may have workers in only one zone. The real, hard-spread
    // application Pods create demand for the second zone once Helm installs them.
    return until('GKE Service NEG discovery before proxy admission', async () => {
      const current = JSON.parse((await this.kube(['get', 'service', serviceName, '-o', 'json'])).stdout);
      return bootstrapProxyNeg(current, identity, 1);
    });
  }
  async loadWorkflowKey({ webAppSession = false, waitForRoute = false } = {}) {
    const secret = JSON.parse((await this.kube(['get', 'secret', 'rivet-release-gate-auth', '-o', 'json'])).stdout);
    const rivetKey = Buffer.from(secret.data.RIVET_KEY, 'base64').toString('utf8');
    const signIn = async () => {
      const response = await fetch(`${this.config.baseUrl}/__rivet_auth`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ key: rivetKey }),
        redirect: 'manual',
        signal: AbortSignal.timeout(15000),
      });
      try {
        if (waitForRoute && [404, 502, 503, 504].includes(response.status)) return;
        assert.equal(response.status, 204, `Public staging sign-in returned HTTP ${response.status}`);
        const cookie = response.headers
          .getSetCookie()
          .find((value) => value.startsWith('rivet_ui_token='))
          ?.split(';')[0];
        assert.ok(cookie, 'Public staging sign-in returned no session cookie');
        return cookie;
      } finally {
        await response.body?.cancel();
      }
    };
    this.uiCookie = waitForRoute ? await until('public staging sign-in', signIn, 60000) : await signIn();
    this.secrets = { rivetKey };
    if (webAppSession) {
      await this.verifyClientProvenance();
      this.publicAppCookie = await createReleaseGateWebAppOAuthSession(
        this.config.baseUrl,
        'release-gate-web-app',
        'runtime-control@example.test',
      );
    }
  }
  get probeHeaders() {
    return { authorization: `Bearer ${this.secrets.rivetKey}`, cookie: this.uiCookie };
  }
  get independenceTimeoutMs() {
    return 1200000;
  }
  get independenceScheduleDelayMs() {
    return 900000;
  }
  requestWorkflow(base, route, options = {}) {
    assert.equal(new URL(base).origin, this.config.baseUrl);
    assert.ok(route.startsWith('/') && !route.startsWith('//') && !route.includes('\\'));
    assert.equal(new URL(route, base).origin, this.config.baseUrl);
    const request = (options) =>
      super.requestWorkflow(base, route, {
        ...options,
        redirect: 'manual',
        headers: { ...options.headers, cookie: this.uiCookie },
      });
    if (this.fixtureFolder && route === '/api/workflows/projects/upload' && options.method === 'POST') {
      const body = JSON.parse(options.body);
      assert.equal(body.folderRelativePath, '', 'Retained fixture uploads must stay in their owned folder');
      body.folderRelativePath = this.fixtureFolder.relativePath;
      body.mutation = { ...body.mutation, expectedDestinationId: this.fixtureFolder.namespaceId };
      return journalFixtureUpload(this.state, this.fixtureFolder, body, () =>
        request({ ...options, body: JSON.stringify(body) }),
      );
    }
    if (this.fixtureFolder && route === '/api/workflows/project-bundles' && options.method === 'POST')
      return journalFixtureExport(this.state, this.fixtureFolder, JSON.parse(options.body), () => request(options));
    return request(options);
  }
  async enableOAuth(base, relativePath) {
    const windowSeconds = Math.ceil(
      (Date.parse(this.operation.expiresAt) - Date.parse(this.operation.startedAt)) / 1000,
    );
    assert.ok(Number.isSafeInteger(windowSeconds) && windowSeconds > 0 && windowSeconds <= 86400);
    return super.enableOAuth(base, relativePath, {
      allowNonLocalhost: true,
      sessionTtlSeconds: Math.max(10800, windowSeconds),
    });
  }
  async frontendAvailability() {
    return waitForGkeFrontendAvailability(this);
  }
  createProxyContinuity(args) {
    const { context, namespace, release } = this.config;
    return createKubernetesProxyContinuity({
      ...args,
      observeBackend: createComputeBackendObserver(args.config.network, { accessToken: this.accessToken }),
      onPublicRouteObserved: (target) => this.continuityProbes?.observePublicRoute(target),
      readInstalledTemplate: (remainingMs) =>
        readInstalledProxyTemplate(this.helmBin, context, namespace, release, args.config.proxyName, remainingMs),
    });
  }
  async verifyProtectedProxyAvailability({ timeoutMs } = {}) {
    const resources = await this.resources(this.values(this.config.images), 'protected-proxy-acceptance');
    const continuity = continuityFromResources(resources);
    assert.ok(continuity, 'The isolated proxy must retain its continuity profile');
    return this.createProxyContinuity({
      kube: (...args) => this.kube(...args),
      config: {
        ...continuity,
        release: this.config.release,
        namespace: this.config.namespace,
        hpaSpec: resources.find(
          (r) => r.kind === 'HorizontalPodAutoscaler' && r.spec.scaleTargetRef.name === continuity.proxyName,
        )?.spec,
      },
      timeoutMs: continuityTimeoutMs(continuity.profile),
    }).inspect({ timeoutMs });
  }
  async readyPublic(bootstrapNeg) {
    await waitForGkeFrontendAvailability(this, [], bootstrapNeg);
    // Healthy load-balancer backends can precede public hostname routing.
    await this.loadWorkflowKey({ waitForRoute: true });
    await this.waitForDeveloperRoute(this.config.baseUrl);
    await this.verifyClientProvenance();
  }
  async verifyClientProvenance() {
    // This allowlist grants development-provider login, not the persisted
    // trusted-client bypass. Web-app requests still need their OAuth session.
    const observed = await this.requestWorkflow(
      this.config.baseUrl,
      '/api/app-settings/trusted-clients/current-request',
    );
    let allowed = false;
    try {
      const address = ipaddr.process(observed.clientAddress);
      allowed = this.settings.trustedClients.some((network) => {
        const [range, prefix] = network.includes('/')
          ? ipaddr.parseCIDR(network)
          : [ipaddr.process(network), ipaddr.process(network).kind() === 'ipv4' ? 32 : 128];
        return address.kind() === range.kind() && address.match(range, prefix);
      });
    } catch {
      /* Invalid or unavailable provenance never authorizes test login. */
    }
    assert.ok(
      allowed,
      'Staging forwarding did not resolve an allowed public test client; check proxy subnet, frontend hop and NAT allowlist before OAuth',
    );
    return { verifiedPublicTestClient: true };
  }
  async verifyPublishedBrowser(base, sizing = false) {
    await run(
      process.execPath,
      [
        path.join(root, '.yarn/releases/yarn-4.17.1.cjs'),
        'studio-server:ui:observe',
        sizing ? 'resource-sizing.spec.ts' : 'runtime-control-independence.spec.ts',
        ...(this.continuityProbes ? ['web-app-accepted-resume.spec.ts'] : []),
      ],
      {
        env: {
          ...process.env,
          PLAYWRIGHT_HEADLESS: '1',
          PLAYWRIGHT_SLOW_MO: '0',
          PLAYWRIGHT_BASE_URL: base,
          RIVET_RUNTIME_PROVIDER_FIXTURE: '1',
          RIVET_RUNTIME_PROVIDER_ORIGIN: this.config.baseUrl,
          RIVET_QUALIFICATION_BROWSER_ARTIFACTS: path.join(this.config.artifactsDir, 'browser'),
          RIVET_RUNTIME_PROVIDER_UI_COOKIE: this.uiCookie,
          RIVET_REQUEST_CONTINUITY_FIXTURE: this.continuityProbes ? '1' : '0',
        },
        capture: true,
      },
    );
    if (this.continuityProbes) this.continuityProbes.browserResume = true;
  }
  async scaleExact(kind, name, from, to) {
    const current = JSON.parse((await this.kube(['get', kind, name, '-o', 'json'])).stdout);
    assert.equal(current.metadata.labels?.['app.kubernetes.io/instance'], this.config.release);
    assert.equal(current.spec.replicas, from);
    await this.artifact(
      `scale-${Date.now()}-intent.json`,
      JSON.stringify({ uid: current.metadata.uid, resourceVersion: current.metadata.resourceVersion, name, from, to }),
    );
    await this.kube([
      'scale',
      `${kind}/${name}`,
      `--replicas=${to}`,
      `--current-replicas=${from}`,
      `--resource-version=${current.metadata.resourceVersion}`,
    ]);
  }
  async close() {
    await this.stopPortForward();
  } // Shared cluster is never a fixture reset target.
}
