import assert from 'node:assert/strict';
import { qualificationHash } from './runtime-qualification-execution.mjs';
import { getStudioServerReleaseManifestDigest } from './studio-server-release-manifest.mjs';

// This proves component integration and packaged tooling, never a deployment.
// Keep the older retained-lifecycle certificates readable under their own names.
export const CI_INTEGRATION_CONTRACT = 'component-integration-v4';
export const INTEGRATION_JOBS = Object.freeze([
  'build',
  'api',
  'web',
  'browser',
  'host',
  'repository',
  'deploymentCommand',
  'deployment',
]);

export function assertIntegrationRun(value, expected) {
  assert.equal(value?.protocol, 1);
  assert.equal(value.contract, 'deterministic-integration-v1');
  for (const key of ['sourceSha', 'runId', 'runAttempt']) assert.equal(value[key], expected[key], key);
  assert.match(value.sourceSha, /^[a-f0-9]{40}$/);
  assert.match(value.runId, /^[1-9][0-9]*$/);
  assert.ok(Number.isSafeInteger(value.runAttempt) && value.runAttempt > 0);
  assert.deepEqual(Object.keys(value.jobs).sort(), [...INTEGRATION_JOBS].sort());
  for (const key of INTEGRATION_JOBS) assert.equal(value.jobs[key], 'success', `${key} did not succeed`);
  const writer = value.writerSettlement;
  assert.equal(writer?.contract, 'api-writer-settlement-v2');
  assert.equal(writer.outcome, 'passed');
  assert.equal(writer.platform, 'linux');
  assert.equal(writer.writerSettlementProtocol, 1);
  assert.ok(writer.observationMs >= 16000);
  for (const key of ['processExitConfirmed', 'eventCompletionVerified', 'cancellationCoordinatorJoined'])
    assert.equal(writer[key], true, key);
  return value;
}

export function assertPackagedLifecycle(value, sourceSha) {
  assert.equal(value?.contract, 'packaged-lifecycle-v1');
  assert.equal(value.sourceSha, sourceSha);
  assert.equal(value.platform, 'linux');
  assert.equal(value.outcome, 'passed');
  assert.ok(Number.isSafeInteger(value.tests) && value.tests > 0);
  for (const key of ['failed', 'cancelled', 'skipped', 'todo']) assert.equal(value[key], 0, key);
  assert.equal(value.passed, value.tests);
  assert.match(value.outputSha256, /^[a-f0-9]{64}$/);
  return value;
}

export function integrationBinding(publication, candidate) {
  assert.equal(publication.validationContract, CI_INTEGRATION_CONTRACT);
  assert.equal(publication.protocol, 1);
  assertPackagedLifecycle(publication.packagedLifecycle, publication.sourceSha);
  assert.match(
    publication.actor.image,
    /^ghcr\.io\/valerypopoff\/rivet2\.0-studio-server\/qualification@sha256:[a-f0-9]{64}$/,
  );
  assert.match(
    publication.janitor.image,
    /^ghcr\.io\/valerypopoff\/rivet2\.0-studio-server\/qualification-janitor@sha256:[a-f0-9]{64}$/,
  );
  assert.match(publication.janitor.runtimeSha256, /^[a-f0-9]{64}$/);
  return {
    contract: CI_INTEGRATION_CONTRACT,
    toolingSource: publication.sourceSha,
    toolingRunId: publication.runId,
    toolingRunAttempt: publication.runAttempt,
    publicationDigest: qualificationHash(publication),
    actorImage: publication.actor.image,
    janitorImage: publication.janitor.image,
    applicationSource: candidate.source.sha,
    applicationBuild: candidate.evidence.candidate,
    applicationManifestDigest: getStudioServerReleaseManifestDigest({
      ...candidate,
      state: 'candidate',
      evidence: { candidate: candidate.evidence.candidate },
    }),
    images: candidate.images,
    chartDigest: candidate.chart.contentDigest,
    predecessor: candidate.lineage.predecessor,
  };
}

export function assertCiIntegrationValidation(receipt, publication, candidate) {
  assert.equal(receipt.protocol, 1);
  assert.equal(receipt.outcome, 'passed');
  assert.equal(receipt.scope, 'component-integration');
  assert.deepEqual(receipt.binding, integrationBinding(publication, candidate));
  assertIntegrationRun(receipt.integration, {
    sourceSha: publication.sourceSha,
    runId: publication.runId,
    runAttempt: publication.runAttempt,
  });
  return receipt;
}

// The manifest retains the exact publication and run receipt, rather than an
// unsubstantiated passed flag. It intentionally makes no HA/topology claim.
export function assertIntegrationReleaseEvidence(value, release) {
  assert.ok(value && typeof value === 'object', 'Component integration evidence is missing');
  assertCiIntegrationValidation(value, value.publication, release);
  return value;
}
