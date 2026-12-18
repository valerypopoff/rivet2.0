import assert from 'node:assert/strict';
import test from 'node:test';
import { AsyncLocalStorage } from 'node:async_hooks';
import { serialize } from 'node:v8';
import { PassThrough } from 'node:stream';
import { InMemoryDatasetProvider, type Project, type DatasetId } from '@valerypopoff/rivet2-node';
import { RunServices, type HostedRunServices } from '../hosted-execution/run-services.js';
import { childRuntimeServices } from '../hosted-execution/child-services.js';
import {
  decodeExecutionMessage,
  encodeExecutionMessage,
  HOSTED_EXECUTION_PROTOCOL,
  type RootCaptureTurn,
} from '../hosted-execution/protocol.js';
import { recordingMemory } from '../routes/workflows/recording-memory.js';
import { ExecutionMessageBudget, ExecutionMessageSender } from '../hosted-execution/message-sender.js';
import { ExecutionFrameReader, writeExecutionFrame } from '../hosted-execution/frame-stream.js';
import { MAX_EXECUTION_FRAME_BYTES } from '../hosted-execution/protocol.js';
import { withAsyncDeadline } from './helpers/workflow-async-process.js';

void test('execution frames preserve order across fragmented headers, bodies and joined frames', () => {
  const expected = [Buffer.from('first frame'), Buffer.alloc(65537, 7), Buffer.from('last')];
  const wire = new PassThrough();
  const chunks: Buffer[] = [];
  wire.on('data', (chunk: Buffer) => chunks.push(chunk));
  for (const frame of expected) writeExecutionFrame(wire, frame, () => {});
  const bytes = Buffer.concat(chunks);
  for (const stride of [1, 3, 4, 7, 65536, bytes.length]) {
    const input = new PassThrough();
    const received: Buffer[] = [];
    const errors: Error[] = [];
    const reader = new ExecutionFrameReader(
      input,
      (frame) => received.push(frame),
      (error) => errors.push(error),
    );
    for (let at = 0; at < bytes.length; at += stride) input.write(bytes.subarray(at, at + stride));
    assert.deepEqual(received, expected);
    assert.deepEqual(errors, []);
    reader.close();
    input.destroy();
  }
  wire.destroy();
});

void test('invalid or truncated execution frames fail once and dispose their pending allocation', () => {
  for (const scenario of ['zero', 'oversized', 'header', 'body', 'receiver'] as const) {
    const input = new PassThrough();
    const failures: Error[] = [];
    const reader = new ExecutionFrameReader(
      input,
      () => {
        throw new Error('receiver failed');
      },
      (error) => failures.push(error),
    );
    const header = Buffer.alloc(4);
    header.writeUInt32BE(scenario === 'zero' ? 0 : scenario === 'oversized' ? MAX_EXECUTION_FRAME_BYTES + 1 : 2);
    input.write(scenario === 'header' ? header.subarray(0, 2) : header);
    if (scenario === 'body') input.write(Buffer.from('x'));
    if (scenario === 'receiver') input.write(Buffer.from('xy'));
    input.emit('end');
    input.emit('close');
    input.emit('error', new Error('late transport error'));
    assert.equal(failures.length, 1, scenario);
    assert.match(failures[0]!.message, /frame length|stream closed|receiver failed/);
    reader.close();
    input.destroy();
  }
});

void test('transport bytes are shared across senders and retained until the actual write settles', () => {
  const message = { type: 'close' as const };
  const size = encodeExecutionMessage(message).byteLength + 4;
  const budget = new ExecutionMessageBudget(size);
  let delivered!: (error: Error | null) => void;
  const failures: Error[] = [];
  const first = new ExecutionMessageSender(
    (_bytes, done) => {
      delivered = done;
    },
    (error) => failures.push(error),
    budget,
  );
  const second = new ExecutionMessageSender(
    (_bytes, done) => done(null),
    (error) => failures.push(error),
    budget,
  );
  first.send(message);
  assert.equal(budget.bytes, size);
  assert.throws(() => second.send(message), /capacity/);
  assert.equal(budget.bytes, size);
  const failure = new Error('write failed after admission');
  delivered(failure);
  delivered(failure);
  assert.deepEqual(failures, [failure]);
  assert.equal(budget.bytes, 0);
  second.send(message);
  first.close();
  assert.throws(() => first.send(message), /closed/);
  assert.equal(budget.bytes, 0);
});

