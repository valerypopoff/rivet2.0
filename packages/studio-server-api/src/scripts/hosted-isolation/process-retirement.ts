import assert from 'node:assert/strict';
import { PrototypeProcess } from './process-pool.js';
import { isolationFixture, IDENTITY_CODE } from './fixtures.js';
import { runPrototypeRoot } from './runtime.js';

// A cheap replenishment feasibility check, not an endpoint latency benchmark.
// Both paths execute and record the same real root; no providers or user data.
const option = (name: string, fallback: number, maximum: number) => {
  const raw = process.argv.find((arg) => arg.startsWith(`--${name}=`));
  const value = raw ? Number(raw.slice(name.length + 3)) : fallback;
  if (!Number.isSafeInteger(value) || value < 1 || value > maximum) throw new Error(`Invalid ${name}`);
  return value;
};
const runs = option('runs', 16, 128),
  concurrency = option('concurrency', 2, 4);
if (runs < concurrency * 4) throw new Error('At least four roots per initial process are required.');
const definition = {
  project: isolationFixture(IDENTITY_CODE),
  projectPath: '/local-prototype/retirement.rivet-project',
  runtimeLibrariesRoot: '/local-prototype/no-libraries',
  executionEnvironment: {},
};
const request = { inputs: { input: { type: 'any' as const, value: 42 } }, recording: true };
const owned = new Set<PrototypeProcess>();
const allocate = () => {
  const worker = new PrototypeProcess(definition, { semiSpaceSizeMb: 8 });
  owned.add(worker);
  return worker;
};
const retire = async (worker: PrototypeProcess) => {
  await worker.close();
  owned.delete(worker);
};
const check = (result: Awaited<ReturnType<typeof runPrototypeRoot>>) => {
  assert.equal(result.status, 'succeeded', result.failure?.message);
  assert.ok(result.recording);
  assert.equal(result.captureError, undefined);
};
try {
  check(await runPrototypeRoot(definition, request, new AbortController().signal, () => {}));
  let next = 0;
  let directCompleted = 0,
    retiredCompleted = 0;
  const directStarted = performance.now();
  await Promise.all(
    Array.from({ length: concurrency }, async () => {
      while (next++ < runs) {
        check(await runPrototypeRoot(definition, request, new AbortController().signal, () => {}));
        directCompleted++;
      }
    }),
  );
  const directMs = performance.now() - directStarted;
  const startup = await Promise.allSettled(
    Array.from({ length: concurrency }, async () => {
      const worker = allocate();
      await worker.prepare();
      return worker;
    }),
  );
  const startupFailure = startup.find((result) => result.status === 'rejected');
  if (startupFailure?.status === 'rejected') throw startupFailure.reason;
  const initial = startup.map((result) => (result as PromiseFulfilledResult<PrototypeProcess>).value);
  next = 0;
  const started = performance.now(),
    deadline = started + 60_000;
  const finished = await Promise.allSettled(
    initial.map(async (first) => {
      let worker = first;
      for (;;) {
        if (next++ >= runs) {
          await retire(worker);
          return;
        }
        const remaining = Math.floor(deadline - performance.now());
        if (remaining <= 0) throw new Error('Retirement feasibility budget exhausted');
        check(await worker.run(request, { timeoutMs: Math.min(30_000, remaining) }));
        retiredCompleted++;
        await retire(worker);
        // Replenishment is part of steady capacity; no unused final replacement.
        if (next >= runs) return;
        worker = allocate();
        await worker.prepare();
      }
    }),
  );
  const failure = finished.find((result) => result.status === 'rejected');
  if (failure?.status === 'rejected') throw failure.reason;
  const retiredMs = performance.now() - started;
  assert.equal(directCompleted, runs);
  assert.equal(retiredCompleted, runs);
  console.log(
    JSON.stringify({
      runs,
      concurrency,
      directMs,
      retiredMs,
      directRootsPerSecond: (runs * 1000) / directMs,
      retiredRootsPerSecond: (runs * 1000) / retiredMs,
      throughputRatio: directMs / retiredMs,
      observedThroughputNonRegression: retiredMs <= directMs,
      productionQualified: false,
      scope: 'Synthetic replenishment feasibility only; no HTTP, real adapters or production latency claim.',
    }),
  );
} finally {
  const closed = await Promise.allSettled([...owned].map((worker) => worker.close()));
  assert.ok(
    closed.every((result) => result.status === 'fulfilled'),
    'Retirement probe cleanup was not confirmed',
  );
}
