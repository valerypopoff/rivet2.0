import assert from 'node:assert/strict';
import test from 'node:test';
import { configureAppSettingsBackendForTests } from '../app-settings/settings-repository.js';
import { reportRecordingFailure } from '../routes/workflows/recording-diagnostics.js';
import { runRecordingsSettingsRepository } from '../routes/workflows/recordings-config.js';
import { createWorkflowRecordingQueue } from '../routes/workflows/recording-persistence-queue.js';
import { createWorkflowRecordingStore } from '../routes/workflows/recordings-store.js';
import { createDeferred } from './helpers/managed-backend-harness.js';
import { InMemoryAppSettingsBackend } from './helpers/memory-settings-backend.js';
import { setImmediate as waitForImmediate } from 'node:timers/promises';

const storageCallbacks = {
  async rebuildIndex() {},
  async cleanupStorage() {},
  async setSchemaVersion() {},
  async resetDatabaseForTests() {},
};

for (const asynchronous of [false, true])
  void test(`recording jobs allow fresh I/O after ${asynchronous ? 'asynchronous' : 'synchronous'} writes`, async () => {
    const store = createWorkflowRecordingQueue({ maxPendingWrites: 3 });
    const calls: string[] = [];
    for (let index = 1; index <= 3; index++) {
      assert.equal(
        store.enqueuePersistence(
          async () => {
            if (index === 1 && asynchronous) await waitForImmediate();
            calls.push(String(index));
            if (index === 1) setImmediate(() => calls.push('I/O'));
          },
          undefined,
          0,
          { acceptedEvidence: true },
        ),
        true,
      );
    }
    await store.flush();
    assert.deepEqual(calls, ['1', 'I/O', '2', '3']);
  });

void test('discarding pending queue work finalizes its payload exactly once without starting it', async () => {
  const store = createWorkflowRecordingQueue({ maxPendingWrites: 1 });
  let started = 0;
  let finalized = 0;
  assert.equal(
    store.enqueuePersistence(
      async () => {
        started++;
      },
      undefined,
      100,
      {
        acceptedEvidence: true,
        finalize: () => {
          finalized++;
        },
      },
    ),
    true,
  );
  await store.resetForTests();
  await store.resetForTests();
  assert.equal(started, 0);
  assert.equal(finalized, 1);
});

test('recordings store reuses storage initialization for the same root and resets on root changes', async () => {
  const initializedRoots: string[] = [];
  const store = createWorkflowRecordingStore({
    async rebuildIndex(root) {
      initializedRoots.push(`rebuild:${root}`);
    },
    async cleanupStorage() {
      initializedRoots.push('cleanup');
    },
    async setSchemaVersion(version) {
      initializedRoots.push(`schema:${version}`);
    },
    async resetDatabaseForTests() {},
  });

  await store.ensureStorage('/tmp/workflows-a');
  await store.ensureStorage('/tmp/workflows-a');
  await store.ensureStorage('/tmp/workflows-b');

  assert.deepEqual(initializedRoots, [
    'rebuild:/tmp/workflows-a',
    'schema:2',
    'cleanup',
    'rebuild:/tmp/workflows-b',
    'schema:2',
    'cleanup',
  ]);
});

test('offline migration can rebuild a recording index without applying retention cleanup', async () => {
  const calls: string[] = [];
  const store = createWorkflowRecordingStore({
    async rebuildIndex() {
      calls.push('rebuild');
    },
    async cleanupStorage() {
      calls.push('cleanup');
    },
    async setSchemaVersion() {
      calls.push('schema');
    },
    async resetDatabaseForTests() {},
  });
  await store.ensureStorage('/frozen-recordings', { skipCleanup: true });
  assert.deepEqual(calls, ['rebuild', 'schema']);
});

test('recordings store reruns cleanup when a second cleanup request arrives mid-flight', async () => {
  let cleanupCount = 0;
  const firstCleanup = createDeferred<void>();
  const store = createWorkflowRecordingStore({
    async rebuildIndex() {},
    async cleanupStorage() {
      cleanupCount += 1;
      if (cleanupCount === 1) {
        await firstCleanup.promise;
      }
    },
    async setSchemaVersion() {},
    async resetDatabaseForTests() {},
  });

  store.scheduleCleanup();
  store.scheduleCleanup();
  firstCleanup.resolve();
  await store.flush();

  assert.equal(cleanupCount, 2);
});

