import assert from 'node:assert/strict';
import test from 'node:test';
import { Worker } from 'node:worker_threads';
import { execFileSync } from 'node:child_process';
import { serializeProject, TextNodeImpl, type GraphId, type ProjectId } from '@valerypopoff/rivet2-node';
import {
  acquirePublicationInspector,
  withPublicationPreparation,
  publicationPreparationBudget,
  queuedPublicationCommand,
} from '../routes/workflows/publication-inspector.js';
import { createDeferred } from './helpers/managed-backend-harness.js';
import { runtimeTestEntry } from './helpers/runtime-test-entry.js';

const contents = () =>
  serializeProject({
    metadata: { id: 'project' as ProjectId, title: 'Project', mainGraphId: 'main' as GraphId, description: '' },
    graphs: {
      ['main' as GraphId]: {
        metadata: { id: 'main' as GraphId, name: 'Main' },
        nodes: [TextNodeImpl.create()],
        connections: [],
      },
    },
  }) as string;
const deferred = () => createDeferred<void>();

void test('compiled publication inspection loads without execution or provider SDKs', () => {
  const output = execFileSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `
      import { registerHooks } from 'node:module';
      import { pathToFileURL } from 'node:url';
      const blocked = new Set(['@valerypopoff/rivet2-node', '@valerypopoff/rivet2-core', 'openai', '@anthropic-ai/sdk', '@google/genai']);
      registerHooks({ resolve(specifier, context, next) {
        if (blocked.has(specifier)) throw new Error('Publication inspection loaded runtime SDK: ' + specifier);
        return next(specifier, context);
      }});
      const { inspectPublicationContents } = await import(pathToFileURL(process.argv[1]).href);
      console.log(JSON.stringify(inspectPublicationContents(process.argv[2])));
    `,
      runtimeTestEntry('routes/workflows/publication-inspection.js', 'prebuilt')[0]!,
      contents(),
    ],
    { encoding: 'utf8', timeout: 15_000 },
  );
  assert.equal(JSON.parse(output).metadata.id, 'project');
});

void test('inspection rejects canceled work, bounds its queue, and recovers after worker retirement', async (t) => {
  const firstOwner = acquirePublicationInspector();
  const secondOwner = acquirePublicationInspector();
  const active = new AbortController();
  const queued = new AbortController();
  const deadline = AbortSignal.timeout(30_000);
  const dispatched = deferred();
  const postMessage = Worker.prototype.postMessage;
  const rejections: Promise<void>[] = [];
  t.mock.method(Worker.prototype, 'postMessage', function (this: Worker, ...args: Parameters<Worker['postMessage']>) {
    postMessage.apply(this, args);
    dispatched.resolve();
  });
  try {
    const first = firstOwner.inspect(contents(), AbortSignal.any([active.signal, deadline]));
    const firstRejected = assert.rejects(first, /canceled active/);
    rejections.push(firstRejected);
    // Confirm active dispatch instead of canceling another queued job.
    await Promise.race([dispatched.promise, first]);
    const second = secondOwner.inspect(contents(), AbortSignal.any([queued.signal, deadline]));
    const secondRejected = assert.rejects(second, /canceled queued/);
    rejections.push(secondRejected);
    await assert.rejects(secondOwner.inspect(contents(), deadline), { status: 503 });
    queued.abort(new Error('canceled queued'));
    active.abort(new Error('canceled active'));
    await Promise.all([firstRejected, secondRejected]);
    assert.equal((await secondOwner.inspect(contents(), deadline)).metadata.id, 'project');
    await firstOwner.dispose();
    assert.equal((await secondOwner.inspect(contents(), deadline)).graphs.main?.error, undefined);
    await assert.rejects(secondOwner.inspect('invalid yaml: [', deadline), { status: 400 });
  } finally {
    queued.abort();
    active.abort();
    await firstOwner.dispose();
    await secondOwner.dispose();
    await Promise.allSettled(rejections);
  }
  const replacement = acquirePublicationInspector();
  try {
    assert.equal((await replacement.inspect(contents(), deadline)).metadata.id, 'project');
  } finally {
    await replacement.dispose();
  }
});

void test('preparation shares its deadline, replaces canceled waiters, and awaits aborted work settlement', async () => {
  const entered = deferred(),
    settle = deferred(),
    secondEntered = deferred();
  const cancellation = new AbortController();
  const queuedCancellation = new AbortController();
  let budget: ReturnType<typeof publicationPreparationBudget> | undefined;
  const first = withPublicationPreparation(async (signal) => {
    budget = publicationPreparationBudget();
    await withPublicationPreparation(async (nested) => {
      assert.equal(nested, signal);
      assert.equal(publicationPreparationBudget().deadline, budget!.deadline);
    });
    entered.resolve();
    await settle.promise;
    signal.throwIfAborted();
  }, cancellation.signal);
  const rejected = assert.rejects(first, /canceled/);
  await entered.promise;
  let canceledWaiterEntered = false;
  const canceledWaiter = withPublicationPreparation(async () => {
    canceledWaiterEntered = true;
  }, queuedCancellation.signal);
  const waiterRejected = assert.rejects(canceledWaiter, /canceled waiter/);
  let admitted = false;
  let second: Promise<void> | undefined;
  try {
    await assert.rejects(
      withPublicationPreparation(async () => {}),
      { status: 503 },
    );
    queuedCancellation.abort(new Error('canceled waiter'));
    await waiterRejected;
    second = withPublicationPreparation(async () => {
      admitted = true;
      secondEntered.resolve();
    });
    cancellation.abort(new Error('canceled'));
    await assert.rejects(
      withPublicationPreparation(async () => {}),
      { status: 503 },
    );
    assert.equal(admitted, false, 'Cancellation must not admit queued work before the active work settles.');
    assert.ok(budget && budget.remainingMs > 0 && budget.remainingMs <= 30_000);
    settle.resolve();
    await rejected;
    await secondEntered.promise;
    assert.equal(admitted, true);
    assert.equal(canceledWaiterEntered, false);
  } finally {
    queuedCancellation.abort(new Error('canceled waiter'));
    cancellation.abort(new Error('canceled'));
    settle.resolve();
    await Promise.allSettled([rejected, waiterRejected, second]);
  }
});

void test('queued commands retain reviewed inputs and reject excess work before copying it', async () => {
  const settle = deferred();
  const active = withPublicationPreparation(() => settle.promise);
  const command = queuedPublicationCommand(async (input: { contents: string; review: { version: string } }) => input);
  const input = { contents: 'original YAML', review: { version: '1' } };
  const queued = command(input);
  input.contents = 'replacement YAML';
  input.review.version = '2';
  try {
    await assert.rejects(
      command({
        get contents(): string {
          throw new Error('Unadmitted input was copied');
        },
        review: { version: '3' },
      }),
      { status: 503 },
    );
    settle.resolve();
    await active;
    assert.deepEqual(await queued, { contents: 'original YAML', review: { version: '1' } });
  } finally {
    settle.resolve();
    await Promise.allSettled([active, queued]);
  }
});
