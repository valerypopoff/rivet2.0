import assert from 'node:assert/strict';
import test from 'node:test';
import { EventEmitter } from 'node:events';
import { Duplex, PassThrough } from 'node:stream';
import type { ChildProcess } from 'node:child_process';
import { InMemoryDatasetProvider, type Project } from '@valerypopoff/rivet2-node';
import type { HostedRunServices } from '../hosted-execution/run-services.js';
import {
  ExecutionWorker,
  type ExecutionWorkerRetirement,
  type SettledExecution,
} from '../hosted-execution/supervisor.js';
import { ExecutionProcessGuard } from '../hosted-execution/process-guard.js';
import { readLinuxProcessIdentity } from '../hosted-execution/linux-process.js';
import {
  decodeExecutionMessage,
  encodeExecutionMessage,
  type ExecutionMessage,
  type ExecutionResult,
  type RootCaptureTurn,
} from '../hosted-execution/protocol.js';
import { recordingMemory } from '../routes/workflows/recording-memory.js';
import { encodeCaptureCredit, decodeCaptureCredit, packCaptureCredit } from '../hosted-execution/capture-credits.js';
import { ExecutionFrameReader, writeExecutionFrame } from '../hosted-execution/frame-stream.js';
import { acquireCaptureTurn } from '../hosted-execution/capture-turn.js';

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
const flush = () => new Promise<void>((resolve) => setImmediate(resolve));
const terminal: ExecutionResult = {
  invoked: true,
  createdAt: '2026-01-02T03:04:05Z',
  status: 'succeeded',
  durationMs: 1,
};

void test('Linux process identity handles exit during open or read without hiding other failures', async () => {
  for (const code of ['ENOENT', 'ESRCH']) {
    const gone = Object.assign(new Error('Process exited'), { code });
    assert.equal(
      await readLinuxProcessIdentity(123, async () => {
        throw gone;
      }),
      undefined,
    );
  }
  const denied = Object.assign(new Error('Permission denied'), { code: 'EACCES' });
  await assert.rejects(
    readLinuxProcessIdentity(123, async () => {
      throw denied;
    }),
    (error) => error === denied,
  );
  const fields = ['Z', '1', '123', ...Array<string>(16).fill('0'), '987654'];
  assert.deepEqual(await readLinuxProcessIdentity(123, async () => `123 (worker (test)) ${fields.join(' ')}`), {
    state: 'Z',
    birth: '987654',
    group: 123,
  });
  await assert.rejects(
    readLinuxProcessIdentity(123, async () => 'corrupt'),
    /Invalid Linux process identity/,
  );
});

class OwnedChild extends EventEmitter {
  pid = 123;
  sent: ExecutionMessage[] = [];
  kills = 0;
  readonly incoming = new PassThrough();
  readonly outgoing = new PassThrough();
  readonly port = Duplex.from({ readable: this.incoming, writable: this.outgoing });
  constructor() {
    super();
    const frames = new ExecutionFrameReader(
      this.outgoing,
      (bytes) => {
        this.sent.push(decodeExecutionMessage(bytes));
      },
      () => {},
    );
    this.once('close', () => {
      frames.close();
      this.port.destroy();
      this.incoming.destroy();
      this.outgoing.destroy();
    });
  }
  send(data: unknown, callback?: (error: Error | null) => void) {
    const message = decodeExecutionMessage(data);
    this.sent.push(message);
    callback?.(null);
    if (message.type === 'activate')
      queueMicrotask(() => this.receive({ type: 'ready', nowNs: process.hrtime.bigint() }));
    return true;
  }
  kill() {
    this.kills++;
    return true;
  }
  receive(message: ExecutionMessage) {
    if (message.type === 'bootstrap' || message.type === 'ready') this.emit('message', encodeExecutionMessage(message));
    else writeExecutionFrame(this.incoming, encodeExecutionMessage(message), () => {});
  }
}

