import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'node:http';
import { once } from 'node:events';
import echo from '../../packages/studio-server-api/src/routes/workflows/release-echo.json' with { type: 'json' };
import {
  authenticatedClient,
  checkEditorDuring,
  checkPublicRoutes,
  fixtureName,
  seedFixture,
  smoke,
  waitForReady,
} from './smoke.mjs';

const { id: echoId, mainGraphId: graphId } = echo.data.metadata;
const healthyProbe = ({ pathname }) =>
  pathname === '/readyz'
    ? Response.json({ ok: true })
    : new Response('login', { headers: { 'content-type': 'text/html; charset=utf-8' } });
const completedTrace = (value) => ({
  version: 1,
  recording: { events: [{ type: 'done', data: { results: { output: { type: 'string', value } } } }] },
});
const published = {
  id: 'stored-workflow',
  relativePath: fixtureName,
  settings: {
    status: 'published',
    endpointName: 'ci-smoke',
    publishedEndpointName: 'ci-smoke',
    publicationVersion: '1',
  },
};
const publication = { id: published.id, version: published.settings.publicationVersion };

async function server(t, handler) {
  const listener = createServer(handler);
  listener.listen(0, '127.0.0.1');
  await once(listener, 'listening');
  t.after(() => {
    listener.closeAllConnections();
    return new Promise((resolve) => listener.close(resolve));
  });
  return `http://127.0.0.1:${listener.address().port}`;
}

test(
  'one interrupted authenticated editor read fails qualification even when Helm finishes successfully',
  { timeout: 5000 },
  async (t) => {
    const interrupted = Promise.withResolvers();
    let reads = 0;
    let finished = false;
    const origin = await server(t, (req, res) => {
      if (req.url === '/__rivet_auth') {
        res.writeHead(204, { 'set-cookie': 'rivet_ui_token=editor' }).end();
        return;
      }
      assert.equal(req.url, '/api/config');
      assert.equal(req.headers.cookie, 'rivet_ui_token=editor');
      if (++reads === 2) {
        res.writeHead(503).end();
        interrupted.resolve();
        return;
      }
      res
        .writeHead(200, { 'content-type': 'application/json' })
        .end(JSON.stringify({ publishedWorkflowsBasePath: '/workflows' }));
    });
    await assert.rejects(
      checkEditorDuring(
        origin,
        'test-key',
        async () => {
          await interrupted.promise;
          finished = true;
        },
        fetch,
        10,
      ),
      /Editor availability.*GET \/api\/config: HTTP 503/,
    );
    assert.ok(finished);
  },
);

test('one authenticated client checks the actual execution recording without replaying it', async (t) => {
  let executions = 0,
    polls = 0;
  let payload;
  const key = 'private-key';
  const baseUrl = await server(t, async (req, res) => {
    assert.equal(req.headers.authorization, `Bearer ${key}`);
    if (!['/readyz', '/__rivet_auth'].includes(req.url)) assert.equal(req.headers.cookie, 'rivet_ui_token=session');
    res.setHeader('content-type', 'application/json');
    if (req.url === '/__rivet_auth') {
      res.setHeader('set-cookie', 'rivet_ui_token=session; Secure; HttpOnly');
      res.writeHead(204);
      return res.end();
    }
    if (req.url === '/readyz') return res.end('{"ok":true}');
    if (req.url === '/api/config') return res.end('{"publishedWorkflowsBasePath":"/workflows"}');
    if (req.url === '/api/workflows/tree') return res.end(JSON.stringify({ folders: [], projects: [published] }));
    if (req.url === '/workflows/ci-smoke') {
      executions++;
      payload = '';
      for await (const part of req) payload += part;
      res.setHeader('x-rivet-correlation-id', 'this-execution');
      return res.end(JSON.stringify({ output: { type: 'string', value: payload } }));
    }
    if (req.url === '/api/workflows/recordings/recording/recording')
      return res.end(JSON.stringify(completedTrace(payload)));
    assert.match(req.url, /^\/api\/workflows\/recordings\/workflows\/stored-workflow\/runs\?/);
    polls++;
    res.end(
      JSON.stringify({
        workflowId: 'stored-workflow',
        runs: [
          {
            id: 'recording',
            workflowId: 'stored-workflow',
            runKind: 'published',
            endpointNameAtExecution: 'ci-smoke',
            status: 'succeeded',
            executionIdentity: {
              surface: 'workflow_endpoint',
              graphId,
              correlationId: polls === 1 ? 'older-execution' : 'this-execution',
            },
          },
        ],
      }),
    );
  });
  assert.deepEqual(await smoke({ baseUrl, key, publication, pollMs: 1 }), { publication, recordingId: 'recording' });
  assert.equal(executions, 1);
  assert.equal(polls, 2);
});

