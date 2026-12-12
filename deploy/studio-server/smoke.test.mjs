import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { authenticatedClient, fixtureName, seedFixture, smoke, waitForReady } from './smoke.mjs';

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

test('one authenticated client checks the actual execution recording without replaying it', async (t) => {
  let executions = 0,
    polls = 0;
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
    if (req.url === '/readyz') return res.end('{}');
    if (req.url === '/api/config') return res.end('{}');
    if (req.url === '/api/workflows/tree')
      return res.end(
        JSON.stringify({
          folders: [],
          projects: [
            {
              id: 'stored-workflow',
              relativePath: fixtureName,
              settings: { endpointName: 'ci-smoke', status: 'published' },
            },
          ],
        }),
      );
    if (req.url === '/api/workflows/projects/download')
      return res.end('mainGraphId: aaf39d28-612a-4a80-ab62-4ee7b7b91ac8');
    if (req.url === '/workflows/ci-smoke') {
      executions++;
      let body = '';
      for await (const part of req) body += part;
      res.setHeader('x-rivet-correlation-id', 'this-execution');
      return res.end(JSON.stringify({ output: { type: 'string', value: body } }));
    }
    assert.match(req.url, /^\/api\/workflows\/recordings\/workflows\/stored-workflow\/runs\?/);
    polls++;
    res.end(
      JSON.stringify({
        workflowId: 'stored-workflow',
        runs: [
          {
            id: 'recording',
            status: 'succeeded',
            executionIdentity: {
              surface: 'workflow_endpoint',
              correlationId: polls === 1 ? 'older-execution' : 'this-execution',
            },
          },
        ],
      }),
    );
  });
  assert.equal(await smoke({ baseUrl, key, seed: true, pollMs: 1 }), 'recording');
  assert.equal(executions, 1);
  assert.equal(polls, 2);
});

test('production smoke signs in and reads an empty library without executing or writing a project', async (t) => {
  const requests = [];
  const baseUrl = await server(t, (req, res) => {
    requests.push(req.method + ' ' + req.url);
    res.setHeader('content-type', 'application/json');
    if (req.url === '/__rivet_auth') {
      res.setHeader('set-cookie', 'rivet_ui_token=production; Secure; HttpOnly');
      res.writeHead(204);
      return res.end();
    }
    res.end(req.url === '/api/workflows/tree' ? '{"folders":[],"projects":[]}' : '{}');
  });
  await smoke({ baseUrl, key: 'test' });
  assert.deepEqual(requests, ['GET /readyz', 'POST /__rivet_auth', 'GET /api/config', 'GET /api/workflows/tree']);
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
  const project = { id: 'server-assigned-id', relativePath: fixtureName, settings: { status: 'unpublished' } };
  const calls = [];
  const request = async (route) => {
    calls.push(route);
    if (route.endsWith('/download')) return { body: 'mainGraphId: aaf39d28-612a-4a80-ab62-4ee7b7b91ac8' };
    if (route.includes('/web-apps?'))
      return { body: { projectId: project.id, draftRevisionId: 'draft', publicationVersion: '0' } };
    if (route.endsWith('/publish')) return { body: {} };
    throw Error(`Unexpected ${route}`);
  };
  assert.equal(await seedFixture(request, { projects: [project] }), project);
  assert.ok(calls.some((route) => route.endsWith('/publish')));
  assert.ok(!calls.some((route) => route.endsWith('/upload')));
});

test('only Gateway readiness waits, authentication failures and ambiguous writes stop immediately', async () => {
  const calls = [];
  const request = authenticatedClient('https://example.test', 'secret', async (url) => {
    calls.push(url.pathname);
    if (calls.length === 1) throw new Error('network unavailable');
    if (calls.length === 2) return new Response('', { status: 500, headers: { 'content-type': 'text/plain' } });
    return new Response('', { status: calls.length === 4 ? 503 : 200 });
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
        fetcher: async (_url, { method }) => {
          methods.push(method ?? 'GET');
          return new Response('', { status: method === 'POST' ? 503 : 200 });
        },
      }),
    /POST .*HTTP 503/,
  );
  assert.deepEqual(methods, ['GET', 'GET', 'POST']);
});
