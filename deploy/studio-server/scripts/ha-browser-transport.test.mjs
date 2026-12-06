import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import { createHaBrowserRunObserver } from './lib/ha-browser-transport.mjs';

const compiled = await build({
  entryPoints: [fileURLToPath(new URL('../../../packages/core/src/model/ExecutorSessionProtocol.ts', import.meta.url))],
  bundle: true,
  platform: 'node',
  format: 'esm',
  write: false,
});
const { ExecutorReliableInbox, ExecutorReliableOutbox } = await import(
  `data:text/javascript;base64,${Buffer.from(compiled.outputFiles[0].text).toString('base64')}`
);

function fixture(protocol = 2) {
  const observer = createHaBrowserRunObserver({
    now: () => 0,
    createReliableInbox: (expired) => new ExecutorReliableInbox(expired),
  });
  const outbox = new ExecutorReliableOutbox();
  const handshake = (socket, capability = 'a'.repeat(43), resumed = false, version = protocol) =>
    observer.receive(socket, { message: 'executor-session', data: { protocol: version, capability, resumed } });
  const ready = (socket, version = protocol) =>
    observer.receive(socket, { message: 'executor-session-ready', data: { protocol: version } });
  const original = observer.open();
  handshake(original);
  ready(original);
  observer.sent(original, { type: 'run', data: { requestId: 'run-1' } });
  const receive = (socket, message, requestId = 'run-1') => {
    const envelope = { message, requestId, data: { fixture: 'multi-chunk'.repeat(2000) } };
    if (protocol === 1) return observer.receive(socket, envelope);
    outbox.add(JSON.stringify(envelope));
    for (let chunk = outbox.next(); chunk; chunk = outbox.next())
      observer.receive(socket, { message: 'executor-reliable', data: chunk });
  };
  receive(original, 'start');
  receive(original, 'pause');
  return { observer, original, handshake, ready, receive, outbox };
}

test('an interrupted reliable transfer resumes on the same session without another control or run', () => {
  const f = fixture();
  f.observer.click([f.original]);
  f.observer.sent(f.original, { type: 'resume', data: { requestId: 'run-1' } });
  f.outbox.add(JSON.stringify({ message: 'resume', requestId: 'run-1', data: 'x'.repeat(20000) }));
  f.observer.receive(f.original, { message: 'executor-reliable', data: f.outbox.next() });
  const replacement = f.observer.open();
  f.handshake(replacement, 'a'.repeat(43), true);
  f.outbox.replay();
  for (let chunk = f.outbox.next(); chunk; chunk = f.outbox.next()) {
    f.observer.receive(replacement, { message: 'executor-reliable', data: chunk });
    if (chunk.text.includes('resume')) f.observer.close(f.original);
  } // A late old close cannot reset the replacement's partial transfer.
  f.receive(replacement, 'done');
  f.observer.assertResumed();
  assert.equal(f.observer.snapshot().sentRuns, 1);
  assert.equal(f.observer.snapshot().sentResumes, 1);
});

