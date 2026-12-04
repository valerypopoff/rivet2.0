import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { assertOperatorReleaseSources, createOperatorApi, runOperator } from './qualification-operator.mjs';
import { DeadlineExpiredError } from './qualification-capacity-wait.mjs';
import { packetName, readPreparedRelease } from './qualification-packet-binding.mjs';
import { qualificationReleaseDigest } from '../../deploy/studio-server/scripts/lib/qualification-release-binding.mjs';

const sha = 'e'.repeat(40),
  stepName = 'Run approved provider operation and compile evidence after cleanup';
test('tooling-only approval binds the application receipt and dispatch to their separate commits and attempts', () => {
  const scope = {
    sourceSha: sha,
    applicationSourceSha: 'a'.repeat(40),
    applicationBuildRunId: 10,
    applicationBuildRunAttempt: 1,
    toolingRunId: 11,
    toolingRunAttempt: 2,
    applicationInputsDigest: 'sha256:' + 'c'.repeat(64),
  };
  const application = { sourceSha: scope.applicationSourceSha, runId: '10', runAttempt: 1 };
  const tooling = {
    sourceSha: sha,
    runId: '11',
    runAttempt: 2,
    applicationInputsDigest: scope.applicationInputsDigest,
  };
  const evidence = { application, tooling, dispatchSha: sha };
  assert.doesNotThrow(() => assertOperatorReleaseSources(scope, evidence));
  for (const wrong of [
    { ...evidence, dispatchSha: application.sourceSha },
    { ...evidence, application: { ...application, sourceSha: sha } },
    { ...evidence, tooling: undefined },
    { ...evidence, tooling: { ...tooling, runAttempt: 1 } },
    { ...evidence, application: { ...application, runId: '11' } },
    { ...evidence, tooling: { ...tooling, applicationInputsDigest: 'sha256:' + 'd'.repeat(64) } },
  ]) {
    assert.throws(() => assertOperatorReleaseSources(scope, wrong));
  }
});

test('embedded tooling with its own receipt still belongs to the same build, attempt and commit', () => {
  const application = { sourceSha: sha, runId: '10', runAttempt: 1 };
  const scope = {
    sourceSha: sha,
    applicationSourceSha: sha,
    applicationBuildRunId: 10,
    applicationBuildRunAttempt: 1,
    toolingRunId: 10,
    toolingRunAttempt: 1,
    applicationInputsDigest: 'sha256:' + 'c'.repeat(64),
  };
  const evidence = {
    dispatchSha: sha,
    application,
    tooling: { ...application, applicationInputsDigest: scope.applicationInputsDigest },
  };
  assertOperatorReleaseSources(scope, evidence);
  assert.throws(
    () =>
      assertOperatorReleaseSources(
        { ...scope, toolingRunAttempt: 2 },
        {
          ...evidence,
          tooling: { ...evidence.tooling, runAttempt: 2 },
        },
      ),
    /two attempts/,
  );
  const oldSha = 'a'.repeat(40);
  assert.throws(
    () =>
      assertOperatorReleaseSources(
        { ...scope, applicationSourceSha: oldSha },
        {
          ...evidence,
          application: { ...application, sourceSha: oldSha },
        },
      ),
    /two source commits/,
  );
});

