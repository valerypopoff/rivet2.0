import { qualificationPhaseSummary } from './lib/qualification-phase-summary.mjs';
import assert from 'node:assert/strict';
// test-style: fixture-read: Execute the local driver fixture and inspect only generated receipts/call logs, never production implementation text.
import test from 'node:test';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  recoverRetainedQualification,
  inspectRetainedCleanupRecovery,
  beginRetainedCleanupRecovery,
} from './lib/retained-qualification-recovery.mjs';
import { fileURLToPath } from 'node:url';
import {
  createStudioServerReleaseManifest,
  createProductionHelmValues,
  promoteStudioServerReleaseManifest,
  getStudioServerReleaseManifestDigest,
  assertStudioServerReleaseManifest,
} from './lib/studio-server-release-manifest.mjs';
import {
  qualificationOperation,
  executeRuntimeQualification,
  qualificationHash,
  assertQualificationPreflight,
  assertProviderAutoscalingReport,
  assertOrdinaryProviderReport,
  assertActionsQualificationWindow,
} from './lib/runtime-qualification-execution.mjs';
import {
  verifyQualificationDriver,
  qualificationDriverEnvironment,
  qualificationDriver,
  providerPhaseProcess,
} from './lib/runtime-qualification-driver.mjs';
import {
  inspectQualificationInstallation,
  assertQualificationInstallationMatches,
  executionPoolCapacityProfile,
} from './lib/runtime-qualification-installation.mjs';
import { prepareRuntimeQualification } from './lib/runtime-qualification-publication.mjs';
import { planInstalledUpgrade } from './lib/installed-upgrade-plan.mjs';
import { autoscalerPolicyDigest } from './lib/execution-autoscaler.mjs';
import { qualificationConfigurationDigest } from './lib/release-qualification-policy.mjs';

import { HA_REQUIRED_CHECKS, HA_ORDINARY_RUNTIME_CHECKS } from './lib/ha-release-evidence.mjs';
import { overlapProfileDigest } from './lib/qualification-overlap-profile.mjs';
import { prepareQualificationReadinessPolicy } from './lib/runtime-qualification-readiness.mjs';
import { readDeploymentPolicy } from './lib/deployment-workflow.mjs';
import { deployQualifiedRelease } from './lib/deploy-qualified-release.mjs';
import { continuityProviderFacts, focusedContinuityProviderFacts } from './fixtures/continuity-provider-facts.mjs';
import { onlineEditorAdoptionEvidence } from './fixtures/online-editor-adoption-evidence.mjs';
import { assertContinuityUpgrade } from './lib/request-continuity.mjs';
const root = fileURLToPath(new URL('../../../', import.meta.url));
const sha = 'a'.repeat(40),
  repository = 'example/rivet';
const evidence = { workflow: 'Build Images', runId: '123', runAttempt: 1 };

test('reviewed execution surge qualifies a target budget while preserving the observed production snapshot', async () => {
  const f = fixture();
  const values = {
    ha: {
      enabled: true,
      controlPlane: { mode: 'singleton' },
      executionPools: { enabled: true, active: 'b', retiringReplicas: 0 },
    },
    availability: { gkeGatewayProfile: 'compact', topologySpread: { minDomains: 1 } },
    replicaCount: { backend: 1, web: 1, execution: 2, proxy: 1 },
    autoscaling: {
      execution: { enabled: false, minReplicas: 2, maxReplicas: 7, targetCPUUtilizationPercentage: 75 },
      executionController: { enabled: true },
      proxy: { enabled: true, minReplicas: 1, maxReplicas: 4 },
    },
    postgres: { maxConnections: 200, poolMaxPerApiPod: 10, reservedConnections: 30 },
    release: {
      production: {
        manifestDigest: f.operation.predecessorManifestDigest,
        database: { managedWorkflowSchemaVersion: f.operation.installed.schemaVersion },
      },
    },
    images: f.operation.previous.images,
  };
  const original = structuredClone(values),
    calls = [];
  const observe = (options = {}) =>
    inspectQualificationInstallation({
      context: 'fixture',
      namespace: 'prod',
      release: 'rivet',
      expectedNamespaceUid: 'production-ns',
      valuesText: 'reviewed-target-values',
      ...options,
      run: async (bin, args) => {
        calls.push(args);
        return {
          stdout: JSON.stringify(
            bin === 'kubectl'
              ? { metadata: { uid: args.includes('kube-system') ? 'cluster' : 'production-ns' } }
              : values,
          ),
        };
      },
    });
  const baseline = await observe();
  values.resources = {
    execution: {
      requests: { cpu: '500m', memory: '1Gi', 'ephemeral-storage': '1Gi' },
      limits: { 'ephemeral-storage': '1Gi' },
    },
  };
  values.publishedExecutionAdmission = { mode: 'enforce', maxActiveRunsPerPod: 4, retryAfterSeconds: 1 };
  const source = await observe();
  const executionProfile = { minReplicas: 2, maxActiveRunsPerPod: 32, requests: { cpu: '2', memory: '4Gi' } };
  const sized = await observe({ executionProfile });
  assert.deepEqual(sized.executionProfile, executionProfile);
  assert.equal(
    sized.settingsDigest,
    source.settingsDigest,
    'Target reservations do not rewrite the live-source identity',
  );
  assert.equal(sized.qualificationValues.resources.execution.requests.cpu, '2');
  assert.equal(sized.qualificationValues.resources.execution.requests.memory, '4Gi');
  assert.deepEqual(
    sized.qualificationValues.resources.execution.limits,
    source.qualificationValues.resources.execution.limits,
  );
  assert.equal(sized.qualificationValues.publishedExecutionAdmission.maxActiveRunsPerPod, 32);
  assert.throws(
    () => assertQualificationInstallationMatches({ ...sized, executionProfile: undefined }, sized),
    /execution profile/,
  );
  assert.throws(
    () => assertQualificationInstallationMatches({ ...sized, settingsDigest: 'changed' }, sized),
    /settingsDigest/,
  );
  delete values.resources;
  delete values.publishedExecutionAdmission;
  const target = await observe({ executionPoolCapacity: { maxSurgeReplicas: 7, maxConnections: 305 } });
  assert.equal(target.policy.maxReplicas, 7);
  assert.equal(target.policy.maxSurgeReplicas, 7);
  assert.equal(target.qualificationValues.postgres.maxConnections, 305);
  assert.equal(target.qualificationValues.ha.executionPools.maxSurgeReplicas, 7);
  assert.equal(target.policyDigest, baseline.policyDigest);
  assert.notEqual(
    qualificationConfigurationDigest(target, target.policy),
    qualificationConfigurationDigest(baseline, baseline.policy),
    'Temporary capacity remains bound to a fresh qualification configuration',
  );
  assert.equal(target.settingsDigest, baseline.settingsDigest);
  assert.deepEqual(values, original);
  assert.ok(calls.every((args) => args.includes('get') || args.includes('values')));
  assertQualificationInstallationMatches(target, target);
  assert.throws(
    () => assertQualificationInstallationMatches({ ...target, executionPoolCapacity: undefined }, target),
    /capacity target/,
  );
  assert.throws(
    () => assertQualificationInstallationMatches({ ...target, settingsDigest: 'changed' }, target),
    /Production settingsDigest changed/,
  );
  for (const profile of [
    { maxSurgeReplicas: 8, maxConnections: 305 },
    { maxSurgeReplicas: 7, maxConnections: 199 },
  ])
    await assert.rejects(observe({ executionPoolCapacity: profile }));
  for (const profile of [
    { maxSurgeReplicas: 0, maxConnections: 305 },
    { maxSurgeReplicas: '7', maxConnections: 305 },
    { maxSurgeReplicas: 7, maxConnections: 305, poolMaxPerApiPod: 1 },
  ])
    assert.throws(() => executionPoolCapacityProfile(profile));
});

test('fresh read-only checkout receives exact reviewed private policy without executing adapters', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'rivet-readiness-policy-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const bundle = path.join(directory, 'private');
  const checkout = path.join(directory, 'checkout');
  const packet = path.join(checkout, 'artifacts');
  await fs.mkdir(bundle);
  await fs.mkdir(packet, { recursive: true });
  const source = "throw Error('Adapter must not execute during materialization');\n";
  await fs.writeFile(path.join(bundle, 'adapter.mjs'), source);
  const identity = { context: 'production-context', namespace: 'rivet', release: 'rivet' };
  const policy = {
    formatVersion: 1,
    ...identity,
    namespaceUid: 'namespace-uid',
    ...Object.fromEntries(
      ['backup', 'acceptance'].map((name) => [
        name,
        {
          script: 'adapter.mjs',
          sha256: `sha256:${createHash('sha256').update(source).digest('hex')}`,
        },
      ]),
    ),
  };
  const policyFile = path.join(bundle, 'policy.json');
  await fs.writeFile(policyFile, JSON.stringify(policy));
  const prepare = () => prepareQualificationReadinessPolicy({ policyFile, root: checkout, packet, identity });
  const file = await prepare();
  const copied = await readDeploymentPolicy(file, checkout, identity);
  assert.equal(await fs.readFile(copied.scripts.backup, 'utf8'), source);
  assert.equal(await fs.readFile(copied.scripts.acceptance, 'utf8'), source);
  await assert.rejects(prepare(), { code: 'EEXIST' });
  assert.equal(await fs.readFile(path.join(bundle, 'adapter.mjs'), 'utf8'), source);
});

