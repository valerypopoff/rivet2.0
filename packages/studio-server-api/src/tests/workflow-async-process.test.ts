import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { Client } from 'pg';
import { createDeferred } from './helpers/managed-backend-harness.js';
import { startManagedHistoryStorage } from './helpers/managed-history-storage.js';
import { startAsyncWorkflowProcess, withAsyncDeadline } from './helpers/workflow-async-process.js';
import { listenTestServer } from './helpers/http-server-harness.js';
import { EXECUTION_WORKER_WAIT_MS } from '../hosted-execution/supervisor.js';

// Share only the disposable services. Every child gets an empty database,
// its own bucket and a fresh root, including tests that kill the child.
let services: ReturnType<typeof startManagedHistoryStorage> | undefined;
let databaseNumber = 0;
const activeDatabases = new Set<string>();
test.after(async () => {
  assert.equal(activeDatabases.size, 0, 'Retaining storage because child exit is unconfirmed');
  await (await services)?.close();
});

async function startStorage() {
  const storage = await (services ??= startManagedHistoryStorage());
  const database = `async_process_${++databaseNumber}`;
  const admin = new Client({ connectionString: storage.databaseUrl, connectionTimeoutMillis: 1000 });
  try {
    await admin.connect();
    await admin.query(`CREATE DATABASE ${database}`);
  } finally {
    await admin.end();
  }
  activeDatabases.add(database);
  return {
    ...storage,
    databaseUrl: new URL('/' + database, storage.databaseUrl).href,
    async close() {
      activeDatabases.delete(database);
    },
  };
}

async function startApi(t: TestContext, options: Parameters<typeof startAsyncWorkflowProcess>[0]) {
  const api = await startAsyncWorkflowProcess({ ...options, signal: t.signal }, { startStorage });
  t.after(() => api.close());
  return api;
}

async function holdTail(t: TestContext) {
  const started = createDeferred<void>();
  const release = createDeferred<string>();
  const server = await listenTestServer(
    http.createServer((_req, res) => {
      started.resolve();
      void release.promise.then((text) => res.end(text));
    }),
  );
  t.after(async () => {
    release.resolve('cleanup');
    await server.close();
  });
  return { baseUrl: server.baseUrl, started: started.promise, release: release.resolve };
}

