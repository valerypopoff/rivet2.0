import assert from 'node:assert/strict';
import test from 'node:test';
import { AsyncLocalStorage } from 'node:async_hooks';
import { once } from 'node:events';
import { MessageChannel } from 'node:worker_threads';
import type { ProjectId, RivetStoredValue, RivetStoredValueStore } from '@valerypopoff/rivet2-node';
import { PrototypePool } from '../scripts/hosted-isolation/pool.js';
import { PrototypeProcess } from '../scripts/hosted-isolation/process-pool.js';
import type { PrototypeDefinition } from '../scripts/hosted-isolation/protocol.js';
import { assemblePrototypeInput } from '../scripts/hosted-isolation/request.js';
import { evaluateLatencyBudget, percentile } from '../scripts/hosted-isolation/latency-budget.js';
import { ParentStoredValues, WorkerStoredValues } from '../scripts/hosted-isolation/stored-values.js';
import { capacityBudgetFailure } from '../scripts/hosted-isolation/capacity-budget.js';
import {
  armQualificationDeadline,
  createQualificationAgent,
  QUALIFICATION_REQUEST_TIMEOUT_MS,
} from '../scripts/hosted-isolation/qualification-http.js';
import { createServer, get } from 'node:http';
import { listenTestServer } from './helpers/http-server-harness.js';
import { readQualificationMemoryMiB } from '../scripts/hosted-isolation/qualification-profile.js';
import { withAsyncDeadline } from './helpers/workflow-async-process.js';

void test('qualification memory profiles require an explicit larger envelope and reject ambiguous values', () => {
  assert.equal(readQualificationMemoryMiB(), 4096);
  assert.equal(readQualificationMemoryMiB('4096'), 4096);
  assert.equal(readQualificationMemoryMiB('8192'), 8192);
  for (const value of ['', '8192Mi', '8192.0', ' 8192', '8193', 'NaN'])
    assert.throws(() => readQualificationMemoryMiB(value), /memory profile/);
});

void test('qualification connections honor peer idle expiry without shortening active requests or disabling reuse', async () => {
  const server = createServer((_request, response) => response.end('ok'));
  const listener = await listenTestServer(server);
  const agent = createQualificationAgent();
  let connections = 0;
  server.on('connection', () => connections++);
  try {
    for (let index = 0; index < 2; index++) {
      const observed = await new Promise<{
        reused: boolean;
        activeTimeout?: number;
        keepAlive: string | string[] | undefined;
      }>((resolve, reject) => {
        const request = get(listener.baseUrl, { agent }, (response) => {
          const value = {
            reused: request.reusedSocket,
            activeTimeout: request.socket?.timeout,
            keepAlive: response.headers['keep-alive'],
          };
          response.resume();
          response.once('end', () => resolve(value));
          response.once('error', reject);
        });
        const clearDeadline = armQualificationDeadline(request);
        request.once('close', clearDeadline);
        request.once('error', reject);
      });
      assert.equal(observed.reused, index > 0);
      assert.equal(observed.activeTimeout, QUALIFICATION_REQUEST_TIMEOUT_MS);
      assert.equal(observed.keepAlive, 'timeout=5');
      const idle = Object.values(agent.freeSockets).flat();
      assert.equal(idle.length, 1);
      assert.equal(idle[0]!.timeout, 4000, 'retire the idle socket before the peer closes it');
    }
    assert.equal(connections, 1);
  } finally {
    agent.destroy();
    await listener.close();
  }
});

void test('qualification deadline bounds a response that keeps delivering chunks', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let writeChunk: ((chunk: string) => void) | undefined;
  const server = createServer((_request, response) => {
    writeChunk = (chunk) => response.write(chunk);
    response.write('first');
  });
  const listener = await listenTestServer(server);
  const agent = createQualificationAgent();
  const request = get(listener.baseUrl, { agent, signal: AbortSignal.timeout(5000) });
  const clearDeadline = armQualificationDeadline(request);
  const failure = once(request, 'error');
  try {
    const [response] = await once(request, 'response');
    const responseFailure = once(response, 'error');
    // Keep the body open and deliver actual network data between clock advances.
    // No wall-clock sleeps or shortened production deadline are needed.
    await once(response, 'data');
    t.mock.timers.tick(QUALIFICATION_REQUEST_TIMEOUT_MS - 1);
    const nextChunk = once(response, 'data');
    writeChunk!('next');
    await nextChunk;
    assert.equal(request.destroyed, false);
    t.mock.timers.tick(1);
    const [error] = await failure;
    assert.match(String(error), /Request timed out after 20 seconds/);
    await responseFailure;
  } finally {
    clearDeadline();
    request.destroy();
    agent.destroy();
    await listener.close();
  }
});

