import assert from 'node:assert/strict';
import { haProofRunIdentity } from './ha-scenario-evidence.mjs';
import { CI_RETAINED_FIXTURE, assertCiBrowserExecution } from './ci-retained-validation.mjs';
import { assertCiKubernetesToolchain } from './ci-kubernetes-toolchain.mjs';
import { assertRuntimeUpgradePair } from './runtime-upgrade-qualification.mjs';
import { getStudioServerReleaseManifestDigest as digest } from './studio-server-release-manifest.mjs';

export const focusedScenarios = Object.freeze(['idle', 'recovery', 'browser']);

/** Purpose-specific evidence, never approval or a release publication. */
export function focusedInputBinding({ manifest, previous, scenario, recoveryInput }, env) {
  assert.ok(focusedScenarios.includes(scenario));
  assert.match(env.GITHUB_SHA, /^[a-f0-9]{40}$/);
  assert.match(env.APPLICATION_BUILD_RUN_ID, /^[1-9][0-9]*$/);
  assert.equal(manifest.evidence.candidate.runId, env.APPLICATION_BUILD_RUN_ID);
  if (scenario === 'browser') assertRuntimeUpgradePair(previous, manifest);
  if (recoveryInput) {
    assert.equal(scenario, 'recovery', 'Recovery candidate evidence cannot qualify another scenario');
    assert.equal(recoveryInput.protocol, 1);
    assert.equal(recoveryInput.purpose, 'retained-recovery-candidate');
    assert.equal(recoveryInput.releaseEligible, false);
    assert.deepEqual(recoveryInput.producer, {
      repository: manifest.source.repository,
      runId: env.APPLICATION_BUILD_RUN_ID,
      runAttempt: manifest.evidence.candidate.runAttempt,
      sourceSha: manifest.source.sha,
      conclusion: recoveryInput.producer.conclusion,
    });
    assert.ok(['success', 'failure'].includes(recoveryInput.producer.conclusion));
    assert.equal(recoveryInput.candidateManifestDigest, digest(manifest));
    assert.ok(Number.isSafeInteger(recoveryInput.artifact?.id) && recoveryInput.artifact.id > 0);
    assert.match(recoveryInput.artifact.digest, /^sha256:[a-f0-9]{64}$/);
  }
  return {
    protocol: 1,
    purpose: 'retained-diagnostic',
    coverage: scenario === 'browser' ? 'mixed-version-browser' : `single-release-${scenario}`,
    scenario,
    toolingSource: env.GITHUB_SHA,
    producer: haProofRunIdentity(env),
    applicationRunId: env.APPLICATION_BUILD_RUN_ID,
    applicationRunAttempt: manifest.evidence.candidate.runAttempt,
    candidateManifestDigest: digest(manifest),
    predecessorManifestDigest: scenario === 'browser' ? digest(previous) : null,
    fixture: CI_RETAINED_FIXTURE,
    ...(recoveryInput ? { recoveryInput } : {}),
  };
}

export function assertFocusedInputs(input, scenario, env) {
  assert.deepEqual(input.evidence, focusedInputBinding({ ...input, scenario }, env), 'Diagnostic inputs changed');
}

/** Metadata and physical cleanup are independent of a bare passing outcome. */
export function assertFocusedBrowserPrerequisite({ result, settlement, cleanup }, expected) {
  assert.equal(result.protocol, 0);
  assert.equal(result.releaseEligible, false);
  assert.equal(result.scenario, 'browser');
  assert.equal(result.outcome, 'passed');
  assert.equal(expected.coverage, 'mixed-version-browser');
  assert.equal(expected.purpose, 'retained-diagnostic');
  assert.deepEqual(result.evidence, expected, 'Wrong diagnostic input binding');
  assert.deepEqual(result.toolchain, assertCiKubernetesToolchain({ ...result.toolchain, actor: false }));
  assert.ok(result.clusterUid && result.namespaceUid && settlement.namespace);
  assert.equal(settlement.clusterUid, result.clusterUid);
  assert.equal(settlement.acceptedWorkSettled, true);
  assert.equal(cleanup.state, 'removed');
  assert.equal(cleanup.cluster, 'rivet-managed-release');
  assert.equal(cleanup.retainedLifecycle.clusterUid, result.clusterUid);
  assert.equal(cleanup.retainedLifecycle.namespace, settlement.namespace);
  assert.equal(cleanup.retainedLifecycle.settled, true);
  assert.deepEqual(cleanup.owner, { ...result.evidence.producer, scenario: 'upgrade' });
  assert.equal(cleanup.ids.length, 4);
  assert.equal(new Set(cleanup.ids).size, 4);
  assert.ok(cleanup.ids.every((id) => /^[a-f0-9]{64}$/.test(id)));
  assertCiBrowserExecution(result.result.browser, expected.predecessorManifestDigest);
  assert.ok(result.result.executionOwners?.originalPodUid && result.result.executionOwners.nextPodUid);
  assert.ok(
    result.result.handoff?.responseEnded &&
      result.result.handoff.recordingId &&
      result.result.handoff.responseBytes > 16384,
  );
  for (const traffic of [result.result.http, result.result.apps]) {
    assert.ok(traffic.samples > 0);
    assert.deepEqual(traffic.failures, []);
  }
  return result.evidence;
}
