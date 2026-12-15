import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { setImmediate as waitForImmediate } from 'node:timers/promises';
import type { GraphId, NodeCreatedProcessor, ProjectId } from '@valerypopoff/rivet2-node';
import type { ManagedWorkflowContext } from '../routes/workflows/managed/context.js';
import { prepareManagedTextArtifact } from '../routes/workflows/managed/artifact-descriptor.js';
import { recordingMemory } from '../routes/workflows/recording-memory.js';
import { createDeferred } from './helpers/managed-backend-harness.js';
import { ExecutionSession } from '../routes/workflows/execution-session.js';
import { enqueueSubgraphProjectRecording } from '../routes/workflows/subgraph-recordings.js';
import type { RunEvidenceRepository, RunEvidenceOutcome } from '../../../studio-server-shared/workflow-run-evidence.js';
import {
  ManagedRecordingEvidence,
  retryableRecordingStorageError,
  recordingDurabilityEnabled,
  validEvidenceHandle,
  evidenceSummary,
  type EvidenceRow,
} from '../routes/workflows/managed/recording-evidence.js';
import { createWorkflowRecordingQueue } from '../routes/workflows/recording-persistence-queue.js';
import {
  deferEvidenceWork,
  flushEvidenceWork,
  pendingEvidenceWorkCount,
} from '../routes/workflows/recording-evidence-work.js';
import { completeRunEvidence, incompleteChildEvidence } from '../routes/workflows/execution-evidence-owner.js';
import { withScopedEnv } from './helpers/runtime-library-harness.js';

function fakeProcessor(calls: string[], run: () => Promise<unknown>) {
  return {
    processor: {
      isRunning: false,
      onAny: () => () => {},
      on: () => () => {},
      waitForRunCompletion: async () => ({}),
      getRunCostSnapshot: () => ({ status: 'unknown', knownCostUsd: null }),
    },
    run: async () => {
      calls.push('execute');
      await run();
      return {};
    },
    dispose: () => {
      calls.push('dispose');
    },
  } as unknown as NodeCreatedProcessor;
}
const metadata = {
  projectId: 'p',
  sourceProjectName: 'P',
  sourceProjectRelativePath: 'P.rivet-project',
  endpointName: 'p',
  runKind: 'published' as const,
};

void test('durable recording defaults on and preserves explicit opt-out', async () => {
  const key = 'RIVET_RECORDING_DURABILITY_ENABLED';
  for (const [value, enabled] of [
    [undefined, true],
    ['', true],
    ['  ', true],
    ['true', true],
    ['1', true],
    ['false', false],
    ['0', false],
    [' false ', false],
  ] as const) {
    await withScopedEnv([key], { [key]: value }, () => {
      assert.equal(recordingDurabilityEnabled(), enabled);
    });
  }
  await withScopedEnv([key], { [key]: 'invalid' }, () => {
    assert.throws(recordingDurabilityEnabled, /must be true or false/);
  });
});

void test('failed project compression waits for the pending trace compressor to release its reservation', async (t) => {
  const handle = { id: randomUUID(), token: randomUUID() };
  const { descriptor } = await prepareManagedTextArtifact('trace', '{}', 'br');
  const row = {
    run_id: handle.id,
    workflow_id: metadata.projectId,
    state: 'succeeded',
    availability: 'pending',
    upload_until: new Date(Date.now() + 60_000),
    input_json: metadata,
    // A missing trace needs Brotli reconstruction. The invalid gzip level fails the project in parallel.
    manifest_json: {
      compression: true,
      gzipLevel: 99,
      artifacts: [descriptor],
      row: { recordingBlobKey: descriptor.key },
    },
  };
  const baseline = recordingMemory.snapshot().estimatedBytes;
  const held = createDeferred<void>();
  t.after(() => held.resolve());
  const reserve = recordingMemory.workspace.bind(recordingMemory);
  t.mock.method(recordingMemory, 'workspace', <T>(bytes: number, compress: () => Promise<T>) =>
    reserve(bytes, async () => {
      await held.promise;
      return compress();
    }),
  );
  const repository = new ManagedRecordingEvidence({
    initialize: async () => {},
    pool: { query: async () => ({ rows: [row] }) },
    blobStore: {
      getBytes: async () => {
        throw Object.assign(new Error('Trace missing'), { name: 'NoSuchKey' });
      },
    },
  } as unknown as ManagedWorkflowContext);
  const project = { metadata: { id: metadata.projectId as ProjectId, title: 'Test', description: '' }, graphs: {} };
  let settled = false;
  const work = repository
    .persist(
      {
        sourceProject: project,
        sourceProjectPath: metadata.sourceProjectRelativePath,
        executedProject: project,
        executedAttachedData: {},
        executedDatasets: [],
        endpointName: metadata.endpointName,
        recordingSerialized: '{}',
        runKind: metadata.runKind,
        status: 'succeeded',
        durationMs: 1,
      },
      handle,
    )
    .finally(() => {
      settled = true;
    });
  const failure = assert.rejects(work, { code: 'ERR_OUT_OF_RANGE' });
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.ok(recordingMemory.snapshot().estimatedBytes > baseline);
  assert.equal(settled, false);
  held.resolve();
  await failure;
  assert.equal(recordingMemory.snapshot().estimatedBytes, baseline);
});

