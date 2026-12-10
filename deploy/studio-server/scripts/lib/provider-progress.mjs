import assert from 'node:assert/strict';

// Only source-owned descriptions enter public CI output. Provider records and
// Kubernetes diagnostics stay private, including any unexpected progress fields.
export const providerSteps = Object.freeze({
  starting: 'provider worker registration',
  working: 'Phase in progress',
  prerequisites: 'shared staging prerequisites',
  'store-protection': 'verified eviction protection for PostgreSQL and MinIO',
  namespace: 'isolated fixture namespace',
  admission: 'non-persisting Kubernetes workload admission',
  dependencies: 'database and object-storage readiness',
  routing: 'public route and Service NEG discovery',
  installation: 'exact predecessor installation',
  'retained-dependencies': 'retained application authentication material',
  'retained-predecessor': 'exact retained predecessor verification',
  'retained-execution-profile': 'retained staging execution profile and test worker floor',
  owners: 'ready exact-image application owners within approved capacity',
  frontend: 'public load-balancer health and authenticated routing',
  'owned-fixture-folder': 'isolated retained-application fixture folder',
  persistence: 'fixture data and recording preparation',
  'provenance-origin': 'retained origin and physical storage eligibility',
  'provenance-baseline': 'acknowledged fixture provenance snapshot',
  oauth: 'synthetic application authentication',
  inventory: 'complete owned-resource inventory',
  authentication: 'existing fixture authentication',
  upgrade: 'protected rolling update and accepted-work completion',
  sizing: 'candidate web/proxy reservation observations',
  'rollout-templates': 'protected rollout template application',
  'rollout-routing': 'protected rollout routing withdrawal',
  'rollout-work': 'protected rollout accepted-work drain',
  'rollout-ready': 'protected rollout replacement readiness',
  'rollout-handoff': 'protected rollout proxy handoff',
  'rollout-settlement': 'protected rollout final settlement',
  failed: 'terminal provider failure detected; safe shutdown and cleanup still required',
  autoscaling: 'autoscaler regression observations',
  settlement: 'test writer shutdown and accepted-work settlement',
  'fixture-data-cleanup': 'retained application fixture cleanup or quarantine',
  'retained-application-verification': 'retained application ownership and cleanup verification',
  deletion: 'owned-resource deletion',
  absence: 'namespace, CSI and NEG garbage collection',
  finalization: 'managed command shutdown and durable phase result',
});

// Descriptions constrain public output, not which operations can execute. Never
// persist or print an unrecognized label, including values from older workers.
function publicProgressStep(value) {
  return typeof value === 'string' && Object.hasOwn(providerSteps, value) ? value : 'working';
}

export function providerProgressStep(state, phase, workerId, phaseDeadline, now = Date.now) {
  return async (step, action, timeoutMs = 1200000, failureDetails) => {
    const reportedStep = publicProgressStep(step);
    const startedAt = now();
    await state.change((record) => {
      const worker = record.workers.find((w) => w.id === workerId && w.phase === phase);
      assert.ok(worker && !worker.closed, 'Exact active progress worker is required');
      if (step === 'failed') recordFirstFailure(worker, startedAt, failureDetails);
      worker.progress = {
        step: reportedStep,
        sequence: (worker.progress?.sequence ?? 0) + 1,
        startedAt,
        deadlineAt: Math.min(phaseDeadline, startedAt + timeoutMs),
      };
    });
    return action();
  };
}

const failureChecks = [
  'caller-response',
  'request-timing',
  'five-minute-deadline',
  'proxy-retirement-overlap',
  'recording-verification',
  'workflow-traffic',
  'web-app-traffic',
  'request-continuity',
  'serving-readiness',
];

