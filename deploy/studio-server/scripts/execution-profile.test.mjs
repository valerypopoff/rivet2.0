import test from 'node:test';
import assert from 'node:assert/strict';
import { executionProfile, applyExecutionProfile, assertExecutionProfile } from './lib/execution-profile.mjs';
import {
  transitionRetainedExecutionProfile,
  inspectRetainedIdleTransition,
} from './lib/retained-execution-profile.mjs';
import { qualificationHash } from './lib/runtime-qualification-execution.mjs';
import { qualificationConfigurationDigest } from './lib/release-qualification-policy.mjs';
import {
  autoscalerPolicy,
  autoscalerPolicyDigest,
  autoscalerPolicyFromConfig,
  reconcileExecutionAutoscaling,
} from './lib/execution-autoscaler.mjs';
import { reserveRetainedPreparation } from './lib/retained-preparation-reservation.mjs';
import { releaseOperationJournalName } from './lib/release-operation-journal.mjs';
import { ReusableProviderGate } from './qualification/provider-gate.mjs';
import { objectDigest } from './lib/guarded-kubernetes-patch.mjs';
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

function fixture({
  replicas = 3,
  idleMinimum = replicas === 1 ? 1 : 2,
  lostAck,
  changed = false,
  losePatch = 1,
  journalFailure,
} = {}) {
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
  if (idleMinimum === 1) {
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
    policy: { ...policy, minReplicas: values.autoscaling.execution.minReplicas },
    ...(idleMinimum === 1 ? { stagingSingleExecution: true } : {}),
    maxSurgeReplicas: 7,
    image: `${values.images.api.repository}@${values.images.api.digest}`,
    manifestDigest: values.release.production.manifestDigest,
  };
  delete config.policy.maxSurgeReplicas;
  const owners = {
    configmap: {
      apiVersion: 'v1',
      kind: 'ConfigMap',
      metadata: {
        name: releaseOperationJournalName(config.release),
        namespace: config.namespace,
        uid: 'journal',
        resourceVersion: '1',
      },
      data: {
        record: JSON.stringify({
          autoscalingProtocol: 1,
          phase: 'complete',
          release: config.release,
          namespace: config.namespace,
          manifestDigest: config.manifestDigest,
          policyDigest: autoscalerPolicyDigest(autoscalerPolicyFromConfig(config)),
          token: 'autoscaler',
          runner: 'autoscaler',
          leaseExpiresAt: 0,
          lastSampleAt: Date.now(),
        }),
      },
    },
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
  const journalWrites = [];
  const controllerWaits = [];
  const gate = {
    config: { namespace: config.namespace, release: config.release, deploymentTimeoutSeconds: 180 },
    operation: {
      operationId: 'prepare-operation',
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
    kube: async (args, options) => {
      if (args[0] === 'rollout') {
        assert.equal(args[2], 'deployment/autoscaler');
        assert.match(args[3], /^--timeout=\d+s$/);
        assert.equal(JSON.parse(owners.configmap.data.record).phase, 'preflight');
        controllerWaits.push(args);
        return {};
      }
      if (args[0] === 'replace') {
        const target = JSON.parse(options.input);
        assert.equal(target.metadata.uid, owners.configmap.metadata.uid);
        assert.equal(target.metadata.resourceVersion, owners.configmap.metadata.resourceVersion);
        journalWrites.push(target);
        if (journalFailure !== `uncommitted-${journalWrites.length}`) {
          target.metadata.resourceVersion = String(Number(target.metadata.resourceVersion) + 1);
          owners.configmap = target;
        }
        if (journalFailure?.endsWith(`-${journalWrites.length}`)) throw Error('Journal acknowledgement lost');
        return { stdout: JSON.stringify(target) };
      }
      const object = owners[args[1]];
      if (args[0] === 'get') return { stdout: JSON.stringify(object) };
      assert.equal(args[0], 'patch');
      assert.equal(JSON.parse(owners.configmap.data.record).phase, 'preflight');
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
    waitRetainedExecutionProfile: async ({ idle, minimum, profile, exactMinimum }) => {
      assert.deepEqual(profile, staging);
      assert.equal(minimum, idle ? values.autoscaling.execution.minReplicas : 2);
      assert.equal(exactMinimum, undefined, 'Healthy surplus workers do not delay preparation');
    },
  };
  return {
    gate,
    record,
    writes,
    patches,
    owners,
    journalWrites,
    controllerWaits,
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

function bootstrapFixture(options) {
  const f = fixture(options);
  f.values().ha.rolloutResourceVersions = {};
  f.record.operation = f.gate.operation;
  f.record.namespaceUid = 'original-namespace';
  f.record.retainedApplication = { bootstrap: true };
  f.record.bootstrapOrigin = {
    protocol: 1,
    operationId: f.gate.operation.operationId,
    namespaceUid: f.record.namespaceUid,
    registryUid: 'operation-registry',
    observedAt: new Date().toISOString(),
    stores: ['release-gate-postgres', 'release-gate-minio'].map((name) => ({
      name,
      empty: true,
      claimUid: name + '-claim',
      volumeUid: name + '-volume',
      deploymentUid: name + '-deployment',
      podUid: name + '-pod',
      containerId: name + '-container',
    })),
  };
  f.record.helmWrites = [
    {
      state: 'intent',
      valuesDigest: objectDigest(f.values()),
      manifestDigest: f.values().release.production.manifestDigest,
    },
  ];
  f.gate.lastVerifiedHelmVersion = 1;
  f.gate.state.read = async () => ({
    object: { metadata: { uid: 'operation-registry' } },
    record: structuredClone(f.record),
  });
  return f;
}

function inheritedInitialInstallFixture(options) {
  const f = bootstrapFixture(options);
  f.record.retainedApplication = { bootstrap: false, uid: 'application' };
  f.record.creationNonce = 'application-nonce';
  delete f.record.bootstrapOrigin;
  delete f.record.helmWrites;
  f.record.cleanupOwner = { kind: 'maintenance-journal', uid: 'maintenance' };
  f.record.planDigest = 'a'.repeat(64);
  f.record.maintenanceKind = 'retained-staging-reuse-v1';
  f.record.scope = {
    namespaceUid: f.record.namespaceUid,
    applicationUid: 'application',
    applicationNonce: 'application-nonce',
    namespace: f.gate.config.namespace,
    release: f.gate.config.release,
    manifestDigest: f.values().release.production.manifestDigest,
  };
  const origin = { namespaceUid: f.record.namespaceUid, registryUid: 'bootstrap-registry', operationId: 'bootstrap' };
  const evidence = {
    origin,
    namespaceUid: origin.namespaceUid,
    applicationUid: 'application',
    applicationNonce: 'application-nonce',
    originalRecordHash: 'b'.repeat(64),
    snapshotHash: 'c'.repeat(64),
    ownershipHash: 'd'.repeat(64),
    planHash: f.record.planDigest,
    stores: ['release-gate-minio', 'release-gate-postgres'].map((name) => ({
      name,
      claimUid: name + '-claim',
      volumeUid: name + '-volume',
    })),
  };
  f.record.dataProvenanceOrigin = origin;
  f.record.dataProvenanceOriginProof = {
    protocol: 1,
    kind: 'reviewed-legacy-import',
    origin,
    applicationUid: evidence.applicationUid,
    applicationNonce: evidence.applicationNonce,
    evidence,
    evidenceHash: qualificationHash(evidence),
  };
  f.gate.state.read = async () => ({ object: { metadata: { uid: 'maintenance' } }, record: structuredClone(f.record) });
  return f;
}

test('inherited initial install uses the normal budget under its reviewed maintenance journal', async () => {
  const f = inheritedInitialInstallFixture();
  await transitionRetainedExecutionProfile(f.gate, { idle: true });
  assert.equal(f.writes.length, 1);
  assert.equal(f.writes[0].ha.rolloutResourceVersions['restored-pdb/backend'], '23');
  assert.equal(f.record.retainedApplication.bootstrap, false);
  assert.equal(f.record.bootstrapOrigin, undefined);
  assert.equal(f.record.executionProfileTransitions.idle.state, 'settled');
});

test('inherited idle admission is read-only and rejects missing authority, upgraded or guarded installations', async () => {
  const positive = inheritedInitialInstallFixture();
  await inspectRetainedIdleTransition(positive.gate);
  assert.equal(positive.writes.length, 0);
  assert.equal(positive.record.executionProfileTransitions, undefined);
  for (const [label, change] of [
    ['journal kind', (f) => delete f.record.maintenanceKind],
    ['journal UID', (f) => (f.record.cleanupOwner.uid = 'foreign')],
    ['scope namespace UID', (f) => (f.record.scope.namespaceUid = 'foreign')],
    ['scope application UID', (f) => (f.record.scope.applicationUid = 'foreign')],
    ['scope application nonce', (f) => (f.record.scope.applicationNonce = 'foreign')],
    ['plan hash', (f) => (f.record.planDigest = 'e'.repeat(64))],
    ['manifest', (f) => (f.record.scope.manifestDigest = 'foreign')],
    ['namespace', (f) => (f.record.scope.namespace = 'foreign')],
    ['release', (f) => (f.record.scope.release = 'foreign')],
    ['origin', (f) => delete f.record.dataProvenanceOriginProof],
    ['origin namespace', (f) => (f.record.namespaceUid = 'foreign')],
    ['application nonce', (f) => (f.record.creationNonce = 'foreign')],
    ['later revision', (f) => (f.gate.lastVerifiedHelmVersion = 2)],
    ['partial guards', (f) => (f.values().ha.rolloutResourceVersions['pdb-uid/backend'] = 'original-budget')],
    ['array guards', (f) => (f.values().ha.rolloutResourceVersions = [])],
    ['null guards', (f) => (f.values().ha.rolloutResourceVersions = null)],
    ['held budget', (f) => (f.owners.pdb.spec.maxUnavailable = 0)],
    ['marker', (f) => (f.owners.pdb.metadata.annotations['rivet.io/backend-upgrade'] = 'foreign')],
    ['PDB selector', (f) => (f.owners.pdb.spec.selector.matchLabels.component = 'foreign')],
    ['PDB release', (f) => (f.owners.pdb.metadata.annotations['meta.helm.sh/release-name'] = 'foreign')],
  ]) {
    const f = inheritedInitialInstallFixture();
    change(f);
    await assert.rejects(inspectRetainedIdleTransition(f.gate), undefined, label);
    await assert.rejects(transitionRetainedExecutionProfile(f.gate, { idle: true }), undefined, label);
    assert.equal(f.writes.length, 0, label);
    assert.equal(f.record.executionProfileTransitions, undefined, label);
  }
});

test('inherited idle observation reconciles a committed write and never replays an unknown write', async () => {
  for (const lostAck of ['committed', 'uncommitted']) {
    const f = inheritedInitialInstallFixture({ lostAck });
    await assert.rejects(transitionRetainedExecutionProfile(f.gate, { idle: true }), /acknowledgement lost/);
    if (lostAck === 'committed') {
      await inspectRetainedIdleTransition(f.gate);
      await transitionRetainedExecutionProfile(f.gate, { idle: true });
      assert.equal(f.record.executionProfileTransitions.idle.state, 'settled');
    } else await assert.rejects(inspectRetainedIdleTransition(f.gate), /do not replay/);
    assert.equal(f.writes.length, 1);
  }
});

test('a reconciled first bootstrap install observes its normal PDB before the existing idle transition', async () => {
  const f = bootstrapFixture();
  await transitionRetainedExecutionProfile(f.gate, { idle: true });
  assert.equal(f.writes.length, 1);
  assert.equal(f.writes[0].ha.rolloutResourceVersions['pdb-uid/backend'], 'original-budget');
  assert.equal(f.writes[0].ha.rolloutResourceVersions['restored-pdb/backend'], '23');
  assert.equal(f.record.executionProfileTransitions.idle.state, 'settled');
});

test('bootstrap budget observation refuses missing authority, changed values and partial or foreign guards', async () => {
  const variants = [
    ['missing origin', (f) => delete f.record.bootstrapOrigin],
    ['foreign namespace', (f) => (f.record.bootstrapOrigin.namespaceUid = 'foreign')],
    ['foreign registry', (f) => (f.record.bootstrapOrigin.registryUid = 'foreign')],
    ['incomplete stores', (f) => f.record.bootstrapOrigin.stores.pop()],
    ['later Helm revision', (f) => (f.gate.lastVerifiedHelmVersion = 2)],
    ['later acknowledged revision', (f) => (f.record.helmWrites[0].version = 2)],
    ['changed values', (f) => (f.record.helmWrites[0].valuesDigest = 'foreign')],
    ['changed manifest', (f) => (f.record.helmWrites[0].manifestDigest = 'foreign')],
    ['multiple writes', (f) => f.record.helmWrites.push({ ...f.record.helmWrites[0] })],
    ['partial deployed guard', (f) => (f.values().ha.rolloutResourceVersions['pdb-uid/backend'] = 'original-budget')],
    ['protected budget', (f) => (f.owners.pdb.spec.maxUnavailable = 0)],
    ['foreign budget token', (f) => (f.owners.pdb.metadata.annotations['rivet.io/backend-upgrade'] = 'foreign')],
    ['foreign selector', (f) => (f.owners.pdb.spec.selector.matchLabels.component = 'foreign')],
    ['foreign release', (f) => (f.owners.pdb.metadata.annotations['meta.helm.sh/release-name'] = 'foreign')],
  ];
  for (const [label, change] of variants) {
    const f = bootstrapFixture();
    change(f);
    await assert.rejects(transitionRetainedExecutionProfile(f.gate, { idle: true }), undefined, label);
    assert.equal(f.writes.length, 0, label);
    assert.equal(f.record.executionProfileTransitions?.idle, undefined, label);
  }
});

test('bootstrap idle write acknowledgement is reconciled without a second write', async () => {
  for (const lostAck of ['committed', 'uncommitted']) {
    const f = bootstrapFixture({ lostAck });
    await assert.rejects(transitionRetainedExecutionProfile(f.gate, { idle: true }), /acknowledgement lost/);
    if (lostAck === 'committed') {
      await transitionRetainedExecutionProfile(f.gate, { idle: true });
      assert.equal(f.record.executionProfileTransitions.idle.state, 'settled');
    } else await assert.rejects(transitionRetainedExecutionProfile(f.gate, { idle: true }), /do not replay/);
    assert.equal(f.writes.length, 1);
  }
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

test('preparation reserves healthy surplus capacity and waits for the new controller before releasing it', async () => {
  const f = fixture({ replicas: 3, idleMinimum: 1 });
  const kube = f.gate.kube;
  f.gate.kube = async (args, options) => {
    if (args[0] === 'rollout') {
      // Both the old and new controller must respect the shared reservation.
      await assert.rejects(
        reconcileExecutionAutoscaling({
          io: {
            readJournal: async () => ({
              ...JSON.parse(f.owners.configmap.data.record),
              resourceVersion: f.owners.configmap.metadata.resourceVersion,
            }),
          },
          release: f.gate.config.release,
          namespace: f.gate.config.namespace,
          manifestDigest: f.values().release.production.manifestDigest,
          policy: { ...f.gate.operation.policy, minReplicas: 1 },
          runner: 'old-controller',
        }),
        /ha operation owns/,
      );
    }
    return kube(args, options);
  };
  await transitionRetainedExecutionProfile(f.gate, { idle: false });
  assert.equal(f.owners.statefulset.spec.replicas, 3);
  assert.equal(f.patches.length, 1, 'Only the controller policy changes; no shrink then growth');
  assert.equal(f.controllerWaits.length, 1);
  assert.equal(f.journalWrites.length, 2);
  const released = JSON.parse(f.owners.configmap.data.record);
  assert.equal(released.autoscalingProtocol, 1);
  assert.equal(released.phase, 'complete');
  assert.equal(released.policyDigest, autoscalerPolicyDigest(f.gate.operation.policy));
  assert.equal(released.lastSampleAt, null, 'The new controller must supply a fresh observation');
  await transitionRetainedExecutionProfile(f.gate, { idle: false });
  assert.equal(f.journalWrites.length, 2, 'Settled preparation is observed without replay');
  assert.equal(f.patches.length, 1);
});

test('preparation never takes ownership of unfinished retirement or malformed completed work', async () => {
  for (const changes of [{ phase: 'withdrawing' }, { scale: { to: 1 } }]) {
    const f = fixture({ replicas: 3, idleMinimum: 1 });
    f.owners.configmap.data.record = JSON.stringify({ ...JSON.parse(f.owners.configmap.data.record), ...changes });
    await assert.rejects(
      transitionRetainedExecutionProfile(f.gate, { idle: false }),
      /owns this release|unfinished work/,
    );
    assert.equal(f.journalWrites.length, 0);
    assert.equal(f.patches.length, 0);
  }
});

test('lost preparation claim and release acknowledgements are observed without another write', async () => {
  for (const index of [1, 2])
    for (const committed of [false, true]) {
      const f = fixture({ replicas: 1, journalFailure: `${committed ? 'committed' : 'uncommitted'}-${index}` });
      await assert.rejects(transitionRetainedExecutionProfile(f.gate, { idle: false }), /Journal acknowledgement lost/);
      if (committed) {
        await transitionRetainedExecutionProfile(f.gate, { idle: false });
        assert.equal(f.record.executionProfileTransitions.prepare.state, 'settled');
        assert.equal(f.journalWrites.length, 2);
      } else {
        await assert.rejects(
          transitionRetainedExecutionProfile(f.gate, { idle: false }),
          /ownership changed|cannot be replayed/,
        );
        assert.equal(f.journalWrites.length, index);
      }
      assert.equal(f.patches.length, index === 1 && !committed ? 0 : 2);
    }
});

test('controller readiness failure preserves the reservation and the original bounded timeout', async () => {
  const f = fixture({ replicas: 1 });
  const kube = f.gate.kube;
  f.gate.kube = async (args, options) => {
    if (args[0] === 'rollout') {
      const seconds = Number(args[3].match(/^--timeout=(\d+)s$/)?.[1]);
      assert.ok(seconds > 0 && seconds <= f.gate.config.deploymentTimeoutSeconds);
      throw Error('Controller readiness deadline');
    }
    return kube(args, options);
  };
  await assert.rejects(transitionRetainedExecutionProfile(f.gate, { idle: false }), /Controller readiness deadline/);
  assert.equal(f.journalWrites.length, 1);
  assert.equal(JSON.parse(f.owners.configmap.data.record).phase, 'preflight');
  assert.equal(f.record.executionProfileTransitions.prepare.state, 'intent');
});

test('preparation refuses expired reservations, changed ownership and cancelled proof context', async () => {
  for (const change of [
    (f) => {
      f.owners.configmap.metadata.uid = 'replacement';
    },
    (f) => {
      const r = JSON.parse(f.owners.configmap.data.record);
      r.token = 'foreign';
      f.owners.configmap.data.record = JSON.stringify(r);
    },
    (f) => {
      const r = JSON.parse(f.owners.configmap.data.record);
      r.leaseExpiresAt = 0;
      f.owners.configmap.data.record = JSON.stringify(r);
    },
    (f) => {
      f.gate.assertProofContext = async () => {
        throw Error('Operation cancelled');
      };
    },
  ]) {
    const f = fixture({ replicas: 1 });
    f.record.executionProfileTransitions = { prepare: {} };
    const reservation = await reserveRetainedPreparation(f.gate, {
      manifestDigest: f.values().release.production.manifestDigest,
      idlePolicyDigest: JSON.parse(f.owners.configmap.data.record).policyDigest,
      policyDigest: autoscalerPolicyDigest(f.gate.operation.policy),
    });
    change(f);
    await assert.rejects(reservation.guard);
    await assert.rejects(reservation.release);
    assert.equal(f.journalWrites.length, 1);
    assert.equal(f.patches.length, 0);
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

for (const native of [false, true])
  test(
    'acknowledged preservation keeps its original ' +
      (native ? 'native' : 'imported') +
      ' origin during idle restoration',
    async () => {
      const f = inheritedInitialInstallFixture();
      if (native) {
        f.record.dataProvenanceOriginProof = {
          protocol: 1,
          kind: 'native-bootstrap',
          origin: f.record.dataProvenanceOrigin,
          applicationUid: 'application',
          applicationNonce: 'application-nonce',
          native: {
            ...bootstrapFixture().record.bootstrapOrigin,
            namespaceUid: f.record.namespaceUid,
            registryUid: f.record.dataProvenanceOrigin.registryUid,
            operationId: f.record.dataProvenanceOrigin.operationId,
          },
        };
      }
      if (native)
        f.record.dataProvenanceOriginProof.evidenceHash = qualificationHash(f.record.dataProvenanceOriginProof.native);
      const origin = structuredClone(f.record.dataProvenanceOriginProof);
      f.record.preservation = { originProof: structuredClone(origin) };
      f.record.planDigest = 'f'.repeat(64); // Current maintenance is not the historical import.
      await inspectRetainedIdleTransition(f.gate);
      await transitionRetainedExecutionProfile(f.gate, { idle: true });
      assert.equal(f.writes.length, 1);
      assert.deepEqual(f.record.dataProvenanceOriginProof, origin);
      assert.equal(f.record.executionProfileTransitions.idle.state, 'settled');
    },
  );
