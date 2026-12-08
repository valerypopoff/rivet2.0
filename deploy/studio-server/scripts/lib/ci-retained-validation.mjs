import assert from 'node:assert/strict';
import { qualificationHash } from './runtime-qualification-execution.mjs';
import { getStudioServerReleaseManifestDigest } from './studio-server-release-manifest.mjs';
import { assertCiKubernetesToolchain } from './ci-kubernetes-toolchain.mjs';
import { assertHaBrowserContinuity, assertDistinctHaBrowserRuns } from './ha-browser-compatibility.mjs';
import { assertRetainedWriterSettlement } from './reusable-staging-cleanup.mjs';
import { CI_TOOLING_VALIDATION_CONTRACT, assertCiActorRecovery } from './ci-actor-recovery-validation.mjs';
import { CI_INTEGRATION_CONTRACT, assertCiIntegrationValidation } from './ci-integration-validation.mjs';

export const CI_RETAINED_CONTRACT = 'retained-lifecycle-v2';
export const CI_RETAINED_TIMEOUT_MS = 25 * 60000;
export function ciRetainedActorArguments(args) {
  assert.ok(Array.isArray(args));
  assert.ok(args.length === 4 || (args.length === 5 && args[4] === '--recovery-diagnostic'), 'Invalid actor arguments');
  const [binding, previous, candidate, artifactsDir] = args;
  assert.ok(binding && previous && candidate && artifactsDir);
  // A diagnostic may narrow the normal actor limit, never extend it.
  return {
    binding,
    previous,
    candidate,
    artifactsDir,
    timeoutMs: args.length === 5 ? 15 * 60000 : CI_RETAINED_TIMEOUT_MS,
  };
}
export const CI_RETAINED_TRAFFIC_INTERVAL_MS = 2000;
export const CI_RETAINED_MAX_TRAFFIC_SAMPLES = Math.floor(CI_RETAINED_TIMEOUT_MS / CI_RETAINED_TRAFFIC_INTERVAL_MS) + 1;
export const CI_RETAINED_FIXTURE = Object.freeze({
  name: 'compact-retained-v1',
  executionRequests: { cpu: '500m', memory: '1Gi' },
  backendReplicas: 1,
  proxyReplicas: 1,
  executionIdle: 1,
  executionTest: 2,
  maxActiveRunsPerPod: 4,
});
export function assertCiRetainedRuntime(runtime) {
  assert.equal(runtime.node, 'v24.22.1');
  assert.equal(runtime.playwright, '1.62.1');
  assert.match(runtime.chromium, /^\d+\.\d+\.\d+\.\d+$/);
  return runtime;
}

export function assertCiBrowserExecution(browser, predecessorManifestDigest) {
  assert.equal(browser.passed, true);
  for (const flag of ['savedByCandidate', 'outputs', 'newRun']) assert.equal(browser[flag], true);
  assertHaBrowserContinuity(browser, predecessorManifestDigest);
  assertCiRetainedRuntime(browser.runtime);
  const first = browser.acceptedRun,
    next = browser.postSaveRun;
  for (const run of [first, next]) {
    assert.ok(typeof run.requestId === 'string' && run.requestId);
    assert.equal(run.sentRuns, 1);
    assert.ok(
      Number.isFinite(run.acceptedAt) &&
        Number.isFinite(run.completedAt) &&
        run.completedAt >= run.acceptedAt &&
        !run.error,
    );
  }
  assert.equal(first.sentResumes, 1);
  assert.ok(Number.isFinite(first.resumeClick?.at) && Number.isFinite(first.resumedAt));
  assert.ok(first.resumedAt >= first.resumeClick.at && first.completedAt >= first.resumedAt);
  assertDistinctHaBrowserRuns(first, next);
  assert.equal(browser.recordingIds.length, 2);
  assert.ok(browser.recordingIds.every((id) => typeof id === 'string' && id));
  assert.equal(new Set(browser.recordingIds).size, 2);
  return browser;
}
export function ciRetainedBinding(publication, candidate) {
  assert.equal(publication.protocol, 1);
  assert.ok([CI_RETAINED_CONTRACT, CI_TOOLING_VALIDATION_CONTRACT].includes(publication.validationContract));
  assert.match(publication.sourceSha, /^[a-f0-9]{40}$/);
  assert.match(publication.runId, /^[1-9][0-9]*$/);
  assert.ok(Number.isSafeInteger(publication.runAttempt) && publication.runAttempt > 0);
  assert.match(
    publication.actor.image,
    /^ghcr\.io\/valerypopoff\/rivet2\.0-studio-server\/qualification@sha256:[a-f0-9]{64}$/,
  );
  assert.ok(candidate.lineage.predecessor, 'Compact lifecycle requires an actual promoted predecessor');
  assert.notDeepEqual(
    candidate.images,
    candidate.lineage.predecessor.images,
    'A same-image upgrade cannot prove the compact lifecycle',
  );
  return {
    contract: CI_RETAINED_CONTRACT,
    fixture: CI_RETAINED_FIXTURE,
    toolingSource: publication.sourceSha,
    toolingRunId: publication.runId,
    toolingRunAttempt: publication.runAttempt,
    publicationDigest: qualificationHash(publication),
    actorImage: publication.actor.image,
    applicationManifestDigest: getStudioServerReleaseManifestDigest(candidate),
    applicationSource: candidate.source.sha,
    images: candidate.images,
    chartDigest: candidate.chart.contentDigest,
    predecessor: candidate.lineage.predecessor,
  };
}