test('a staging upgrade must preserve the original publication without repairs', async () => {
  const baseUrl = 'http://127.0.0.1';
  const key = 'local';
  await assert.rejects(smoke({ baseUrl, key, seed: true, verifyEcho: true }), /Only staging setup/);
  await assert.rejects(smoke({ baseUrl, key, seed: true, publication }), /Only staging setup/);
  for (const projects of [
    [],
    [{ ...published, id: 'replacement' }],
    ...[{ status: 'unpublished' }, { publishedEndpointName: 'other' }, { publicationVersion: '2' }].map((change) => [
      { ...published, settings: { ...published.settings, ...change } },
    ]),
  ]) {
    const calls = [];
    const fetcher = async ({ pathname }) => {
      calls.push(pathname);
      if (pathname === '/readyz') return Response.json({ ok: true });
      if (pathname === '/__rivet_auth')
        return new Response(null, { status: 204, headers: { 'set-cookie': 'rivet_ui_token=session' } });
      if (pathname === '/api/config') return Response.json({ publishedWorkflowsBasePath: '/workflows' });
      return Response.json({ folders: [], projects });
    };
    await assert.rejects(
      smoke({ baseUrl, key, publication, verifyEcho: true, fetcher }),
      /staging (fixture|publication)/i,
    );
    assert.deepEqual(calls, ['/readyz', '/__rivet_auth', '/api/config', '/api/workflows/tree']);
  }
});

test('the default recovery check signs in and reads the library without executing or writing a project', async (t) => {
  const requests = [];
  const baseUrl = await server(t, (req, res) => {
    requests.push(req.method + ' ' + req.url);
    res.setHeader('content-type', 'application/json');
    if (req.url === '/__rivet_auth') {
      res.setHeader('set-cookie', 'rivet_ui_token=production; Secure; HttpOnly');
      res.writeHead(204);
      return res.end();
    }
    res.end(req.url === '/api/workflows/tree' ? '{"folders":[],"projects":[]}' : '{"ok":true}');
  });
  await smoke({ baseUrl, key: 'test' });
  assert.deepEqual(requests, ['GET /readyz', 'POST /__rivet_auth', 'GET /api/config', 'GET /api/workflows/tree']);
});

