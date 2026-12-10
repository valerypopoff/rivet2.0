import {
  prepareProviderQualificationSettings,
  verifyProviderQualificationSettings,
  verifyContinuityProxySettings,
} from './qualification/provider-settings.mjs';
import { serveProtectedRequests } from './test-fixtures/protected-requests.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import https from 'node:https';
import http2 from 'node:http2';
import { EventEmitter } from 'node:events';
import { Readable, PassThrough } from 'node:stream';
import { performance } from 'node:perf_hooks';
import { parse } from 'yaml';
import { ProviderRequestContinuity, qualifyProtectedProxyRoll } from './qualification/provider-request-continuity.mjs';
import { ManagedReleaseGate } from './kubernetes-managed-release-gate.mjs';
import { observeHpaContinuity } from './qualification/provider-proxy-hpa.mjs';
import { RuntimeControlLocalGate } from './kubernetes-runtime-control-local.mjs';
import { continuityStages, continuityTimeoutMs } from './lib/request-continuity.mjs';
import { autoscalerPolicy } from './lib/execution-autoscaler.mjs';
// test-style: fixture-read: Run the serialized test project and generated fixture code, without asserting production source text.

const profile = {
  protocol: 1,
  maxProtectedRequestSeconds: 300,
  backendServiceDrainSeconds: 600,
  propagationSeconds: 60,
  proxyPreStopDelaySeconds: 660,
  proxyTerminationGracePeriodSeconds: 900,
};
const pod = (uid, deleting = false) => ({
  metadata: {
    name: uid,
    uid,
    labels: { 'app.kubernetes.io/component': 'proxy' },
    ...(deleting ? { deletionTimestamp: new Date().toISOString() } : {}),
  },
  status: {
    conditions: [{ type: 'Ready', status: 'True' }],
    containerStatuses: [{ name: 'proxy', containerID: uid + '-process', state: { running: {} } }],
  },
});
function fixture() {
  const events = [],
    before = [pod('old1'), pod('old2')],
    after = [pod('new1'), pod('new2')];
  let patched = false,
    observations = 0;
  const deployment = {
    metadata: { uid: 'deployment', resourceVersion: '7', labels: { 'app.kubernetes.io/instance': 'fixture' } },
    spec: {
      replicas: 2,
      strategy: { type: 'RollingUpdate', rollingUpdate: { maxUnavailable: 0 } },
      template: {
        metadata: { annotations: { existing: 'retained' } },
        spec: {
          terminationGracePeriodSeconds: 900,
          containers: [{ lifecycle: { preStop: { exec: { command: ['/bin/sh', '-c', 'sleep 660'] } } } }],
        },
      },
    },
  };
  const gate = {
    config: { release: 'fixture' },
    operation: {
      operationId: randomUUID(),
      expiresAt: new Date(Date.now() + 120_000).toISOString(),
      policy: autoscalerPolicy({}),
      requestContinuityProfile: profile,
      installed: { qualificationValues: {} },
    },
    assertProofContext: async () => events.push('context'),
    kube: async (args) => {
      events.push(args[0]);
      if (args[0] === 'get') return { stdout: JSON.stringify(deployment) };
      assert.equal(args[0], 'patch');
      const patch = JSON.parse(args.at(-1));
      assert.deepEqual(patch.slice(0, 2), [
        { op: 'test', path: '/metadata/uid', value: 'deployment' },
        { op: 'test', path: '/metadata/resourceVersion', value: '7' },
      ]);
      assert.equal(patch[2].value.existing, 'retained');
      patched = true;
      return { stdout: '' };
    },
    pods: async () =>
      patched ? (observations++ === 0 ? [pod('old1', true), pod('old2'), pod('new1')] : after) : before,
    artifact: async () => events.push('intent'),
    verifyProtectedProxyAvailability: async () => ({
      profile,
      protectedProxies: true,
      actualBackendServiceDrainSeconds: 600,
      policyBackendServiceDrainSeconds: 600,
      proxyUid: deployment.metadata.uid,
      proxyPodUids: (await gate.pods()).filter((p) => !p.metadata.deletionTimestamp).map((p) => p.metadata.uid),
    }),
  };
  const probes = {
    startCohort: async (stage) => events.push('accepted:' + stage),
    settleCohort: async (stage) => events.push('complete:' + stage),
  };
  const waitFor = async (_label, check) => {
    for (let i = 0; i < 3; i++) if (await check()) return;
    throw Error(`Fixture did not settle: ${_label}`);
  };
  return { gate, probes, waitFor, events, deployment };
}
function recordingFixture(pages) {
  const { gate } = fixture();
  const probes = new ProviderRequestContinuity(gate);
  probes.workflowId = 'fixture';
  const rows = Array.from({ length: 15 }, (_, i) => ({
    id: 'recording-' + i,
    workflowId: 'fixture',
    executionIdentity: { correlationId: 'call-' + i },
    status: 'succeeded',
  }));
  probes.requests = rows.map((r) => ({ correlationId: r.executionIdentity.correlationId }));
  let reads = 0;
  gate.requestWorkflow = async (_base, url, { signal }) => {
    assert.equal(url, '/api/workflows/recordings/workflows/fixture/runs?page=1&pageSize=100&status=all');
    assert.ok(signal instanceof AbortSignal && !signal.aborted);
    return {
      workflowId: 'fixture',
      hasMore: false,
      totalRuns: 15,
      runs: rows,
      ...(await pages(rows, ++reads, signal)),
    };
  };
  return { probes, gate, reads: () => reads };
}

test('continuity requires a complete recording page despite asynchronous visibility and separate count and row reads', async () => {
  const f = recordingFixture((rows, read) => {
    assert.ok(f.probes.requests.every((r) => !r.recordingId));
    if (read === 1) return { totalRuns: 13, runs: rows.slice(0, 13) };
    if (read === 2) return { totalRuns: 14 };
    return { runs: [...rows].reverse() };
  });
  await f.probes.verifyRecordings();
  assert.equal(f.reads(), 3);
  assert.ok(f.probes.requests.every((r, i) => r.recordingId === 'recording-' + i));
});

test('missing recordings expire within the original budget and even a late complete page cannot pass', async (t) => {
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  for (const lateComplete of [false, true]) {
    const f = recordingFixture((rows) => {
      now += 5000;
      return { runs: lateComplete ? rows : rows.slice(0, 13) };
    });
    f.gate.operation.expiresAt = new Date(Date.now() + 5000).toISOString();
    await assert.rejects(f.probes.verifyRecordings(), {
      providerFailure: {
        check: 'recording-verification',
        reason: 'deadline',
        expected: 15,
        visible: lateComplete ? 15 : 13,
      },
    });
    assert.equal(f.reads(), 1);
    assert.ok(f.probes.requests.every((r) => !r.recordingId));
  }
});

test('invalid recording evidence and failed reads fail immediately even when some records are missing', async () => {
  for (const [reason, page] of [
    ['duplicate', ([a]) => ({ runs: [a, a] })],
    ['duplicate', ([a, b]) => ({ runs: [a, { ...b, id: a.id }] })],
    ['unexpected', ([a]) => ({ runs: [{ ...a, executionIdentity: { correlationId: 'foreign' } }] })],
    ['unexpected', () => ({ totalRuns: 16 })],
    ['unsuccessful', ([a]) => ({ runs: [{ ...a, status: 'failed' }] })],
    ['invalid-evidence', () => ({ hasMore: true })],
    [
      'read-failed',
      () => {
        throw new Error('private provider detail');
      },
    ],
  ]) {
    const f = recordingFixture(page);
    await assert.rejects(f.probes.verifyRecordings(), (error) => error.providerFailure?.reason === reason);
    assert.equal(f.reads(), 1);
  }
});

