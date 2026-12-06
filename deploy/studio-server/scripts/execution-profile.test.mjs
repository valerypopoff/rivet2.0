import test from 'node:test';
import assert from 'node:assert/strict';
import { executionProfile, applyExecutionProfile, assertExecutionProfile } from './lib/execution-profile.mjs';
import { transitionRetainedExecutionProfile } from './lib/retained-execution-profile.mjs';
import { qualificationHash } from './lib/runtime-qualification-execution.mjs';
import { qualificationConfigurationDigest } from './lib/release-qualification-policy.mjs';
import { autoscalerPolicy, autoscalerPolicyFromConfig } from './lib/execution-autoscaler.mjs';
import { ReusableProviderGate } from './qualification/provider-gate.mjs';
import {
  createStudioServerReleaseManifest,
  getStudioServerReleaseManifestDigest,
} from './lib/studio-server-release-manifest.mjs';
import { fileURLToPath } from 'node:url';

const production = { minReplicas: 2, maxActiveRunsPerPod: 32, requests: { cpu: '2', memory: '4Gi' } };
const staging = { minReplicas: 1, maxActiveRunsPerPod: 4, requests: { cpu: '500m', memory: '1Gi' } };

test('profiles change only execution requests and admission, preserving limits and other workloads', () => {
  assert.deepEqual(executionProfile(production), production);
  assert.deepEqual(executionProfile(staging, { staging: true }), staging);
  for (const invalid of [
    staging,
    { ...production, minReplicas: 3 },
    { ...production, maxActiveRunsPerPod: '32' },
    { ...production, maxActiveRunsPerPod: 10001 },
    { ...production, requests: { cpu: '2', memory: '0Gi' } },
    { ...production, requests: { cpu: 'NaN', memory: '4Gi' } },
    { ...production, limits: {} },
  ])
    assert.throws(() => executionProfile(invalid));
  const original = {
    resources: {
      execution: {
        requests: { ...staging.requests, 'ephemeral-storage': '1Gi' },
        limits: { 'ephemeral-storage': '1Gi' },
      },
      web: { requests: { cpu: '50m' } },
    },
    publishedExecutionAdmission: { mode: 'enforce', maxActiveRunsPerPod: 4, retryAfterSeconds: 1 },
  };
  const values = applyExecutionProfile(original, production);
  assertExecutionProfile(values, production);
  assert.deepEqual(values.resources.execution.limits, original.resources.execution.limits);
  assert.equal(values.resources.execution.requests['ephemeral-storage'], '1Gi');
  assert.deepEqual(values.resources.web, original.resources.web);
  assert.equal(values.publishedExecutionAdmission.retryAfterSeconds, 1);
  assertExecutionProfile(original, staging);
  assert.throws(() => assertExecutionProfile(values, staging));
});

test('qualification binds both production and staging profiles without changing legacy digests', () => {
  const installed = {
    controlPlaneMode: 'singleton',
    qualificationValues: { resources: {}, lifecycle: {}, postgres: {} },
  };
  const digest = (...args) => qualificationConfigurationDigest(installed, { minReplicas: 2 }, ...args);
  assert.equal(digest(), digest(undefined, undefined, undefined));
  assert.notEqual(digest(), digest(undefined, undefined, staging));
  assert.notEqual(
    digest(undefined, undefined, staging),
    digest(undefined, undefined, { ...staging, maxActiveRunsPerPod: 8 }),
  );
  const previous = digest(undefined, undefined, staging);
  installed.qualificationValues = {
    ...installed.qualificationValues,
    ...applyExecutionProfile(
      {
        resources: { execution: { requests: {} } },
        publishedExecutionAdmission: {},
      },
      production,
    ),
  };
  assert.notEqual(previous, digest(undefined, undefined, staging));
});

