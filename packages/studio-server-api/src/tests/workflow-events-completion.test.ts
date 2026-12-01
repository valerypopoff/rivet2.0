import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  createWorkflowEventRunTracker,
  WorkflowEventCompletionQueue,
  type WorkflowEventRunCompletion,
} from '../../../studio-server-shared/workflow-event-completion.js';
import type { EncodedWorkflowEvent, RootRunCompletion } from '@valerypopoff/rivet2-node';
import { createEditorWorkflowEventClient } from '../../../studio-server-executor/src/workflowEvents.mjs';
import type { Pool } from 'pg';
import { WorkflowEventStore } from '../workflow-events/store.js';

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
const event = (processId = 'p'): EncodedWorkflowEvent => ({
  operationId: JSON.stringify(['root', 'graph', processId, 0]),
  eventName: 'test',
  payload: '{}',
  metadata: {
    rootRunId: 'root',
    rootProjectId: 'project',
    projectId: 'child',
    graphRunId: 'graph',
    processId,
    splitIndex: 0,
    graphId: 'graph',
    nodeId: 'node',
    projectName: 'Child',
    graphName: 'Main',
    nodeName: 'Event',
  },
});
const completion = {
  execution: { rootRunId: 'root', projectId: 'project', graphRunId: 'root-graph', graphId: 'main' },
  status: 'succeeded',
  durationMs: 12.5,
} as RootRunCompletion;
const receipt = (item: EncodedWorkflowEvent) => ({
  operationId: item.operationId,
  eventId: '12345678-1234-1234-1234-123456789abc',
  recordedAt: '2026-12-01T00:00:00.123456Z',
  error: null,
});
const storedCompletion: WorkflowEventRunCompletion = {
  rootRunId: completion.execution.rootRunId,
  rootProjectId: completion.execution.projectId!,
  result: 'successful',
  durationMs: completion.durationMs,
  lastRecordedAt: receipt(event()).recordedAt,
  unresolvedOperations: [],
  unresolvedOverflow: false,
};
const storedRow = {
  source: 'test',
  root_project_id: storedCompletion.rootProjectId,
  root_run_id: storedCompletion.rootRunId,
  result: storedCompletion.result,
  duration_ms: storedCompletion.durationMs,
};

for (const phase of ['setup', 'duplicate insert'] as const) {
  for (const interruption of ['cancellation', 'deadline'] as const) {
    test(
      `completion ${interruption} during ${phase} prevents further SQL without releasing active work`,
      { timeout: 5000 },
      async (t) => {
        let now = 1000;
        t.mock.method(Date, 'now', () => now);
        const entered = deferred();
        const release = deferred();
        t.after(release.resolve);
        const owner = new AbortController();
        const statements: string[] = [];
        let released = false;
        let settled = false;
        const pool = {
          async connect() {
            return {
              async query(sql: string) {
                const operation = sql.startsWith('SELECT set_config')
                  ? 'setup'
                  : sql.startsWith('INSERT')
                    ? 'insert'
                    : 'lookup';
                statements.push(operation);
                if (operation === (phase === 'setup' ? 'setup' : 'insert')) {
                  entered.resolve();
                  await release.promise;
                }
                return { rows: operation === 'lookup' ? [storedRow] : [], rowCount: 0 };
              },
              release() {
                released = true;
              },
            };
          },
        } as unknown as Pool;
        const store = new WorkflowEventStore(pool, pool, 30);
        const pending = store.completeRun(storedCompletion, 'test', owner.signal).finally(() => {
          settled = true;
        });
        const rejected = assert.rejects(
          pending,
          interruption === 'cancellation' ? /cancelled during SQL/ : /timed out/,
        );
        await entered.promise;
        if (interruption === 'cancellation') owner.abort(new Error('cancelled during SQL'));
        else now += 3001;
        await new Promise<void>((resolve) => setImmediate(resolve));
        assert.equal(settled, false, 'Dispatched SQL must settle before its caller is released');
        assert.equal(released, false);
        assert.equal(store.completions.active, 1);
        assert.equal(store.writes.active, 1);
        assert.ok(store.completions.bytes > 0 && store.writes.bytes > 0);
        release.resolve();
        await rejected;
        assert.deepEqual(statements, phase === 'setup' ? ['setup'] : ['setup', 'insert']);
        assert.equal(released, true);
        assert.equal(store.completions.active + store.writes.active, 0);
        assert.equal(store.completions.bytes + store.writes.bytes, 0);
      },
    );
  }
}