void test('synchronous write failures and physical channel closure release only their own buffers', () => {
  const message = { type: 'close' as const };
  const size = encodeExecutionMessage(message).byteLength + 4;
  const budget = new ExecutionMessageBudget(2 * size);
  const callbacks: Array<(error: Error | null) => void> = [];
  const errors: Error[] = [];
  const queued = new ExecutionMessageSender(
    (_bytes, done) => callbacks.push(done),
    (error) => errors.push(error),
    budget,
  );
  const throwing = new ExecutionMessageSender(
    () => {
      throw new Error('cannot write');
    },
    (error) => errors.push(error),
    budget,
  );
  queued.send(message);
  assert.throws(() => throwing.send(message), /cannot write/);
  assert.equal(budget.bytes, size);
  queued.close();
  assert.equal(budget.bytes, 0);
  callbacks[0]!(new Error('late callback after channel closure'));
  assert.deepEqual(errors, []);
});

void test('capabilities retain accepted request context and writes until settlement, and reject later work', async () => {
  const context = new AsyncLocalStorage<string>();
  const provider = new InMemoryDatasetProvider([]);
  const observedContexts: Array<string | undefined> = [];
  let finish!: () => void;
  let entered!: () => void;
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const release = new Promise<void>((resolve) => {
    finish = resolve;
  });
  provider.putDatasetData = async () => {
    observedContexts.push(context.getStore());
    entered();
    await release;
    observedContexts.push(context.getStore());
  };
  const owner = context.run('accepted-request', () => new RunServices({ datasetProvider: provider }));
  const accepted = owner.invoke(`${owner.capabilities.dataset}.putDatasetData`, [
    'dataset',
    { id: 'dataset', rows: [] },
  ]);
  try {
    await withAsyncDeadline(Promise.race([started, accepted]), 'accepted dataset write');
    assert.deepEqual(observedContexts, ['accepted-request']);
    assert.equal(owner.pending, 1);
    owner.close();
    await assert.rejects(owner.invoke(`${owner.capabilities.dataset}.deleteDataset`, ['dataset']), /closed/);
    let settled = false;
    const closing = owner.settle().then(() => {
      settled = true;
    });
    await Promise.resolve();
    assert.equal(settled, false);
    finish();
    await withAsyncDeadline(Promise.all([accepted, closing]), 'accepted write settlement');
    assert.deepEqual(observedContexts, ['accepted-request', 'accepted-request']);
    assert.equal(owner.pending, 0);
  } finally {
    finish();
    await withAsyncDeadline(Promise.allSettled([accepted, owner.settle()]), 'accepted write cleanup');
  }
});

void test('cancellation fences graph services while permitting the accepted recording handoff until terminal settlement', async () => {
  const owner = new RunServices({ datasetProvider: new InMemoryDatasetProvider([]) });
  owner.close();
  await assert.rejects(owner.invoke(`${owner.capabilities.dataset}.deleteDataset`, ['data']), /closed/);
  const token = (await owner.invoke('capture.reserve', [3, '2026-11-27T00:00:00Z'])) as string;
  await owner.invoke('capture.accept', [token, 'abc']);
  const capture = owner.takeCapture(token);
  await owner.settle();
  assert.equal(owner.isCapturing, false);
  await assert.rejects(owner.invoke('capture.reserve', [3, '2026-11-27T00:00:00Z']), /closed/);
  assert.equal(capture.serialized, 'abc');
  recordingMemory.discard(capture);
});