function fixture(options = {}) {
  let time = Date.parse('2026-11-07T00:00:00Z'),
    elapsed = 0,
    dispatchedAt,
    polls = 0;
  const advance = (ms) => {
    elapsed += ms;
    time += ms;
  };
  const scope = {
    approved: true,
    operationId: 'local-simulation',
    sourceSha: sha,
    actorId: 1234,
    applicationBuildRunId: 1001,
    toolingRunId: 1002,
    requestSha256: 'a'.repeat(64),
    allowanceUsd: 30,
    testSeconds: 7200,
    attempts: 1,
    deployProduction: false,
    latestTestStart: '2026-11-07T00:10:00Z',
    cleanupDeadline: '2026-11-07T03:10:00Z',
  };
  const records = new Map(),
    writes = [],
    events = [];
  const flags = new Map(
    ['actions/variables', 'environments/rivet-managed-staging/variables'].map((prefix) => [
      prefix + '/RIVET_AUTOMATED_QUALIFICATION_ENABLED',
      { name: 'RIVET_AUTOMATED_QUALIFICATION_ENABLED', value: 'false', updated_at: 'old' },
    ]),
  );
  const run = () => ({
    id: 71,
    head_sha: sha,
    run_attempt: 1,
    workflow_id: 9,
    event: 'workflow_dispatch',
    actor: { id: 1234 },
    head_branch: 'main',
    created_at: options.laterRun ? '2026-11-07T00:05:00Z' : new Date(dispatchedAt).toISOString(),
    status: polls >= 3 ? 'completed' : 'in_progress',
    conclusion: polls >= 3 ? (options.earlyFailure ? 'failure' : 'success') : null,
  });
  let interruptedClose = false,
    failedRead = false;
  const store = {
    async exists(name) {
      return records.has(name);
    },
    async read(name) {
      assert.ok(records.has(name), name + ' missing');
      return structuredClone(records.get(name));
    },
    async create(name, value) {
      if (options.interruptClose && !interruptedClose && name === 'ADMISSION-CLOSE-0-ACK.private.json') {
        interruptedClose = true;
        throw Error('Simulated closure interruption');
      }
      assert.ok(!records.has(name), name + ' already exists');
      records.set(name, structuredClone(value));
    },
    async update(name, value) {
      records.set(name, structuredClone(value));
    },
  };
  const api = async (method, resource, body) => {
    events.push({ method, resource });
    if (method === 'PATCH') {
      writes.push({ method, resource, body });
      if (
        options.transientEnable &&
        resource.startsWith('actions/') &&
        body.value === 'true' &&
        writes.filter((w) => w.resource === resource && w.body.value === 'true').length === 1
      )
        return { status: 500, value: { message: 'Internal Server Error' }, diagnostics: { requestId: 'ABCD:1234' } };
      if (options.partialEnable && resource.startsWith('environments/') && body.value === 'true')
        return { status: 502 };
      if (options.rejectClose && body.value === 'false') return { status: 502 };
      flags.set(resource, { ...flags.get(resource), value: body.value, updated_at: String(time) });
      advance(1);
      if (options.uncertainAppliedClose && resource.startsWith('actions/') && body.value === 'false')
        return { status: 502 };
      return { status: 204 };
    }
    if (method === 'POST') {
      assert.ok(
        [...flags.values()].every((flag) => flag.value === 'true'),
        'Dispatch requires both enabled flags',
      );
      writes.push({ method, resource, body });
      dispatchedAt = time;
      if (options.interruptPost) throw Error('Simulated operator interruption');
      if (options.lostPost) throw new TypeError('Connection lost following dispatch');
      return { status: options.uncertainPost ? 502 : 204 };
    }
    assert.equal(method, 'GET');
    if (flags.has(resource)) return { status: 200, value: structuredClone(flags.get(resource)) };
    if (resource.endsWith('RIVET_QUALIFICATION_MAX_USD')) return { status: 200, value: { value: '30' } };
    if (resource.endsWith('RIVET_QUALIFICATION_MAX_SECONDS')) return { status: 200, value: { value: '7200' } };
    if (resource === 'git/ref/heads/main') {
      if (options.readFailure && !failedRead) {
        failedRead = true;
        throw options.readFailure;
      }
      return { status: 200, value: { object: { sha: options.mainAdvances && dispatchedAt ? 'f'.repeat(40) : sha } } };
    }
    if (resource === 'actions/workflows/studio-server-qualify-release.yml') return { status: 200, value: { id: 9 } };
    if (resource.includes('/runs?') && options.olderActive && resource.includes('status=queued'))
      return { status: 200, value: { total_count: 1, workflow_runs: [{ id: 8, status: 'queued' }] } };
    if (
      resource.includes('/runs?') &&
      options.competingOnRecovery &&
      writes.length &&
      resource.includes('status=queued')
    )
      return { status: 200, value: { total_count: 1, workflow_runs: [{ id: 8, status: 'queued' }] } };
    if (resource.includes('/runs?'))
      return {
        status: 200,
        value: {
          total_count: dispatchedAt ? 1 : 0,
          workflow_runs:
            dispatchedAt && !options.hiddenRun ? (options.ambiguous ? [run(), { ...run(), id: 72 }] : [run()]) : [],
        },
      };
    if (resource === 'actions/runs/71') {
      polls++;
      if (options.interruptMonitor && polls === 1) throw Error('Simulated operator interruption');
      return { status: 200, value: run() };
    }
    if (resource.startsWith('actions/runs/71/attempts/1/jobs?'))
      return {
        status: 200,
        value: {
          total_count: 1,
          jobs: [
            {
              name: options.earlyFailure ? 'Built' : 'Staging — observe candidate and verify cleanup',
              conclusion: options.earlyFailure && polls >= 3 ? 'failure' : null,
              steps: options.earlyFailure
                ? [
                    {
                      name: 'Read staging disk',
                      status: polls >= 3 ? 'completed' : 'queued',
                      conclusion: polls >= 3 ? 'failure' : null,
                    },
                  ]
                : [{ name: stepName, status: polls >= 2 ? 'in_progress' : 'queued' }],
            },
          ],
        },
      };
    throw Error('Unexpected fake resource: ' + resource);
  };
  return {
    scope,
    store,
    api,
    records,
    writes,
    flags,
    events,
    now: () => time,
    monotonic: () => elapsed,
    advance,
    adjustWall: (ms) => {
      time += ms;
    },
    sleep: async (ms) => advance(ms),
    preflight: async () => ({
      activationReady: !options.blockedPreflight,
      sourceSha: sha,
      applicationBuildRunId: scope.applicationBuildRunId,
      toolingRunId: scope.toolingRunId,
    }),
    progress: () => {},
    discoveryPolls: 2,
  };
}