test('expired admission, failed requests and ambiguous request correlations do not query the catalog', async () => {
  for (const [reason, change] of [
    [
      'deadline',
      (f) => {
        f.gate.operation.expiresAt = new Date(0).toISOString();
      },
    ],
    ['invalid-evidence', (f) => f.probes.failures.push({ stage: 'protected-roll' })],
    [
      'invalid-evidence',
      (f) => {
        f.probes.requests[0].correlationId = f.probes.requests[1].correlationId;
      },
    ],
  ]) {
    const f = recordingFixture(() => ({}));
    change(f);
    await assert.rejects(f.probes.verifyRecordings(), (error) => error.providerFailure?.reason === reason);
    assert.equal(f.reads(), 0);
  }
});

test(
  'staging cancellation interrupts the real recording HTTP client before the body completes',
  { timeout: 5000 },
  async (t) => {
    const controller = new AbortController();
    let reads = 0;
    const server = http.createServer((_req, res) => {
      reads++;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.write('{"runs":[');
      controller.abort();
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    t.after(() => {
      server.closeAllConnections();
      return new Promise((resolve) => server.close(resolve));
    });
    const f = recordingFixture();
    f.gate.requestWorkflow = ManagedReleaseGate.prototype.requestWorkflow;
    f.gate.config.baseUrl = `http://127.0.0.1:${server.address().port}`;
    f.gate.secrets = { rivetKey: 'local-test' };
    f.gate.qualificationSignal = controller.signal;
    await assert.rejects(f.probes.verifyRecordings(), {
      providerFailure: { check: 'recording-verification', reason: 'cancelled', expected: 15 },
    });
    assert.equal(reads, 1);
    assert.ok(f.probes.requests.every((r) => !r.recordingId));
  },
);

test('provider native proxy rollout admits every planned duration before one guarded mutation and observes retirement', async () => {
  const f = fixture();
  await qualifyProtectedProxyRoll(f.gate, f.probes, { waitFor: f.waitFor });
  assert.deepEqual(f.probes.replacement.before, ['old1', 'old2']);
  assert.deepEqual(f.probes.replacement.after, ['new1', 'new2']);
  assert.ok(f.probes.replacement.observedAt);
  assert.ok(f.events.indexOf('accepted:duration-295') < f.events.indexOf('intent'));
  assert.ok(f.events.indexOf('intent') < f.events.indexOf('patch'));
  assert.ok(f.events.indexOf('patch') < f.events.indexOf('complete:protected-roll'));
  assert.equal(f.events.filter((e) => e === 'patch').length, 1);
});
test('lost native-roll acknowledgement never retries or certifies replacement', async () => {
  const f = fixture(),
    kube = f.gate.kube;
  f.gate.kube = async (args) => {
    const result = await kube(args);
    if (args[0] === 'patch') throw Error('lost acknowledgement');
    return result;
  };
  await assert.rejects(qualifyProtectedProxyRoll(f.gate, f.probes, { waitFor: f.waitFor }), /lost acknowledgement/);
  assert.equal(f.events.filter((e) => e === 'patch').length, 1);
  assert.equal(f.probes.replacement, undefined);
});

for (const { focused, invalidBody, elapsedMs, expectedFailure, stage = 'execution-retirement' } of [
  { focused: false, invalidBody: false, elapsedMs: 300000, expectedFailure: false },
  { focused: false, invalidBody: true, elapsedMs: 300000, expectedFailure: true },
  { focused: true, invalidBody: false, elapsedMs: 299999, expectedFailure: false },
  { focused: true, stage: 'protected-roll', invalidBody: false, elapsedMs: 243000, expectedFailure: false },
  { focused: true, invalidBody: false, elapsedMs: 300001, expectedFailure: true },
  { focused: true, invalidBody: false, elapsedMs: 179999, expectedFailure: true },
  { focused: true, stage: 'steady-deadline', elapsedMs: 294999, expectedFailure: true },
  { focused: true, stage: 'steady-deadline', elapsedMs: 300000, expectedFailure: false },
  { focused: true, stage: 'steady-deadline', elapsedMs: 300001, expectedFailure: true },
]) {
  test(`protected response diagnostics: ${stage}, focused=${focused}, invalidBody=${invalidBody}, elapsed=${elapsedMs}`, async (t) => {
    let starts = 0,
      issued = 0;
    t.mock.method(performance, 'now', () => (starts++ < 3 ? 0 : elapsedMs));
    const bodies = [];
    const payload = (body) => (body ? (invalidBody ? '{' : JSON.stringify({ output: { value: body } })) : 'ready');
    serveProtectedRequests(t, (body) => {
      if (body) {
        issued++;
        bodies.push(JSON.parse(body));
      }
      return payload(body);
    });
    const f = fixture(),
      probes = new ProviderRequestContinuity(f.gate, { waitFor: f.waitFor });
    if (focused) f.gate.operation.qualification = { tier: 'focused' };
    f.gate.config.baseUrl = 'https://continuity.invalid';
    probes.prepared = true;
    if (stage === 'protected-roll') probes.replacement = { observedAt: new Date().toISOString() };
    probes.endpoint = 'fixture';
    const artifacts = new Map();
    f.gate.artifact = async (name, value) => artifacts.set(name, JSON.parse(value));
    probes.waitForAcceptance = async () => {
      for (const receipt of probes.requests)
        Object.assign(receipt, { acceptedAt: new Date().toISOString(), executionPodUid: 'owner-' + receipt.transport });
    };
    await probes.startCohort(stage);
    const acceptance = artifacts.get('request-continuity-acceptance.json');
    for (const body of bodies)
      assert.equal(body.waitForProxyRetirement, (focused && stage === 'protected-roll') || undefined);
    assert.equal(acceptance.requests.length, 3);
    assert.ok(acceptance.requests.every((r) => r.acceptedAt && r.executionPodUid === 'owner-' + r.transport));
    if (expectedFailure) {
      await assert.rejects(probes.settleCohort(stage));
      for (const receipt of probes.diagnostics().requests) {
        assert.equal(receipt.outcome, 'failed');
        assert.equal(receipt.responseHeaders.status, 200, 'Headers are diagnostic even when validation fails');
        assert.equal(receipt.error.kind, 'response-validation');
        assert.equal(receipt.error.status, 200);
        assert.ok(receipt.error.bodyBytes > 0);
        if (invalidBody) assert.equal(receipt.error.bodyBytes, 1);
        assert.equal(receipt.error.responseEnded, true);
        assert.equal(receipt.executionPodUid, 'owner-' + receipt.transport);
      }
      assert.equal(probes.admissionClosed, true);
    } else await probes.settleCohort(stage);
    assert.equal(issued, 3, 'Connection replacement must never replay a protected POST');
    assert.ok(bodies.every((b) => b.delayMs === (stage === 'steady-deadline' ? 295000 : focused ? 180000 : 300000)));
    assert.ok(bodies.every((b) => Number.isSafeInteger(b.respondAt) === (stage === 'steady-deadline')));
    if (!expectedFailure) {
      assert.equal(probes.requests.find((r) => r.transport === 'pooled-http1').reusedConnection, false);
      assert.ok(probes.requests.every((r) => r.fullBody && r.outcome === 'passed'));
    }
    await probes.close();
  });
}

test('failure diagnostics retain request ownership and source-owned error facts without secret messages or headers', () => {
  const f = fixture(),
    probes = new ProviderRequestContinuity(f.gate);
  const requestId = randomUUID();
  probes.requests.push({ stage: 'execution-retirement', requestId, transport: 'http2', executionPodUid: 'owner' });
  const error = Object.assign(Error('Bearer private-token https://private-url'), {
    code: 'ECONNRESET',
    headers: { authorization: 'private-token' },
    continuityResponse: { status: 200, bodyBytes: 11959, fullBody: false, reason: 'Probe body interrupted' },
  });
  probes.recordFailure('execution-retirement', error, requestId);
  const diagnostic = probes.diagnostics();
  assert.equal(diagnostic.failures[0].code, 'ECONNRESET');
  assert.equal(diagnostic.failures[0].kind, 'incomplete-body');
  assert.equal(diagnostic.failures[0].reason, 'Probe body interrupted');
  assert.equal(diagnostic.failures[0].bodyBytes, 11959);
  assert.equal(diagnostic.requests[0].executionPodUid, 'owner');
  probes.requests[0].executionPodUid = 'changed';
  assert.equal(diagnostic.requests[0].executionPodUid, 'owner', 'Snapshot survives later owner changes');
  assert.ok(!JSON.stringify(diagnostic).includes('private-'));
  assert.equal(probes.admissionClosed, true);
});

test('starting proxy observation waits for normal HPA growth without another rollout', async () => {
  const f = fixture();
  f.gate.operation.qualification = { tier: 'focused' };
  const probes = new ProviderRequestContinuity(f.gate, { waitFor: f.waitFor });
  probes.proxyTemplate = structuredClone(f.deployment.spec.template);
  let reads = 0;
  f.gate.pods = async () => {
    const extra = pod('growing');
    if (++reads === 1) extra.status.conditions[0].status = 'False';
    return [pod('old1'), pod('old2'), extra];
  };
  await probes.beforeProxyTemplates();
  assert.equal(reads, 2);
  assert.deepEqual(probes.replacement.before, ['old1', 'old2', 'growing']);
  assert.ok(!f.events.includes('patch'));
});

test('an acceptance-observation failure stops admission but lets all issued responses finish before transport cleanup', async (t) => {
  const pending = [];
  let sessionDestroyed = false,
    failureNotifications = 0,
    starts = 0;
  t.mock.method(performance, 'now', () => (starts++ < 3 ? 0 : 300000));
  t.mock.method(https, 'request', (_url, _options, callback) => {
    const req = new EventEmitter();
    req.end = (body) => {
      const complete = () => {
        const response = Readable.from([Buffer.from(body ? JSON.stringify({ output: { value: body } }) : 'ready')]);
        response.statusCode = 200;
        response.headers = { 'x-rivet-correlation-id': randomUUID() };
        callback(response);
      };
      if (body) pending.push(complete);
      else queueMicrotask(complete);
    };
    return req;
  });
  t.mock.method(http2, 'connect', () => {
    const session = new EventEmitter();
    session.socket = { alpnProtocol: 'h2' };
    session.destroy = () => {
      sessionDestroyed = true;
    };
    session.request = () => {
      const stream = new PassThrough(),
        end = stream.end.bind(stream);
      stream.end = (body) => {
        const complete = () => {
          assert.equal(sessionDestroyed, false);
          stream.emit('response', { ':status': 200, 'x-rivet-correlation-id': randomUUID() });
          end(body ? JSON.stringify({ output: { value: body } }) : 'ready');
        };
        if (body) pending.push(complete);
        else queueMicrotask(complete);
      };
      return stream;
    };
    return session;
  });
  const f = fixture(),
    probes = new ProviderRequestContinuity(f.gate, { waitFor: f.waitFor, onFailure: () => failureNotifications++ });
  f.gate.config.baseUrl = 'https://continuity.invalid';
  probes.prepared = true;
  probes.endpoint = 'fixture';
  probes.waitForAcceptance = async () => {
    await new Promise(setImmediate);
    assert.equal(pending.length, 3);
    throw Error('acceptance observation failed');
  };
  await assert.rejects(probes.startCohort('execution-retirement'), /acceptance observation failed/);
  assert.equal(failureNotifications, 1, 'Notify the observer before waiting for accepted requests to settle');
  const closing = probes.close();
  await probes.startCohort('next');
  assert.equal(sessionDestroyed, false);
  assert.equal(probes.cohorts.has('next'), false);
  pending.forEach((complete) => complete());
  await closing;
  assert.equal(sessionDestroyed, true);
  assert.ok(probes.requests.every((r) => r.fullBody && r.outcome === 'passed'));
  assert.equal(probes.cohorts.get('execution-retirement').outcome, 'failed');
  assert.equal(probes.failures.length, 1, 'Draining successful responses cannot erase the original failure');
});

test('a proxy snapshot completing after its original deadline cannot start a protected request cohort', async (t) => {
  const f = fixture(),
    probes = new ProviderRequestContinuity(f.gate);
  let clock = 0,
    cohorts = 0;
  t.mock.method(performance, 'now', () => clock);
  f.gate.pods = async () => {
    clock = 300001;
    return [pod('old1'), pod('old2')];
  };
  probes.proxyTemplate = structuredClone(f.deployment.spec.template);
  probes.startCohort = async () => cohorts++;
  await assert.rejects(probes.beforeProxyTemplates(), /Timed out/);
  assert.equal(probes.replacement, undefined);
  assert.equal(cohorts, 0);
});

test('final GCP health polling receives only the remaining proxy observation budget', async (t) => {
  const f = fixture(),
    probes = new ProviderRequestContinuity(f.gate, { waitFor: f.waitFor });
  let clock = 0,
    budget;
  t.mock.method(performance, 'now', () => clock);
  f.gate.pods = async () => {
    clock = 2000;
    return [pod('one'), pod('two')];
  };
  const inspect = f.gate.verifyProtectedProxyAvailability;
  f.gate.verifyProtectedProxyAvailability = async (options) => {
    budget = options?.timeoutMs;
    return inspect();
  };
  await probes.readyProxyPool({ settled: true });
  assert.equal(budget, continuityTimeoutMs(profile) - 2000);
  assert.ok(!f.events.includes('patch'));
});

test('focused qualification cannot invoke the separate cold-proxy rollout', async () => {
  const f = fixture();
  f.gate.operation.qualification = { tier: 'focused' };
  await assert.rejects(qualifyProtectedProxyRoll(f.gate, f.probes, { waitFor: f.waitFor }), /actual update/);
  assert.deepEqual(f.events, []);
});

for (const changed of [true, false]) {
  test(`focused request probe observes the actual template apply without a second rollout: changed=${changed}`, async () => {
    const f = fixture();
    f.gate.operation.qualification = { tier: 'focused' };
    f.gate.operation.installed.qualificationValues = {
      requestContinuity: {
        enabled: true,
        maxProtectedRequestSeconds: 300,
        backendServiceDrainSeconds: 600,
        propagationSeconds: 60,
      },
      lifecycle: { shutdownGraceSeconds: 120, proxy: { preStopDelaySeconds: 660, terminationGracePeriodSeconds: 900 } },
    };
    const probes = new ProviderRequestContinuity(f.gate, { waitFor: f.waitFor });
    probes.proxyTemplate = structuredClone(f.deployment.spec.template);
    if (changed) probes.proxyTemplate.metadata.annotations.release = 'candidate';
    probes.startCohort = async (stage) => f.events.push(`accepted:${stage}`);
    await probes.beforeProxyTemplates();
    assert.equal(probes.replacement.changed, changed);
    assert.deepEqual(probes.replacement.before, ['old1', 'old2']);
    assert.equal(probes.replacement.dispatchedAt, undefined, 'Guard reads and the write have not happened yet');
    probes.dispatchProxyTemplates();
    if (changed) {
      f.events.push('real-template-apply');
      probes.observeProxyPods([pod('new1'), pod('new2')]);
      assert.equal(probes.replacement.observedAt, undefined, 'Missing IDs alone do not prove when termination started');
      probes.observeProxyPods([pod('old1', true), pod('old2'), pod('new1')]);
      probes.observeProxyPods([pod('new1'), pod('new2')]);
      assert.ok(f.events.indexOf('accepted:protected-roll') < f.events.indexOf('real-template-apply'));
      assert.ok(probes.replacement.observedAt);
    } else {
      assert.ok(!f.events.some((e) => e.startsWith('accepted:')));
      assert.equal(probes.replacement.dispatchedAt, undefined);
    }
    assert.ok(!f.events.includes('patch'), 'The probe must observe the real update, never manufacture another one');
  });
}

for (const adopted of [false, true])
  test(`focused journal observes both bridge boundaries for ${adopted ? 'an already-protected singleton' : 'first adoption'}`, async () => {
    const f = fixture(),
      probes = new ProviderRequestContinuity(f.gate),
      stages = [];
    f.gate.operation.qualification = { tier: 'focused' };
    if (adopted) probes.bootstrap = 'already-protected';
    probes.prepared = true;
    const basePods = f.gate.pods;
    f.gate.pods = async () => [...(await basePods()), pod('old3'), pod('old4')];
    probes.startCohort = async (stage) => {
      stages.push(stage);
      probes.cohorts.set(stage, {});
    };
    probes.proxyTemplate = structuredClone(f.deployment.spec.template);
    // A deletion-only Helm change can match every remaining desired field.
    if (!adopted) probes.proxyTemplate.metadata.annotations.release = 'candidate';
    const state = { phase: 'creating', mutations: { policy: {} }, entries: [] };
    await probes.observeJournal({ phase: 'preflight', proxyContinuity: state });
    assert.deepEqual(stages, []);
    state.mutations.bridge = {};
    await probes.observeJournal({ phase: 'preflight', proxyContinuity: state });
    assert.equal(probes.bootstrapHandoff.observedAt, undefined);
    probes.observePublicRoute('bridge');
    state.phase = 'bridge-serving';
    await probes.observeJournal({ phase: 'preflight', proxyContinuity: state });
    await probes.observeJournal({ phase: 'templates', proxyContinuity: state });
    assert.equal(probes.replacement.dispatchedAt, undefined, 'A journal intent is not a template write');
    probes.dispatchProxyTemplates();
    const owner = {
      name: 'fixture-ha-execution-0',
      uid: 'worker-0',
      withdrawIssued: true,
      incarnation: randomUUID(),
      operationId: randomUUID(),
    };
    await probes.observeJournal({ phase: 'owners', owner, proxyContinuity: state });
    probes.observeExecutionWithdrawal(owner, {
      protocol: 1,
      withdrawalProtocol: 1,
      incarnation: owner.incarnation,
      operationId: owner.operationId,
      state: 'withdrawing',
    });
    owner.beginIssued = true;
    await probes.observeJournal({ phase: 'owners', owner, proxyContinuity: state });
    state.mutations.normal = {};
    await probes.observeJournal({ phase: 'owners', proxyContinuity: state });
    state.phase = 'normal-serving';
    await probes.observeJournal({ phase: 'owners', proxyContinuity: state });
    assert.equal(probes.returnHandoff.observedAt, undefined, 'A routing write is not a public response');
    probes.observePublicRoute('normal');
    state.phase = 'complete';
    state.routeRestored = true;
    await probes.observeJournal({ phase: 'complete', proxyContinuity: state });
    assert.deepEqual(
      stages,
      adopted ? ['bootstrap', 'protected-roll', 'return-handoff'] : ['bootstrap', 'return-handoff'],
    );
    assert.equal(probes.replacement.changed, true);
    assert.equal(probes.replacement.before.length, 4, 'The bridge handoff observes the temporary HPA floor');
    assert.ok(probes.bootstrapHandoff.dispatchedAt && probes.bootstrapHandoff.settledAt);
    assert.ok(probes.returnHandoff.observedAt);
    assert.equal(probes.bridgeCleaned, true);
    assert.equal(probes.actionCompletion, undefined);
    assert.equal(probes.executionWithdrawal.podUid, 'worker-0');
    assert.ok(probes.executionWithdrawal.dispatchedAt && probes.executionWithdrawal.observedAt);
  });

test('focused withdrawal proof uses the authenticated acknowledgement before a slow capacity check, never a fence intent', async (t) => {
  const f = fixture(),
    probes = new ProviderRequestContinuity(f.gate);
  f.gate.operation.qualification = { tier: 'focused' };
  probes.prepared = true;
  const start = Date.parse('2026-12-04T03:35:17.000Z');
  t.mock.timers.enable({ apis: ['Date'], now: start });
  const owner = {
    name: 'fixture-ha-execution-0',
    uid: 'owner',
    incarnation: randomUUID(),
    operationId: randomUUID(),
    withdrawIssued: true,
  };
  const journal = {
    phase: 'owners',
    proxyContinuity: { phase: 'protected', mutations: {} },
    executionPool: { owners: [owner] },
  };
  await probes.observeJournal(journal);
  assert.equal(probes.executionWithdrawal.observedAt, undefined);
  owner.beginIssued = true;
  await probes.observeJournal(journal);
  assert.equal(
    probes.executionWithdrawal.observedAt,
    undefined,
    'A later fence intent is not a withdrawal acknowledgement',
  );
  delete owner.beginIssued;
  const acknowledgement = {
    protocol: 1,
    withdrawalProtocol: 1,
    incarnation: owner.incarnation,
    operationId: owner.operationId,
    state: 'withdrawing',
  };
  t.mock.timers.setTime(start + 30000);
  for (const invalid of [
    { ...acknowledgement, incarnation: randomUUID() },
    { ...acknowledgement, operationId: randomUUID() },
    { ...acknowledgement, state: 'serving' },
    { ...acknowledgement, withdrawalProtocol: 0 },
  ]) {
    assert.throws(() => probes.observeExecutionWithdrawal(owner, invalid));
    assert.equal(probes.executionWithdrawal.observedAt, undefined);
  }
  probes.observeExecutionWithdrawal({ ...owner, uid: 'different-owner' }, acknowledgement);
  assert.equal(probes.executionWithdrawal.observedAt, undefined);
  probes.observeExecutionWithdrawal(owner, acknowledgement);
  const observed = structuredClone(probes.executionWithdrawal);
  assert.equal(observed.observedAt, new Date(start + 30000).toISOString());
  assert.deepEqual(observed.acknowledgement, acknowledgement);
  t.mock.timers.setTime(start + 390000);
  owner.beginIssued = true;
  await probes.observeJournal(journal);
  probes.observeExecutionWithdrawal(owner, acknowledgement);
  assert.deepEqual(
    probes.executionWithdrawal,
    observed,
    'Later capacity, propagation and fence checkpoints cannot move the withdrawal boundary',
  );
});

test('focused journal captures the confirmed legacy route before the protected drain wait', async () => {
  const f = fixture(),
    probes = new ProviderRequestContinuity(f.gate);
  f.gate.operation.qualification = { tier: 'focused' };
  probes.prepared = true;
  const state = { phase: 'bridge-serving', entries: [], mutations: {} };
  probes.bootstrapHandoff = {};
  const handoff = { required: true, serviceUid: 'execution-service', routeIssued: true };
  await probes.observeJournal({ phase: 'owners', executionPool: { legacyHttp: handoff }, proxyContinuity: state });
  assert.equal(probes.executionHandoff.serviceUid, 'execution-service');
  assert.ok(probes.executionHandoff.dispatchedAt);
  assert.equal(probes.executionHandoff.observedAt, undefined, 'Intent alone cannot prove routing changed');
  handoff.routeConfirmed = true;
  await probes.observeJournal({ phase: 'owners', executionPool: { legacyHttp: handoff }, proxyContinuity: state });
  assert.ok(probes.executionHandoff.observedAt);
  assert.equal(probes.executionWithdrawal, undefined, 'Service handoff is separate from later owner withdrawal');
});

test('focused admission accepts a healthy pool with draining predecessors without crediting old termination', async () => {
  for (const count of [2, 4]) {
    const f = fixture(),
      active = Array.from({ length: count }, (_, index) => pod(`active-${index}`)),
      draining = [pod('already-draining-1', true), pod('already-draining-2', true)],
      probes = new ProviderRequestContinuity(f.gate, { waitFor: f.waitFor });
    f.gate.operation.qualification = { tier: 'focused' };
    f.deployment.spec.replicas = count;
    f.gate.pods = async () => [...active, ...draining];
    probes.proxyTemplate = structuredClone(f.deployment.spec.template);
    probes.proxyTemplate.metadata.annotations.release = 'candidate';
    await probes.beforeProxyTemplates();
    assert.deepEqual(
      probes.replacement.before,
      active.map((p) => p.metadata.uid),
    );
    probes.observeProxyPods([...active, ...draining]);
    assert.equal(probes.replacement.observedAt, undefined, 'Earlier HPA retirement is not this update');
    probes.dispatchProxyTemplates();
    probes.observeProxyPods([pod('active-0', true), ...active.slice(1), ...draining]);
    assert.ok(probes.replacement.observedAt);
    assert.ok(!f.events.includes('patch'));
  }
});

test('draining predecessors cannot satisfy the starting proxy floor or hide unready and excess live pods', async () => {
  for (const state of ['below-floor', 'unready', 'above-ceiling']) {
    const f = fixture(),
      active = state === 'below-floor' ? [pod('one')] : [pod('one'), pod('two')],
      probes = new ProviderRequestContinuity(f.gate, { waitFor: f.waitFor });
    f.gate.operation.qualification = { tier: 'focused' };
    if (state === 'unready') active[1].status.conditions[0].status = 'False';
    if (state === 'above-ceiling') active.push(pod('three'), pod('four'), pod('five'));
    f.gate.pods = async () => [...active, pod('already-draining', true)];
    probes.proxyTemplate = structuredClone(f.deployment.spec.template);
    await assert.rejects(probes.beforeProxyTemplates());
    assert.equal(probes.replacement, undefined);
  }
});

test('focused acceptance requires observed termination and fresh final proxy identities', async () => {
  const f = fixture();
  f.gate.operation.qualification = { tier: 'focused' };
  const probes = new ProviderRequestContinuity(f.gate, { waitFor: f.waitFor });
  // Exercise acceptance after completed cohorts; their response facts are
  // validated separately by the provider-evidence regressions.
  for (const stage of continuityStages(false, 'upgrade', 'focused'))
    probes.cohorts.set(stage, { completion: Promise.resolve() });
  probes.startCohort = async (stage) => {
    assert.equal(stage, 'steady-deadline');
    assert.ok(probes.replacement.observedAt && probes.bridgeCleaned);
    probes.cohorts.set(stage, { completion: Promise.resolve() });
  };
  probes.bridgeCleaned = true;
  probes.proxyTemplate = structuredClone(f.deployment.spec.template);
  probes.replacement = {
    changed: true,
    deploymentUid: 'deployment',
    before: ['old1', 'old2'],
    after: ['cached1', 'cached2'],
    dispatchedAt: new Date().toISOString(),
  };
  probes.verifyRecordings = async () => {}; // This fixture exercises proxy settlement only.
  const health = f.gate.verifyProtectedProxyAvailability;
  f.gate.verifyProtectedProxyAvailability = async () => ({ ...(await health()), proxyUid: 'deployment' });
  f.gate.pods = async () => [pod('new1'), pod('new2')];
  await assert.rejects(probes.finish(), /termination was not observed/);
  probes.observeProxyPods([pod('old1', true), pod('old2'), pod('new1')]);
  f.gate.pods = async () => [pod('old1'), pod('new2')];
  await assert.rejects(probes.finish(), /original proxy still exists/);
  f.gate.pods = async () => [pod('final1'), pod('final2')];
  const receipt = await probes.finish();
  assert.deepEqual(receipt.replacement.after, ['final1', 'final2']);
  const verifyRecordings = probes.verifyRecordings;
  probes.verifyRecordings = async () => {
    throw Object.assign(Error('not visible'), { providerFailure: { check: 'recording-verification' } });
  };
  await assert.rejects(probes.finish(), (error) => error.providerFailure?.transportChecksPassed === true);
  probes.verifyRecordings = verifyRecordings;
  for (const count of [3, 4]) {
    const final = Array.from({ length: count }, (_, i) => pod(`grown-${i}`));
    f.gate.pods = async () => final;
    assert.equal((await probes.finish()).replacement.after.length, count);
  }
  let healthReads = 0;
  const currentHealth = f.gate.verifyProtectedProxyAvailability;
  f.gate.pods = async () => [pod('late1'), pod('late2')];
  f.gate.verifyProtectedProxyAvailability = async () => {
    healthReads++;
    f.gate.pods = async () => [pod('late1'), pod('late2'), pod('late3')];
    return currentHealth();
  };
  assert.deepEqual((await probes.finish()).replacement.after, ['late1', 'late2', 'late3']);
  assert.equal(healthReads, 2, 'Growth during GCP inspection must refresh the final evidence, not replay a rollout');
  f.gate.verifyProtectedProxyAvailability = currentHealth;
  let reads = 0;
  f.gate.pods = async () => {
    const growing = pod('settling3');
    if (++reads === 1) growing.status.conditions[0].status = 'False';
    if (reads === 2) return [pod('settled1'), pod('settled2'), pod('draining', true)];
    return [pod('settled1'), pod('settled2'), growing];
  };
  assert.equal((await probes.finish()).replacement.after.length, 3);
  assert.equal(reads, 4, 'Normal growth and protected termination settle before the matched GCP observation');
  for (const final of [
    [pod('one')],
    Array.from({ length: 5 }, (_, i) => pod(`too-many-${i}`)),
    [pod('one'), pod('two'), { ...pod('unhealthy'), status: { conditions: [] } }],
    [pod('one'), pod('two'), pod('terminating', true)],
    [pod('duplicate'), pod('duplicate')],
  ]) {
    f.gate.pods = async () => final;
    await assert.rejects(probes.finish(), /bounds|ready|identity/);
  }
  f.gate.pods = async () => [pod('final1'), pod('final2')];
  f.deployment.metadata.uid = 'foreign';
  await assert.rejects(probes.finish(), /identity changed/);
});

test('an unchanged focused proxy template accepts autoscaler membership changes under the same Deployment', async () => {
  const f = fixture();
  f.gate.operation.qualification = { tier: 'focused' };
  const probes = new ProviderRequestContinuity(f.gate, { waitFor: f.waitFor });
  probes.bootstrap = 'already-protected';
  probes.proxyTemplate = structuredClone(f.deployment.spec.template);
  probes.unchangedProxyTemplate = structuredClone(f.deployment.spec.template);
  probes.bridgeCleaned = true;
  probes.replacement = { changed: false, deploymentUid: 'deployment', before: ['old1', 'old2'] };
  probes.cohorts.set('execution-retirement', { completion: Promise.resolve() });
  probes.startCohort = async (stage) => {
    assert.equal(stage, 'steady-deadline');
    probes.cohorts.set(stage, { completion: Promise.resolve() });
  };
  probes.verifyRecordings = async () => {}; // This fixture exercises proxy settlement only.
  const health = f.gate.verifyProtectedProxyAvailability;
  f.gate.verifyProtectedProxyAvailability = async () => ({ ...(await health()), proxyUid: 'deployment' });
  f.gate.pods = async () => [pod('old1'), pod('old2'), pod('scaled3')];
  assert.equal((await probes.finish()).replacement.after.length, 3);
  probes.replacement.before.push('scaled3');
  f.gate.pods = async () => [pod('old1'), pod('old2')];
  assert.equal((await probes.finish()).replacement.after.length, 2);
  f.deployment.spec.template.metadata.annotations.unexpected = 'unplanned-rollout';
  await assert.rejects(probes.finish(), /template changed/);
  delete f.deployment.spec.template.metadata.annotations.unexpected;
  f.deployment.spec.template.spec.terminationGracePeriodSeconds = 10;
  await assert.rejects(probes.finish(), /template changed/);
});
test('unsafe native rollout policy fails before requests or mutation', async () => {
  const f = fixture();
  f.deployment.spec.strategy.rollingUpdate.maxUnavailable = 1;
  await assert.rejects(qualifyProtectedProxyRoll(f.gate, f.probes, { waitFor: f.waitFor }));
  assert.ok(!f.events.some((e) => e === 'patch' || e.startsWith('accepted:')));
});
test('runtime independence reuses one protected cold rollout and retains its timing receipt while developers are absent', async () => {
  const f = fixture(),
    nativePods = f.gate.pods,
    nativeKube = f.gate.kube;
  let absent = false,
    browserChecks = 0;
  f.gate.continuityProbes = f.probes;
  f.gate.purpose = 'ordinary-upgrade';
  f.gate.pods = async () => [
    ...(await nativePods()),
    ...(!absent
      ? [
          { metadata: { name: 'developer', uid: 'developer', labels: { 'app.kubernetes.io/component': 'backend' } } },
          { metadata: { name: 'web', uid: 'web', labels: { 'app.kubernetes.io/component': 'web' } } },
        ]
      : []),
  ];
  f.gate.requestWorkflow = async () => ({ id: randomUUID() });
  f.gate.scaleExact = async () => {
    absent = true;
  };
  f.gate.kube = async (args) => {
    if (args[0] === 'get' && ['services', 'endpointslice'].includes(args[1]))
      return { stdout: JSON.stringify({ items: [] }) };
    if (args[0] === 'exec')
      return {
        stdout: JSON.stringify(
          args[1] === 'developer'
            ? { incarnation: 'incarnation', state: 'drained' }
            : [{ status: 'succeeded', startedAt: Date.now(), recordingStatus: 'saved' }],
        ),
      };
    return nativeKube(args);
  };
  f.gate.verifyPublishedBrowser = async () => {
    assert.equal(absent, true);
    browserChecks++;
  };
  f.gate.values = () => ({});
  f.gate.apply = async () => {
    absent = false;
  };
  f.gate.waitForDeveloperRoute = async () => {};
  const result = await RuntimeControlLocalGate.prototype.isolateRuntime.call(
    f.gate,
    'https://fixture.invalid',
    'workflow',
  );
  assert.equal(result.coldProxyReplacement, true);
  assert.equal(browserChecks, 1);
  assert.equal(f.events.filter((e) => e === 'patch').length, 1, 'There must be only one cold-proxy template mutation');
  assert.ok(
    f.probes.replacement.dispatchedAt && f.probes.replacement.observedAt,
    'The shared scenario must not overwrite temporal evidence',
  );
});
test('HPA probe is admitted late in stabilization before removal and never relabels a survivor request', async () => {
  const start = Date.parse('2026-10-30T00:00:00.000Z'),
    calls = [];
  const probes = {
    cohorts: new Map(),
    startCohort: async (stage) => {
      calls.push(stage);
      probes.cohorts.set(stage, {});
    },
  };
  const observe = (offset, proxies) =>
    observeHpaContinuity(probes, {
      pressureStoppedAt: new Date(start).toISOString(),
      now: () => start + offset,
      proxies,
      readProxies: async () => proxies,
      hpaUid: 'hpa',
    });
  await observe(239000, [pod('one')]);
  assert.deepEqual(calls, []);
  await observe(240000, [pod('one')]);
  assert.deepEqual(calls, ['hpa-removal']);
  await observe(300000, [pod('one', true)]);
  assert.deepEqual(probes.removal.podUids, ['one']);
  const late = {
    cohorts: new Map(),
    startCohort: async () => {
      throw Error('Must not dispatch after deletion');
    },
  };
  await assert.rejects(
    observeHpaContinuity(late, {
      pressureStoppedAt: new Date(start).toISOString(),
      now: () => start + 300000,
      proxies: [pod('one', true)],
      hpaUid: 'hpa',
    }),
    /before protected requests/,
  );
  const raced = {
    cohorts: new Map(),
    startCohort: async () => {
      raced.cohorts.set('hpa-removal', {});
    },
  };
  await assert.rejects(
    observeHpaContinuity(raced, {
      pressureStoppedAt: new Date(start).toISOString(),
      now: () => start + 240000,
      proxies: [pod('one')],
      readProxies: async () => [pod('one', true)],
      hpaUid: 'hpa',
    }),
    /raced protected request/,
  );
});
test('a slow retirement acknowledgement never blocks readiness sampling or replays the signal, and cleanup waits for it', async () => {
  const ack = Promise.withResolvers();
  let commands = 0;
  const checks = [];
  const probes = new ProviderRequestContinuity(
    {
      operation: { installed: { qualificationValues: {} } },
      kube: () => {
        commands++;
        return ack.promise;
      },
    },
    { onFailure: (facts) => checks.push(facts.check) },
  );
  probes.replacement = { changed: true, dispatchedAt: new Date().toISOString(), before: ['original'] };
  probes.retirementWaiters.set('worker:api', { name: 'worker', uid: 'worker', container: 'api', ids: [randomUUID()] });
  const pods = [pod('original', true), { metadata: { uid: 'worker', name: 'worker' } }];
  assert.equal(probes.observeProxyPods(pods), undefined);
  probes.observeProxyPods(pods);
  let settled = false;
  const closing = probes.close().then(() => {
    settled = true;
  });
  await new Promise(setImmediate);
  assert.equal(settled, false);
  ack.reject(Error('Lost signal acknowledgement'));
  await closing;
  assert.equal(commands, 1);
  assert.deepEqual(checks, ['proxy-retirement-overlap']);
  assert.equal(probes.failures.length, 1);
});
test('fixture admissions are observed on execution owners and shared container markers count once', async () => {
  const id = randomUUID(),
    acceptedAt = new Date(Date.now() + 60000).toISOString();
  const gate = {
    operation: { installed: { qualificationValues: {} } },
    pods: async () => [
      {
        metadata: { uid: 'worker', name: 'worker', labels: { 'app.kubernetes.io/component': 'execution' } },
        spec: { containers: [{ name: 'backend' }, { name: 'api' }, { name: 'executor' }] },
      },
    ],
    kube: async () => ({ stdout: JSON.stringify([{ requestId: id, acceptedAt, podName: 'worker' }]) }),
  };
  const probes = new ProviderRequestContinuity(gate);
  probes.cohorts.set('stage', { requests: [{ requestId: id }] });
  await probes.waitForAcceptance('stage');
  assert.equal(probes.cohorts.get('stage').requests[0].executionPodUid, 'worker');
  assert.equal(probes.cohorts.get('stage').requests[0].executionStartedAt, acceptedAt);
  assert.ok(
    Date.parse(probes.cohorts.get('stage').requests[0].acceptedAt) <= Date.now(),
    'Admission boundaries use the observer clock, even when the execution node clock is ahead',
  );
  const original = gate.pods;
  gate.pods = async () => [
    ...(await original()),
    { ...(await original())[0], metadata: { ...(await original())[0].metadata, uid: 'duplicate' } },
  ];
  await assert.rejects(probes.waitForAcceptance('stage'), /Duplicate synchronous/);
});
test('late admission evidence cannot open the guarded template write', async (t) => {
  const requestId = randomUUID(),
    acceptedAt = new Date().toISOString();
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  const probes = new ProviderRequestContinuity({
    operation: { installed: { qualificationValues: {} } },
    pods: async () => [
      {
        metadata: { name: 'worker', uid: 'original', labels: { 'app.kubernetes.io/component': 'execution' } },
        spec: { containers: [{ name: 'api' }] },
      },
    ],
    kube: async () => {
      now = 30000;
      return { stdout: JSON.stringify([{ requestId, acceptedAt, podName: 'worker' }]) };
    },
  });
  const request = { requestId };
  probes.cohorts.set('stage', { requests: [request] });
  await assert.rejects(probes.waitForAcceptance('stage'), /before disruption/);
  assert.equal(request.acceptedAt, undefined);
});

test('admission from a replacement execution owner cannot complete a partial observation', async () => {
  const ids = [randomUUID(), randomUUID()],
    acceptedAt = new Date().toISOString();
  let scans = 0;
  const probes = new ProviderRequestContinuity({
    operation: { installed: { qualificationValues: {} } },
    pods: async () => [
      {
        metadata: {
          name: 'worker',
          uid: ++scans === 1 ? 'original' : 'replacement',
          labels: { 'app.kubernetes.io/component': 'execution' },
        },
        spec: { containers: [{ name: 'api' }] },
      },
    ],
    kube: async () => ({
      stdout: JSON.stringify(
        ids.slice(0, scans === 1 ? 1 : 2).map((requestId) => ({ requestId, acceptedAt, podName: 'worker' })),
      ),
    }),
  });
  probes.cohorts.set('stage', { requests: ids.map((requestId) => ({ requestId })) });
  await assert.rejects(probes.waitForAcceptance('stage'), /Duplicate synchronous/);
  assert.equal(scans, 2);
});
test('published fixture enforces duration/input bounds and exclusive admission markers', async (t) => {
  let uploaded,
    settingsReads = 0,
    settingsPatches = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    settingsReads++;
    return new Response(JSON.stringify({ proxyReadTimeoutSeconds: 3600 }), { headers: { etag: 'revision' } });
  });
  const gate = {
    operation: { installed: { qualificationValues: {}, baseline: { proxy: 1 } } },
    config: { baseUrl: 'https://fixture.invalid' },
    probeHeaders: {},
    assertProofContext: async () => {},
    pods: async () => [pod('proxy')],
    kube: async () => ({ stdout: 'proxy_read_timeout 3600s;' }),
    requestWorkflow: async (_base, route, options) => {
      if (route === '/api/app-settings/runtime-limits') {
        assert.equal(options.method, 'PATCH');
        assert.equal(options.headers['If-Match'], 'revision');
        settingsPatches++;
        return {};
      }
      if (route.endsWith('/upload')) {
        uploaded = parse(JSON.parse(options.body).contents);
        return { project: { id: 'workflow', relativePath: 'fixture' } };
      }
      if (route.includes('web-apps?'))
        return { projectId: 'workflow', draftRevisionId: 'draft', publicationVersion: 0 };
      return {};
    },
  };
  const probes = new ProviderRequestContinuity(gate, { hpaOnly: true });
  await probes.verifyProxySettings();
  assert.equal(settingsReads, 1);
  assert.equal(settingsPatches, 0);
  await probes.prepare(
    await fs.readFile('deploy/studio-server/scripts/fixtures/managed-release-gate.rivet-project', 'utf8'),
  );
  assert.equal(settingsReads, 2, 'A new action boundary verifies the already-configured proxy');
  assert.equal(settingsPatches, 0, 'The observation path cannot issue a settings PATCH');
  const nodes = uploaded.data.graphs[uploaded.data.metadata.mainGraphId].nodes;
  const code = nodes['[admission]:code "Admission"'].data.code,
    markers = new Map();
  const execute = new Function('inputs', 'require', 'process', code);
  const mockRequire = () => ({
    writeFileSync: (path, value, options) => {
      assert.equal(options.flag, 'wx');
      if (markers.has(path)) throw Error('duplicate');
      markers.set(path, JSON.parse(value));
    },
  });
  for (const delayMs of [60000, 180000, 295000, 300000]) {
    const input = JSON.stringify({ requestId: randomUUID(), delayMs });
    const result = execute({ input: { value: input } }, mockRequire, { env: { HOSTNAME: 'worker' } });
    assert.equal(result.delay.value, delayMs);
    assert.equal(result.output.value, input);
    assert.throws(
      () => execute({ input: { value: input } }, mockRequire, { env: { HOSTNAME: 'worker' } }),
      /duplicate/,
    );
  }
  assert.throws(
    () =>
      execute({ input: { value: JSON.stringify({ requestId: randomUUID(), delayMs: 1 }) } }, mockRequire, {
        env: { HOSTNAME: 'worker' },
      }),
    /Invalid/,
  );
  assert.equal(markers.size, 4);
  const callerStart = Date.now();
  const input = JSON.stringify({ requestId: randomUUID(), delayMs: 295000, respondAt: callerStart + 297500 });
  const afterStartup = new Function('inputs', 'require', 'process', 'Date', code);
  const result = afterStartup(
    { input: { value: input } },
    mockRequire,
    { env: {} },
    class extends Date {
      static now() {
        return callerStart + 6000;
      }
    },
  );
  assert.equal(result.delay.value, 291500, 'Six seconds before graph start are included in the caller budget');
  assert.equal(result.output.value, input);
  // Run the serialized Code node with a virtual monotonic clock. The old
  // fixed 180-second delay completed a minute before the original Pod left.
  for (const observedAfter of [60000, 243000, Infinity]) {
    const requestId = randomUUID(),
      body = JSON.stringify({ requestId, delayMs: 180000, waitForProxyRetirement: true });
    let elapsed = 0;
    const loaded = (name) => {
      if (name === 'node:perf_hooks') return { performance: { now: () => elapsed } };
      if (name === 'node:timers/promises')
        return {
          setTimeout: async (ms) => {
            elapsed += ms;
          },
        };
      assert.equal(name, 'node:fs');
      return {
        ...mockRequire(),
        existsSync: (file) => {
          assert.equal(file, '/tmp/rivet-continuity-' + requestId + '.retired');
          return elapsed >= observedAfter;
        },
      };
    };
    const output = execute({ input: { value: body } }, loaded, { env: { HOSTNAME: 'worker' } });
    if (observedAfter === Infinity) {
      await assert.rejects(output, /retirement was not observed/);
      assert.equal(elapsed, 300000);
    } else {
      const response = await output;
      assert.equal(response.output.value, body);
      assert.equal(elapsed + response.delay.value, Math.max(180000, observedAfter));
    }
  }
});
test('a pending cohort cannot create additional fixture demand or hide the previous failure', async () => {
  const probes = new ProviderRequestContinuity({ operation: { installed: { qualificationValues: {} } } });
  probes.prepared = true;
  let reject;
  probes.cohorts.set('first', {
    completion: new Promise((_, r) => {
      reject = r;
    }),
  });
  const next = probes.startCohort('next');
  await new Promise(setImmediate);
  assert.equal(probes.cohorts.has('next'), false, 'No second cohort is admitted while the first is pending');
  reject(Error('prior cohort failed'));
  await assert.rejects(next, /prior cohort failed/);
  assert.equal(probes.cohorts.has('next'), false);
});