void test('a worker cannot announce runtime readiness before OS ownership is registered', async () => {
  const child = new OwnedChild();
  let registrations = 0;
  const worker = new ExecutionWorker(
    {
      register: async () => {
        registrations++;
      },
      terminate: async () => {},
    },
    child as unknown as ChildProcess,
    process.hrtime.bigint(),
    child.port,
  );
  const failed = assert.rejects(worker.prepare(), /ownership/);
  child.receive({ type: 'ready', nowNs: process.hrtime.bigint() });
  await flush();
  assert.equal(registrations, 0);
  assert.equal(child.kills, 1);
  child.emit('close', 1, null);
  await failed;
  await worker.retire();
});

async function fixture(
  runtime: HostedRunServices = { datasetProvider: new InMemoryDatasetProvider([]) },
  metadata?: Record<string, unknown>,
  creditPort?: Duplex,
) {
  const termination = deferred();
  const child = new OwnedChild();
  const guard = { register: async () => {}, terminate: () => termination.promise };
  const worker = new ExecutionWorker(
    guard,
    child as unknown as ChildProcess,
    process.hrtime.bigint(),
    child.port,
    undefined,
    creditPort,
  );
  assert.equal(worker.available, false, 'A warming worker must not admit a root.');
  child.receive({ type: 'bootstrap', nowNs: process.hrtime.bigint() });
  await worker.prepare();
  worker.reserve();
  const request = {
    inputs: {},
    context: {},
    environment: {},
    recording: false,
    recordingOptions: {},
    correlationId: 'owned-run',
    requestStartedNs: process.hrtime.bigint(),
    ...metadata,
  };
  const outcome = worker.run(
    { key: 'revision', project: { metadata: {}, graphs: {} } as Project, projectPath: '/owned/project' },
    request,
    runtime,
    () => {},
  );
  let value: SettledExecution | undefined;
  let settled = false;
  void outcome.then(
    (result) => {
      settled = true;
      value = result;
    },
    () => {
      settled = true;
    },
  );
  const close = async () => {
    termination.resolve();
    child.emit('close', 0, null);
    await worker.retire();
    await outcome.catch(() => undefined);
    if (value?.recordingCapture) recordingMemory.discard(value.recordingCapture);
  };
  try {
    await flush();
    const definition = child.sent.find((message) => message.type === 'define');
    assert.ok(definition?.type === 'define');
    child.receive({ type: 'defined', id: definition.id, key: 'revision', cached: true, evicted: [] });
    await flush();
    const start = child.sent.find((message) => message.type === 'start');
    assert.ok(start?.type === 'start');
    const invoke = async (callId: number, method: string, args: unknown[]) => {
      child.receive({ type: 'call', id: start.id, callId, method, args });
      await flush();
      const result = child.sent.find((message) => message.type === 'reply' && message.callId === callId);
      assert.ok(result?.type === 'reply');
      assert.equal(result.error, undefined);
      return result.value;
    };
    return { worker, guard, child, start, id: start.id, outcome, settled: () => settled, invoke, close };
  } catch (error) {
    await close();
    throw error;
  }
}

void test('fragmented capture credits stay charged until a leaking execution physically exits', async () => {
  const incoming = new PassThrough();
  const outgoing = new PassThrough();
  const port = Duplex.from({ readable: incoming, writable: outgoing });
  const before = recordingMemory.snapshot().estimatedBytes;
  const run = await fixture(undefined, undefined, port);
  try {
    const reply = new Promise<Buffer>((resolve) => outgoing.once('data', resolve));
    const credit = encodeCaptureCredit({ root: run.id, sequence: 1, value: packCaptureCredit(1024, 1) });
    incoming.write(credit.subarray(0, 7));
    await flush();
    assert.equal(recordingMemory.snapshot().estimatedBytes, before);
    incoming.write(credit.subarray(7));
    assert.equal(decodeCaptureCredit(await reply).value, 1);
    assert.equal(recordingMemory.snapshot().estimatedBytes, before + 1024);
    run.child.receive({ type: 'foreground', id: run.id, json: '{}', durationMs: 1 });
    run.child.receive({ type: 'result', id: run.id, result: terminal });
    await flush();
    assert.equal(run.settled(), false);
    assert.equal(recordingMemory.snapshot().estimatedBytes, before + 1024);
    await run.close();
    await assert.rejects(run.outcome, /unsettled capture credits/);
    assert.equal(recordingMemory.snapshot().estimatedBytes, before);
  } finally {
    await run.close();
    port.destroy();
  }
});

