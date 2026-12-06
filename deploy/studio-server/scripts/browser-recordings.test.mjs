import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { verifyBrowserRecordings } from './qualification/fixture-recordings.mjs';
import { CiRetainedKindGate } from './ci-retained-lifecycle.mjs';

test('browser recording proof waits only for visibility, reads both actual artifacts within the same budget, and rejects bad terminal output', async () => {
  const recordings = [1, 2].map((i) => ({
    status: i === 1 ? 202 : 201,
    body: { projectId: 'project', status: 'succeeded', executionIdentity: { correlationId: `run-${i}` } },
    result: { recordingId: `recording-${i}`, availability: i === 1 ? 'pending' : 'available' },
  }));
  const outputs = [{ result: { type: 'string', value: 'original' } }, { result: { type: 'string', value: 'edited' } }];
  for (const failure of [null, 'output', 'duplicate-terminal', 'error', 'identity']) {
    let pages = 0,
      waits = 0;
    const reads = [];
    const proof = verifyBrowserRecordings(
      {
        async requestWorkflow(base, url, options) {
          assert.equal(base, 'http://fixture');
          assert.equal(options.timeoutMs, 1234);
          assert.equal(options.method, undefined, 'No execution or write may be replayed');
          reads.push(url);
          if (url.includes('/runs?')) {
            pages++;
            return {
              workflowId: 'project',
              hasMore: false,
              totalRuns: 2,
              runs:
                pages === 1
                  ? []
                  : recordings.map((r) => ({
                      workflowId: 'project',
                      status: 'succeeded',
                      executionIdentity: r.body.executionIdentity,
                      id: failure === 'identity' ? 'wrong' : r.result.recordingId,
                      recordingUncompressedBytes: 100,
                      evidence: { availability: pages === 2 ? 'pending' : 'available' },
                    })),
            };
          }
          const index = url.endsWith('recording-1/recording') ? 0 : 1;
          const events = [
            { type: 'done', data: { results: failure === 'output' ? outputs[1 - index] : outputs[index] } },
          ];
          if (failure === 'duplicate-terminal') events.push(events[0]);
          if (failure === 'error') events.push({ type: 'error' });
          return events;
        },
      },
      'http://fixture',
      recordings,
      outputs,
      (events) => JSON.parse(events),
      async (_label, check) => {
        waits++;
        for (let attempt = 0; attempt < 3; attempt++) if (await check(() => 1234)) return;
        assert.fail('The read-back exceeded its bounded attempts');
      },
    );
    if (failure) await assert.rejects(proof);
    else {
      assert.deepEqual(await proof, ['recording-1', 'recording-2']);
      assert.equal(pages, 3);
      assert.equal(reads.length, 5);
    }
    assert.equal(waits, 1, 'Artifact reads must not start a new clock');
  }
});

test('actual gate HTTP parsing and production recording decoding preserve both stored terminal values', async (t) => {
  const compiled = await build({
    entryPoints: [fileURLToPath(new URL('../../../packages/core/src/recording/ExecutionRecorder.ts', import.meta.url))],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    write: false,
  });
  const runtime = { exports: {} };
  new Function('require', 'module', 'exports', compiled.outputFiles[0].text)(
    createRequire(import.meta.url),
    runtime,
    runtime.exports,
  );
  const { ExecutionRecorder } = runtime.exports;
  const outputs = ['original', 'edited'].map((value) => ({
    result: { type: 'string', value },
    cost: { type: 'number', value: 0 },
  }));
  const recordings = outputs.map((_result, index) => ({
    status: 201,
    body: { projectId: 'project', status: 'succeeded', executionIdentity: { correlationId: `run-${index}` } },
    result: { availability: 'available', recordingId: `recording-${index}` },
  }));
  const serialized = outputs.map((results, index) => {
    const recorder = new ExecutionRecorder();
    recorder.recordingId = `recording-${index}`;
    recorder.events.push({ type: 'done', ts: 1, data: { results } });
    return recorder.serialize();
  });
  let artifactReads = 0;
  let visibleRecordings = recordings;
  const server = createServer((req, res) => {
    assert.equal(req.method, 'GET');
    assert.equal(req.headers.authorization, 'Bearer fixture-key');
    if (req.url.includes('/runs?')) {
      res.setHeader('content-type', 'application/json');
      res.end(
        JSON.stringify({
          workflowId: 'project',
          totalRuns: visibleRecordings.length,
          hasMore: false,
          runs: visibleRecordings.map((r) => ({
            workflowId: 'project',
            status: 'succeeded',
            id: r.result.recordingId,
            executionIdentity: r.body.executionIdentity,
            recordingUncompressedBytes: 100,
          })),
        }),
      );
    } else {
      const index = req.url.endsWith('recording-0/recording') ? 0 : 1;
      artifactReads++;
      res.setHeader('content-type', 'text/plain; charset=utf-8');
      res.end(serialized[index]);
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(
    () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(resolve);
      }),
  );
  const base = `http://127.0.0.1:${server.address().port}`;
  const gate = new CiRetainedKindGate({ baseUrl: base }, 'unused-kubectl', 'unused-helm');
  gate.secrets = { rivetKey: 'fixture-key' };
  visibleRecordings = recordings.slice(0, 1);
  assert.deepEqual(
    await verifyBrowserRecordings(
      gate,
      base,
      visibleRecordings,
      outputs.slice(0, 1),
      (text) => ExecutionRecorder.deserializeFromString(text).events,
      async (_label, check) => assert.equal(await check(() => 1000), true),
    ),
    ['recording-0'],
  );
  assert.equal(artifactReads, 1, 'The original stored recording must be fully read before reload');
  visibleRecordings = recordings;
  assert.deepEqual(
    await verifyBrowserRecordings(
      gate,
      base,
      recordings,
      outputs,
      (text) => ExecutionRecorder.deserializeFromString(text).events,
      async (_label, check) => assert.equal(await check(() => 1000), true),
    ),
    ['recording-0', 'recording-1'],
  );
  assert.equal(artifactReads, 3);
});