test('closing admission while a cohort is pending drains it without starting the queued cohort', async () => {
  const probes = new ProviderRequestContinuity({ operation: { installed: { qualificationValues: {} } } });
  probes.prepared = true;
  let complete,
    drained = false,
    closed = false;
  probes.cohorts.set('first', {
    completion: new Promise((resolve) => {
      complete = resolve;
    }),
  });
  probes.sessions.add({
    destroy: () => {
      assert.equal(drained, true);
      closed = true;
    },
  });
  const next = probes.startCohort('next');
  const closing = probes.close();
  await new Promise(setImmediate);
  assert.equal(closed, false, 'Accepted work keeps its transport until completion');
  drained = true;
  complete();
  await Promise.all([next, closing]);
  assert.equal(closed, true);
  assert.equal(probes.cohorts.has('next'), false);
  assert.deepEqual(probes.requests, []);
});

function qualificationSettingsFixture(t, { correct = false, byteLimit = '0', failPatch } = {}) {
  const values = {
    '/api/app-settings/run-recordings': {
      retentionDays: correct ? 0 : 14,
      maxRunsPerEndpoint: correct ? 0 : 100,
      maxPendingWrites: 100,
    },
    '/api/app-settings/runtime-limits': { proxyReadTimeoutSeconds: correct ? 3600 : 180, commandTimeoutSeconds: 30 },
  };
  const patches = [],
    reads = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    options.signal.throwIfAborted();
    const route = new URL(url).pathname;
    assert.ok(Object.hasOwn(values, route));
    assert.equal(options.method, undefined, 'Settings observation is GET-only');
    reads.push(route);
    return new Response(JSON.stringify(values[route]), { headers: { etag: '"settings-revision"' } });
  });
  const pods = ['backend', 'execution', 'proxy'].map((role) => ({
    metadata: { name: role, uid: role + '-uid', labels: { 'app.kubernetes.io/component': role } },
    status: {
      containerStatuses: [
        { name: role === 'execution' ? 'api' : role, containerID: role + '-process', state: { running: {} } },
      ],
    },
  }));
  const gate = {
    operation: { requestContinuityProfile: {}, installed: { qualificationValues: {}, baseline: { proxy: 1 } } },
    config: { baseUrl: 'https://settings.invalid' },
    probeHeaders: {},
    assertProofContext: async () => {},
    pods: async () => structuredClone(pods),
    kube: async (args) => ({
      stdout: args.at(-1).includes('RIVET_RECORDINGS_MAX_TOTAL_BYTES')
        ? JSON.stringify(byteLimit)
        : 'proxy_read_timeout 3600s;',
    }),
    requestWorkflow: async (_base, route, options) => {
      assert.equal(options.method, 'PATCH');
      assert.equal(options.headers['If-Match'], '"settings-revision"');
      patches.push({ route, body: JSON.parse(options.body) });
      if (failPatch) throw Error(failPatch);
      Object.assign(values[route], JSON.parse(options.body));
      return {};
    },
  };
  return { gate, values, patches, reads };
}

