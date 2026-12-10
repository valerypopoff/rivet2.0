import assert from 'node:assert/strict';
import { managedGateSignal, withManagedGateSignal } from '../lib/managed-gate-command.mjs';
import { pollManagedStagingReadiness } from '../lib/staging-readiness-poll.mjs';
import { qualificationProxyMinimum } from '../lib/ha-release-evidence.mjs';

const retentionRoute = '/api/app-settings/run-recordings';
const runtimeRoute = '/api/app-settings/runtime-limits';
const proxyTimeout = 3600;
export const QUALIFICATION_RETENTION_LIMITS = Object.freeze({ retentionDays: 0, maxRunsPerEndpoint: 0 });
const signalFor = (gate, ms) =>
  AbortSignal.any([AbortSignal.timeout(ms), gate.qualificationSignal, managedGateSignal()].filter(Boolean));

async function readSettings(gate, route) {
  const signal = signalFor(gate, 15000);
  signal.throwIfAborted();
  const response = await fetch(gate.config.baseUrl + route, {
    headers: gate.probeHeaders,
    redirect: 'error',
    signal,
  });
  try {
    assert.equal(response.status, 200, 'Qualification settings read failed: ' + route);
    const etag = response.headers.get('etag');
    assert.ok(etag && etag !== '*', 'Qualification settings revision is missing');
    const chunks = [];
    let bytes = 0;
    assert.ok(response.body, 'Qualification settings response is empty');
    for await (const chunk of response.body) {
      bytes += chunk.length;
      assert.ok(bytes <= 64 * 1024, 'Qualification settings response exceeds its bound');
      chunks.push(chunk);
    }
    const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    assert.ok(value && typeof value === 'object' && !Array.isArray(value));
    return { value, etag };
  } finally {
    await response.body?.cancel().catch(() => {});
  }
}

// Bind an observation to running processes, not just reusable Pod names. Both
// retention and proxy reads use this exact before/after inventory contract.
function runningProcesses(pods) {
  return pods
    .map((pod) => {
      const role = pod.metadata.labels['app.kubernetes.io/component'];
      const container = role === 'execution' ? 'api' : role;
      const status = pod.status?.containerStatuses?.find((item) => item.name === container);
      assert.ok(
        pod.metadata.name &&
          pod.metadata.uid &&
          !pod.metadata.deletionTimestamp &&
          status?.state?.running &&
          status.containerID,
        'Qualification owner process is unconfirmed',
      );
      return [pod.metadata.name, pod.metadata.uid, container, status.containerID];
    })
    .sort(([left], [right]) => left.localeCompare(right));
}

async function assertRecordingByteLimit(gate) {
  const owners = (pods) =>
    pods.filter((pod) => ['backend', 'execution'].includes(pod.metadata.labels?.['app.kubernetes.io/component']));
  const pods = owners(await gate.pods());
  assert.ok(
    ['backend', 'execution'].every((role) =>
      pods.some((pod) => pod.metadata.labels['app.kubernetes.io/component'] === role),
    ),
    'Recording retention needs all backend/execution owners',
  );
  const processes = runningProcesses(pods);
  for (const [name, , container] of processes) {
    const script = "process.stdout.write(JSON.stringify(process.env.RIVET_RECORDINGS_MAX_TOTAL_BYTES ?? '0'))";
    const raw = (await gate.kube(['exec', name, '-c', container, '--', 'node', '-e', script])).stdout;
    const limit = JSON.parse(raw);
    assert.ok(
      typeof limit === 'string' && Number(limit.trim()) === 0,
      'Recording byte retention can delete protected qualification data',
    );
  }
  assert.deepEqual(
    runningProcesses(owners(await gate.pods())),
    processes,
    'Recording owner/process inventory changed during retention observation',
  );
}

const retainedLimits = (value) =>
  Object.entries(QUALIFICATION_RETENTION_LIMITS).every(([key, expected]) => value[key] === expected);

async function readQualificationSettings(gate) {
  // Read all cheap prerequisites before the first write. Settings resources use
  // separate ETags, so a failure must not leave an avoidable partial setup.
  const retention = await readSettings(gate, retentionRoute);
  const runtime = gate.operation.requestContinuityProfile ? await readSettings(gate, runtimeRoute) : undefined;
  for (const key of Object.keys(QUALIFICATION_RETENTION_LIMITS))
    assert.ok(Number.isSafeInteger(retention.value[key]) && retention.value[key] >= 0, 'Invalid retention settings');
  if (runtime)
    assert.ok(
      Number.isSafeInteger(runtime.value.proxyReadTimeoutSeconds) && runtime.value.proxyReadTimeoutSeconds > 0,
      'Invalid runtime proxy timeout',
    );
  return { retention, runtime };
}