test('recording queue starts asynchronously and drains in FIFO order without a flush', { timeout: 5_000 }, async () => {
  const queue = createWorkflowRecordingQueue({ maxPendingWrites: 0 });
  const persisted: string[] = [];
  const finished = createDeferred<void>();
  assert.equal(
    queue.enqueuePersistence(async () => {
      persisted.push('first');
    }),
    true,
  );
  assert.equal(
    queue.enqueuePersistence(async () => {
      persisted.push('second');
      finished.resolve();
    }),
    true,
  );
  assert.deepEqual(persisted, []);
  await finished.promise;
  assert.deepEqual(persisted, ['first', 'second']);
});

test('recordings store flush starts scheduled work and waits for persistence and cleanup', async () => {
  const persistence = createDeferred<void>();
  const cleanup = createDeferred<void>();
  const events: string[] = [];
  const store = createWorkflowRecordingStore({
    ...storageCallbacks,
    maxPendingWrites: 0,
    async cleanupStorage() {
      events.push('cleanup-started');
      await cleanup.promise;
      events.push('cleanup-finished');
    },
  });
  assert.equal(
    store.enqueuePersistence(async () => {
      events.push('persistence-started');
      await persistence.promise;
      events.push('persistence-finished');
      store.scheduleCleanup();
    }),
    true,
  );
  let flushed = false;
  const flushPromise = store.flush().then(() => {
    flushed = true;
  });
  await Promise.resolve();
  assert.deepEqual(events, ['persistence-started']);
  assert.equal(flushed, false);
  persistence.resolve();
  await waitForImmediate();
  assert.deepEqual(events, ['persistence-started', 'persistence-finished', 'cleanup-started']);
  assert.equal(flushed, false);
  cleanup.resolve();
  await flushPromise;
  assert.deepEqual(events, ['persistence-started', 'persistence-finished', 'cleanup-started', 'cleanup-finished']);
  assert.equal(flushed, true);
});

for (const phase of ['scheduled', 'active']) {
  test(`recording queue admits one pending write behind a ${phase} write`, async () => {
    const queue = createWorkflowRecordingQueue();
    const first = createDeferred<void>();
    const persisted: string[] = [];
    await configureAppSettingsBackendForTests(new InMemoryAppSettingsBackend());
    try {
      await runRecordingsSettingsRepository.initialize();
      await runRecordingsSettingsRepository.update((value) => ({ ...value, maxPendingWrites: 1 }));
      await queue.initializeQueuePolicy();
      assert.equal(queue.getPersistenceMetrics().maxPendingWrites, 1);
      assert.equal(
        queue.enqueuePersistence(async () => {
          persisted.push('first');
          await first.promise;
        }),
        true,
      );
      if (phase === 'active') await waitForImmediate();
      assert.deepEqual(persisted, phase === 'active' ? ['first'] : []);
      const enqueue = (id: string) =>
        queue.enqueuePersistence(async () => {
          persisted.push(id);
        });
      assert.equal(enqueue('second'), true);
      assert.equal(enqueue('third'), false);
    } finally {
      first.resolve();
      await queue.flush();
      queue.disposeQueuePolicy();
      await configureAppSettingsBackendForTests(null);
    }
    assert.deepEqual(persisted, ['first', 'second']);
  });
}

test('recordings store reset cancels a pending persistence worker start', async () => {
  let taskRan = false;
  let resetCount = 0;
  const store = createWorkflowRecordingStore({
    ...storageCallbacks,
    maxPendingWrites: 0,
    async resetDatabaseForTests() {
      resetCount++;
    },
  });
  assert.equal(
    store.enqueuePersistence(async () => {
      taskRan = true;
    }),
    true,
  );
  await store.resetForTests();
  await waitForImmediate();
  assert.equal(taskRan, false);
  assert.equal(resetCount, 1);
});

test('queue observations remain readable without a serving policy while admission stays closed', async () => {
  const store = createWorkflowRecordingQueue();
  assert.deepEqual(store.getPersistenceMetrics(), { activeWrites: 0, pendingWrites: 0, maxPendingWrites: null });
  assert.throws(() => store.enqueuePersistence(async () => {}), /not initialized/);
  const path = '/observation/settings.json';
  await store.initializeQueuePolicy({
    descriptor: { getPath: () => path },
    read: async () => ({ path, value: { maxPendingWrites: 2 } }),
    subscribe: () => () => {},
  });
  let saved = 0;
  assert.equal(
    store.enqueuePersistence(async () => {
      saved++;
    }),
    true,
  );
  assert.equal(store.getPersistenceMetrics().maxPendingWrites, 2);
  store.disposeQueuePolicy();
  assert.deepEqual(store.getPersistenceMetrics(), { activeWrites: 0, pendingWrites: 1, maxPendingWrites: null });
  assert.throws(() => store.enqueuePersistence(async () => {}), /not initialized/);
  await store.flush();
  assert.equal(saved, 1);
  assert.equal(store.getPersistenceMetrics().pendingWrites, 0);
});

