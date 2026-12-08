import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { assertPreparedRelease } from './qualification-packet-binding.mjs';
import { qualificationReleaseDigest } from '../../deploy/studio-server/scripts/lib/qualification-release-binding.mjs';
import { inspectAdmission, setAdmission, canCloseAdmission } from './qualification-admission.mjs';
import { githubFailureDetails, isGitHubTransportFailure } from './qualification-github-api.mjs';
import {
  createDeadline,
  DeadlineExpiredError,
  readCapacity,
  readCapacityPolicy,
  waitForCapacity,
} from './qualification-capacity-wait.mjs';

const workflow = 'studio-server-qualify-release.yml';
const workflowPath = 'actions/workflows/' + workflow;
const transient = new Set([429, 500, 502, 503, 504]);

// The workflow is dispatched from the tooling commit. Qualified manifests and
// production receipts identify the application binary. Bind both to the
// approved attempts when running a tooling-only correction.
export function assertOperatorReleaseSources(scope, { application, tooling, dispatchSha }) {
  assert.equal(dispatchSha, scope.sourceSha, 'The release workflow source differs from the approval');
  assert.equal(application.sourceSha, scope.applicationSourceSha, 'Application source differs from the approval');
  assert.equal(String(application.runId), String(scope.applicationBuildRunId));
  assert.equal(application.runAttempt, scope.applicationBuildRunAttempt);
  if (scope.applicationBuildRunId === scope.toolingRunId) {
    assert.equal(application.sourceSha, dispatchSha, 'One build cannot identify two source commits');
    assert.equal(scope.applicationBuildRunAttempt, scope.toolingRunAttempt, 'One build cannot identify two attempts');
  } else assert.ok(tooling, 'Separately published tooling requires its own identity');
  if (tooling) {
    assert.equal(tooling.sourceSha, scope.sourceSha);
    assert.equal(String(tooling.runId), String(scope.toolingRunId));
    assert.equal(tooling.runAttempt, scope.toolingRunAttempt);
    assert.match(scope.applicationInputsDigest, /^sha256:[a-f0-9]{64}$/);
    assert.equal(tooling.applicationInputsDigest, scope.applicationInputsDigest);
  }
}

// Only reads are repeated. This also covers truncated error responses and
// AbortSignal.timeout failures from the existing GitHub transport.
export const createOperatorApi = (api, sleep, currentDeadline) => async (method, resource, body, guard) => {
  // Existing host-side production tools also use this GET retry wrapper without
  // an operator scope. Their transport and recovery ownership stay independent.
  const deadline = currentDeadline?.();
  const run = (fn) => (deadline ? deadline.run(fn) : fn());
  const check = () => {
    deadline?.check();
    guard?.check();
  };
  const context = deadline ? { signal: deadline.signal, check } : guard;
  for (let pass = 0; ; pass++) {
    try {
      check();
      const response = await run(() => api(method, resource, body, context));
      assert.ok(Number.isInteger(response?.status), 'Invalid GitHub response');
      if (method !== 'GET' || pass >= 2 || !transient.has(response.status)) return response;
    } catch (error) {
      // A cancelled operation is never a transient per-request timeout.
      check();
      if (method !== 'GET' || pass >= 2 || !isGitHubTransportFailure(error)) throw error;
    }
    await run(() => sleep(500 * (pass + 1), deadline?.signal));
  }
};