test('private readiness preparation rejects changed bytes, escaped scripts and installation confusion', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'rivet-readiness-policy-invalid-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const bundle = path.join(directory, 'private'),
    checkout = path.join(directory, 'checkout');
  await fs.mkdir(bundle);
  await fs.mkdir(checkout);
  await fs.writeFile(path.join(bundle, 'adapter.mjs'), 'changed');
  const entry = { script: 'adapter.mjs', sha256: `sha256:${'a'.repeat(64)}` };
  const identity = { context: 'production-context', namespace: 'rivet', release: 'rivet' };
  const policy = { formatVersion: 1, ...identity, namespaceUid: 'uid', backup: entry, acceptance: entry };
  const policyFile = path.join(bundle, 'policy.json');
  const prepare = () => prepareQualificationReadinessPolicy({ policyFile, root: checkout, packet: checkout, identity });
  await fs.writeFile(policyFile, JSON.stringify(policy));
  await assert.rejects(prepare(), /adapter changed/i);
  policy.backup = { ...entry, script: '../outside.mjs' };
  await fs.writeFile(policyFile, JSON.stringify(policy));
  await assert.rejects(prepare(), /inside the repository/);
  policy.release = 'other';
  await fs.writeFile(policyFile, JSON.stringify(policy));
  await assert.rejects(prepare(), /installation identity/);
  const verifiedEntry = { ...entry, sha256: `sha256:${createHash('sha256').update('changed').digest('hex')}` };
  Object.assign(policy, { release: identity.release, backup: verifiedEntry, acceptance: verifiedEntry });
  await fs.writeFile(policyFile, JSON.stringify(policy));
  await assert.rejects(
    prepareQualificationReadinessPolicy({ policyFile, root: checkout, packet: bundle, identity }),
    /packet escaped checkout/,
  );
  const link = path.join(directory, 'redirect');
  await fs.symlink(bundle, link, 'junction');
  await assert.rejects(
    prepareQualificationReadinessPolicy({
      policyFile: path.join(link, 'policy.json'),
      root: checkout,
      packet: checkout,
      identity,
    }),
    /directory cannot be redirected/,
  );
  assert.deepEqual(await fs.readdir(checkout), []);
});
function fixture(overlap = false) {
  const imageSet = (prefix) =>
    Object.fromEntries(
      ['api', 'executor', 'proxy', 'web'].map((k, i) => [
        k,
        { repository: `registry.test/${prefix}/${k}`, digest: `sha256:${String(i + 1).repeat(64)}` },
      ]),
    );
  const create = (source, images, predecessorRelease) =>
    createStudioServerReleaseManifest({
      rootDir: root,
      source: { repository, ref: 'refs/heads/main', sha: source },
      images,
      candidateEvidence: evidence,
      predecessorRelease,
    });
  const previous = promoteStudioServerReleaseManifest(create('b'.repeat(40), imageSet('old')), {
    promotionEvidence: evidence,
  });
  const candidate = create(sha, imageSet('new'), previous);
  const ha = {
    protocol: 3,
    mode: 'bootstrap',
    candidateSourceSha: sha,
    candidateImages: candidate.images,
    chartDigest: candidate.chart.contentDigest,
    failedRequests: 0,
    requestSamples: 100,
    checks: [...HA_REQUIRED_CHECKS],
    browserContract: { protocol: 2, baseline: { sourceSha: sha, image: candidate.images.web } },
  };
  const promoted = promoteStudioServerReleaseManifest(
    { ...candidate, evidence: { ...candidate.evidence, ha } },
    { promotionEvidence: evidence },
  );
  const t = Date.now() - 120_000,
    iso = (n) => new Date(t + n).toISOString();
  const policy = {
    minReplicas: 2,
    maxReplicas: 4,
    targetSlotsPercent: 60,
    targetCpuPercent: 75,
    stabilizationSeconds: 300,
    cooldownSeconds: 60,
    withdrawalSeconds: 60,
    pollSeconds: 15,
    metricsMaxAgeSeconds: 90,
  };
  const installed = {
    scope: 'production-read-only',
    observedAt: iso(0),
    manifestDigest: getStudioServerReleaseManifestDigest(previous, { requirePromoted: true }),
    images: previous.images,
    schemaVersion: previous.database.managedWorkflowSchema.version,
    namespaceUid: 'production-ns',
    clusterUid: 'production-cluster',
    valuesDigest: 'sha256:' + 'c'.repeat(64),
    settingsDigest: 'sha256:' + 'd'.repeat(64),
    controlPlaneMode: 'singleton',
    ...(overlap ? { qualificationValues: { postgres: { poolMaxPerApiPod: 10 } } } : {}),
    edgeProfile: 'compact',
    policyDigest: autoscalerPolicyDigest(policy),
    policy,
    baseline: { backend: 1, web: 1, execution: 2, proxy: 2, autoscaler: 1 },
  };
  const input = {
    candidate,
    previous,
    installed,
    policy,
    operationId: 'rivet-q-456-1',
    now: t,
    approval: {
      ...(overlap
        ? {
            developerOverlapProfile: {
              protocol: 1,
              poolMaxPerApiPod: 9,
              maxConnections: 200,
              reservedConnections: 30,
              backendResources: {
                requests: { cpu: '750m', memory: '1536Mi', 'ephemeral-storage': '256Mi' },
                limits: { memory: '3Gi', 'ephemeral-storage': '2Gi' },
              },
            },
          }
        : {}),
      enabled: true,
      projectId: 'isolated-project',
      projectNumber: '123456789',
      maxUsd: 50,
      maxSeconds: 7200,
      driverBundleSha256: 'e'.repeat(64),
      staging: {
        mode: 'reusable-cluster',
        clusterUid: 'isolated-cluster',
        clusterServer: 'https://isolated.gke.goog',
        gatewayUid: 'shared-staging-gateway',
      },
    },
  };
  const operation = qualificationOperation(input);
  const bound = {
    protocol: 1,
    operationId: operation.operationId,
    inputHash: operation.inputHash,
    projectId: operation.projectId,
    projectNumber: operation.projectNumber,
  };
  const owned = [
    {
      id: 'exact-new-cloud-id',
      kind: 'namespace',
      operationId: operation.operationId,
      projectNumber: operation.projectNumber,
      newlyCreated: true,
      billable: true,
    },
  ];
  const window = { ...bound, startedAt: iso(1000), finishedAt: iso(2000), outcome: 'passed' };
  const autoscale = { policyDigest: operation.policyDigest, sampleAt: t + 1500 };
  const facts = {
    armExpiry: {
      ...bound,
      stagingClusterUid: 'isolated-cluster',
      expiresAt: operation.expiresAt,
      maxUsd: operation.maxUsd,
      billableActivation: false,
      identity: 'exact-independent-watchdog',
      armed: true,
      independent: true,
    },
    prepare: {
      ...bound,
      stagingClusterUid: 'isolated-cluster',
      inventoryComplete: true,
      expiryIdentity: 'exact-independent-watchdog',
      inventory: owned,
    },
    upgrade: {
      ...window,
      qualification: 'isolated-provider',
      purpose: 'ordinary-upgrade',
      predecessorManifestDigest: operation.predecessorManifestDigest,
      candidateSourceSha: sha,
      candidateImages: candidate.images,
      chartDigest: candidate.chart.contentDigest,
      policyDigest: operation.policyDigest,
      initialApplicationPods: 7,
      finalApplicationPods: 7,
      workflow: { samples: 200, failures: [] },
      web: { samples: 100, failures: [] },
      readiness: { samples: 100, minimumReady: { execution: 2, proxy: 2 } },
      storageIdentityPreserved: true,
      outcomes: {
        acceptedWork: [0, 1].map((i) => ({
          uid: `pod-${i}`,
          recordingId: `recording-${i}`,
          workflowId: 'owned-background-workflow',
          recordingLookup: {
            workflowId: 'owned-background-workflow',
            totalRuns: i + 1,
            hasMore: false,
            matches: [{ id: `recording-${i}`, status: 'succeeded' }],
          },
        })),
        initialAutoscaler: autoscale,
        autoscaler: autoscale,
        finalAutoscaler: autoscale,
        maintenanceArchivePreserved: true,
        independence: { coldProxyReplacement: true, browserOAuthAction: true, publishedScheduleRecording: true },
      },
    },
    autoscaling: {
      ...window,
      startedAt: iso(2000),
      finishedAt: iso(3000),
      workflow: { samples: 800, failures: [] },
      web: { samples: 200, failures: [] },
      source: sha,
      policy,
      policyDigest: operation.policyDigest,
      finalApplicationPods: 7,
      cooperative: {
        active: { from: 2, to: 3, token: 'same', ownerUid: 'owner' },
        paused: {
          from: 3,
          to: 4,
          token: 'same',
          ownerUid: 'owner',
          scaleDownSuppressedMs: 360000,
          acceptedWorkRecorded: true,
        },
        resumedSameToken: true,
        finalExecutionReplicas: 2,
        developerReplicasUnchanged: true,
      },
      capacity: {
        peak: { replicas: 4 },
        actualProviderHosts: [0, 1, 2, 3].map((i) => ({
          node: `node-${i}`,
          podUid: `uid-${i}`,
          providerId: `gce://isolated-project/zone/node-${i}`,
        })),
        automaticallyReturnedToTwo: true,
      },
      cpu: { separateCpuGrowth: true, developerReplicasUnchanged: true, from: 2, to: 3 },
      drain: {
        originalTailUid: 'retiring-worker',
        higherUidPreserved: 'uid',
        longCorrelation: 'correlation',
        retirementOperationId: 'retire',
        incarnation: 'process',
        busyEvictionRejected: true,
        sameOperationRecovered: true,
        concurrentDeploymentRejected: true,
        acceptedWorkRecorded: true,
      },
      metrics: ['metrics-missing', 'metrics-stale'].map((mode) => ({
        mode,
        observations: 2,
        capacityUnchangedForMs: 300000,
        lowDemandWindowReset: true,
      })),
      lostAck: { sameTransitionDispatches: 1, acceptedScale: { state: 'accepted-response-suppressed' } },
      proxyHpa: { manuallyChangedReplicas: false, developerReplicasUnchanged: true, readyUids: ['a', 'b', 'c', 'd'] },
      accepted: [
        {
          uid: 'retiring-worker',
          count: 1,
          responses: [{ status: 200, correlationId: 'correlation' }],
          recordings: { correlation: 'recording' },
        },
      ],
    },
    settle: { ...bound, writersStopped: true, acceptedWorkSettled: true, inventoryComplete: true, inventory: owned },
    cleanup: bound,
    verifyCleanup: {
      ...bound,
      inventoryComplete: true,
      inventoryHash: qualificationHash(owned),
      resources: [{ id: owned[0].id, state: 'absent' }],
      uncertainWrites: 0,
    },
  };
  if (overlap) {
    facts.upgrade.outcomes.overlapPreparation = { sourceMode: 'singleton', sourcePool: 10, preparationComplete: true };
    facts.upgrade.outcomes.developerOverlap = {
      profileDigest: overlapProfileDigest(operation.developerOverlapProfile),
      adoptionOrAlreadyEnabled: true,
      interruptedSameOperationRecovered: true,
      sameNodeSamples: 2,
      readinessSamples: 10,
      minimumReady: 1,
      maximumHousekeepingOwners: 1,
      handoverCount: 2,
      claimIdentityPreserved: true,
      maintenanceClaim: {
        before: { name: 'restore', uid: 'claim', volume: 'pv', volumeUid: 'pv-uid', size: '8Gi' },
        after: { name: 'restore', uid: 'claim', volume: 'pv', volumeUid: 'pv-uid', size: '8Gi' },
      },
      finalBackendCount: 1,
      finalOwnerCount: 1,
      editorRuns: [0, 1].map((i) => ({
        uid: `editor-${i}`,
        receipt: {
          phase: 'passed',
          editorResumed: true,
          latestMesh: true,
          starts: 1,
          completions: 1,
          bundleProjectIds: ['root', 'child'],
          bundleSharedExecution: true,
        },
      })),
      browser: {
        passed: true,
        unsavedEdit: true,
        savedByCandidate: true,
        newRun: true,
        outputs: true,
        recordingOpened: true,
        reloads: 0,
        iframeReloads: 0,
      },
      developerTraffic: { samples: 100, failures: [] },
    };
  }
  return { input, operation, facts, promoted, now: () => t + 3000 };
}

test('temporary foundation consumes the original allowance instead of restarting it for fixture tests', () => {
  const { input } = fixture();
  const parent = {
    inputHash: '1'.repeat(64),
    startedAt: new Date(input.now - 3600000).toISOString(),
    expiresAt: new Date(input.now + 3600000).toISOString(),
  };
  const operation = qualificationOperation({ ...input, approval: { ...input.approval, temporaryEnvironment: parent } });
  assert.equal(operation.startedAt, parent.startedAt);
  assert.equal(operation.expiresAt, parent.expiresAt);
  assert.throws(() =>
    qualificationOperation({
      ...input,
      approval: {
        ...input.approval,
        temporaryEnvironment: { ...parent, expiresAt: new Date(input.now + 7200000).toISOString() },
      },
    }),
  );
});

test('initial overlap readiness is an adoption preflight, never permission for a direct image upgrade', () => {
  const { operation } = fixture(true);
  const qualified = 'sha256:' + 'e'.repeat(64),
    values = 'sha256:' + 'f'.repeat(64);
  const receipt = {
    formatVersion: 1,
    passed: true,
    scope: 'installed-state-and-local-readiness',
    workloadMutations: false,
    applicationJourneysRun: false,
    installedManifestDigest: operation.predecessorManifestDigest,
    candidateManifestDigest: operation.predecessorManifestDigest,
    authorizationManifestDigest: qualified,
    adoptionStage: 'sizing',
    namespaceUid: operation.installed.namespaceUid,
    valuesDigest: values,
    observedAt: new Date().toISOString(),
  };
  const options = { adoptionStage: 'sizing', valuesDigest: values };
  const result = assertQualificationPreflight(receipt, operation, qualified, options);
  assert.equal(result.status, 'adoption-preflight-passed');
  assert.equal(result.pendingSteps.length, 3);
  assert.equal(result.deploymentAuthorized, false);
  for (const patch of [
    { authorizationManifestDigest: values },
    { candidateManifestDigest: qualified },
    { adoptionStage: 'ownership' },
    { valuesDigest: qualified },
  ])
    assert.throws(() => assertQualificationPreflight({ ...receipt, ...patch }, operation, qualified, options));
  assert.throws(() => assertQualificationPreflight(receipt, operation, qualified));
});

test('a paired singleton qualification rejects incompatible pool size or missing installed routing protection up front', () => {
  const f = fixture(true);
  const input = structuredClone(f.input);
  input.installed.qualificationValues.ha = { executionPools: { enabled: true } };
  assert.throws(() => qualificationOperation(input), /retain the installed database pool size/);
  input.approval.developerOverlapProfile.poolMaxPerApiPod =
    input.installed.qualificationValues.postgres.poolMaxPerApiPod;
  assert.throws(() => qualificationOperation(input), /requires installed protected routing/);
});