void test('capacity checks preserve peak overruns and reserve headroom only for new workers', () => {
  assert.equal(capacityBudgetFailure({ rss: 80 }, 100, 20), undefined);
  assert.equal(capacityBudgetFailure({ rss: 81 }, 100, 20), 'insufficient-startup-headroom');
  assert.equal(capacityBudgetFailure({ rss: 81 }, 100), undefined);
  assert.equal(capacityBudgetFailure({ rss: 101 }, 100), 'memory-budget-exceeded');
  assert.equal(capacityBudgetFailure({ rss: 20, cgroupCurrent: 101 }, 100), 'memory-budget-exceeded');
  // A last warmup or occupied root may peak over budget before another startup
  // check runs. Later collection must not turn that observation into a pass.
  assert.equal(capacityBudgetFailure({ rss: 20, peakRss: 101 }, 100), 'memory-budget-exceeded');
  assert.equal(capacityBudgetFailure({ rss: 20, cgroupCurrent: 30, cgroupPeak: 101 }, 100), 'memory-budget-exceeded');
  assert.equal(capacityBudgetFailure({ rss: 20, peakRss: 90 }, 100, 20), undefined);
});

async function withHostStoreChannel(
  store: RivetStoredValueStore,
  check: (worker: WorkerStoredValues, parent: ParentStoredValues) => Promise<void>,
): Promise<void> {
  const { port1, port2 } = new MessageChannel();
  const parent = new ParentStoredValues(1, store);
  const worker = new WorkerStoredValues(1, port1);
  port2.on('message', (request) => parent.handle(request, (reply) => port2.postMessage(reply)));
  try {
    // Unlike node:test's outer timeout, this rejection enters our finally so a
    // broken message protocol cannot leave its ports or calls alive.
    await withAsyncDeadline(check(worker, parent), 'host-store response', 1000);
  } finally {
    worker.close();
    await parent.close();
    port1.close();
    port2.close();
  }
}

void test('a request that cannot be cloned does not poison later host-store calls or permit replay', async () => {
  let value: RivetStoredValue = 0;
  let writes = 0;
  await withHostStoreChannel(
    {
      get: () => value,
      set: (_key, next) => {
        value = next;
        writes++;
      },
    },
    async (worker, parent) => {
      await assert.rejects(worker.set('value', (() => 42) as unknown as RivetStoredValue), { name: 'DataCloneError' });
      await worker.set('value', 42);
      assert.equal(await worker.get('value'), 42);
      for (const operationId of [1, 2, 3]) {
        let rejected = false;
        parent.handle({ rootId: 1, operationId, method: 'set', key: 'value', value: 99 }, (reply) => {
          rejected = !!reply.failure;
        });
        assert.equal(rejected, true, 'Skipped, duplicate and older operation IDs cannot execute late');
      }
      assert.equal(writes, 1);
      assert.equal(value, 42);
    },
  );
});

void test('host-store reply serialization errors reach the caller without waiting for a root timeout', async () => {
  let reads = 0;
  await withHostStoreChannel(
    {
      get: () => {
        reads++;
        return (() => 42) as unknown as RivetStoredValue;
      },
      set() {},
    },
    async (worker) => {
      await assert.rejects(worker.get('value'), { name: 'DataCloneError' });
      assert.equal(reads, 1, 'An undeliverable result must not replay the accepted operation.');
    },
  );
});

void test(
  'accepted host-store writes retain request context and drain after lost replies without replay',
  { timeout: 5000 },
  async () => {
    const context = new AsyncLocalStorage<string>();
    let observedContext: string | undefined;
    let writes = 0;
    let entered!: () => void;
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const scope = context.run(
      'accepting request',
      () =>
        new ParentStoredValues(1, {
          get: () => undefined,
          set: async () => {
            writes++;
            observedContext = context.getStore();
            entered();
            await gate;
          },
        }),
    );
    context.run('unrelated message handler', () =>
      scope.handle({ rootId: 1, operationId: 1, method: 'set', key: 'key', value: 42 }, () => {
        throw new Error('Worker already exited');
      }),
    );
    try {
      await started;
      // Assert outside the adapter: an assertion thrown inside it is converted
      // to a store error and could otherwise leave this test waiting forever.
      assert.equal(observedContext, 'accepting request');
      assert.equal(scope.pending, 1);
      let drained = false;
      const closed = scope.close().then(() => {
        drained = true;
      });
      await Promise.resolve();
      assert.equal(drained, false, 'Worker loss must not hide an accepted parent write from drain.');
      let rejected = false;
      scope.handle({ rootId: 1, operationId: 2, method: 'set', key: 'key', value: 43 }, (reply) => {
        rejected = !!reply.failure;
      });
      assert.equal(rejected, true);
      release();
      await closed;
      assert.equal(scope.pending, 0);
      assert.equal(writes, 1, 'An uncertain write is never replayed.');
    } finally {
      release();
      await scope.close();
    }
  },
);