// Query active states directly: a queued/waiting run can be older than the
// latest history page. Pagination visits active runs, not the whole history.
export async function activeReleaseRuns(get) {
  const results = await Promise.allSettled(
    ['in_progress', 'queued', 'requested', 'waiting', 'pending'].map(async (status) => {
      const runs = new Map();
      for (let page = 1; page <= 10; page++) {
        const value = await get(`${workflowPath}/runs?status=${status}&per_page=100&page=${page}`);
        assert.ok(Number.isSafeInteger(value.total_count) && value.total_count >= 0, 'Invalid active run count');
        assert.ok(value.total_count < 1000, 'Active run search exceeds provider limit');
        for (const run of value.workflow_runs) {
          assert.ok(Number.isSafeInteger(run.id) && run.id > 0 && !runs.has(run.id), 'Invalid or repeated active run');
          runs.set(run.id, run);
        }
        if (runs.size >= value.total_count) return [...runs.values()];
        assert.ok(value.workflow_runs.length, 'Incomplete active run inventory');
      }
      throw new Error('Incomplete active run inventory');
    }),
  );
  for (const result of results) if (result.status === 'rejected') throw result.reason;
  return [
    ...new Map(
      results
        .flatMap((result) => result.value)
        .filter((run) => run.status !== 'completed')
        .map((run) => [`${run.id}:${run.run_attempt}`, run]),
    ).values(),
  ];
}

export async function runOperator(options) {
  const { observeOnly, now = Date.now, monotonic = () => performance.now(), signal } = options;
  const scope = structuredClone(options.scope);
  const startBy = Date.parse(scope.latestTestStart);
  const cleanupBy = Date.parse(scope.cleanupDeadline);
  assert.ok(
    Number.isFinite(startBy) && Number.isFinite(cleanupBy) && startBy <= cleanupBy,
    'Invalid operator deadlines',
  );
  // Recovery must not depend on a spent capacity approval or its cancelled signal.
  // A wall-clock correction between validation and arming either timer must
  // not add elapsed time to this operation's approved windows.
  const origin = { elapsed: monotonic(), wall: now() };
  const clock = { now, monotonic, origin };
  const policy = observeOnly ? null : readCapacityPolicy(scope, () => origin.wall);
  const cleanup = createDeadline({ ...clock, cutoff: cleanupBy, label: 'Observation/cleanup' });
  let activation, admission;
  try {
    if (!observeOnly) {
      activation = createDeadline({
        cutoff: policy?.activationBy ?? startBy,
        ...clock,
        signal,
        label: 'Activation',
      });
      const recovery = scope.admissionRecovery;
      if (recovery?.deadline || recovery?.maxAttempts > 1) {
        const cutoff = Date.parse(recovery.deadline);
        assert.ok(Number.isFinite(cutoff) && cutoff <= startBy, 'Invalid admission recovery deadline');
        if (recovery.maxAttempts > 1) admission = activation.until(cutoff, 'Admission recovery');
      }
    }
    if (!observeOnly && (Object.hasOwn(scope, 'releasePacketDigest') || options.packetDirectory !== undefined))
      await (admission ?? activation).run(() => assertPreparedRelease(options.packetDirectory, scope));
    return await operate({ ...options, scope, policy, activation, admission, cleanup });
  } finally {
    admission?.dispose();
    activation?.dispose();
    cleanup.dispose();
  }
}