test('duplicate completion lookup uses the remaining original deadline', async (t) => {
  let now = 1000;
  t.mock.method(Date, 'now', () => now);
  const timeouts: unknown[] = [];
  const pool = {
    async connect() {
      return {
        async query(sql: string, values: unknown[]) {
          if (sql.startsWith('SELECT set_config')) timeouts.push(values[0]);
          if (sql.startsWith('INSERT')) now += 2300;
          return { rows: sql.startsWith('SELECT source') ? [storedRow] : [], rowCount: 0 };
        },
        release() {},
      };
    },
  } as unknown as Pool;
  await new WorkflowEventStore(pool, pool, 30).completeRun(storedCompletion, 'test');
  assert.deepEqual(timeouts, ['2000', '700']);
});

test('one root result waits for accepted appends and includes child events', async () => {
  const release = deferred();
  const sent: unknown[] = [];
  const tracker = createWorkflowEventRunTracker((value) => {
    sent.push(value);
  });
  const append = tracker.wrap(async (value) => {
    await release.promise;
    return receipt(value);
  });
  const pending = append(event(), 3000);
  tracker.complete(completion);
  assert.deepEqual(sent, []);
  release.resolve();
  await pending;
  assert.deepEqual(sent, [
    {
      rootRunId: 'root',
      rootProjectId: 'project',
      result: 'successful',
      durationMs: 12.5,
      lastRecordedAt: '2026-12-01T00:00:00.123456Z',
      unresolvedOperations: [],
      unresolvedOverflow: false,
    },
  ]);
  tracker.complete({ ...completion, status: 'failed' });
  assert.equal(sent.length, 1);
  assert.equal((await append(event('late'), 3000)).error?.outcome, 'rejected');
});

test('disabled/rejected events and unused roots do not enqueue completions', async () => {
  let delivered = 0;
  const tracker = createWorkflowEventRunTracker(() => {
    delivered++;
  });
  const append = tracker.wrap(async (value) => ({
    ...receipt(value),
    eventId: null,
    recordedAt: null,
    error: { code: 'unavailable', message: 'disabled', outcome: 'rejected' },
  }));
  await append(event(), 3000);
  tracker.complete(completion);
  createWorkflowEventRunTracker(() => {
    delivered++;
  }).complete(completion);
  assert.equal(delivered, 0);
});

test('receipt precision is preserved while the latest timestamp is compared canonically', async () => {
  const delivered: Array<{ lastRecordedAt: string | null }> = [];
  const tracker = createWorkflowEventRunTracker((value) => delivered.push(value));
  for (const fraction of ['123999', '123', '1239', '12340']) {
    const recordedAt = `2026-12-01T00:00:00.${fraction}Z`;
    const result = await tracker.wrap(async (value) => ({ ...receipt(value), recordedAt }))(event(fraction), 3000);
    assert.equal(result.recordedAt, recordedAt);
  }
  tracker.complete(completion);
  assert.deepEqual(
    delivered.map((value) => value.lastRecordedAt),
    ['2026-12-01T00:00:00.123999Z'],
  );
});