void test('loss after root acceptance keeps the turn and both copies charged until physical settlement', async () => {
  const incoming = new PassThrough();
  const outgoing = new PassThrough();
  const port = Duplex.from({ readable: incoming, writable: outgoing });
  const before = recordingMemory.snapshot();
  const run = await fixture(undefined, undefined, port);
  try {
    const reply = new Promise<Buffer>((resolve) => outgoing.once('data', resolve));
    incoming.write(encodeCaptureCredit({ root: run.id, sequence: 1, value: packCaptureCredit(1024, 1) }));
    assert.equal(decodeCaptureCredit(await reply).value, 1);
    run.child.receive({ type: 'foreground', id: run.id, graphSettled: true, json: '{}', durationMs: 1 });
    const offer = (await run.invoke(1, 'capture.begin', [terminal.createdAt])) as RootCaptureTurn;
    assert.ok(offer.characters >= 3);
    await run.invoke(2, 'capture.accept', [offer.turnId, 'raw']);
    const charged = recordingMemory.snapshot();
    assert.equal(charged.captures, before.captures + 2);
    assert.ok(charged.estimatedBytes > before.estimatedBytes + 1024);

    // No refund or terminal result. Acknowledged bytes alone cannot complete a root.
    const next = acquireCaptureTurn();
    let granted = false;
    const ready = next.ready.then(() => {
      granted = true;
    });
    try {
      const retiring = run.worker.retire(new Error('Lost before root result'));
      await flush();
      assert.equal(granted, false);
      assert.equal(run.settled(), false);
      assert.deepEqual(recordingMemory.snapshot(), charged);
      await run.close();
      await retiring;
      await assert.rejects(run.outcome, /Lost before root result/);
      assert.equal(granted, true);
      assert.deepEqual(recordingMemory.snapshot(), before);
    } finally {
      next.release();
      await ready.catch(() => {});
    }
  } finally {
    await run.close();
    port.destroy();
  }
});

void test('child-loss recovery refunds dead capture credits before retaining owned child metadata', async () => {
  const incoming = new PassThrough(),
    outgoing = new PassThrough();
  const port = Duplex.from({ readable: incoming, writable: outgoing });
  const before = recordingMemory.snapshot();
  let retained = false;
  const run = await fixture(
    {
      datasetProvider: new InMemoryDatasetProvider([]),
      onEncodedSubgraphProjectRun(child) {
        retained = recordingMemory.retain(child.recorder, 'x'.repeat(1024 * 1024));
        recordingMemory.discard(child.recorder);
      },
    },
    undefined,
    port,
  );
  try {
    const reply = new Promise<Buffer>((resolve) => outgoing.once('data', resolve));
    incoming.write(
      encodeCaptureCredit({
        root: run.id,
        sequence: 1,
        value: packCaptureCredit(before.maxBytes - before.estimatedBytes - 1024 * 1024, 4),
      }),
    );
    assert.equal(decodeCaptureCredit(await reply).value, 1);
    const turnId = await run.invoke(1, 'capture.begin', []);
    const captureId = await run.invoke(2, 'capture.reserve', [3, terminal.createdAt]);
    await run.invoke(3, 'capture.accept', [
      captureId,
      'raw',
      { turnId, run: { recordingId: 'owned-child', resolved: {} } },
    ]);
    // No final capture.end arrives. Both guardian and process exit are confirmed
    // by close(); dead raw allocations must not compete with recovered custody.
    await run.close();
    assert.equal(retained, true, 'Dead worker credit caused a false capacity rejection.');
    assert.equal(recordingMemory.snapshot().captures, before.captures);
    assert.equal(recordingMemory.snapshot().estimatedBytes, before.estimatedBytes);
  } finally {
    await run.close();
    port.destroy();
  }
});