test('a paired singleton upgrade requires first-adoption observations bound to the predecessor and observed window', () => {
  const { facts, operation: frozen } = fixture(true);
  const operation = structuredClone(frozen);
  operation.installed.qualificationValues.ha = { executionPools: { enabled: true } };
  operation.executionPools = true;
  const report = facts.upgrade;
  report.outcomes.executionPools = true;
  const start = Date.now() - 901_000;
  operation.startedAt = new Date(start - 1_000).toISOString();
  report.startedAt = new Date(start).toISOString();
  report.finishedAt = new Date(start + 900_000).toISOString();
  for (const sample of ['initialAutoscaler', 'autoscaler', 'finalAutoscaler'])
    report.outcomes[sample].sampleAt = start + 10_000;
  assert.throws(() => assertOrdinaryProviderReport(report, operation), /first-adoption observations/);
  const preparation = report.outcomes.overlapPreparation;
  preparation.onlineAdoption = onlineEditorAdoptionEvidence(operation.predecessorManifestDigest, start);
  assert.doesNotThrow(() => assertOrdinaryProviderReport(report, operation));
  preparation.onlineAdoption = onlineEditorAdoptionEvidence('another-release', start);
  assert.throws(() => assertOrdinaryProviderReport(report, operation));
  preparation.onlineAdoption = onlineEditorAdoptionEvidence(operation.predecessorManifestDigest, start - 3_000);
  assert.throws(() => assertOrdinaryProviderReport(report, operation), /Invalid handoff window/);
});

test('overlap facts compile a distinct exact-profile certificate, and missing continuity fails after cleanup', async () => {
  const f = fixture(true),
    d = driver(f);
  const result = await executeRuntimeQualification(f.operation, d.api, async () => {}, { now: f.now });
  assert.equal(result.control.evidence.protocol, 3);
  assert.equal(result.control.evidence.controlPlaneMode, 'singleton-overlap');
  assert.equal(
    result.control.evidence.developerOverlap.profileDigest,
    overlapProfileDigest(f.operation.developerOverlapProfile),
  );
  assert.doesNotThrow(() =>
    prepareRuntimeQualification({
      candidate: f.operation.candidate,
      promoted: f.promoted,
      repository,
      sourceSha: sha,
      build: { runId: '123', runAttempt: 1 },
      ...result,
    }),
  );
  for (const corrupt of [
    (x) => {
      x.control.evidence.protocol = 2;
    },
    (x) => {
      x.control.evidence.developerOverlap.profile.poolMaxPerApiPod = 10;
    },
    (x) => {
      x.control.evidence.developerOverlap.profileDigest = 'f'.repeat(64);
    },
    (x) => {
      x.control.evidence.controlPlaneMode = 'singleton';
    },
  ]) {
    const changed = structuredClone(result);
    corrupt(changed);
    assert.throws(() =>
      prepareRuntimeQualification({
        candidate: f.operation.candidate,
        promoted: f.promoted,
        repository,
        sourceSha: sha,
        build: { runId: '123', runAttempt: 1 },
        ...changed,
      }),
    );
  }
  for (const corrupt of [
    (x) => {
      delete x.upgrade.outcomes.developerOverlap;
    },
    (x) => {
      x.upgrade.outcomes.developerOverlap.maximumHousekeepingOwners = 2;
    },
    (x) => {
      x.upgrade.outcomes.developerOverlap.interruptedSameOperationRecovered = false;
    },
    (x) => {
      x.upgrade.outcomes.developerOverlap.editorRuns[1].receipt.completions = 2;
    },
    (x) => {
      x.upgrade.outcomes.developerOverlap.editorRuns[1].receipt.bundleSharedExecution = false;
    },
    (x) => {
      x.upgrade.outcomes.developerOverlap.browser.iframeReloads = 1;
    },
    (x) => {
      x.upgrade.outcomes.developerOverlap.developerTraffic.failures.push('request failed');
    },
  ]) {
    const broken = fixture(true);
    corrupt(broken.facts);
    const failed = driver(broken);
    await assert.rejects(
      executeRuntimeQualification(broken.operation, failed.api, async () => {}, { now: broken.now }),
    );
    assert.deepEqual(failed.calls.slice(-3), ['settle', 'cleanup', 'verifyCleanup']);
  }
});
function driver(f, fail) {
  const calls = [];
  return {
    calls,
    api: Object.fromEntries(
      Object.keys(f.facts).map((phase) => [
        phase,
        async () => {
          calls.push(phase);
          if (phase === fail) throw Error('PRIVATE-TEST-CREDENTIAL');
          return structuredClone(f.facts[phase]);
        },
      ]),
    ),
  };
}

test('operation freezes exact inputs and cannot qualify another installation, budget, bundle or expired snapshot', () => {
  const f = fixture();
  assert.ok(Object.isFrozen(f.operation.candidate.images));
  f.input.policy.maxReplicas = 5;
  assert.equal(f.operation.policy.maxReplicas, 4);
  for (const change of [
    (x) => {
      x.approval.enabled = false;
    },
    (x) => {
      x.approval.projectId = 'wartime-storyteller';
    },
    (x) => {
      x.installed.manifestDigest = 'sha256:' + '1'.repeat(64);
    },
    (x) => {
      x.installed.observedAt = '2020-01-01T00:00:00Z';
    },
    (x) => {
      x.approval.maxUsd = NaN;
    },
    (x) => {
      x.approval.driverBundleSha256 = '';
    },
    (x) => {
      x.approval.staging.clusterUid = 'production-cluster';
    },
  ]) {
    const input = structuredClone(fixture().input);
    change(input);
    assert.throws(() => qualificationOperation(input));
  }
});

test('independent recovery during cleanup cannot turn a lost actor into a qualified release', async () => {
  const f = fixture(),
    d = driver(f),
    states = [];
  const operation = { ...f.operation, recovery: { contract: 'actor-loss-recovery-v1' } };
  const cleanup = d.api.cleanup;
  d.api.cleanup = async (...args) => ({ ...(await cleanup(...args)), independentRecovery: true });
  await assert.rejects(executeRuntimeQualification(operation, d.api, async (s) => states.push(s), { now: f.now }));
  assert.equal(states.at(-1).outcome, 'failed');
  assert.equal(states.at(-1).cleanupVerified, true);
  assert.equal(states.at(-1).failedPhase, 'cleanup');
});

test('actual phase sequencing compiles existing publication evidence only after exact cleanup verification', async () => {
  const f = fixture(),
    d = driver(f),
    states = [];
  const result = await executeRuntimeQualification(f.operation, d.api, async (s) => states.push(s), { now: f.now });
  assert.deepEqual(d.calls, ['armExpiry', 'prepare', 'upgrade', 'autoscaling', 'settle', 'cleanup', 'verifyCleanup']);
  assert.deepEqual(
    states.map((s) => s.phase),
    [...d.calls, 'terminal'],
  );
  assert.equal(states.at(-1).cleanupVerified, true);
  const packet = prepareRuntimeQualification({
    candidate: f.operation.candidate,
    promoted: f.promoted,
    control: result.control,
    autoscaling: result.autoscaling,
    repository,
    sourceSha: sha,
    build: { runId: '123', runAttempt: 1 },
  });
  assert.equal(packet.candidate.evidence.runtimeControl.protocol, 2);
  assert.equal(packet.candidate.evidence.runtimeAutoscaling.protocol, 2);
  assert.equal(packet.candidate.evidence.runtimeAutoscaling.requestSamples, 1000);
  assert.equal(packet.candidate.evidence.runtimeControl.requestSamples, 300);
  assert.ok(!JSON.stringify(result).includes('exact-new-cloud-id'));
});

test('sizing preserves installed facts, skips rollout qualification and publishes no certificates after cleanup', async () => {
  for (const failed of [undefined, 'upgrade', 'verifyCleanup']) {
    const f = fixture();
    const requests = { web: { cpu: '50m', memory: '128Mi' }, proxy: { cpu: '100m', memory: '128Mi' } };
    f.input.installed.qualificationValues = {
      resources: Object.fromEntries(['web', 'proxy'].map((r) => [r, { requests: { cpu: '500m', memory: '512Mi' } }])),
    };
    f.input.approval.sizingRequests = requests;
    f.operation = qualificationOperation(f.input);
    assert.equal(f.operation.installed.qualificationValues.resources.web.requests.cpu, '500m');
    assert.deepEqual(f.operation.sizingRequests, requests);
    assert.equal(f.operation.qualification, undefined);
    for (const fact of Object.values(f.facts)) fact.inputHash = f.operation.inputHash;
    Object.assign(f.facts.upgrade, {
      purpose: 'resource-sizing',
      finishedAt: new Date(Date.parse(f.facts.upgrade.startedAt) + 60000).toISOString(),
      requests,
      upload: { bytes: 8 * 1024 * 1024 },
      checks: Object.fromEntries(
        ['admission', 'browser', 'upload', 'traffic', 'health', 'metrics', 'hpa'].map((k) => [k, true]),
      ),
      observations: Array.from({ length: 2 }, () => ({
        hpa: { uid: 'hpa' },
        proxyCount: 2,
        observations: ['web', 'proxy', 'proxy'].map((role, i) => ({
          role,
          podUid: String(i),
          cpu: 0.01,
          memory: 1024,
        })),
      })),
    });
    const d = driver(f, failed),
      states = [];
    const run = () => executeRuntimeQualification(f.operation, d.api, async (s) => states.push(s), { now: f.now });
    if (failed) await assert.rejects(run());
    else {
      const result = await run();
      assert.equal(result.status, 'sizing-observed');
      assert.equal(result.cleanupVerified, true);
      assert.ok(!Object.hasOwn(result, 'control') && !Object.hasOwn(result, 'autoscaling'));
    }
    assert.deepEqual(d.calls, ['armExpiry', 'prepare', 'upgrade', 'settle', 'cleanup', 'verifyCleanup']);
    assert.equal(states.at(-1).cleanupVerified, failed !== 'verifyCleanup');
  }
});

test('sizing allows requested reservations independently of the baseline and refuses shutdown/topology adoption', () => {
  const f = fixture();
  const requests = { web: { cpu: '50m', memory: '128Mi' }, proxy: { cpu: '100m', memory: '128Mi' } };
  f.input.approval.sizingRequests = requests;
  assert.throws(() => qualificationOperation(f.input), /observed|baseline/i);
  f.input.installed.qualificationValues = {
    resources: {
      web: { requests: { cpu: '500m', memory: '512Mi' } },
      proxy: { requests: { cpu: '500m', memory: '512Mi' } },
    },
  };
  f.input.approval.sizingRequests = { ...requests, web: { ...requests.web, cpu: '1' } };
  assert.equal(qualificationOperation(f.input).sizingRequests.web.cpu, '1');
  f.input.approval.sizingRequests = requests;
  f.input.approval.developerOverlapProfile = {};
  assert.throws(() => qualificationOperation(f.input), /adopt/);
});