function fixture({ replicas = 3, lostAck, changed = false, losePatch = 1 } = {}) {
  let values = {
    images: { api: { repository: 'registry.test/api', digest: 'sha256:' + 'a'.repeat(64) } },
    release: { production: { manifestDigest: 'sha256:' + 'b'.repeat(64) } },
    resources: {
      execution: {
        requests: { ...staging.requests, 'ephemeral-storage': '1Gi' },
        limits: { 'ephemeral-storage': '1Gi' },
      },
    },
    publishedExecutionAdmission: { mode: 'enforce', maxActiveRunsPerPod: 4 },
    ha: {
      executionPools: { enabled: true, active: 'b', retiringReplicas: 0 },
      rolloutResourceVersions: { stale: 'old', 'pdb/backend': '17', 'pdb-uid/backend': 'original-budget' },
    },
    replicaCount: { execution: 3, proxy: 1 },
    autoscaling: { execution: { minReplicas: 2 }, executionController: { enabled: true }, proxy: { minReplicas: 1 } },
    workflowSchema: { migrationJob: { enabled: false } },
  };
  const record = {
    closed: true,
    phase: 'settled',
    acceptedWorkSettled: true,
    testPhases: { prepare: { state: 'intent' } },
  };
  if (replicas === 1) {
    values.ha.stagingSingleExecution = true;
    values.autoscaling.execution.minReplicas = 1;
  }
  const writes = [];
  const patches = [];
  const policy = autoscalerPolicy({ minReplicas: 2, maxReplicas: 7, maxSurgeReplicas: 7 });
  const config = {
    namespace: 'rivet-staging-persistent',
    release: 'rivet-qualification',
    workload: 'pool-b',
    policy: { ...policy, minReplicas: 1 },
    stagingSingleExecution: true,
    maxSurgeReplicas: 7,
    image: `${values.images.api.repository}@${values.images.api.digest}`,
    manifestDigest: values.release.production.manifestDigest,
  };
  delete config.policy.maxSurgeReplicas;
  const owners = {
    pdb: {
      apiVersion: 'policy/v1',
      kind: 'PodDisruptionBudget',
      metadata: {
        name: 'backend',
        namespace: config.namespace,
        uid: 'original-budget',
        resourceVersion: '23',
        annotations: {
          'meta.helm.sh/release-name': config.release,
          'meta.helm.sh/release-namespace': config.namespace,
        },
      },
      spec: { maxUnavailable: 1, selector: { matchLabels: { component: 'backend' } } },
    },
    deployment: {
      metadata: { uid: 'controller-uid', resourceVersion: '1' },
      spec: {
        template: {
          spec: {
            containers: [
              { name: 'autoscaler', env: [{ name: 'RIVET_AUTOSCALER_CONFIG', value: JSON.stringify(config) }] },
            ],
          },
        },
      },
    },
    statefulset: { metadata: { uid: 'pool-b', resourceVersion: '1' }, spec: { replicas } },
  };
  const gate = {
    config: { namespace: config.namespace, release: config.release },
    operation: {
      stagingExecutionProfile: staging,
      policy,
      candidate: {},
      qualification: { tier: 'focused' },
      executionPools: true,
    },
    state: { read: async () => ({ record: structuredClone(record) }), change: async (fn) => fn(record) },
    assertProofContext: async () => {},
    verifyRetainedInstallation: async () => structuredClone(values),
    retainedExecutionPool: async () => ({
      uid: changed ? 'foreign' : 'pool-b',
      name: 'pool-b',
      replicas,
      versions: { 'pool-b': 'fresh' },
      backend: { metadata: { name: 'backend' }, spec: { selector: { matchLabels: { component: 'backend' } } } },
      frontends: { proxy: 2 },
      controller: {
        name: 'autoscaler',
        uid: 'controller-uid',
        policy: autoscalerPolicyFromConfig(JSON.parse(owners.deployment.spec.template.spec.containers[0].env[0].value)),
      },
    }),
    kube: async (args) => {
      const object = owners[args[1]];
      if (args[0] === 'get') return { stdout: JSON.stringify(object) };
      assert.equal(args[0], 'patch');
      const patch = JSON.parse(args.at(-1));
      assert.equal(patch[0].value, object.metadata.uid);
      assert.equal(patch[1].value, object.metadata.resourceVersion);
      patches.push(args);
      if (lostAck !== 'uncommitted' || patches.length !== losePatch) {
        if (args[1] === 'deployment') object.spec.template.spec.containers[0].env[0].value = patch.at(-1).value;
        else {
          object.spec.replicas = patch.at(-1).value;
          replicas = object.spec.replicas;
        }
      }
      if (lostAck && patches.length === losePatch) throw Error('Patch acknowledgement lost');
      return {};
    },
    apply: async (target) => {
      writes.push(structuredClone(target));
      if (lostAck !== 'uncommitted') values = structuredClone(target);
      if (lostAck) throw Error('Helm acknowledgement lost');
    },
    waitRetainedExecutionProfile: async ({ idle, minimum, profile }) => {
      assert.deepEqual(profile, staging);
      assert.equal(minimum, idle ? 1 : 2);
      if (idle) replicas = minimum;
    },
  };
  return {
    gate,
    record,
    writes,
    patches,
    owners,
    values: () => values,
    changeOwner: () => {
      changed = true;
    },
  };
}

