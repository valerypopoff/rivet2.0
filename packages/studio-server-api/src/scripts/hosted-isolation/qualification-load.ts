import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { armQualificationDeadline, createQualificationAgent } from './qualification-http.js';
import { assertQualificationDispatch } from './qualification-profile.js';

// Open-loop arrivals; slow requests cannot lower offered load. Run outside the
// target cgroup with --network=container:<owned target>. No implicit retries.
const arg = (name: string) => process.argv.find((value) => value.startsWith(`--${name}=`))?.slice(name.length + 3);
for (const value of process.argv.slice(2))
  assert.ok(
    value === '--recordings' || /^--(?:ready|fixture|samples|rate|report)=.+$/.test(value),
    `Unknown load argument: ${value}`,
  );
const ready = JSON.parse(await fs.readFile(arg('ready')!, 'utf8')) as {
  mode: string;
  storage: string;
  workers: number;
  publishedBaseUrl: string;
  controlUrl: string;
};
assert.ok(ready.mode === 'direct' || ready.mode === 'process');
assert.ok(Number.isSafeInteger(ready.workers) && ready.workers > 0 && ready.workers <= 32);
const fixture = arg('fixture')!;
assert.ok(['plain', 'code', 'sequential', 'reference', 'service', 'tail', 'payload'].includes(fixture));
const count = Number(arg('samples') ?? 1000);
const rate = Number(arg('rate') ?? 100);
assert.ok(Number.isSafeInteger(count) && count >= 20 && count <= 100000);
assert.ok(Number.isFinite(rate) && rate >= 1 && rate <= 1000);
assert.ok(arg('report'));
const recorded = process.argv.includes('--recordings');
const agent = createQualificationAgent();
const payload = JSON.stringify({ value: 42, ...(fixture === 'payload' ? { padding: 'x'.repeat(4096) } : {}) });
const url = new URL(`${ready.publishedBaseUrl}/${fixture}`);
assert.equal(url.hostname, '127.0.0.1');
assert.equal(new URL(ready.controlUrl).hostname, '127.0.0.1');
const samples: { firstByte: number; full: number; lag: number; offeredFull: number; decode: number }[] = [];
const errors: { index: number; message: string; code?: string; reusedSocket?: boolean }[] = [];
let inflight = 0,
  peakInflight = 0;
async function run(index: number, scheduled: number, measured: boolean) {
  const start = performance.now();
  let request: http.ClientRequest | undefined;
  let clearDeadline: (() => void) | undefined;
  inflight++;
  peakInflight = Math.max(peakInflight, inflight);
  try {
    await new Promise<void>((resolve, reject) => {
      const pending = http.request(
        url,
        {
          method: 'POST',
          agent,
          headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) },
        },
        (response) => {
          const firstByte = performance.now() - start;
          let body = '';
          response.setEncoding('utf8');
          response.on('data', (chunk: string) => {
            body += chunk;
          });
          response.once('error', reject);
          response.once('end', () => {
            const end = performance.now();
            try {
              assert.equal(response.statusCode, 200, body.slice(0, 1000));
              const decoded = JSON.parse(body) as { value?: number; output?: { value?: string }; payload?: string };
              if (fixture === 'plain') assert.equal(decoded.output?.value, 'no-Code fixture');
              else assert.equal(decoded.value, 42, body.slice(0, 1000));
              if (fixture === 'payload') assert.equal(decoded.payload, 'x'.repeat(4096));
              if (measured)
                samples.push({
                  firstByte,
                  full: end - start,
                  lag: start - scheduled,
                  offeredFull: end - scheduled,
                  decode: performance.now() - end,
                });
              resolve();
            } catch (error) {
              reject(error);
            }
          });
        },
      );
      request = pending;
      clearDeadline = armQualificationDeadline(pending);
      pending.once('error', reject);
      pending.end(payload);
    });
  } catch (error) {
    errors.push({
      index,
      message: String(error),
      code: (error as NodeJS.ErrnoException).code,
      reusedSocket: request?.reusedSocket,
    });
  } finally {
    clearDeadline?.();
    inflight--;
  }
}
async function arrivals(total: number, measured: boolean) {
  const start = performance.now();
  const active = new Set<Promise<void>>();
  for (let i = 0; i < total; i++) {
    const scheduled = start + (i * 1000) / rate;
    while (performance.now() < scheduled) await delay(Math.ceil(scheduled - performance.now()));
    assert.ok(active.size < 4096, 'Load-generator backlog exceeded its safety bound.');
    const promise = run(i, scheduled, measured);
    active.add(promise);
    void promise.finally(() => active.delete(promise));
  }
  await Promise.all(active);
  return performance.now() - start;
}
const control = async (path: string) => {
  const response = await fetch(`${ready.controlUrl}${path}`, { signal: AbortSignal.timeout(30_000) });
  const text = await response.text();
  assert.equal(response.status, 200, text);
  return text;
};
let result: Record<string, unknown>;
let measuredStartedAt: number | undefined;
let measuredFinishedAt: number | undefined;
try {
  await control(`/recording?enabled=${recorded}`);
  const before = JSON.parse(await control('/settle')) as { recordings: Record<string, number> };
  // Warm every worker with bounded batches. Cold preparation must not turn
  // warmup into an uncontrolled arrival burst before the measured phase.
  for (let first = 0; first < 100; first += ready.workers) {
    await Promise.all(
      Array.from({ length: Math.min(ready.workers, 100 - first) }, (_, i) => run(first + i, performance.now(), false)),
    );
    await control('/settle');
  }
  assert.equal(errors.length, 0, JSON.stringify(errors.slice(0, 5)));
  peakInflight = 0;
  const startedAt = (measuredStartedAt = Date.now());
  const cpuStart = process.cpuUsage();
  const elapsedMs = await arrivals(count, true);
  const finishedAt = (measuredFinishedAt = Date.now());
  const settlementStarted = performance.now();
  const after = JSON.parse(await control('/settle')) as { recordings: Record<string, number> };
  const settlementMs = performance.now() - settlementStarted;
  const cpu = process.cpuUsage(cpuStart);
  const totalCpuMs = (cpu.user + cpu.system) / 1000;
  for (const name of new Set([...Object.keys(before.recordings), ...Object.keys(after.recordings), fixture])) {
    const expected =
      recorded && (name === fixture || (fixture === 'reference' && name === 'reference-child')) ? count + 100 : 0;
    assert.equal(
      (after.recordings[name] ?? 0) - (before.recordings[name] ?? 0),
      expected,
      `${name} recording completeness`,
    );
  }
  result = {
    mode: ready.mode,
    storage: ready.storage,
    fixture,
    count,
    rate,
    recorded,
    startedAt,
    finishedAt,
    samples,
    errors,
    peakInflight,
    elapsedMs,
    settlementMs,
    totalCpuMs,
    before,
    after,
  };
  assert.equal(errors.length, 0, JSON.stringify(errors.slice(0, 5)));
  assert.equal(samples.length, count);
  assertQualificationDispatch(samples.map((sample) => sample.lag));
} catch (error) {
  result = {
    mode: ready.mode,
    storage: ready.storage,
    fixture,
    count,
    rate,
    recorded,
    samples,
    errors,
    peakInflight,
    error: String(error),
    startedAt: measuredStartedAt,
    finishedAt: measuredFinishedAt,
  };
  process.exitCode = 1;
} finally {
  agent.destroy();
}
await fs.writeFile(arg('report')!, JSON.stringify(result));
console.log(
  JSON.stringify({
    fixture,
    recorded,
    count: samples.length,
    errors: errors.length,
    peakInflight,
    error: result.error,
  }),
);
