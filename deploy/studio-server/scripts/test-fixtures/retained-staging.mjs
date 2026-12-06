import { fixture, operation, settings } from './reusable-staging.mjs';
import { sharedStagingSettings } from './shared-staging.mjs';
import { ReusableStagingState, reusableStagingSettings } from '../lib/reusable-staging-state.mjs';
import { qualificationHash } from '../lib/runtime-qualification-execution.mjs';
import { stagingIsolationObjects } from '../lib/staging-isolation-policy.mjs';
const previous = 'sha256:' + 'a'.repeat(64),
  candidate = 'sha256:' + 'b'.repeat(64);
export async function retained(t, executionProfile, shared = false) {
  const configuration = reusableStagingSettings({
    ...(shared ? sharedStagingSettings() : settings()),
    qualificationSuite: 'focused',
    hostname: 'retained.qualification.example.test',
    retainedApplication: {
      protocol: 1,
      namespace: 'rivet-staging-persistent',
      recordName: 'rivet-staging-application',
    },
    ...(executionProfile ? { executionProfile } : {}),
  });
  const f = await fixture(t, operation(), { configuration });
  if (shared)
    for (const object of stagingIsolationObjects(configuration)) {
      const resource =
        object.kind === 'ValidatingAdmissionPolicy'
          ? 'validatingadmissionpolicies'
          : 'validatingadmissionpolicybindings';
      f.store(`/apis/admissionregistration.k8s.io/v1/${resource}/${object.metadata.name}`, object);
    }
  const make = (id, predecessor = previous, releases = {}) => {
    const { inputHash: _hash, ...original } = operation();
    const input = {
      ...original,
      projectId: configuration.projectId,
      projectNumber: configuration.projectNumber,
      staging: { ...original.staging, ...(shared ? { productionExclusion: configuration.productionExclusion } : {}) },
      operationId: id,
      retainedApplication: configuration.retainedApplication,
      ...(executionProfile ? { stagingExecutionProfile: executionProfile } : {}),
      predecessorManifestDigest: predecessor,
      candidateManifestDigest: candidate,
      ...releases,
    };
    return new ReusableStagingState(f.api, configuration, { ...input, inputHash: qualificationHash(input) });
  };
  return { ...f, make, state: make('rivet-q-123-1') };
}