test('retained staging grows to three before testing, then lets the controller drain to one', async () => {
  const prepare = fixture({ replicas: 1 });
  await transitionRetainedExecutionProfile(prepare.gate, { idle: false });
  assert.equal(prepare.writes.length, 0, 'Preparation must not apply the candidate chart to predecessor workloads');
  assert.equal(prepare.owners.statefulset.spec.replicas, 3);
  const config = JSON.parse(prepare.owners.deployment.spec.template.spec.containers[0].env[0].value);
  assert.equal(config.stagingSingleExecution, undefined);
  assert.equal(config.policy.minReplicas, 2);
  assert.equal(prepare.record.executionProfileTransitions.prepare.state, 'settled');
  const idle = fixture();
  await transitionRetainedExecutionProfile(idle.gate, { idle: true });
  const target = idle.writes[0];
  assert.equal(target.replicaCount.execution, 3, 'Helm must not directly scale down accepted owners');
  assert.equal(target.replicaCount.proxy, 2, 'Retain live frontend capacity');
  assert.deepEqual(target.ha.rolloutResourceVersions, {
    'pool-b': 'fresh',
    'restored-pdb/backend': '23',
    'pdb-uid/backend': 'original-budget',
  });
  assert.equal(target.ha.executionPools.active, 'b');
  assert.equal(target.ha.stagingSingleExecution, true);
  assert.equal(target.autoscaling.execution.minReplicas, 1);
  assert.equal(idle.record.executionProfileTransitions.idle.state, 'settled');
});

test('idle cleanup refuses an unverified or still-protected backend budget before recording a write intent', async () => {
  for (const change of [
    (f) => delete f.values().ha.rolloutResourceVersions['pdb-uid/backend'],
    (f) => (f.owners.pdb.metadata.resourceVersion = f.values().ha.rolloutResourceVersions['pdb/backend']),
    (f) => (f.owners.pdb.metadata.uid = 'replacement'),
    (f) => delete f.owners.pdb.metadata.resourceVersion,
    (f) => (f.owners.pdb.spec.maxUnavailable = 0),
    (f) => (f.owners.pdb.metadata.annotations['rivet.io/backend-upgrade'] = 'another-roll'),
    (f) => (f.owners.pdb.spec.selector.matchLabels.component = 'other'),
  ]) {
    const f = fixture();
    change(f);
    await assert.rejects(transitionRetainedExecutionProfile(f.gate, { idle: true }), /budget/i);
    assert.equal(f.record.executionProfileTransitions?.idle, undefined);
    assert.equal(f.writes.length, 0);
  }
});

test('uncertain profile writes are read back without replay, and mismatches remain blocked', async () => {
  for (const lostAck of ['committed', 'uncommitted']) {
    const f = fixture({ lostAck });
    await assert.rejects(transitionRetainedExecutionProfile(f.gate, { idle: true }), /acknowledgement lost/);
    if (lostAck === 'committed') {
      await transitionRetainedExecutionProfile(f.gate, { idle: true });
      assert.equal(f.record.executionProfileTransitions.idle.state, 'settled');
    } else await assert.rejects(transitionRetainedExecutionProfile(f.gate, { idle: true }), /do not replay/);
    assert.equal(f.writes.length, 1);
  }
  const foreign = fixture({ lostAck: 'committed' });
  await assert.rejects(transitionRetainedExecutionProfile(foreign.gate, { idle: true }));
  foreign.changeOwner();
  await assert.rejects(transitionRetainedExecutionProfile(foreign.gate, { idle: true }), /owner was replaced/);
  assert.equal(foreign.writes.length, 1);
  const held = fixture({ lostAck: 'committed' });
  await assert.rejects(transitionRetainedExecutionProfile(held.gate, { idle: true }), /acknowledgement lost/);
  held.owners.pdb.spec.maxUnavailable = 0;
  await assert.rejects(transitionRetainedExecutionProfile(held.gate, { idle: true }), /restoration is unconfirmed/);
  assert.equal(held.writes.length, 1);
  assert.equal(held.record.executionProfileTransitions.idle.state, 'intent');
});

