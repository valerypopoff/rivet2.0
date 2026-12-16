import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { clearInterval, setInterval } from 'node:timers';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';

import echo from '../../packages/studio-server-api/src/routes/workflows/release-echo.json' with { type: 'json' };
import staging from './installations/staging.json' with { type: 'json' };

export const fixtureName = 'ci-smoke.rivet-project';
export const fixtureEndpoint = 'ci-smoke';
const { mainGraphId: fixtureGraphId, id: echoId } = echo.data.metadata;

/** The same credentials and session are used for readiness, UI and execution. */
export function authenticatedClient(baseUrl, key, fetcher = fetch) {
  const origin = new URL(baseUrl);
  assert.ok(['https:', 'http:'].includes(origin.protocol) && !origin.username && !origin.password);
  assert.ok(origin.pathname === '/' && !origin.search && !origin.hash, 'Expected a public origin');
  assert.ok(key?.trim(), 'RIVET_SMOKE_KEY is required');
  let cookie;
  return async function request(route, { json = true, retryCapacity = false, ...options } = {}) {
    const url = new URL(route, origin);
    assert.ok(
      route.startsWith('/') && !route.startsWith('//') && url.origin === origin.origin,
      'Expected a same-origin path',
    );
    const method = options.method ?? 'GET';
    let response;
    try {
      response = await fetcher(url, {
        ...options,
        redirect: 'manual',
        signal: options.signal ?? AbortSignal.timeout(30_000),
        headers: {
          accept: json ? 'application/json' : '*/*',
          ...(options.body == null ? {} : { 'content-type': 'application/json' }),
          ...options.headers,
          authorization: `Bearer ${key.trim()}`,
          ...(cookie ? { cookie } : {}),
        },
      });
    } catch {
      throw Object.assign(Error(`${method} ${route}: network failure`), { transient: true });
    }
    const contentType = response.headers.get('content-type') ?? '(missing)';
    const label = `${method} ${route}: HTTP ${response.status}, content-type ${contentType}`;
    if (!response.ok) {
      // Only Rivet's explicit rejection before dispatch proves that no graph ran.
      if (retryCapacity && response.status === 429 && /^application\/json(?:;|$)/i.test(contentType)) {
        const error = (await response.json().catch(() => null))?.error;
        const delay = response.headers.get('retry-after');
        if (
          error?.name === 'PublishedExecutionAdmissionError' &&
          error.code === 'execution_capacity_exceeded' &&
          /^[1-5]$/.test(delay)
        ) {
          await sleep(Number(delay) * 1000);
          return request(route, { json, ...options });
        }
      } else await response.body?.cancel();
      // During route synchronization GKE can return a plain-text 500 before the proxy sees the request.
      const gatewayError = response.status === 500 && /^text\/plain(?:;|$)/i.test(contentType);
      throw Object.assign(Error(label), { transient: gatewayError || [404, 502, 503, 504].includes(response.status) });
    }
    if (route === '/__rivet_auth') {
      assert.equal(response.status, 204, label);
      cookie = response.headers
        .getSetCookie()
        .find((value) => value.startsWith('rivet_ui_token='))
        ?.split(';')[0];
      assert.ok(cookie, `${label}; session cookie missing`);
    }
    if (response.status === 204) return { response, body: null };
    const text = await response.text().catch(() => {
      throw Object.assign(Error(`${label}; incomplete response`), { transient: true });
    });
    if (!json) return { response, body: text };
    assert.match(contentType, /application\/(?:[\w.+-]+\+)?json/i, label);
    try {
      return { response, body: JSON.parse(text) };
    } catch {
      throw Error(`${label}; invalid JSON`);
    }
  };
}

/** Staging must stay reachable through the public editor route, even if a
 * later post-upgrade smoke succeeds. Don't interrupt Helm's atomic rollback. */
