import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const digest = /^[a-f0-9]{64}$/;
export function assertDurableObserverPolicy(policy) {
  assert.equal(
    policy?.observerLifecycle,
    'durable-v1',
    'Production preparation requires the reviewed durable observer adapter',
  );
}
const identity = (value) => {
  assert.ok(Number.isSafeInteger(value?.pid) && value.pid > 0, 'Observer PID missing');
  assert.match(value.startTicks ?? '', /^[0-9]+$/, 'Observer incarnation missing');
};

/** A receipt is usable only after its immutable cloud write is acknowledged.
 * The caller must await started before dispatch and completed before credit.
 * No HTTP request or evidence write is retried by this helper. */
export function createObserverEvidence({ binding, observer, save, now = Date.now }) {
  identity(observer);
  assert.ok(binding && Object.values(binding).every((value) => typeof value === 'string' && value));
  const intents = new Map(),
    completed = new Set();
  let failed = false;
  return {
    get failed() {
      return failed;
    },
    async write(event) {
      try {
        assert.ok(['started', 'completed'].includes(event.kind));
        assert.match(event.requestId, uuid);
        if (event.kind === 'started') {
          assert.ok(!intents.has(event.requestId), 'Duplicate request intent');
          assert.match(event.requestSha256, digest);
          assert.ok(Number.isSafeInteger(event.requestBytes) && event.requestBytes > 0);
        } else {
          const intent = intents.get(event.requestId);
          assert.ok(intent && !completed.has(event.requestId), 'Missing intent or duplicate completion');
          for (const key of ['transport', 'delayMs', 'route', 'startedAt', 'requestSha256', 'requestBytes'])
            assert.deepEqual(event[key], intent[key], 'Completion changed its request identity');
          assert.ok(['passed', 'failed'].includes(event.outcome));
          if (event.outcome === 'passed') {
            assert.match(event.bodySha256, digest);
            assert.ok(Number.isSafeInteger(event.bodyBytes) && event.bodyBytes > 0);
            assert.ok(event.correlationId && Number.isFinite(Date.parse(event.finishedAt)));
          }
        }
        const evidence = { ...event, at: new Date(now()).toISOString(), binding, observer };
        await save(`request-${event.requestId}-${event.kind}.json`, evidence);
        if (event.kind === 'started') intents.set(event.requestId, structuredClone(event));
        else completed.add(event.requestId);
        return evidence;
      } catch (error) {
        failed = true;
        throw error;
      }
    },
  };
}

/** Uses the original immutable ready record and actual Linux process identity.
 * A living replacement PID, stop marker, terminal file or expired fixture is
 * never authority to resume templates. The adapter supplies bounded file reads. */
export async function assertObserverActive({ binding, read, now = Date.now }) {
  const fixture = await read('fixture.json'),
    ready = await read('ready.json');
  assert.deepEqual(fixture.binding, binding, 'Observer fixture belongs to another operation');
  assert.deepEqual(ready.binding, binding, 'Observer readiness belongs to another operation');
  identity(ready);
  assert.equal(ready.evidenceProtocol, 1, 'Observer lacks durable request evidence');
  assert.ok(ready.baselinePassed && ready.longCohortStarted, 'Observer cohort is not ready');
  assert.ok(now() < Date.parse(fixture.expiresAt), 'Observer expired');
  assert.equal(await read('stop', { optional: true }), undefined, 'Observer admission is closed');
  assert.equal(await read('terminal.json', { optional: true }), undefined, 'Observer already terminated');
  const proc = await read(`/proc/${ready.pid}/stat`, { process: true });
  const fields = proc
    .slice(proc.lastIndexOf(')') + 2)
    .trim()
    .split(/\s+/);
  assert.equal(fields[19], ready.startTicks, 'Observer process was replaced');
  assert.ok(!['Z', 'X'].includes(fields[0]), 'Observer is no longer running');
  return { pid: ready.pid, startTicks: ready.startTicks };
}

/** Verify original caller receipts. Recordings alone cannot fill a missing
 * completion, and a terminal success boolean cannot invent request evidence. */
export function verifyObserverEvidence({ binding, ready, terminal, events }) {
  identity(ready);
  assert.deepEqual(ready.binding, binding);
  assert.equal(ready.evidenceProtocol, 1);
  assert.ok(ready.baselinePassed && ready.longCohortStarted);
  const observer = { pid: ready.pid, startTicks: ready.startTicks };
  assert.deepEqual(terminal.binding, binding);
  assert.deepEqual(terminal.observer, observer);
  assert.equal(terminal.evidenceProtocol, 1);
  assert.equal(terminal.passed, true);
  assert.equal(terminal.stopReason, 'requested');
  assert.ok(Array.isArray(terminal.requests) && terminal.requests.length > 0);
  assert.equal(events.length, terminal.requests.length * 2, 'Observer event inventory is incomplete');
  const indexed = new Map();
  for (const event of events) {
    assert.deepEqual(event.binding, binding);
    assert.deepEqual(event.observer, observer);
    assert.match(event.requestId, uuid);
    assert.ok(['started', 'completed'].includes(event.kind));
    const key = `${event.requestId}:${event.kind}`;
    assert.ok(!indexed.has(key), 'Duplicate observer evidence');
    indexed.set(key, event);
  }
  const ids = new Set(),
    correlations = new Set();
  for (const receipt of terminal.requests) {
    assert.ok(!ids.has(receipt.requestId));
    ids.add(receipt.requestId);
    const start = indexed.get(`${receipt.requestId}:started`),
      end = indexed.get(`${receipt.requestId}:completed`);
    assert.ok(start && end, 'Original caller evidence is missing');
    const { kind, at, binding: ignoredBinding, observer: ignoredObserver, ...actual } = end;
    assert.ok(isDeepStrictEqual(actual, receipt), 'Terminal receipt changed its durable completion');
    assert.equal(receipt.outcome, 'passed');
    assert.ok(['fresh-http1', 'pooled-http1', 'http2'].includes(receipt.transport));
    assert.ok(Number.isSafeInteger(receipt.delayMs) && receipt.delayMs >= 0);
    assert.ok(Number.isSafeInteger(receipt.elapsedMs) && receipt.elapsedMs >= receipt.delayMs);
    assert.ok(Number.isSafeInteger(receipt.requestBytes) && receipt.requestBytes > 0);
    assert.ok(Number.isSafeInteger(receipt.bodyBytes) && receipt.bodyBytes > 0);
    assert.ok(
      Number.isFinite(Date.parse(receipt.startedAt)) && Date.parse(receipt.finishedAt) >= Date.parse(receipt.startedAt),
    );
    for (const key of ['transport', 'delayMs', 'route', 'startedAt', 'requestSha256', 'requestBytes'])
      assert.deepEqual(start[key], receipt[key]);
    assert.match(receipt.requestSha256, digest);
    assert.match(receipt.bodySha256, digest);
    assert.ok(receipt.correlationId && !correlations.has(receipt.correlationId));
    correlations.add(receipt.correlationId);
  }
  return { requests: ids.size, evidenceProtocol: 1, observer };
}
