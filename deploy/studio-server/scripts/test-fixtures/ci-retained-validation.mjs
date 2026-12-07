import { ciRetainedBinding } from '../lib/ci-retained-validation.mjs';
import { assertCiKubernetesToolchain, CI_KIND_VERSION } from '../lib/ci-kubernetes-toolchain.mjs';
import { focusedInputBinding } from '../lib/ci-retained-evidence.mjs';
import { stagingReleasePair } from './release-pair.mjs';
import { LEGACY_IDLE_OWNER_MANIFEST, LEGACY_IDLE_OWNER_POLICY } from '../lib/ha-browser-compatibility.mjs';

export function legacyReloadBrowserFixture(browser) {
  const result = structuredClone(browser);
  result.originalBuild = 'a'.repeat(64);
  result.reloads = result.iframeReloads = 1;
  result.acceptedRun.session = 'a'.repeat(24);
  result.postSaveRun.session = 'b'.repeat(24);
  result.postSaveRun.requestId = result.acceptedRun.requestId; // A reloaded client's counter restarts.
  result.postSaveRun.acceptedAt = 10;
  result.postSaveRun.completedAt = 11;
  result.compatibility = {
    policy: LEGACY_IDLE_OWNER_POLICY,
    predecessorManifestDigest: LEGACY_IDLE_OWNER_MANIFEST,
    beforeReloads: 0,
    beforeIframeReloads: 0,
    originalRecordingId: result.recordingIds[0],
    recordingVerifiedAt: 4,
    savedAt: 5,
    reloadedAt: 6,
    readyAt: 7,
    refreshedBuild: 'b'.repeat(64),
  };
  return result;
}

// Synthetic unit evidence only. The real producer reads these facts from the
// actor, Kubernetes and exact-ID Docker cleanup, never from this fixture.
export function ciValidationFixture(publication, candidate) {
  const binding = ciRetainedBinding(publication, candidate);
  return {
    protocol: 1,
    binding,
    outcome: 'passed',
    actorExitCode: 0,
    cleanup: {
      cluster: 'rivet-managed-release',
      state: 'removed',
      retainedLifecycle: { settled: true, clusterUid: 'unit-cluster' },
      ids: ['a', 'b', 'c', 'd'].map((s) => s.repeat(64)),
      owner: {
        repository: 'valerypopoff/rivet2.0',
        runId: publication.runId,
        runAttempt: publication.runAttempt,
        scenario: 'upgrade',
      },
    },
    scenario: {
      contract: binding.contract,
      outcome: 'passed',
      hostedQualification: false,
      candidateManifestDigest: binding.applicationManifestDigest,
      predecessorManifestDigest: binding.predecessor.manifestDigest,
      fixture: binding.fixture,
      namespaceUid: 'unit-namespace',
      clusterUid: 'unit-cluster',
      browser: {
        passed: true,
        runtime: { node: 'v24.22.1', playwright: '1.62.1', chromium: '1.2.3.4' },
        reloads: 0,
        iframeReloads: 0,
        outputs: true,
        savedByCandidate: true,
        newRun: true,
        recordingIds: ['first-recording', 'second-recording'],
        acceptedRun: {
          requestId: 'first-run',
          acceptedAt: 0,
          sentRuns: 1,
          sentResumes: 1,
          resumeClick: { at: 1 },
          resumedAt: 2,
          completedAt: 3,
        },
        postSaveRun: { requestId: 'next-run', acceptedAt: 4, sentRuns: 1, completedAt: 5 },
      },
      runtime: { node: 'v24.22.1', playwright: '1.62.1', chromium: '1.2.3.4' },
      recovery: {
        outcome: 'passed',
        namespaceUid: 'unit-namespace',
        deleteRequests: 1,
        physicalAbsenceVerified: true,
        writerSettlement: {
          protocol: 1,
          namespaceUid: 'unit-namespace',
          snapshotHash: 'a'.repeat(64),
          owners: [{ uid: 'unit-pod', incarnation: 'unit-incarnation', operationId: 'unit-operation' }],
        },
      },
      handoff: { responseEnded: true, recordingId: 'unit-recording', responseBytes: 17000 },
      idle: { retainedApplication: { phase: 'idle', namespaceUid: 'unit-namespace' } },
      reuse: { namespaceUid: 'unit-namespace', previousReceiptVerified: true },
      http: { samples: 1, failures: [] },
      apps: { samples: 1, failures: [] },
      toolchain: assertCiKubernetesToolchain({
        actor: true,
        kind: CI_KIND_VERSION,
        server: 'v1.36.4',
        client: 'v1.36.6+rivet.go1.27.4',
        helm: 'v3.22.1+rivet.go1.27.4',
      }),
    },
  };
}

export function focusedBrowserFixture() {
  const { previous, candidate: manifest } = stagingReleasePair();
  const env = {
    GITHUB_REPOSITORY: 'valerypopoff/rivet2.0',
    GITHUB_SHA: 'c'.repeat(40),
    GITHUB_RUN_ID: '456',
    GITHUB_RUN_ATTEMPT: '1',
    APPLICATION_BUILD_RUN_ID: '123',
  };
  const publication = {
    protocol: 1,
    validationContract: 'retained-lifecycle-v2',
    sourceSha: env.GITHUB_SHA,
    runId: '456',
    runAttempt: 1,
    actor: { image: 'ghcr.io/valerypopoff/rivet2.0-studio-server/qualification@sha256:' + 'c'.repeat(64) },
  };
  const fixture = ciValidationFixture(publication, manifest);
  const evidence = focusedInputBinding({ manifest, previous, scenario: 'browser' }, env);
  const input = { manifest, previous, evidence };
  const result = {
    protocol: 0,
    releaseEligible: false,
    scenario: 'browser',
    outcome: 'passed',
    evidence,
    clusterUid: 'unit-cluster',
    namespaceUid: 'unit-namespace',
    toolchain: { ...fixture.scenario.toolchain, actor: false, helm: 'v3.22.1', client: 'v1.36.6' },
    result: { ...fixture.scenario, executionOwners: { originalPodUid: 'old', nextPodUid: 'new' } },
  };
  const settlement = { clusterUid: result.clusterUid, namespace: 'test-namespace', acceptedWorkSettled: true };
  const cleanup = fixture.cleanup;
  cleanup.retainedLifecycle.namespace = settlement.namespace;
  return { input, env, records: { result, settlement, cleanup } };
}
