import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';

/** One non-retrying request stream. Stop settles the last request before callers
 * judge the report; closing observation must never hide a late failure. */
export function startHaWorkflowTraffic(gate, baseUrl, phase = () => 'rollout', onFailure, intervalMs = 25) {
  return startTraffic(
    phase,
    async (requestId) => {
      const result = await gate.requestWorkflow(baseUrl, '/workflows/managed-release-workflow', {
        method: 'POST',
        body: JSON.stringify({ input: `ha-sample-${requestId}` }),
        headers: { 'x-rivet-ha-probe-id': requestId },
        timeoutMs: 15_000,
      });
      if (!result) throw Error('Empty execution');
    },
    intervalMs,
    onFailure,
  );
}

export function startHaWebAppTraffic(gate, baseUrl, phase = () => 'rollout', onFailure) {
  return startTraffic(
    phase,
    async (requestId) => {
      const html = await gate.requestWorkflow(baseUrl, '/apps/release-gate-web-app', {
        headers: { 'x-rivet-ha-probe-id': requestId },
        timeoutMs: 15_000,
      });
      if (typeof html !== 'string' || !html.includes('Managed release gate app'))
        throw Error('Missing published web app');
    },
    1000,
    onFailure,
  );
}

export function startHaDeveloperTraffic(gate, baseUrl) {
  return startTraffic(
    () => 'backend-overlap',
    async () => {
      const tree = await gate.requestWorkflow(baseUrl, '/api/workflows/tree', { timeoutMs: 15000 });
      if (!Array.isArray(tree?.folders) || !Array.isArray(tree?.projects)) throw Error('Developer tree unavailable');
    },
    250,
  );
}

function startTraffic(phase, request, intervalMs, onFailure) {
  if (typeof intervalMs !== 'function' && (!Number.isFinite(intervalMs) || intervalMs < 0))
    throw new TypeError('Invalid traffic observation interval');
  const report = { samples: 0, failures: [], failedRequests: [], slowestRequest: null };
  let running = true;
  let wakePause;
  const pause = (milliseconds) =>
    new Promise((resolve) => {
      let timer;
      const done = () => {
        clearTimeout(timer);
        if (wakePause === done) wakePause = undefined;
        resolve();
      };
      wakePause = done;
      timer = setTimeout(done, milliseconds);
      if (!running) done();
    });
  const stopAdmission = () => {
    running = false;
    wakePause?.();
  };
  const completion = (async () => {
    while (running) {
      const requestId = randomUUID();
      const observation = { requestId, phase: phase(), startedAt: new Date().toISOString() };
      const start = performance.now();
      let pauseMs = typeof intervalMs === 'number' ? intervalMs : 1000;
      try {
        await request(requestId);
        report.samples++;
        pauseMs = typeof intervalMs === 'function' ? intervalMs() : intervalMs;
        if (!Number.isFinite(pauseMs) || pauseMs < 0) throw Error('Invalid traffic observation interval');
      } catch (error) {
        // Do not retain bodies, authorization, URLs, stacks or nested causes.
        observation.error = {
          name: error?.name ?? 'Error',
          code: error?.cause?.code ?? error?.code ?? null,
          status: Number.isInteger(error?.status) ? error.status : null,
        };
        // Copy only the bounded, source-owned classification, never an arbitrary
        // error object or response body into the sanitized traffic receipt.
        if (error?.httpEvidence) {
          const e = error.httpEvidence;
          if (
            ['nginx', 'google', 'other'].includes(e.server) &&
            ['html', 'json', 'other'].includes(e.format) &&
            /^[a-f0-9]{64}$/.test(e.bodySha256) &&
            Number.isSafeInteger(e.bodyBytes) &&
            e.bodyBytes >= 0
          )
            observation.http = { server: e.server, format: e.format, bodySha256: e.bodySha256, bodyBytes: e.bodyBytes };
        }
        report.failures.push(`${observation.phase} request ${requestId}: ${observation.error.name}`);
        report.failedRequests.push(observation);
        onFailure?.();
      } finally {
        observation.elapsedMs = Math.round(performance.now() - start);
        observation.finishedAt = new Date().toISOString();
        if (!report.slowestRequest || observation.elapsedMs > report.slowestRequest.elapsedMs)
          report.slowestRequest = observation;
      }
      if (running) await pause(pauseMs);
    }
  })();
  return {
    report,
    stopAdmission,
    async stop() {
      stopAdmission();
      await completion;
      return report;
    },
  };
}