test(
  'closing the editor transport preserves accepted appends without reopening completion delivery',
  { timeout: 5000 },
  async (t) => {
    const entered = deferred();
    const release = deferred();
    let calls = 0;
    t.mock.method(globalThis, 'fetch', async (_url: unknown, init: RequestInit) => {
      calls++;
      const item = JSON.parse(String(init.body)) as EncodedWorkflowEvent;
      entered.resolve();
      await release.promise;
      return new Response(JSON.stringify(receipt(item)), { status: 200 });
    });
    const client = createEditorWorkflowEventClient(new URL('http://localhost'), () => ({}));
    const signal = new AbortController().signal;
    try {
      const service = client.createRunService();
      const pending = service.sink.append('test', {}, event().metadata, signal);
      await entered.promise;
      await client.close();
      release.resolve();
      assert.equal((await pending).error, null);
      service.complete(completion);
      // Completion dispatch is detached; give a wrongly reopened queue its turn.
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      assert.equal(calls, 1);
      const rejected = await client.createRunService().sink.append('test', {}, event('late').metadata, signal);
      assert.equal(rejected.error?.outcome, 'rejected');
      assert.equal(calls, 1);
    } finally {
      release.resolve();
      await client.close();
    }
  },
);

test('malformed acknowledgements remain uncertain rather than becoming cleanup proof', async () => {
  const sent: WorkflowEventRunCompletion[] = [];
  const tracker = createWorkflowEventRunTracker((value) => {
    sent.push(value);
  });
  const result = await tracker.wrap(async (value) => ({ ...receipt(value), eventId: 'invalid' }))(event(), 3000);
  assert.equal(result.error?.outcome, 'unknown');
  tracker.complete(completion);
  assert.equal(sent[0]!.lastRecordedAt, null);
  assert.deepEqual(sent[0]!.unresolvedOperations, [event().operationId]);
});

test('uncertain receipts stay bounded and retain uncertainty on overflow', async () => {
  const delivered: WorkflowEventRunCompletion[] = [];
  const tracker = createWorkflowEventRunTracker((value) => {
    delivered.push(value);
  });
  const append = tracker.wrap(async () => {
    throw new Error('lost acknowledgement');
  });
  for (let i = 0; i < 40; i++) await assert.rejects(append(event(`p${i}`), 3000));
  tracker.complete({ ...completion, status: 'failed' });
  assert.equal(delivered[0]!.unresolvedOperations.length, 32);
  assert.equal(delivered[0]!.unresolvedOverflow, true);
  assert.equal(delivered[0]!.result, 'failed');
});

test('mismatched roots cannot borrow completion and observer failures do not alter receipts', async () => {
  let count = 0;
  const tracker = createWorkflowEventRunTracker(() => {
    count++;
  });
  await tracker.wrap(async (value) => receipt(value))(event(), 3000);
  tracker.complete({ ...completion, execution: { ...completion.execution, rootRunId: 'other' } } as RootRunCompletion);
  assert.equal(count, 0);
  const broken = createWorkflowEventRunTracker(() => {
    throw new Error('observer');
  });
  await broken.wrap(async (value) => receipt(value))(event(), 3000);
  assert.doesNotThrow(() => broken.complete(completion));
});

test('completion queue counts active work against its capacity and drains', { timeout: 5000 }, async (t) => {
  const release = deferred();
  t.after(release.resolve);
  const entered = deferred();
  const reports: string[] = [];
  let calls = 0;
  const queue = new WorkflowEventCompletionQueue(
    async () => {
      calls++;
      entered.resolve();
      await release.promise;
    },
    (reason) => {
      reports.push(reason);
    },
  );
  assert.equal(queue.enqueue('first', 100), true);
  await entered.promise;
  for (let i = 1; i < 256; i++) assert.equal(queue.enqueue('next', 100), true);
  assert.equal(queue.enqueue('overflow', 100), false);
  assert.equal(queue.pending, 256);
  assert.equal(queue.bytes, 25600);
  release.resolve();
  await queue.close();
  assert.equal(calls, 256);
  assert.equal(queue.pending, 0);
  assert.equal(queue.bytes, 0);
  assert.deepEqual(reports, ['full']);
});

