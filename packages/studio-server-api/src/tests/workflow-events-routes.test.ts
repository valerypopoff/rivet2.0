import assert from 'node:assert/strict';
import { test } from 'node:test';
import express from 'express';
import { createServer } from 'node:http';
import { listenTestServer } from './helpers/http-server-harness.js';
import { createInternalWorkflowEventsRouter, createWorkflowEventsRouter } from '../workflow-events/routes.js';
import { getExpectedExecutorAuthToken, getExpectedProxyAuthToken } from '../auth.js';
import { workflowEventFailure } from '@valerypopoff/rivet2-core';
import type { Pool } from 'pg';
import { WorkflowEventStore } from '../workflow-events/store.js';
import type { CombineQuery } from '../../../studio-server-shared/workflow-events-combine.js';

test('internal event reads and writes require both credentials before parsing, and writes retain the caller deadline', async () => {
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
    for (const path of ['', '/query'])
      for (const headers of unauthorized) {
        const response = await fetch(`${server.baseUrl}/internal/workflow-events${path}`, {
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

test('event reads accept historical and future date filters and return empty matches over HTTP', async () => {
  const statements: unknown[][] = [];
  const pool = {
    connect: async () => ({
      query: async (sql: string, values: unknown[] = []) => {
        statements.push(values);
        return {
          rows: sql.startsWith('WITH k0')
            ? [{ invalid: [0, 0], matches: [] }]
            : sql.startsWith('SELECT COUNT(*)')
              ? [{ count: '0', excluded: '0' }]
              : [],
        };
      },
      release() {},
    }),
  } as unknown as Pool;
  const store = new WorkflowEventStore(pool, pool);
  const app = express();
  app.use(
    '/api/workflow-events',
    createWorkflowEventsRouter(() => store, true),
  );
  app.use(
    (
      error: { status?: number; message: string },
      _req: express.Request,
      res: express.Response,
      _next: express.NextFunction,
    ) => {
      res.status(error.status ?? 500).json({ error: error.message });
    },
  );
  const server = await listenTestServer(createServer(app));
  const combine: Pick<CombineQuery, 'match' | 'sources' | 'columns'> = {
    match: 'run',
    sources: ['a', 'b'].map((id) => ({
      id,
      label: id,
      selector: { kind: 'event', eventName: id },
      required: true,
      pick: 'latest',
      keys: [],
      fields: [],
    })),
    columns: [{ alias: 'a', label: 'Time', field: { kind: 'time' } }],
  };
  const now = Date.now();
  try {
    for (const range of [
      { from: '2000-01-01T00:00:00Z', to: '2000-01-02T00:00:00Z' },
      { from: new Date(now).toISOString(), to: new Date(now + 3 * 86400000).toISOString() },
      { from: '2026-12-01T04:00:00.123456+04:00', to: '2026-12-01T00:00:00.123457Z' },
    ]) {
      for (const [path, body] of [
        ['query', { ...range, mode: 'events' }],
        ['query', { ...range, mode: 'summary', metric: 'count' }],
        ['fields', range],
        ['query', { ...range, mode: 'combine', ...combine }],
        ['fields', { ...range, mode: 'combine', selector: combine.sources[0]!.selector }],
      ] as const) {
        const before = statements.length;
        const response = await fetch(`${server.baseUrl}/api/workflow-events/${path}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        });
        assert.equal(response.status, 200, `${path}: ${JSON.stringify(body)}`);
        const result = (await response.json()) as { rows?: unknown[]; groups?: unknown[]; fields?: unknown[] };
        assert.deepEqual(path === 'fields' ? result.fields : result.rows, []);
        if ('mode' in body && body.mode === 'summary') assert.deepEqual(result.groups, [{ keys: [], count: '0' }]);
        assert.ok(
          statements.slice(before).some((values) => values.includes(range.from) && values.includes(range.to)),
          'The original bounds reach SQL parameters',
        );
      }
    }
  } finally {
    await server.close();
  }
});

test('an unqualified release rejects Combine queries, discovery and dashboard previews before opening storage', async () => {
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
    for (const [name, body] of [
      ['query', { mode: 'combine' }],
      ['fields', { mode: 'combine' }],
      ['dashboard', { type: 'eventChart', saved: { kind: 'combine', id: '00000000-0000-4000-8000-000000000001' } }],
    ] as const) {
      const r = await fetch(server.baseUrl + '/api/workflow-events/' + name, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      assert.equal(r.status, 400, name);
    }
    assert.equal(storeReads, 0);
  } finally {
    await server.close();
  }
});