void test('capture handoffs settle independently of unrelated accepted work after owner loss', async () => {
  const provider = new InMemoryDatasetProvider([]);
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  provider.putDatasetData = async () => held;
  const first = new RunServices({ datasetProvider: provider });
  const cancelled = new RunServices({ datasetProvider: new InMemoryDatasetProvider([]) });
  const next = new RunServices({ datasetProvider: new InMemoryDatasetProvider([]) });
  let nextReady = false;
  let pendingNext: Promise<unknown> | undefined;
  const before = recordingMemory.snapshot().captures;
  try {
    const token = await first.invoke('capture.begin', []);
    await first.invoke('capture.reserve', [3, '2026-11-27T00:00:00Z']);
    const write = first.invoke(`${first.capabilities.dataset}.putDatasetData`, ['data', { id: 'data', rows: [] }]);
    const lost = assert.rejects(cancelled.invoke('capture.begin', []), /owner closed/);
    await Promise.resolve();
    await cancelled.settle();
    await lost;
    pendingNext = next.invoke('capture.begin', []).then((value) => {
      nextReady = true;
      return value;
    });
    // Let the service handler and its promise chain run before checking the barrier.
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(nextReady, false, 'Only one capture may prepare its transfer at a time.');
    let closed = false;
    const closing = first.settle().then(() => {
      closed = true;
    });
    const nextToken = await withAsyncDeadline(pendingNext, 'next capture handoff');
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(nextReady, true, 'Unrelated writes must not block another recording transfer.');
    assert.equal(closed, false, 'The complete run still owns its accepted write.');
    assert.equal(recordingMemory.snapshot().captures, before, 'Unclaimed handoff memory is no longer in use.');
    release();
    await withAsyncDeadline(Promise.all([write, closing]), 'unrelated write settlement');
    await assert.rejects(next.invoke('capture.end', [`${String(token)}.unissued`]), /not owned/);
    await next.invoke('capture.end', [nextToken]);
  } finally {
    release();
    void pendingNext?.catch(() => {});
    await withAsyncDeadline(
      Promise.all([first.settle(), cancelled.settle(), next.settle()]),
      'capture handoff cleanup',
    );
  }
});

void test('reference loading preserves synchronous dataset lookup and per-run dataset identity', async () => {
  const provider = new InMemoryDatasetProvider([]);
  const referenced = new InMemoryDatasetProvider([]);
  const project = { metadata: { id: 'reference' } } as Project;
  const owner = new RunServices({
    datasetProvider: provider,
    projectReferenceLoader: {
      loadProject: async () => project,
      getDatasetProvider: (loaded) => (loaded === project ? referenced : undefined),
    },
  });
  const child = childRuntimeServices(
    async <T>(method: string, args: unknown[]) => (await owner.invoke(method, args)) as T,
    owner.capabilities,
  );
  const loaded = await child.projectReferenceLoader!.loadProject('/workflows/main.rivet-project', {} as never);
  const resolved = child.projectReferenceLoader!.getDatasetProvider!(loaded);
  assert.ok(resolved);
  assert.equal(typeof (resolved as unknown as { then?: unknown }).then, 'undefined');
  await resolved.deleteDataset('dataset' as DatasetId);
  assert.equal(child.projectReferenceLoader!.getDatasetProvider!({ ...loaded }), undefined);
  assert.equal(child.projectReferenceLoader!.getDatasetProvider!(loaded), resolved);
  await assert.rejects(owner.invoke('dataset.999.deleteDataset', ['dataset']), /Unknown/);
  await owner.settle();
});

void test('a web-app worker checks current debugger presence on the run owner', async () => {
  let connected = false;
  const owner = new RunServices({
    datasetProvider: new InMemoryDatasetProvider([]),
    remoteDebugger: { hasUserInputClient: () => connected } as NonNullable<HostedRunServices['remoteDebugger']>,
  });
  try {
    assert.equal(await owner.invoke('webApp.canPrompt', []), false);
    connected = true;
    assert.equal(await owner.invoke('webApp.canPrompt', []), true);
    connected = false;
    assert.equal(await owner.invoke('webApp.canPrompt', []), false);
  } finally {
    await owner.settle();
  }
});

