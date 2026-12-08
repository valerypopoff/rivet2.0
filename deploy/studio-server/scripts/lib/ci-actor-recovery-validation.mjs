import assert from 'node:assert/strict';
import { qualificationHash } from './runtime-qualification-execution.mjs';
import { getStudioServerReleaseManifestDigest } from './studio-server-release-manifest.mjs';

export const CI_TOOLING_VALIDATION_CONTRACT = 'retained-lifecycle-and-actor-recovery-v3';
export const CI_ACTOR_RECOVERY_CONTRACT = 'packaged-actor-recovery-v1';
// Includes cold setup and both normal actor retirements inside the existing
// eighteen-minute CI job, retaining its separate two-minute cleanup reserve.
export const CI_ACTOR_RECOVERY_PROOF_MAX_MS = 780000;
export function assertCiActorRecovery(proof, publication, candidate) {
  assert.equal(proof?.contract, CI_ACTOR_RECOVERY_CONTRACT);
  assert.equal(proof.protocol, publication.protocol);
  assert.equal(proof.outcome, 'passed');
  assert.equal(proof.sourceSha, publication.sourceSha);
  assert.equal(proof.publicationDigest, qualificationHash(publication));
  assert.equal(proof.applicationManifestDigest, getStudioServerReleaseManifestDigest(candidate));
  assert.ok(
    Number.isSafeInteger(proof.elapsedMs) && proof.elapsedMs > 0 && proof.elapsedMs <= CI_ACTOR_RECOVERY_PROOF_MAX_MS,
  );
  assert.equal(proof.actorImage, publication.actor.image);
  assert.equal(proof.janitorImage, publication.janitor.image);
  assert.equal(proof.janitorRuntimeSha256, publication.janitor.runtimeSha256);
  assert.match(proof.janitorRuntimeSha256, /^[a-f0-9]{64}$/);
  assert.match(proof.driverBundleSha256, /^[a-f0-9]{64}$/);
  assert.equal(proof.runId, publication.runId);
  assert.equal(proof.runAttempt, publication.runAttempt);
  assert.ok(proof.clusterUid && proof.cluster && proof.cluster !== 'rivet-managed-release');
  assert.equal(proof.provider, 'kind-controller-boundary');
  assert.equal(proof.cleanup.state, 'removed');
  assert.ok(
    Number.isSafeInteger(proof.cleanup.elapsedMs) && proof.cleanup.elapsedMs >= 0 && proof.cleanup.elapsedMs <= 120000,
  );
  assert.equal(proof.cleanup.ids.length, 2);
  assert.equal(new Set(proof.cleanup.ids).size, 2);
  assert.ok(proof.cleanup.ids.every((id) => /^[a-f0-9]{64}$/.test(id)));
  assert.equal(proof.cases.length, 2);
  assert.deepEqual(proof.cases.map((c) => c.disposition).sort(), ['held', 'idle']);
  for (const c of proof.cases) {
    for (const key of [
      'operationId',
      'registryUid',
      'namespaceUid',
      'actorJobUid',
      'actorPodUid',
      'actorNodeUid',
      'cleanupOwnerUid',
    ])
      assert.ok(typeof c[key] === 'string' && c[key]);
    assert.equal(c.dispatches, 1);
    assert.equal(c.qualificationOutcome, 'failed');
    assert.equal(c.handoffComplete, c.disposition === 'idle');
    if (c.disposition === 'held') assert.equal(c.holdBoundary, 'application-settlement');
    assert.equal(c.originalActorAbsent, true);
    assert.equal(c.originalJobAbsent, true);
    assert.equal(c.orphanedChildProved, true);
    assert.equal(c.replayed, false);
    assert.equal(c.recordingsPreserved, true);
    assert.equal(c.preemptionReason, 'Preempted');
    assert.ok(Number.isSafeInteger(c.recoveryMs) && c.recoveryMs > 0 && c.recoveryMs <= 600000);
    assert.match(c.receiptSha256, /^[a-f0-9]{64}$/);
    assert.equal(c.originalAdmissionClosed, c.disposition === 'idle');
  }
  assert.equal(new Set(proof.cases.map((c) => c.actorPodUid)).size, 2);
  for (const c of proof.cases) assert.match(c.driverBundleSha256, /^[a-f0-9]{64}$/);
  assert.equal(proof.driverBundleSha256, qualificationHash(proof.cases.map((c) => c.driverBundleSha256)));
  return proof;
}