void test('retirement waits for an in-flight guardian registration and notifies replacement only after exit', async () => {
  const registration = deferred();
  const termination = deferred();
  const child = new OwnedChild();
  let terminations = 0;
  let retired = 0;
  const worker = new ExecutionWorker(
    {
      register: () => registration.promise,
      terminate: () => {
        terminations++;
        return termination.promise;
      },
    },
    child as unknown as ChildProcess,
    process.hrtime.bigint(),
    child.port,
    () => {
      retired++;
    },
  );
  child.receive({ type: 'bootstrap', nowNs: process.hrtime.bigint() });
  const preparing = worker.prepare();
  void preparing.catch(() => undefined);
  await flush();
  const retiring = worker.retire(new Error('Fixture drain during registration'));
  try {
    await flush();
    assert.equal(terminations, 0);
    assert.equal(child.kills, 0);
    assert.equal(retired, 0);
    registration.resolve();
    await flush();
    assert.equal(
      child.sent.some((message) => message.type === 'activate'),
      false,
      'Closing must not load the worker runtime.',
    );
    assert.equal(terminations, 1);
    assert.equal(retired, 0);
    child.emit('close', 0, null);
    await flush();
    assert.equal(retired, 0, 'Exit notification alone does not confirm the owned tree.');
    termination.resolve();
    await retiring;
    await assert.rejects(preparing, /Fixture drain/);
    await worker.retire();
    assert.equal(retired, 1);
  } finally {
    registration.resolve();
    termination.resolve();
    child.emit('close', 0, null);
    await retiring;
  }
});

void test('dispatch binds the resolved revision and capabilities instead of caller-supplied metadata', async () => {
  const run = await fixture(undefined, {
    definition: 'unrelated-cached-revision',
    capabilities: { dataset: 'unrelated' },
  });
  try {
    assert.equal(run.start.request.definition, 'revision');
    assert.equal(run.start.request.capabilities.dataset, 'dataset.1');
    run.child.receive({ type: 'foreground', id: run.id, json: '{}', durationMs: 1 });
    run.child.receive({ type: 'result', id: run.id, result: terminal });
    assert.equal((await run.outcome).status, 'succeeded');
  } finally {
    await run.close();
  }
});

for (const order of ['before', 'after'] as const)
  void test(`a result ${order} retirement cannot release a process or its accepted write early`, async () => {
    const released = deferred();
    const entered = deferred();
    const provider = new InMemoryDatasetProvider([]);
    provider.putDatasetData = async () => {
      entered.resolve();
      await released.promise;
    };
    const before = recordingMemory.snapshot();
    const run = await fixture({ datasetProvider: provider });
    try {
      const captureId = await run.invoke(1, 'capture.reserve', [3, terminal.createdAt]);
      await run.invoke(2, 'capture.accept', [captureId, 'raw']);
      run.child.receive({
        type: 'call',
        id: run.id,
        callId: 3,
        method: 'dataset.1.putDatasetData',
        args: ['dataset', { rows: [] }],
      });
      await entered.promise;
      run.child.receive({ type: 'foreground', id: run.id, json: '{}', durationMs: 1 });
      const result = {
        type: 'result' as const,
        id: run.id,
        result: { ...terminal, recordingId: String(captureId) },
      };
      if (order === 'before') run.child.receive(result);
      const retirement = run.worker.retire(new Error('Owned retirement'));
      if (order === 'after') run.child.receive(result);
      released.resolve();
      await flush();
      assert.equal(run.settled(), false, 'Worker exit has not been confirmed.');
      assert.equal(run.worker.available, false);
      await run.close();
      await retirement;
      await assert.rejects(run.outcome, /Owned retirement/);
      assert.equal(recordingMemory.snapshot().captures, before.captures);
      assert.equal(recordingMemory.snapshot().estimatedBytes, before.estimatedBytes);
    } finally {
      released.resolve();
      await run.close();
    }
  });