test('production calls only the system echo and never replays an uncertain execution', async (t) => {
  const baseUrl = 'https://production.example';
  const key = 'private-key';
  await assert.rejects(smoke({ baseUrl, key, seed: true }), /restricted to disposable staging/);
  for (const [scenario, error] of [
    ['temporary catalog failure', null],
    ['capacity freed', null],
    ['still full', /HTTP 429/],
    ['generic 429', /HTTP 429/],
    ['excessive delay', /HTTP 429/],
    ['gateway failure', /HTTP 503/],
    ['lost response', /network failure/],
    ['wrong output', /wrong result/],
    ['wrong output type', /wrong result/],
    ['missing correlation', /no correlation/],
    ['missing recording', /not persisted/],
    ['different graph', /Wrong recording identity/],
    ['failed execution', /did not succeed/],
    ['unfinished trace', /Incomplete recording/],
    ['wrong trace', /Recording returned the wrong result/],
    ['invalid trace version', /Unsupported recording version/],
    ['wrong recorded type', /Recording returned the wrong result/],
    ['dangling string reference', /Recording returned the wrong result/],
    ['error after done', /Incomplete recording/],
  ]) {
    await t.test(scenario, async () => {
      const writes = [];
      let polls = 0;
      const attempts = [];
      const fetcher = async (url, options) => {
        const path = url.pathname;
        if (options.method) writes.push(options.method + ' ' + path);
        if (path === '/readyz') return Response.json({ ok: true });
        if (path === '/__rivet_auth')
          return new Response(null, { status: 204, headers: { 'set-cookie': 'rivet_ui_token=session' } });
        if (path === '/api/config') return Response.json({ publishedWorkflowsBasePath: '/custom' });
        if (path === '/api/workflows/tree')
          return Response.json({ folders: [], projects: [{ id: 'customer', relativePath: fixtureName }] });
        if (path === '/custom/-/release-echo') {
          if (scenario === 'lost response') throw Error(key);
          attempts.push(options.body);
          if (scenario === 'gateway failure') return new Response(null, { status: 503 });
          if (
            ['capacity freed', 'still full', 'generic 429', 'excessive delay'].includes(scenario) &&
            (scenario !== 'capacity freed' || attempts.length === 1)
          ) {
            const error = { name: 'PublishedExecutionAdmissionError', code: 'execution_capacity_exceeded' };
            if (scenario === 'generic 429') error.code = 'rate_limited';
            return Response.json(
              { error },
              { status: 429, headers: { 'Retry-After': scenario === 'excessive delay' ? '60' : '1' } },
            );
          }
          return Response.json(
            {
              output: {
                type: scenario === 'wrong output type' ? 'number' : 'string',
                value: scenario === 'wrong output' ? key : options.body,
              },
            },
            { headers: scenario === 'missing correlation' ? {} : { 'x-rivet-correlation-id': 'current' } },
          );
        }
        if (path === `/api/workflows/recordings/workflows/${echoId}/runs`) {
          if (++polls === 1 && scenario === 'temporary catalog failure') return new Response(null, { status: 503 });
          const run = {
            id: 'matching',
            workflowId: echoId,
            runKind: 'published',
            endpointNameAtExecution: echoId,
            status: scenario === 'failed execution' ? 'failed' : 'succeeded',
            executionIdentity: {
              surface: 'workflow_endpoint',
              graphId: scenario === 'different graph' ? 'other' : graphId,
              correlationId: 'current',
            },
          };
          return Response.json({ workflowId: echoId, runs: scenario === 'missing recording' ? [] : [run] });
        }
        if (path === '/api/workflows/recordings/matching/recording') {
          const trace = completedTrace('$STRING:42');
          trace.strings = { 42: attempts[0] };
          const events = trace.recording.events;
          if (scenario === 'unfinished trace') events.pop();
          if (scenario === 'invalid trace version') trace.version = 999;
          if (scenario === 'wrong trace') events[0].data.results.output.value = 'previous';
          if (scenario === 'wrong recorded type') events[0].data.results.output.type = 'number';
          if (scenario === 'dangling string reference') events[0].data.results.output.value = '$STRING:43';
          if (scenario === 'error after done') events.push({ type: 'error' });
          return Response.json(trace);
        }
        return new Response(null, { status: 403 });
      };
      const check = smoke({
        baseUrl,
        key,
        verifyEcho: true,
        fetcher,
        pollMs: 1,
        recordingTimeoutMs: scenario === 'missing recording' ? 1 : 1000,
      });
      if (error)
        await assert.rejects(check, (failure) => error.test(failure.message) && !failure.message.includes(key));
      else {
        assert.equal((await check).recordingId, 'matching');
        assert.equal(polls, scenario === 'temporary catalog failure' ? 2 : 1);
      }
      const expected = ['POST /__rivet_auth', 'POST /custom/-/release-echo'];
      if (scenario === 'capacity freed' || scenario === 'still full') {
        expected.push('POST /custom/-/release-echo');
        assert.equal(attempts[1], attempts[0]);
      }
      assert.deepEqual(writes, expected);
    });
  }
});

test('an authentication failure reports path, HTTP status and content type without secrets', async (t) => {
  const baseUrl = await server(t, (req, res) => {
    res.writeHead(401, { 'content-type': 'text/html' });
    res.end('private response');
  });
  await assert.rejects(() => authenticatedClient(baseUrl, 'secret')('/api/config'), {
    message: 'GET /api/config: HTTP 401, content-type text/html',
  });
});