void test('only opted-in workers can call the parent and only JSON arguments cross the bridge', async () => {
  const owner = new RunServices({
    datasetProvider: new InMemoryDatasetProvider([]),
    callParent: async (...args) => {
      assert.deepEqual(args, ['getData', { chapter: 5 }]);
      return { type: 'string', value: 'chapter text' };
    },
  });
  const invoke = async <T>(method: string, args: unknown[]) => (await owner.invoke(method, args)) as T;
  const child = childRuntimeServices(invoke, owner.capabilities);
  const result = await child.externalFunctions!.callParent!({} as never, 'getData', { chapter: 5 });
  assert.deepEqual(result, { type: 'string', value: 'chapter text' });
  assert.equal(
    childRuntimeServices(invoke, { ...owner.capabilities, parentCalls: false }).externalFunctions,
    undefined,
  );
  await owner.settle();
});

void test('stored-value capabilities use only their accepting run store', async () => {
  const owners = ['first', 'second'].map(
    (name) =>
      new RunServices({
        datasetProvider: new InMemoryDatasetProvider([]),
        storedValueStore: {
          get: () => name,
          set: async (_key, value) => {
            assert.equal(value, name);
          },
        },
      }),
  );
  const stores = owners.map(
    (owner) =>
      childRuntimeServices(
        async <T>(method: string, args: unknown[]) => (await owner.invoke(method, args)) as T,
        owner.capabilities,
      ).storedValueStore!,
  );
  assert.deepEqual(await Promise.all(stores.map((store) => store.get('same-key'))), ['first', 'second']);
  await Promise.all(stores.map((store, index) => store.set('same-key', ['first', 'second'][index]!)));
  await Promise.all(owners.map((owner) => owner.settle()));
  await assert.rejects(stores[0]!.get('same-key') as Promise<unknown>, /closed/);
});

void test('recording custody is reserved before transfer and abandoned offers are released on closure', async () => {
  const before = recordingMemory.snapshot();
  const owner = new RunServices({ datasetProvider: new InMemoryDatasetProvider([]) });
  const id = (await owner.invoke('capture.reserve', [3, '2026-01-02T03:04:05Z'])) as string;
  assert.equal(recordingMemory.snapshot().captures, before.captures + 1);
  assert.throws(() => owner.takeCapture(id), /not acknowledged/);
  await assert.rejects(owner.invoke('capture.accept', [id, 'wrong']), /does not match/);
  await owner.invoke('capture.accept', [id, 'raw']);
  const capture = owner.takeCapture(id);
  assert.throws(() => owner.takeCapture(id), /not acknowledged/);
  await owner.invoke('capture.reserve', [10, '2026-01-02T03:04:05Z']);
  await owner.settle();
  assert.equal(recordingMemory.snapshot().captures, before.captures + 1);
  assert.equal(recordingMemory.serialize(capture), 'raw');
  recordingMemory.discard(capture);
  assert.equal(recordingMemory.snapshot().captures, before.captures);
  assert.equal(recordingMemory.snapshot().estimatedBytes, before.estimatedBytes);
});