test('queue policy seeds unchanged settings, follows newer notifications and ignores disposed generations', async () => {
  const store = createWorkflowRecordingQueue();
  assert.throws(() => store.enqueuePersistence(async () => {}), /not initialized/);
  type Snapshot = { path: string; value: { maxPendingWrites: number } };
  const listeners: Array<(snapshot: Snapshot) => void> = [];
  let resolve!: (snapshot: Snapshot) => void;
  let unsubscribed = 0;
  let currentPath = '/first/settings.json';
  const source = {
    descriptor: { getPath: () => currentPath },
    read: () =>
      new Promise<Snapshot>((done) => {
        resolve = done;
      }),
    subscribe: (listener: (snapshot: Snapshot) => void) => {
      listeners.push(listener);
      return () => {
        unsubscribed++;
      };
    },
  };
  const first = store.initializeQueuePolicy(source);
  listeners[0]!({ path: currentPath, value: { maxPendingWrites: 2 } });
  resolve({ path: currentPath, value: { maxPendingWrites: 9 } });
  await first;
  assert.equal(store.getPersistenceMetrics().maxPendingWrites, 2, 'a late initial read cannot undo a newer update');
  listeners[0]!({ path: '/other/settings.json', value: { maxPendingWrites: 50 } });
  assert.equal(store.getPersistenceMetrics().maxPendingWrites, 2);
  listeners[0]!({ path: currentPath, value: { maxPendingWrites: 1 } });
  assert.equal(store.getPersistenceMetrics().maxPendingWrites, 1);
  store.disposeQueuePolicy();
  currentPath = '/second/settings.json';
  const second = store.initializeQueuePolicy(source);
  resolve({ path: currentPath, value: { maxPendingWrites: 0 } });
  await second;
  listeners[0]!({ path: '/first/settings.json', value: { maxPendingWrites: 10 } });
  assert.equal(
    store.getPersistenceMetrics().maxPendingWrites,
    0,
    'an unchanged initial read still seeds the new owner',
  );
  store.disposeQueuePolicy();
  assert.equal(unsubscribed, 2);
});

test('failed or disposed policy initialization cannot reopen admission or replace a newer owner', async () => {
  const store = createWorkflowRecordingQueue();
  const path = '/settings.json';
  let resolve!: (value: { path: string; value: { maxPendingWrites: number } }) => void;
  let fail = true;
  const source = {
    descriptor: { getPath: () => path },
    read: async () => {
      if (fail) throw new Error('read failed');
      return { path, value: { maxPendingWrites: 4 } };
    },
    subscribe: () => () => {},
  };
  await assert.rejects(store.initializeQueuePolicy(source), /read failed/);
  assert.throws(() => store.enqueuePersistence(async () => {}), /not initialized/);
  const pendingSource = {
    ...source,
    read: () =>
      new Promise<{ path: string; value: { maxPendingWrites: number } }>((done) => {
        resolve = done;
      }),
  };
  const pending = store.initializeQueuePolicy(pendingSource);
  store.disposeQueuePolicy();
  fail = false;
  await store.initializeQueuePolicy(source);
  resolve({ path, value: { maxPendingWrites: 100 } });
  await assert.rejects(pending, /disposed/);
  assert.equal(store.getPersistenceMetrics().maxPendingWrites, 4);
  store.disposeQueuePolicy();
});

test('a temporary retention failure cannot discard the first recording or invalidate its index', async (t) => {
  const startup: string[] = [];
  let fail = true;
  let saved = 0;
  const reports: unknown[] = [];
  t.mock.method(console, 'error', (...args: unknown[]) => {
    reports.push(args);
    throw new Error('logging failed');
  });
  const store = createWorkflowRecordingStore({
    ...storageCallbacks,
    maxPendingWrites: 2,
    async rebuildIndex(root) {
      startup.push(`rebuild:${root}`);
    },
    async setSchemaVersion(version) {
      startup.push(`schema:${version}`);
    },
    async cleanupStorage() {
      startup.push('cleanup');
      if (fail) throw new Error('cleanup policy unavailable');
    },
  });
  await store.ensureStorage('/recordings');
  await store.ensureStorage('/recordings');
  assert.deepEqual(startup, ['rebuild:/recordings', 'schema:2', 'cleanup']);
  assert.equal(
    store.enqueuePersistence(async () => {
      saved++;
    }),
    true,
  );
  await store.flush();
  assert.equal(saved, 1);
  assert.equal(reports.length, 1);
  store.scheduleCleanup();
  await store.flush();
  assert.equal(reports.length, 2);
  fail = false;
  await store.ensureStorage('/recordings');
  store.scheduleCleanup();
  await store.flush();
  assert.deepEqual(startup, ['rebuild:/recordings', 'schema:2', 'cleanup', 'cleanup', 'cleanup']);
  assert.equal(reports.length, 2);
});