for (const correct of [false, true]) {
  test('qualification settings prepare once and new phases verify without writes: ' + correct, async (t) => {
    const f = qualificationSettingsFixture(t, { correct });
    await prepareProviderQualificationSettings(f.gate);
    assert.equal(f.patches.length, correct ? 0 : 2);
    assert.equal(f.values['/api/app-settings/run-recordings'].maxPendingWrites, 100);
    assert.equal(f.values['/api/app-settings/runtime-limits'].commandTimeoutSeconds, 30);
    const patches = f.patches.length;
    // A fresh gate/probe carries no in-memory readiness flag from preparation.
    await verifyProviderQualificationSettings({ ...f.gate, operation: structuredClone(f.gate.operation) });
    const probe = new ProviderRequestContinuity({ ...f.gate });
    probe.proxySettingsPrepared = true; // An obsolete caller flag must confer no authority.
    await probe.verifyProxySettings();
    assert.equal(f.patches.length, patches);
    f.values['/api/app-settings/runtime-limits'].proxyReadTimeoutSeconds = 180;
    await assert.rejects(probe.verifyProxySettings(), /changed after preparation/);
    assert.equal(f.patches.length, patches);
  });
}

for (const fault of ['retention-days', 'retention-count', 'byte-limit', 'cancelled']) {
  test('post-baseline settings verification stops on ' + fault + ' without repair', async (t) => {
    const f = qualificationSettingsFixture(t, { correct: true, byteLimit: fault === 'byte-limit' ? '1024' : '0' });
    if (fault === 'retention-days') f.values['/api/app-settings/run-recordings'].retentionDays = 1;
    if (fault === 'retention-count') f.values['/api/app-settings/run-recordings'].maxRunsPerEndpoint = 100;
    if (fault === 'cancelled') f.gate.qualificationSignal = AbortSignal.abort(Error('cancelled'));
    await assert.rejects(verifyProviderQualificationSettings(f.gate));
    assert.deepEqual(f.patches, []);
  });
}