test('failures, unknown writes, expiry and dishonest/missing facts cannot become qualification or trigger replay', async () => {
  const mutations = [
    (f) => {
      f.facts.autoscaling.accepted[0].uid = 'another-worker';
    },
    (f) => {
      f.facts.autoscaling.drain.longCorrelation = 'some-other-request';
    },
    (f) => {
      f.facts.autoscaling.accepted.push(structuredClone(f.facts.autoscaling.accepted[0]));
    },
    (f) => {
      f.facts.autoscaling.accepted.push({
        count: 1,
        responses: [{ status: 200, correlationId: 'another' }],
        recordings: { another: 'recording' },
      });
    },
    (f) => {
      f.facts.autoscaling.web.failures.push({ status: 502 });
    },
    (f) => {
      delete f.facts.autoscaling.workflow;
    },
    (f) => {
      f.facts.autoscaling.startedAt = f.facts.upgrade.startedAt;
    },
    (f) => {
      f.facts.upgrade.workflow.failures.push({ status: 502 });
    },
    (f) => {
      f.facts.upgrade.outcomes.acceptedWork[0].recordingLookup.totalRuns = 3;
    },
    (f) => {
      f.facts.upgrade.qualification = 'local-functional-only';
    },
    (f) => {
      f.facts.upgrade.inputHash = 'wrong';
    },
    (f) => {
      f.facts.upgrade.readiness.minimumReady.proxy = 1;
    },
    (f) => {
      f.facts.autoscaling.cooperative.paused.acceptedWorkRecorded = false;
    },
    (f) => {
      f.facts.autoscaling.metrics[0].capacityUnchangedForMs = 1;
    },
    (f) => {
      f.facts.verifyCleanup.resources[0].state = 'still-present';
    },
    (f) => {
      f.facts.verifyCleanup.uncertainWrites = 1;
    },
    (f) => {
      f.facts.settle.inventory = structuredClone(f.facts.settle.inventory);
      f.facts.settle.inventory[0].billable = false;
      f.facts.verifyCleanup.resources[0].state = 'non-billable-hold';
      f.facts.verifyCleanup.inventoryHash = qualificationHash(f.facts.settle.inventory);
    },
    (f) => {
      f.facts.armExpiry.independent = false;
    },
    (f) => {
      f.facts.prepare.inventory[0].kind = 'Cluster';
    },
  ];
  for (const mutation of mutations) {
    const f = fixture();
    mutation(f);
    const d = driver(f),
      states = [];
    await assert.rejects(
      executeRuntimeQualification(f.operation, d.api, async (s) => states.push(s), { now: f.now }),
      /No release was qualified/,
    );
    assert.equal(states.at(-1).outcome, 'failed');
    for (const phase of d.calls) assert.equal(d.calls.filter((p) => p === phase).length, 1);
  }
  for (const failedPhase of ['prepare', 'upgrade', 'autoscaling', 'settle', 'cleanup', 'verifyCleanup']) {
    const f = fixture(),
      d = driver(f, failedPhase);
    let last;
    await assert.rejects(
      executeRuntimeQualification(
        f.operation,
        d.api,
        async (s) => {
          last = s;
        },
        { now: f.now },
      ),
    );
    assert.equal(last.phaseResults[failedPhase], 'failed');
    assert.equal(last.cleanupFailedPhase ?? last.failedPhase, failedPhase);
    assert.equal(
      last.phaseResults.verifyCleanup,
      failedPhase === 'verifyCleanup' ? 'failed' : ['settle', 'cleanup'].includes(failedPhase) ? undefined : 'passed',
    );
    const summary = qualificationPhaseSummary(
      last,
      f.operation,
      failedPhase === 'upgrade'
        ? {
            check: 'recording-verification',
            phase: 'upgrade',
            reason: 'deadline',
            expected: 15,
            visible: 13,
            at: '2026-12-05T19:58:00.740Z',
            message: 'PRIVATE',
          }
        : failedPhase === 'prepare'
          ? { step: 'owners', phase: 'PRIVATE', message: 'PRIVATE' }
          : { check: 'PRIVATE' },
    );
    assert.ok(!summary.includes('PRIVATE'));
    assert.equal(summary.includes('last reported step: owners'), failedPhase === 'prepare');
    assert.equal(
      summary.includes(
        'First observed failure in upgrade at 2026-12-05T19:58:00.740Z: recording-verification, deadline, 15 expected, 13 visible',
      ),
      failedPhase === 'upgrade',
    );
    assert.match(summary, /\| failed \|/);
    assert.ok(summary.includes(`phase-${failedPhase}-diagnostic-*.json`));
    assert.equal(summary.includes('not observed'), ['prepare', 'upgrade', 'settle', 'cleanup'].includes(failedPhase));
    if (failedPhase === 'settle') assert.ok(!d.calls.includes('cleanup'));
    assert.equal(d.calls.filter((p) => p === failedPhase).length, 1);
  }
  const f = fixture(),
    d = driver(f);
  let expired;
  await assert.rejects(
    executeRuntimeQualification(
      f.operation,
      d.api,
      async (state) => {
        expired = state;
      },
      {
        now: () => Date.parse(f.operation.expiresAt),
      },
    ),
  );
  assert.deepEqual(d.calls, ['settle', 'cleanup', 'verifyCleanup']);
  assert.equal(expired.phaseResults.armExpiry, 'blocked before dispatch');
  assert.equal(expired.phaseResults.verifyCleanup, 'passed');
});

test('failure notification cannot delay or interrupt verified cleanup', async (t) => {
  for (const mode of ['throw', 'reject', 'pending'])
    await t.test(mode, async () => {
      const f = fixture(),
        d = driver(f, 'upgrade'),
        states = [],
        notifications = [];
      await assert.rejects(
        executeRuntimeQualification(f.operation, d.api, async (state) => states.push(state), {
          now: f.now,
          onFailure: ({ phase }) => {
            notifications.push({ phase, settling: d.calls.includes('settle') });
            if (mode === 'throw') throw new Error('notification unavailable');
            return mode === 'reject' ? Promise.reject(new Error('notification unavailable')) : new Promise(() => {});
          },
        }),
        /No release was qualified/,
      );
      assert.deepEqual(notifications, [{ phase: 'upgrade', settling: false }]);
      assert.deepEqual(d.calls.slice(-3), ['settle', 'cleanup', 'verifyCleanup']);
      assert.equal(states.at(-1).cleanupVerified, true);
      assert.equal(states.at(-1).failedPhase, 'upgrade');
    });
});

test('late cancellation, expiry and driver-owned mutations cannot revise accepted evidence', async () => {
  for (const mode of ['cancel', 'expire']) {
    const f = fixture(),
      d = driver(f),
      stop = new AbortController();
    let now = f.now();
    const original = d.api.autoscaling;
    d.api.autoscaling = async (operation) => {
      const result = await original(operation);
      if (mode === 'cancel') stop.abort(Error('cancelled'));
      else now = Date.parse(operation.expiresAt);
      return result;
    };
    const states = [];
    await assert.rejects(
      executeRuntimeQualification(f.operation, d.api, async (state) => states.push(state), {
        now: () => now,
        signal: stop.signal,
      }),
    );
    assert.equal(states.at(-1).outcome, 'failed');
    assert.deepEqual(d.calls.slice(-3), ['settle', 'cleanup', 'verifyCleanup']);
  }
  const f = fixture(),
    d = driver(f);
  const returned = structuredClone(f.facts.upgrade);
  d.api.upgrade = async () => returned;
  const original = d.api.autoscaling;
  d.api.autoscaling = async (operation) => {
    returned.workflow.samples = 999999;
    returned.outcomes.acceptedWork.length = 0;
    return original(operation);
  };
  const result = await executeRuntimeQualification(f.operation, d.api, async () => {}, { now: f.now });
  assert.equal(result.control.evidence.requestSamples, 300);
});

test('driver credential boundary is case-insensitive and process startup failure waits for close', async () => {
  const child = qualificationDriverEnvironment({
    Path: 'tools',
    Github_Token: 'secret',
    Gh_Enterprise_Token: 'secret',
    Actions_Runtime_Token: 'secret',
    Rivet_Qualification_Production_Context: 'production',
    Rivet_Production_Deploy_Kubeconfig: 'production-deployment-credential',
    RIVET_PRODUCTION_PRIVATE_STORE: 'private-production-receipts',
    Kubeconfig: 'production-credentials',
    RIVET_QUALIFICATION_STAGING_KUBECONFIG: 'staging-credentials',
  });
  assert.deepEqual(child, {
    Path: 'tools',
    RIVET_QUALIFICATION_STAGING_KUBECONFIG: 'staging-credentials',
    KUBECONFIG: 'staging-credentials',
  });
  assert.throws(() => qualificationDriverEnvironment({ KUBECONFIG: 'production-credentials' }), /explicit staging/);
  await assert.rejects(
    providerPhaseProcess(
      'unused.mjs',
      'prepare',
      {},
      { cwd: path.join(os.tmpdir(), `absent-rivet-${process.pid}-${Date.now()}`) },
    ),
    /process failed/,
  );
});