// Treat even a durable registry entry as private input. Never forward diagnostic objects or exception text.
export function publicProviderFailure(value) {
  const check = value?.check;
  if (!failureChecks.includes(check)) {
    if (typeof value?.step === 'string') return { step: publicProgressStep(value.step) };
    return;
  }
  const result = { check };
  if (check === 'recording-verification') {
    if (value.transportChecksPassed === true) result.transportChecksPassed = true;
    if (
      ['deadline', 'invalid-evidence', 'duplicate', 'unexpected', 'unsuccessful', 'read-failed', 'cancelled'].includes(
        value.reason,
      )
    )
      result.reason = value.reason;
    for (const key of ['expected', 'visible'])
      if (Number.isSafeInteger(value[key]) && value[key] >= 0 && value[key] <= 100) result[key] = value[key];
  }
  return result;
}

function recordFirstFailure(worker, at, details) {
  if (worker.failureDetectedAt != null) return;
  worker.failureDetectedAt = at;
  worker.firstFailure = publicProviderFailure(details) ?? publicProviderFailure({ step: worker.progress?.step });
}

export function providerFailureObservation(worker) {
  const facts = publicProviderFailure(worker?.firstFailure);
  if (!facts || !Number.isSafeInteger(worker?.failureDetectedAt) || worker.failureDetectedAt < 0) return;
  const at = new Date(worker.failureDetectedAt);
  if (Number.isFinite(at.getTime())) return { ...facts, at: at.toISOString() };
}

// A detected failure is not writer closure. Keep the original worker alive to
// settle its already-issued commands, while making its failure visible now.
export async function markProviderFailure(state, phase, workerId, details, now = Date.now) {
  const at = now();
  await state.change((record) => {
    const worker = record.workers.find((w) => w.id === workerId && w.phase === phase);
    assert.ok(worker && !worker.closed, 'Exact active failure worker is required');
    recordFirstFailure(worker, at, details);
  });
}

export function observeProviderProgress({
  phase,
  deadlineAt,
  log,
  snapshot,
  intervalMs = 30000,
  stallAfterMs = 120000,
  now = Date.now,
}) {
  let lastProgressAt = now(),
    lastLogAt = -Infinity,
    previous,
    captured = false;
  const snapshots = [];
  const report = async ({ record, worker } = {}) => {
    const current = now(),
      progress = worker?.progress;
    const step = progress ? publicProgressStep(progress.step) : 'starting';
    const failureDetected = Number.isFinite(worker?.failureDetectedAt);
    const firstFailure = providerFailureObservation(worker);
    const identity = JSON.stringify([
      worker?.id,
      worker?.closed,
      worker?.failed,
      failureDetected,
      step,
      progress?.sequence,
    ]);
    if (identity !== previous) {
      previous = identity;
      lastProgressAt = current;
      lastLogAt = -Infinity;
      captured = false;
    }
    const expectedBy =
      Number.isSafeInteger(progress?.deadlineAt) && progress.deadlineAt >= 0
        ? Math.min(progress.deadlineAt, deadlineAt)
        : deadlineAt;
    const reason =
      current >= expectedBy
        ? 'step-deadline'
        : current - lastProgressAt >= stallAfterMs
          ? 'no-step-progress'
          : undefined;
    const status = {
      phase,
      step,
      waitingFor: providerSteps[step],
      state: worker?.failed
        ? 'failed'
        : worker?.closed
          ? 'worker-closed'
          : failureDetected
            ? 'failure-detected-settling'
            : worker
              ? 'running'
              : 'awaiting-worker',
      lastProgressAt: new Date(lastProgressAt).toISOString(),
      deadlineAt: new Date(expectedBy).toISOString(),
      ...(firstFailure ? { firstFailure } : {}),
      ...(reason && !worker?.closed ? { diagnostic: reason } : {}),
    };
    if (reason && !worker?.closed && !captured) {
      captured = true;
      log(status); // Report before diagnostic reads or evidence upload can wait.
      lastLogAt = current;
      // Diagnostic reads must not hold up actor liveness or receipt recovery.
      snapshots.push(
        Promise.resolve()
          .then(() => snapshot({ status, record, worker }))
          .catch(() => log({ ...status, diagnostic: 'snapshot-incomplete' })),
      );
    } else if (current - lastLogAt >= intervalMs) {
      log(status);
      lastLogAt = current;
    }
  };
  report.flush = () => Promise.all(snapshots);
  return report;
}
