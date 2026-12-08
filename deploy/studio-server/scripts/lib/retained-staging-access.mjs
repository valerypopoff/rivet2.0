import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';
import { runManagedGateCommand as run, managedGateSignal } from './managed-gate-command.mjs';
import { getStudioServerReleaseManifestDigest } from './studio-server-release-manifest.mjs';
import { objectDigest } from './guarded-kubernetes-patch.mjs';
import { autoscalerPolicyFromConfig } from './execution-autoscaler.mjs';
import { pollManagedStagingReadiness, pollStagingReadiness } from './staging-readiness-poll.mjs';
import { assertExecutionProfile } from './execution-profile.mjs';
import { qualificationExecutionBaseline } from './ha-release-evidence.mjs';
import { continuityFromResources, continuityTimeoutMs } from './request-continuity.mjs';
const role = (r) => r.metadata?.labels?.['app.kubernetes.io/component'];
const ready = (p) =>
  !p.metadata?.deletionTimestamp && p.status?.conditions?.some((c) => c.type === 'Ready' && c.status === 'True');
const imageDigest = (manifest) =>
  getStudioServerReleaseManifestDigest(manifest, { requirePromoted: manifest.state === 'promoted' });

export async function loadRetainedWorkflowKey(gate, { waitForRoute = false } = {}) {
  const secret = JSON.parse((await gate.kube(['get', 'secret', 'rivet-release-gate-auth', '-o', 'json'])).stdout);
  const rivetKey = Buffer.from(secret.data.RIVET_KEY, 'base64').toString('utf8');
  const signIn = async () => {
    const remaining = gate.recoveryRemaining?.() ?? 15000;
    const timeout = AbortSignal.timeout(Math.min(15000, remaining));
    const owner = managedGateSignal();
    const response = await fetch(`${gate.config.baseUrl}/__rivet_auth`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ key: rivetKey }),
      redirect: 'manual',
      signal: owner ? AbortSignal.any([owner, timeout]) : timeout,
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
  gate.uiCookie = waitForRoute
    ? await pollStagingReadiness(signIn, {
        timeoutMs: Math.min(60000, gate.recoveryRemaining?.() ?? 60000),
        intervalMs: 1000,
        timeoutMessage: 'Staging observation timed out: public staging sign-in',
        signal: managedGateSignal(),
      })
    : await signIn();
  gate.secrets = { rivetKey };
}
// Shared read/verification functions. The recovery context does not inherit
// the actor's workflow execution, browser, seeding or upgrade implementation.
export const retainedStagingAccess = {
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
        assert.ok(
          !this.recoveryRemaining,
          'Registry credential rotation requires reviewed preparation before recovery',
        );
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
  },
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
    this.lastVerifiedHelmVersion = release.version;
    this.lastVerifiedValuesDigest = objectDigest(values);
    return values;
  },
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
          { capture: true, ...this.retainedCommandOptions },
        )
      ).stdout,
    );
  },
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
  },
  async waitRetainedExecutionProfile({
    uid,
    name,
    idle,
    minimum,
    policyDigest,
    profile,
    after,
    manifest = this.cleanupManifest ?? (idle ? this.operation.candidate : this.currentManifest),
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
  },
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
  },
};
