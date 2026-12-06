import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { ordinaryRuntimeReplicaBounds, qualificationProxyMinimum } from './ha-release-evidence.mjs';
import { assertHaRetirement } from './ha-rolling-upgrade.mjs';
import {
  continuityChecks,
  requestContinuityProfile,
  continuityProfileDigest,
  continuityRequestTiming,
  continuityStages,
  STEADY_DEADLINE_STAGE,
  NEAR_DEADLINE_TARGET_MS,
} from './request-continuity.mjs';

const hash = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const unique = (values) => assert.equal(new Set(values).size, values.length, 'Duplicate continuity identity');
const timestamp = (value) => {
  assert.match(value, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
  const t = Date.parse(value);
  assert.ok(Number.isFinite(t));
  return t;
};
const nonempty = (value) => {
  assert.ok(typeof value === 'string' && value.length > 0);
  return value;
};

/** An explicitly selected operation needs real full-body, transport, recording
 * and lifecycle observations. Existing short-request certificates cannot pass. */
export function assertContinuityProviderFacts(report, operation, kind, observeCheck) {
  if (!operation.requestContinuityProfile) {
    assert.equal(report.requestContinuity, undefined);
    return;
  }
  const focused = operation.qualification?.tier === 'focused';
  let firstCheckError;
  const verify = (name, fn) => {
    try {
      fn();
    } catch (error) {
      observeCheck?.(name, 'failed');
      if (!observeCheck) throw error;
      firstCheckError ??= error;
      return;
    }
    observeCheck?.(name, 'passed');
  };
  if (focused) assert.equal(kind, 'upgrade', 'Focused continuity is observed in the real rollout');
  const facts = report.requestContinuity;
  assert.equal(facts?.protocol, focused ? 6 : 2, 'Missing complete request continuity observations');
  assert.deepEqual(facts.profile, operation.requestContinuityProfile);
  const adopted = !!requestContinuityProfile(operation.installed.qualificationValues);
  assert.equal(facts.bootstrap, adopted ? 'already-protected' : 'passed');
  assert.deepEqual(facts.failures, []);
  if (focused)
    assert.equal(typeof facts.replacement?.changed, 'boolean', 'Actual proxy template observation is missing');
  const protectedHandoff =
    adopted &&
    kind === 'upgrade' &&
    qualificationProxyMinimum(operation.installed) === 1 &&
    (focused ? facts.replacement.changed : facts.returnHandoff !== undefined);
  assert.equal(
    facts.protectedHandoff,
    protectedHandoff ? true : undefined,
    'Protected singleton replacement requires observed bridge handoffs',
  );
  const bridged = !adopted || protectedHandoff;
  const stages = continuityStages(adopted, kind, focused ? 'focused' : 'full', facts.replacement?.changed, bridged);
  if (focused) stages.push(STEADY_DEADLINE_STAGE);
  assert.equal(facts.requests.length, stages.length * 3);
  for (const stage of stages) {
    const requests = facts.requests.filter((r) => r.stage === stage);
    assert.deepEqual(requests.map((r) => r.transport).sort(), ['fresh-http1', 'http2', 'pooled-http1']);
  }
  verify('caller-response', () => {
    for (const r of facts.requests) {
      for (const key of ['requestId', 'correlationId', 'executionPodUid']) nonempty(r[key]);
      assert.equal(r.outcome, 'passed');
      assert.equal(r.fullBody, true);
      assert.ok(Number.isSafeInteger(r.bodyBytes) && r.bodyBytes >= 16384 && r.bodyBytes <= 131072);
      assert.match(r.bodySha256, /^[a-f0-9]{64}$/);
      assert.ok(timestamp(r.startedAt) >= timestamp(report.startedAt));
      assert.ok(timestamp(r.finishedAt) <= timestamp(report.finishedAt));
      assert.ok(timestamp(r.acceptedAt) >= timestamp(r.startedAt) && timestamp(r.acceptedAt) < timestamp(r.finishedAt));
    }
    for (const key of ['requestId', 'correlationId']) unique(facts.requests.map((r) => r[key]));
  });
  const verifyRequestTiming = (r) => {
    const { durationMs, timeoutMs } = continuityRequestTiming(r.stage, focused ? 'focused' : 'full');
    assert.equal(r.durationMs, durationMs);
    if (focused)
      assert.equal(
        r.respondAt,
        r.stage === STEADY_DEADLINE_STAGE ? timestamp(r.startedAt) + NEAR_DEADLINE_TARGET_MS : undefined,
        'Only the independent deadline test schedules its response from caller start',
      );
    assert.ok(Number.isSafeInteger(r.elapsedMs) && r.elapsedMs >= durationMs && r.elapsedMs <= timeoutMs);
    assert.ok(Math.abs(timestamp(r.finishedAt) - timestamp(r.startedAt) - r.elapsedMs) <= 2000);
  };
  verify('request-timing', () =>
    facts.requests.filter((r) => !focused || r.stage !== STEADY_DEADLINE_STAGE).forEach(verifyRequestTiming),
  );
  if (focused)
    verify('five-minute-deadline', () => {
      facts.requests.filter((r) => r.stage === STEADY_DEADLINE_STAGE).forEach(verifyRequestTiming);
      const settled = timestamp(facts.candidateSettledAt);
      assert.ok(
        facts.requests.every((r) =>
          r.stage === STEADY_DEADLINE_STAGE ? timestamp(r.startedAt) >= settled : timestamp(r.finishedAt) <= settled,
        ),
        'The five-minute deadline must be tested separately after the update requests settle',
      );
      assert.ok(
        timestamp(facts.executionWithdrawal?.observedAt) <= settled,
        'The settled candidate deadline test cannot overlap execution withdrawal',
      );
    });
  verify('recording-verification', () => unique(facts.requests.map((r) => nonempty(r.recordingId))));
  if (kind === 'upgrade') {
    const ownerCount = report.outcomes.executionPool?.plan.previous.replicas ?? 2;
    assert.ok(Number.isSafeInteger(ownerCount) && ownerCount >= 2 && ownerCount <= 50);
    assert.equal(report.outcomes.acceptedWork.length, ownerCount);
    assert.ok(
      report.outcomes.acceptedWork.every((r) => r.retirementDelayMs === 315000),
      'Every tested execution owner must retain accepted five-minute work',
    );
    assert.equal(facts.bridgeCleaned, true);
    if (focused) {
      assert.equal(facts.action, undefined, 'Focused rollout cannot claim browser resume');
      assert.equal(facts.removal, undefined, 'Focused rollout cannot claim HPA removal');
      nonempty(facts.replacement.deploymentUid);
    } else {
      const a = facts.action;
      nonempty(a.runId);
      nonempty(a.requestId);
      assert.equal(a.resumed, true);
      assert.equal(a.browserResume, true);
      assert.equal(a.starts, 1);
      assert.equal(a.completions, 1);
      assert.deepEqual(a.persisted, { runs: 1, starts: 1, completions: 1 });
      assert.ok(
        timestamp(a.idleOpenedAt) < timestamp(a.acceptedAt) && timestamp(a.acceptedAt) < timestamp(a.finishedAt),
      );
      const late = facts.requests.filter((r) => r.stage === 'late-admission');
      assert.ok(timestamp(a.acceptedAt) >= Math.min(...late.map((r) => timestamp(r.startedAt))));
      assert.ok(Number.isSafeInteger(a.terminalSequence) && a.terminalSequence > 1);
    }
    const replacement = facts.replacement;
    if (focused) {
      const { min, max } = ordinaryRuntimeReplicaBounds(
        operation.policy,
        qualificationProxyMinimum(operation.installed),
      ).proxy;
      for (const uids of [replacement.before, replacement.after])
        assert.ok(uids.length >= min && uids.length <= max, 'Proxy observation is outside its approved bounds');
    } else {
      assert.equal(replacement.before.length, 2);
      assert.equal(replacement.after.length, 2);
    }
    unique(replacement.before.map(nonempty));
    unique(replacement.after.map(nonempty));
    const overlaps = (stage, dispatchedAt, observedAt) => {
      const dispatched = timestamp(dispatchedAt),
        observed = timestamp(observedAt);
      assert.ok(dispatched <= observed);
      assert.ok(
        facts.requests
          .filter((r) => r.stage === stage)
          .every((r) => timestamp(r.acceptedAt) <= dispatched && timestamp(r.finishedAt) > observed),
        'Protected requests must be accepted before and complete after the disruption',
      );
    };
    if (!focused || replacement.changed) {
      unique([...replacement.before, ...replacement.after]);
      if (!focused || adopted)
        verify('proxy-retirement-overlap', () =>
          overlaps('protected-roll', replacement.dispatchedAt, replacement.observedAt),
        );
      else observeCheck?.('proxy-retirement-overlap', 'not required');
    } else {
      assert.ok(adopted, 'First adoption cannot omit proxy replacement');
      assert.deepEqual(operation.previous.images.proxy, operation.candidate.images.proxy);
      assert.equal(replacement.dispatchedAt, undefined);
      assert.equal(replacement.observedAt, undefined);
      observeCheck?.('proxy-retirement-overlap', 'not required');
    }
    if (focused) {
      nonempty(facts.executionWithdrawal?.podUid);
      assert.ok(
        report.outcomes.acceptedWork.some((r) => r.uid === facts.executionWithdrawal?.podUid),
        'Execution withdrawal must belong to an accepted-work owner',
      );
      const acknowledgement = assertHaRetirement(facts.executionWithdrawal.acknowledgement);
      nonempty(acknowledgement.operationId);
      assert.ok(['withdrawing', 'draining', 'drained'].includes(acknowledgement.state));
      if (report.outcomes.executionPool?.owners) {
        const owner = report.outcomes.executionPool.owners.find(
          (owner) => owner.uid === facts.executionWithdrawal.podUid,
        );
        assert.ok(owner, 'Execution withdrawal acknowledgement belongs to a different pool');
        assertHaRetirement(acknowledgement, owner.incarnation, owner.operationId);
      }
      assert.ok(
        timestamp(report.startedAt) <= timestamp(facts.executionWithdrawal.dispatchedAt) &&
          timestamp(facts.executionWithdrawal.dispatchedAt) <= timestamp(facts.executionWithdrawal.observedAt) &&
          timestamp(facts.executionWithdrawal.observedAt) <= timestamp(report.finishedAt),
        'Execution withdrawal must be observed within the rollout',
      );
      const handoff = report.outcomes.executionPool?.legacyHttp;
      if (handoff?.required) {
        assert.equal(handoff.routeConfirmed, true);
        assert.equal(handoff.settled, true);
        assert.equal(handoff.restoreIssued, true);
        nonempty(facts.executionHandoff?.serviceUid);
        assert.equal(facts.executionHandoff.serviceUid, handoff.serviceUid);
        overlaps('execution-retirement', facts.executionHandoff.dispatchedAt, facts.executionHandoff.observedAt);
        assert.ok(timestamp(facts.executionHandoff.observedAt) <= timestamp(facts.executionWithdrawal.dispatchedAt));
      } else {
        assert.equal(facts.executionHandoff, undefined);
        overlaps('execution-retirement', facts.executionWithdrawal.dispatchedAt, facts.executionWithdrawal.observedAt);
      }
    }
    if (bridged) overlaps('return-handoff', facts.returnHandoff.dispatchedAt, facts.returnHandoff.observedAt);
    if (focused && bridged) {
      overlaps('bootstrap', facts.bootstrapHandoff.dispatchedAt, facts.bootstrapHandoff.observedAt);
      const dispatched = timestamp(facts.bootstrapHandoff.dispatchedAt),
        settled = timestamp(facts.bootstrapHandoff.settledAt);
      assert.ok(dispatched < settled && settled <= timestamp(report.finishedAt));
      assert.ok(
        timestamp(replacement.dispatchedAt) >= settled &&
          timestamp(replacement.observedAt) >= timestamp(replacement.dispatchedAt) &&
          timestamp(replacement.observedAt) < timestamp(facts.returnHandoff.dispatchedAt),
        'Normal proxies must be replaced behind the protected bridge before return handoff',
      );
      assert.ok(
        facts.requests
          .filter((r) => r.stage === 'bootstrap')
          .every(
            (r) =>
              timestamp(r.acceptedAt) <= dispatched &&
              timestamp(r.finishedAt) > dispatched &&
              timestamp(r.finishedAt) <= settled,
          ),
        'Bridge traffic must finish inside the real handoff drain window',
      );
    }
  } else {
    nonempty(facts.removal.hpaUid);
    assert.ok(facts.removal.podUids.length >= 1);
    unique(facts.removal.podUids.map(nonempty));
    assert.equal(facts.removal.hpaUid, report.proxyHpa.hpaUid);
    assert.ok(facts.removal.podUids.every((uid) => report.proxyHpa.readyUids.includes(uid)));
    assert.ok(timestamp(facts.removal.admissionConfirmedAt) < timestamp(facts.removal.observedAt));
    assert.ok(
      facts.requests.every(
        (r) =>
          timestamp(r.acceptedAt) <= timestamp(facts.removal.admissionConfirmedAt) &&
          timestamp(r.finishedAt) > timestamp(facts.removal.observedAt),
      ),
      'Protected requests must span actual HPA removal',
    );
  }
  if (firstCheckError) throw firstCheckError;
}

export function compileRequestContinuityEvidence(operation, upgrade, autoscaling) {
  if (!operation.requestContinuityProfile) return undefined;
  assertContinuityProviderFacts(upgrade, operation, 'upgrade');
  const focused = operation.qualification?.tier === 'focused';
  if (!focused) assertContinuityProviderFacts(autoscaling, operation, 'autoscaling');
  const reports = [upgrade.requestContinuity, ...(!focused ? [autoscaling.requestContinuity] : [])],
    requests = reports.flatMap((r) => r.requests);
  const { bootstrap, protectedHandoff } = upgrade.requestContinuity;
  for (const key of ['requestId', 'correlationId', 'recordingId']) unique(requests.map((r) => r[key]));
  return {
    protocol: focused ? 6 : 2,
    ...(focused ? { proxyReplaced: upgrade.requestContinuity.replacement.changed } : {}),
    provider: 'gke',
    gatewayClass: 'gke-l7-regional-external-managed',
    candidateSourceSha: operation.candidate.source.sha,
    candidateImages: operation.candidate.images,
    chartDigest: operation.candidate.chart.contentDigest,
    predecessorManifestDigest: operation.predecessorManifestDigest,
    profile: operation.requestContinuityProfile,
    profileDigest: continuityProfileDigest(operation.requestContinuityProfile),
    failedRequests: 0,
    completedRequests: requests.length,
    maximumCompletedDurationMs: Math.max(...requests.map((r) => r.elapsedMs)),
    checks: continuityChecks(
      bootstrap === 'already-protected',
      focused ? 'focused' : 'full',
      upgrade.requestContinuity.replacement?.changed,
      bootstrap === 'passed' || protectedHandoff === true,
    ),
    reportSha256: hash(reports),
    bootstrap,
    ...(protectedHandoff ? { protectedHandoff } : {}),
  };
}