void test('root transfer grants charge before receipt, accept once and release the turn at settlement', async () => {
  const before = recordingMemory.snapshot();
  const owner = new RunServices({ datasetProvider: new InMemoryDatasetProvider([]) });
  const next = new RunServices({ datasetProvider: new InMemoryDatasetProvider([]) });
  const createdAt = '2026-01-02T03:04:05Z';
  try {
    owner.close(); // Closing graph services must not interrupt the accepted recording.
    const { turnId, characters } = (await owner.invoke('capture.begin', [createdAt])) as RootCaptureTurn;
    assert.ok(characters > 0);
    assert.equal(recordingMemory.snapshot().captures, before.captures + 1);
    assert.ok(recordingMemory.snapshot().estimatedBytes >= before.estimatedBytes + 4 * characters);
    assert.throws(() => owner.takeCapture(turnId), /not acknowledged/);
    await assert.rejects(owner.invoke('capture.accept', [turnId, 'x'.repeat(characters + 1)]), /exceeds/);
    const bytes = 'recording 🚀';
    await owner.invoke('capture.accept', [turnId, bytes]);
    await assert.rejects(owner.invoke('capture.accept', [turnId, bytes]), /does not match/);
    const capture = owner.takeCapture(turnId);
    try {
      const waiting = next.invoke('capture.begin', [createdAt]);
      await owner.settle();
      await withAsyncDeadline(waiting, 'terminal root releases transfer turn');
      await next.settle(); // The next worker exited before sending bytes.
      assert.equal(capture.createdAt, createdAt);
      assert.equal(capture.characters, bytes.length);
      assert.equal(capture.serialized, bytes);
      assert.equal(recordingMemory.snapshot().captures, before.captures + 1);
    } finally {
      recordingMemory.discard(capture);
    }
  } finally {
    await Promise.all([owner.settle(), next.settle()]);
  }
  assert.deepEqual(recordingMemory.snapshot(), before);
});

void test('large and budget-constrained root transfers use one exact reservation without leaking the offer', async () => {
  const before = recordingMemory.snapshot();
  const createdAt = '2026-01-02T03:04:05Z';
  for (const constrained of [false, true]) {
    const owner = new RunServices({ datasetProvider: new InMemoryDatasetProvider([]) });
    const held = recordingMemory.createCreditLease();
    try {
      if (constrained) assert.ok(held.resize(before.maxBytes - before.estimatedBytes - 4096));
      const { turnId, characters } = (await owner.invoke('capture.begin', [createdAt])) as RootCaptureTurn;
      assert.equal(characters === 0, constrained);
      const bytes = 'x'.repeat(characters + 1);
      const id = (await owner.invoke('capture.reserve', [bytes.length, createdAt, turnId])) as string;
      assert.equal(recordingMemory.snapshot().captures, before.captures + 1);
      await owner.invoke('capture.accept', [id, bytes]);
      await owner.invoke('capture.end', [turnId]);
      const capture = owner.takeCapture(id);
      try {
        assert.equal(capture.serialized, bytes);
      } finally {
        recordingMemory.discard(capture);
      }
    } finally {
      held.release();
      await owner.settle();
    }
    assert.deepEqual(recordingMemory.snapshot(), before);
  }
});

void test('child recording policy preserves the earlier runtime snapshot independently of root recording options', async () => {
  const disabled = new RunServices({ datasetProvider: new InMemoryDatasetProvider([]) });
  assert.equal(disabled.capabilities.childRecording, undefined);
  const configured = new RunServices({
    datasetProvider: new InMemoryDatasetProvider([]),
    onSubgraphProjectRun: () => {},
    subgraphRecordingOptions: { includeTrace: true, includePartialOutputs: false },
  });
  assert.deepEqual(configured.capabilities.childRecording, { includeTrace: true, includePartialOutputs: false });
  await disabled.settle();
  await configured.settle();
});