test('blocked preflight performs no mutation', async () => {
  const f = fixture({ blockedPreflight: true });
  await assert.rejects(runOperator(f), /preflight/i);
  assert.equal(f.writes.length, 0);
});

test('an empty packet digest cannot start an unbound legacy dispatch', async () => {
  const f = fixture();
  f.scope.releasePacketDigest = '';
  await assert.rejects(runOperator(f), /prepared release directory/);
  assert.deepEqual(f.events, []);
  assert.equal(f.records.size, 0);
});

for (const embedded of [true, false])
  test(`one dispatch uses the approved build and ${embedded ? 'embedded' : 'separate'} tooling, then closes admission`, async () => {
    const f = fixture();
    if (embedded) f.scope.toolingRunId = f.scope.applicationBuildRunId;
    assert.equal((await runOperator(f)).conclusion, 'success');
    assert.deepEqual(
      f.writes.map((w) => w.method),
      ['PATCH', 'PATCH', 'POST', 'PATCH', 'PATCH'],
    );
    const dispatch = f.writes.find((write) => write.method === 'POST');
    assert.equal(dispatch.body.inputs.build_run_id, String(f.scope.applicationBuildRunId));
    assert.equal(dispatch.body.inputs.tooling_run_id, embedded ? '' : String(f.scope.toolingRunId));
    assert.deepEqual(dispatch.body.inputs, f.records.get('OPERATOR-INTENT.private.json').inputs);
    assert.equal(dispatch.body.inputs.deploy_production, 'false');
    assert.equal(
      dispatch.body.inputs.approved_release_digest,
      undefined,
      'Keep legacy/manual dispatch inputs unchanged',
    );
    assert.ok([...f.flags.values()].every((flag) => flag.value === 'false'));
    assert.ok(f.records.has('OPERATOR-COMPLETED.private.json'));
  });

