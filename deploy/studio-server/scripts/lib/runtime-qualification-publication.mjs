import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';
import {
  assertStudioServerReleaseManifest,
  getStudioServerReleaseManifestDigest,
} from './studio-server-release-manifest.mjs';
import {
  assertRuntimeControlEvidence,
  assertRuntimeAutoscalingEvidence,
  assertCooperativeAutoscalingEvidence,
} from './ha-release-evidence.mjs';
import { autoscalerPolicy, autoscalerPolicyDigest } from './execution-autoscaler.mjs';
import { assertSchemaCompatibilityEvidence } from './schema-compatibility-probe.mjs';
import { assertIntegrationReleaseEvidence } from './ci-integration-validation.mjs';

/** Publication consumes an existing successful main build; it never rebuilds
 * images, runs GCP tests, or turns a local functional report into a certificate.
 * Declarations are operator attestations backed by retained provider reports.
 * The report hash is provenance, not cryptographic proof of test execution. */
export function assertRuntimeQualificationBuild(run, { repository, sourceSha, runId }) {
  assert.match(String(runId), /^[1-9][0-9]*$/);
  assert.match(sourceSha, /^[a-f0-9]{40}$/);
  assert.equal(run.id.toString(), runId);
  assert.equal(run.repository?.full_name, repository);
  assert.equal(run.head_repository?.full_name, repository);
  assert.equal(run.head_sha, sourceSha);
  assert.equal(run.head_branch, 'main');
  assert.equal(run.path, '.github/workflows/studio-server-images.yml');
  assert.equal(run.status, 'completed');
  assert.equal(run.conclusion, 'success');
  assert.ok(['push', 'workflow_dispatch'].includes(run.event));
  assert.ok(Number.isSafeInteger(run.run_attempt) && run.run_attempt > 0);
  return { runId, runAttempt: run.run_attempt };
}

function observationTimestamp(value) {
  assert.ok(
    typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/.test(value),
    'Provider timestamps must be UTC ISO strings',
  );
  const time = Date.parse(value);
  assert.ok(
    Number.isFinite(time) && new Date(time).toISOString().slice(0, 19) === value.slice(0, 19),
    'Invalid provider timestamp',
  );
  return time;
}

function declaration(value, kind) {
  const keys = [
    'protocol',
    'provider',
    'scope',
    'outcome',
    'operationId',
    'projectId',
    'projectNumber',
    'reportSha256',
    'startedAt',
    'finishedAt',
    'cleanupVerified',
    'evidence',
    ...(value?.protocol === 2 ? ['temporaryEnvironment'] : []),
    ...(kind === 'autoscaling' ? ['policy'] : []),
  ];
  assert.ok(value && typeof value === 'object' && !Array.isArray(value));
  assert.deepEqual(Object.keys(value).sort(), [...keys].sort(), 'Provider declaration has missing or unknown fields');
  assert.ok([1, 2].includes(value.protocol));
  if (value.protocol === 2) {
    const cleanup = value.temporaryEnvironment;
    assert.deepEqual(
      Object.keys(cleanup).sort(),
      ['protocol', 'operationId', 'inputHash', 'cleanupVerified', 'verifiedAt', 'inventoryHash'].sort(),
      'Unknown temporary cleanup declaration fields',
    );
    assert.equal(cleanup.protocol, 1);
    assert.equal(cleanup.operationId, value.operationId);
    assert.match(cleanup.inputHash, /^[a-f0-9]{64}$/);
    assert.match(cleanup.inventoryHash, /^[a-f0-9]{64}$/);
    assert.equal(cleanup.cleanupVerified, true);
    assert.ok(observationTimestamp(cleanup.verifiedAt) >= observationTimestamp(value.finishedAt));
    assert.ok(observationTimestamp(cleanup.verifiedAt) <= Date.now());
  }
  assert.equal(value.provider, 'gke');
  assert.equal(value.scope, 'isolated-provider');
  assert.equal(value.outcome, 'passed');
  assert.equal(value.cleanupVerified, true, 'Settle and clean up the approved test operation before publication');
  assert.match(value.operationId, /^[a-z0-9][a-z0-9-]{2,79}$/);
  assert.match(value.projectId, /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/);
  assert.match(value.projectNumber, /^[1-9][0-9]{5,20}$/);
  assert.match(value.reportSha256, /^[a-f0-9]{64}$/);
  assert.ok(
    observationTimestamp(value.startedAt) < observationTimestamp(value.finishedAt),
    'Invalid provider observation window',
  );
  return value;
}

