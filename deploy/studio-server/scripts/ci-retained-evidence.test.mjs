import assert from 'node:assert/strict';
import test from 'node:test';
import { assertFocusedInputs, assertFocusedBrowserPrerequisite } from './lib/ci-retained-evidence.mjs';
import { focusedBrowserFixture } from './test-fixtures/ci-retained-validation.mjs';

test('purpose-bound browser inputs cannot be replaced by a same-release check or a changed source, image or attempt', () => {
  const { input, env } = focusedBrowserFixture();
  assertFocusedInputs(input, 'browser', env);
  for (const update of [
    { GITHUB_SHA: 'd'.repeat(40) },
    { GITHUB_RUN_ATTEMPT: '2' },
    { APPLICATION_BUILD_RUN_ID: '789' },
  ])
    assert.throws(() => assertFocusedInputs(input, 'browser', { ...env, ...update }));
  assert.throws(() => assertFocusedInputs(input, 'idle', env));
  assert.throws(() => assertFocusedInputs({ ...input, previous: input.manifest }, 'browser', env));
  const changed = structuredClone(input);
  changed.manifest.images.web.digest = 'sha256:' + 'd'.repeat(64);
  assert.throws(() => assertFocusedInputs(changed, 'browser', env));
});

test('a diagnostic prerequisite needs distinct completed browser executions, actual toolchain and physical owned cleanup', () => {
  const { input, records } = focusedBrowserFixture();
  assert.deepEqual(assertFocusedBrowserPrerequisite(records, input.evidence), input.evidence);
  for (const change of [
    (r) => {
      r.result.releaseEligible = true;
    },
    (r) => {
      r.result.evidence.toolingSource = 'd'.repeat(40);
    },
    (r) => {
      r.result.evidence.producer.runAttempt = 2;
    },
    (r) => {
      r.result.evidence.fixture.backendReplicas = 2;
    },
    (r) => {
      r.result.result.browser.acceptedRun.sentResumes = 0;
    },
    (r) => {
      delete r.result.result.browser.postSaveRun.acceptedAt;
    },
    (r) => {
      r.result.result.browser.postSaveRun.requestId = r.result.result.browser.acceptedRun.requestId;
    },
    (r) => {
      r.result.result.browser.recordingIds[1] = r.result.result.browser.recordingIds[0];
    },
    (r) => {
      r.result.toolchain.server = 'v1.35.0';
    },
    (r) => {
      r.settlement.acceptedWorkSettled = false;
    },
    (r) => {
      r.cleanup.retainedLifecycle.namespace = 'other';
    },
    (r) => {
      r.cleanup.state = 'owned';
    },
    (r) => {
      r.cleanup.ids[3] = r.cleanup.ids[0];
    },
    (r) => {
      r.cleanup.owner.runId = '789';
    },
  ]) {
    const invalid = structuredClone(records);
    change(invalid);
    assert.throws(() => assertFocusedBrowserPrerequisite(invalid, input.evidence));
  }
});