test('partial enable cannot dispatch or replay activation', async () => {
  const f = fixture({ partialEnable: true });
  await assert.rejects(runOperator(f), /Uncertain/);
  assert.equal(f.writes.filter((w) => w.method === 'POST').length, 0);
  const count = f.writes.length;
  await assert.rejects(runOperator(f), /intent|existing/i);
  assert.equal(f.writes.length, count);
});
test('uncertain dispatch observes the existing run without repeating POST', async () => {
  for (const options of [{ uncertainPost: true }, { lostPost: true }]) {
    const f = fixture(options);
    const result = await runOperator(f);
    assert.equal(result.runId, 71);
    assert.equal(result.admissionClosed, true);
    assert.equal(f.writes.filter((w) => w.method === 'POST').length, 1);
  }
});
test('interrupted dispatch resumes discovery and monitoring without re-enabling or posting', async () => {
  const f = fixture({ interruptPost: true });
  await assert.rejects(runOperator(f), /interruption/);
  const before = f.writes.length;
  const result = await runOperator({ ...f, observeOnly: true });
  assert.equal(result.runId, 71);
  assert.equal(f.writes.filter((w) => w.method === 'POST').length, 1);
  assert.equal(f.writes.slice(before).filter((w) => w.body.value === 'true').length, 0);
});
test('a packet-backed run resumes observation after losing the local packet, without another dispatch', async (t) => {
  const f = fixture({ interruptMonitor: true });
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'qualification-observe-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const digest = (char) => 'sha256:' + char.repeat(64);
  const release = {
    sourceSha: sha,
    applicationSourceSha: 'a'.repeat(40),
    applicationInputsDigest: digest('a'),
    applicationBuildRunId: f.scope.applicationBuildRunId,
    toolingRunId: f.scope.toolingRunId,
    applicationBuildRunAttempt: 2,
    toolingRunAttempt: 1,
    predecessorManifestDigest: digest('b'),
    publicationManifestDigest: digest('c'),
    toolingPublicationDigest: digest('d'),
  };
  const file = path.join(directory, packetName);
  await fs.writeFile(file, JSON.stringify({ protocol: 1, release }));
  Object.assign(f.scope, (await readPreparedRelease(directory)).approvalInputs);
  const preflight = f.preflight;
  f.preflight = async () => ({
    ...(await preflight()),
    installedManifestDigest: release.predecessorManifestDigest,
    publicationManifestDigest: release.publicationManifestDigest,
    releaseSources: {
      dispatchSha: sha,
      application: {
        sourceSha: release.applicationSourceSha,
        runId: String(release.applicationBuildRunId),
        runAttempt: 2,
      },
      tooling: {
        sourceSha: sha,
        runId: String(release.toolingRunId),
        runAttempt: 1,
        applicationInputsDigest: release.applicationInputsDigest,
        publicationDigest: release.toolingPublicationDigest,
      },
    },
  });
  await assert.rejects(runOperator({ ...f, packetDirectory: directory }), /interruption/);
  const input = f.writes.find((write) => write.method === 'POST').body.inputs.approved_release_digest;
  assert.equal(input, qualificationReleaseDigest(release));
  assert.equal(input, f.records.get('DISPATCH-COMMAND-INTENT.private.json').inputs.approved_release_digest);
  assert.notEqual(
    input,
    f.scope.releasePacketDigest,
    'Hosted checks use observed artifacts, not private packet metadata',
  );
  await fs.unlink(file);
  assert.equal((await runOperator({ ...f, observeOnly: true })).conclusion, 'success');
  assert.equal(f.writes.filter((w) => w.method === 'POST').length, 1);
  assert.ok([...f.flags.values()].every((flag) => flag.value === 'false'));
});
test('interruption after the first close write observes it and closes only the untouched scope', async () => {
  const f = fixture({ interruptClose: true });
  await assert.rejects(runOperator(f), /closure interruption/);
  const result = await runOperator({ ...f, observeOnly: true });
  assert.equal(result.conclusion, 'success');
  assert.equal(f.writes.filter((w) => w.method === 'POST').length, 1);
  for (const resource of f.flags.keys())
    assert.equal(f.writes.filter((w) => w.resource === resource && w.body.value === 'false').length, 1);
});
test('an uncertain applied close is confirmed by readback without replay', async () => {
  const f = fixture({ uncertainAppliedClose: true });
  assert.equal((await runOperator(f)).conclusion, 'success');
  for (const resource of f.flags.keys())
    assert.equal(f.writes.filter((w) => w.resource === resource && w.body.value === 'false').length, 1);
});
test('an uncertain close still reading true cannot replay its command', async () => {
  const f = fixture({ rejectClose: true });
  await assert.rejects(runOperator(f), /Uncertain/);
  const count = f.writes.length;
  await assert.rejects(runOperator({ ...f, observeOnly: true }), /recovery exhausted/);
  assert.equal(f.writes.length, count);
});
test('preflight for another candidate cannot authorize this dispatch', async () => {
  const f = fixture();
  await assert.rejects(
    runOperator({ ...f, preflight: async () => ({ activationReady: true, sourceSha: 'f'.repeat(40) }) }),
    /Preflight binding/,
  );
  assert.equal(f.writes.length, 0);
});
test('early failure closes admission and identifies the failed step without dispatching again', async () => {
  const f = fixture({ earlyFailure: true });
  let latest;
  const result = await runOperator({ ...f, progress: (snapshot) => (latest = snapshot) });
  assert.equal(result.conclusion, 'failure');
  assert.equal(latest.jobs[0].step, 'Read staging disk');
  assert.match(latest.nextAction, /Stop.*cleanup/);
  assert.equal(result.nextAction, latest.nextAction);
  assert.deepEqual(result.jobs, latest.jobs);
  assert.equal(f.records.get('OPERATOR-COMPLETED.private.json').nextAction, undefined);
  assert.equal(f.writes.filter((write) => write.method === 'POST').length, 1);
  assert.ok([...f.flags.values()].every((flag) => flag.value === 'false'));
});
test('a terminal run closes admission even when its job diagnostics cannot be read', async () => {
  const f = fixture({ earlyFailure: true });
  const api = f.api;
  let terminal = false;
  f.api = async (method, resource, ...args) => {
    const reply = await api(method, resource, ...args);
    if (resource === 'actions/runs/71') terminal = reply.value.status === 'completed';
    if (terminal && resource.includes('/jobs?')) return { status: 403 };
    return reply;
  };
  await assert.rejects(runOperator(f), /Required operator read failed/);
  assert.ok([...f.flags.values()].every((flag) => flag.value === 'false'));
  assert.ok(f.records.has('ADMISSION-CLOSED.private.json'));
  assert.ok(!f.records.has('OPERATOR-COMPLETED.private.json'));
  const writes = f.writes.length;
  const result = await runOperator({ ...f, api, observeOnly: true });
  assert.equal(result.conclusion, 'failure');
  assert.equal(result.jobs[0].step, 'Read staging disk');
  assert.equal(f.writes.length, writes);
});
test('a new attempt of the same GitHub run cannot be treated as the owned attempt during closure', async () => {
  const f = fixture({ earlyFailure: true });
  const api = f.api;
  let terminal;
  f.api = async (method, resource, ...args) => {
    const reply = await api(method, resource, ...args);
    if (resource === 'actions/runs/71' && reply.value.status === 'completed') terminal = reply.value;
    if (terminal && resource.includes('status=queued'))
      return {
        status: 200,
        value: { total_count: 1, workflow_runs: [{ ...terminal, status: 'queued', run_attempt: 2 }] },
      };
    // Active-state reads can straddle the rerun. The older view must not hide attempt two.
    if (terminal && resource.includes('status=waiting'))
      return { status: 200, value: { total_count: 1, workflow_runs: [{ ...terminal, status: 'waiting' }] } };
    return reply;
  };
  await assert.rejects(runOperator(f), /Another release is active/);
  assert.deepEqual(
    f.writes.map((w) => w.method),
    ['PATCH', 'PATCH', 'POST'],
  );
  assert.ok(!f.records.has('ADMISSION-CLOSE-INTENT.private.json'));
});
test('a missing, ambiguous or late run cannot bind a dispatch or trigger a second POST on recovery', async () => {
  for (const [options, failure] of [
    [{ hiddenRun: true }, /not observed/],
    [{ ambiguous: true }, /Ambiguous dispatch/],
    [{ laterRun: true }, /not observed/],
  ]) {
    const f = fixture(options);
    await assert.rejects(runOperator(f), failure);
    await assert.rejects(runOperator({ ...f, observeOnly: true }), failure);
    assert.equal(f.writes.filter((w) => w.method === 'POST').length, 1);
    assert.ok(!f.records.has('OPERATOR-RUN.private.json'));
  }
});
test('an older queued run outside the latest-history page blocks activation', async () => {
  const f = fixture({ olderActive: true });
  await assert.rejects(runOperator(f), /active/);
  assert.equal(f.writes.length, 0);
});