export async function checkEditorDuring(baseUrl, key, upgrade, fetcher = fetch, intervalMs = 1000) {
  const request = authenticatedClient(baseUrl, key, fetcher);
  await request('/__rivet_auth', { method: 'POST', body: JSON.stringify({ key: key.trim() }) });
  let samples = 0;
  const probe = async () => {
    const { body } = await request('/api/config', { signal: AbortSignal.timeout(5000) });
    assert.ok(body?.publishedWorkflowsBasePath, 'Missing editor configuration');
    samples++;
  };
  await probe();
  let pending, failure;
  const timer = setInterval(() => {
    if (pending || failure) return;
    pending = probe()
      .catch((error) => {
        failure = error;
      })
      .finally(() => {
        pending = undefined;
      });
  }, intervalMs);
  try {
    await upgrade();
  } finally {
    clearInterval(timer);
    await pending;
  }
  if (failure) throw Error(`Editor availability check failed during upgrade: ${failure.message}`);
  await probe();
  console.log(`Editor availability passed (${samples} authenticated configuration reads).`);
}

export async function seedFixture(request, tree) {
  const existing = tree.projects.find((project) => project.relativePath === fixtureName);
  if (existing) {
    const { body } = await request('/api/workflows/projects/download', {
      method: 'POST',
      json: false,
      body: JSON.stringify({ relativePath: fixtureName, version: 'live' }),
    });
    assert.ok(body.includes(fixtureGraphId), 'The CI fixture path belongs to another project');
    if (existing.settings?.endpointName === fixtureEndpoint && existing.settings.status === 'published')
      return existing;
  }
  let project = existing;
  if (!project) {
    const { body: upload } = await request('/api/workflows/projects/upload', {
      method: 'POST',
      headers: { 'X-Rivet-Namespace-Intent': '1' },
      body: JSON.stringify({
        folderRelativePath: '',
        fileName: fixtureName,
        contents: JSON.stringify(echo),
        mutation: {
          operationId: randomUUID(),
          expiresAt: new Date(Date.now() + 600_000).toISOString(),
          expectedDestinationId: null,
        },
      }),
    });
    // Managed uploads intentionally assign a fresh project identity.
    project = upload.project;
  }
  assert.ok(project.id, 'Missing uploaded fixture identity');
  const relativePath = project.relativePath;
  const { body: snapshot } = await request(
    `/api/workflows/projects/web-apps?relativePath=${encodeURIComponent(relativePath)}`,
  );
  assert.equal(snapshot.projectId, project.id, 'Staging project changed before publication');
  const { body } = await request('/api/workflows/projects/publish', {
    method: 'POST',
    body: JSON.stringify({
      relativePath,
      settings: { endpointName: fixtureEndpoint },
      preconditions: {
        expectedProjectId: snapshot.projectId,
        expectedDraftRevisionId: snapshot.draftRevisionId,
        expectedPublicationVersion: snapshot.publicationVersion,
      },
    }),
  });
  assert.equal(body.project?.id, project.id, 'Unexpected published project');
  return body.project;
}

function fixturePublication(project) {
  const settings = project?.settings;
  assert.ok(
    project?.id &&
      project.relativePath === fixtureName &&
      settings?.status === 'published' &&
      settings.endpointName === fixtureEndpoint &&
      settings.publishedEndpointName === fixtureEndpoint &&
      settings.publicationVersion,
    'Missing or unpublished staging fixture',
  );
  return { id: project.id, version: settings.publicationVersion };
}

// Poll only reads. The deadline also bounds in-flight requests.
export async function pollRead(timeoutMs, pollMs, read, missing) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const signal = AbortSignal.timeout(Math.max(1, Math.min(30_000, deadline - Date.now())));
    try {
      const result = await read(signal);
      if (result) return result;
    } catch (error) {
      if (!error.transient || Date.now() + pollMs >= deadline) throw error;
    }
    if (Date.now() + pollMs >= deadline) throw Error(missing);
    await sleep(pollMs);
  }
}