export function assertRuntimeQualificationArtifacts({
  candidate: input,
  promoted: built,
  repository,
  sourceSha,
  build,
}) {
  const candidate = assertStudioServerReleaseManifest(input);
  const promoted = assertStudioServerReleaseManifest(built, { requirePromoted: true });
  assert.equal(candidate.state, 'candidate');
  for (const release of [candidate, promoted]) {
    assert.equal(release.source.repository, repository);
    assert.equal(release.source.ref, 'refs/heads/main');
    assert.equal(release.source.sha, sourceSha);
    assert.equal(release.evidence.candidate.runId, build.runId);
    assert.equal(release.evidence.candidate.runAttempt, build.runAttempt);
  }
  for (const key of ['images', 'chart', 'lineage', 'database', 'createdAt'])
    assert.ok(isDeepStrictEqual(candidate[key], promoted[key]), `Build artifact mismatch: ${key}`);
  assert.equal(promoted.evidence.promotion.runId, build.runId);
  assert.equal(promoted.evidence.promotion.runAttempt, build.runAttempt);
  if (!promoted.evidence.ha) assertIntegrationReleaseEvidence(promoted.evidence.integration, promoted);
  const from = candidate.lineage?.predecessor?.managedWorkflowSchemaVersion;
  const schema = candidate.database.managedWorkflowSchema;
  assert.ok(Number.isSafeInteger(from) && from > 0, 'Runtime qualification requires a known predecessor schema');
  assert.ok(
    from >= schema.minimumRollbackCompatibleVersion,
    'The predecessor schema requires a maintenance cutover for this image pair.',
  );
  if (from !== schema.version) {
    // Old build certificates carry this proof. Component-only CI moves the
    // actual old/new storage probe into the isolated staging upgrade.
    if (promoted.evidence.ha)
      assertSchemaCompatibilityEvidence(promoted.evidence.ha.schemaCompatibility, candidate, from);
  }
  assert.ok(
    !promoted.evidence.runtimeControl && !promoted.evidence.runtimeAutoscaling,
    'This build is already qualified; inspect the existing publication instead of replacing it',
  );
  assert.match(candidate.lineage?.predecessor?.manifestDigest ?? '', /^sha256:[a-f0-9]{64}$/);
  return { candidate, promoted };
}

/** Same-run artifacts avoid GitHub dropping JSON job outputs as possible secrets.
 * This binds transport provenance; prepareRuntimeQualification still owns every
 * qualification, source, configuration and cleanup check. */
export function qualificationArtifactDeclarations(result, operation, { runId, runAttempt, candidate, tooling }) {
  assert.match(String(runId), /^[1-9][0-9]*$/);
  assert.ok(Number.isSafeInteger(runAttempt) && runAttempt > 0);
  const operationId = `rivet-q-${runId}-${runAttempt}`;
  assert.equal(result?.status, 'qualified');
  assert.equal(result.operationId, operationId);
  assert.equal(operation?.protocol, 1);
  assert.equal(operation.operationId, operationId);
  assert.equal(operation.sizingRequests, undefined);
  assert.match(operation.inputHash ?? '', /^[a-f0-9]{64}$/);
  assert.equal(result.inputHash, operation.inputHash);
  assert.equal(operation.candidate?.sourceSha, candidate.source.sha);
  assert.deepEqual(operation.candidate.images, candidate.images);
  assert.equal(operation.candidate.chartDigest, candidate.chart.contentDigest);
  assert.equal(operation.predecessorManifestDigest, candidate.lineage.predecessor.manifestDigest);
  assert.deepEqual(operation.tooling, tooling);
  for (const declaration of [result.control, result.autoscaling]) assert.equal(declaration?.operationId, operationId);
  return { control: result.control, autoscaling: result.autoscaling };
}