void test('history distinguishes accepted execution, expired ownership and deleted replay readiness', () => {
  const row = {
    run_id: randomUUID(),
    created_at: new Date(),
    lease_until: new Date(Date.now() + 180_000),
    state: 'accepted',
    availability: 'pending',
    input_json: metadata,
    outcome_json: null,
    child_coverage: 'unknown',
    handoff_ready: false,
  } as EvidenceRow;
  assert.equal(evidenceSummary(row).state, 'accepted');
  assert.equal(evidenceSummary({ ...row, lease_until: new Date(0) }).state, 'unknown');
  assert.equal(evidenceSummary({ ...row, availability: 'deleted', handoff_ready: true }).handoffReady, false);
});

void test('recording registration does not delay graph execution or completion', { timeout: 5_000 }, async (t) => {
  const calls: string[] = [],
    outcomes: RunEvidenceOutcome[] = [];
  let accept!: () => void;
  const accepted = new Promise<void>((resolve) => {
    accept = resolve;
  });
  t.after(() => accept());
  const repository = {
    outcome: async (_handle: unknown, outcome: RunEvidenceOutcome) => {
      calls.push('outcome');
      outcomes.push(outcome);
    },
    release: () => {},
  } as unknown as RunEvidenceRepository;
  const handle = { id: randomUUID(), token: randomUUID() };
  const session = new ExecutionSession(
    fakeProcessor(calls, async () => {}),
    {
      recording: true,
      evidence: metadata,
      beginEvidence: () => ({ handle, repository, registration: accepted }),
    },
  );
  const snapshot = await session.run();
  assert.deepEqual(calls, ['execute', 'dispose']);
  assert.equal(outcomes.length, 0);
  accept();
  await snapshot.evidenceCompletion;
  assert.deepEqual(calls, ['execute', 'dispose', 'outcome']);
  assert.equal(snapshot.evidenceHandle?.id, handle.id);
  assert.equal(outcomes[0]?.state, 'succeeded');
});
void test('recording registration failure cannot reject an otherwise successful graph', async (t) => {
  t.mock.method(console, 'error', () => {});
  const calls: string[] = [];
  const session = new ExecutionSession(
    fakeProcessor(calls, async () => {}),
    {
      recording: true,
      evidence: metadata,
      beginEvidence: () => {
        throw new Error('unconfirmed');
      },
    },
  );
  const result = await session.run();
  assert.deepEqual(calls, ['execute', 'dispose']);
  assert.equal(result.invoked, true);
  assert.notEqual(result.recorder, null);
  assert.equal(result.failure, undefined);
});
void test('a recording outcome-write failure cannot replace successful graph results', async (t) => {
  t.mock.method(console, 'error', () => {});
  const calls: string[] = [],
    handle = { id: randomUUID(), token: randomUUID() };
  const repository = {
    outcome: async () => {
      throw new Error('offline');
    },
    release: () => {},
  } as unknown as RunEvidenceRepository;
  const session = new ExecutionSession(
    fakeProcessor(calls, async () => {}),
    { recording: true, evidence: metadata, beginEvidence: () => ({ handle, repository }) },
  );
  const result = await session.run();
  assert.equal(result.status, 'succeeded');
  await result.evidenceCompletion;
  assert.deepEqual(calls, ['execute', 'dispose']);
});