for (const scenario of [
  { name: 'transient recovery', failures: 2, permanent: false, attempts: 3, dropped: false },
  { name: 'exhausted retries', failures: Infinity, permanent: false, attempts: 3, dropped: true },
  { name: 'permanent failure', failures: Infinity, permanent: true, attempts: 1, dropped: true },
]) {
  test(
    `completion delivery handles ${scenario.name} and settles despite diagnostic errors`,
    { timeout: 5000 },
    async () => {
      let calls = 0;
      const reports: string[] = [];
      const queue = new WorkflowEventCompletionQueue(
        async () => {
          if (++calls <= scenario.failures)
            throw Object.assign(new Error('Unconfirmed completion'), { retryable: !scenario.permanent });
        },
        (reason) => {
          reports.push(reason);
          throw new Error('Diagnostic observer failed');
        },
      );
      queue.enqueue('same', 4);
      await queue.close();
      assert.equal(calls, scenario.attempts);
      assert.deepEqual(reports, scenario.dropped ? ['failed'] : []);
      assert.equal(queue.pending, 0);
      assert.equal(queue.bytes, 0);
    },
  );
}

test(
  'completion expiry includes queue waiting and does not discard newer batch entries',
  { timeout: 5000 },
  async (t) => {
    let now = 1000;
    t.mock.method(Date, 'now', () => now);
    const entered = deferred();
    const release = deferred();
    t.after(release.resolve);
    const calls: string[][] = [];
    const reports: string[] = [];
    const queue = new WorkflowEventCompletionQueue<string>(
      async (values) => {
        calls.push([...values]);
        if (calls.length === 1) {
          entered.resolve();
          await release.promise;
        }
      },
      (reason) => reports.push(reason),
      { maximum: 16, delayMs: 0 },
    );
    queue.enqueue('active', 10);
    await entered.promise;
    queue.enqueue('expired', 20);
    now += 30001;
    queue.enqueue('fresh', 30);
    release.resolve();
    await queue.close();
    assert.deepEqual(calls, [['active'], ['fresh']]);
    assert.deepEqual(reports, ['failed']);
    assert.equal(queue.pending, 0);
    assert.equal(queue.bytes, 0);
  },
);

test(
  'aborting completion delivery waits for active settlement and never starts queued work',
  { timeout: 5000 },
  async (t) => {
    const entered = deferred();
    const aborted = deferred();
    const release = deferred();
    t.after(release.resolve);
    const reports: string[] = [];
    let calls = 0;
    let closed = false;
    const queue = new WorkflowEventCompletionQueue(
      async (_values, signal) => {
        calls++;
        signal.addEventListener('abort', aborted.resolve, { once: true });
        entered.resolve();
        await release.promise;
        signal.throwIfAborted();
      },
      (reason) => reports.push(reason),
    );
    queue.enqueue('active', 10);
    await entered.promise;
    queue.enqueue('waiting', 20);
    queue.abort();
    const closing = queue.close().then(() => {
      closed = true;
    });
    await aborted.promise;
    assert.equal(closed, false);
    assert.equal(queue.pending, 2);
    assert.equal(queue.bytes, 30);
    release.resolve();
    await closing;
    assert.equal(calls, 1);
    assert.deepEqual(reports, ['aborted', 'aborted']);
    assert.equal(queue.pending, 0);
    assert.equal(queue.bytes, 0);
  },
);

test('completion batches preserve bounded slots and retry exactly the same summaries', async () => {
  const calls: number[][] = [];
  const saved: number[] = [];
  const reports: string[] = [];
  let fail = true;
  const queue = new WorkflowEventCompletionQueue<number>(
    async (values) => {
      calls.push([...values]);
      if (fail) {
        fail = false;
        throw new Error('Unconfirmed batch');
      }
      saved.push(...values);
    },
    (reason) => reports.push(reason),
    { maximum: 16, delayMs: 0 },
  );
  for (let i = 0; i < 20; i++) assert.equal(queue.enqueue(i, 10), true);
  assert.equal(queue.pending, 20);
  assert.equal(queue.bytes, 200);
  await queue.close();
  assert.deepEqual(
    calls.map((values) => values.length),
    [16, 16, 4],
  );
  assert.deepEqual(calls[0], calls[1]);
  assert.deepEqual(
    saved,
    Array.from({ length: 20 }, (_, i) => i),
  );
  assert.equal(queue.pending, 0);
  assert.equal(queue.bytes, 0);
  assert.deepEqual(reports, [], 'Recoverable batch failure must not drop summaries');
});