test('workflow fixture exits when its owner disconnects before readiness', { timeout: 60_000 }, async () => {
  const temporaryDirectory = await fs.realpath(os.tmpdir());
  const prefix = `rivet-async-owner-${process.pid}-`;
  const root = await fs.mkdtemp(path.join(temporaryDirectory, prefix));
  const preload = path.join(root, 'disconnect.mjs');
  const previousOptions = process.env.NODE_OPTIONS;
  try {
    await fs.writeFile(preload, 'if (process.connected) process.disconnect();\n');
    process.env.NODE_OPTIONS = `${previousOptions ?? ''} --import=${pathToFileURL(preload).href}`;
    // No storage exists yet. A disconnected child must exit before configuration.
    await assert.rejects(startAsyncWorkflowProcess({ apiProfile: 'execution', storage: {} }), {
      message: /API exited during startup/,
      exitCode: 0,
      signalCode: null,
    });
  } finally {
    if (previousOptions === undefined) delete process.env.NODE_OPTIONS;
    else process.env.NODE_OPTIONS = previousOptions;
    assert.equal(path.dirname(root), temporaryDirectory);
    assert.ok(path.basename(root).startsWith(prefix));
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test(
  'owning IPC disconnect settles a held reply and rejects closed-channel commands',
  { timeout: 60_000 },
  async (t) => {
    const api = await startApi(t, { apiProfile: 'execution' });
    const pending = assert.rejects(api.command('hold-recordings-reply'), /API exited/);
    const settlements = [pending.catch(() => undefined)];
    try {
      assert.equal(await api.command('wait-recordings-reply'), true);
      const disconnected = assert.rejects(api.command('disconnect-parent'), /API exited/);
      settlements.push(disconnected.catch(() => undefined));
      assert.equal(await withAsyncDeadline(api.exited, 'exit after owning IPC disconnect', 5_000), 0, api.logs);
      await disconnected;
      await pending;
      for (let attempt = 0; attempt < 2; attempt++) {
        await assert.rejects(withAsyncDeadline(api.command('snapshot'), 'closed IPC rejection'), {
          code: 'ERR_IPC_CHANNEL_CLOSED',
        });
      }
    } finally {
      await api.close();
      await Promise.all(settlements);
    }
  },
);

test(
  'live UI policy changes preserve a real accepted endpoint tail and recording without restarting the server',
  { timeout: 60_000 },
  async (t) => {
    const tail = await holdTail(t);
    const api = await startApi(t, { liveExecutionPolicy: true, maxActiveRuns: 2 });
    const url = `${api.baseUrl}/api/app-settings/published-execution`;
    const headers = {
      'x-rivet-proxy-auth': createHash('sha256').update('async-fixture-key:proxy-auth').digest('hex'),
    };
    const save = async (value: number) => {
      const current = await fetch(url, { headers });
      assert.equal(current.status, 200);
      const result = await fetch(url, {
        method: 'PATCH',
        headers: { ...headers, 'content-type': 'application/json', 'if-match': current.headers.get('etag')! },
        body: JSON.stringify({ maxActiveRunsPerPod: value }),
      });
      assert.equal(result.status, 200, await result.clone().text());
    };
    const run = () =>
      fetch(`${api.baseUrl}/workflows/async-acceptance`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(tail.baseUrl),
        // A resized pool may prepare a cold worker within the existing runtime budget.
        signal: AbortSignal.timeout(EXECUTION_WORKER_WAIT_MS),
      });
    assert.equal((await run()).status, 200);
    await withAsyncDeadline(tail.started, 'accepted tail');
    await save(1);
    assert.equal((await api.command<{ activeRuns: number }>('execution-admission')).activeRuns, 1);
    assert.equal((await run()).status, 429);
    tail.release('complete');
    const deadline = Date.now() + 5000;
    while ((await api.command<{ activeRuns: number }>('execution-admission')).activeRuns > 0) {
      if (Date.now() > deadline) assert.fail('Accepted work did not finish');
      await delay(10);
    }
    await save(2);
    assert.equal((await run()).status, 200);
    await api.command('shutdown');
    assert.equal(await withAsyncDeadline(api.exited, 'same process shutdown', 15_000), 0, api.logs);
    const recordings = await api.persistedMetadata();
    assert.equal(recordings.length, 2);
    assert.ok(recordings.every((r) => r.status === 'succeeded'));
  },
);

test('foreground execution failure preserves the HTTP error and failed recording', { timeout: 60_000 }, async (t) => {
  const api = await startApi(t, { apiProfile: 'execution', failure: 'foreground' });
  const response = await fetch(`${api.baseUrl}/workflows/async-acceptance`, {
    method: 'POST',
    signal: AbortSignal.timeout(5_000),
  });
  assert.equal(response.status, 500);
  assert.match(await response.text(), /failed to process due to errors in nodes/);
  await api.command('shutdown');
  assert.equal(await withAsyncDeadline(api.exited, 'server exit', 15_000), 0, api.logs);
  const metadata = await api.persistedMetadata();
  assert.equal(metadata.length, 1);
  assert.equal(metadata[0].status, 'failed');
});

for (const disconnect of [false, true]) {
  test(
    `response-writing failure ${disconnect ? 'with client disconnect' : 'before headers'} retains the async lifecycle`,
    { timeout: 60_000 },
    async (t) => {
      const tail = await holdTail(t);
      const api = await startApi(t, { apiProfile: 'execution', failure: 'serialization' });
      const abort = new AbortController();
      let replied = false;
      const responsePromise = fetch(`${api.baseUrl}/workflows/async-acceptance`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(tail.baseUrl),
        signal: abort.signal,
      }).then(async (res) => {
        replied = true;
        return { status: res.status, text: await res.text() };
      });
      // Observe rejection immediately; a disconnected client's request is expected to reject.
      const observed = responsePromise.catch(() => null);
      try {
        await withAsyncDeadline(tail.started, 'async request');
        assert.equal(replied, false);
        if (disconnect) {
          abort.abort();
          assert.equal(await observed, null);
        }
        assert.equal((await api.command<{ active: number }>('snapshot')).active, 1);
        assert.equal((await api.command<{ runs: unknown[] }>('recordings')).runs.length, 0);
        tail.release('work survives response error');
        if (!disconnect) {
          const response = await responsePromise;
          assert.equal(response.status, 500);
          assert.match(response.text, /response fixture failure/);
        }
        await api.command('shutdown');
        assert.equal(await withAsyncDeadline(api.exited, 'server exit', 15_000), 0, api.logs);
        const metadata = await api.persistedMetadata();
        assert.equal(metadata.length, 1);
        assert.equal(metadata[0].status, 'succeeded', 'transport errors must not misclassify graph execution');
        assert.equal(api.logs.includes('ERR_HTTP_HEADERS_SENT'), false, api.logs);
      } finally {
        abort.abort();
        await observed;
      }
    },
  );
}

for (const finishWithinGrace of [true, false]) {
  test(
    `actual server shutdown ${finishWithinGrace ? 'drains' : 'aborts'} responded async work and persists its recording`,
    { timeout: 60_000 },
    async (t) => {
      const tail = await holdTail(t);
      const api = await startApi(t, { apiProfile: 'execution', graceSeconds: 1 });
      const response = await fetch(`${api.baseUrl}/workflows/async-acceptance`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(tail.baseUrl),
        signal: AbortSignal.timeout(5_000),
      });
      assert.equal(response.status, 200, await response.clone().text());
      assert.equal(await response.json(), tail.baseUrl);
      await withAsyncDeadline(tail.started, 'async request');
      assert.equal((await api.command<{ active: number }>('snapshot')).active, 1);
      await api.command('shutdown');
      if (finishWithinGrace) tail.release('completed before shutdown');
      assert.equal(await withAsyncDeadline(api.exited, 'server exit', 15_000), 0, api.logs);
      assert.equal(api.logs.includes('exceeded the shutdown grace period; aborting 1'), !finishWithinGrace, api.logs);
      const metadata = await api.persistedMetadata();
      assert.equal(metadata.length, 1, 'shutdown must flush one complete recording before exit');
      assert.equal(metadata[0].status, finishWithinGrace ? 'succeeded' : 'failed');
    },
  );
}

