import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Worker } from 'node:worker_threads';
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { runtimeTestEntry } from './helpers/runtime-test-entry.js';
import { serializeProject, type Project, type ProjectId } from '@valerypopoff/rivet2-node';
import { ReferenceInspectionTimeout, ReferenceInspector } from '../routes/workflows/reference-inspector.js';
import { REFERENCE_RECOVERY_LIMITS as limits } from '../routes/workflows/reference-recovery-limits.js';
import { prepareManagedTextArtifact } from '../routes/workflows/managed/artifact-descriptor.js';
import { createDeferred } from './helpers/managed-backend-harness.js';

function inspectionWorker(passId: string) {
  return new Worker(
    `const {parentPort, workerData: passId} = require('node:worker_threads');
      parentPort.postMessage({kind: 'ready', passId, heapBytes: 128 * 1024 * 1024});
      parentPort.on('message', ({kind, revisionId}) => {
        if (kind === 'stop') return parentPort.close();
        if (kind === 'init') return parentPort.postMessage({kind: 'initialized', passId});
        parentPort.postMessage({kind: 'inspecting', passId, revisionId});
        if (revisionId === 'blocked') Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
        parentPort.postMessage({kind: 'result', passId, revisionId});
      });`,
    { eval: true, workerData: passId },
  );
}

test('queued worker replies cannot restart an expired deadline', async (t) => {
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  const delays = { initialized: limits.startupMs / 2, inspecting: limits.readMs, result: limits.inspectMs };
  for (const [late, delay] of Object.entries(delays)) {
    const passId = randomUUID();
    const worker = inspectionWorker(passId);
    // Advance the clock before the inspector receives the queued message,
    // without sleeping or letting a real timer fire.
    worker.on('message', ({ kind }) => {
      if (kind === 'ready') now += limits.startupMs / 2;
      if (kind === late) now += delay;
    });
    const inspector = new ReferenceInspector(passId, worker);
    const signal = new AbortController().signal;
    try {
      const starting = inspector.initialize({} as never, signal);
      if (late === 'initialized') await assert.rejects(starting, ReferenceInspectionTimeout);
      else {
        await starting;
        await assert.rejects(
          inspector.inspect({ projectId: 'source', revisionId: 'late', key: 'unused' }, signal),
          ReferenceInspectionTimeout,
        );
      }
      assert.equal(worker.threadId, -1);
    } finally {
      await inspector.dispose();
    }
  }
});

test(
  'real source and compiled readers verify encodings/identity and abort the owned download',
  { timeout: 30_000 },
  async () => {
    const project: Project = { metadata: { id: 'source' as ProjectId, title: 'Source', description: '' }, graphs: {} };
    const artifacts = await Promise.all(
      (['identity', 'gzip', 'br'] as const).map((encoding) =>
        prepareManagedTextArtifact('project', serializeProject(project) as string, encoding),
      ),
    );
    let requests = 0;
    let stall = false;
    const started = createDeferred<void>();
    const closed = createDeferred<void>();
    const server = createServer((req, res) => {
      requests++;
      if (stall) {
        res.once('close', () => closed.resolve());
        res.writeHead(200);
        res.write('x');
        started.resolve();
        return;
      }
      const artifact = artifacts.find((a) => req.url?.includes(a.descriptor.hash))!;
      res.end(artifact.bytes);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const config = {
      objectStorageBucket: 'bucket',
      objectStorageRegion: 'us-east-1',
      objectStoragePrefix: '',
      objectStorageForcePathStyle: true,
      objectStorageEndpoint: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
      objectStorageAccessKeyId: 'fixture',
      objectStorageSecretAccessKey: 'fixture-secret',
    };
    try {
      const constructors = [
        ReferenceInspector,
        (await import(pathToFileURL(runtimeTestEntry('routes/workflows/reference-inspector.js', 'prebuilt')[0]!).href))
          .ReferenceInspector as typeof ReferenceInspector,
      ];
      for (const Owner of constructors) {
        const inspector = new Owner(randomUUID());
        try {
          const signal = new AbortController().signal;
          await inspector.initialize(config, signal);
          for (const artifact of artifacts) {
            const result = await inspector.inspect(
              { projectId: 'source', revisionId: randomUUID(), key: artifact.descriptor.key },
              signal,
            );
            assert.equal(result.value.complete, true);
            assert.deepEqual(result.value.targets, []);
            assert.equal(result.storedBytes, artifact.descriptor.storedBytes);
            assert.equal(result.decodedBytes, artifact.descriptor.decodedBytes);
          }
          const mismatch = await inspector.inspect(
            { projectId: 'replacement', revisionId: randomUUID(), key: artifacts[0]!.descriptor.key },
            signal,
          );
          assert.equal(mismatch.value.issues[0]!.code, 'identity-mismatch');
          assert.equal(mismatch.value.canonical, null);
        } finally {
          await inspector.dispose();
        }
      }
      const inspector = new ReferenceInspector(randomUUID());
      const controller = new AbortController();
      try {
        await inspector.initialize(config, controller.signal);
        stall = true;
        const reading = assert.rejects(
          inspector.inspect(
            { projectId: 'source', revisionId: 'stalled', key: artifacts[0]!.descriptor.key },
            controller.signal,
          ),
        );
        await started.promise;
        controller.abort();
        await reading;
        await closed.promise;
        assert.equal(requests, 9);
      } finally {
        await inspector.dispose();
      }
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  },
);

test(
  'parent terminates a blocked parser at its existing CPU bound; heap overrides fail before credentials/read',
  { timeout: 10_000 },
  async () => {
    const passId = randomUUID();
    const worker = inspectionWorker(passId);
    const inspector = new ReferenceInspector(passId, worker);
    try {
      const signal = new AbortController().signal;
      await inspector.initialize({} as never, signal);
      let responsive = false;
      const timer = setTimeout(() => {
        responsive = true;
      }, 20);
      await assert.rejects(
        inspector.inspect({ projectId: 'source', revisionId: 'blocked', key: 'unused' }, signal),
        ReferenceInspectionTimeout,
      );
      clearTimeout(timer);
      assert.equal(responsive, true);
      assert.equal(worker.threadId, -1, 'Inspection rejects only after the worker exits');
    } finally {
      await inspector.dispose();
    }
    const oversized = new ReferenceInspector(
      'heap',
      new Worker(
        `const {parentPort}=require('node:worker_threads');
    parentPort.postMessage({kind:'ready',passId:'heap',heapBytes:1024*1024*1024});
    parentPort.on('message',()=>{throw Error('Credentials must never be delivered')});`,
        { eval: true },
      ),
    );
    await assert.rejects(oversized.initialize({} as never, new AbortController().signal), /memory limit/);
    await oversized.dispose();
  },
);
