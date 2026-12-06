import assert from 'node:assert/strict';

// Approved December 6: already-loaded JavaScript in this exact predecessor
// cannot receive the idle-owner fix. This is not a caller-selectable bypass.
export const LEGACY_IDLE_OWNER_MANIFEST = 'sha256:551c7693c33ba701077d9b3fee097764a1b77b12f07b8ce20730966c1491b50b';
export const LEGACY_IDLE_OWNER_POLICY = 'legacy-idle-owner-save-reload-v1';

// Request counters belong to a client session and restart after a normal reload.
// Session aliases come from the observer's private HMAC, never a capability.
export function assertDistinctHaBrowserRuns(first, next) {
  for (const run of [first, next]) assert.ok(typeof run.requestId === 'string' && run.requestId);
  if (first.requestId !== next.requestId) return;
  assert.match(first.session ?? '', /^[a-f0-9]{24}$/);
  assert.match(next.session ?? '', /^[a-f0-9]{24}$/);
  assert.notEqual(first.session, next.session, 'A new run requires a distinct session/request identity');
}

export function needsLegacyHaBrowserReload(
  predecessorManifestDigest,
  previousWebDigest,
  currentWebDigest,
  pinnedBuild,
) {
  return (
    !pinnedBuild &&
    predecessorManifestDigest === LEGACY_IDLE_OWNER_MANIFEST &&
    /^sha256:[a-f0-9]{64}$/.test(previousWebDigest ?? '') &&
    /^sha256:[a-f0-9]{64}$/.test(currentWebDigest ?? '') &&
    previousWebDigest !== currentWebDigest
  );
}

/** Every consumer checks the exception against its own verified predecessor.
 * Old reports without an exception retain the original zero-reload contract. */
export function assertHaBrowserContinuity(browser, predecessorManifestDigest) {
  const compatibility = browser.compatibility;
  if (compatibility === undefined) {
    assert.equal(browser.reloads, 0);
    assert.equal(browser.iframeReloads, 0);
    return;
  }
  assert.equal(predecessorManifestDigest, LEGACY_IDLE_OWNER_MANIFEST);
  assert.equal(compatibility.predecessorManifestDigest, predecessorManifestDigest);
  assert.equal(compatibility.policy, LEGACY_IDLE_OWNER_POLICY);
  assert.equal(compatibility.beforeReloads, 0);
  assert.equal(compatibility.beforeIframeReloads, 0);
  assert.equal(browser.reloads, 1);
  assert.equal(browser.iframeReloads, 1);
  for (const flag of ['outputs', 'savedByCandidate', 'newRun']) assert.equal(browser[flag], true);
  assert.match(browser.originalBuild, /^[a-f0-9]{64}$/);
  assert.match(compatibility.refreshedBuild, /^[a-f0-9]{64}$/);
  assert.notEqual(compatibility.refreshedBuild, browser.originalBuild);
  if (browser.candidateBuild !== undefined) assert.equal(compatibility.refreshedBuild, browser.candidateBuild);
  assert.equal(browser.recordingIds.length, 2);
  assert.equal(new Set(browser.recordingIds).size, 2);
  assert.ok(browser.recordingIds.every((id) => typeof id === 'string' && id));
  assert.equal(compatibility.originalRecordingId, browser.recordingIds[0]);
  const first = browser.acceptedRun,
    next = browser.postSaveRun;
  for (const run of [first, next]) {
    assert.ok(typeof run.requestId === 'string' && run.requestId);
    assert.equal(run.sentRuns, 1);
    assert.ok(Number.isFinite(run.acceptedAt) && Number.isFinite(run.completedAt));
    assert.ok(run.completedAt >= run.acceptedAt && !run.error);
  }
  assertDistinctHaBrowserRuns(first, next);
  assert.match(first.session ?? '', /^[a-f0-9]{24}$/);
  assert.match(next.session ?? '', /^[a-f0-9]{24}$/);
  assert.notEqual(first.session, next.session, 'Reload must establish a new session');
  assert.equal(first.sentResumes, 1);
  assert.ok(first.resumedAt >= first.resumeClick?.at && first.completedAt >= first.resumedAt);
  for (const key of ['recordingVerifiedAt', 'savedAt', 'reloadedAt', 'readyAt'])
    assert.ok(Number.isFinite(compatibility[key]));
  assert.ok(first.completedAt <= compatibility.recordingVerifiedAt);
  assert.ok(first.completedAt <= compatibility.savedAt);
  assert.ok(compatibility.recordingVerifiedAt <= compatibility.reloadedAt);
  assert.ok(compatibility.savedAt <= compatibility.reloadedAt);
  assert.ok(compatibility.reloadedAt <= compatibility.readyAt && compatibility.readyAt <= next.acceptedAt);
}