void test('a pending child sink retains its bytes but cannot block the next root transfer at settlement', async () => {
  const before = recordingMemory.snapshot();
  const next = new RunServices({ datasetProvider: new InMemoryDatasetProvider([]) });
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let capture: Parameters<NonNullable<HostedRunServices['onEncodedSubgraphProjectRun']>>[0] | undefined;
  const owner = new RunServices({
    datasetProvider: new InMemoryDatasetProvider([]),
    onSubgraphProjectRun: () => assert.fail('The encoded sink must not reconstruct a recorder.'),
    onEncodedSubgraphProjectRun: (run) => {
      capture = run;
      return held;
    },
  });
  assert.equal(owner.capabilities.childRecording?.encoded, true);
  const turnId = await owner.invoke('capture.begin', []);
  const captureId = await owner.invoke('capture.reserve', [7, '2026-01-02T03:04:05Z']);
  await owner.invoke('capture.accept', [
    captureId,
    'encoded',
    { turnId, run: { recordingId: 'fixture-recording', resolved: {} } },
  ]);
  assert.equal(owner.pending, 0, 'Queue work must wait for discarded child copies.');
  assert.throws(() => owner.takeCapture(String(captureId)), /own persistence owner/);
  await owner.invoke('capture.end', [turnId]);
  await owner.invoke('capture.begin', ['2026-01-02T03:04:05Z']);
  const closing = owner.settle();
  try {
    await withAsyncDeadline(next.invoke('capture.begin', []), 'root turn release while child sink is pending');
    assert.equal(owner.pending, 1);
  } finally {
    release();
    await Promise.all([closing, next.settle()]);
  }
  assert.ok(capture);
  assert.equal(capture.recordingId, 'fixture-recording');
  assert.equal(recordingMemory.serialize(capture.recorder), 'encoded');
  assert.equal(recordingMemory.snapshot().captures, before.captures + 1, 'The persistence sink now owns the capture.');
  recordingMemory.discard(capture.recorder);
  assert.equal(recordingMemory.snapshot().captures, before.captures);
});

void test('accepted child metadata survives a lost release message and remains owned through queue settlement', async () => {
  const before = recordingMemory.snapshot();
  const context = new AsyncLocalStorage<string>();
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let entered!: () => void;
  const entering = new Promise<void>((resolve) => {
    entered = resolve;
  });
  let calls = 0;
  let observedContext: string | undefined;
  let observedRun: Parameters<NonNullable<HostedRunServices['onEncodedSubgraphProjectRun']>>[0] | undefined;
  const owner = context.run(
    'accepted-root',
    () =>
      new RunServices({
        datasetProvider: new InMemoryDatasetProvider([]),
        async onEncodedSubgraphProjectRun(run) {
          observedContext = context.getStore();
          observedRun = run;
          calls++;
          entered();
          await held;
          recordingMemory.discard(run.recorder);
        },
      }),
  );
  const next = new RunServices({ datasetProvider: new InMemoryDatasetProvider([]) });
  try {
    const turnId = await owner.invoke('capture.begin', []);
    const captureId = await owner.invoke('capture.reserve', [5, '2026-01-02T03:04:05Z']);
    const child = { turnId, run: { recordingId: 'accepted-child', resolved: {} } };
    await assert.rejects(
      owner.invoke('capture.accept', [captureId, 'owned', { ...child, turnId: 'foreign' }]),
      /not owned/,
    );
    await assert.rejects(
      owner.invoke('capture.accept', [captureId, 'owned', { ...child, run: { recordingId: '' } }]),
      /identity/,
    );
    await owner.invoke('capture.accept', [captureId, 'owned', child]);
    await assert.rejects(owner.invoke('capture.accept', [captureId, 'owned', child]), /already used/);
    assert.equal(calls, 0);
    let settled = false;
    // Physical-child-loss settlement must queue complete custody even when the
    // child's final capture.end was never received. Concurrent settlement cannot
    // duplicate that accepted operation.
    const closing = Promise.all([owner.settle(), owner.settle()]).then(() => {
      settled = true;
    });
    await withAsyncDeadline(entering, 'accepted child queue entry');
    assert.equal(observedContext, 'accepted-root');
    assert.ok(observedRun);
    assert.equal(recordingMemory.serialize(observedRun.recorder), 'owned');
    const nextTurn = await withAsyncDeadline(next.invoke('capture.begin', []), 'released child transfer turn');
    assert.equal(settled, false);
    assert.equal(owner.pending, 1);
    await assert.rejects(owner.invoke('capture.end', [turnId]), /closed/);
    await next.invoke('capture.end', [nextTurn]);
    release();
    await withAsyncDeadline(closing, 'accepted child queue settlement');
    assert.equal(calls, 1);
  } finally {
    release();
    await withAsyncDeadline(Promise.all([owner.settle(), next.settle()]), 'accepted child cleanup');
  }
  assert.deepEqual(recordingMemory.snapshot(), before);
});