void test('an unsent RPC ID is harmless, while reusing an accepted ID fences the worker', async () => {
  const run = await fixture();
  try {
    // ID 1 was consumed by a locally rejected, unserializable call and never sent.
    run.child.receive({
      type: 'call',
      id: run.id,
      callId: 2,
      method: 'dataset.1.getDatasetsForProject',
      args: ['project'],
    });
    await flush();
    const reply = run.child.sent.find((message) => message.type === 'reply' && message.callId === 2);
    assert.ok(reply?.type === 'reply');
    assert.deepEqual(reply.value, []);
    run.child.receive({
      type: 'call',
      id: run.id,
      callId: 2,
      method: 'dataset.1.getDatasetsForProject',
      args: ['project'],
    });
    await flush();
    assert.equal(run.worker.state, 'retiring');
    assert.equal(run.worker.available, false);
    assert.equal(run.settled(), false);
    await run.close();
    await assert.rejects(run.outcome, /Invalid execution service request/);
  } finally {
    await run.close();
  }
});

void test('a successful completion without a foreground result cannot leave HTTP unanswered', async () => {
  const run = await fixture();
  try {
    run.child.receive({ type: 'result', id: run.id, result: terminal });
    await flush();
    assert.equal(run.settled(), false);
    assert.equal(run.worker.available, false);
    await run.close();
    await assert.rejects(run.outcome, /foreground/i);
  } finally {
    await run.close();
  }
});

for (const failure of [
  'cancel-before-defined',
  'cancel-after-defined',
  'definition-serialization',
  'start-serialization',
  'observer-setup',
  'failure-before-cancel',
] as const) {
  void test(`undispatched preparation ${failure} retires only after confirmed exit`, async (t) => {
    const child = new OwnedChild();
    const termination = deferred();
    let retiring = false;
    const retirements: ExecutionWorkerRetirement[] = [];
    const worker = new ExecutionWorker(
      {
        register: async () => {},
        terminate: () => {
          retiring = true;
          return termination.promise;
        },
      },
      child as unknown as ChildProcess,
      process.hrtime.bigint(),
      child.port,
      (_worker, reason) => retirements.push(reason),
    );
    child.receive({ type: 'bootstrap', nowNs: process.hrtime.bigint() });
    await worker.prepare();
    worker.reserve();
    const controller = new AbortController();
    if (failure === 'cancel-after-defined') {
      const remove = controller.signal.removeEventListener.bind(controller.signal);
      t.mock.method(controller.signal, 'removeEventListener', (...args: Parameters<typeof remove>) => {
        remove(...args);
        if (args[0] === 'abort' && !controller.signal.aborted) controller.abort(new Error('Cancelled before dispatch'));
      });
    }
    const outcome = worker.run(
      {
        key: 'pending',
        project: {
          metadata: {},
          graphs: {},
          ...(failure === 'definition-serialization' ? { uncloneable: () => 42 } : {}),
        } as Project,
        projectPath: '/owned/pending',
      },
      {
        inputs: failure === 'start-serialization' ? { uncloneable: { type: 'any' as const, value: () => 42 } } : {},
        context: {},
        environment: {},
        recording: false,
        recordingOptions: {},
        correlationId: 'owned-pending',
        requestStartedNs: process.hrtime.bigint(),
      },
      { datasetProvider: new InMemoryDatasetProvider([]) },
      () => {},
      controller.signal,
      failure === 'observer-setup'
        ? {
            ready() {
              throw new Error('Observer refused setup');
            },
            event() {},
            settled() {},
          }
        : undefined,
    );
    let settled = false;
    void outcome.then(
      () => {
        settled = true;
      },
      () => {
        settled = true;
      },
    );
    try {
      await flush();
      const definition = child.sent.find((message) => message.type === 'define');
      if (failure === 'definition-serialization') assert.equal(definition, undefined);
      else assert.ok(definition?.type === 'define');
      if (definition?.type === 'define' && failure !== 'cancel-before-defined' && failure !== 'failure-before-cancel')
        child.receive({ type: 'defined', id: definition.id, key: 'pending', cached: false, evicted: [] });
      if (failure === 'cancel-before-defined') controller.abort(new Error('Cancelled before dispatch'));
      if (failure === 'failure-before-cancel') {
        void worker.retire(new Error('Original worker failure'));
        controller.abort(new Error('Cancelled after failure'));
      }
      await flush();
      assert.equal(retiring, true);
      assert.equal(settled, false);
      assert.deepEqual(retirements, [], 'Retirement is not reported before confirmed exit.');
      assert.equal(
        child.sent.some((message) => message.type === 'start'),
        false,
      );
    } finally {
      termination.resolve();
      child.emit('close', 0, null);
      await worker.retire();
    }
    assert.deepEqual(retirements, [failure.startsWith('cancel') ? 'cancelled-before-dispatch' : 'failed']);
    await assert.rejects(
      outcome,
      failure.startsWith('cancel')
        ? /Cancelled before dispatch/
        : failure === 'observer-setup'
          ? /Observer refused setup/
          : failure === 'failure-before-cancel'
            ? /Original worker failure/
            : /clone/,
    );
  });
}