test('a repeated run across active inventory pages cannot hide a competing owner during closure', async () => {
  const f = fixture();
  const api = f.api;
  f.api = (method, resource, ...args) => {
    if (f.records.has('OPERATOR-RUN.private.json') && resource.includes('/runs?status=queued'))
      return { status: 200, value: { total_count: 2, workflow_runs: [{ id: 71, status: 'queued' }] } };
    return api(method, resource, ...args);
  };
  await assert.rejects(runOperator(f), /repeated active run/);
  assert.deepEqual(
    f.writes.map((w) => w.method),
    ['PATCH', 'PATCH', 'POST'],
  );
  assert.ok(!f.records.has('OPERATOR-COMPLETED.private.json'));
});
test('a truncated JSON read or read timeout is retried without replaying dispatch', async () => {
  for (const readFailure of [
    new SyntaxError('Truncated response'),
    new DOMException('Read timed out', 'TimeoutError'),
  ]) {
    const f = fixture({ readFailure });
    assert.equal((await runOperator(f)).conclusion, 'success');
    assert.equal(f.writes.filter((w) => w.method === 'POST').length, 1);
  }
});
test('closed, expired or altered approval cannot activate', async () => {
  for (const kind of ['closed', 'expired', 'production']) {
    const f = fixture();
    if (kind === 'closed') await f.store.create('CAMPAIGN-CLOSED.private.json', { closed: true });
    if (kind === 'expired') f.scope.latestTestStart = '2026-11-06T00:00:00Z';
    if (kind === 'production') f.scope.deployProduction = true;
    await assert.rejects(runOperator(f));
    assert.equal(f.writes.length, 0);
  }
});

test('authorized admission recovery retries one flag and dispatches exactly once', async () => {
  const f = fixture({ transientEnable: true });
  f.scope.admissionRecovery = { maxAttempts: 2, deadline: '2026-11-07T00:01:00Z' };
  assert.equal((await runOperator(f)).conclusion, 'success');
  assert.equal(f.writes.filter((w) => w.method === 'POST').length, 1);
  assert.equal(
    f.writes.filter((w) => w.method === 'PATCH' && w.resource.startsWith('actions/') && w.body.value === 'true').length,
    2,
  );
  assert.equal(f.records.get('ADMISSION-ENABLE-0-ACK.private.json').requestId, 'ABCD:1234');
});
test('without retry permission a 500 never dispatches or replays', async () => {
  const f = fixture({ transientEnable: true });
  await assert.rejects(runOperator(f), /recovery exhausted/);
  assert.equal(f.writes.filter((w) => w.method === 'PATCH').length, 1);
  assert.equal(f.writes.filter((w) => w.method === 'POST').length, 0);
});

test('main advancing after dispatch cannot prevent closing the owned admission flags', async () => {
  const f = fixture({ mainAdvances: true });
  assert.equal((await runOperator(f)).conclusion, 'success');
  assert.ok([...f.flags.values()].every((flag) => flag.value === 'false'));
  assert.equal(f.writes.filter((w) => w.method === 'POST').length, 1);
});