void test('an incomplete child transfer without root evidence identifies the missing recording and releases credit', async (t) => {
  const diagnostics = t.mock.method(console, 'error', () => {});
  const before = recordingMemory.snapshot();
  await withScopedEnv(['RIVET_RECORDINGS_ENABLED'], { RIVET_RECORDINGS_ENABLED: 'true' }, () => {
    // The worker reserved the capture but never delivered its bytes.
    enqueueSubgraphProjectRecording({
      recorder: recordingMemory.reserveEncodedCapture(10, new Date().toISOString()),
      recordingId: 'missing-child',
      correlationId: 'parent-run',
      target: { projectId: 'child' as ProjectId, version: 'published' },
      resolved: { projectContents: 'project', sourceProjectPath: 'child.rivet-project' },
      graphId: 'main' as GraphId,
      status: 'succeeded',
      durationMs: 1,
    });
  });
  const context = diagnostics.mock.calls[0]?.arguments[1];
  assert.equal(context?.recordingId, 'missing-child');
  assert.equal(context?.correlationId, 'parent-run');
  assert.equal(recordingMemory.snapshot().captures, before.captures);
  assert.equal(recordingMemory.snapshot().estimatedBytes, before.estimatedBytes);
});

void test('a failed child-coverage write does not suppress the known root outcome', async (t) => {
  t.mock.method(console, 'error', () => {});
  const calls: string[] = [];
  let savedOutcome: RunEvidenceOutcome | undefined;
  let savedIncompleteChildren: boolean | undefined;
  const repository = {
    childIncomplete: async () => {
      calls.push('child');
      throw new Error('coverage update failed');
    },
    outcome: async (_handle: unknown, outcome: RunEvidenceOutcome, incompleteChildren: boolean) => {
      calls.push('outcome');
      savedOutcome = outcome;
      savedIncompleteChildren = incompleteChildren;
    },
    release: () => {
      calls.push('release');
    },
  } as unknown as RunEvidenceRepository;
  const owner = { handle: { id: randomUUID(), token: randomUUID() }, repository };
  await incompleteChildEvidence(owner);
  await completeRunEvidence(owner, { state: 'failed' });
  assert.deepEqual(calls, ['child', 'outcome', 'release']);
  assert.equal(savedOutcome?.state, 'failed');
  assert.equal(savedIncompleteChildren, true);
});
void test('durable upload retries classify transient storage errors without retrying bad content or permissions', () => {
  assert.equal(retryableRecordingStorageError({ $metadata: { httpStatusCode: 503 } }), true);
  assert.equal(retryableRecordingStorageError({ code: 'ECONNRESET' }), true);
  assert.equal(retryableRecordingStorageError({ $metadata: { httpStatusCode: 403 } }), false);
  assert.equal(retryableRecordingStorageError(new Error('bad checksum')), false);
  assert.equal(validEvidenceHandle({ id: randomUUID(), token: randomUUID() }), true);
  assert.equal(validEvidenceHandle({ id: 'not-a-run', token: randomUUID() }), false);
});

void test('a missing transferred capture keeps the known outcome and completes its evidence before releasing ownership', async () => {
  const calls: string[] = [];
  let release!: () => void;
  let started!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const pending = new Promise<void>((resolve) => {
    started = resolve;
  });
  const owner = {
    handle: { id: randomUUID(), token: randomUUID() },
    repository: {
      outcome: async (_handle: unknown, outcome: RunEvidenceOutcome) => {
        calls.push(outcome.state);
      },
      unavailable: async (_handle: unknown, reason: string) => {
        calls.push(reason);
        started();
        await gate;
      },
      release: () => {
        calls.push('release');
      },
    } as unknown as RunEvidenceRepository,
  };
  const completed = completeRunEvidence(owner, { state: 'succeeded' }, undefined, 'serialization_failed');
  try {
    await pending;
    assert.deepEqual(calls, ['succeeded', 'serialization_failed']);
  } finally {
    release();
  }
  await completed;
  assert.deepEqual(calls, ['succeeded', 'serialization_failed', 'release']);
});

void test('an outcome-write failure does not suppress a known missing recording', async (t) => {
  const diagnostics = t.mock.method(console, 'error', () => {});
  const calls: string[] = [];
  const owner = {
    handle: { id: randomUUID(), token: randomUUID() },
    repository: {
      outcome: async () => {
        calls.push('outcome');
        throw new Error('outcome write failed');
      },
      unavailable: async (_handle: unknown, reason: string) => {
        calls.push(reason);
      },
      release: () => {
        calls.push('release');
      },
    } as unknown as RunEvidenceRepository,
  };
  await completeRunEvidence(owner, { state: 'succeeded' }, 'affected-execution', 'serialization_failed');
  assert.deepEqual(calls, ['outcome', 'serialization_failed', 'release']);
  assert.equal(diagnostics.mock.calls[0]?.arguments[1]?.correlationId, 'affected-execution');
});