void test('guardian loss stops the known worker and retains ownership until tree settlement can be confirmed', async () => {
  const released = deferred();
  const entered = deferred();
  const provider = new InMemoryDatasetProvider([]);
  provider.putDatasetData = async () => {
    entered.resolve();
    await released.promise;
  };
  const run = await fixture({ datasetProvider: provider });
  const terminate = run.guard.terminate;
  try {
    run.child.receive({
      type: 'call',
      id: run.id,
      callId: 1,
      method: 'dataset.1.putDatasetData',
      args: ['dataset', {}],
    });
    await entered.promise;
    run.guard.terminate = () => Promise.reject(new Error('Guardian unavailable'));
    run.worker.guardLost(new Error('Guardian unavailable'));
    await flush();
    assert.equal(run.child.kills, 1);
    run.child.emit('close', 1, null); // The primary exit alone does not prove tree settlement.
    await flush();
    assert.equal(run.settled(), false);
    assert.equal(run.worker.available, false);
    await assert.rejects(run.worker.retire(), /Guardian unavailable/);
    released.resolve();
    await flush();
    assert.equal(run.settled(), false);
    run.guard.terminate = terminate;
    await run.close();
    await assert.rejects(run.outcome, /Guardian unavailable/);
  } finally {
    released.resolve();
    run.guard.terminate = terminate;
    await run.close();
  }
});

class GuardianChild extends EventEmitter {
  requests: { type: string; id: number; pid?: number }[] = [];
  send(request: { type: string; id: number }, callback?: (error: Error | null) => void) {
    this.requests.push(request);
    callback?.(null);
    return true;
  }
}

void test('unexpected guardian disconnect rejects pending work and reports failure only once', async () => {
  const child = new GuardianChild();
  const failures: Error[] = [];
  const guard = new ExecutionProcessGuard(child as unknown as ChildProcess, (error) => failures.push(error));
  const pending = assert.rejects(guard.register(123), /disconnected/);
  child.emit('disconnect');
  child.emit('close', 1, null);
  await pending;
  assert.equal(failures.length, 1);
  await assert.rejects(guard.terminate(123), /disconnected/);
  await assert.rejects(guard.close(), /disconnected/);
});

void test('guardian close requires its acknowledgement and treats an acknowledged exit as normal', async () => {
  for (const acknowledged of [true, false]) {
    const child = new GuardianChild();
    const failures: Error[] = [];
    const guard = new ExecutionProcessGuard(child as unknown as ChildProcess, (error) => failures.push(error));
    const closing = guard.close();
    const checked = acknowledged ? closing : assert.rejects(closing, /before settlement was acknowledged/);
    const request = child.requests[0]!;
    assert.equal(request.type, 'close');
    if (acknowledged) child.emit('message', { id: request.id });
    child.emit('close', 0, null);
    await checked;
    assert.equal(failures.length, acknowledged ? 0 : 1);
    if (acknowledged) assert.equal(guard.close(), closing);
  }
});
