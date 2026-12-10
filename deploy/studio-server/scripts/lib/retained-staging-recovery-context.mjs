import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseAllDocuments } from 'yaml';
import { retainedStagingAccess, loadRetainedWorkflowKey } from './retained-staging-access.mjs';
import { requestManagedGateJson } from './managed-gate-http.mjs';
import { runManagedGateCommand, managedGateSignal, waitForManagedGateCommands } from './managed-gate-command.mjs';
import { applyHaReleaseValues } from './ha-release-values.mjs';
import { transitionRetainedExecutionProfile } from './retained-execution-profile.mjs';
import { releaseStagingStores } from './staging-store-budgets.mjs';
import {
  createComputeBackendObserver,
  createKubernetesProxyContinuity,
  readInstalledProxyTemplate,
} from './proxy-continuity-kubernetes.mjs';
import { readStagingDataProvenance } from './staging-data-provenance.mjs';
import { waitForGkeFrontendAvailability } from './ha-gke-availability.mjs';
import { stagingAccessToken } from './reusable-staging-cloud.mjs';
import { stagingHostname } from './reusable-staging-state.mjs';
import {
  getStudioServerReleaseManifestDigest,
  assertReleaseManifestMatchesCurrentChart,
} from './studio-server-release-manifest.mjs';
import { releaseOperationJournalName } from './release-operation-journal.mjs';
import { objectDigest } from './guarded-kubernetes-patch.mjs';
import { assertStagingBootstrapOrigin } from './staging-bootstrap-origin.mjs';

const root = process.env.RIVET_QUALIFICATION_SOURCE_ROOT ?? fileURLToPath(new URL('../../../../', import.meta.url));
const digest = (manifest) =>
  getStudioServerReleaseManifestDigest(manifest, { requirePromoted: manifest.state === 'promoted' });
