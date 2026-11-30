import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
const ready = JSON.parse(await fs.readFile(process.argv[2], 'utf8'));
const reportFile = process.argv[3];
assert.ok(['process', 'direct'].includes(ready.mode));
assert.equal(ready.workers, 32);
const options = process.argv.slice(4);
assert.ok(
  options.length <= 2 &&
    new Set(options).size === options.length &&
    options.every((value) => /^--concurrency=(1|2|4)$/.test(value) || value === '--recording-capacity'),
);
const concurrencyOptions = options.filter((value) => value.startsWith('--concurrency='));
assert.ok(concurrencyOptions.length <= 1);
const concurrency = Number(concurrencyOptions[0]?.slice('--concurrency='.length) ?? 1);
const recordingCapacity = options.includes('--recording-capacity');
const endpoint = new URL(ready.publishedBaseUrl + '/code');
assert.equal(endpoint.hostname, '127.0.0.1');
assert.equal(new URL(ready.controlUrl).hostname, '127.0.0.1');
const control = async (path) => {
  const r = await fetch(ready.controlUrl + path, { signal: AbortSignal.timeout(30000) });
  const body = await r.text();
  assert.equal(r.status, 200, body);
  return body;
};
const prefix = '{"value":"',
  suffix = '"}';
const result = [];
await fs.writeFile(
  reportFile,
  JSON.stringify({ passed: false, status: 'in-progress', mode: ready.mode, concurrency, recordingCapacity }),
);
await control(`/recording?enabled=${recordingCapacity}`);
async function checkBody(total) {
  const valueBytes = total - prefix.length - suffix.length;
  let responseStatus,
    received = 0,
    first = '',
    last = '',
    requestEnded = false;
  const actualHash = createHash('sha256'),
    expectedHash = createHash('sha256');
  const started = performance.now();
  const req = http.request(endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'content-length': total },
    signal: AbortSignal.timeout(20000),
  });
  req.setTimeout(20000, () => req.destroy(Error('Boundary request exceeded existing 20-second deadline.')));
  const completed = new Promise((resolve, reject) => {
    req.once('error', (error) => {
      if (responseStatus === 413) resolve();
      else reject(error);
    });
    req.once('response', (res) => {
      responseStatus = res.statusCode;
      if (responseStatus === 413) requestEnded = true;
      res.on('data', (chunk) => {
        const from = Math.max(0, prefix.length - received),
          to = Math.min(chunk.length, prefix.length + valueBytes - received);
        if (to > from) actualHash.update(chunk.subarray(from, to));
        received += chunk.length;
        if (first.length < 128) first += chunk.toString().slice(0, 128 - first.length);
        last = (last + chunk.toString()).slice(-256);
      });
      res.once('error', reject);
      res.once('end', resolve);
    });
  });
  void completed.catch(() => {});
  const write = async (data) => {
    if (requestEnded) return;
    if (!req.write(data)) await Promise.race([once(req, 'drain'), completed]);
  };
  await write(prefix);
  const chunk = 'x'.repeat(64 * 1024);
  for (let remaining = valueBytes; remaining > 0; remaining -= Math.min(remaining, chunk.length))
    expectedHash.update(chunk.slice(0, Math.min(remaining, chunk.length)));
  for (let remaining = valueBytes; remaining > 0 && !requestEnded; remaining -= Math.min(remaining, chunk.length))
    await write(chunk.slice(0, Math.min(remaining, chunk.length)));
  if (!requestEnded) req.end(suffix);
  await completed;
  req.destroy();
  if (total <= 100 * 1024 ** 2) {
    assert.equal(responseStatus, 200, first + last);
    assert.ok(first.startsWith(prefix));
    assert.ok(received >= valueBytes);
    assert.ok(last.includes('durationMs'));
    assert.equal(actualHash.digest('hex'), expectedHash.digest('hex'), 'Large response values must remain exact');
  } else assert.equal(responseStatus, 413, first + last);
  return { total, responseStatus, received, elapsedMs: performance.now() - started };
}
const cases = recordingCapacity
  ? [100 * 1024 ** 2]
  : [8 * 1024 ** 2 + 1, 100 * 1024 ** 2, 100 * 1024 ** 2, 100 * 1024 ** 2, 100 * 1024 ** 2 + 1];
for (const total of cases) {
  result.push(...(await Promise.all(Array.from({ length: concurrency }, () => checkBody(total)))));
  const settled = JSON.parse(await control('/settle'));
  assert.equal(settled.capture.captures, 0);
  if (recordingCapacity) assert.equal(settled.capacityUnavailable, concurrency);
}
if (recordingCapacity) await control('/recording?enabled=false');
const healthy = await fetch(endpoint, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: '{"value":42}',
  signal: AbortSignal.timeout(20000),
});
assert.equal(healthy.status, 200);
assert.equal((await healthy.json()).value, 42);
await control('/settle');
await fs.writeFile(
  reportFile,
  JSON.stringify({
    passed: true,
    mode: ready.mode,
    memoryMiB: ready.memoryMiB,
    concurrency,
    recordingCapacity,
    result,
  }),
);
console.log(JSON.stringify(result));