test('local provider processes share a cleanup deadline and never launch an expired phase', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'rivet-driver-deadline-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const bundle = path.join(directory, 'bundle'),
    privateDirectory = path.join(directory, 'private');
  await fs.mkdir(bundle);
  await fs.mkdir(privateDirectory);
  const code = Buffer.from(`import fs from 'node:fs/promises';
import path from 'node:path';
let input = '';
for await (const part of process.stdin) input += part;
const request = JSON.parse(input), phase = process.argv[2];
await fs.appendFile(path.join(request.privateDirectory, 'calls.jsonl'), JSON.stringify(phase) + '\\n');
process.stdout.write(JSON.stringify({ phase }));
`);
  const manifest = {
    protocol: 1,
    suite: 'compact-seven-v1',
    provider: 'gke',
    scope: 'isolated-provider',
    entrypoint: 'provider.mjs',
    files: { 'provider.mjs': createHash('sha256').update(code).digest('hex') },
  };
  await fs.writeFile(path.join(bundle, 'provider.mjs'), code);
  await fs.writeFile(path.join(bundle, 'driver.json'), JSON.stringify(manifest));
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const operation = { expiresAt: new Date(now + 7200000).toISOString() };
  const driver = qualificationDriver(bundle, qualificationHash(manifest), {
    privateDirectory,
    env: { ...process.env, RIVET_QUALIFICATION_STAGING_KUBECONFIG: 'unused-local-test-context' },
  });
  assert.deepEqual(await driver.settle(operation), { phase: 'settle' });
  now += 59 * 60000;
  assert.deepEqual(await driver.cleanup(operation), { phase: 'cleanup' });
  now += 60000;
  await assert.rejects(driver.verifyCleanup(operation), /cleanup deadline exceeded/);
  now = Date.parse(operation.expiresAt);
  await assert.rejects(driver.prepare(operation), /Provider admission expired/);
  assert.deepEqual(
    (await fs.readFile(path.join(privateDirectory, 'calls.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse),
    ['settle', 'cleanup'],
  );
});

for (const proxyMinimum of [1, 2])
  test(`installation observation preserves proxy minimum ${proxyMinimum} and never returns raw credentials`, async () => {
    const f = fixture();
    const values = {
      ha: { enabled: true, controlPlane: { mode: 'singleton' } },
      availability: { gkeGatewayProfile: 'compact', topologySpread: { minDomains: proxyMinimum } },
      replicaCount: { backend: 1, web: 1, execution: 3, proxy: proxyMinimum },
      autoscaling: {
        execution: { enabled: false, minReplicas: 2, maxReplicas: 4, targetCPUUtilizationPercentage: 75 },
        executionController: { enabled: true, ...f.operation.policy },
        proxy: { enabled: true, minReplicas: proxyMinimum, maxReplicas: 4, targetCPUUtilizationPercentage: 75 },
      },
      release: {
        production: {
          manifestDigest: f.operation.predecessorManifestDigest,
          database: { managedWorkflowSchemaVersion: f.operation.installed.schemaVersion },
        },
      },
      images: f.operation.previous.images,
      secret: 'PRIVATE-TEST-CREDENTIAL',
    };
    const calls = [];
    const observe = (run, options = {}) =>
      inspectQualificationInstallation({
        context: 'read-only',
        namespace: 'prod',
        release: 'rivet',
        expectedNamespaceUid: 'production-ns',
        valuesText: 'operator-values',
        ...options,
        run,
      });
    const snapshot = await observe(async (bin, args) => {
      calls.push(args);
      return {
        stdout: JSON.stringify(
          bin === 'kubectl'
            ? { metadata: { uid: args.includes('kube-system') ? 'production-cluster' : 'production-ns' } }
            : values,
        ),
      };
    });
    assert.ok(calls.every((args) => args.includes('read-only') && args.includes('get')));
    assert.ok(!JSON.stringify(snapshot).includes(values.secret));
    assert.equal(snapshot.baseline.proxy, proxyMinimum);
    assert.equal(snapshot.qualificationValues.replicaCount.proxy, proxyMinimum);
    assert.equal(snapshot.qualificationValues.autoscaling.proxy.minReplicas, proxyMinimum);
    assert.equal(snapshot.qualificationValues.availability.topologySpread.minDomains, proxyMinimum);
    const digestOnly = await observe(
      async (bin, args) => ({
        stdout: JSON.stringify(
          bin === 'kubectl'
            ? { metadata: { uid: args.includes('kube-system') ? 'production-cluster' : 'production-ns' } }
            : values,
        ),
      }),
      { valuesText: undefined, valuesDigest: snapshot.valuesDigest },
    );
    assert.equal(digestOnly.valuesDigest, snapshot.valuesDigest);
    await assert.rejects(
      observe(
        () => {
          throw Error('Must reject before cluster read');
        },
        { valuesText: undefined, valuesDigest: 'invalid' },
      ),
      { code: 'ERR_ASSERTION' },
    );
    if (proxyMinimum === 2) {
      const target = await observe(
        async (bin, args) => ({
          stdout: JSON.stringify(
            bin === 'kubectl'
              ? { metadata: { uid: args.includes('kube-system') ? 'production-cluster' : 'production-ns' } }
              : values,
          ),
        }),
        { proxyMinimum: 1 },
      );
      assert.equal(target.baseline.proxy, 2, 'Keep the observed production floor accurate');
      assert.equal(target.qualificationValues.replicaCount.proxy, 1);
      assert.equal(target.qualificationValues.autoscaling.proxy.minReplicas, 1);
      assert.equal(target.qualificationValues.availability.topologySpread.minDomains, 1);
      assert.equal(target.settingsDigest, snapshot.settingsDigest);
      assert.equal(target.valuesDigest, snapshot.valuesDigest);
      assert.throws(() => assertQualificationInstallationMatches(target, snapshot), /qualificationValues/);
    }
    assertQualificationInstallationMatches(snapshot, snapshot);
    for (const key of ['manifestDigest', 'namespaceUid', 'clusterUid', 'settingsDigest', 'valuesDigest'])
      assert.throws(() => assertQualificationInstallationMatches({ ...snapshot, [key]: 'changed' }, snapshot));
    for (const changed of ['prod', 'kube-system']) {
      const reads = new Map();
      await assert.rejects(
        observe(async (bin, args) => {
          if (bin !== 'kubectl') return { stdout: JSON.stringify(values) };
          const name = args[args.indexOf('namespace') + 1];
          reads.set(name, (reads.get(name) ?? 0) + 1);
          return {
            stdout: JSON.stringify({
              metadata: {
                uid:
                  name === changed && reads.get(name) > 1
                    ? 'replacement'
                    : name === 'kube-system'
                      ? 'production-cluster'
                      : 'production-ns',
              },
            }),
          };
        }),
        /namespace changed/,
      );
    }
    const receipt = {
      formatVersion: 1,
      passed: true,
      scope: 'installed-state-and-local-readiness',
      workloadMutations: false,
      applicationJourneysRun: false,
      observedAt: new Date().toISOString(),
      installedManifestDigest: f.operation.predecessorManifestDigest,
      candidateManifestDigest: 'sha256:' + 'f'.repeat(64),
      namespaceUid: 'production-ns',
      valuesDigest: f.operation.installed.valuesDigest,
    };
    assert.equal(
      assertQualificationPreflight(receipt, f.operation, receipt.candidateManifestDigest).deploymentAuthorized,
      false,
    );
    for (const patch of [
      { workloadMutations: true },
      { installedManifestDigest: 'changed' },
      { observedAt: '2020-01-01T00:00:00Z' },
    ])
      assert.throws(() =>
        assertQualificationPreflight({ ...receipt, ...patch }, f.operation, receipt.candidateManifestDigest),
      );
  });

test('hosted qualification rejects invalid windows before private setup and accepts the four-hour CLI boundary', async (t) => {
  for (const seconds of [1, 7200, 14400]) assert.equal(assertActionsQualificationWindow(seconds), seconds);
  for (const seconds of [NaN, Infinity, 0, -1, 1.5, 14401])
    assert.throws(() => assertActionsQualificationWindow(seconds), /whole-second test window/);
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'qualification-window-'));
  await fs.mkdir(path.join(root, 'artifacts'), { recursive: true });
  const packet = await fs.mkdtemp(path.join(root, 'artifacts/qualification-window-'));
  t.after(() => Promise.all([directory, packet].map((p) => fs.rm(p, { recursive: true, force: true }))));
  const env = {
    ...process.env,
    GITHUB_REF: 'refs/heads/main',
    GITHUB_RUN_ID: '123',
    GITHUB_RUN_ATTEMPT: '1',
    RUNNER_TEMP: directory,
    RIVET_DEPLOYMENT_CONFIGURATION: '{}',
    RIVET_QUALIFICATION_MAX_SECONDS: '14401',
    RIVET_QUALIFICATION_PACKET: packet,
  };
  const prepare = spawnSync(
    process.execPath,
    ['.yarn/releases/yarn-4.17.1.cjs', 'node', 'deploy/studio-server/scripts/prepare-hosted-release.mjs', 'staging'],
    { cwd: root, env, encoding: 'utf8', timeout: 30000 },
  );
  assert.equal(prepare.status, 1, prepare.stderr);
  assert.deepEqual(await fs.readdir(directory), [], 'Window validation must precede private setup and cloud access');
  for (const [value, status] of [
    ['7200', 0],
    ['14400', 0],
    ['14401', 1],
    ['', 1],
    ['NaN', 1],
    ['1.5', 1],
  ]) {
    const validation = spawnSync(
      process.execPath,
      [
        '.yarn/releases/yarn-4.17.1.cjs',
        'node',
        'deploy/studio-server/scripts/execute-runtime-qualification.mjs',
        'validate-window',
      ],
      { cwd: root, env: { ...env, RIVET_QUALIFICATION_MAX_SECONDS: value }, encoding: 'utf8', timeout: 30000 },
    );
    assert.equal(validation.status, status, validation.stderr);
    assert.deepEqual(await fs.readdir(packet), [], 'Standalone window check must not create an operation');
  }
});

test('real CLI runs approved drivers once and distinguishes pre-start failures from uncertain execution', async (t) => {
  await fs.mkdir(path.join(root, 'artifacts'), { recursive: true });
  const directory = await fs.mkdtemp(path.join(root, 'artifacts/qualification-command-'));
  const stores = await fs.mkdtemp(path.join(os.tmpdir(), 'qualification-private-'));
  t.after(async () => {
    await Promise.all([directory, stores].map((p) => fs.rm(p, { recursive: true, force: true })));
  });
  const f = fixture();
  const entrypoint = await fs.readFile(
    path.join(root, 'deploy/studio-server/scripts/fixtures/qualification-phase-driver.mjs'),
  );
  const createBundle = async (bundle, facts, settings) => {
    await fs.mkdir(bundle);
    const files = {};
    for (const [name, data] of Object.entries({
      'entry.mjs': entrypoint,
      'facts.json': JSON.stringify(facts),
      ...(settings && { 'settings.json': JSON.stringify(settings) }),
    })) {
      await fs.writeFile(path.join(bundle, name), data);
      files[name] = createHash('sha256').update(data).digest('hex');
    }
    const manifest = {
      protocol: 1,
      provider: 'gke',
      scope: 'isolated-provider',
      suite: 'compact-seven-v1',
      entrypoint: 'entry.mjs',
      files,
    };
    await fs.writeFile(path.join(bundle, 'driver.json'), JSON.stringify(manifest));
    return qualificationHash(manifest);
  };
  for (const [attempt, failure, maxSeconds] of [
    [1, undefined, 7200],
    [2, undefined, 14400],
    [3, 'window', 14401],
    [4, 'upgrade', 14400],
    [5, 'disk-receipt', 7200],
    [6, 'existing-lock', 7200],
  ]) {
    const target = path.join(directory, String(attempt));
    const privateStore = path.join(stores, String(attempt));
    const bundle = path.join(stores, `driver-${attempt}`);
    await fs.mkdir(privateStore);
    if (failure === 'existing-lock') await fs.writeFile(path.join(privateStore, 'active.lock'), 'prior operation');
    await fs.mkdir(path.join(target, 'candidate'), { recursive: true });
    await fs.mkdir(path.join(target, 'original'));
    const put = (file, value) => fs.writeFile(path.join(target, file), JSON.stringify(value));
    await put('candidate/candidate-release-manifest.json', f.operation.candidate);
    await put('original/promoted-release-manifest.json', f.promoted);
    await put('predecessor.json', f.operation.previous);
    // The fixture already supplies a valid two-minute-old observation. Do not
    // replace it with a parent-process clock that can be ahead of the child on Windows.
    await put('installed.json', f.operation.installed);
    await put('build-identity.json', { runId: '123', runAttempt: 1 });
    const facts = structuredClone(f.facts);
    facts.fail = failure;
    const location = { projectId: 'isolated-project', region: 'test-region' };
    const driverDigest = await createBundle(
      bundle,
      facts,
      failure === 'disk-receipt' ? { ...location, productionExclusion: location } : undefined,
    );
    const env = {
      ...process.env,
      GITHUB_REF: 'refs/heads/main',
      GITHUB_RUN_ID: '456',
      GITHUB_RUN_ATTEMPT: String(attempt),
      GITHUB_SHA: sha,
      GITHUB_REPOSITORY: repository,
      GITHUB_TOKEN: 'PRIVATE-TEST-CREDENTIAL',
      RIVET_QUALIFICATION_PRODUCTION_CONTEXT: 'must-not-leak',
      RIVET_QUALIFICATION_PACKET: target,
      RIVET_AUTOMATED_QUALIFICATION_ENABLED: 'true',
      RIVET_QUALIFICATION_PROJECT_ID: 'isolated-project',
      RIVET_QUALIFICATION_PROJECT_NUMBER: '123456789',
      RIVET_QUALIFICATION_MAX_USD: '50',
      RIVET_QUALIFICATION_MAX_SECONDS: String(maxSeconds),
      RIVET_QUALIFICATION_ENVIRONMENT_MODE: 'reusable-cluster',
      RIVET_QUALIFICATION_COORDINATOR_MODE: '',
      RIVET_QUALIFICATION_EVIDENCE_BUCKET: '',
      RIVET_QUALIFICATION_DRIVER_DIRECTORY: bundle,
      RIVET_QUALIFICATION_DRIVER_SHA256: driverDigest,
      RIVET_QUALIFICATION_PRIVATE_STORE: privateStore,
      RIVET_QUALIFICATION_STAGING_KUBECONFIG: 'local-fixture',
      RIVET_QUALIFICATION_STAGING_HEADROOM_FILE: path.join(target, 'missing-headroom.json'),
      RIVET_QUALIFICATION_CLUSTER_UID: 'isolated-cluster',
      RIVET_QUALIFICATION_CLUSTER_SERVER: 'https://isolated.gke.goog',
      RIVET_QUALIFICATION_GATEWAY_UID: 'shared-staging-gateway',
      GITHUB_OUTPUT: path.join(target, 'outputs'),
    };
    await fs.writeFile(env.GITHUB_OUTPUT, '');
    const result = spawnSync(
      process.execPath,
      [
        '.yarn/releases/yarn-4.17.1.cjs',
        'node',
        'deploy/studio-server/scripts/execute-runtime-qualification.mjs',
        'execute',
      ],
      { cwd: root, env, encoding: 'utf8', timeout: 30000 },
    );
    const privateDirectory = path.join(privateStore, `rivet-q-456-${attempt}`);
    if (!failure && result.status !== 0 && /Phase upgrade failed/.test(result.stderr ?? '')) {
      // Recheck only this test's synthetic receipt so CI names the assertion that failed.
      const read = async (name) => JSON.parse(await fs.readFile(path.join(privateDirectory, name), 'utf8'));
      const receipt = await read('upgrade-receipt.json').catch((error) => {
        if (error.code !== 'ENOENT') throw error;
      });
      if (receipt) assertOrdinaryProviderReport(receipt, (await read('operation.json')).operation);
    }
    assert.equal(
      result.status,
      failure ? 1 : 0,
      `${result.stderr}\nPrivate filenames: ${JSON.stringify(await fs.readdir(privateStore))}\nPhase calls: ${await fs.readFile(path.join(privateStore, `rivet-q-456-${attempt}`, 'calls.jsonl'), 'utf8').catch(() => 'not started')}`,
    );
    assert.ok(!(result.stdout + result.stderr).includes('PRIVATE-TEST-CREDENTIAL'));
    const preStartFailure = failure === 'window' || failure === 'disk-receipt';
    const output = await fs.readFile(env.GITHUB_OUTPUT, 'utf8');
    assert.equal(output.split('\n').includes('staging_work_not_started=true'), preStartFailure);
    if (preStartFailure || failure === 'existing-lock') {
      await assert.rejects(fs.stat(privateDirectory), { code: 'ENOENT' });
      if (failure === 'existing-lock')
        assert.equal(await fs.readFile(path.join(privateStore, 'active.lock'), 'utf8'), 'prior operation');
      else await assert.rejects(fs.stat(path.join(privateStore, 'active.lock')), { code: 'ENOENT' });
      continue;
    }
    const frozen = JSON.parse(await fs.readFile(path.join(privateDirectory, 'operation.json'), 'utf8')).operation;
    assert.equal(Date.parse(frozen.expiresAt) - Date.parse(frozen.startedAt), maxSeconds * 1000);
    const calls = (await fs.readFile(path.join(privateDirectory, 'calls.jsonl'), 'utf8'))
      .trim()
      .split('\n')
      .map(JSON.parse);
    assert.equal(calls.filter((v) => v === 'upgrade').length, 1);
    assert.equal(calls.at(-1), 'verifyCleanup');
    assert.equal(
      await fs.stat(path.join(target, 'qualification-result.json')).then(
        () => true,
        () => false,
      ),
      !failure,
    );
    assert.equal(
      await fs.stat(path.join(privateStore, 'active.lock')).then(
        () => true,
        () => false,
      ),
      Boolean(failure),
    );
    await fs.writeFile(path.join(bundle, 'unexpected.txt'), 'unrecorded');
    await assert.rejects(verifyQualificationDriver(bundle, driverDigest), /unrecorded/);
    await fs.unlink(path.join(bundle, 'unexpected.txt'));
  }
});

