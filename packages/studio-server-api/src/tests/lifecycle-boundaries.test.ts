import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import express from 'express';
import { AcceptedWork, ProcessRetirement } from '../../../studio-server-shared/process-retirement.js';
import { createRequestWorkBarrier } from '../request-work.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { listenTestServer } from './helpers/http-server-harness.js';

function barrier() {
  let release!: () => void;
  const reached = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { reached, release };
}

// An actual HTTP response, the production admission middleware and the
// production retirement owner. The only substitute is the deliberately held
// persistence operation; the separate compiled-process test uses PostgreSQL.
async function observeResponseAndPersistence(retainHandler: boolean) {
  const accepted = barrier(),
    responseAllowed = barrier(),
    persistenceAllowed = barrier(),
    persisted = barrier();
  const work = new AcceptedWork();
  const owner = new ProcessRetirement(
    randomUUID(),
    () => work.beginDrain(),
    () => work.drain(),
  );
  let executions = 0,
    writes = 0;
  const body = 'complete-response:'.repeat(8192);
  const app = express();
  app.use(createRequestWorkBarrier(work));
  const handler = async (_req: express.Request, res: express.Response) => {
    executions++;
    accepted.release();
    await responseAllowed.reached;
    res.end(body);
    await persistenceAllowed.reached;
    writes++;
    persisted.release();
  };
  // The control faithfully removes handler lifetime tracking, as in the old
  // response-close-only implementation. It must expose premature settlement.
  app.get(
    '/run',
    retainHandler
      ? asyncHandler(handler)
      : (req, res) => {
          void handler(req, res);
        },
  );
  const server = await listenTestServer(createServer(app));
  const response = fetch(`${server.baseUrl}/run`, { signal: AbortSignal.timeout(5000) }).then((r) => r.text());
  try {
    await accepted.reached;
    owner.begin(randomUUID(), owner.incarnation);
    assert.equal(owner.snapshot().state, 'draining');
    const rejected = await fetch(`${server.baseUrl}/run`, { signal: AbortSignal.timeout(5000) });
    assert.equal(rejected.status, 503);
    responseAllowed.release();
    assert.equal(await response, body, 'The original caller must receive every byte');
    // Drain completion and response finish callbacks have a deterministic turn
    // to run; this is not a random interruption or a scheduling sleep.
    await new Promise<void>((resolve) => setImmediate(resolve));
    const stateWithPersistenceHeld = owner.snapshot().state;
    assert.equal(writes, 0);
    persistenceAllowed.release();
    await persisted.reached;
    await work.drain();
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(owner.snapshot().state, 'drained');
    assert.equal(executions, 1, 'Rejected successor requests must not replay accepted work');
    assert.equal(writes, 1);
    return stateWithPersistenceHeld;
  } finally {
    responseAllowed.release();
    persistenceAllowed.release();
    await Promise.allSettled([response, persisted.reached]);
    await server.close();
  }
}

test('response completion cannot settle a handler whose persistence is held', { timeout: 10000 }, async () => {
  assert.equal(await observeResponseAndPersistence(true), 'draining');
});

test('the same boundary catches the former response-close-only lifetime control', { timeout: 10000 }, async () => {
  assert.equal(
    await observeResponseAndPersistence(false),
    'drained',
    'The control must reproduce premature settlement',
  );
});
