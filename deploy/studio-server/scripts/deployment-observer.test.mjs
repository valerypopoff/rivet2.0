import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { once } from 'node:events';
// test-style: fixture-read: Inspect only generated caller intent and response evidence in the owned temporary fixture.
import {
  createObserverEvidence,
  assertObserverActive,
  verifyObserverEvidence,
  assertDurableObserverPolicy,
} from './lib/deployment-observer.mjs';

test('new production preparation cannot silently keep the legacy observer lifecycle', () => {
  for (const policy of [undefined, {}, { observerLifecycle: 'legacy' }])
    assert.throws(() => assertDurableObserverPolicy(policy), /durable observer/);
  assert.doesNotThrow(() => assertDurableObserverPolicy({ observerLifecycle: 'durable-v1' }));
});

const hash = (value) => createHash('sha256').update(value).digest('hex');
function fixture() {
  const binding = { operationId: randomUUID(), candidate: hash('candidate') },
    observer = { pid: 42, startTicks: '99' };
  const events = [],
    ready = { ...observer, binding, evidenceProtocol: 1, baselinePassed: true, longCohortStarted: true };
  const requestId = randomUUID(),
    body = JSON.stringify({ requestId, payload: 'original' });
  const receipt = {
    requestId,
    transport: 'fresh-http1',
    delayMs: 0,
    route: 'public',
    startedAt: new Date().toISOString(),
    requestSha256: hash(body),
    requestBytes: Buffer.byteLength(body),
  };
  const completed = {
    ...receipt,
    outcome: 'passed',
    elapsedMs: 1,
    finishedAt: new Date().toISOString(),
    bodySha256: hash('complete-response'),
    bodyBytes: 17,
    correlationId: randomUUID(),
  };
  const terminal = {
    binding,
    observer,
    evidenceProtocol: 1,
    passed: true,
    stopReason: 'requested',
    requests: [completed],
  };
  const files = {
    'fixture.json': { binding, expiresAt: new Date(Date.now() + 60_000).toISOString() },
    'ready.json': ready,
    '/proc/42/stat': `42 (observer) S ${Array(18).fill('0').join(' ')} 99`,
  };
  return {
    binding,
    observer,
    ready,
    receipt,
    completed,
    terminal,
    events,
    files,
    read: async (name) => files[name],
    save: async (name, event) => {
      events.push(structuredClone(event));
    },
  };
}

test('intent precedes sending and only a durably acknowledged full response is credited', async () => {
  const f = fixture(),
    save = f.save;
  let sending = false,
    release;
  const durable = new Promise((resolve) => {
    release = resolve;
  });
  f.save = async (name, event) => {
    await durable;
    await save(name, event);
  };
  const journal = createObserverEvidence(f);
  const intent = journal.write({ kind: 'started', ...f.receipt }).then(() => {
    sending = true;
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(sending, false);
  release();
  await intent;
  await journal.write({ kind: 'completed', ...f.completed });
  assert.equal(journal.failed, false);
  assert.equal(verifyObserverEvidence(f).requests, 1);
  assert.deepEqual(
    f.events.map((e) => e.kind),
    ['started', 'completed'],
  );
});

test(
  'a killed caller with a partial real HTTP response leaves only its original intent',
  { timeout: 15_000 },
  async (t) => {
    const directory = await fs.mkdtemp(path.join(tmpdir(), 'observer-evidence-'));
    t.after(() => fs.rm(directory, { recursive: true, force: true }));
    const server = createServer((_request, response) => {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.write('{"partial":');
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => {
      server.closeAllConnections();
      server.close();
    });
    const f = fixture(),
      module = new URL('./lib/deployment-observer.mjs', import.meta.url).href;
    const child = spawn(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `
    import fs from 'node:fs/promises';
    import { createObserverEvidence } from ${JSON.stringify(module)};
    const input = ${JSON.stringify({ binding: f.binding, observer: f.observer, receipt: f.receipt })};
    const journal = createObserverEvidence({ ...input, save: (name, event) => fs.writeFile(${JSON.stringify(directory)} + '/' + name, JSON.stringify(event), {flag:'wx'}) });
    await journal.write({kind:'started', ...input.receipt});
    const response = await fetch('http://127.0.0.1:${server.address().port}');
    process.stdout.write('received-partial-body');
    await response.text();
    throw Error('The fixture must never finish its partial response');
  `,
      ],
      { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] },
    );
    t.after(() => {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    });
    const exit = once(child, 'exit');
    const [chunk] = await once(child.stdout, 'data');
    assert.match(chunk.toString(), /received-partial-body/);
    child.kill('SIGKILL');
    await exit;
    const files = await fs.readdir(directory);
    assert.deepEqual(files, [`request-${f.receipt.requestId}-started.json`]);
    f.events.push(JSON.parse(await fs.readFile(path.join(directory, files[0]), 'utf8')));
    assert.throws(() => verifyObserverEvidence(f), /incomplete/);
  },
);

for (const kind of ['started', 'completed'])
  test(`failed durable ${kind} write never qualifies the original request`, async () => {
    const f = fixture(),
      originalSave = f.save;
    f.save = async (name, event) => {
      if (event.kind === kind) throw Error('cloud unavailable');
      await originalSave(name, event);
    };
    const journal = createObserverEvidence(f);
    if (kind === 'completed') await journal.write({ kind: 'started', ...f.receipt });
    await assert.rejects(
      journal.write({ kind, ...(kind === 'started' ? f.receipt : f.completed) }),
      /cloud unavailable/,
    );
    assert.equal(journal.failed, true);
    assert.throws(() => verifyObserverEvidence(f), /incomplete/);
  });

test('mid-response loss, replacement identity and modified receipts cannot manufacture original caller evidence', async () => {
  const f = fixture(),
    journal = createObserverEvidence(f);
  await journal.write({ kind: 'started', ...f.receipt });
  assert.throws(() => verifyObserverEvidence(f), /incomplete/);
  await journal.write({ kind: 'completed', ...f.completed });
  for (const mutate of [
    (v) => {
      v.events[1].observer.startTicks = '100';
    },
    (v) => {
      v.events[1].binding.operationId = randomUUID();
    },
    (v) => {
      v.terminal.requests[0].bodySha256 = hash('other response');
    },
    (v) => {
      v.events.push(structuredClone(v.events[1]));
    },
    (v) => {
      v.terminal.passed = false;
    },
  ]) {
    const copy = structuredClone({ binding: f.binding, ready: f.ready, terminal: f.terminal, events: f.events });
    mutate(copy);
    assert.throws(() => verifyObserverEvidence(copy));
  }
  await assert.rejects(journal.write({ kind: 'completed', ...f.completed }), /duplicate/);
});

test('resume requires the original live process, open admission and a durable ready record', async () => {
  const f = fixture();
  assert.deepEqual(await assertObserverActive(f), f.observer);
  for (const mutate of [
    (v) => {
      v['ready.json'].startTicks = 'replacement';
    },
    (v) => {
      v['ready.json'].binding = { operationId: 'foreign' };
    },
    (v) => {
      v['ready.json'].evidenceProtocol = undefined;
    },
    (v) => {
      v['stop'] = {};
    },
    (v) => {
      v['terminal.json'] = {};
    },
    (v) => {
      v['fixture.json'].expiresAt = new Date(0).toISOString();
    },
    (v) => {
      v['/proc/42/stat'] = v['/proc/42/stat'].replace(' S ', ' Z ');
    },
  ]) {
    const files = structuredClone(f.files);
    mutate(files);
    await assert.rejects(assertObserverActive({ binding: f.binding, read: async (name) => files[name] }));
  }
});