for (const protocol of [1, 2]) {
  test(`protocol ${protocol} follows the accepted session across ordered replay and one actual Resume`, () => {
    const f = fixture(protocol);
    assert.equal(f.observer.accepted(), true);
    assert.equal(f.observer.ready([f.original]), true);
    assert.equal(f.observer.ready([f.original], { replacedProxy: true }), false);
    f.original.closed = true;
    const other = f.observer.open();
    f.handshake(other, 'b'.repeat(43), true);
    f.ready(other);
    assert.equal(f.observer.ready([other], { replacedProxy: true }), false, 'unrelated resumed session');
    const replacement = f.observer.open();
    f.handshake(replacement, 'a'.repeat(43), true);
    assert.equal(f.observer.ready([other, replacement]), false, 'handshake is not ordered replay completion');
    f.ready(replacement);
    other.ready = false;
    assert.equal(
      f.observer.ready([other, replacement], { replacedProxy: true }),
      true,
      'incidental socket is irrelevant',
    );
    f.observer.click([other, replacement], { replacedProxy: true });
    assert.throws(() => f.observer.assertResumed(), /sent exactly once/, 'a click with no frame is not success');
    f.observer.sent(replacement, { type: 'resume', data: { requestId: 'run-1' } });
    assert.throws(() => f.observer.assertResumed(), /acknowledge/, 'a sent control is not acknowledgement');
    f.receive(replacement, 'resume');
    f.receive(replacement, 'done');
    f.observer.assertResumed();
    assert.throws(() => f.observer.click([replacement]), /repeat/);
    const report = JSON.stringify(f.observer.snapshot());
    assert.ok(!report.includes('a'.repeat(43)) && !report.includes('b'.repeat(43)), 'never persist capabilities');
    assert.equal(f.observer.snapshot().sentRuns, 1);
    f.observer.sent(replacement, { type: 'run', data: { requestId: 'deliberate-next-proof' } });
    assert.equal(f.observer.snapshot().sentRuns, 1, 'later intentional runs have their own existing proof');
  });
}

test('a fresh session, protocol mismatch, unacknowledged run or closed transport cannot supply readiness', () => {
  const f = fixture();
  f.original.closed = true;
  const replacement = f.observer.open();
  f.handshake(replacement, 'a'.repeat(43), false);
  f.ready(replacement);
  assert.equal(f.observer.ready([replacement]), false);
  f.handshake(replacement, 'a'.repeat(43), true, 1);
  f.ready(replacement, 1);
  assert.equal(f.observer.ready([replacement]), false);
  f.handshake(replacement, 'a'.repeat(43), true);
  f.ready(replacement, 1);
  assert.equal(f.observer.ready([replacement]), false);
  f.ready(replacement);
  replacement.closed = true;
  assert.equal(f.observer.ready([replacement]), false);
  assert.equal(f.observer.ready([]), false);
  assert.equal(createHaBrowserRunObserver().ready([]), false);
});

test('run identity survives bounded diagnostic eviction and ignores wrong-session acknowledgements', () => {
  const f = fixture();
  const other = f.observer.open();
  f.handshake(other, 'z'.repeat(43));
  f.ready(other);
  const diagnosticTail = [];
  for (let i = 0; i < 200; i++) {
    f.receive(other, 'resume');
    diagnosticTail.push(i);
    if (diagnosticTail.length > 100) diagnosticTail.shift();
  }
  f.observer.click([f.original, other]);
  f.observer.sent(other, { type: 'resume', data: { requestId: 'run-1' } });
  assert.throws(() => f.observer.assertResumed(), /sent exactly once/);
  f.observer.sent(f.original, { type: 'resume', data: { requestId: 'run-1' } });
  f.receive(other, 'resume');
  f.receive(other, 'done');
  assert.throws(() => f.observer.assertResumed(), /acknowledge/);
  f.receive(f.original, 'resume');
  f.receive(f.original, 'done');
  f.observer.assertResumed();
});

test('disconnect between readiness and click refuses a send, and an uncertain click cannot be repeated', () => {
  const f = fixture();
  assert.equal(f.observer.ready([f.original]), true);
  f.original.closed = true;
  assert.throws(() => f.observer.click([f.original]), /not ready/);
  f.original.closed = false;
  f.observer.click([f.original]);
  assert.throws(() => f.observer.click([f.original]), /repeat/);
  f.observer.sent(f.original, { type: 'run', data: { requestId: 'run-1' } });
  assert.equal(f.observer.ready([f.original]), false, 'a replay fails the original proof');
  assert.throws(() => f.observer.assertResumed(), /dispatched more than once/);
});

test('a run that already completed or failed cannot authorize the disruption', () => {
  for (const message of ['done', 'error']) {
    const f = fixture();
    f.receive(f.original, message);
    assert.equal(f.observer.accepted(), false);
    assert.equal(f.observer.ready([f.original]), false);
  }
});