const workerReady = '/readyz';
const editorPrompt = '/__rivet_auth/prompt';

// The same response must mean the same thing inside and outside the cluster.
// A login page or an unhealthy JSON snapshot can arrive with HTTP 200.
function isReady(route, response, body) {
  if (response.status !== 200 || response.headers.get('cf-mitigated') === 'challenge') return false;
  const type = response.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase();
  if (route === editorPrompt) return type === 'text/html' && Boolean(body?.trim());
  try {
    return type === 'application/json' && JSON.parse(body)?.ok === true;
  } catch {
    return false;
  }
}

async function requireReady(request, route, signal) {
  const { response, body } = await request(route, { json: false, signal });
  assert.ok(isReady(route, response, body), `Unexpected GET ${route} response (HTTP ${response.status})`);
}

export async function waitForReady(request, timeoutMs, pollMs = 3000) {
  await pollRead(
    timeoutMs,
    pollMs,
    async (signal) => {
      await requireReady(request, workerReady, signal);
      await requireReady(request, editorPrompt, signal);
      return true;
    },
    'Gateway readiness timed out',
  );
}

// The public edge can reject a hosted runner even when the release is healthy.
// Observe both routes without sending the production key or following redirects.
export async function checkPublicRoutes(baseUrl, fetcher = fetch) {
  await Promise.all(
    [workerReady, editorPrompt].map(async (route) => {
      try {
        const response = await fetcher(new URL(route, baseUrl), {
          redirect: 'manual',
          signal: AbortSignal.timeout(5000),
        });
        if (response.status === 200) {
          if (isReady(route, response, await response.text())) return;
        } else await response.body?.cancel();
        const ray = response.headers.get('cf-ray');
        const detail = response.headers.get('cf-mitigated') === 'challenge' ? ' (Cloudflare challenge)' : '';
        const id = ray && /^[a-zA-Z0-9-]+$/.test(ray) ? ` (CF-Ray ${ray})` : '';
        console.warn(`::warning::Unexpected public GET ${route} response: HTTP ${response.status}${detail}${id}`);
      } catch {
        console.warn(`::warning::Public GET ${route} failed or timed out.`);
      }
    }),
  );
}

function verifyTrace(trace, payload) {
  let decoded;
  try {
    decoded = JSON.parse(trace);
  } catch {
    throw Error('Invalid recording JSON');
  }
  assert.ok(decoded?.version === 1, 'Unsupported recording version');
  const events = decoded.recording?.events;
  assert.ok(Array.isArray(events) && events.at(-1)?.type === 'done', 'Incomplete recording');
  // ExecutionRecorder v1 interns long strings. Resolve only the terminal output.
  const output = events.at(-1).data?.results?.output;
  const value = output?.value;
  const result =
    typeof value === 'string' && value.startsWith('$STRING:')
      ? decoded.strings?.[value.slice('$STRING:'.length)]
      : value;
  assert.ok(output?.type === 'string' && result === payload, 'Recording returned the wrong result');
}