for (const failPatch of ['lost PATCH acknowledgement', 'HTTP 412 conflict']) {
  test('qualification settings never replay ' + failPatch, async (t) => {
    const f = qualificationSettingsFixture(t, { failPatch });
    await assert.rejects(prepareProviderQualificationSettings(f.gate), new RegExp(failPatch));
    assert.equal(f.patches.length, 1);
    assert.equal(f.reads.length, 2);
  });
}

test('all configuration prerequisites are checked before the first settings write', async (t) => {
  const f = qualificationSettingsFixture(t);
  t.mock.method(globalThis, 'fetch', async (url) => {
    const route = new URL(url).pathname;
    return route.endsWith('/runtime-limits')
      ? new Response('unavailable', { status: 503 })
      : new Response(JSON.stringify(f.values[route]), { headers: { etag: '"settings-revision"' } });
  });
  await assert.rejects(prepareProviderQualificationSettings(f.gate), /settings read failed/);
  assert.deepEqual(f.patches, []);
});

for (const change of ['new-owner', 'restarted-process'])
  test('retention observation rejects ' + change + ' before configuration writes', async (t) => {
    const f = qualificationSettingsFixture(t);
    const read = f.gate.pods;
    let reads = 0;
    f.gate.pods = async () => {
      const pods = await read();
      if (++reads === 2) {
        if (change === 'new-owner') {
          const extra = structuredClone(pods[1]);
          extra.metadata.name = 'extra';
          extra.metadata.uid = 'extra';
          pods.push(extra);
        } else pods[0].status.containerStatuses[0].containerID = 'replacement';
      }
      return pods;
    };
    await assert.rejects(prepareProviderQualificationSettings(f.gate), /retention observation/);
    assert.deepEqual(f.patches, []);
  });