async function operate({
  api,
  store: journal,
  scope,
  preflight,
  capacity,
  policy,
  activation,
  admission,
  cleanup,
  now = Date.now,
  monotonic = () => performance.now(),
  sleep: pause = (ms, signal) => delay(ms, undefined, { signal }),
  progress = () => {},
  observeOnly = false,
  discoveryPolls = 12,
}) {
  // Do not wait for capacity past the time at which admission itself becomes impossible.
  let deadline = admission ?? activation ?? cleanup;
  const store = Object.fromEntries(
    ['read', 'exists', 'create', 'update'].map((method) => [
      method,
      (...args) => deadline.run(() => journal[method](...args)),
    ]),
  );
  const sleep = (ms) => deadline.run(({ signal }) => pause(ms, signal));
  const stamp = () => new Date(now()).toISOString();
  const limits = { allowanceUsd: scope.allowanceUsd, testSeconds: scope.testSeconds };
  const persist = (name, value) => store.create(name, { at: stamp(), ...value });
  const request = createOperatorApi(api, pause, () => deadline);
  const get = async (resource) => {
    const response = await request('GET', resource);
    assert.equal(response.status, 200, 'Required operator read failed: ' + resource);
    return response.value;
  };
  const listRuns = async () => (await get(workflowPath + '/runs?per_page=100')).workflow_runs;
  const assertNoOtherRun = (runs) =>
    assert.ok(
      runs.every((run) => run.status === 'completed'),
      'Another release is active',
    );
  const assertAdmissionClosed = async () => {
    const flags = await inspectAdmission(request, limits);
    assert.ok(
      flags.every((flag) => flag.value === 'false'),
      'Admission must initially be closed',
    );
  };
  const ownership = { operationId: scope.operationId, sourceSha: scope.sourceSha, requestSha256: scope.requestSha256 };
  const setFlags = (enabled) =>
    setAdmission({
      api: request,
      persist,
      limits,
      enabled,
      store,
      ownership,
      now,
      sleep,
      recovery: enabled ? scope.admissionRecovery ?? { maxAttempts: 1 } : { maxAttempts: 1 },
      checkOwnership: async () => {
        assert.ok(!(await store.exists('CAMPAIGN-CLOSED.private.json')), 'Campaign is closed');
        assert.ok(
          now() < Date.parse(enabled ? scope.latestTestStart : scope.cleanupDeadline),
          'Admission window expired',
        );
        assert.deepEqual((await store.read('OPERATOR-INTENT.private.json')).scope, scope, 'Operation scope changed');
        if (enabled) {
          assert.equal((await get('git/ref/heads/main')).object.sha, scope.sourceSha, 'Main changed');
          assert.ok(!(await store.exists('DISPATCH-COMMAND-INTENT.private.json')), 'Dispatch may already exist');
        }
        assertNoOtherRun(
          (await activeReleaseRuns(get)).filter((run) => enabled || run.id !== binding?.runId || run.run_attempt !== 1),
        );
      },
    });
  let dispatchWindow;
  const assertRun = (run, intent) => {
    assert.equal(run.head_sha, scope.sourceSha);
    assert.equal(run.run_attempt, 1);
    assert.equal(run.workflow_id, intent.workflowId);
    assert.equal(run.event, 'workflow_dispatch');
    assert.equal(run.head_branch, 'main');
    assert.equal(Number(run.actor?.id), scope.actorId);
    const created = Date.parse(run.created_at);
    assert.ok(
      dispatchWindow && created >= dispatchWindow.start - 5000 && created <= dispatchWindow.end,
      'Run is outside the recorded dispatch window',
    );
  };
  assert.equal(scope.approved, true);
  assert.equal(scope.attempts, 1);
  assert.equal(scope.deployProduction, false);
  assert.match(scope.sourceSha, /^[a-f0-9]{40}$/);
  for (const value of [scope.actorId, scope.applicationBuildRunId, scope.toolingRunId])
    assert.ok(Number.isSafeInteger(value) && value > 0);
  assert.ok(scope.operationId, 'Missing operator identity');
  assert.ok(!(await store.exists('CAMPAIGN-CLOSED.private.json')), 'Campaign is closed');

  let intent, binding;
  if (!observeOnly) {
    const assertNoIntent = async () => {
      assert.ok(
        !(await store.exists('OPERATOR-INTENT.private.json')),
        'Existing activation intent; reconcile ownership',
      );
      assert.ok(
        !(await store.exists('DISPATCH-COMMAND-INTENT.private.json')),
        'Possible dispatch; reconcile ownership',
      );
    };
    await assertNoIntent();
    assert.ok(now() < Date.parse(scope.latestTestStart), 'Activation window expired');
    let shared = false;
    let waitStarted, pollingMs;
    let samples = 0;
    let quotas = [];
    // Classify as not-started only before attempting an activation intent, and
    // only with a readable, exclusively owned wait journal and no command intent.
    const notStarted = async (reason) => {
      const reportDeadline = cleanup.within(1000, 'Check local activation evidence');
      try {
        const started = await reportDeadline.run(() => journal.read('CAPACITY-WAIT-STARTED.private.json'));
        assert.equal(started.operationId, scope.operationId, 'Wait owner changed');
        assert.equal(started.requestSha256, scope.requestSha256, 'Wait approval changed');
        for (const name of ['OPERATOR-INTENT.private.json', 'DISPATCH-COMMAND-INTENT.private.json'])
          assert.ok(
            !(await reportDeadline.run(() => journal.exists(name))),
            'Possible activation; reconcile ownership',
          );
        assert.ok(
          !(await reportDeadline.run(() => journal.exists('CAMPAIGN-CLOSED.private.json'))),
          'Campaign is closed',
        );
        if (activation.signal.aborted && !(activation.signal.reason instanceof DeadlineExpiredError))
          activation.signal.throwIfAborted();
        return {
          conclusion: 'not-started',
          message: 'Staging did not start',
          reason,
          samples,
          quotas,
          elapsedMs: Math.ceil(monotonic() - waitStarted),
          productionEnabled: false,
        };
      } finally {
        reportDeadline.dispose();
      }
    };
    if (policy) {
      assert.ok(
        !(await store.exists('CAPACITY-WAIT-STARTED.private.json')),
        'Capacity wait already started; do not restart this approval',
      );
      assert.equal(typeof capacity?.inspectTargets, 'function', 'Missing staging capacity target inspector');
      const topology = await deadline.run(capacity.inspectTargets);
      assert.ok(['shared-region', 'separate-region'].includes(topology), 'Unknown staging capacity targets');
      if (topology === 'shared-region') {
        assert.equal(typeof capacity.readCapacity, 'function', 'Missing staging capacity reader');
        shared = true;
        waitStarted = monotonic();
        await persist('CAPACITY-WAIT-STARTED.private.json', {
          operationId: scope.operationId,
          requestSha256: scope.requestSha256,
        });
      }
    }
    let info, before;
    try {
      if (shared) {
        await assertAdmissionClosed();
        assert.equal((await get('git/ref/heads/main')).object.sha, scope.sourceSha);
        assertNoOtherRun(await activeReleaseRuns(get));
        const pollStart = monotonic();
        const initial = await waitForCapacity({ policy, deadline, read: capacity.readCapacity, sleep: pause });
        pollingMs = Math.ceil(monotonic() - pollStart);
        samples = initial.samples;
        quotas = initial.quotas;
        if (initial.status !== 'ready') return notStarted(initial.status);
      }
      const report = await deadline.run(preflight);
      assert.equal(report.activationReady, true, 'Consolidated preflight is not ready');
      for (const key of ['sourceSha', 'applicationBuildRunId', 'toolingRunId'])
        assert.equal(report[key], scope[key], 'Preflight binding differs from approval: ' + key);
      if (scope.applicationSourceSha) assertOperatorReleaseSources(scope, report.releaseSources);
      if (Object.hasOwn(scope, 'releasePacketDigest')) {
        assert.equal(
          report.installedManifestDigest,
          scope.predecessorManifestDigest,
          'Live predecessor differs from the packet',
        );
        assert.equal(
          report.publicationManifestDigest,
          scope.publicationManifestDigest,
          'Live application publication differs from the packet',
        );
        assert.equal(
          report.releaseSources.tooling?.publicationDigest,
          scope.toolingPublicationDigest,
          'Live tooling publication differs from the packet',
        );
      }
      await assertAdmissionClosed();
      assert.equal((await get('git/ref/heads/main')).object.sha, scope.sourceSha);
      info = await get(workflowPath);
      before = await listRuns();
      assertNoOtherRun(await activeReleaseRuns(get));
      if (shared) {
        const final = await readCapacity({
          policy,
          deadline,
          read: (ctx) => capacity.readCapacity(ctx, { final: true }),
        });
        quotas = final.quotas;
        samples++;
        if (final.status !== 'ready') return notStarted('final-' + final.status);
      }
      assert.ok(!(await store.exists('CAMPAIGN-CLOSED.private.json')), 'Campaign is closed');
      await assertNoIntent();
      deadline.check();
    } catch (error) {
      if (shared && error instanceof DeadlineExpiredError && deadline.remaining() <= 0)
        return await notStarted('expired');
      throw error;
    }
    intent = {
      scope: structuredClone(scope),
      ...(shared && { capacityWait: { pollingMs, samples, finalQuotas: quotas } }),
      workflowId: info.id,
      previousRunIds: before.map((run) => run.id),
      inputs: {
        build_run_id: String(scope.applicationBuildRunId),
        tooling_run_id: scope.toolingRunId === scope.applicationBuildRunId ? '' : String(scope.toolingRunId),
        ...(Object.hasOwn(scope, 'releasePacketDigest') && {
          approved_release_digest: qualificationReleaseDigest(scope),
          qualification_cleanup_deadline: scope.cleanupDeadline,
        }),
        deploy_production: 'false',
        production_preflight_only: 'false',
      },
    };
    await persist('OPERATOR-INTENT.private.json', intent);
    await setFlags(true);
    deadline = activation;
    assert.equal((await get('git/ref/heads/main')).object.sha, scope.sourceSha);
    assertNoOtherRun(await activeReleaseRuns(get));
    const dispatch = activation.within(60000, 'Dispatch binding');
    deadline = dispatch;
    let response;
    try {
      const issuedAt = now();
      const createdBefore = Math.min(dispatch.cutoff, issuedAt + 60000);
      await persist('DISPATCH-COMMAND-INTENT.private.json', {
        at: new Date(issuedAt).toISOString(),
        workflowId: info.id,
        inputs: intent.inputs,
        createdBefore: new Date(createdBefore).toISOString(),
      });
      assert.ok(!(await store.exists('CAMPAIGN-CLOSED.private.json')), 'Campaign is closed');
      assert.deepEqual((await store.read('OPERATOR-INTENT.private.json')).scope, scope, 'Operation scope changed');
      // The confirmation search is timestamp-bound. Do not send a command
      // its own discovery window cannot match, even after credential lookup.
      const guard = {
        check: () => {
          const time = now();
          assert.ok(time >= issuedAt && time < createdBefore, 'Outside recorded dispatch window');
        },
      };
      try {
        response = await request('POST', workflowPath + '/dispatches', { ref: 'main', inputs: intent.inputs }, guard);
      } catch (error) {
        // A lost response can mean the run already exists. Recover with reads
        // under the original cleanup authority. Never send a second POST.
        if (!dispatch.signal.aborted && !isGitHubTransportFailure(error)) throw error;
      }
    } finally {
      deadline = cleanup;
      dispatch.dispose();
    }
    if (response) await persist('DISPATCH-ACK.private.json', githubFailureDetails(response));
    // A non-204 response can still have created a run. Discover/observe it; never POST again.
  } else {
    intent = await store.read('OPERATOR-INTENT.private.json');
    assert.deepEqual(intent.scope, scope, 'Operation scope changed');
    assert.ok(
      await store.exists('DISPATCH-COMMAND-INTENT.private.json'),
      'No dispatch command may have been issued; inspect partial activation',
    );
    assert.equal((await store.read('ADMISSION-ENABLED.private.json')).enabled, true);
  }
  intent = await store.read('OPERATOR-INTENT.private.json');
  const command = await store.read('DISPATCH-COMMAND-INTENT.private.json');
  assert.deepEqual(command.inputs, intent.inputs);
  assert.equal(command.workflowId, intent.workflowId);
  const issuedAt = Date.parse(command.at);
  const createdBefore = Date.parse(command.createdBefore);
  assert.ok(Number.isFinite(issuedAt) && createdBefore >= issuedAt && createdBefore <= issuedAt + 60000);
  dispatchWindow = { start: issuedAt, end: createdBefore };

  if (await store.exists('OPERATOR-RUN.private.json')) binding = await store.read('OPERATOR-RUN.private.json');
  else {
    for (let pass = 0; pass < discoveryPolls; pass++) {
      assert.ok(now() < Date.parse(scope.cleanupDeadline), 'Observation window expired');
      const matching = (await listRuns()).filter(
        (run) =>
          !intent.previousRunIds.includes(run.id) &&
          run.head_sha === scope.sourceSha &&
          run.event === 'workflow_dispatch' &&
          Number(run.actor?.id) === scope.actorId &&
          run.head_branch === 'main' &&
          Date.parse(run.created_at) >= issuedAt - 5000 &&
          Date.parse(run.created_at) <= createdBefore,
      );
      assert.ok(matching.length <= 1, 'Ambiguous dispatch; inspect without replay');
      if (matching.length) {
        assertRun(matching[0], intent);
        binding = { runId: matching[0].id, sourceSha: scope.sourceSha, workflowId: intent.workflowId };
        await persist('OPERATOR-RUN.private.json', binding);
        break;
      }
      if (pass + 1 < discoveryPolls) await sleep(5000);
    }
    assert.ok(binding, 'Dispatched run not observed; resume observation only, never redispatch');
  }
  assert.equal(binding.sourceSha, scope.sourceSha);
  assert.equal(binding.workflowId, intent.workflowId);
  const closeAdmission = async () => {
    if (!(await store.exists('ADMISSION-CLOSED.private.json'))) await setFlags(false);
    assert.ok(
      (await inspectAdmission(request, limits)).every((flag) => flag.value === 'false'),
      'Admission reopened; inspect',
    );
  };
  let signature;
  for (;;) {
    assert.ok(now() < Date.parse(scope.cleanupDeadline), 'Observation/cleanup window expired');
    const run = await get('actions/runs/' + binding.runId);
    assert.equal(run.id, binding.runId);
    assertRun(run, intent);
    // A terminal run is sufficient evidence for guarded closure, even if job details are unavailable.
    const terminal = run.status === 'completed';
    if (terminal) await closeAdmission();
    const jobs = [];
    for (let page = 1; ; page++) {
      assert.ok(page <= 10, 'Unexpected jobs inventory');
      const value = await get(
        `actions/runs/${binding.runId}/attempts/${run.run_attempt}/jobs?per_page=100&page=${page}`,
      );
      jobs.push(...value.jobs);
      if (jobs.length >= value.total_count) break;
      assert.ok(value.jobs.length, 'Incomplete jobs inventory');
    }
    if (!terminal && canCloseAdmission(run, jobs)) await closeAdmission();
    await store.update('OPERATOR-LATEST.private.json', {
      at: stamp(),
      runId: run.id,
      status: run.status,
      conclusion: run.conclusion,
      jobs,
    });
    const snapshot = {
      runId: run.id,
      status: run.status,
      conclusion: run.conclusion,
      admissionClosed: await store.exists('ADMISSION-CLOSED.private.json'),
      ...(terminal &&
        run.conclusion !== 'success' && {
          nextAction:
            'Stop. Verify settlement and cleanup, preserve the failed run, and review the cause before any new dispatch.',
        }),
      jobs: jobs.map((job) => ({
        name: job.name,
        conclusion: job.conclusion,
        step: job.steps?.find((step) =>
          job.conclusion
            ? ['failure', 'cancelled', 'timed_out'].includes(step.conclusion)
            : step.status === 'in_progress',
        )?.name,
      })),
    };
    if (JSON.stringify(snapshot) !== signature) {
      progress(snapshot);
      signature = JSON.stringify(snapshot);
    }
    if (terminal) {
      const result = {
        runId: run.id,
        conclusion: run.conclusion,
        admissionClosed: snapshot.admissionClosed,
        productionEnabled: false,
        qualificationEvidenceStillRequiresVerification: true,
      };
      if (!(await store.exists('OPERATOR-COMPLETED.private.json')))
        await persist('OPERATOR-COMPLETED.private.json', result);
      else assert.deepEqual((({ at, ...rest }) => rest)(await store.read('OPERATOR-COMPLETED.private.json')), result);
      // Keep the immutable completion receipt compatible with observation of
      // earlier runs. Callers without a progress callback still see why to stop.
      return snapshot.nextAction ? { ...result, nextAction: snapshot.nextAction, jobs: snapshot.jobs } : result;
    }
    await sleep(30000);
  }
}