async function verifyExecution(request, { path, workflowId, endpoint, timeoutMs, pollMs }) {
  assert.ok(workflowId, 'Missing smoke workflow identity');
  const input = `smoke-${randomUUID()}`;
  const payload = JSON.stringify({ input });
  const { body, response } = await request(path, { method: 'POST', body: payload, retryCapacity: true });
  assert.ok(
    body?.output?.type === 'string' && body.output.value === payload,
    'Published fixture returned the wrong result',
  );
  const correlationId = response.headers.get('x-rivet-correlation-id');
  assert.ok(correlationId, 'Published execution returned no correlation ID');
  const route = `/api/workflows/recordings/workflows/${encodeURIComponent(workflowId)}/runs?pageSize=20`;
  return pollRead(
    timeoutMs,
    pollMs,
    async (signal) => {
      const { body: page } = await request(route, { signal });
      assert.ok(page?.workflowId === workflowId && Array.isArray(page.runs), 'Wrong recording catalog');
      const run = page.runs.find((item) => item.executionIdentity?.correlationId === correlationId);
      if (!run) return;
      assert.ok(
        run.id &&
          run.workflowId === workflowId &&
          run.runKind === 'published' &&
          run.endpointNameAtExecution === endpoint &&
          run.executionIdentity.surface === 'workflow_endpoint' &&
          run.executionIdentity.graphId === fixtureGraphId,
        'Wrong recording identity',
      );
      assert.ok(run.status === 'succeeded', 'Fixture recording did not succeed');
      // Fetch through the control API so a catalog row alone cannot pass the smoke.
      const { body: trace } = await request(`/api/workflows/recordings/${encodeURIComponent(run.id)}/recording`, {
        signal,
        json: false,
      });
      verifyTrace(trace, payload);
      console.log(`Smoke passed: published execution and its recording (${endpoint}, ${correlationId}).`);
      return run.id;
    },
    `Recording for ${endpoint} (${correlationId}) was not persisted within ${timeoutMs}ms`,
  );
}

export async function smoke({
  baseUrl,
  key,
  seed = false,
  publication,
  verifyEcho = false,
  fetcher,
  readinessTimeoutMs,
  recordingTimeoutMs = 60_000,
  pollMs = 1000,
}) {
  if (seed || publication) {
    assert.ok(!seed || (!publication && !verifyEcho), 'Only staging setup may seed the fixture');
    const url = new URL(baseUrl);
    assert.ok(
      url.origin === staging.url || ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname),
      'Fixture publication is restricted to disposable staging or loopback',
    );
  }
  const request = authenticatedClient(baseUrl, key, fetcher);
  if (readinessTimeoutMs) await waitForReady(request, readinessTimeoutMs);
  else await requireReady(request, workerReady);
  await request('/__rivet_auth', { method: 'POST', body: JSON.stringify({ key: key.trim() }) });
  const { body: config } = await request('/api/config');
  assert.ok(config && typeof config === 'object', 'Configuration is unavailable');
  const { body: tree } = await request('/api/workflows/tree');
  assert.ok(Array.isArray(tree.folders) && Array.isArray(tree.projects), 'Workflow library is unavailable');
  console.log('Smoke passed: readiness, sign-in, configuration and library.');
  if (!seed && !publication && !verifyEcho) return;
  const base = config.publishedWorkflowsBasePath;
  assert.ok(typeof base === 'string' && /^\/[a-zA-Z0-9-]+$/.test(base), 'Invalid published workflows base path');
  const verify = (path, workflowId, endpoint = workflowId) =>
    verifyExecution(request, { path: base + path, workflowId, endpoint, timeoutMs: recordingTimeoutMs, pollMs });
  let recordingId;
  if (seed || publication) {
    const project = seed
      ? await seedFixture(request, tree)
      : tree.projects.find((item) => item.relativePath === fixtureName);
    const current = fixturePublication(project);
    if (!seed) assert.deepEqual(current, publication, 'Staging publication changed during upgrade');
    publication = current;
    recordingId = await verify('/' + fixtureEndpoint, current.id, fixtureEndpoint);
  }
  if (verifyEcho) recordingId = await verify('/-/release-echo', echoId);
  return { publication, recordingId };
}

export async function runSmokeCli(args, readinessTimeoutMs) {
  const { values } = parseArgs({
    args,
    options: { 'base-url': { type: 'string' }, seed: { type: 'boolean' }, echo: { type: 'boolean' } },
  });
  await smoke({
    baseUrl: values['base-url'],
    key: process.env.RIVET_SMOKE_KEY,
    seed: values.seed,
    verifyEcho: values.echo,
    readinessTimeoutMs,
  }).catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  await runSmokeCli(process.argv.slice(2));
}