export function assertCiRetainedValidation(receipt, publication, candidate) {
  if (publication.validationContract === CI_INTEGRATION_CONTRACT)
    return assertCiIntegrationValidation(receipt, publication, candidate);
  assertCiRetainedComponent(receipt, publication, candidate);
  if (publication.validationContract === CI_TOOLING_VALIDATION_CONTRACT)
    assertCiActorRecovery(receipt.actorRecovery, publication, candidate);
  return receipt;
}

export function assertCiRetainedComponent(receipt, publication, candidate) {
  assert.equal(receipt.protocol, 1);
  assert.deepEqual(receipt.binding, ciRetainedBinding(publication, candidate));
  assert.equal(receipt.outcome, 'passed');
  const r = assertCiRetainedScenario(receipt.scenario, candidate);
  assert.equal(receipt.cleanup.cluster, 'rivet-managed-release');
  assert.equal(receipt.cleanup.state, 'removed');
  assert.equal(receipt.cleanup.ids.length, 4);
  assert.equal(new Set(receipt.cleanup.ids).size, 4);
  assert.equal(receipt.cleanup.retainedLifecycle.clusterUid, r.clusterUid);
  assert.equal(receipt.cleanup.retainedLifecycle.settled, true);
  assert.ok(receipt.cleanup.ids.every((id) => /^[a-f0-9]{64}$/.test(id)));
  assert.deepEqual(receipt.cleanup.owner, {
    repository: 'valerypopoff/rivet2.0',
    runId: publication.runId,
    runAttempt: publication.runAttempt,
    scenario: 'upgrade',
  });
  assert.equal(receipt.actorExitCode, 0);
  return receipt;
}

// The unpublished pilot enforces the same behavioral proof; only publication
// authority differs. It must not accept a producer's bare outcome string.
export function assertCiRetainedScenario(r, candidate) {
  assert.equal(r.contract, CI_RETAINED_CONTRACT);
  assert.equal(r.outcome, 'passed');
  assert.equal(r.hostedQualification, false);
  assert.equal(r.candidateManifestDigest, getStudioServerReleaseManifestDigest(candidate));
  assert.equal(r.predecessorManifestDigest, candidate.lineage.predecessor.manifestDigest);
  assert.deepEqual(r.fixture, CI_RETAINED_FIXTURE);
  assert.ok(r.namespaceUid && r.clusterUid && r.browser?.outputs && r.browser?.savedByCandidate);
  assert.ok(r.handoff?.responseEnded && r.handoff.recordingId && r.handoff.responseBytes > 16384);
  assert.equal(r.idle.retainedApplication.phase, 'idle');
  assert.equal(r.idle.retainedApplication.namespaceUid, r.namespaceUid);
  assert.equal(r.http.failures.length, 0);
  assert.equal(r.apps.failures.length, 0);
  assert.ok(r.http.samples > 0 && r.apps.samples > 0);
  assert.deepEqual(r.toolchain, assertCiKubernetesToolchain({ ...r.toolchain, actor: true }));
  assertCiRetainedRuntime(r.runtime);
  assert.equal(r.recovery.outcome, 'passed');
  assert.equal(r.recovery.namespaceUid, r.namespaceUid);
  assert.equal(r.recovery.deleteRequests, 1);
  assert.equal(r.recovery.physicalAbsenceVerified, true);
  const writers = r.recovery.writerSettlement;
  assertRetainedWriterSettlement(writers, r.namespaceUid);
  assert.match(writers.snapshotHash, /^[a-f0-9]{64}$/);
  assert.equal(r.reuse.namespaceUid, r.namespaceUid);
  assert.equal(r.reuse.previousReceiptVerified, true);
  assert.equal(r.browser.acceptedRun.sentRuns, 1);
  assert.equal(r.browser.acceptedRun.sentResumes, 1);
  assert.ok(r.browser.acceptedRun.resumedAt >= r.browser.acceptedRun.resumeClick.at);
  assert.ok(r.browser.acceptedRun.completedAt >= r.browser.acceptedRun.resumedAt && !r.browser.acceptedRun.error);
  // Existing publications retain their original v1 contract. New producers
  // unconditionally execute and emit the stronger second-run proof; checking
  // it must not make observation/closure of an older publication impossible.
  if (r.browser.postSaveRun !== undefined || r.browser.compatibility !== undefined)
    assertCiBrowserExecution(r.browser, r.predecessorManifestDigest);
  return r;
}