test('a login redirect or HTML API response cannot pass smoke', async (t) => {
  const baseUrl = await server(t, (req, res) => {
    res.setHeader('content-type', 'text/html');
    res.end('<form>Login</form>');
  });
  await assert.rejects(
    () => authenticatedClient(baseUrl, 'secret')('/api/workflows/tree'),
    /HTTP 200, content-type text\/html/,
  );
  await assert.rejects(() => authenticatedClient(baseUrl, 'secret')('//another-origin.test'), /same-origin path/);
});

test('fixture seeding resumes an unpublished server-assigned project without uploading it twice', async () => {
  const project = { ...published, settings: { status: 'unpublished' } };
  const calls = [];
  const request = async (route) => {
    calls.push(route);
    if (route.endsWith('/download')) return { body: 'mainGraphId: ' + graphId };
    if (route.includes('/web-apps?'))
      return { body: { projectId: project.id, draftRevisionId: 'draft', publicationVersion: '0' } };
    if (route.endsWith('/publish')) return { body: { project: published } };
    throw Error(`Unexpected ${route}`);
  };
  assert.equal(await seedFixture(request, { projects: [project] }), published);
  assert.ok(calls.some((route) => route.endsWith('/publish')));
  assert.ok(!calls.some((route) => route.endsWith('/upload')));
});

test('an invalid HTTP 200 blocks the product smoke but only warns on the public edge', async (t) => {
  const origin = 'https://example.test';
  const warnings = t.mock.method(console, 'warn', () => {});
  await checkPublicRoutes(origin, healthyProbe);
  assert.equal(warnings.mock.callCount(), 0);
  for (const [route, badResponse] of [
    ['/readyz', () => Response.json({ ok: false })],
    ['/readyz', () => new Response('private data', { headers: { 'content-type': 'application/json' } })],
    ['/__rivet_auth/prompt', () => Response.json({ ok: true })],
  ]) {
    const fetcher = (url) => (url.pathname === route ? badResponse() : healthyProbe(url));
    await assert.rejects(waitForReady(authenticatedClient(origin, 'secret', fetcher), 1000), /Unexpected GET/);
    await checkPublicRoutes(origin, fetcher);
    assert.match(warnings.mock.calls.at(-1).arguments[0], new RegExp('::warning::.*' + route + '.*HTTP 200$'));
  }
  assert.equal(warnings.mock.callCount(), 3);
});

test('gateway readiness retries transient reads but authentication stops immediately', async () => {
  const calls = [];
  const request = authenticatedClient('https://example.test', 'secret', async (url) => {
    calls.push(url.pathname);
    if (calls.length === 1) throw new Error('network unavailable');
    if (calls.length === 2) return new Response('', { status: 500, headers: { 'content-type': 'text/plain' } });
    return calls.length === 4 ? new Response('', { status: 503 }) : healthyProbe(url);
  });
  await waitForReady(request, 5000, 1);
  assert.deepEqual(calls, ['/readyz', '/readyz', '/readyz', '/__rivet_auth/prompt', '/readyz', '/__rivet_auth/prompt']);
  for (const status of [401, 403, 500]) {
    let count = 0;
    const fatal = authenticatedClient('https://example.test', 'secret', async () => {
      count++;
      return new Response('{}', { status, headers: { 'content-type': 'application/json' } });
    });
    await assert.rejects(() => waitForReady(fatal, 5000, 1), new RegExp('HTTP ' + status));
    assert.equal(count, 1);
  }
  const unavailable = authenticatedClient(
    'https://example.test',
    'secret',
    async () => new Response('', { status: 503 }),
  );
  await assert.rejects(() => waitForReady(unavailable, 1, 50), /HTTP 503/);
  const methods = [];
  await assert.rejects(
    () =>
      smoke({
        baseUrl: 'https://example.test',
        key: 'secret',
        readinessTimeoutMs: 5000,
        fetcher: async (url, { method }) => {
          methods.push(method ?? 'GET');
          return method === 'POST' ? new Response('', { status: 503 }) : healthyProbe(url);
        },
      }),
    /POST .*HTTP 503/,
  );
  assert.deepEqual(methods, ['GET', 'GET', 'POST']);
});