const readRoutes =
  /^(?:\/api\/config|\/api\/workflows\/tree|\/api\/workflows\/projects\/web-apps(?:\?relativePath=[^\r\n#]*)?)$/;
const writeRoutes = new Set([
  '/api/workflows/projects/unpublish',
  '/api/workflows/projects/web-apps/unpublish',
  '/api/workflows/namespace/mutate',
]);

/** Cleanup-only access to the original installation. It has no run, seed,
 * browser, install or candidate-upgrade operation and never loads actor classes. */
export class RetainedStagingRecoveryContext {
  constructor(state, owner, { directory, remaining, wait } = {}) {
    assert.equal(typeof remaining, 'function');
    this.state = state;
    this.operation = state.operation;
    this.settings = state.settings;
    this.cleanupOwner = owner;
    this.recoveryRemaining = remaining;
    this.wait = wait;
    this.directory = directory;
    this.config = {
      context: this.settings.context,
      namespace: this.operation.retainedApplication.namespace,
      release: 'rivet-qualification',
      baseUrl: `https://${stagingHostname(this.settings, this.operation)}`,
      artifactsDir: directory,
      images: this.operation.candidate.images,
      deploymentTimeoutSeconds: Math.max(1, Math.ceil(remaining() / 1000)),
    };
    this.journalName = releaseOperationJournalName(this.config.release);
    this.helmBin = 'helm';
    this.kubectlBin = 'kubectl';
    this.accessToken = (timeoutMs = 10000, signal = managedGateSignal()) =>
      stagingAccessToken(fetch, {
        timeoutMs: Math.min(timeoutMs, remaining()),
        signal,
      });
    this.observeProxyBackend = createComputeBackendObserver(
      { gcpProject: this.settings.projectId, gcpRegion: this.settings.region },
      { accessToken: this.accessToken, minimumRequestSeconds: 0 },
    );
    this.createProxyContinuity = (args) =>
      createKubernetesProxyContinuity({
        ...args,
        observeBackend: createComputeBackendObserver(args.config.network, { accessToken: this.accessToken }),
        readInstalledTemplate: (remainingMs) =>
          readInstalledProxyTemplate(
            this.helmBin,
            this.config.context,
            this.config.namespace,
            this.config.release,
            args.config.proxyName,
            Math.min(remainingMs, remaining()),
            this.retainedCommandOptions,
          ),
      });
    this.readStagingDataProvenance = readStagingDataProvenance;
  }
  async initialize() {
    await this.assertProofContext();
    await fs.mkdir(this.directory, { recursive: true, mode: 0o700 });
    this.kubeconfig = path.join(this.directory, 'kubeconfig.json');
    const [token, ca] = await Promise.all([
      fs.readFile('/var/run/secrets/kubernetes.io/serviceaccount/token', 'utf8'),
      fs.readFile('/var/run/secrets/kubernetes.io/serviceaccount/ca.crt'),
    ]);
    await fs.writeFile(
      this.kubeconfig,
      JSON.stringify({
        apiVersion: 'v1',
        kind: 'Config',
        clusters: [
          {
            name: 'staging',
            cluster: {
              server: this.settings.inClusterServer ?? this.settings.clusterServer,
              'certificate-authority-data': ca.toString('base64'),
            },
          },
        ],
        users: [{ name: 'cleanup', user: { token: token.trim() } }],
        contexts: [{ name: this.config.context, context: { cluster: 'staging', user: 'cleanup' } }],
        'current-context': this.config.context,
      }),
      { mode: 0o600 },
    );
    return this;
  }
  get retainedCommandOptions() {
    return {
      capture: true,
      maxOutputBytes: 4 * 1024 * 1024,
      timeoutMs: this.recoveryRemaining(),
      signal: managedGateSignal(),
      env: { ...process.env, KUBECONFIG: this.kubeconfig, HOME: this.directory },
    };
  }
  async assertProofContext() {
    this.recoveryRemaining();
    await this.state.assertCleanupOwner(this.cleanupOwner);
    await this.state.application.owned();
    const ns = await this.state.namespace();
    assert.ok(ns && !ns.metadata.deletionTimestamp, 'Original retained namespace is unavailable');
    this.namespaceUid = ns.metadata.uid;
  }
  async kubectl(args, options = {}) {
    await this.assertProofContext();
    // Shared budget-restoration helpers may patch only under the same cleanup
    // owner. There is no exec/create/apply/rollout escape through this interface.
    const verb = args.find((part) =>
      ['get', 'patch', 'replace', 'create', 'apply', 'exec', 'delete', 'scale'].includes(part),
    );
    assert.ok(['get', 'patch'].includes(verb), 'Unsupported cleanup kubectl capability');
    return runManagedGateCommand(
      this.kubectlBin,
      ['--kubeconfig', this.kubeconfig, '--context', this.config.context, ...args],
      { ...options, ...this.retainedCommandOptions },
    );
  }
  kube(args, options) {
    return this.kubectl(['-n', this.config.namespace, ...args], options);
  }
  async pods() {
    return JSON.parse(
      (await this.kube(['get', 'pods', '-l', `app.kubernetes.io/instance=${this.config.release}`, '-o', 'json']))
        .stdout,
    ).items;
  }
  async readRetainedHelmRelease() {
    const release = await retainedStagingAccess.readRetainedHelmRelease.call(this);
    this.lastHelmRelease = release;
    return release;
  }
  async reconcileInstallation() {
    const release = await this.readRetainedHelmRelease();
    assert.equal(release.info?.status, 'deployed', 'Original Helm mutation remains uncertain');
    const record = (await this.state.read()).record;
    if (record.retainedApplication.bootstrap) assertStagingBootstrapOrigin(record);
    const predecessor = record.retainedApplication.predecessorManifest ?? this.operation.previous;
    const manifest = [predecessor, this.operation.candidate].find(
      (m) => digest(m) === release.config?.release?.production?.manifestDigest,
    );
    assert.ok(manifest, 'Installed manifest is neither the original predecessor nor candidate');
    const originalWrite = record.helmWrites?.at(-1);
    assert.ok(
      originalWrite &&
        originalWrite.manifestDigest === digest(manifest) &&
        originalWrite.valuesDigest === objectDigest(release.config),
      'Installed values do not reconcile the original Helm intent',
    );
    if (originalWrite.version !== undefined) assert.equal(release.version, originalWrite.version);
    await this.verifyRetainedInstallation(manifest);
    this.cleanupManifest = manifest;
    this.currentManifest = manifest;
    this.providerValues = release.config;
    return { manifest, version: release.version, valuesDigest: objectDigest(release.config) };
  }
  values() {
    assert.ok(this.providerValues, 'Original installed values have not been reconciled');
    return structuredClone(this.providerValues);
  }
  async resources() {
    const release = await this.readRetainedHelmRelease();
    await this.verifyRetainedInstallation(this.cleanupManifest);
    return parseAllDocuments(release.manifest)
      .map((document) => {
        assert.equal(document.errors.length, 0);
        return document.toJS();
      })
      .filter(Boolean);
  }
  async apply(values, name) {
    await this.assertProofContext();
    const record = (await this.state.read()).record;
    const intent = record.executionProfileTransitions?.idle;
    assert.ok(record.acceptedWorkSettled && record.phase === 'settled' && intent?.state === 'intent');
    assert.equal(name, 'retained-execution-idle.json', 'Only the admitted idle transition may write Helm');
    assert.equal(intent.valuesDigest, 'canonical-sha256:' + objectDigest(values));
    assert.equal(values.release.production.manifestDigest, digest(this.cleanupManifest));
    assertReleaseManifestMatchesCurrentChart(this.cleanupManifest, root, {
      requirePromoted: this.cleanupManifest.state === 'promoted',
    });
    const chartDirectory = path.join(root, 'deploy/studio-server/helm');
    return applyHaReleaseValues(this, values, name, {
      chartDirectory,
      overlay: path.join(chartDirectory, 'overlays/managed-release-gate.yaml'),
      allowInstall: false,
      beforeWrite: async () => {
        await this.assertProofContext();
        const current = await this.readRetainedHelmRelease();
        assert.equal(current.version, this.lastVerifiedHelmVersion, 'Helm revision changed before idle transition');
        assert.equal(
          objectDigest(current.config),
          this.lastVerifiedValuesDigest,
          'Helm values changed before idle transition',
        );
      },
    });
  }
  idleRetainedExecutionProfile() {
    return transitionRetainedExecutionProfile(this, { idle: true, manifest: this.cleanupManifest });
  }
  async loadWorkflowKey(options = {}) {
    assert.ok(!options.webAppSession, 'Recovery cannot create browser/application sessions');
    return loadRetainedWorkflowKey(this, options);
  }
  async requestWorkflow(base, route, options = {}) {
    await this.assertProofContext();
    assert.equal(base, this.config.baseUrl);
    const method = options.method ?? 'GET';
    assert.ok(
      method === 'GET' ? readRoutes.test(route) : method === 'POST' && writeRoutes.has(route),
      'Unsupported cleanup API capability',
    );
    if (method === 'POST') {
      const record = (await this.state.read()).record;
      const body = JSON.parse(options.body);
      const issued =
        (route === '/api/workflows/namespace/mutate' &&
          record.fixtureFolderDelete &&
          objectDigest(record.fixtureFolderDelete) === objectDigest(body)) ||
        Object.values(record.fixtureProjectWrites ?? {}).some(
          (intent) => intent.route === route && objectDigest(intent.body) === objectDigest(body),
        );
      assert.ok(issued, 'Cleanup API write has no exact original intent');
      if (route === '/api/workflows/namespace/mutate') assert.equal(body.command?.kind, 'delete');
    }
    assert.ok(this.secrets?.rivetKey);
    return requestManagedGateJson(base, route, {
      ...options,
      maxResponseBytes: 2 * 1024 * 1024,
      timeoutMs: Math.min(30000, this.recoveryRemaining()),
      signal: managedGateSignal(),
      redirect: 'error',
      headers: {
        ...options.headers,
        authorization: `Bearer ${this.secrets.rivetKey}`,
        ...(this.uiCookie ? { cookie: this.uiCookie } : {}),
      },
    });
  }
  async readyPublic() {
    // Recovery may resume without reconcileInstallation(). Use freshly verified
    // installed settings, never the generic regional/replicated defaults.
    this.providerValues = await this.verifyRetainedInstallation(this.cleanupManifest);
    await waitForGkeFrontendAvailability(this);
    await this.loadWorkflowKey({ waitForRoute: true });
    await this.wait('original public configuration', () => this.requestWorkflow(this.config.baseUrl, '/api/config'));
  }
  releaseStoreProtection(owner) {
    return releaseStagingStores(this.state, owner);
  }
  async artifact(name, contents) {
    assert.equal(path.basename(name), name);
    await fs.writeFile(path.join(this.directory, name), contents, { mode: 0o600 });
  }
  close() {
    return waitForManagedGateCommands();
  }
}

Object.assign(RetainedStagingRecoveryContext.prototype, {
  retainedSecrets: retainedStagingAccess.retainedSecrets,
  verifyRetainedInstallation: retainedStagingAccess.verifyRetainedInstallation,
  retainedExecutionPool: retainedStagingAccess.retainedExecutionPool,
  waitRetainedExecutionProfile: retainedStagingAccess.waitRetainedExecutionProfile,
  verifyProtectedProxyAvailability: retainedStagingAccess.verifyProtectedProxyAvailability,
});