async function qualifiedFixture() {
  const f = fixture();
  f.input.approval.safetyDigest = '9'.repeat(64);
  f.input.installed.qualificationValues = { resources: {}, postgres: {}, lifecycle: {} };
  f.operation = qualificationOperation(f.input);
  for (const report of Object.values(f.facts))
    if (report && typeof report === 'object') report.inputHash = f.operation.inputHash;
  const result = await executeRuntimeQualification(f.operation, driver(f).api, async () => {}, { now: f.now });
  const input = {
    candidate: f.operation.candidate,
    promoted: f.promoted,
    control: result.control,
    autoscaling: result.autoscaling,
    repository,
    sourceSha: sha,
    build: { runId: '123', runAttempt: 1 },
    safetyDigest: f.input.approval.safetyDigest,
  };
  return { f, input, packet: prepareRuntimeQualification(input) };
}

test('source safety basis survives compilation/publication and cannot be mixed across tiers or source trees', async () => {
  const { f, input, packet } = await qualifiedFixture();
  assert.equal(packet.candidate.evidence.runtimeControl.qualification.tier, 'full');
  assert.deepEqual(packet.candidate.evidence.runtimeAutoscaling.qualification, f.operation.qualification);
  assert.throws(() => prepareRuntimeQualification({ ...input, safetyDigest: '8'.repeat(64) }), /committed runtime/);
  const invalid = structuredClone(packet.candidate);
  delete invalid.evidence.runtimeAutoscaling.qualification;
  assert.throws(() => assertStudioServerReleaseManifest(invalid), /same operation/);
});

