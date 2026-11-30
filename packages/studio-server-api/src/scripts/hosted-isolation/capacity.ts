import { readFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { PrototypePool } from './pool.js';
import { PrototypeProcess } from './process-pool.js';
import { isolationFixture } from './fixtures.js';
import type { PrototypeResult } from './protocol.js';
import { capacityBudgetFailure } from './capacity-budget.js';

// Development-only feasibility check. It does not change the prototype's
// eight-thread bound or add any serving mode. Each pool contributes one root.
const integerOption = (name: string, min: number, max: number): number => {
  const value = Number(process.argv.find((arg) => arg.startsWith(`--${name}=`))?.split('=')[1]);
  if (!Number.isSafeInteger(value) || value < min || value > max)
    throw new Error(`Supply --${name}=<${min}..${max}> explicitly.`);
  return value;
};
const targetWorkers = integerOption('workers', 1, 32);
const budgetMiB = integerOption('budget-mib', 512, 16384);
const runtime = process.argv.find((arg) => arg.startsWith('--runtime='))?.slice('--runtime='.length) ?? 'thread';
if (runtime !== 'thread' && runtime !== 'process') throw new Error('Use --runtime=thread or --runtime=process.');
const youngGenerationSizeMb = process.argv.some((arg) => arg.startsWith('--young-generation-mib='))
  ? integerOption('young-generation-mib', 1, 64)
  : undefined;
const semiSpaceSizeMb = process.argv.some((arg) => arg.startsWith('--semi-space-mib='))
  ? integerOption('semi-space-mib', 1, 64)
  : undefined;
if (
  (runtime === 'process' && youngGenerationSizeMb !== undefined) ||
  (runtime === 'thread' && semiSpaceSizeMb !== undefined)
)
  throw new Error('Use young-generation-mib for threads, semi-space-mib for processes. These limits differ.');
const MiB = 1024 * 1024;
// Stop before an additional imported runtime risks exhausting the container.
// A stopped preflight is not proof of OOM, nor is a completed one qualification.
const startupReserveBytes = 256 * MiB;
const budgetBytes = budgetMiB * MiB;
const pools: Array<PrototypePool | PrototypeProcess> = [];
const roots: Promise<PrototypeResult>[] = [];
let processRootsEntered = 0;
const marker = new Int32Array(new SharedArrayBuffer(2 * Int32Array.BYTES_PER_ELEMENT));
const definition = {
  project: isolationFixture(
    runtime === 'process'
      ? `
    if (inputs.input.value.hold) await context.__processHold.value();
    return { result: { type: 'number', value: 42 } };`
      : `
    if (inputs.input.value.hold) {
      const marker = new Int32Array(inputs.input.value.marker);
      Atomics.add(marker, 0, 1);
      while (!Atomics.load(marker, 1)) await new Promise(resolve => setTimeout(resolve, 10));
    }
    return { result: { type: 'number', value: 42 } };`,
  ),
  projectPath: '/local-prototype/capacity.rivet-project',
  runtimeLibrariesRoot: '/local-prototype/no-libraries',
  executionEnvironment: {},
};
const cgroupNumber = (name: string, legacy: string): number | undefined => {
  try {
    const value = Number(readFileSync(`/sys/fs/cgroup/${name}`, 'utf8').trim());
    return Number.isSafeInteger(value) && value > 0 ? value : undefined;
  } catch {
    try {
      const value = Number(readFileSync(`/sys/fs/cgroup/memory/${legacy}`, 'utf8').trim());
      return Number.isSafeInteger(value) && value > 0 ? value : undefined;
    } catch {
      return undefined;
    }
  }
};
const memory = () => ({
  ...process.memoryUsage(),
  cgroupCurrent: cgroupNumber('memory.current', 'memory.usage_in_bytes'),
  cgroupPeak: cgroupNumber('memory.peak', 'memory.max_usage_in_bytes'),
});
let peakRss = 0;
let peakCgroup = 0;
const sample = () => {
  const value = memory();
  peakRss = Math.max(peakRss, value.rss);
  peakCgroup = Math.max(peakCgroup, value.cgroupCurrent ?? 0, value.cgroupPeak ?? 0);
  return value;
};
const report = (stage: string) => {
  const value = sample();
  const stats = pools.map((pool) => pool.stats);
  console.log(
    JSON.stringify({
      stage,
      runtime,
      workers: stats.reduce((sum, pool) => sum + pool.workers, 0),
      occupied: stats.reduce((sum, pool) => sum + pool.active, 0),
      ...value,
    }),
  );
};
let reason: string | undefined;
const timer = setInterval(sample, 50);
try {
  report('baseline');
  if (runtime === 'process' && sample().cgroupCurrent === undefined)
    throw new Error('Process capacity requires container-total memory accounting. Parent RSS is insufficient.');
  for (let index = 0; index < targetWorkers; index++) {
    reason = capacityBudgetFailure({ ...sample(), peakRss }, budgetBytes, startupReserveBytes);
    if (reason) break;
    const pool =
      runtime === 'process'
        ? new PrototypeProcess(definition, { semiSpaceSizeMb })
        : new PrototypePool(definition, { size: 1, lifecycle: 'reuse', maxQueued: 1, youngGenerationSizeMb });
    pools.push(pool);
    await pool.prepare();
    const warmup = await pool.run({ inputs: { input: { type: 'any', value: {} } }, recording: true });
    if (warmup.status !== 'succeeded' || warmup.failure || warmup.captureError)
      throw new Error('Capacity fixture warmup failed.');
    report('prewarmed');
    reason = capacityBudgetFailure({ ...sample(), peakRss }, budgetBytes);
    if (reason) break;
  }
  if (!reason) {
    for (const pool of pools) {
      const root =
        pool instanceof PrototypeProcess
          ? pool.run(
              { inputs: { input: { type: 'any', value: { hold: true } } }, recording: true },
              {
                timeoutMs: 30_000,
                onHeld() {
                  processRootsEntered++;
                },
              },
            )
          : pool.run(
              {
                inputs: { input: { type: 'any', value: { hold: true, marker: marker.buffer } } },
                recording: true,
              },
              { timeoutMs: 30_000, retainedBytes: marker.byteLength },
            );
      void root.catch(() => undefined);
      roots.push(root);
    }
    const deadline = performance.now() + 5_000;
    while ((runtime === 'process' ? processRootsEntered : Atomics.load(marker, 0)) !== targetWorkers) {
      if (performance.now() >= deadline) throw new Error('Capacity fixture did not occupy its worker.');
      await delay(10);
    }
    report('occupied');
  }
  // A brief stable occupancy sample, not a production soak or latency test.
  await delay(250);
  reason ??= capacityBudgetFailure({ ...sample(), peakRss }, budgetBytes);
} catch (error) {
  reason = error instanceof Error ? error.message : String(error);
} finally {
  Atomics.store(marker, 1, 1);
  for (const pool of pools) if (pool instanceof PrototypeProcess) pool.release();
  const settled = await Promise.allSettled(roots);
  if (settled.some((entry) => entry.status === 'rejected' || entry.value.failure || entry.value.captureError))
    reason ??= 'root-settlement-failed';
  report('settled');
  const closed = await Promise.allSettled(pools.map((pool) => pool.close()));
  const cleanupFailed = closed.some((entry) => entry.status === 'rejected');
  if (cleanupFailed) reason ??= 'worker-cleanup-unconfirmed';
  clearInterval(timer);
  report(cleanupFailed ? 'cleanup-unconfirmed' : 'closed');
}
console.log(
  JSON.stringify({
    stage: 'result',
    node: process.version,
    platform: process.platform,
    runtime,
    targetWorkers,
    reachedWorkers: pools.length,
    budgetMiB,
    startupReserveMiB: startupReserveBytes / MiB,
    youngGenerationSizeMb,
    semiSpaceSizeMb,
    peakRss,
    peakCgroup,
    reason,
    // Even a completed synthetic occupancy check lacks production caches,
    // native libraries, realistic payloads and replacement overlap.
    status: reason ? 'capacity-not-qualified' : 'synthetic-occupancy-completed',
    productionQualified: false,
  }),
);
if (reason) process.exitCode = 1;