test('concurrent first writers wait for initial cleanup before publishing retention holds', async () => {
  let finish!: () => void;
  const cleanup = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const store = createWorkflowRecordingStore({
    ...storageCallbacks,
    maxPendingWrites: 1,
    cleanupStorage: () => cleanup,
  });
  let ready = 0;
  const first = store.ensureStorage('/ordered-recordings').then(() => {
    ready++;
  });
  const second = store.ensureStorage('/ordered-recordings').then(() => {
    ready++;
  });
  await waitForImmediate();
  assert.equal(ready, 0);
  finish();
  await Promise.all([first, second]);
  assert.equal(ready, 2);
});

test('recording diagnostics retain bounded identifiers without arbitrary error or context contents', (t) => {
  const reports: unknown[][] = [];
  t.mock.method(console, 'error', (...args: unknown[]) => {
    reports.push(args);
  });
  reportRecordingFailure(new Error('sensitive prompt and API key'), {
    projectId: 'p'.repeat(300),
    correlationId: 'correlation\nforged',
    phase: 'persistence',
    ...{ unexpected: 'secret' },
  });
  const text = JSON.stringify(reports);
  assert.doesNotMatch(text, /sensitive|API key|secret|unexpected|\\n/);
  assert.equal((reports[0]![1] as { projectId: string }).projectId.length, 160);
  assert.match(text, /correlationforged/);
});

for (const field of ['name', 'message'] as const) {
  test(`recording diagnostics cannot throw when an error ${field} accessor fails`, () => {
    const error = new Error('notification failed');
    Object.defineProperty(error, field, {
      get() {
        throw new Error('error inspection failed');
      },
    });
    assert.doesNotThrow(() => reportRecordingFailure(error, { phase: 'notification' }));
  });
}

test('recording diagnostics cannot throw when the logger fails', (t) => {
  t.mock.method(console, 'error', () => {
    throw new Error('logging failed');
  });
  assert.doesNotThrow(() => reportRecordingFailure(new Error('notification failed')));
});

void test('failed writes, reporting and finalizers cannot interrupt the next accepted recording or its cleanup', async (t) => {
  const store = createWorkflowRecordingQueue({ maxPendingWrites: 2 });
  t.mock.method(console, 'error', () => {
    throw new Error('logging failed');
  });
  let saved = 0;
  const finalized: string[] = [];
  assert.equal(
    store.enqueuePersistence(
      async () => {
        throw new Error('write failed');
      },
      undefined,
      0,
      {
        finalize: () => {
          finalized.push('failed');
          throw new Error('finalizer failed');
        },
      },
    ),
    true,
  );
  assert.equal(
    store.enqueuePersistence(
      async () => {
        saved++;
      },
      undefined,
      0,
      { finalize: () => finalized.push('saved') },
    ),
    true,
  );
  await store.flush();
  assert.equal(saved, 1);
  assert.deepEqual(finalized, ['failed', 'saved']);
  await store.flush();
  assert.deepEqual(finalized, ['failed', 'saved'], 'Settled jobs must be finalized exactly once.');
  assert.equal(store.getPersistenceMetrics().pendingWrites, 0);
});

test('a full recording queue returns rejection even when warning output fails', async (t) => {
  const store = createWorkflowRecordingQueue({ maxPendingWrites: 1 });
  t.mock.method(console, 'warn', () => {
    throw new Error('logging failed');
  });
  t.mock.method(console, 'error', () => {
    throw new Error('logging failed');
  });
  let saved = 0;
  assert.equal(
    store.enqueuePersistence(async () => {
      saved++;
    }),
    true,
  );
  assert.equal(
    store.enqueuePersistence(async () => {
      saved++;
    }),
    true,
  );
  try {
    assert.equal(
      store.enqueuePersistence(async () => {
        saved++;
      }),
      false,
    );
  } finally {
    await store.flush();
  }
  assert.equal(saved, 2);
});
