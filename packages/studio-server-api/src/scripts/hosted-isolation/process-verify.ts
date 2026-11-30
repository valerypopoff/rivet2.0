import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { GraphId } from '@valerypopoff/rivet2-node';
import { isolationFixture, IDENTITY_CODE } from './fixtures.js';
import { PrototypeProcess } from './process-pool.js';
import type { PrototypeEvent, PrototypeRequest } from './protocol.js';

// Real child/root contracts only. Production routes, service adapters, native
// descendants, arbitrary process reuse and endpoint latency are not qualified.
const directory = await mkdtemp(path.join(tmpdir(), 'rivet-process-probe-'));
const marker = path.join(directory, 'entered');
const graphs = [
  isolationFixture(IDENTITY_CODE, 1, 'identity' as GraphId),
  isolationFixture(
    `if (inputs.input.value?.first) {
      class Value { read() { return 42; } }
      return { result: { type: 'any', value: { fn: () => 8, object: new Value(), bytes: new Uint8Array([1, 2]) } } };
    }
    return { result: { type: 'any', value: { answer: inputs.input.value.object.read(), functionValue: inputs.input.value.fn(), bytes: [...inputs.input.value.bytes] } } };`,
    2,
    'objects' as GraphId,
  ),
  isolationFixture(
    `await context.__processHold.value(); return { result: { type: 'number', value: 42 } };`,
    1,
    'hold' as GraphId,
  ),
  isolationFixture(
    `require('node:fs').writeFileSync(inputs.input.value, 'entered'); while (true) {}`,
    1,
    'loop' as GraphId,
  ),
  isolationFixture('process.exit(17);', 1, 'exit' as GraphId),
  isolationFixture(
    `globalThis.__rivetProcessProbe = (globalThis.__rivetProcessProbe ?? 0) + 1;
    return { result: { type: 'number', value: globalThis.__rivetProcessProbe } };`,
    1,
    'global' as GraphId,
  ),
];
const definition = {
  project: { ...graphs[0]!, graphs: Object.assign({}, ...graphs.map((project) => project.graphs)) },
  projectPath: '/local-prototype/process-probe.rivet-project',
  runtimeLibrariesRoot: '/local-prototype/no-libraries',
  executionEnvironment: {},
};
const workers: PrototypeProcess[] = [];
const create = () => {
  const worker = new PrototypeProcess(definition);
  workers.push(worker);
  return worker;
};
const request = (graph: string, value?: unknown): PrototypeRequest => ({
  graph: graph as GraphId,
  inputs: { input: { type: 'any', value } },
  recording: true,
});
const until = async (condition: () => Promise<boolean> | boolean) => {
  const deadline = performance.now() + 5000;
  while (!(await condition())) {
    assert.ok(performance.now() < deadline, 'Process probe did not reach its checkpoint');
    await delay(5);
  }
};
const checks: string[] = [];
try {
  const worker = create();
  await worker.prepare();
  await assert.rejects(worker.run(request('identity', () => 42)));
  let resultJson: string | undefined;
  const observe = (event: PrototypeEvent) => {
    if (event.kind === 'foreground') resultJson = event.json;
  };
  const objects = await worker.run(request('objects', { first: true }), { onEvent: observe });
  assert.equal(objects.status, 'succeeded');
  assert.ok(objects.recording);
  assert.deepEqual(JSON.parse(resultJson!), { answer: 42, functionValue: 8, bytes: [1, 2] });
  const delivery = await worker.run(request('identity', 42), {
    onEvent() {
      throw new Error('Receiver lost');
    },
  });
  assert.equal(delivery.status, 'succeeded');
  assert.equal(delivery.failure?.message, 'Receiver lost');
  checks.push('whole-root function/class/binary values, capture, clone rejection and failed delivery');

  let held = false;
  const pending = worker.run(request('hold'), {
    onHeld() {
      held = true;
    },
  });
  void pending.catch(() => undefined);
  try {
    await until(() => held);
    assert.equal(worker.stats.active, 1);
    await assert.rejects(worker.run(request('identity')), /active root/);
    worker.release();
    assert.equal((await pending).status, 'succeeded');
    assert.equal(worker.stats.active, 0);
  } finally {
    worker.release();
    await pending.catch(() => undefined);
  }
  checks.push('one active root, explicit held completion and capacity retained until settlement');

  // Demonstrate the remaining lifecycle decision rather than hiding it behind
  // a successful basic API-compatibility result.
  const first = await worker.run(request('global'), { onEvent: observe });
  assert.equal(first.status, 'succeeded');
  const firstGlobal = JSON.parse(resultJson!).output.value;
  await worker.run(request('global'), { onEvent: observe });
  const secondGlobal = JSON.parse(resultJson!).output.value;
  assert.equal(firstGlobal, 1);
  assert.equal(secondGlobal, 2);
  assert.equal((globalThis as Record<string, unknown>).__rivetProcessProbe, undefined);

  const bad = create();
  await bad.prepare();
  const abort = new AbortController();
  const busy = bad.run(request('loop', marker), { signal: abort.signal });
  const rejected = assert.rejects(busy, { name: 'AbortError' });
  void rejected.catch(() => undefined);
  try {
    await until(async () =>
      readFile(marker, 'utf8').then(
        (value) => value === 'entered',
        () => false,
      ),
    );
    const responsiveAt = performance.now();
    await delay(20);
    assert.ok(performance.now() - responsiveAt < 1000, 'The parent event loop was blocked');
    assert.equal((await worker.run(request('identity', 43))).status, 'succeeded');
    abort.abort();
    await rejected;
    assert.equal(bad.stats.workers, 0, 'Cancellation cannot resolve before physical child exit');
  } finally {
    abort.abort();
    await bad.close();
  }
  checks.push('actual infinite Code loop leaves parent and sibling responsive; cancellation confirms exit');

  await assert.rejects(worker.run(request('exit')), /17/);
  assert.equal(worker.stats.workers, 0);
  checks.push('process.exit settles its owner without replay');
  console.log(
    JSON.stringify({ checks, globalStatePersistsOnReuse: true, reuseQualified: false, productionQualified: false }),
  );
} finally {
  const closed = await Promise.allSettled(workers.map((worker) => worker.close()));
  assert.equal(path.dirname(path.resolve(directory)), path.resolve(tmpdir()));
  assert.ok(path.basename(directory).startsWith('rivet-process-probe-'));
  await rm(directory, { recursive: true, force: true });
  assert.ok(
    closed.every((result) => result.status === 'fulfilled'),
    'A diagnostic child did not close',
  );
  assert.ok(
    workers.every((worker) => worker.stats.workers === 0),
    'A diagnostic child remains alive',
  );
}
