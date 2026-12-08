import { stagingReleasePair } from './release-pair.mjs';
import { INTEGRATION_JOBS, CI_INTEGRATION_CONTRACT } from '../lib/ci-integration-validation.mjs';
import { joinIntegrationTooling } from '../../../../scripts/ci/finalize-qualification-tooling.mjs';

// Unit evidence only; real receipts are emitted by the required CI jobs.
export function integrationFixture(candidate = stagingReleasePair().candidate) {
  const publication = {
    protocol: 1,
    validationContract: CI_INTEGRATION_CONTRACT,
    sourceSha: candidate.source.sha,
    runId: '123',
    runAttempt: 1,
    actor: { image: 'ghcr.io/valerypopoff/rivet2.0-studio-server/qualification@sha256:' + 'a'.repeat(64) },
    janitor: {
      image: 'ghcr.io/valerypopoff/rivet2.0-studio-server/qualification-janitor@sha256:' + 'b'.repeat(64),
      runtimeSha256: 'c'.repeat(64),
    },
    packagedLifecycle: {
      contract: 'packaged-lifecycle-v1',
      sourceSha: candidate.source.sha,
      platform: 'linux',
      runtime: 'v24.22.1',
      outcome: 'passed',
      tests: 50,
      passed: 50,
      failed: 0,
      cancelled: 0,
      skipped: 0,
      todo: 0,
      outputSha256: 'd'.repeat(64),
    },
  };
  const integration = {
    protocol: 1,
    contract: 'deterministic-integration-v1',
    sourceSha: publication.sourceSha,
    runId: publication.runId,
    runAttempt: publication.runAttempt,
    jobs: Object.fromEntries(INTEGRATION_JOBS.map((k) => [k, 'success'])),
    writerSettlement: {
      contract: 'api-writer-settlement-v2',
      outcome: 'passed',
      runtime: 'v24.22.1',
      platform: 'linux',
      observationMs: 16000,
      writerSettlementProtocol: 1,
      processExitConfirmed: true,
      eventCompletionVerified: true,
      cancellationCoordinatorJoined: true,
    },
  };
  return { candidate, publication, integration, receipt: joinIntegrationTooling(integration, publication, candidate) };
}

export function compactBrowserFixture(candidate) {
  const browser = {
    passed: true,
    reloads: 0,
    iframeReloads: 0,
    lazyScreen: true,
    pinnedEditor: true,
    unsavedEdit: true,
    savedByCandidate: true,
    newRun: true,
    outputs: true,
    recordingOpened: true,
    oldWebPodsRemoved:
      JSON.stringify(candidate.images.web) !== JSON.stringify(candidate.lineage.predecessor.images.web),
    originalBuild: 'a'.repeat(64),
    candidateBuild: 'b'.repeat(64),
    recordingIds: ['first-recording', 'next-recording'],
    acceptedRun: {
      requestId: 'first',
      sentRuns: 1,
      acceptedAt: 1,
      completedAt: 4,
      sentResumes: 1,
      resumeClick: { at: 2 },
      resumedAt: 3,
    },
    postSaveRun: { requestId: 'next', sentRuns: 1, acceptedAt: 5, completedAt: 6 },
  };
  const image = candidate.lineage.predecessor.images.web;
  return {
    protocol: 1,
    browserContract: { protocol: 2, baseline: { sourceSha: candidate.lineage.predecessor.sourceSha, image } },
    predecessor: browser,
    oldest: { ...structuredClone(browser), image },
  };
}