async function observeProxySettings(gate) {
  const timeoutMs = 120000,
    signal = signalFor(gate, timeoutMs);
  await pollManagedStagingReadiness(
    async (remaining) => {
      const proxies = (pods) =>
        pods.filter(
          (pod) => pod.metadata.labels?.['app.kubernetes.io/component'] === 'proxy' && !pod.metadata.deletionTimestamp,
        );
      const processes = runningProcesses(proxies(await gate.pods()));
      remaining();
      const reads = processes.map(
        async ([name, , container]) =>
          (await gate.kube(['exec', name, '-c', container, '--', 'cat', '/tmp/nginx/rivet-proxy-timeout.inc'])).stdout,
      );
      let includes;
      try {
        includes = await Promise.all(reads);
      } finally {
        // Preserve the first error, but do not return while sibling reads run.
        await Promise.allSettled(reads);
      }
      remaining();
      assert.deepEqual(
        runningProcesses(proxies(await gate.pods())),
        processes,
        'Proxy owner/process inventory changed during settings observation',
      );
      remaining();
      return (
        includes.length >= qualificationProxyMinimum(gate.operation.installed) &&
        includes.every((value) => /proxy_read_timeout\s+3600s;/.test(value))
      );
    },
    {
      timeoutMs,
      intervalMs: 1000,
      signal,
      timeoutMessage: 'Runtime proxy settings did not reach all original proxies',
    },
  );
}

/** Preparation is the only phase that may configure these isolated staging settings.
 * A lost PATCH is not retried. Existing phase intent/settlement owns its recovery. */
export async function prepareProviderQualificationSettings(gate) {
  const signal = signalFor(gate, 120000);
  await withManagedGateSignal(signal, async () => {
    await gate.assertProofContext();
    const { retention, runtime } = await readQualificationSettings(gate);
    await assertRecordingByteLimit(gate);
    if (!retainedLimits(retention.value)) {
      signal.throwIfAborted();
      await gate.requestWorkflow(gate.config.baseUrl, retentionRoute, {
        method: 'PATCH',
        headers: { 'If-Match': retention.etag },
        body: JSON.stringify(QUALIFICATION_RETENTION_LIMITS),
      });
      assert.ok(
        retainedLimits((await readSettings(gate, retentionRoute)).value),
        'Recording retention setup was not observed',
      );
    }
    if (runtime) {
      if (runtime.value.proxyReadTimeoutSeconds !== proxyTimeout) {
        signal.throwIfAborted();
        await gate.requestWorkflow(gate.config.baseUrl, runtimeRoute, {
          method: 'PATCH',
          headers: { 'If-Match': runtime.etag },
          body: JSON.stringify({ proxyReadTimeoutSeconds: proxyTimeout }),
        });
        assert.equal((await readSettings(gate, runtimeRoute)).value.proxyReadTimeoutSeconds, proxyTimeout);
      }
      await observeProxySettings(gate);
    }
  });
}

/** Verification is read-only across new processes and probe instances. No flag
 * can turn a missing observation into authority to rewrite post-baseline settings. */
export async function verifyProviderQualificationSettings(gate) {
  await withManagedGateSignal(signalFor(gate, 120000), async () => {
    await gate.assertProofContext();
    const { retention, runtime } = await readQualificationSettings(gate);
    assert.ok(
      retainedLimits(retention.value),
      'Recording retention can delete protected qualification data; qualification preparation is required',
    );
    await assertRecordingByteLimit(gate);
    if (runtime) {
      assert.equal(
        runtime.value.proxyReadTimeoutSeconds,
        proxyTimeout,
        'Runtime proxy settings changed after preparation',
      );
      await observeProxySettings(gate);
    }
  });
}

export async function verifyContinuityProxySettings(gate) {
  await withManagedGateSignal(signalFor(gate, 120000), async () => {
    await gate.assertProofContext();
    assert.equal(
      (await readSettings(gate, runtimeRoute)).value.proxyReadTimeoutSeconds,
      proxyTimeout,
      'Runtime proxy settings changed after preparation',
    );
    await observeProxySettings(gate);
  });
}
