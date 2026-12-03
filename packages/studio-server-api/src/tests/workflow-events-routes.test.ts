import assert from 'node:assert/strict';
import { test } from 'node:test';
import express from 'express';
import { createServer } from 'node:http';
import { listenTestServer } from './helpers/http-server-harness.js';
import { createInternalWorkflowEventsRouter, createWorkflowEventsRouter } from '../workflow-events/routes.js';
import { getExpectedExecutorAuthToken, getExpectedProxyAuthToken } from '../auth.js';
import { workflowEventFailure } from '@valerypopoff/rivet2-core';

test('internal event writes require both trusted credentials before parsing and retain caller deadline', async () => {
  const previous = process.env.RIVET_KEY;
  process.env.RIVET_KEY = 'workflow-events-test-key';
  let calls = 0;
  let deadline = 0;
  const app = express();
  app.use(
    '/internal/workflow-events',
    createInternalWorkflowEventsRouter(async (event, remaining) => {
      calls++;
      deadline = remaining;
      return workflowEventFailure(event.operationId, 'test', 'Rejected.');
    }),
  );
  const server = await listenTestServer(createServer(app));
  try {
    const unauthorized: Record<string, string>[] = [
      {},
      { 'x-rivet-proxy-auth': getExpectedProxyAuthToken() },
      { 'x-rivet-executor-auth': getExpectedExecutorAuthToken() },
    ];
    for (const headers of unauthorized) {
      const response = await fetch(`${server.baseUrl}/internal/workflow-events`, {
        method: 'POST',
        headers: { ...headers, 'content-type': 'application/json' },
        body: '{invalid',
      });
      assert.equal(response.status, 403);
    }
    assert.equal(calls, 0);
    const response = await fetch(`${server.baseUrl}/internal/workflow-events`, {
      method: 'POST',
      headers: {
        'x-rivet-proxy-auth': getExpectedProxyAuthToken(),
        'x-rivet-executor-auth': getExpectedExecutorAuthToken(),
        'content-type': 'application/json',
        'x-rivet-event-timeout-ms': '123',
      },
      body: JSON.stringify({ operationId: 'owned' }),
    });
    assert.equal(response.status, 200);
    assert.equal(((await response.json()) as { operationId: string }).operationId, 'owned');
    assert.equal(deadline, 123);
    assert.equal(calls, 1);
  } finally {
    await server.close();
    if (previous === undefined) delete process.env.RIVET_KEY;
    else process.env.RIVET_KEY = previous;
  }
});

test('an unqualified release rejects Combine and discovery without opening event storage', async () => {
  const app = express();
  let storeReads = 0;
  app.use(
    '/api/workflow-events',
    createWorkflowEventsRouter(() => {
      storeReads++;
      throw Error('unexpected event storage');
    }, false),
  );
  const server = await listenTestServer(createServer(app));
  try {
    for (const name of ['query', 'fields']) {
      const r = await fetch(server.baseUrl + '/api/workflow-events/' + name, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ mode: 'combine' }),
      });
      assert.equal(r.status, 400);
    }
    assert.equal(storeReads, 0);
  } finally {
    await server.close();
  }
});
