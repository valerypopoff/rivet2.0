import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { getStudioServerReleaseManifestDigest } from './studio-server-release-manifest.mjs';

// Only immutable release identity crosses the dispatch boundary. A digest is
// an additional constraint on the existing release checks, never an approval.
export function qualificationReleaseFields(scope) {
  const fields = {};
  for (const key of ['sourceSha', 'applicationSourceSha']) {
    assert.match(scope[key], /^[a-f0-9]{40}$/);
    fields[key] = scope[key];
  }
  for (const key of ['applicationBuildRunId', 'applicationBuildRunAttempt', 'toolingRunId', 'toolingRunAttempt']) {
    assert.ok(Number.isSafeInteger(scope[key]) && scope[key] > 0, 'Invalid release run or attempt: ' + key);
    fields[key] = scope[key];
  }
  for (const key of [
    'applicationInputsDigest',
    'predecessorManifestDigest',
    'publicationManifestDigest',
    'toolingPublicationDigest',
  ]) {
    assert.match(scope[key], /^sha256:[a-f0-9]{64}$/);
    fields[key] = scope[key];
  }
  return fields;
}

export function qualificationReleaseDigest(scope) {
  // The projection fixes key order for local approval and independent hosted observations.
  return (
    'sha256:' +
    createHash('sha256')
      .update(JSON.stringify(qualificationReleaseFields(scope)))
      .digest('hex')
  );
}

export function observedQualificationRelease({ build, candidate, promoted, tooling }) {
  return qualificationReleaseFields({
    sourceSha: tooling.sourceSha,
    applicationSourceSha: candidate.source.sha,
    applicationBuildRunId: Number(build.runId),
    applicationBuildRunAttempt: build.runAttempt,
    toolingRunId: Number(tooling.runId),
    toolingRunAttempt: tooling.runAttempt,
    applicationInputsDigest: tooling.applicationInputsDigest,
    predecessorManifestDigest: candidate.lineage.predecessor.manifestDigest,
    publicationManifestDigest: getStudioServerReleaseManifestDigest(promoted, { requirePromoted: true }),
    toolingPublicationDigest: tooling.publicationDigest,
  });
}

export function assertApprovedQualificationRelease(digest, artifacts) {
  if (qualificationReleaseDigest(observedQualificationRelease(artifacts)) !== digest)
    throw Object.assign(Error('Selected build, tooling or release manifests differ from the approved staging inputs'), {
      code: 'RIVET_QUALIFICATION_APPROVAL_MISMATCH',
    });
}