void test('latency budgets use nearest-rank p95 and require matched, sufficient observations', () => {
  assert.equal(
    percentile(
      Array.from({ length: 20 }, (_, index) => index + 1),
      0.95,
    ),
    19,
  );
  const direct = Array(200).fill(2) as number[];
  assert.equal(evaluateLatencyBudget(direct, direct, 0).status, 'met');
  assert.equal(evaluateLatencyBudget(direct, Array(200).fill(2.001), 0).status, 'exceeded');
  assert.equal(evaluateLatencyBudget(direct, Array(200).fill(3), 1).status, 'met');
  assert.equal(evaluateLatencyBudget(direct, Array(200).fill(3.01), 1).status, 'exceeded');
  assert.equal(evaluateLatencyBudget(direct, Array(199).fill(2), 1).status, 'insufficient-evidence');
  assert.equal(evaluateLatencyBudget([2], [1], 1).status, 'insufficient-evidence');
  for (const samples of [[], [NaN], [Infinity], [-1]]) assert.throws(() => percentile(samples, 0.95));
});

void test('HTTP input assembly preserves JSON across fragmented UTF-8 chunks and transfer', () => {
  for (const value of [null, 42, 'Привет 🚀', { text: '日本語', items: [1, true, null] }]) {
    const source = Buffer.from(JSON.stringify(value));
    const chunks = Array.from({ length: source.length }, (_, index) => source.subarray(index, index + 1));
    const direct = assemblePrototypeInput(chunks, false);
    const isolated = assemblePrototypeInput(chunks, true);
    assert.equal(direct.retainedBytes, source.length);
    assert.equal(isolated.retainedBytes, source.length);
    assert.deepEqual(direct.request.inputs?.input, { type: 'any', value });
    const owned = isolated.request.inputJson!;
    const received = structuredClone(owned, { transfer: [owned] });
    assert.equal(owned.byteLength, 0);
    assert.deepEqual(JSON.parse(Buffer.from(received).toString()), value);
    assert.equal(source.toString(), JSON.stringify(value), 'Transferring assembled bytes cannot detach caller chunks.');
  }
});

void test('transfer assembly copies only a supplied buffer slice without exposing or detaching adjacent bytes', () => {
  const backing = Buffer.from('prefix42suffix');
  const slice = backing.subarray(6, 8);
  const assembled = assemblePrototypeInput([new Uint8Array(), slice], true);
  const received = structuredClone(assembled.request.inputJson!, { transfer: [assembled.request.inputJson!] });
  assert.equal(Buffer.from(received).toString(), '42');
  assert.equal(assembled.retainedBytes, 2);
  assert.equal(backing.toString(), 'prefix42suffix');
});

void test('malformed HTTP JSON fails decoding but can be assembled for worker-side decoding', () => {
  const source = Buffer.from('{invalid');
  assert.throws(() => assemblePrototypeInput([source], false), SyntaxError);
  const assembled = assemblePrototypeInput([source], true);
  assert.equal(Buffer.from(assembled.request.inputJson!).toString(), source.toString());
  assert.equal(assembled.retainedBytes, source.length);
});

void test('pool rejects invalid thread counts and queue bounds', async () => {
  const definition: PrototypeDefinition = {
    project: { metadata: { id: 'bounds-fixture' as ProjectId, title: 'Bounds fixture', description: '' }, graphs: {} },
    projectPath: '/local-prototype/main.rivet-project',
    runtimeLibrariesRoot: '/local-prototype/no-libraries',
    executionEnvironment: {},
  };
  const defaults = { size: 1, lifecycle: 'reuse' as const };
  const cases = [
    ...[0, -1, 1.5, 9, NaN, Infinity].map((size) => ({ ...defaults, size })),
    ...[0, -1, 1.5, NaN, Infinity].flatMap((value) => [
      { ...defaults, maxQueued: value },
      { ...defaults, maxQueuedBytes: value },
    ]),
    ...[0, -1, 1.5, 65, NaN, Infinity].map((youngGenerationSizeMb) => ({ ...defaults, youngGenerationSizeMb })),
  ];
  for (const options of cases) {
    let pool: PrototypePool | undefined;
    try {
      assert.throws(() => {
        pool = new PrototypePool(definition, options);
      }, /thread count|queue bounds|young-generation size/);
    } finally {
      // A broken validation must fail the test without leaking a newly created pool.
      await pool?.close();
    }
  }
});

void test('process preflight rejects invalid heap bounds before spawning', () => {
  const definition = {} as PrototypeDefinition;
  for (const semiSpaceSizeMb of [0, -1, 1.5, 65, NaN, Infinity])
    assert.throws(() => new PrototypeProcess(definition, { semiSpaceSizeMb }), /semi-space size/);
});
