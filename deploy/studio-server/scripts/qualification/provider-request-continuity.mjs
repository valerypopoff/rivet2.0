import { requestHttp1, requestHttp2 } from '../lib/continuity-http-transport.mjs';
export { collectContinuityResponse, requestHttp2 } from '../lib/continuity-http-transport.mjs';
import assert from 'node:assert/strict';
import https from 'node:https';
import http2 from 'node:http2';
import { randomUUID, createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { performance } from 'node:perf_hooks';
import { pollStagingReadiness } from '../lib/staging-readiness-poll.mjs';
import { managedGateSignal, withManagedGateSignal } from '../lib/managed-gate-command.mjs';
import { completedRecordings } from './fixture-recordings.mjs';
import { parse, stringify } from 'yaml';
import { rootStructuralMutation } from '../lib/structural-fixture-admission.mjs';
import { matchesKubernetesTemplate } from '../lib/kubernetes-template-match.mjs';
import { ordinaryRuntimeReplicaBounds, qualificationProxyMinimum } from '../lib/ha-release-evidence.mjs';
import { assertHaRetirement } from '../lib/ha-rolling-upgrade.mjs';
import { extractWebAppRevisionKey, openWebSocketAction } from '../kubernetes-managed-release-gate.mjs';
import {
  requestContinuityProfile,
  assertProtectedProxyTemplate,
  CONTINUITY_DURATION_STAGES,
  STEADY_DEADLINE_STAGE,
  HANDOFF_WORK_MS,
  FOCUSED_CONTINUITY_DEADLINE_MS,
  NEAR_DEADLINE_TARGET_MS,
  continuityRequestTiming,
  continuityStages,
  continuityTimeoutMs,
  assertContinuityAcceptance,
} from '../lib/request-continuity.mjs';

export function createContinuityAdmissionCode(handoffWorkMs = HANDOFF_WORK_MS) {
  assert.ok([60000, HANDOFF_WORK_MS].includes(handoffWorkMs));
  return `const body=inputs.input.value,p=JSON.parse(body);
if(!/^[a-f0-9-]{36}$/.test(p.requestId)||![60000,180000,295000,300000].includes(p.delayMs))throw Error('Invalid continuity fixture input');
const fs=require('node:fs'), marker='/tmp/rivet-continuity-'+p.requestId;
fs.writeFileSync(marker+'.json',JSON.stringify({requestId:p.requestId,acceptedAt:new Date().toISOString(),podName:process.env.HOSTNAME}),{flag:'wx'});
let delay=p.delayMs;
if(p.waitForProxyRetirement===true){
  if(delay!==${handoffWorkMs}||p.respondAt!==undefined)throw Error('Invalid handoff probe');
  const {performance}=require('node:perf_hooks'), sleep=require('node:timers/promises').setTimeout, start=performance.now();
  return (async()=>{
    while(!fs.existsSync(marker+'.retired')){
      if(performance.now()-start>=${FOCUSED_CONTINUITY_DEADLINE_MS})throw Error('Original proxy retirement was not observed in time');
      await sleep(250);
    }
    return {output:{type:'string',value:body},delay:{type:'number',value:Math.max(0,Math.ceil(delay-(performance.now()-start)))}};
  })();
}
if(p.respondAt!==undefined){
  if(p.delayMs!==295000||!Number.isSafeInteger(p.respondAt))throw Error('Invalid deadline probe');
  delay=Math.max(0,Math.min(300000,p.respondAt-Date.now()));
}
return {output:{type:'string',value:body},delay:{type:'number',value:delay}};`;
}
export const continuityAdmissionCode = createContinuityAdmissionCode();

const sha = (v) => createHash('sha256').update(v).digest('hex');
const bounded = async (promise, ms = 330000) => {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(Error('Continuity probe deadline exceeded')), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
};
function waitForObservation(label, check, timeoutMs, signal) {
  return pollStagingReadiness(check, {
    timeoutMs,
    intervalMs: 1000,
    timeoutMessage: `Timed out waiting for ${label}`,
    signal,
  });
}

// Cancel only observation commands at this deadline. Already-issued workflows
// and the outer phase's settlement/cleanup retain their own lifetimes.
function pollKubernetesReads(gate, timeoutMessage, timeoutMs, intervalMs, check) {
  const signal = AbortSignal.any(
    [AbortSignal.timeout(timeoutMs), gate.qualificationSignal, managedGateSignal()].filter(Boolean),
  );
  return withManagedGateSignal(signal, () =>
    pollStagingReadiness(check, { timeoutMessage, timeoutMs, intervalMs, signal }),
  );
}

/** Exercise the native RollingUpdate controller on the isolated candidate,
 * retaining images, replicas and HPA policy. Never manually remove a proxy. */
export async function qualifyProtectedProxyRoll(gate, probes, { waitFor = waitForObservation } = {}) {
  assert.notEqual(
    gate.operation?.qualification?.tier,
    'focused',
    'Focused qualification observes the actual update instead of forcing another proxy roll',
  );
  await gate.assertProofContext();
  const name = gate.config.release + '-proxy';
  const deployment = JSON.parse((await gate.kube(['get', 'deployment', name, '-o', 'json'])).stdout);
  assert.equal(deployment.metadata.labels['app.kubernetes.io/instance'], gate.config.release);
  assert.equal(deployment.spec.strategy.type, 'RollingUpdate');
  assert.equal(deployment.spec.strategy.rollingUpdate.maxUnavailable, 0);
  assert.equal(deployment.spec.replicas, 2);
  assertProtectedProxyTemplate(deployment.spec.template, gate.operation.requestContinuityProfile);
  const proxies = async () =>
    (await gate.pods()).filter((p) => p.metadata.labels?.['app.kubernetes.io/component'] === 'proxy');
  const before = await proxies();
  assert.equal(before.length, 2);
  assert.ok(
    before.every(
      (p) =>
        !p.metadata.deletionTimestamp && p.status.conditions.some((c) => c.type === 'Ready' && c.status === 'True'),
    ),
  );
  for (const stage of Object.keys(CONTINUITY_DURATION_STAGES)) {
    await probes.startCohort(stage);
    await probes.settleCohort(stage);
  }
  await probes.startCohort('protected-roll');
  const replacement = { before: before.map((p) => p.metadata.uid), dispatchedAt: new Date().toISOString() };
  const annotations = {
    ...deployment.spec.template.metadata.annotations,
    'rivet.dev/runtime-control-cold': gate.coldProxyMarker ?? gate.operation.operationId,
  };
  const patch = [
    { op: 'test', path: '/metadata/uid', value: deployment.metadata.uid },
    { op: 'test', path: '/metadata/resourceVersion', value: deployment.metadata.resourceVersion },
    { op: 'add', path: '/spec/template/metadata/annotations', value: annotations },
  ];
  await gate.artifact(
    'continuity-proxy-roll-intent.json',
    JSON.stringify({ uid: deployment.metadata.uid, resourceVersion: deployment.metadata.resourceVersion, patch }),
  );
  // Persist intent first; a failed acknowledgement stops qualification and is
  // never permission to replay this template mutation.
  await gate.kube(['patch', 'deployment', name, '--type=json', '-p', JSON.stringify(patch)]);
  await waitFor(
    'protected proxy replacement and predecessor exit',
    async () => {
      const current = await proxies();
      const departing = current.filter(
        (p) => replacement.before.includes(p.metadata.uid) && p.metadata.deletionTimestamp,
      );
      if (departing.length && !replacement.observedAt) replacement.observedAt = new Date().toISOString();
      if (current.some((p) => replacement.before.includes(p.metadata.uid))) return false;
      if (
        current.length !== 2 ||
        current.some(
          (p) =>
            p.metadata.deletionTimestamp || !p.status.conditions.some((c) => c.type === 'Ready' && c.status === 'True'),
        )
      )
        return false;
      replacement.after = current.map((p) => p.metadata.uid);
      return true;
    },
    continuityTimeoutMs(gate.operation.requestContinuityProfile),
  );
  assert.ok(replacement.observedAt, 'Native proxy termination was not observed');
  await probes.settleCohort('protected-roll');
  assertContinuityAcceptance(await gate.verifyProtectedProxyAvailability(), gate.operation.requestContinuityProfile);
  probes.replacement = replacement;
}
// Copy only source-owned classifications and bounded metadata. Native error
// messages, response bodies and headers can contain credentials or fixture data.
function continuityErrorFacts(error) {
  const safe = (value) => (typeof value === 'string' && /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(value) ? value : undefined);
  const response = error?.continuityResponse;
  const reasons = [
    'Probe body stream failed',
    'Probe body interrupted',
    'Probe stream closed before its complete body',
    'Probe body exceeded bounds',
    'HTTP/2 probe deadline exceeded',
    'HTTP/2 probe closed before response headers',
    'Continuity probe deadline exceeded',
  ];
  const reason = reasons.includes(error?.message)
    ? error.message
    : reasons.includes(response?.reason)
      ? response.reason
      : undefined;
  return {
    name: safe(error?.name) ?? 'Error',
    ...(safe(error?.cause?.code ?? error?.code) ? { code: safe(error?.cause?.code ?? error?.code) } : {}),
    ...(reason ? { reason } : {}),
    kind:
      ['AbortError', 'TimeoutError'].includes(error?.name) || error?.message === 'HTTP/2 probe deadline exceeded'
        ? 'deadline'
        : response
          ? 'incomplete-body'
          : ['AssertionError', 'SyntaxError'].includes(error?.name)
            ? 'response-validation'
            : 'transport',
    ...(Number.isInteger(response?.status) && response.status >= 100 && response.status <= 599
      ? { status: response.status }
      : {}),
    ...(Number.isSafeInteger(response?.bodyBytes) && response.bodyBytes >= 0
      ? { bodyBytes: response.bodyBytes, fullBody: false }
      : {}),
  };
}

export class ProviderRequestContinuity {
  constructor(gate, { hpaOnly = false, waitFor = waitForObservation, onFailure } = {}) {
    this.hpaOnly = hpaOnly;
    this.gate = gate;
    this.waitFor = waitFor;
    this.onFailure = onFailure;
    this.cohorts = new Map();
    this.requests = [];
    this.failures = [];
    this.sessions = new Set();
    this.retirementWaiters = new Map();
    this.bootstrap = requestContinuityProfile(gate.operation.installed.qualificationValues)
      ? 'already-protected'
      : 'passed';
  }
  async prepareProxySettings() {
    if (this.proxySettingsPrepared) return;
    const gate = this.gate,
      base = gate.config.baseUrl;
    // Only this operation's isolated installation is changed. Production must
    // pass the same running-Nginx check before an adoption is admitted.
    await gate.assertProofContext();
    const limits = await fetch(`${base}/api/app-settings/runtime-limits`, {
      headers: gate.probeHeaders,
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
    });
    assert.equal(limits.status, 200);
    const etag = limits.headers.get('etag');
    assert.ok(etag);
    await limits.body.cancel();
    await gate.requestWorkflow(base, '/api/app-settings/runtime-limits', {
      method: 'PATCH',
      headers: { 'If-Match': etag },
      body: JSON.stringify({ proxyReadTimeoutSeconds: 3600 }),
    });
    await pollKubernetesReads(
      gate,
      'Runtime proxy settings did not reach all original proxies',
      120000,
      1000,
      async (remaining) => {
        const proxies = (await gate.pods()).filter(
          (p) => p.metadata.labels?.['app.kubernetes.io/component'] === 'proxy',
        );
        remaining();
        const includes = await Promise.all(
          proxies.map(
            async (p) =>
              (
                await gate.kube([
                  'exec',
                  p.metadata.name,
                  '-c',
                  'proxy',
                  '--',
                  'cat',
                  '/tmp/nginx/rivet-proxy-timeout.inc',
                ])
              ).stdout,
          ),
        );
        return (
          includes.length >= qualificationProxyMinimum(gate.operation.installed) &&
          includes.every((v) => /proxy_read_timeout\s+3600s;/.test(v))
        );
      },
    );
    this.proxySettingsPrepared = true;
  }
  async prepare(template) {
    await this.prepareProxySettings();
    const gate = this.gate,
      base = gate.config.baseUrl;
    await gate.assertProofContext();
    const project = parse(template);
    project.data.metadata.id = randomUUID();
    delete project.data.uiGraphs;
    project.data.graphs[project.data.metadata.mainGraphId].nodes = {
      '[input]:graphInput "Input"': {
        data: { id: 'input', dataType: 'string' },
        outgoingConnections: ['data->"Admission" admission/input'],
        visualData: '0/0/300/null//',
      },
      '[admission]:code "Admission"': {
        data: {
          inputNames: ['input'],
          outputNames: ['output', 'delay'],
          code: continuityAdmissionCode,
        },
        outgoingConnections: ['output->"Delay" delay/input1', 'delay->"Delay" delay/delay'],
        visualData: '175/100/300/null//',
      },
      '[delay]:delay "Delay"': {
        data: { delay: 300000, useDelayInput: true },
        outgoingConnections: ['output1->"Output" output/value'],
        visualData: '350/0/300/null//',
      },
      '[output]:graphOutput "Output"': { data: { id: 'output', dataType: 'string' }, visualData: '700/0/300/null//' },
    };
    this.endpoint = `continuity-${project.data.metadata.id}`;
    const uploaded = await gate.requestWorkflow(base, '/api/workflows/projects/upload', {
      method: 'POST',
      headers: { 'X-Rivet-Namespace-Intent': '1' },
      body: JSON.stringify({
        folderRelativePath: '',
        mutation: rootStructuralMutation(),
        fileName: `${this.endpoint}.rivet-project`,
        contents: stringify(project),
      }),
    });
    this.workflowId = uploaded.project.id;
    const relativePath = uploaded.project.relativePath;
    const snapshot = await gate.requestWorkflow(
      base,
      `/api/workflows/projects/web-apps?relativePath=${encodeURIComponent(relativePath)}`,
    );
    await gate.requestWorkflow(base, '/api/workflows/projects/publish', {
      method: 'POST',
      body: JSON.stringify({
        relativePath,
        settings: { endpointName: this.endpoint },
        preconditions: {
          expectedProjectId: snapshot.projectId,
          expectedDraftRevisionId: snapshot.draftRevisionId,
          expectedPublicationVersion: snapshot.publicationVersion,
        },
      }),
    });
    if (this.hpaOnly || gate.operation.qualification?.tier === 'focused') {
      this.prepared = true;
      return;
    }
    const html = await gate.requestWorkflow(base, '/apps/release-gate-web-app');
    this.revisionKey = extractWebAppRevisionKey(html);
    this.idleAction = openWebSocketAction(base, {
      startOnReady: false,
      componentId: 'release-gate-long-run-button',
      revisionKey: this.revisionKey,
      headers: { cookie: [gate.uiCookie, gate.publicAppCookie].join('; ') },
    });
    // A readiness timeout cannot leave unhandled deferred rejections behind.
    this.idleAction.accepted.catch(() => {});
    this.idleAction.terminal.catch(() => {});
    await bounded(this.idleAction.ready, 30000);
    this.idleOpenedAt = new Date().toISOString();
    this.prepared = true;
  }
  async startCohort(stage) {
    if (this.admissionClosed) return;
    assert.equal(this.prepared, true, 'The owned continuity fixture must be prepared first');
    if (this.cohorts.has(stage)) return;
    // Keep fixture demand bounded independently of how closely deployment
    // checkpoints occur. A new boundary cohort must not overload two workers
    // by overlapping the previous three requests and accepted drain probes.
    await Promise.all([...this.cohorts.values()].map((c) => c.completion));
    if (this.admissionClosed) return;
    const cohort = { stage, startedAt: new Date().toISOString(), requests: [], outcome: 'running' };
    this.cohorts.set(stage, cohort);
    const base = this.gate.config.baseUrl,
      agent = new https.Agent({ keepAlive: true, maxSockets: 1, maxFreeSockets: 1 });
    const session = http2.connect(base);
    session.on('error', () => {});
    this.sessions.add(session);
    try {
      assert.equal((await requestHttp1(`${base}/readyz`, { agent })).status, 200);
      assert.equal((await requestHttp2(session, '/readyz')).status, 200);
      assert.equal(session.socket.alpnProtocol, 'h2', 'The provider must actually negotiate HTTP/2');
      await new Promise(setImmediate); // Let the completed HTTP/1 warm-up socket enter its agent's free pool.
      if (this.admissionClosed) {
        agent.destroy();
        session.destroy();
        this.sessions.delete(session);
        this.cohorts.delete(stage);
        return;
      }
      const tasks = ['fresh-http1', 'pooled-http1', 'http2'].map((transport) => {
        const requestId = randomUUID(),
          { durationMs: delayMs, timeoutMs } = continuityRequestTiming(stage, this.gate.operation.qualification?.tier),
          start = performance.now();
        const receipt = { stage, transport, requestId, durationMs: delayMs, startedAt: new Date().toISOString() };
        // Only the separate deadline test schedules a response by caller time. A slow
        // startup consumes part of its wait. The caller's monotonic clock decides pass/fail.
        if (stage === STEADY_DEADLINE_STAGE)
          receipt.respondAt = Date.parse(receipt.startedAt) + NEAR_DEADLINE_TARGET_MS;
        const holdForProxy = stage === 'protected-roll' && this.gate.operation.qualification?.tier === 'focused';
        const body = JSON.stringify({
          requestId,
          delayMs,
          respondAt: receipt.respondAt,
          waitForProxyRetirement: holdForProxy || undefined,
          input: 'x'.repeat(16384),
        });
        let responseEvidence,
          failedCheck = 'caller-response';
        cohort.requests.push(receipt);
        this.requests.push(receipt);
        const headers = { ...this.gate.probeHeaders, 'x-rivet-ha-probe-id': requestId };
        const onHeaders = (status) => {
          receipt.responseHeaders = { status, elapsedMs: Math.round(performance.now() - start) };
        };
        // Register every completion even if a transport throws synchronously
        // (for example an HTTP/2 session that closed after warm-up).
        const response = Promise.resolve().then(() =>
          transport === 'http2'
            ? requestHttp2(session, `/workflows/${this.endpoint}`, { body, headers, timeoutMs, onHeaders })
            : requestHttp1(`${base}/workflows/${this.endpoint}`, {
                agent: transport === 'pooled-http1' ? agent : false,
                body,
                headers,
                timeoutMs,
                onHeaders,
              }),
        );
        return response
          .then((result) => {
            const elapsedMs = performance.now() - start;
            responseEvidence = { status: result.status, bodyBytes: result.bytes, responseEnded: true };
            assert.equal(result.status, 200);
            assert.equal(JSON.parse(result.body).output.value, body, 'Complete synthetic response changed');
            if (holdForProxy && !this.replacement?.observedAt)
              throw Object.assign(new Error('Caller completed before the original proxy retired'), {
                providerFailure: { check: 'proxy-retirement-overlap' },
              });
            const correlationId = result.headers['x-rivet-correlation-id'];
            assert.ok(typeof correlationId === 'string' && correlationId);
            // A keep-alive agent may replace a server-closed idle connection.
            // The protected POST still runs once and must return its full body.
            if (transport === 'pooled-http1') receipt.reusedConnection = result.reusedConnection;
            Object.assign(receipt, {
              correlationId,
              elapsedMs: Math.round(elapsedMs),
              finishedAt: new Date().toISOString(),
              fullBody: true,
              bodyBytes: result.bytes,
              bodySha256: sha(result.body),
              outcome: 'passed',
            });
            failedCheck = 'request-timing';
            assert.ok(elapsedMs >= delayMs, 'The protected response completed before its minimum observation time');
            assert.ok(elapsedMs <= timeoutMs, 'The complete response exceeded its total request deadline');
          })
          .catch((error) => {
            Object.assign(receipt, {
              outcome: 'failed',
              elapsedMs: Math.round(performance.now() - start),
              finishedAt: new Date().toISOString(),
              error: { ...continuityErrorFacts(error), ...responseEvidence },
            });
            this.recordFailure(
              stage,
              error,
              requestId,
              continuityErrorFacts(error).kind === 'deadline' ? 'request-timing' : failedCheck,
            );
            throw error;
          });
      });
      cohort.completion = Promise.allSettled(tasks)
        .then((results) => {
          assert.ok(
            results.every((r) => r.status === 'fulfilled'),
            `A protected request failed during ${stage}`,
          );
          if (cohort.outcome !== 'failed') cohort.outcome = 'passed';
        })
        .finally(() => {
          agent.destroy();
          session.destroy();
          this.sessions.delete(session);
        });
      cohort.completion.catch(() => {});
      await this.waitForAcceptance(stage);
      await this.gate.artifact('request-continuity-acceptance.json', JSON.stringify(this.diagnostics(), null, 2));
    } catch (error) {
      // Once requests are issued, their completion owns transport cleanup.
      // An acceptance-observation failure must not cancel accepted work.
      if (!cohort.completion) {
        agent.destroy();
        session.destroy();
        this.sessions.delete(session);
      }
      cohort.outcome = 'failed';
      this.recordFailure(stage, error);
      throw error;
    }
  }
  async settleCohort(stage) {
    const cohort = this.cohorts.get(stage);
    assert.ok(cohort, `Missing continuity stage ${stage}`);
    await cohort.completion;
  }
  async readyProxyPool({ settled = false } = {}) {
    const { min, max } = ordinaryRuntimeReplicaBounds(
      this.gate.operation.policy,
      qualificationProxyMinimum(this.gate.operation.installed),
    ).proxy;
    const timeoutMs = settled ? continuityTimeoutMs(this.gate.operation.requestContinuityProfile) : 300000;
    const deadline = performance.now() + timeoutMs;
    let observed,
      uid = this.replacement?.deploymentUid;
    await this.waitFor(
      'ready proxy pool within approved bounds',
      async () => {
        const deployment = JSON.parse(
          (await this.gate.kube(['get', 'deployment', this.gate.config.release + '-proxy', '-o', 'json'])).stdout,
        );
        assert.ok(deployment.metadata.uid, 'Proxy Deployment identity missing');
        uid ??= deployment.metadata.uid;
        assert.equal(deployment.metadata.uid, uid, 'Proxy Deployment identity changed');
        assert.equal(deployment.metadata.labels?.['app.kubernetes.io/instance'], this.gate.config.release);
        assert.equal(deployment.spec.strategy.type, 'RollingUpdate');
        assert.equal(deployment.spec.strategy.rollingUpdate.maxUnavailable, 0);
        const all = (await this.gate.pods()).filter(
          (p) => p.metadata.labels?.['app.kubernetes.io/component'] === 'proxy',
        );
        assert.ok(
          all.every((p) => p.metadata.uid),
          'Proxy identity missing',
        );
        assert.equal(new Set(all.map((p) => p.metadata.uid)).size, all.length, 'Duplicate proxy identity');
        const pods = all.filter((p) => !p.metadata.deletionTimestamp);
        const ready = pods.filter((p) => p.status.conditions?.some((c) => c.type === 'Ready' && c.status === 'True'));
        assert.ok(ready.length >= min, 'Proxy ready capacity is below its floor');
        assert.ok(pods.length <= max + 1, 'Proxy capacity is outside its surge bounds');
        if (pods.length > max || ready.length !== pods.length || (settled && all.length !== pods.length)) return false;
        if (settled) {
          const remainingMs = Math.floor(deadline - performance.now());
          assert.ok(remainingMs > 0, 'Timed out waiting for final proxy availability');
          const live = await this.gate.verifyProtectedProxyAvailability({ timeoutMs: remainingMs });
          assertContinuityAcceptance(live, this.gate.operation.requestContinuityProfile);
          assert.equal(live.proxyUid, uid, 'Proxy Deployment identity changed');
          assert.ok(Array.isArray(live.proxyPodUids), 'GCP proxy Pod identities are missing');
          assert.equal(new Set(live.proxyPodUids).size, live.proxyPodUids.length, 'Duplicate GCP proxy identity');
          if (!isDeepStrictEqual([...live.proxyPodUids].sort(), pods.map((p) => p.metadata.uid).sort())) return false;
          const confirmed = JSON.parse(
            (await this.gate.kube(['get', 'deployment', this.gate.config.release + '-proxy', '-o', 'json'])).stdout,
          );
          assert.equal(confirmed.metadata.uid, uid, 'Proxy Deployment identity changed');
          if (!isDeepStrictEqual(confirmed.spec, deployment.spec)) return false;
        }
        observed = { deployment, pods };
        return true;
      },
      timeoutMs,
    );
    return observed;
  }
  async beforeProxyTemplates() {
    assert.ok(!this.replacement, 'Cannot replay a guarded proxy template change');
    await this.gate.assertProofContext();
    assert.ok(this.proxyTemplate, 'The actual candidate proxy template is required');
    assertProtectedProxyTemplate(this.proxyTemplate, this.gate.operation.requestContinuityProfile);
    const { deployment, pods } = await this.readyProxyPool();
    this.replacement = {
      changed:
        !matchesKubernetesTemplate(deployment.spec.template, this.proxyTemplate) ||
        (this.bootstrap === 'already-protected' && this.cohorts.has('bootstrap')),
      deploymentUid: deployment.metadata.uid,
      before: pods.map((p) => p.metadata.uid),
    };
    if (!this.replacement.changed) this.unchangedProxyTemplate = structuredClone(deployment.spec.template);
    if (this.replacement.changed) {
      // First adoption replaces the normal pool behind the serving bridge.
      // Its outbound/return cohorts cover that traffic, without an extra batch.
      if (this.bootstrap === 'already-protected') await this.startCohort('protected-roll');
    }
  }
  dispatchProxyTemplates() {
    assert.ok(
      !this.admissionClosed && this.replacement && !this.replacement.dispatchedAt,
      'Proxy template dispatch is no longer admissible',
    );
    if (this.replacement.changed) this.replacement.dispatchedAt = new Date().toISOString();
  }
  observeProxyPods(pods) {
    const replacement = this.replacement;
    if (!replacement?.changed || replacement.observedAt) return;
    const proxies = pods.filter((p) => p.metadata.labels?.['app.kubernetes.io/component'] === 'proxy');
    if (proxies.some((p) => replacement.before.includes(p.metadata.uid) && p.metadata.deletionTimestamp)) {
      assert.ok(replacement.dispatchedAt, 'An original proxy retired before the guarded template write');
      replacement.observedAt = new Date().toISOString();
      // Keep sampling Ready replicas while the already-accepted fixtures are
      // signalled. Both finish and close own settlement of this single dispatch.
      this.retirementSignal = this.signalRetirement(pods);
      this.retirementSignal.catch((error) =>
        this.recordFailure('protected-roll', error, undefined, 'proxy-retirement-overlap'),
      );
    }
  }
  async signalRetirement(pods) {
    for (const { uid, name, container, ids } of this.retirementWaiters.values()) {
      assert.ok(
        pods.some((p) => p.metadata.uid === uid && p.metadata.name === name),
        'Original accepting execution Pod is missing',
      );
      const signal = `const fs=require('node:fs');for(const id of JSON.parse(process.argv[1])){
          const path='/tmp/rivet-continuity-'+id;
          const receipt=JSON.parse(fs.readFileSync(path+'.json','utf8'));
          if(receipt.requestId!==id||receipt.podName!==process.env.HOSTNAME)throw Error('Admission receipt mismatch');
          fs.writeFileSync(path+'.retired','',{flag:'wx'});
        }`;
      await this.gate.kube(['exec', name, '-c', container, '--', 'node', '-e', signal, JSON.stringify(ids)]);
    }
  }
  observePublicRoute(target) {
    if (this.gate.operation.qualification?.tier !== 'focused') return;
    const handoff = target === 'bridge' ? this.bootstrapHandoff : target === 'normal' ? this.returnHandoff : undefined;
    if (handoff && !handoff.observedAt) handoff.observedAt = new Date().toISOString();
  }
  async waitForAcceptance(stage) {
    const requests = new Map(this.cohorts.get(stage).requests.map((r) => [r.requestId, r]));
    const ids = JSON.stringify([...requests.keys()]);
    const owners = await pollKubernetesReads(
      this.gate,
      'Continuity requests were not accepted before disruption',
      30000,
      500,
      async (remaining) => {
        const pods = (await this.gate.pods()).filter(
          (p) => p.metadata.labels?.['app.kubernetes.io/component'] === 'execution' && !p.metadata.deletionTimestamp,
        );
        const found = new Map();
        for (const pod of pods)
          for (const container of pod.spec.containers.filter((c) => ['backend', 'api', 'executor'].includes(c.name))) {
            remaining();
            const source = `const f=require('node:fs');console.log(JSON.stringify(JSON.parse(process.argv[1]).flatMap(id=>{const p='/tmp/rivet-continuity-'+id+'.json';return f.existsSync(p)?[JSON.parse(f.readFileSync(p,'utf8'))]:[]})));`;
            const result = await this.gate.kube([
              'exec',
              pod.metadata.name,
              '-c',
              container.name,
              '--',
              'node',
              '-e',
              source,
              ids,
            ]);
            for (const marker of JSON.parse(result.stdout)) {
              const receipt = requests.get(marker.requestId);
              assert.ok(
                receipt &&
                  pod.metadata.uid &&
                  marker.podName === pod.metadata.name &&
                  Number.isFinite(Date.parse(marker.acceptedAt)),
                'Unexpected admission marker',
              );
              const seen = found.get(marker.requestId);
              if (seen || receipt.acceptedAt) {
                assert.equal(
                  seen?.uid ?? receipt.executionPodUid,
                  pod.metadata.uid,
                  'Duplicate synchronous workflow admission',
                );
                assert.equal(
                  seen?.startedAt ?? receipt.executionStartedAt,
                  marker.acceptedAt,
                  'Shared-container admission markers differ',
                );
              }
              if (!seen)
                found.set(marker.requestId, {
                  uid: pod.metadata.uid,
                  name: pod.metadata.name,
                  container: container.name,
                  startedAt: marker.acceptedAt,
                });
            }
          }
        remaining();
        for (const [id, owner] of found) {
          const receipt = requests.get(id);
          if (!receipt.acceptedAt)
            Object.assign(receipt, {
              acceptedAt: new Date().toISOString(),
              executionPodUid: owner.uid,
              // Diagnostic Pod clock only. Clock skew must never decide a rollout boundary.
              executionStartedAt: owner.startedAt,
            });
        }
        return found.size === requests.size && found;
      },
    );
    if (stage === 'protected-roll' && this.gate.operation.qualification?.tier === 'focused') {
      for (const [id, { uid, name, container }] of owners) {
        const key = uid + ':' + container;
        if (!this.retirementWaiters.has(key)) this.retirementWaiters.set(key, { uid, name, container, ids: [] });
        this.retirementWaiters.get(key).ids.push(id);
      }
    }
  }
  observeExecutionWithdrawal(pod, status) {
    if (!this.prepared || this.gate.operation.qualification?.tier !== 'focused' || !this.executionWithdrawal) return;
    if (pod.uid !== this.executionWithdrawal.podUid) return;
    const owner = this.withdrawalOwner;
    assert.equal(pod.name, owner.name);
    assert.ok(owner.incarnation && owner.operationId, 'Withdrawal intent must identify the original execution owner');
    assertHaRetirement(status, owner.incarnation, owner.operationId);
    assert.ok(
      ['withdrawing', 'draining', 'drained'].includes(status.state),
      'Execution withdrawal was not acknowledged',
    );
    if (this.executionWithdrawal.observedAt) return;
    // This is the authenticated withdrawal response, before later capacity and
    // routing-propagation waits. beginIssued is an intent for a different boundary.
    const { protocol, withdrawalProtocol, incarnation, operationId, state } = status;
    Object.assign(this.executionWithdrawal, {
      observedAt: new Date().toISOString(),
      acknowledgement: { protocol, withdrawalProtocol, incarnation, operationId, state },
    });
  }
  async observeJournal(record) {
    if (!this.prepared) return;
    const state = record.proxyContinuity;
    if (!state) return;
    const focused = this.gate.operation.qualification?.tier === 'focused';
    const handoff = record.executionPool?.legacyHttp;
    if (focused && handoff?.required && handoff.routeIssued) {
      this.executionHandoff ??= { serviceUid: handoff.serviceUid, dispatchedAt: new Date().toISOString() };
      assert.equal(this.executionHandoff.serviceUid, handoff.serviceUid);
      if (handoff.routeConfirmed && !this.executionHandoff.observedAt)
        this.executionHandoff.observedAt = new Date().toISOString();
    }
    const executionOwner = record.owner?.withdrawIssued
      ? record.owner
      : record.executionPool?.owners?.find((owner) => owner.withdrawIssued);
    if (focused && executionOwner?.withdrawIssued && /-ha-execution(?:-next)?-[01]$/.test(executionOwner.name)) {
      if (!this.executionWithdrawal) {
        this.executionWithdrawal = { podUid: executionOwner.uid, dispatchedAt: new Date().toISOString() };
        this.withdrawalOwner = structuredClone(executionOwner);
      }
    }
    if (focused && record.phase === 'templates' && !this.replacement) await this.beforeProxyTemplates();
    if (!focused && state.mutations?.policy && !this.cohorts.has('policy-adoption'))
      await this.startCohort('policy-adoption');
    if (state.mutations?.bridge && !this.cohorts.has('bootstrap')) {
      await this.startCohort('bootstrap');
      if (focused) this.bootstrapHandoff = { dispatchedAt: new Date().toISOString() };
    }
    if (focused && state.phase === 'bridge-serving' && !this.bootstrapHandoff?.settledAt) {
      assert.ok(this.bootstrapHandoff, 'Bridge handoff admission was not observed');
      this.bootstrapHandoff.settledAt = new Date().toISOString();
    }
    if (state.mutations?.normal && !this.cohorts.has('return-handoff')) {
      await this.startCohort('return-handoff');
      this.returnHandoff = { dispatchedAt: new Date().toISOString() };
    }
    if (!focused && state.phase === 'normal-serving' && !this.returnHandoff?.observedAt)
      this.returnHandoff.observedAt = new Date().toISOString();
    if (
      !focused &&
      (state.phase === 'bridge-serving' || (state.phase === 'complete' && record.phase === 'templates')) &&
      !this.cohorts.has('late-admission')
    ) {
      await this.startCohort('late-admission');
      this.actionCompletion = this.resumeAcceptedAction();
      this.actionCompletion.catch(() => {});
    }
    if (state.phase === 'complete')
      this.bridgeCleaned = state.routeRestored && state.entries.every((e) => e.absent || !e.intent);
  }
  async resumeAcceptedAction() {
    const action = this.idleAction;
    action.start();
    const accepted = await bounded(action.accepted, 30000);
    const acceptedAt = new Date().toISOString();
    assert.ok(accepted.runId && accepted.requestId);
    action.socket.terminate();
    const resumed = openWebSocketAction(this.gate.config.baseUrl, {
      revisionKey: this.revisionKey,
      headers: { cookie: [this.gate.uiCookie, this.gate.publicAppCookie].join('; ') },
      resume: { runId: accepted.runId, lastSequence: accepted.sequence },
    });
    resumed.accepted.catch(() => {});
    try {
      const terminal = await bounded(resumed.terminal);
      assert.equal(terminal.type, 'action.completed');
      assert.equal(terminal.runId, accepted.runId);
      assert.ok(terminal.sequence > accepted.sequence);
      assert.equal(resumed.messages.filter((m) => m.type === 'action.completed').length, 1);
      assert.match(accepted.runId, /^[a-f0-9-]{36}$/);
      assert.match(accepted.requestId, /^release-gate-[a-f0-9-]{36}$/);
      const query = `SELECT row_to_json(t) FROM (SELECT (SELECT count(*)::int FROM web_app_action_runs WHERE request_id='${accepted.requestId}') AS runs, count(*) FILTER (WHERE event->>'type'='action.accepted')::int AS starts, count(*) FILTER (WHERE event->>'type'='action.completed')::int AS completions FROM web_app_action_run_events WHERE run_id='${accepted.runId}') t`;
      const persisted = JSON.parse(
        (
          await this.gate.kube([
            'exec',
            'deployment/release-gate-postgres',
            '--',
            'psql',
            '-U',
            'rivet',
            '-d',
            'rivet',
            '-At',
            '-v',
            'ON_ERROR_STOP=1',
            '-c',
            query,
          ])
        ).stdout.trim(),
      );
      assert.deepEqual(persisted, { runs: 1, starts: 1, completions: 1 });
      this.action = {
        idleOpenedAt: this.idleOpenedAt,
        acceptedAt,
        finishedAt: new Date().toISOString(),
        runId: accepted.runId,
        requestId: accepted.requestId,
        persisted,
        resumed: true,
        starts: 1,
        completions: 1,
        terminalSequence: terminal.sequence,
      };
    } finally {
      resumed.close();
    }
  }
  async finish() {
    const focused = this.gate.operation.qualification?.tier === 'focused';
    if (focused) assert.ok(this.replacement, 'The actual rollout must observe the proxy template');
    for (const stage of continuityStages(
      this.bootstrap === 'already-protected',
      this.hpaOnly ? 'autoscaling' : 'upgrade',
      this.gate.operation.qualification?.tier ?? 'full',
      this.replacement?.changed,
      this.bootstrap === 'passed' || this.cohorts.has('bootstrap'),
    ))
      await this.settleCohort(stage);
    await this.retirementSignal;
    if (!this.hpaOnly) {
      if (focused) {
        const { deployment, pods: proxies } = await this.readyProxyPool({ settled: true });
        this.replacement.after = proxies.map((p) => p.metadata.uid);
        if (!this.replacement.changed)
          assert.ok(
            isDeepStrictEqual(deployment.spec.template, this.unchangedProxyTemplate),
            'An unchanged proxy template changed during the rollout',
          );
        if (this.replacement.changed) {
          assert.ok(this.replacement.observedAt, 'Actual proxy termination was not observed');
          assert.ok(
            this.replacement.after.every((uid) => !this.replacement.before.includes(uid)),
            'An original proxy still exists in the final observation',
          );
        }
      } else {
        assert.ok(this.actionCompletion, 'No late WebSocket action was exercised');
        await this.actionCompletion;
        assert.equal(this.browserResume, true, 'The published browser must automatically resume its accepted action');
        this.action.browserResume = true;
      }
      assert.ok(this.bridgeCleaned, 'Temporary bridge settlement was not observed');
    }
    let candidateSettledAt;
    if (focused && !this.hpaOnly) {
      candidateSettledAt = new Date().toISOString();
      await this.startCohort(STEADY_DEADLINE_STAGE);
      await this.settleCohort(STEADY_DEADLINE_STAGE);
    }
    try {
      await this.verifyRecordings();
    } catch (error) {
      // The actor cannot return a successful phase receipt here. Preserve the
      // observations already made without claiming a qualification or a recording.
      if (focused && candidateSettledAt && error.providerFailure?.check === 'recording-verification') {
        error.providerFailure.transportChecksPassed = true;
      }
      throw error;
    }
    return {
      protocol: focused ? 6 : 2,
      ...(candidateSettledAt ? { candidateSettledAt } : {}),
      profile: this.gate.operation.requestContinuityProfile,
      bootstrap: this.bootstrap,
      ...(this.bootstrap === 'already-protected' && this.cohorts.has('bootstrap') ? { protectedHandoff: true } : {}),
      bridgeCleaned: true,
      requests: this.requests,
      ...(this.action ? { action: this.action } : {}),
      ...(this.removal ? { removal: this.removal } : {}),
      ...(this.replacement ? { replacement: this.replacement } : {}),
      ...(this.returnHandoff ? { returnHandoff: this.returnHandoff } : {}),
      ...(this.bootstrapHandoff ? { bootstrapHandoff: this.bootstrapHandoff } : {}),
      ...(this.executionWithdrawal ? { executionWithdrawal: this.executionWithdrawal } : {}),
      ...(this.executionHandoff ? { executionHandoff: this.executionHandoff } : {}),
      failures: this.failures,
    };
  }
  async verifyRecordings() {
    const expected = new Set(this.requests.map((r) => r.correlationId));
    const facts = { check: 'recording-verification', reason: 'invalid-evidence', expected: this.requests.length };
    const parentSignal = this.gate.qualificationSignal;
    let timer;
    try {
      assert.equal(this.failures.length, 0, 'A failed request cannot qualify from a recording');
      assert.ok(this.workflowId && expected.size > 0 && expected.size <= 100 && expected.size === this.requests.length);
      assert.ok(
        [...expected].every((id) => typeof id === 'string' && id),
        'Missing request correlation',
      );
      const budget = Math.min(30_000, Date.parse(this.gate.operation.expiresAt) - Date.now());
      facts.reason = 'deadline';
      assert.ok(budget > 0, 'No staging time remaining to verify recordings');
      timer = AbortSignal.timeout(budget);
      const signal = parentSignal ? AbortSignal.any([timer, parentSignal]) : timer;
      const route = `/api/workflows/recordings/workflows/${encodeURIComponent(this.workflowId)}/runs?page=1&pageSize=100&status=all`;
      const settled = await this.waitFor(
        'all protected request recordings',
        async () => {
          facts.reason = 'read-failed';
          const page = await this.gate.requestWorkflow(this.gate.config.baseUrl, route, { signal });
          const matches = completedRecordings(page, this.workflowId, expected, facts);
          facts.reason = 'deadline';
          return matches;
        },
        budget,
        signal,
      );
      signal.throwIfAborted();
      for (const receipt of this.requests) receipt.recordingId = settled.get(receipt.correlationId);
    } catch (cause) {
      if (parentSignal?.aborted) facts.reason = 'cancelled';
      else if (timer?.aborted) facts.reason = 'deadline';
      throw Object.assign(
        new Error(`Protected request recording verification failed (${facts.reason}): ${cause.message}`, { cause }),
        {
          providerFailure: facts,
        },
      );
    }
  }
  recordFailure(stage, error, requestId, check = 'request-continuity') {
    this.failures.push({
      stage,
      ...(requestId ? { requestId } : {}),
      detectedAt: new Date().toISOString(),
      ...continuityErrorFacts(error),
    });
    this.stopAdmission();
    this.onFailure?.(
      error?.providerFailure ?? {
        check: stage === STEADY_DEADLINE_STAGE && check === 'request-timing' ? 'five-minute-deadline' : check,
      },
    );
  }
  diagnostics() {
    return structuredClone({ protocol: 1, requests: this.requests, failures: this.failures });
  }
  stopAdmission() {
    this.admissionClosed = true;
  }
  async close() {
    this.stopAdmission();
    this.idleAction?.close();
    // Settle already accepted requests before provider cleanup, even on failure.
    await Promise.allSettled([this.retirementSignal, ...[...this.cohorts.values()].map((c) => c.completion)]);
    await this.actionCompletion?.catch(() => {});
    for (const session of this.sessions) session.destroy();
  }
}
