import { ciRetainedBinding } from '../lib/ci-retained-validation.mjs';
import { assertCiKubernetesToolchain, CI_KIND_VERSION } from '../lib/ci-kubernetes-toolchain.mjs';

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
        outputs: true,
        savedByCandidate: true,
        acceptedRun: { sentRuns: 1, sentResumes: 1, resumeClick: { at: 1 }, resumedAt: 2, completedAt: 3 },
      },
      runtime: { node: 'v24.22.1', playwright: '1.62.1', chromium: '1.2.3.4' },
      recovery: { outcome: 'passed', namespaceUid: 'unit-namespace', deleteRequests: 1, physicalAbsenceVerified: true },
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
