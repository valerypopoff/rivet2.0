import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

import { getExpectedProxyAuthToken, getExpectedUiSessionToken } from '../auth.js';
import { releaseEchoId, releaseEchoTarget } from '../routes/workflows/release-echo.js';
import { writeWorkflowEndpointAuthSettings } from '../workflow-endpoint-auth-settings.js';
import { apiRoutingEnvKeys, startServer } from './helpers/api-routing.js';
import { createManagedWorkflowSuiteHarness } from './helpers/managed-workflow-suite-harness.js';
import { withScopedEnv } from './helpers/runtime-library-harness.js';
import { runtimeTestRepo } from './helpers/runtime-test-entry.js';

const { smoke } = await import(pathToFileURL(path.join(runtimeTestRepo, 'deploy/studio-server/smoke.mjs')).href);
const env = process.env;
const key = randomUUID();
// A non-default mount proves the release client discovers the published base through /api/config.
const publishedBase = '/smoke-workflows';
process.env = { ...env };
for (const name of apiRoutingEnvKeys) delete process.env[name];
Object.assign(process.env, {
  RIVET_KEY: key,
  RIVET_SERVER_UI_AUTH_MODE: 'key',
  RIVET_PUBLISHED_WORKFLOWS_BASE_PATH: publishedBase,
  RIVET_RECORDINGS_ENABLED: 'true',
  RIVET_RECORDINGS_MAX_TOTAL_BYTES: '0',
});
const fixture = await createManagedWorkflowSuiteHarness();
test.before(async () => {
  // Never run an edited fixture containing code, external calls or dependencies.
  const target = await releaseEchoTarget.load();
  assert.ok(target);
  const { graphs, plugins, references } = target.project;
  assert.deepEqual(
    Object.values(graphs)
      .flatMap((graph) => graph.nodes.map((node) => node.type))
      .sort(),
    ['graphInput', 'graphOutput'],
  );
  assert.equal(plugins?.length ?? 0, 0);
  assert.equal(references?.length ?? 0, 0);
  await fixture.initialize();
});
test.after(async () => {
  try {
    await fixture.cleanupWorkflowSuite();
  } finally {
    process.env = env;
  }
});

test('the release endpoint requires a key, a synthetic input and isolated retention', async (t) => {
  await writeWorkflowEndpointAuthSettings({ requireBearerAuth: false });
  const worker = await startServer('execution');
  t.after(worker.close);
  const probe = async (body: unknown, token: string = key) => {
    const response = await fetch(worker.baseUrl + publishedBase + '/-/release-echo', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(5000),
    });
    await response.arrayBuffer();
    return response.status;
  };
  const payload = { input: 'smoke-' + randomUUID() };
  assert.equal(await probe(payload, 'wrong-key'), 401);
  assert.equal(await probe({ input: 'caller data' }), 400);
  assert.equal(await probe({ ...payload, endpoint: 'other' }), 400);
  assert.equal(await probe({ input: 'x'.repeat(128) }), 413);
  for (const [name, value] of [
    ['RIVET_RECORDINGS_MAX_TOTAL_BYTES', '4096'],
    ['RIVET_RECORDINGS_ENABLED', 'false'],
  ] as const) {
    const status = await withScopedEnv([name], { [name]: value }, () => probe(payload));
    assert.equal(status, 409, name);
  }
});

test('staging and production smoke execute and read back their own recordings', async (t) => {
  await writeWorkflowEndpointAuthSettings({ requireBearerAuth: true });
  const control = await startServer('control');
  t.after(control.close);
  const worker = await startServer('execution');
  t.after(worker.close);
  const proxyToken = getExpectedProxyAuthToken();
  const options = {
    baseUrl: worker.baseUrl,
    key,
    readinessTimeoutMs: 15_000,
    pollMs: 100,
    // Mimic only the gateway's routing and trusted header. Both APIs and stores are real.
    fetcher(url: URL, init: RequestInit) {
      url.pathname = url.pathname.replace(/^\/__rivet_auth(?=\/|$)/, '/ui-auth');
      if (url.pathname.startsWith('/ui-auth') || url.pathname.startsWith('/api/')) url.port = String(control.port);
      return fetch(url, { ...init, headers: { ...init.headers, 'x-rivet-proxy-auth': proxyToken } });
    },
  };
  // The predecessor seeds staging. The candidate must reuse its publication and pass both probes.
  const { publication } = await smoke({ ...options, seed: true });
  const published = await fixture.storage.getWorkflowTree();
  assert.equal(published.projects.length, 1);
  assert.deepEqual(publication, {
    id: published.projects[0]!.id,
    version: published.projects[0]!.settings.publicationVersion,
  });
  const { recordingId: staged } = await smoke({ ...options, publication, verifyEcho: true });
  const { recordingId: recording } = await smoke({ ...options, verifyEcho: true });
  assert.deepEqual(await fixture.storage.getWorkflowTree(), published);

  const recordingIds = async (workflowId: string) => {
    const page = await fixture.storage.listWorkflowRecordingRunsPage({ workflowId, page: 1, pageSize: 10 });
    return page.runs.map((run) => run.id).sort();
  };
  assert.equal((await recordingIds(published.projects[0]!.id)).length, 2);
  assert.deepEqual(await recordingIds(releaseEchoId), [staged, recording].sort());
  const trace = await fixture.storage.readWorkflowRecordingArtifact(recording, 'recording');
  assert.ok(![key, proxyToken, getExpectedUiSessionToken()].some((secret) => trace.includes(secret)));
  assert.ok(fixture.rivetNode.ExecutionRecorder.deserializeFromString(trace).events.length > 0);
});