for (const profile of [
  'disposable',
  'retained',
  'serial pools',
  'parallel pools',
  'parallel grown pools',
  'parallel surge pools',
  'paired online editor adoption',
  'single proxy',
  'one proxy against two-proxy production',
])
  test(`focused adoption publishes continuity evidence: ${profile}`, async () => {
    const onlineAdoption = profile === 'paired online editor adoption';
    const retained = profile !== 'disposable' && !onlineAdoption;
    const serialPools = profile === 'serial pools';
    const parallelPools = profile.startsWith('parallel') || onlineAdoption;
    const surgePools = profile === 'parallel surge pools' || onlineAdoption;
    const poolOwners = surgePools || profile === 'parallel grown pools' ? 3 : 2;
    const singleProxy = onlineAdoption || ['single proxy', 'one proxy against two-proxy production'].includes(profile);
    const f = fixture(onlineAdoption),
      continuity = focusedContinuityProviderFacts({ adopted: onlineAdoption, singleton: singleProxy });
    const continuityStart = Date.parse(continuity.upgrade.startedAt);
    const observationStart = onlineAdoption ? continuityStart - 900_000 : continuityStart;
    f.input.now = observationStart - 1000;
    f.input.installed.observedAt = new Date(f.input.now).toISOString();
    f.input.installed.qualificationValues = { resources: {}, postgres: {}, lifecycle: {} };
    if (poolOwners === 3) {
      f.input.policy.maxReplicas = 7;
      if (surgePools) f.input.policy.maxSurgeReplicas = 7;
      f.input.installed.policy = f.input.policy;
      f.input.installed.policyDigest = autoscalerPolicyDigest(f.input.policy);
    }
    f.input.approval.safetyDigest = '9'.repeat(64);
    f.input.approval.requestContinuityProfile = continuity.operation.requestContinuityProfile;
    if (onlineAdoption) {
      Object.assign(f.input.installed.qualificationValues, continuity.operation.installed.qualificationValues, {
        ha: { executionPools: { enabled: true } },
        postgres: { poolMaxPerApiPod: 10 },
      });
      f.input.approval.developerOverlapProfile.poolMaxPerApiPod = 10;
    }
    if (profile === 'single proxy' || onlineAdoption) f.input.installed.baseline.proxy = 1;
    if (profile === 'one proxy against two-proxy production')
      Object.assign(f.input.installed.qualificationValues, {
        replicaCount: { proxy: 1 },
        autoscaling: { proxy: { minReplicas: 1 } },
        availability: { topologySpread: { minDomains: 1 } },
      });
    if (serialPools || (parallelPools && !onlineAdoption)) f.input.approval.executionPoolsEnabled = true;
    if (retained)
      f.input.approval.retainedApplication = {
        protocol: 1,
        namespace: 'rivet-staging-persistent',
        recordName: 'rivet-staging-application',
      };
    f.operation = qualificationOperation(f.input);
    assert.equal(f.operation.qualification.tier, 'focused');
    assert.equal(f.operation.qualification.protocol, 2);
    assert.equal(f.operation.qualification.fullBaselineManifestDigest, undefined);
    f.facts.armExpiry.expiresAt = f.operation.expiresAt;
    if (retained) {
      f.facts.prepare.inventory = [];
      f.facts.prepare.retainedApplication = { namespaceUid: 'retained-namespace' };
      f.facts.settle.inventory = [];
      f.facts.verifyCleanup.inventoryHash = qualificationHash([]);
      f.facts.verifyCleanup.resources = [];
      f.facts.verifyCleanup.retainedApplication = {
        namespaceUid: 'retained-namespace',
        phase: 'idle',
        healthy: true,
        dataCleaned: true,
        operationId: f.operation.operationId,
        manifestDigest: f.operation.candidateManifestDigest,
      };
    }
    const requestContinuity = {
      ...continuity.upgrade.requestContinuity,
      executionWithdrawal: {
        ...continuity.upgrade.requestContinuity.executionWithdrawal,
        podUid: f.facts.upgrade.outcomes.acceptedWork[0].uid,
      },
    };
    Object.assign(f.facts.upgrade, {
      startedAt: new Date(observationStart).toISOString(),
      finishedAt: continuity.upgrade.finishedAt,
      requestContinuity,
      capacity: {
        initial: { proxy: 2, execution: 2, backend: 1, web: 1, autoscaler: 1 },
        final: { proxy: 2, execution: 2, backend: 1, web: 1, autoscaler: 1 },
      },
    });
    if (singleProxy) {
      for (const stage of ['initial', 'final']) {
        f.facts.upgrade.capacity[stage].proxy = 1;
        f.facts.upgrade[`${stage}ApplicationPods`] = 6;
      }
      f.facts.upgrade.readiness.minimumReady.proxy = 1;
      requestContinuity.replacement.before = requestContinuity.replacement.before.slice(0, 1);
      requestContinuity.replacement.after = requestContinuity.replacement.after.slice(0, 1);
    }
    if (serialPools) {
      f.facts.upgrade.outcomes.executionPools = true;
      f.facts.upgrade.capacity.initial.execution = 3;
      f.facts.upgrade.capacity.final.execution = 4;
      f.facts.upgrade.initialApplicationPods = 8;
      f.facts.upgrade.finalApplicationPods = 9;
    }
    for (const run of f.facts.upgrade.outcomes.acceptedWork) run.retirementDelayMs = 315000;
    const start = continuityStart;
    if (onlineAdoption) {
      f.facts.upgrade.outcomes.overlapPreparation = {
        sourceMode: 'singleton',
        sourcePool: 10,
        preparationComplete: true,
        onlineAdoption: onlineEditorAdoptionEvidence(f.operation.predecessorManifestDigest, observationStart),
      };
      f.facts.upgrade.outcomes.developerOverlap.profileDigest = overlapProfileDigest(
        f.operation.developerOverlapProfile,
      );
    }
    if (parallelPools) {
      const work = f.facts.upgrade.outcomes.acceptedWork;
      if (poolOwners === 3) {
        f.facts.upgrade.policyDigest = f.operation.policyDigest;
        work.push({
          ...structuredClone(work[0]),
          uid: 'third-owner',
          recordingId: 'third-recording',
          recordingLookup: { ...work[0].recordingLookup, matches: [{ id: 'third-recording', status: 'succeeded' }] },
        });
        for (const run of work) run.recordingLookup.totalRuns = poolOwners;
        for (const stage of ['initial', 'final']) {
          f.facts.upgrade.capacity[stage].execution = poolOwners;
          f.facts.upgrade[`${stage}ApplicationPods`] = singleProxy ? 7 : 8;
        }
      }
      work.forEach((run, index) =>
        Object.assign(run, {
          correlationId: 'pool-correlation-' + index,
          acceptedAt: new Date(start + 1000 + index * 500).toISOString(),
          completedAt: new Date(start + 316000 + index * 500).toISOString(),
        }),
      );
      f.facts.upgrade.outcomes.executionPools = true;
      f.facts.upgrade.outcomes.executionPool = {
        protocol: 1,
        phase: 'complete',
        candidateUid: 'candidate-pool',
        scaleIssued: true,
        plan: {
          maxReplicas: f.operation.policy.maxReplicas + (f.operation.policy.maxSurgeReplicas ?? 0),
          previous: { replicas: poolOwners },
          image: `${f.operation.candidate.images.api.repository}@${f.operation.candidate.images.api.digest}`,
        },
        owners: work.map(({ uid }) => ({ uid, withdrawIssued: true, beginIssued: true, probeDone: true })),
        capacity: { minimumReady: poolOwners, maximumPhysicalPods: 2 * poolOwners },
      };
    }
    for (const [i, key] of ['initialAutoscaler', 'autoscaler', 'finalAutoscaler'].entries())
      f.facts.upgrade.outcomes[key] = { policyDigest: f.operation.policyDigest, sampleAt: start + 1500 + i * 1000 };
    delete f.facts.upgrade.outcomes.independence;
    const scalingStart = Date.parse(f.facts.upgrade.finishedAt) + 1000;
    for (const report of Object.values(f.facts))
      Object.assign(
        report,
        Object.fromEntries(['operationId', 'inputHash', 'projectId', 'projectNumber'].map((k) => [k, f.operation[k]])),
      );
    const persisted = [];
    const d = driver(f);
    const cleanup = d.api.cleanup;
    d.api.cleanup = async (operation, decision) => {
      assert.equal(decision.qualificationPassed, true);
      return cleanup(operation);
    };
    d.api.autoscaling = async () => {
      throw Error('A focused rollout must not dispatch a separate autoscaling phase');
    };
    const result = await executeRuntimeQualification(f.operation, d.api, async (r) => persisted.push(r), {
      now: () => scalingStart + 3000,
    }).catch((error) => {
      throw error.cause ?? error;
    });
    assert.equal(persisted.at(-1).cleanupVerified, true);
    assert.ok(
      qualificationPhaseSummary(persisted.at(-1), f.operation).includes(
        `| Clean return to idle | ${retained ? 'passed' : 'not required'} |`,
      ),
    );
    if (serialPools) {
      assert.equal(result.control.evidence.executionPools, true);
      assert.equal(
        result.control.evidence.executionPool,
        undefined,
        'Serial rollout must not claim that the parallel handoff was exercised',
      );
    }
    if (parallelPools) {
      assert.equal(result.control.evidence.executionPools, true);
      assert.equal(result.control.evidence.executionPool.parallelAcceptedWork, true);
      assert.equal(result.control.evidence.executionPool.acceptedOwners.length, poolOwners);
      if (surgePools) {
        assert.equal(result.control.evidence.executionPool.maxReplicas, 14);
        assert.equal(f.operation.policy.maxReplicas, 7);
      }
      if (poolOwners === 3) {
        const insufficient = structuredClone(f.facts.upgrade);
        insufficient.capacity.initial.execution = 2;
        insufficient.initialApplicationPods = 7;
        assert.throws(
          () => assertOrdinaryProviderReport(insufficient, f.operation),
          /selected staging execution baseline/,
        );
      }
    }
    const packet = prepareRuntimeQualification({
      candidate: f.operation.candidate,
      promoted: f.promoted,
      control: result.control,
      autoscaling: result.autoscaling,
      repository,
      sourceSha: sha,
      build: { runId: '123', runAttempt: 1 },
      safetyDigest: f.input.approval.safetyDigest,
    });
    assert.equal(packet.candidate.evidence.runtimeControl.protocol, 5);
    assert.equal(packet.candidate.evidence.runtimeAutoscaling.protocol, 4);
    assert.equal(packet.candidate.evidence.runtimeControl.requestContinuity.protocol, 6);
    assert.equal(
      packet.candidate.evidence.runtimeControl.requestContinuity.completedRequests,
      onlineAdoption ? 15 : 12,
    );
    for (const key of ['startedAt', 'finishedAt', 'reportSha256'])
      assert.equal(result.control[key], result.autoscaling[key]);
    assert.ok(!d.calls.includes('autoscaling'));
    if (onlineAdoption) {
      const proof = packet.candidate.evidence.runtimeControl;
      assert.equal(proof.controlPlaneMode, 'singleton-overlap');
      assert.equal(proof.developerOverlap.profileDigest, overlapProfileDigest(f.operation.developerOverlapProfile));
      const missingHandoff = structuredClone(f.facts.upgrade);
      delete missingHandoff.outcomes.overlapPreparation.onlineAdoption;
      assert.throws(() => assertOrdinaryProviderReport(missingHandoff, f.operation), /first-adoption observations/);
      const missingPools = structuredClone(packet.candidate);
      delete missingPools.evidence.runtimeControl.executionPools;
      assert.throws(() => assertStudioServerReleaseManifest(missingPools));
      const ha = {
        ...f.promoted.evidence.ha,
        mode: 'mixed',
        predecessorSourceSha: f.operation.previous.source.sha,
        predecessorImages: f.operation.previous.images,
      };
      const qualified = promoteStudioServerReleaseManifest(
        { ...packet.candidate, evidence: { ...packet.candidate.evidence, ha } },
        { promotionEvidence: evidence },
      );
      const policy = f.operation.policy;
      const installed = {
        ...f.input.installed.qualificationValues,
        ...createProductionHelmValues(f.operation.previous),
        ha: {
          enabled: true,
          controlPlane: { mode: 'singleton' },
          executionPools: { enabled: true, maxSurgeReplicas: 7 },
        },
        availability: { gkeGatewayProfile: 'compact' },
        replicaCount: { backend: 1, web: 1, proxy: 1, execution: 2 },
        autoscaling: {
          executionController: { ...policy, enabled: true },
          execution: { enabled: false, minReplicas: 2, maxReplicas: 7 },
          proxy: { enabled: true, minReplicas: 1, maxReplicas: 4 },
        },
      };
      installed.release.production.browserContract = ha.browserContract;
      const plan = () => planInstalledUpgrade({ candidate: qualified, installed, requireOnline: true });
      assert.equal((await plan()).status, 'continuity-required');
      installed.ha.controlPlane.mode = 'singleton-overlap';
      const { profile } = proof.developerOverlap;
      installed.postgres = {
        poolMaxPerApiPod: profile.poolMaxPerApiPod,
        maxConnections: profile.maxConnections,
        reservedConnections: profile.reservedConnections,
      };
      installed.resources.backendOverlap = profile.backendResources;
      assert.equal((await plan()).status, 'qualified-route');
      installed.ha.executionPools.enabled = false;
      assert.equal((await plan()).status, 'qualification-required');
      return;
    }
    for (const change of [
      (proof) => {
        proof.requestSamples++;
      },
      (proof) => {
        proof.policyDigest = 'f'.repeat(64);
      },
    ]) {
      const mismatched = structuredClone(packet.candidate);
      change(mismatched.evidence.runtimeAutoscaling);
      assert.throws(() => assertStudioServerReleaseManifest(mismatched), /same operation/);
    }
    const historical = structuredClone(packet.candidate);
    const oldControl = historical.evidence.runtimeControl;
    oldControl.protocol = 4;
    oldControl.checks = [...HA_ORDINARY_RUNTIME_CHECKS];
    oldControl.requestContinuity.protocol = 3;
    oldControl.requestContinuity.maximumCompletedDurationMs = 300000;
    oldControl.requestContinuity.completedRequests = 18;
    oldControl.requestContinuity.checks = [
      'full-body-300-second-requests',
      'late-admission-and-connection-reuse',
      'proxy-pod-and-neg-replacement',
      'execution-owner-300-second-drain',
      'accepted-action-resume',
      'request-recording-and-no-duplicates',
      'bridge-return-handoff',
    ];
    delete oldControl.requestContinuity.proxyReplaced;
    historical.evidence.runtimeAutoscaling.protocol = 3;
    assertStudioServerReleaseManifest(historical);
    historical.evidence.runtimeAutoscaling.protocol = 4;
    assert.throws(() => assertStudioServerReleaseManifest(historical), /same operation/);
    for (const mutate of [
      (a) => {
        a.reportSha256 = 'f'.repeat(64);
      },
      (a) => {
        a.startedAt = new Date(Date.parse(a.startedAt) + 1).toISOString();
      },
    ]) {
      const separate = structuredClone(result.autoscaling);
      mutate(separate);
      assert.throws(
        () =>
          prepareRuntimeQualification({
            candidate: f.operation.candidate,
            promoted: f.promoted,
            control: result.control,
            autoscaling: separate,
            repository,
            sourceSha: sha,
            build: { runId: '123', runAttempt: 1 },
            safetyDigest: f.input.approval.safetyDigest,
          }),
        /same observed rollout/,
      );
    }
    assertContinuityUpgrade(packet.candidate, f.input.installed.qualificationValues, {
      profile: f.operation.requestContinuityProfile,
    });
    const falseClaim = structuredClone(result.control);
    falseClaim.evidence.requestContinuity.checks.push('proxy-hpa-removal');
    assert.throws(() =>
      prepareRuntimeQualification({
        candidate: f.operation.candidate,
        promoted: f.promoted,
        control: falseClaim,
        autoscaling: result.autoscaling,
        repository,
        sourceSha: sha,
        build: { runId: '123', runAttempt: 1 },
        safetyDigest: f.input.approval.safetyDigest,
      }),
    );
    if (retained) {
      const archive = {
        terminal: {
          protocol: 1,
          operationId: f.operation.operationId,
          inputHash: f.operation.inputHash,
          phase: 'terminal',
          outcome: 'failed',
          cleanupVerified: false,
        },
        armExpiry: f.facts.armExpiry,
        prepare: f.facts.prepare,
        upgrade: f.facts.upgrade,
        reportSha256: qualificationHash(f.facts.upgrade),
      };
      const original = structuredClone(archive),
        recovery = driver(f);
      const recovered = await recoverRetainedQualification(f.operation, archive, recovery.api, async () => {}, {
        now: f.now,
      });
      assert.deepEqual(recovered, result);
      assert.deepEqual(
        recovery.calls,
        ['settle', 'cleanup', 'verifyCleanup'],
        'No rollout or fixture creation is repeated',
      );
      assert.deepEqual(archive, original, 'The failed operation and its observed report remain unchanged');
      const registry = {
        metadata: { uid: archive.armExpiry.identity },
        record: {
          closed: true,
          cleanupVerified: true,
          acceptedWorkSettled: true,
          phase: 'cleaned',
          retainedCleanup: { phase: 'quarantined', healthy: false },
          workers: [
            { phase: 'prepare', closed: true },
            { phase: 'upgrade', closed: true },
            { phase: 'settle', closed: true, failed: true },
          ],
          testPhases: { prepare: { state: 'acknowledged' }, upgrade: { state: 'acknowledged' } },
          processes: [],
          fixtureFolder: { relativePath: 'owned' },
          namespaceUid: 'retained-namespace',
          actor: { namespace: 'runners', name: 'old-actor' },
          creationNonce: 'nonce',
          retainedApplication: { uid: 'app-uid' },
        },
      };
      const application = {
        object: { metadata: { uid: 'app-uid', resourceVersion: '1' } },
        record: {
          nonce: 'nonce',
          namespaceUid: 'retained-namespace',
          phase: 'quarantined',
          lastOperationId: f.operation.operationId,
          lastReceipt: { healthy: false },
        },
      };
      const writes = [],
        state = {
          operation: f.operation,
          settings: { runnerNamespace: 'runners' },
          read: async () => ({
            object: structuredClone({ metadata: registry.metadata }),
            record: structuredClone(registry.record),
          }),
          namespace: async () => ({ metadata: { uid: 'retained-namespace' } }),
          api: {
            json: async (method) => {
              assert.equal(method, 'GET');
              return null;
            },
          },
          change: async (transform) => {
            const next = structuredClone(registry.record);
            await transform(next);
            registry.record = next;
            writes.push('registry');
          },
          application: {
            read: async () => structuredClone(application),
            change: async (transform, expected) => {
              assert.deepEqual(expected, application.object);
              await transform(application.record);
              writes.push('application');
            },
          },
        };
      const plan = await inspectRetainedCleanupRecovery(state, archive, { now: f.now(), deadlineAt: f.now() + 60000 });
      assert.deepEqual(writes, []);
      state.api.json = async () => ({ metadata: { uid: 'live-actor' } });
      await assert.rejects(
        inspectRetainedCleanupRecovery(state, archive, { now: f.now(), deadlineAt: plan.deadlineAt }),
        /physically absent/,
      );
      state.api.json = async () => null;
      await assert.rejects(
        beginRetainedCleanupRecovery(
          state,
          archive,
          { ...plan, applicationUid: 'foreign' },
          {
            now: f.now(),
            persistIntent: async () => writes.push('intent'),
          },
        ),
        /changed after inspection/,
      );
      assert.deepEqual(writes, []);
      await beginRetainedCleanupRecovery(state, archive, plan, {
        now: f.now(),
        persistIntent: async () => writes.push('intent'),
      });
      assert.deepEqual(writes, ['intent', 'registry', 'application']);
      assert.equal(registry.record.retainedRecovery.previousCleanup.phase, 'quarantined');
      assert.equal(registry.record.cleanupVerified, false);
      assert.equal(registry.record.phase, 'settled');
      assert.equal(application.record.phase, 'owned');
      assert.equal(application.record.owner.inputHash, f.operation.inputHash);
      assert.equal(archive.terminal.outcome, 'failed');
      await assert.rejects(
        beginRetainedCleanupRecovery(state, archive, plan, {
          now: f.now(),
          persistIntent: async () => writes.push('replay'),
        }),
      );
      assert.deepEqual(writes, ['intent', 'registry', 'application']);
      for (const mutate of [
        (a) => {
          a.terminal.failedPhase = 'upgrade';
        },
        (a) => {
          a.upgrade.workflow.failures.push({ status: 502 });
        },
        (a) => {
          a.upgrade.readiness.minimumReady.execution = 1;
          a.reportSha256 = qualificationHash(a.upgrade);
        },
        (a) => {
          a.prepare.retainedApplication.namespaceUid = '';
        },
      ]) {
        const bad = structuredClone(archive),
          untouched = driver(f);
        mutate(bad);
        await assert.rejects(
          recoverRetainedQualification(f.operation, bad, untouched.api, async () => {}, { now: f.now }),
        );
        assert.deepEqual(untouched.calls, [], 'Invalid archived evidence cannot authorize cleanup');
      }
      // Both report validation and certificate compilation must happen before
      // cleanup is allowed to discard a failed attempt's fixtures.
      const pooled = qualificationOperation({
        ...f.input,
        approval: { ...f.input.approval, executionPoolsEnabled: true },
      });
      for (const [operation, fault] of [
        [f.operation, 'report'],
        [pooled, 'layout'],
        [pooled, 'parallel-proof'],
      ]) {
        const facts = structuredClone(f.facts);
        for (const report of Object.values(facts)) report.inputHash = operation.inputHash;
        if (fault === 'report') facts.upgrade.readiness.minimumReady.execution = 1;
        if (fault === 'layout') delete facts.upgrade.outcomes.executionPools;
        if (fault === 'parallel-proof') {
          facts.upgrade.outcomes.executionPools = true;
          facts.upgrade.outcomes.executionPool = { protocol: 1, phase: 'incomplete' };
        }
        Object.assign(facts.verifyCleanup.retainedApplication, {
          phase: 'quarantined',
          healthy: false,
          dataCleaned: false,
        });
        const rejected = driver({ ...f, facts }),
          decisions = [],
          states = [];
        const rejectCleanup = rejected.api.cleanup;
        rejected.api.cleanup = async (input, decision) => {
          decisions.push(decision.qualificationPassed);
          return rejectCleanup(input);
        };
        await assert.rejects(
          executeRuntimeQualification(operation, rejected.api, async (state) => states.push(state), {
            now: () => scalingStart + 3000,
          }),
          /Qualification failed/,
        );
        assert.deepEqual(decisions, [false]);
        assert.equal(states.at(-1).cleanupVerified, true);
      }
    }
  });

