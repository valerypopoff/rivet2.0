import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createRequire } from 'node:module';
import { once } from 'node:events';
import {
  createKubernetesTransport,
  KubernetesExecFailed,
  KubernetesExecOutcomeUnknown,
} from './lib/execution-autoscaler-kubernetes.mjs';
const { WebSocket, WebSocketServer } = createRequire(
  new URL('../../../packages/studio-server-api/package.json', import.meta.url),
)('ws');

async function fixture(t, onConnection, timeoutMs = 2000) {
  const server = http.createServer();
  const sockets = new WebSocketServer({ server });
  sockets.on('connection', onConnection);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    for (const client of sockets.clients) client.terminate();
    sockets.close();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  return createKubernetesTransport({
    origin: `http://127.0.0.1:${server.address().port}`,
    allowLoopbackHttp: true,
    WebSocketClass: WebSocket,
    token: () => 'local-test-only',
    timeoutMs,
  });
}

test('silent long exec survives an idle peer through ping frames, then requires its successful exit', async (t) => {
  let pings = 0,
    calls = 0;
  const api = await fixture(t, (socket) => {
    calls++;
    let lastActivity = Date.now();
    socket.on('ping', () => {
      pings++;
      lastActivity = Date.now();
    });
    const idle = setInterval(() => {
      if (Date.now() - lastActivity > 150) socket.close(1001);
    }, 25);
    const completion = setTimeout(() => {
      socket.send(Buffer.from([1, ...Buffer.from('complete')]));
      socket.send(Buffer.from([3, ...Buffer.from('{"status":"Success"}')]));
      socket.close();
    }, 500);
    socket.once('close', () => {
      clearInterval(idle);
      clearTimeout(completion);
    });
  });
  assert.equal(
    await api.exec('/api/v1/namespaces/test/pods/test/exec', ['long-command'], { keepAliveMs: 25 }),
    'complete',
  );
  assert.ok(pings >= 3);
  assert.equal(calls, 1);
});

test('keepalive never extends the absolute exec deadline or retries uncertain writes', async (t) => {
  let calls = 0,
    pings = 0;
  const api = await fixture(
    t,
    (socket) => {
      calls++;
      socket.on('ping', () => pings++);
    },
    200,
  );
  await assert.rejects(
    api.exec('/api/v1/namespaces/test/pods/test/exec', ['write'], { keepAliveMs: 20 }),
    /deadline exceeded; command outcome is unknown/,
  );
  assert.equal(calls, 1);
  assert.ok(pings > 0);
});

test('lost exec includes bounded close diagnostics without leaking peer reasons or accepting partial output', async (t) => {
  let calls = 0;
  const api = await fixture(t, (socket) => {
    calls++;
    socket.send(Buffer.from([1, ...Buffer.from('partial private output')]));
    socket.close(1012, 'private credential must not be logged');
  });
  await assert.rejects(api.exec('/api/v1/namespaces/test/pods/test/exec', ['write']), (error) => {
    assert.match(error.message, /close code 1012/);
    assert.match(error.message, /outcome is unknown/);
    assert.ok(!error.message.includes('private'));
    return true;
  });
  assert.equal(calls, 1);
});

test('explicit exit status governs success independently of stderr observation', async (t) => {
  let calls = 0;
  const api = await fixture(t, (socket) => {
    calls++;
    socket.send(Buffer.concat([Buffer.from([2]), Buffer.from('a harmless warning')]));
    socket.send(Buffer.concat([Buffer.from([1]), Buffer.from('complete')]));
    socket.send(Buffer.concat([Buffer.from([3]), Buffer.from('{"status":"Success"}')]));
  });
  assert.equal(await api.exec('/exec', ['read']), 'complete');
  const diagnostics = [];
  assert.equal(await api.exec('/exec', ['read'], { onStderr: (chunk) => diagnostics.push(chunk) }), 'complete');
  assert.equal(Buffer.concat(diagnostics).toString(), 'a harmless warning');
  assert.equal(calls, 2);
});

for (const code of ['1', '126', 'private exit detail'])
  test('confirmed exec failure retains only a valid exit code: ' + code, async (t) => {
    let calls = 0;
    const api = await fixture(t, (socket) => {
      calls++;
      socket.send(Buffer.concat([Buffer.from([1]), Buffer.from('private partial stdout')]));
      socket.send(Buffer.concat([Buffer.from([2]), Buffer.from('private stderr')]));
      socket.send(
        Buffer.concat([
          Buffer.from([3]),
          Buffer.from(
            JSON.stringify({
              status: 'Failure',
              reason: 'NonZeroExitCode',
              message: 'private status message',
              details: { causes: [{ reason: 'ExitCode', message: code }] },
            }),
          ),
        ]),
      );
    });
    await assert.rejects(api.exec('/exec', ['write'], { onStderr: () => {} }), (error) => {
      assert.ok(error instanceof KubernetesExecFailed);
      assert.equal(error.exitCode, code === 'private exit detail' ? null : Number(code));
      assert.ok(!JSON.stringify(error).includes('private'));
      assert.ok(!error.message.includes('private'));
      return true;
    });
    assert.equal(calls, 1, 'Failed commands must not be replayed');
  });

test('unrecognized and contradictory exec status cannot confirm a command outcome', async (t) => {
  const statuses = [
    { status: 'NotAStatus' },
    { status: 'Success', details: { causes: [{ reason: 'ExitCode', message: '1' }] } },
  ];
  const api = await fixture(t, (socket) => {
    socket.send(Buffer.concat([Buffer.from([3]), Buffer.from(JSON.stringify(statuses.shift()))]));
  });
  for (let i = 0; i < 2; i++)
    await assert.rejects(api.exec('/exec', ['write']), (error) => {
      assert.ok(error instanceof KubernetesExecOutcomeUnknown);
      return true;
    });
});

test('API failure details cannot masquerade as a retryable command exit', async (t) => {
  const api = await fixture(t, (socket) => {
    socket.send(
      Buffer.concat([
        Buffer.from([3]),
        Buffer.from(
          JSON.stringify({
            status: 'Failure',
            reason: 'Forbidden',
            details: { causes: [{ reason: 'ExitCode', message: '1' }] },
          }),
        ),
      ]),
    );
  });
  await assert.rejects(api.exec('/exec', ['read']), (error) => {
    assert.ok(error instanceof KubernetesExecFailed);
    assert.equal(error.exitCode, null);
    return true;
  });
});

test('invalid keepalive bounds stop before connecting or dispatching a command', async (t) => {
  let calls = 0;
  const api = await fixture(t, () => {
    calls++;
  });
  for (const keepAliveMs of [0, 2147483648, Number.NaN])
    assert.throws(() => api.exec('/exec', ['write'], { keepAliveMs }), /keepalive interval/);
  assert.equal(calls, 0);
});

test('a successful status received after the deadline remains unknown even before the timer runs', async (t) => {
  let now = 0,
    calls = 0;
  t.mock.method(performance, 'now', () => now);
  const api = await fixture(t, (socket) => {
    calls++;
    now = 2000;
    socket.send(Buffer.concat([Buffer.from([3]), Buffer.from('{"status":"Success"}')]));
  });
  await assert.rejects(api.exec('/exec', ['write']), (error) => {
    assert.ok(error instanceof KubernetesExecOutcomeUnknown);
    assert.match(error.message, /deadline/);
    return true;
  });
  assert.equal(calls, 1);
});