test('a competing release discovered during recovery prevents another PATCH or dispatch', async () => {
  const f = fixture({ transientEnable: true, competingOnRecovery: true });
  f.scope.admissionRecovery = { maxAttempts: 2, deadline: '2026-11-07T00:01:00Z' };
  await assert.rejects(runOperator(f), /Another release is active/);
  assert.equal(f.writes.filter((w) => w.method === 'PATCH').length, 1);
  assert.equal(f.writes.filter((w) => w.method === 'POST').length, 0);
});

function withCapacity(f, readings, { floor = 8, topology = 'shared-region' } = {}) {
  f.scope.capacityWait = { approvedAt: new Date(f.now()).toISOString(), minimumFree: { CPUS: floor } };
  const { requestSha256: _oldDigest, ...approved } = f.scope;
  f.scope.requestSha256 = createHash('sha256').update(JSON.stringify(approved)).digest('hex');
  const stages = [];
  f.capacity = {
    inspectTargets(ctx) {
      ctx.check();
      stages.push('targets');
      return topology;
    },
    readCapacity(ctx, { final = false } = {}) {
      ctx.check();
      assert.equal(final, stages.includes('preflight'), 'Only the final read must refresh disks after preflight');
      assert.ok(readings.length, 'Unexpected quota read');
      const free = readings.shift();
      stages.push('free=' + free);
      return { initialProvisioning: { quotas: [{ metric: 'CPUS', limit: 100, usage: 100 - free, additional: 8 }] } };
    },
  };
  const preflight = f.preflight;
  f.preflight = (ctx) => {
    ctx.check();
    stages.push('preflight');
    return preflight();
  };
  return stages;
}

test('existing host-side production callers can still use the two-argument GET retry wrapper', async () => {
  const statuses = [503, 200, 503];
  const delays = [];
  const request = createOperatorApi(
    async () => ({ status: statuses.shift() }),
    async (ms) => delays.push(ms),
  );
  assert.equal((await request('GET', 'test')).status, 200);
  assert.equal((await request('POST', 'test')).status, 503);
  assert.deepEqual(delays, [500]);
});

test('only shared-region executions poll, then recheck quota after full preflight before one dispatch', async () => {
  for (const [topology, readings, expected] of [
    ['shared-region', [8, 8], ['targets', 'free=8', 'preflight', 'free=8']],
    ['shared-region', [4, 6, 8, 9], ['targets', 'free=4', 'free=6', 'free=8', 'preflight', 'free=9']],
    ['separate-region', [], ['targets', 'preflight']],
  ]) {
    const f = fixture();
    const stages = withCapacity(f, readings, { topology });
    assert.equal((await runOperator(f)).conclusion, 'success');
    assert.deepEqual(stages, expected);
    assert.equal(f.writes.filter((w) => w.method === 'POST').length, 1);
    assert.equal(f.records.has('CAPACITY-WAIT-STARTED.private.json'), topology === 'shared-region');
    const evidence = f.records.get('OPERATOR-INTENT.private.json').capacityWait;
    if (topology === 'shared-region') {
      const readCount = stages.filter((stage) => stage.startsWith('free=')).length;
      assert.equal(evidence.samples, readCount);
      assert.equal(evidence.pollingMs, (readCount - 2) * 30000);
      assert.equal(evidence.finalQuotas[0].free, Number(stages.at(-1).slice(5)));
    } else assert.equal(evidence, undefined);
  }
});

test('capacity stops are non-success, leave admission untouched and cannot start another wait', async () => {
  for (const [floor, readings, latestMs, reason] of [
    [105, [20], 600000, 'impossible'],
    [8, [4], 120000, 'expired'],
    [32, [32, 31], 600000, 'final-shortage'],
  ]) {
    const f = fixture();
    f.scope.latestTestStart = new Date(f.now() + latestMs).toISOString();
    const stages = withCapacity(f, readings, { floor });
    const result = await runOperator(f);
    assert.equal(result.conclusion, 'not-started');
    assert.equal(result.reason, reason);
    assert.equal(result.quotas[0].required, floor);
    const initial = [...stages];
    await assert.rejects(runOperator(f), /already started/);
    assert.deepEqual(stages, initial);
    assert.equal(f.writes.length, 0);
    assert.deepEqual([...f.records.keys()], ['CAPACITY-WAIT-STARTED.private.json']);
  }
});

