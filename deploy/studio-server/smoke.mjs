import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';

export const fixtureName = 'ci-smoke.rivet-project';
export const fixtureEndpoint = 'ci-smoke';
const fixtureGraphId = 'aaf39d28-612a-4a80-ab62-4ee7b7b91ac8';

/** The same credentials and session are used for readiness, UI and execution. */
export function authenticatedClient(baseUrl, key, fetcher = fetch) {
  const origin = new URL(baseUrl);
  assert.ok(['https:', 'http:'].includes(origin.protocol) && !origin.username && !origin.password);
  assert.ok(origin.pathname === '/' && !origin.search && !origin.hash, 'Expected a public origin');
  assert.ok(key?.trim(), 'RIVET_SMOKE_KEY is required');
  let cookie;
  return async (route, { json = true, ...options } = {}) => {
    assert.ok(route.startsWith('/') && !route.startsWith('//'), 'Expected a same-origin path');
    const method = options.method ?? 'GET';
    let response;
    try {
      response = await fetcher(new URL(route, origin), {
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
      await response.body?.cancel();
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
    const text = await response.text();
    if (!json) return { response, body: text };
    assert.match(contentType, /application\/(?:[\w.+-]+\+)?json/i, label);
    try {
      return { response, body: JSON.parse(text) };
    } catch {
      throw Error(`${label}; invalid JSON`);
    }
  };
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
    const contents = await fs.readFile(new URL('./fixtures/ci-smoke.rivet-project', import.meta.url), 'utf8');
    const { body: upload } = await request('/api/workflows/projects/upload', {
      method: 'POST',
      headers: { 'X-Rivet-Namespace-Intent': '1' },
      body: JSON.stringify({
        folderRelativePath: '',
        fileName: fixtureName,
        contents,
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
  await request('/api/workflows/projects/publish', {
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
  return project;
}

// Gateway health can lag behind Helm on installs and upgrades. Never retry authentication,
// publication, or execution, even if a response is lost.
export async function waitForReady(request, timeoutMs, pollMs = 3000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const remaining = deadline - Date.now();
    try {
      // The worker answers /readyz. The read-only prompt goes to the control backend.
      const options = {
        json: false,
        signal: AbortSignal.timeout(Math.max(1, Math.min(30_000, remaining))),
      };
      await request('/readyz', options);
      await request('/__rivet_auth/prompt', options);
      return;
    } catch (error) {
      if (!error.transient || Date.now() + pollMs >= deadline) throw error;
      await sleep(pollMs);
    }
  }
}

export async function smoke({
  baseUrl,
  key,
  seed = false,
  fetcher,
  readinessTimeoutMs,
  recordingTimeoutMs = 60_000,
  pollMs = 1000,
}) {
  const request = authenticatedClient(baseUrl, key, fetcher);
  if (readinessTimeoutMs) await waitForReady(request, readinessTimeoutMs);
  else await request('/readyz', { json: false });
  await request('/__rivet_auth', { method: 'POST', body: JSON.stringify({ key: key.trim() }) });
  const { body: config } = await request('/api/config');
  assert.ok(config && typeof config === 'object', 'Configuration is unavailable');
  const { body: tree } = await request('/api/workflows/tree');
  assert.ok(Array.isArray(tree.folders) && Array.isArray(tree.projects), 'Workflow library is unavailable');
  if (!seed) {
    console.log('Smoke passed: readiness, sign-in, configuration and library.');
    return;
  }
  const fixture = await seedFixture(request, tree);
  assert.ok(fixture?.id, 'Staging fixture has no project identity');
  const input = `smoke-${randomUUID()}`;
  const { body: result, response } = await request(`/workflows/${fixtureEndpoint}`, {
    method: 'POST',
    body: JSON.stringify({ input }),
  });
  assert.equal(result?.output?.value, JSON.stringify({ input }), 'Published fixture returned the wrong result');
  const correlationId = response.headers.get('x-rivet-correlation-id');
  assert.ok(correlationId, 'Published execution returned no correlation ID');
  const route = `/api/workflows/recordings/workflows/${encodeURIComponent(fixture.id)}/runs?page=1&pageSize=100&status=all`;
  const deadline = Date.now() + recordingTimeoutMs;
  do {
    const { body: page } = await request(route);
    assert.equal(page.workflowId, fixture.id, 'Wrong recording catalog');
    assert.ok(Array.isArray(page.runs), 'Recording catalog is unavailable');
    const recording = page.runs.find(
      (run) =>
        run.executionIdentity?.surface === 'workflow_endpoint' && run.executionIdentity.correlationId === correlationId,
    );
    if (recording) {
      assert.equal(recording.status, 'succeeded', 'Fixture recording did not succeed');
      assert.ok(recording.id, 'Fixture recording has no ID');
      console.log('Smoke passed: readiness, sign-in, configuration, library, published execution and its recording.');
      return recording.id;
    }
    await sleep(pollMs);
  } while (Date.now() < deadline);
  throw Error(`GET ${route}: recording for this execution was not persisted within ${recordingTimeoutMs}ms`);
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const { values } = parseArgs({
    options: { 'base-url': { type: 'string' }, seed: { type: 'boolean', default: false } },
  });
  smoke({ baseUrl: values['base-url'], key: process.env.RIVET_SMOKE_KEY, seed: values.seed }).catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