void test('settlement drains an admitted custody transfer before recovering its missing release', async () => {
  const before = recordingMemory.snapshot();
  let calls = 0;
  const owner = new RunServices({
    datasetProvider: new InMemoryDatasetProvider([]),
    onEncodedSubgraphProjectRun(run) {
      calls++;
      recordingMemory.discard(run.recorder);
    },
  });
  try {
    const turnId = await owner.invoke('capture.begin', []);
    const captureId = await owner.invoke('capture.reserve', [3, '2026-01-02T03:04:05Z']);
    const accepted = owner.invoke('capture.accept', [
      captureId,
      'raw',
      { turnId, run: { recordingId: 'lost-ack-child', resolved: {} } },
    ]);
    const closing = owner.settle();
    await withAsyncDeadline(Promise.all([accepted, closing]), 'lost custody acknowledgement settlement');
    assert.equal(calls, 1);
  } finally {
    await owner.settle();
  }
  assert.deepEqual(recordingMemory.snapshot(), before);
});

void test('child queue failure releases its capture without rejecting owner settlement', async () => {
  const before = recordingMemory.snapshot();
  let calls = 0;
  const owner = new RunServices({
    datasetProvider: new InMemoryDatasetProvider([]),
    onEncodedSubgraphProjectRun() {
      calls++;
      throw new Error('Controlled sink failure');
    },
  });
  try {
    const turnId = await owner.invoke('capture.begin', []);
    const captureId = await owner.invoke('capture.reserve', [3, '2026-01-02T03:04:05Z']);
    await owner.invoke('capture.accept', [
      captureId,
      'raw',
      { turnId, run: { recordingId: 'failed-child', resolved: {} } },
    ]);
    owner.close(); // Cancellation fences new graph work, preserving accepted custody.
    await owner.invoke('capture.end', [turnId]);
    await owner.settle();
    assert.equal(calls, 1);
    assert.equal(owner.pending, 0);
  } finally {
    await owner.settle();
  }
  assert.deepEqual(recordingMemory.snapshot(), before);
});

void test('protocol rejects malformed ownership and payload envelopes before dispatch', () => {
  for (const message of [
    { type: 'unknown', id: 1 },
    { type: 'abort', id: 0 },
    { type: 'call', id: 1, callId: 1.5, method: 'x', args: [] },
    { type: 'call', id: 1, callId: 1, method: 'x', args: {} },
    { type: 'foreground', id: 1, json: 3, durationMs: 0 },
    { type: 'foreground', id: 1, json: '{}', durationMs: Infinity },
    { type: 'result', id: 1, result: null },
    { type: 'reply', id: 1, callId: 2, error: 'not an error object' },
    { type: 'start', id: 1, request: {} },
    { type: 'defined', id: 1, key: 'x', evicted: [3] },
  ])
    assert.throws(
      () => decodeExecutionMessage(serialize({ version: HOSTED_EXECUTION_PROTOCOL, message })),
      /execution message/,
    );
  assert.throws(() => decodeExecutionMessage(serialize({ version: 999, message: { type: 'close' } })), /Incompatible/);
  assert.throws(() => decodeExecutionMessage({ type: 'close' }), /Invalid execution frame/);
  const value = {
    type: 'reply' as const,
    id: 1,
    callId: 1,
    value: { buffer: new Uint8Array([2, 3]), date: new Date(0) },
  };
  assert.deepEqual(decodeExecutionMessage(encodeExecutionMessage(value)), value);
});