test('focused policy evidence is validated inside the real rollout with fresh samples, ready floors and successful traffic', () => {
  const f = fixture();
  const operation = { ...f.operation, qualification: { tier: 'focused' } };
  const report = {
    ...structuredClone(f.facts.upgrade),
    capacity: {
      initial: { proxy: 2, execution: 2, backend: 1, web: 1, autoscaler: 1 },
      final: { proxy: 4, execution: 3, backend: 1, web: 1, autoscaler: 1 },
    },
    finalApplicationPods: 10,
  };
  delete report.outcomes.independence;
  report.outcomes.finalAutoscaler = {
    ...report.outcomes.initialAutoscaler,
    sampleAt: report.outcomes.initialAutoscaler.sampleAt + 1,
  };
  assert.doesNotThrow(() => assertOrdinaryProviderReport(report, operation));
  assert.throws(() => assertProviderAutoscalingReport(report, operation), /with its rollout/);
  const recovering = structuredClone(report);
  recovering.readiness.minimumReady.proxy = 1;
  assert.doesNotThrow(() => assertOrdinaryProviderReport(recovering, operation));
  for (const change of [
    (x) => {
      x.capacity.final.proxy = 5;
      x.finalApplicationPods = 11;
    },
    (x) => {
      x.capacity.final.execution = 5;
      x.finalApplicationPods = 12;
    },
    (x) => {
      delete x.capacity.final;
    },
    (x) => {
      x.finalApplicationPods = 7;
    },
    (x) => {
      x.capacity.final.foreign = 1;
      x.finalApplicationPods = 11;
    },
    (x) => {
      x.outcomes.finalAutoscaler.sampleAt = x.outcomes.initialAutoscaler.sampleAt;
    },
    (x) => {
      x.readiness.minimumReady.proxy = 0;
    },
    (x) => {
      x.readiness.minimumReady.execution = 1;
    },
    (x) => {
      x.capacity.final.proxy = 1;
      x.finalApplicationPods = 7;
    },
    (x) => {
      x.outcomes.initialAutoscaler.sampleAt = String(x.outcomes.initialAutoscaler.sampleAt);
    },
    (x) => {
      x.outcomes.initialAutoscaler.policyDigest = 'changed';
    },
    (x) => {
      x.workflow.samples = 0;
    },
    (x) => {
      x.web.failures.push('unavailable');
    },
    (x) => {
      x.outcomes.independence = { invented: true };
    },
  ]) {
    const invalid = structuredClone(report);
    change(invalid);
    assert.throws(() => assertOrdinaryProviderReport(invalid, operation));
  }
});

test('production action invokes the normal command once with bound inputs and publishes only a sanitized success', async (t) => {
  const { f, packet } = await qualifiedFixture();
  const manifest = promoteStudioServerReleaseManifest(packet.candidate, { promotionEvidence: evidence });
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'rivet-qualified-deploy-'));
  const privateStore = await fs.mkdtemp(path.join(os.tmpdir(), 'rivet-qualified-deploy-store-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  t.after(() => fs.rm(privateStore, { recursive: true, force: true }));
  const identity = { context: 'production', namespace: 'rivet', release: 'rivet' };
  const adapter = 'throw Error("should only be executed by the normal deployment command");';
  const installation = path.join(privateStore, 'installation');
  await fs.mkdir(installation);
  await fs.writeFile(path.join(installation, 'adapter.mjs'), adapter);
  const entry = { script: 'adapter.mjs', sha256: `sha256:${createHash('sha256').update(adapter).digest('hex')}` };
  const policyFile = path.join(installation, 'policy.json');
  await fs.writeFile(
    policyFile,
    JSON.stringify({ formatVersion: 1, ...identity, namespaceUid: 'production-ns', backup: entry, acceptance: entry }),
  );
  const valuesFile = path.join(directory, 'values.yaml');
  await fs.writeFile(valuesFile, 'private: never-upload');
  const operation = {
    ...structuredClone(f.operation),
    candidate: { sourceSha: sha, images: manifest.images, chartDigest: manifest.chart.contentDigest },
  };
  operation.installed.valuesDigest = `sha256:${createHash('sha256')
    .update(await fs.readFile(valuesFile))
    .digest('hex')}`;
  const digest = getStudioServerReleaseManifestDigest(manifest, { requirePromoted: true });
  let calls = 0;
  const args = {
    root: directory,
    packet: directory,
    operation,
    manifest,
    digest,
    sourceSha: sha,
    identity,
    valuesFile,
    policyFile,
    privateStore,
    run: async (_bin, argv) => {
      calls++;
      assert.ok(argv[0].endsWith('deploy-kubernetes-release.mjs'));
      assert.ok(!argv.includes('--preflight-only'));
      assert.equal(argv[argv.indexOf('--expected-installed-settings-digest') + 1], operation.installed.settingsDigest);
      assert.equal(await fs.readFile(argv[argv.indexOf('--values') + 1], 'utf8'), 'private: never-upload');
      await fs.writeFile(
        path.join(directory, 'private-deployment/deployment-result.json'),
        JSON.stringify({
          state: 'complete',
          candidateManifestDigest: digest,
          outcome: { infrastructure: 'applied', autoscaling: 'verified', application: 'passed' },
        }),
      );
    },
    runGuardedRelease: ({ program, args: commandArgs, options, run }) => run(program, commandArgs, options),
  };
  for (const change of [
    (x) => {
      x.sourceSha = '1'.repeat(40);
    },
    (x) => {
      x.digest = `sha256:${'2'.repeat(64)}`;
    },
    (x) => {
      x.operation.installed.namespaceUid = 'other-namespace';
    },
    (x) => {
      x.operation.installed.valuesDigest = `sha256:${'3'.repeat(64)}`;
    },
    (x) => {
      x.operation.candidate.images.api.digest = `sha256:${'4'.repeat(64)}`;
    },
    (x) => {
      x.operation.tooling = {
        sourceSha: 'e'.repeat(40),
        runId: '42',
        runAttempt: 1,
        publicationDigest: 'sha256:' + 'f'.repeat(64),
        applicationInputsDigest: 'sha256:' + '1'.repeat(64),
      };
    },
  ]) {
    const invalid = { ...args, operation: structuredClone(operation) };
    invalid.packet = await fs.mkdtemp(path.join(directory, 'invalid-'));
    change(invalid);
    await assert.rejects(deployQualifiedRelease(invalid));
    assert.equal(calls, 0);
  }
  const preflightPacket = await fs.mkdtemp(path.join(directory, 'preflight-'));
  let preflightCalls = 0;
  const preflight = {
    ...args,
    packet: preflightPacket,
    privateStore: undefined,
    preflightOnly: true,
    evidenceBucket: 'fixture-evidence',
    cloudEvidence: ({ bucket, prefix }) => {
      assert.equal(bucket, 'fixture-evidence');
      assert.ok(prefix.startsWith(`production-preflight/${operation.operationId}/`));
      return {
        acquire: () => assert.fail('Read-only preflight must not acquire a production admission fence'),
        saveDirectory: async (artifacts) => assert.equal(artifacts, path.join(preflightPacket, 'private-preflight')),
      };
    },
    run: async (_bin, argv) => {
      preflightCalls++;
      assert.ok(argv.includes('--preflight-only'));
      assert.ok(!argv.includes('--confirm'));
      await fs.writeFile(
        path.join(preflightPacket, 'private-preflight/deployment-preflight.json'),
        JSON.stringify({
          passed: true,
          workloadMutations: false,
          applicationJourneysRun: false,
          candidateManifestDigest: digest,
          installedManifestDigest: operation.predecessorManifestDigest,
          namespaceUid: operation.installed.namespaceUid,
        }),
      );
    },
  };
  const checked = await deployQualifiedRelease(preflight);
  assert.equal(checked.status, 'preflight-passed');
  assert.equal(checked.workloadMutations, false);
  assert.equal(preflightCalls, 1);
  assert.equal(calls, 0);
  await assert.rejects(fs.stat(path.join(privateStore, operation.operationId)), { code: 'ENOENT' });
  await assert.rejects(fs.stat(path.join(preflightPacket, 'private-deployment')), { code: 'ENOENT' });
  await assert.rejects(deployQualifiedRelease(preflight), { code: 'EEXIST' });
  const result = await deployQualifiedRelease(args);
  assert.equal(result.status, 'deployed');
  assert.equal(calls, 1);
  assert.ok(!JSON.stringify(result).includes('private'));
  const saved = path.join(privateStore, operation.operationId, 'receipts');
  assert.equal(await fs.readFile(path.join(saved, 'values.yaml'), 'utf8'), 'private: never-upload');
  assert.equal(await fs.readFile(path.join(saved, 'private-installation-policy/backup.mjs'), 'utf8'), adapter);
  const newCheckoutPacket = await fs.mkdtemp(path.join(directory, 'retry-'));
  await assert.rejects(deployQualifiedRelease({ ...args, packet: newCheckoutPacket }), { code: 'EEXIST' });
  assert.equal(calls, 1, 'Fresh checkout packets cannot replay the durable production attempt');
  await assert.rejects(deployQualifiedRelease(args), { code: 'EEXIST' });
  assert.equal(calls, 1);
  const failedPacket = await fs.mkdtemp(path.join(directory, 'failed-'));
  let failedCalls = 0;
  let evidenceWrites = 0;
  const failed = {
    ...args,
    packet: failedPacket,
    operation: { ...operation, operationId: 'rivet-q-999-1' },
    evidenceBucket: 'fixture-evidence',
    cloudEvidence: () => ({
      acquire: async () => {},
      saveDirectory: async () => {
        if (++evidenceWrites === 2) throw Error('private evidence upload failed');
      },
    }),
    run: async () => {
      failedCalls++;
      throw Error('private stderr: uncertain write');
    },
  };
  await assert.rejects(deployQualifiedRelease(failed), (error) => {
    assert.ok(error instanceof AggregateError);
    assert.deepEqual(
      error.errors.map((item) => item.message),
      ['private stderr: uncertain write', 'private evidence upload failed'],
    );
    return true;
  });
  assert.equal(evidenceWrites, 2, 'Both private archival destinations are attempted without replaying the command');
  assert.match(
    await fs.readFile(path.join(privateStore, 'rivet-q-999-1/receipts/command-failure.log'), 'utf8'),
    /uncertain write/,
  );
  assert.match(
    await fs.readFile(path.join(failedPacket, 'private-deployment/command-failure.log'), 'utf8'),
    /private stderr/,
  );
  await assert.rejects(deployQualifiedRelease(failed), { code: 'EEXIST' });
  assert.equal(failedCalls, 1);
});

test('one-proxy full eviction stress is rejected before provider setup', () => {
  const f = fixture();
  f.input.installed.baseline.proxy = 1;
  f.input.installed.qualificationValues = { resources: {}, postgres: {}, lifecycle: {} };
  f.input.approval.safetyDigest = '9'.repeat(64);
  f.input.approval.requestContinuityProfile = focusedContinuityProviderFacts().operation.requestContinuityProfile;
  f.input.approval.qualificationSuite = 'full';
  assert.throws(() => qualificationOperation(f.input), /full eviction stress needs spare proxy/);
});