for (const byteLimit of [' 0 ', '00'])
  test('zero byte-retention formatting does not change its meaning: ' + JSON.stringify(byteLimit), async (t) => {
    const f = qualificationSettingsFixture(t, { correct: true, byteLimit });
    await verifyProviderQualificationSettings(f.gate);
    assert.deepEqual(f.patches, []);
  });

test('proxy settings wait for every started read and retain the original failure', { timeout: 5000 }, async (t) => {
  const f = qualificationSettingsFixture(t, { correct: true });
  const pods = await f.gate.pods();
  const extra = structuredClone(pods.find((pod) => pod.metadata.name === 'proxy'));
  extra.metadata.name = 'second-proxy';
  extra.metadata.uid = 'second-proxy-uid';
  pods.push(extra);
  f.gate.pods = async () => structuredClone(pods);
  const failure = Error('first proxy read failed');
  const entered = Promise.withResolvers();
  const sibling = Promise.withResolvers();
  const kube = f.gate.kube;
  f.gate.kube = async (args) => {
    if (args[1] === 'proxy') throw failure;
    if (args[1] === 'second-proxy') {
      entered.resolve();
      await sibling.promise;
      throw Error('later proxy read failed');
    }
    return kube(args);
  };
  let outcome;
  const checking = verifyContinuityProxySettings(f.gate).then(
    () => {
      outcome = 'unexpected success';
    },
    (error) => {
      outcome = error;
    },
  );
  try {
    await entered.promise;
    await new Promise(setImmediate);
    assert.equal(outcome, undefined, 'A failed read must join its still-running sibling before returning');
  } finally {
    sibling.resolve();
    await checking;
  }
  assert.equal(outcome, failure);
  assert.deepEqual(f.patches, []);
});

