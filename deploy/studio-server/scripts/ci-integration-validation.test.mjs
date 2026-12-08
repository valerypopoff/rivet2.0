import assert from 'node:assert/strict';
import test from 'node:test';
import { integrationFixture } from './test-fixtures/ci-integration-validation.mjs';
import { assertCiRetainedValidation } from './lib/ci-retained-validation.mjs';
import { assertIntegrationReleaseEvidence } from './lib/ci-integration-validation.mjs';
import {
  assertStudioServerReleaseManifest,
  promoteStudioServerReleaseManifest,
} from './lib/studio-server-release-manifest.mjs';
import { assertRuntimeQualificationArtifacts } from './lib/runtime-qualification-publication.mjs';
import { assertHaUpgradeEvidence } from './lib/ha-release-evidence.mjs';

test('component proof remains explicit and cannot authorize a deployment', () => {
  const f = integrationFixture();
  assertCiRetainedValidation(f.receipt, f.publication, f.candidate);
  const promoted = promoteStudioServerReleaseManifest(
    {
      ...f.candidate,
      evidence: { ...f.candidate.evidence, integration: f.receipt },
    },
    { promotionEvidence: f.candidate.evidence.candidate },
  );
  assert.equal(promoted.evidence.ha, undefined);
  assert.equal(promoted.evidence.runtimeControl, undefined);
  assertRuntimeQualificationArtifacts({
    candidate: f.candidate,
    promoted,
    repository: f.candidate.source.repository,
    sourceSha: f.candidate.source.sha,
    build: { runId: '123', runAttempt: 1 },
  });
  assert.throws(() => assertHaUpgradeEvidence(promoted, null), /overlap|runtime/i);
});

test('missing, skipped, mixed-source and incomplete component evidence is rejected', () => {
  const f = integrationFixture();
  for (const alter of [
    (r) => {
      r.outcome = 'failed';
    },
    (r) => {
      r.scope = 'deployment';
    },
    (r) => {
      r.binding.actorImage += '0';
    },
    (r) => {
      r.binding.images.api.digest = 'sha256:' + 'e'.repeat(64);
    },
    (r) => {
      r.binding.predecessor.sourceSha = 'e'.repeat(40);
    },
    (r) => {
      r.integration.sourceSha = 'e'.repeat(40);
    },
    (r) => {
      r.integration.runAttempt++;
    },
    (r) => {
      r.integration.jobs.browser = 'skipped';
    },
    (r) => {
      delete r.integration.jobs.deployment;
    },
    (r) => {
      r.integration.writerSettlement.processExitConfirmed = false;
    },
    (r) => {
      r.integration.writerSettlement.eventCompletionVerified = false;
    },
    (r) => {
      r.integration.writerSettlement.cancellationCoordinatorJoined = false;
    },
    (r) => {
      r.integration.writerSettlement.observationMs = 0;
    },
    (r) => {
      r.publication.packagedLifecycle.skipped = 1;
    },
    (r) => {
      r.publication.validationContract = 'retained-lifecycle-and-actor-recovery-v3';
    },
  ]) {
    const r = structuredClone(f.receipt);
    alter(r);
    assert.throws(() => assertIntegrationReleaseEvidence(r, f.candidate), String(alter));
    assert.throws(
      () =>
        assertStudioServerReleaseManifest({ ...f.candidate, evidence: { ...f.candidate.evidence, integration: r } }),
      String(alter),
    );
  }
});

test('component admission allows an isolated schema probe but never grants production compatibility', () => {
  const f = integrationFixture();
  const candidate = structuredClone(f.candidate);
  candidate.lineage.predecessor.managedWorkflowSchemaVersion--;
  const changed = integrationFixture(candidate);
  const promoted = promoteStudioServerReleaseManifest(
    { ...candidate, evidence: { ...candidate.evidence, integration: changed.receipt } },
    { promotionEvidence: candidate.evidence.candidate },
  );
  assert.doesNotThrow(() =>
    assertRuntimeQualificationArtifacts({
      candidate,
      promoted,
      repository: candidate.source.repository,
      sourceSha: candidate.source.sha,
      build: { runId: '123', runAttempt: 1 },
    }),
  );
  assert.throws(() => assertHaUpgradeEvidence(promoted, null));
});