test('Helm can reorder a new idle intent; historical intents still require the original exact digest', async () => {
  for (const legacy of [false, true]) {
    const f = fixture({ lostAck: 'committed' });
    await assert.rejects(transitionRetainedExecutionProfile(f.gate, { idle: true }), /acknowledgement lost/);
    if (legacy) f.record.executionProfileTransitions.idle.valuesDigest = qualificationHash(f.values());
    f.gate.verifyRetainedInstallation = async () => Object.fromEntries(Object.entries(f.values()).reverse());
    if (legacy) {
      await assert.rejects(transitionRetainedExecutionProfile(f.gate, { idle: true }), /do not replay/);
      f.gate.verifyRetainedInstallation = async () => f.values();
    }
    await transitionRetainedExecutionProfile(f.gate, { idle: true });
    assert.equal(f.record.executionProfileTransitions.idle.state, 'settled');
    assert.equal(f.writes.length, 1);
  }
});

test('preparation observes an uncertain controller patch and never resubmits it', async () => {
  for (const lostAck of ['committed', 'uncommitted']) {
    const f = fixture({ replicas: 1, lostAck });
    await assert.rejects(transitionRetainedExecutionProfile(f.gate, { idle: false }), /Patch acknowledgement lost/);
    if (lostAck === 'committed') {
      await transitionRetainedExecutionProfile(f.gate, { idle: false });
      assert.equal(f.owners.statefulset.spec.replicas, 3);
      assert.equal(f.patches.filter((args) => args[1] === 'deployment').length, 1);
      assert.equal(f.record.executionProfileTransitions.prepare.state, 'settled');
    } else {
      await assert.rejects(transitionRetainedExecutionProfile(f.gate, { idle: false }), /do not replay/);
      assert.equal(f.patches.length, 1);
    }
    assert.equal(f.writes.length, 0);
  }
});

test('preparation observes an uncertain worker increase without issuing a second scale request', async () => {
  for (const lostAck of ['committed', 'uncommitted']) {
    const f = fixture({ replicas: 1, lostAck, losePatch: 2 });
    await assert.rejects(transitionRetainedExecutionProfile(f.gate, { idle: false }), /Patch acknowledgement lost/);
    if (lostAck === 'committed') {
      await transitionRetainedExecutionProfile(f.gate, { idle: false });
      assert.equal(f.record.executionProfileTransitions.prepare.state, 'settled');
    } else await assert.rejects(transitionRetainedExecutionProfile(f.gate, { idle: false }), /do not replay/);
    assert.equal(f.patches.length, 2);
    assert.equal(f.writes.length, 0);
  }
});

test('idle settlement requires drained work and rejects configuration drift', async () => {
  const policyDrift = fixture({ replicas: 1 });
  policyDrift.gate.operation.policy.maxReplicas = 8;
  await assert.rejects(transitionRetainedExecutionProfile(policyDrift.gate, { idle: false }), /policy changed/);
  assert.equal(policyDrift.patches.length, 0);
  const busy = fixture();
  busy.record.acceptedWorkSettled = false;
  await assert.rejects(transitionRetainedExecutionProfile(busy.gate, { idle: true }));
  assert.equal(busy.writes.length, 0);
  const drift = fixture();
  drift.gate.waitRetainedExecutionProfile = async () => {
    drift.values().publishedExecutionAdmission.maxActiveRunsPerPod = 8;
  };
  await assert.rejects(transitionRetainedExecutionProfile(drift.gate, { idle: true }), /changed during settlement/);
  assert.equal(drift.record.executionProfileTransitions.idle.state, 'acknowledged');
});