for (const change of ['new-owner', 'additional-owner', 'departed-owner', 'restarted-process'])
  test('proxy settings reject ' + change + ' during the observation', async (t) => {
    const f = qualificationSettingsFixture(t, { correct: true });
    const pods = f.gate.pods;
    let reads = 0;
    f.gate.pods = async () => {
      const current = await pods();
      if (++reads === 2) {
        const proxy = current.find((pod) => pod.metadata.name === 'proxy');
        if (change === 'new-owner') proxy.metadata.uid = 'replacement-proxy';
        else if (change === 'additional-owner') current.push(pod('additional-proxy'));
        else if (change === 'departed-owner') proxy.metadata.deletionTimestamp = new Date().toISOString();
        else proxy.status.containerStatuses[0].containerID = 'replacement-process';
      }
      return current;
    };
    await assert.rejects(verifyContinuityProxySettings(f.gate), /proxy.*(owner|process|inventory)/i);
    assert.deepEqual(f.patches, []);
  });

test('process observations allow inventory reordering and reject an unconfirmed process', async (t) => {
  const f = qualificationSettingsFixture(t, { correct: true });
  const pods = f.gate.pods;
  let reads = 0;
  f.gate.pods = async () => {
    const current = await pods();
    return ++reads % 2 ? current : current.reverse();
  };
  await verifyProviderQualificationSettings(f.gate);
  f.gate.pods = async () => {
    const current = await pods();
    delete current[0].status.containerStatuses[0].state.running;
    return current;
  };
  await assert.rejects(verifyProviderQualificationSettings(f.gate), /owner process is unconfirmed/);
  assert.deepEqual(f.patches, []);
});