test('only a quota read completed before the 90-second preflight reserve can authorize progress', async () => {
  for (const readMs of [4_999, 5_000]) {
    const f = fixture();
    f.scope.latestTestStart = new Date(f.now() + 95_000).toISOString();
    const stages = withCapacity(f, [8, 8]);
    const read = f.capacity.readCapacity;
    f.capacity.readCapacity = (...args) => {
      const result = read(...args);
      f.advance(readMs);
      return result;
    };
    if (readMs === 4_999) {
      assert.equal((await runOperator(f)).conclusion, 'success');
      assert.deepEqual(stages, ['targets', 'free=8', 'preflight', 'free=8']);
    } else {
      await assert.rejects(runOperator(f), (error) => error.cause instanceof DeadlineExpiredError);
      assert.deepEqual(stages, ['targets', 'free=8']);
      assert.deepEqual(f.writes, []);
      assert.deepEqual([...f.records.keys()], ['CAPACITY-WAIT-STARTED.private.json']);
    }
  }
});

test('a provider read error before or after preflight stops admission and preserves the original error', async () => {
  for (const failOnRead of [1, 2]) {
    const f = fixture();
    const stages = withCapacity(f, [8]);
    const read = f.capacity.readCapacity;
    const denied = new Error('Quota access denied');
    let reads = 0;
    f.capacity.readCapacity = (...args) => {
      if (++reads === failOnRead) throw denied;
      return read(...args);
    };
    await assert.rejects(runOperator(f), (error) => error === denied);
    assert.equal(reads, failOnRead);
    assert.equal(stages.includes('preflight'), failOnRead === 2);
    assert.deepEqual(f.writes, []);
    assert.deepEqual([...f.records.keys()], ['CAPACITY-WAIT-STARTED.private.json']);
  }
});

test('deadline equality during exclusive command persistence fences both the first PATCH and dispatch POST', async () => {
  for (const name of ['ADMISSION-ENABLE-0-COMMAND-INTENT.private.json', 'DISPATCH-COMMAND-INTENT.private.json']) {
    const f = fixture();
    withCapacity(f, [8, 8]);
    const create = f.store.create;
    f.store.create = async (file, value) => {
      await create(file, value);
      if (file === name) f.advance(Date.parse(f.scope.latestTestStart) - f.now());
    };
    await assert.rejects(runOperator(f), /expir|uncertain/i);
    assert.equal(f.writes.filter((w) => w.method === 'POST').length, 0);
    assert.equal(f.writes.length, name.startsWith('ADMISSION') ? 0 : 2);
    await assert.rejects(runOperator(f));
  }
});

test('a final preflight finishing at the cutoff cannot create an activation intent', async () => {
  const f = fixture();
  withCapacity(f, [8]);
  const preflight = f.preflight;
  f.preflight = async (ctx) => {
    const result = await preflight(ctx);
    f.advance(600000);
    return result;
  };
  assert.equal((await runOperator(f)).reason, 'expired');
  assert.equal(f.writes.length, 0);
  assert.ok(!f.records.has('OPERATOR-INTENT.private.json'));
});

test('quota polling stops when the next poll cannot fit before admission recovery expires', async () => {
  const f = fixture();
  f.scope.admissionRecovery = { maxAttempts: 2, deadline: new Date(f.now() + 20000).toISOString() };
  const stages = withCapacity(f, [4]);
  const result = await runOperator(f);
  assert.equal(result.conclusion, 'not-started');
  assert.equal(result.reason, 'expired');
  assert.deepEqual(stages, ['targets', 'free=4']);
  assert.deepEqual(f.writes, []);
  assert.ok(!f.records.has('OPERATOR-INTENT.private.json'));
});

test('a clock step immediately after approval validation cannot extend activation', async () => {
  const f = fixture();
  withCapacity(f, [8, 8]);
  let reads = 0;
  const now = f.now,
    preflight = f.preflight;
  f.now = () => {
    if (++reads === 2) f.adjustWall(-480_000);
    return now();
  };
  f.preflight = (ctx) => {
    const result = preflight(ctx);
    f.advance(600000);
    return result;
  };
  assert.equal((await runOperator(f)).conclusion, 'not-started');
  assert.equal(f.writes.length, 0);
  assert.ok(!f.records.has('OPERATOR-INTENT.private.json'));
});

test('clock rollback cannot extend the separate admission-recovery deadline', async () => {
  const f = fixture({ transientEnable: true });
  f.scope.admissionRecovery = { maxAttempts: 2, deadline: new Date(f.now() + 60000).toISOString() };
  withCapacity(f, [8, 8]);
  const create = f.store.create;
  f.store.create = async (name, value) => {
    await create(name, value);
    if (name === 'ADMISSION-ENABLE-0-RETRY-1-COMMAND-INTENT.private.json') {
      f.advance(60_000);
      f.adjustWall(-65_000);
    }
  };
  await assert.rejects(runOperator(f), /Admission recovery deadline expired/);
  assert.deepEqual(
    f.writes.map((w) => w.method),
    ['PATCH'],
  );
  assert.ok(!f.records.has('DISPATCH-COMMAND-INTENT.private.json'));
});