export function prepareRuntimeQualification(input) {
  const { candidate, promoted } = assertRuntimeQualificationArtifacts(input);
  const { control, autoscaling } = input;
  const c = declaration(control, 'control'),
    a = declaration(autoscaling, 'autoscaling');
  for (const key of ['operationId', 'projectId', 'projectNumber'])
    assert.equal(c[key], a[key], 'Provider operations differ');
  assert.equal(c.protocol, a.protocol);
  if (c.protocol === 2) assert.deepEqual(c.temporaryEnvironment, a.temporaryEnvironment);
  const runtimeControl = assertRuntimeControlEvidence(c.evidence, candidate, 'compact');
  if (!promoted.evidence.ha) {
    assert.ok(runtimeControl.browserCompatibility, 'Component-only CI requires actual staging browser compatibility');
    assert.ok(runtimeControl.qualification, 'Component-only CI requires the guarded staging qualification');
    if (candidate.lineage.predecessor.managedWorkflowSchemaVersion !== candidate.database.managedWorkflowSchema.version)
      assertSchemaCompatibilityEvidence(
        runtimeControl.schemaCompatibility,
        candidate,
        candidate.lineage.predecessor.managedWorkflowSchemaVersion,
      );
  }
  if (runtimeControl.protocol === 1)
    assert.ok(
      runtimeControl.edgeProfiles.includes('regional'),
      'Forward/reverse regional transfer is required for adoption',
    );
  const policyKeys = Object.keys(autoscalerPolicy({}));
  if (Object.hasOwn(a.policy, 'maxSurgeReplicas')) policyKeys.push('maxSurgeReplicas');
  assert.deepEqual(Object.keys(a.policy).sort(), policyKeys.sort(), 'Declare the complete scaling policy');
  const policy = autoscalerPolicy(a.policy);
  const runtimeAutoscaling = (
    [2, 3, 4, 5].includes(runtimeControl.protocol)
      ? assertCooperativeAutoscalingEvidence
      : assertRuntimeAutoscalingEvidence
  )(a.evidence, candidate, autoscalerPolicyDigest(policy));
  if (runtimeControl.qualification)
    assert.equal(
      runtimeControl.qualification.safetyDigest,
      input.safetyDigest,
      'Qualification does not match the committed runtime and infrastructure source',
    );
  assert.deepEqual(
    runtimeControl.qualification?.tooling,
    input.tooling,
    'Qualification tooling differs from the selected publication',
  );
  assert.deepEqual(
    runtimeAutoscaling.qualification?.tooling,
    input.tooling,
    'Autoscaling tooling differs from the selected publication',
  );
  if ([2, 3, 4, 5].includes(runtimeControl.protocol))
    assert.equal(
      runtimeControl.autoscalerPolicyDigest,
      runtimeAutoscaling.policyDigest,
      'Ordinary upgrade policy differs from autoscaling qualification',
    );
  if (runtimeControl.protocol === 5) {
    assert.equal(runtimeAutoscaling.protocol, 4, 'Focused rollout policy evidence version differs');
    for (const key of ['startedAt', 'finishedAt', 'reportSha256'])
      assert.equal(c[key], a[key], 'Focused policy evidence must describe the same observed rollout');
  }
  return {
    candidate: assertStudioServerReleaseManifest({
      ...candidate,
      evidence: {
        ...candidate.evidence,
        ...(promoted.evidence.ha ? { ha: promoted.evidence.ha } : {}),
        ...(promoted.evidence.integration ? { integration: promoted.evidence.integration } : {}),
        runtimeControl,
        runtimeAutoscaling,
      },
    }),
    expectedProductionDigest: getStudioServerReleaseManifestDigest(promoted, { requirePromoted: true }),
    predecessorDigest: candidate.lineage.predecessor.manifestDigest,
    publicationBaselineDigest: (candidate.lineage.publicationHead ?? candidate.lineage.predecessor).manifestDigest,
    declarations: {
      control: { ...c, evidence: runtimeControl },
      autoscaling: { ...a, evidence: runtimeAutoscaling, policy },
    },
  };
}

export function assertRuntimeQualificationPointer(current, expectedDigest) {
  assert.match(expectedDigest, /^sha256:[a-f0-9]{64}$/);
  assert.equal(
    getStudioServerReleaseManifestDigest(current, { requirePromoted: true }),
    expectedDigest,
    'Production publication pointer changed; do not replace a newer or uncertain release',
  );
}