test(
  'concurrent accepted HTTP requests retain independent results, ownership and recordings',
  { timeout: 60_000 },
  async (t) => {
    const pending = new Map<string, http.ServerResponse>();
    const tail = await listenTestServer(
      http.createServer((req, res) => {
        pending.set(req.url!, res);
      }),
    );
    t.after(() => tail.close());
    const api = await startApi(t, { apiProfile: 'execution' });
    const values = ['/one', '/two'].map((suffix) => `${tail.baseUrl}${suffix}`);
    assert.deepEqual(
      await Promise.all(
        values.map(async (value) => {
          const res = await fetch(`${api.baseUrl}/workflows/async-acceptance`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(value),
            signal: AbortSignal.timeout(EXECUTION_WORKER_WAIT_MS),
          });
          assert.equal(res.status, 200);
          return await res.json();
        }),
      ),
      values,
    );
    const deadline = Date.now() + 5_000;
    while (pending.size !== 2 && Date.now() < deadline) await delay(10);
    assert.equal(pending.size, 2);
    assert.equal((await api.command<{ active: number }>('snapshot')).active, 2);
    const health = await fetch(`${api.baseUrl}/healthz`, { signal: AbortSignal.timeout(5_000) });
    assert.equal(health.status, 200);
    await health.arrayBuffer();

    // Finish in reverse order. Match each new recording to its request even if listing order changes.
    const expected = new Map<string, string>();
    for (const suffix of ['/two', '/one']) {
      pending.get(suffix)!.end(suffix.slice(1));
      const count = expected.size + 1;
      let recordings: { runs: Array<{ id: string }> };
      do {
        recordings = await api.command('recordings');
        if (Date.now() > deadline) assert.fail(`${suffix} recording did not persist`);
        if (recordings.runs.length < count) await delay(10);
      } while (recordings.runs.length < count);
      assert.equal(recordings.runs.length, count);
      const added = recordings.runs.filter((run) => !expected.has(run.id));
      assert.equal(added.length, 1, suffix);
      expected.set(added[0].id, tail.baseUrl + suffix);
      assert.equal((await api.command<{ active: number }>('snapshot')).active, values.length - count);
    }
    const replays =
      await api.command<Array<{ id: string; outputs: { output: { value: string } }; tails: unknown[] }>>('replay');
    assert.equal(replays.length, values.length);
    assert.deepEqual(new Map(replays.map((run) => [run.id, run.outputs.output.value])), expected);
    for (const run of replays) assert.equal(run.tails.length, 1, run.id);
  },
);