test('a slow dispatch journal, a closed campaign or clock rollback at send cannot launch an unbindable run', async () => {
  for (const [failure, expected] of [
    ['late journal', /Dispatch binding deadline expired/],
    ['campaign closed', /Campaign is closed/],
    ['clock rollback at send', /Outside recorded dispatch window/],
  ]) {
    const f = fixture();
    withCapacity(f, [8, 8]);
    const create = f.store.create,
      invoke = f.api;
    f.store.create = async (name, value) => {
      await create(name, value);
      if (name !== 'DISPATCH-COMMAND-INTENT.private.json') return;
      if (failure === 'late journal') f.advance(60000);
      if (failure === 'campaign closed') await create('CAMPAIGN-CLOSED.private.json', { closed: true });
    };
    f.api = async (method, path, body, context) => {
      if (method === 'POST' && failure === 'clock rollback at send') {
        // The real transport repeats this check after obtaining credentials.
        f.adjustWall(-1);
        context.check();
      }
      return invoke(method, path, body);
    };
    await assert.rejects(runOperator(f), expected);
    assert.deepEqual(
      f.writes.map((w) => w.method),
      ['PATCH', 'PATCH'],
    );
    assert.ok(f.records.has('DISPATCH-COMMAND-INTENT.private.json'));
    assert.ok(!f.records.has('OPERATOR-COMPLETED.private.json'));
  }
});

test('two invocations racing the same approval can consume only one wait and dispatch', async () => {
  const f = fixture();
  withCapacity(f, [8, 8]);
  const starts = await Promise.allSettled([runOperator(f), runOperator(f)]);
  assert.equal(
    starts.filter((result) => result.status === 'fulfilled' && result.value.conclusion === 'success').length,
    1,
  );
  const loser = starts.find((result) => result.status === 'rejected');
  assert.match(loser.reason.message, /already exists|already started|intent/i);
  assert.equal(f.writes.filter((w) => w.method === 'POST').length, 1);
});

test('a conflicting activation journal cannot be reported as a harmless capacity stop', async () => {
  const f = fixture();
  withCapacity(f, [8], { floor: 101 });
  const inspect = f.capacity.readCapacity;
  f.capacity.readCapacity = async (...args) => {
    await f.store.create('DISPATCH-COMMAND-INTENT.private.json', { at: new Date(f.now()).toISOString() });
    return inspect(...args);
  };
  await assert.rejects(runOperator(f), /Possible activation; reconcile/);
  assert.equal(f.writes.length, 0);
});

test('cancelled read backoff never repeats the GET or enables admission', async () => {
  const f = fixture({ readFailure: new TypeError('Network fault') });
  withCapacity(f, []);
  const cancel = new AbortController();
  f.sleep = async () => {
    cancel.abort(new Error('Cancelled by operator'));
  };
  await assert.rejects(runOperator({ ...f, signal: cancel.signal }), /Cancelled by operator/);
  assert.equal(f.events.filter((e) => e.resource === 'git/ref/heads/main').length, 1);
  assert.equal(f.writes.length, 0);
});

test('cancellation after dispatch cannot suppress exact-run observation and closure', async () => {
  const f = fixture();
  const stages = withCapacity(f, [8, 8]);
  const cancel = new AbortController();
  const invoke = f.api;
  f.api = async (method, ...args) => {
    const response = await invoke(method, ...args);
    if (method === 'POST') cancel.abort(new Error('Cancelled after send'));
    return response;
  };
  assert.equal((await runOperator({ ...f, signal: cancel.signal })).conclusion, 'success');
  assert.deepEqual(stages, ['targets', 'free=8', 'preflight', 'free=8']);
  assert.deepEqual(
    f.writes.map((w) => w.method),
    ['PATCH', 'PATCH', 'POST', 'PATCH', 'PATCH'],
  );
  assert.equal((await runOperator({ ...f, signal: cancel.signal, observeOnly: true })).conclusion, 'success');
  assert.equal(stages.length, 4);
});

test('late cleanup reads leave the dispatch unresolved without replay', async () => {
  const f = fixture();
  withCapacity(f, [8, 8]);
  const invoke = f.api;
  f.api = async (method, path, ...args) => {
    if (path === 'actions/runs/71') f.advance(Date.parse(f.scope.cleanupDeadline) - f.now());
    return invoke(method, path, ...args);
  };
  await assert.rejects(runOperator(f), /Observation\/cleanup.*expired/);
  assert.ok(!f.records.has('OPERATOR-COMPLETED.private.json'));
  assert.equal(f.writes.filter((w) => w.method === 'POST').length, 1);
});