void test('a still-running processor never receives a fabricated terminal outcome', async () => {
  const outcomes: RunEvidenceOutcome[] = [];
  const unavailableReasons: string[] = [];
  const processor = fakeProcessor([], async () => {
    throw new Error('observation lost');
  });
  Object.defineProperty(processor.processor, 'isRunning', { value: true });
  const repository = {
    outcome: async (_handle: unknown, outcome: RunEvidenceOutcome) => {
      outcomes.push(outcome);
    },
    unavailable: async (_handle: unknown, reason: string) => {
      unavailableReasons.push(reason);
    },
    release: () => {},
  } as unknown as RunEvidenceRepository;
  const session = new ExecutionSession(processor, {
    recording: true,
    evidence: metadata,
    beginEvidence: () => ({ handle: { id: randomUUID(), token: randomUUID() }, repository }),
  });
  const result = await session.run();
  await result.evidenceCompletion;
  assert.equal(outcomes[0]?.state, 'unknown');
  assert.equal(result.recorder, null);
  assert.deepEqual(unavailableReasons, ['capture_incomplete']);
});

void test('unfinished capture is withheld even when durable metadata is disabled', async () => {
  const processor = fakeProcessor([], async () => {
    throw new Error('observation lost');
  });
  Object.defineProperty(processor.processor, 'isRunning', { value: true });
  const result = await new ExecutionSession(processor, { recording: true }).run();
  assert.equal(result.status, 'failed');
  assert.equal(result.recorder, null);
  assert.equal(result.evidenceHandle, undefined);
});

void test('slow or failing asynchronous metadata never holds the execution result', { timeout: 5_000 }, async (t) => {
  t.mock.method(console, 'error', () => {});
  let release!: () => void, entered!: () => void;
  const gate = new Promise<void>((resolve) => {
      release = resolve;
    }),
    started = new Promise<void>((resolve) => {
      entered = resolve;
    });
  t.after(() => release());
  const repository = {
    outcome: async () => {
      entered();
      await gate;
    },
    release: () => {},
  } as unknown as RunEvidenceRepository;
  const session = new ExecutionSession(
    fakeProcessor([], async () => {}),
    {
      recording: true,
      evidence: metadata,
      beginEvidence: () => ({ handle: { id: randomUUID(), token: randomUUID() }, repository }),
    },
  );
  const result = await session.run();
  assert.equal(result.status, 'succeeded');
  await started;
  release();
  await result.evidenceCompletion;
  const rejected = new ExecutionSession(
    fakeProcessor([], async () => {}),
    {
      recording: true,
      evidence: metadata,
      beginEvidence: () => ({
        handle: { id: randomUUID(), token: randomUUID() },
        registration: deferEvidenceWork(async () => {
          throw new Error('offline');
        }),
      }),
    },
  );
  const success = await rejected.run();
  assert.equal(success.status, 'succeeded');
  await success.evidenceCompletion;
});

void test('repeated missing child captures enqueue one update after registration', { timeout: 5_000 }, async (t) => {
  let register!: () => void;
  const registration = new Promise<void>((resolve) => {
    register = resolve;
  });
  t.after(() => register());
  let updates = 0;
  const owner = {
    handle: { id: randomUUID(), token: randomUUID() },
    registration,
    repository: {
      childIncomplete: async () => {
        updates++;
      },
    } as unknown as RunEvidenceRepository,
  };
  const pending = Array.from({ length: 100 }, () => incompleteChildEvidence(owner));
  assert.equal(updates, 0);
  register();
  await Promise.all(pending);
  assert.equal(updates, 1);
});

void test('an outcome shares its registration slot and leaves the other writer free', { timeout: 5_000 }, async () => {
  const calls: string[] = [];
  const release = createDeferred<void>();
  const registration = deferEvidenceWork(async () => {
    calls.push('registration');
    await release.promise;
  });
  const repository = {
    outcome: async () => {
      calls.push('outcome');
    },
    release: () => {},
  } as unknown as RunEvidenceRepository;
  const owner = { handle: { id: randomUUID(), token: randomUUID() }, registration, repository };
  const completion = completeRunEvidence(owner, { state: 'succeeded' });
  const unavailable = deferEvidenceWork(
    async () => {
      await completion;
      calls.push('unavailable');
    },
    { after: completion },
  );
  const independent = deferEvidenceWork(async () => {
    calls.push('independent');
  });
  const drained = flushEvidenceWork();
  try {
    await waitForImmediate();
    assert.deepEqual(calls, ['registration', 'independent']);
    assert.equal(pendingEvidenceWorkCount(), 1);
  } finally {
    release.resolve();
    await drained;
  }
  assert.deepEqual(calls, ['registration', 'independent', 'outcome', 'unavailable']);
  assert.equal(pendingEvidenceWorkCount(), 0);
  await Promise.all([unavailable, independent]);
});