test('idle profile confirmation accepts normal stabilization capacity and verifies live owners and admission', async () => {
  const image = { repository: 'registry.test/api', digest: 'sha256:' + 'a'.repeat(64) };
  const manifest = createStudioServerReleaseManifest({
    rootDir: fileURLToPath(new URL('../../../', import.meta.url)),
    source: { repository: 'example/rivet', ref: 'refs/heads/main', sha: 'a'.repeat(40) },
    images: Object.fromEntries(['api', 'executor', 'web', 'proxy'].map((name) => [name, image])),
    candidateEvidence: { workflow: 'Build Images', runId: '123', runAttempt: 1 },
  });
  const gate = Object.create(ReusableProviderGate.prototype);
  gate.config = { namespace: 'rivet-staging-persistent', release: 'rivet-qualification', deploymentTimeoutSeconds: 1 };
  gate.operation = { candidate: manifest, policy: autoscalerPolicy({ maxReplicas: 7 }) };
  gate.assertProofContext = async () => {};
  const controller = {
    metadata: { uid: 'owner', generation: 1 },
    spec: { replicas: 3 },
    status: { observedGeneration: 1 },
  };
  const journal = {
    release: gate.config.release,
    namespace: gate.config.namespace,
    phase: 'complete',
    policyDigest: 'idle-policy',
    lastSampleAt: Date.now(),
    manifestDigest: getStudioServerReleaseManifestDigest(manifest),
  };
  gate.state = { api: { json: async () => ({ data: { record: JSON.stringify(journal) } }) } };
  gate.kube = async () => ({ stdout: JSON.stringify(controller) });
  const pods = Array.from({ length: 3 }, (_, index) => ({
    metadata: {
      uid: `pod-${index}`,
      labels: { 'app.kubernetes.io/component': 'execution' },
      ownerReferences: [{ controller: true, kind: 'StatefulSet', uid: 'owner' }],
    },
    spec: {
      containers: [
        {
          name: 'api',
          image: `${image.repository}@${image.digest}`,
          resources: { requests: staging.requests },
          env: [
            { name: 'RIVET_DEPLOYMENT_PUBLISHED_EXECUTION_ADMISSION_MODE', value: 'enforce' },
            { name: 'RIVET_DEPLOYMENT_PUBLISHED_EXECUTION_MAX_ACTIVE_RUNS', value: '4' },
          ],
        },
      ],
    },
    status: { conditions: [{ type: 'Ready', status: 'True' }] },
  }));
  gate.pods = async () => pods;
  const confirm = () =>
    gate.waitRetainedExecutionProfile({
      uid: 'owner',
      name: 'pool',
      idle: true,
      minimum: 1,
      policyDigest: journal.policyDigest,
      profile: staging,
      after: journal.lastSampleAt,
    });
  await confirm();
  pods[0].spec.containers[0].env[1].value = '32';
  await assert.rejects(confirm());
  pods[0].spec.containers[0].env[1].value = '4';
  controller.metadata.uid = 'foreign';
  await assert.rejects(confirm(), /controller changed/);
});

test('retained values are accepted only from a successfully deployed Helm revision', async () => {
  const manifest = createStudioServerReleaseManifest({
    rootDir: fileURLToPath(new URL('../../../', import.meta.url)),
    source: { repository: 'example/rivet', ref: 'refs/heads/main', sha: 'b'.repeat(40) },
    images: Object.fromEntries(
      ['api', 'executor', 'web', 'proxy'].map((name) => [
        name,
        { repository: `registry.test/${name}`, digest: 'sha256:' + 'c'.repeat(64) },
      ]),
    ),
    candidateEvidence: { workflow: 'Build Images', runId: '123', runAttempt: 1 },
  });
  const gate = Object.create(ReusableProviderGate.prototype);
  gate.config = { release: 'rivet-qualification', namespace: 'rivet-staging-persistent' };
  gate.assertProofContext = async () => {};
  const release = {
    name: gate.config.release,
    namespace: gate.config.namespace,
    version: 7,
    info: { status: 'deployed' },
    config: {
      images: manifest.images,
      release: { production: { manifestDigest: getStudioServerReleaseManifestDigest(manifest) } },
    },
  };
  gate.readRetainedHelmRelease = async () => structuredClone(release);
  assert.deepEqual(await gate.verifyRetainedInstallation(manifest), release.config);
  for (const status of ['pending-install', 'pending-upgrade', 'pending-rollback', 'failed']) {
    release.info.status = status;
    await assert.rejects(gate.verifyRetainedInstallation(manifest), /not successfully deployed/);
  }
  release.info.status = 'deployed';
  release.namespace = 'rivet';
  await assert.rejects(gate.verifyRetainedInstallation(manifest));
});