void test('metadata overlaps two writes, drains follow-up work and survives a failed job', async () => {
  const calls: string[] = [];
  const release = createDeferred<void>();
  const failure = deferEvidenceWork(async () => {
    calls.push('blocked');
    await release.promise;
    throw new Error('expected failure');
  });
  const rejected = assert.rejects(failure, /expected failure/);
  void deferEvidenceWork(async () => {
    calls.push('parent');
    void deferEvidenceWork(async () => {
      calls.push('child');
    });
    await release.promise;
  });
  const drained = flushEvidenceWork();
  try {
    await waitForImmediate();
    await waitForImmediate();
    assert.deepEqual(calls, ['blocked', 'parent']);
    assert.equal(pendingEvidenceWorkCount(), 3);
  } finally {
    release.resolve();
    await drained;
  }
  await rejected;
  assert.deepEqual(calls, ['blocked', 'parent', 'child']);
  assert.equal(pendingEvidenceWorkCount(), 0);
});

void test('collecting receipts leave both writers free and flush without waiting for the timer', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const calls: string[] = [];
  const receipt = deferEvidenceWork(
    async () => {
      calls.push('receipt');
    },
    { collectForMs: 100 },
  );
  const release = createDeferred<void>();
  const writes = ['registration', 'outcome'].map((name) =>
    deferEvidenceWork(async () => {
      calls.push(name);
      await release.promise;
    }),
  );
  try {
    await waitForImmediate();
    assert.deepEqual(calls, ['registration', 'outcome']);
    assert.equal(pendingEvidenceWorkCount(), 3);
  } finally {
    release.resolve();
    await flushEvidenceWork();
  }
  await Promise.all([...writes, receipt]);
  t.mock.timers.tick(100);
  await waitForImmediate();
  assert.deepEqual(calls, ['registration', 'outcome', 'receipt']);
  assert.equal(pendingEvidenceWorkCount(), 0);
});

void test('deferred raw captures stay count-bounded without serializing in admission', async (t) => {
  t.mock.method(console, 'warn', () => {});
  t.mock.method(console, 'error', () => {});
  const store = createWorkflowRecordingQueue({ maxPendingWrites: 0 });
  let accepted = 0,
    serialized = 0;
  for (let i = 0; i < 100; i++)
    if (
      store.enqueuePersistence(
        async () => {
          serialized++;
        },
        undefined,
        0,
        { deferredCapture: 'root' },
      )
    )
      accepted++;
  assert.equal(serialized, 0);
  assert.equal(accepted, 65, 'one scheduled write and 64 deferred captures');
  await store.flush();
  assert.equal(serialized, accepted);
});
void test('accepted recording captures survive disabling recording without bypassing queue limits', async (t) => {
  t.mock.method(console, 'warn', () => {});
  t.mock.method(console, 'error', () => {});
  await withScopedEnv(['RIVET_RECORDINGS_ENABLED'], { RIVET_RECORDINGS_ENABLED: 'false' }, async () => {
    const store = createWorkflowRecordingQueue({ maxPendingWrites: 1 });
    let saved = 0;
    const persist = async () => {
      saved++;
    };
    assert.equal(store.enqueuePersistence(persist), false);
    const accepted = { deferredCapture: 'root', acceptedEvidence: true } as const;
    assert.equal(store.enqueuePersistence(persist, undefined, 0, accepted), true);
    assert.equal(store.enqueuePersistence(persist, undefined, 0, accepted), true);
    assert.equal(store.enqueuePersistence(persist, undefined, 0, accepted), false);
    assert.equal(saved, 0);
    await store.flush();
    assert.equal(saved, 2);
  });
});

void test('retained-payload budget bounds queued memory even when the count limit is unlimited', async (t) => {
  t.mock.method(console, 'warn', () => {});
  t.mock.method(console, 'error', () => {});
  const store = createWorkflowRecordingQueue({ maxPendingWrites: 0 });
  assert.equal(
    store.enqueuePersistence(async () => {}, undefined, 200 * 1024 * 1024),
    true,
  );
  assert.equal(
    store.enqueuePersistence(async () => {}, undefined, 100 * 1024 * 1024),
    false,
  );
  await store.flush();
  assert.equal(
    store.enqueuePersistence(async () => {}, undefined, 200 * 1024 * 1024),
    true,
  );
  await store.flush();
});
