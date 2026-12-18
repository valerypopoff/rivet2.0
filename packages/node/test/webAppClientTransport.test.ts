import { strict as assert } from 'node:assert';
import { afterEach, describe, it } from 'node:test';
import {
  encodeRivetWebAppStorageBinaryFrame,
  RIVET_WEB_APP_BROWSER_STORAGE_RPC_CAPABILITY,
} from '@valerypopoff/rivet2-core/web-app-runtime';

import { createHostedActionRunner, HostedActionError } from '../src/webAppClientTransport.js';
import type { HostedBrowserStorageBridge } from '../src/webAppClientStorageRpc.js';
import type { WebAppClientConfig } from '../src/webAppClientTypes.js';

const originalFetch = globalThis.fetch;
const originalWebSocketDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'WebSocket');
const originalWindowDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'window');

afterEach(() => {
  globalThis.fetch = originalFetch;
  restoreGlobalProperty('WebSocket', originalWebSocketDescriptor);
  restoreGlobalProperty('window', originalWindowDescriptor);
});

function setupWebSocketRunner() {
  const sockets: TestWebSocket[] = [];
  Object.defineProperty(globalThis, 'WebSocket', {
    configurable: true,
    value: class extends TestWebSocket {
      constructor(url: URL) {
        super(url, sockets);
      }
    },
    writable: true,
  });
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: { location: { href: 'https://app.example.test/' } },
    writable: true,
  });

  const runner = createHostedActionRunner({
    ...httpConfig(),
    actionTransport: { socketPath: '/actions/ws', type: 'websocket' },
  });
  return { runner, sockets };
}

void describe('hosted web-app action WebSocket transport', () => {
  for (const supported of [true, false]) {
    void it(`never restarts an aborted unconfirmed action on reconnect (cancel by ID: ${supported})`, async (t) => {
      t.mock.timers.enable({ apis: ['setTimeout'] });
      const { runner, sockets } = setupWebSocketRunner();
      const controller = new AbortController();
      const result = runner.run({ componentId: 'button', signal: controller.signal, state: {}, onProgress() {} });
      const ready = { type: 'server.ready', protocolVersion: 1, capabilities: supported ? ['cancel-request-v1'] : [] };
      const first = sockets[0]!;
      first.open();
      first.receiveJson(ready);
      const { requestId } = JSON.parse(first.sent[1]!);
      first.disconnect(1006);
      controller.abort();
      t.mock.timers.tick(500);
      const second = sockets[1]!;
      second.open();
      second.receiveJson(ready);
      await assert.rejects(result, { name: 'AbortError' });
      assert.deepEqual(
        second.sent.slice(1).map((raw) => JSON.parse(raw)),
        supported ? [{ type: 'action.cancelRequest', requestId }] : [],
      );
      runner.dispose();
    });
  }

  void it('cancels a sent start immediately on the original socket and covers late acceptance', async () => {
    const { runner, sockets } = setupWebSocketRunner();
    const controller = new AbortController();
    const result = runner.run({ componentId: 'button', signal: controller.signal, state: {}, onProgress() {} });
    const socket = sockets[0]!;
    socket.open();
    socket.receiveJson({ type: 'server.ready', protocolVersion: 1, capabilities: ['cancel-request-v1'] });
    const { requestId } = JSON.parse(socket.sent[1]!);
    controller.abort();
    assert.deepEqual(JSON.parse(socket.sent[2]!), { type: 'action.cancelRequest', requestId });
    socket.receiveJson({ type: 'action.accepted', requestId, runId: 'run', sequence: 1 });
    assert.deepEqual(JSON.parse(socket.sent[3]!), { type: 'action.cancel', runId: 'run' });
    socket.receiveJson({ type: 'action.cancelled', requestId, runId: 'run', sequence: 2 });
    await assert.rejects(result, { name: 'AbortError' });
    runner.dispose();
  });

  void it('rejects oversized UTF-8 action envelopes without losing the socket', async () => {
    const { runner, sockets } = setupWebSocketRunner();
    const result = runner.run({
      componentId: 'button',
      signal: new AbortController().signal,
      state: { text: 'é'.repeat(180) },
      onProgress() {},
    });
    const socket = sockets[0]!;
    socket.open();
    socket.receiveJson({ type: 'server.ready', protocolVersion: 1, maxMessageBytes: 340 });
    await assert.rejects(result, { code: 'action_too_large' });
    assert.equal(socket.sent.length, 1);
    assert.equal(socket.readyState, TestWebSocket.OPEN);
    runner.dispose();
  });

  void it('resumes the journal without forwarding a delayed storage read to the replacement socket', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { runner, sockets } = setupWebSocketRunner();
    const read = Promise.withResolvers<string>();
    const get = t.mock.fn(() => read.promise);
    const result = runner.run({
      componentId: 'button',
      onProgress: () => undefined,
      signal: new AbortController().signal,
      state: {},
      browserStorage: { ...bridge({}), get },
    });
    const ready = {
      type: 'server.ready',
      protocolVersion: 1,
      capabilities: [RIVET_WEB_APP_BROWSER_STORAGE_RPC_CAPABILITY],
    };
    const first = sockets[0]!;
    first.open();
    first.receiveJson(ready);
    const requestId = JSON.parse(first.sent[1]!).requestId;
    const ids = { requestId, runId: 'run' };
    first.receiveJson({ type: 'action.accepted', ...ids, sequence: 1 });
    first.receiveJson({
      type: 'storage.get',
      ...ids,
      storageSessionId: crypto.randomUUID(),
      storageRequestId: 'read',
      key: 'chapter',
    });
    assert.equal(get.mock.callCount(), 1);
    first.disconnect(1006);
    t.mock.timers.tick(500);
    const second = sockets[1]!;
    second.open();
    second.receiveJson(ready);
    read.resolve('old data');
    await read.promise;
    assert.equal(second.sent.length, 2);
    assert.deepEqual(JSON.parse(second.sent[1]!), { type: 'run.resume', runId: 'run', lastSequence: 1 });
    second.receiveJson({ type: 'action.completed', ...ids, runId: 'other', sequence: 2, statePatch: {} });
    second.receiveJson({ type: 'action.completed', ...ids, sequence: 2, statePatch: { done: true } });
    assert.deepEqual((await result).statePatch, { done: true });
    runner.dispose();
  });

  void it('never starts an action cancelled during a delayed legacy snapshot', async () => {
    const { runner, sockets } = setupWebSocketRunner();
    const controller = new AbortController();
    let reads = 0;
    let release!: () => void;
    const snapshot = new Promise<void>((resolve) => {
      release = resolve;
    });
    const result = runner.run({
      componentId: 'button',
      onProgress: () => undefined,
      signal: controller.signal,
      state: {},
      browserStorage: {
        ...bridge({}),
        async loadSnapshot() {
          reads++;
          await snapshot;
          return {};
        },
      },
    });
    const socket = sockets[0]!;
    socket.open();
    assert.equal(reads, 0);
    socket.receiveJson({ protocolVersion: 1, type: 'server.ready' });
    assert.equal(reads, 1);
    controller.abort();
    release();
    await assert.rejects(result, { name: 'AbortError' });
    assert.deepEqual(
      socket.sent.map((raw) => JSON.parse(raw).type),
      ['client.hello'],
    );
    runner.dispose();
  });

  void it('drops a delayed commit chunk after timeout without disconnecting a sibling', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { runner, sockets } = setupWebSocketRunner();
    const start = () =>
      runner.run({
        browserStorage: bridge({}),
        componentId: 'button',
        signal: new AbortController().signal,
        state: {},
        onProgress() {},
      });
    const stalled = start();
    const socket = sockets[0]!;
    socket.open();
    socket.receiveJson({
      type: 'server.ready',
      protocolVersion: 1,
      capabilities: [RIVET_WEB_APP_BROWSER_STORAGE_RPC_CAPABILITY],
      browserStorageRpcLimits: { maxActionBytes: 100, maxValueBytes: 100, transferTimeoutMs: 100 },
    });
    const current = start();
    const [first, second] = socket.sent.slice(1).map((raw) => JSON.parse(raw).requestId);
    for (const requestId of [first, second]) {
      socket.receiveJson({ type: 'action.accepted', requestId, runId: requestId, sequence: 1 });
    }
    const storageSessionId = crypto.randomUUID();
    const transferId = crypto.randomUUID();
    socket.receiveJson({
      type: 'storage.commit.start',
      requestId: first,
      runId: first,
      storageSessionId,
      transferId,
      byteLength: 2,
      chunkCount: 1,
    });
    t.mock.timers.tick(100);
    await assert.rejects(stalled, /timed out/);
    socket.receiveBinary(
      encodeRivetWebAppStorageBinaryFrame(storageSessionId, transferId, 0, new TextEncoder().encode('{}')),
    );
    socket.receiveJson({
      type: 'action.completed',
      requestId: second,
      runId: second,
      sequence: 2,
      statePatch: { ok: true },
    });
    assert.deepEqual((await current).statePatch, { ok: true });
    runner.dispose();
  });

  for (const invalid of ['handshake', 'frame'] as const) {
    void it(`settles an invalid ${invalid} with a browser-valid close code and no reconnect`, async (t) => {
      t.mock.timers.enable({ apis: ['setTimeout'] });
      const { runner, sockets } = setupWebSocketRunner();
      const result = runner.run({
        componentId: 'button',
        signal: new AbortController().signal,
        state: {},
        onProgress() {},
      });
      const socket = sockets[0]!;
      socket.open();
      socket.receiveJson({ type: 'server.ready', protocolVersion: invalid === 'handshake' ? 99 : 1 });
      if (invalid === 'frame') socket.receiveBinary(new Uint8Array(1));
      await assert.rejects(result, { code: 'websocket_closed' });
      t.mock.timers.tick(500);
      assert.equal(sockets.length, 1);
      assert.equal(socket.readyState, TestWebSocket.CLOSED);
      runner.dispose();
    });
  }

  void it('does not retry a revoked replacement socket when another action started during backoff', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { runner, sockets } = setupWebSocketRunner();
    const start = () =>
      runner.run({
        componentId: 'button',
        onProgress: () => undefined,
        signal: new AbortController().signal,
        state: {},
      });
    const result = start();
    sockets[0]!.disconnect(1006);
    const other = start();
    const socket = sockets[1];
    assert.ok(socket);
    socket.open();
    socket.receiveJson({ capabilities: [], protocolVersion: 1, type: 'server.ready' });
    assert.equal(
      socket.sent.some((message) => message.includes('action.start')),
      true,
    );

    socket.disconnect(1008, 'Web app access was revoked');
    for (const pending of [result, other])
      await assert.rejects(pending, (error: unknown) => {
        assert.ok(error instanceof HostedActionError);
        assert.equal(error.code, 'websocket_closed');
        assert.match(error.message, /access was revoked/i);
        return true;
      });

    t.mock.timers.tick(20_000);
    assert.equal(sockets.length, 2);
  });
});

void describe('hosted web-app action storage fallback', () => {
  void it('ignores a cancelled HTTP snapshot without clearing a newer storage warning', async () => {
    const controller = new AbortController();
    const runner = createHostedActionRunner(httpConfig());
    globalThis.fetch = async () => assert.fail('Cancelled action reached the network');
    const result = runner.run({
      browserStorage: {
        ...bridge({}),
        clearTransportIncompatibility: () => assert.fail('Cancelled action cleared the warning'),
      },
      componentId: 'button',
      onProgress() {},
      signal: controller.signal,
      state: {},
    });
    controller.abort();
    await assert.rejects(result, { name: 'AbortError' });
  });

  void it('fails before HTTP execution when browser storage exceeds the safe legacy snapshot size', async () => {
    let fetchCalled = false;
    let warning: string | undefined;
    globalThis.fetch = async () => {
      fetchCalled = true;
      return new Response('{}');
    };
    const runner = createHostedActionRunner(httpConfig());

    await assert.rejects(
      runner.run({
        browserStorage: bridge({ large: 'x'.repeat(4 * 1024 * 1024) }, (message) => {
          warning = message;
        }),
        componentId: 'button',
        onProgress: () => undefined,
        signal: new AbortController().signal,
        state: {},
      }),
      (error: unknown) => {
        assert.ok(error instanceof HostedActionError);
        assert.equal(error.code, 'browser_storage_rpc_required');
        return true;
      },
    );

    assert.equal(fetchCalled, false);
    assert.match(warning ?? '', /too large for HTTP action transport/i);
  });

  void it('keeps the legacy HTTP snapshot path for compatible storage sizes', async () => {
    let requestBody: Record<string, unknown> | undefined;
    let cleared = 0;
    globalThis.fetch = async (_input, init) => {
      requestBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return new Response(JSON.stringify({ statePatch: { result: 'ok' }, storagePatch: { saved: true } }), {
        headers: { 'content-type': 'application/json' },
        status: 200,
      });
    };
    const runner = createHostedActionRunner(httpConfig());
    const storage = { small: { value: 1 } };

    const result = await runner.run({
      browserStorage: {
        ...bridge(storage),
        clearTransportIncompatibility: () => {
          cleared += 1;
        },
      },
      componentId: 'button',
      onProgress: () => undefined,
      signal: new AbortController().signal,
      state: { input: 'hello' },
    });

    assert.deepEqual(requestBody?.storage, storage);
    assert.deepEqual(result.storagePatch, { saved: true });
    assert.equal(cleared, 1);
  });
});

function httpConfig(): WebAppClientConfig {
  return {
    actionTransport: { actionPath: '/actions', type: 'http' },
    initialState: {},
    markdownSanitizerPolicy: {} as WebAppClientConfig['markdownSanitizerPolicy'],
    uiGraph: {} as WebAppClientConfig['uiGraph'],
  };
}

function bridge(
  snapshot: Record<string, unknown>,
  reportTransportIncompatibility?: (message: string) => void,
): HostedBrowserStorageBridge {
  return {
    commit: async () => undefined,
    get: async (key) => snapshot[key],
    loadSnapshot: async () => structuredClone(snapshot),
    reportTransportIncompatibility,
  };
}

function restoreGlobalProperty(name: string, descriptor: PropertyDescriptor | undefined): void {
  if (descriptor) {
    Object.defineProperty(globalThis, name, descriptor);
  } else {
    Reflect.deleteProperty(globalThis, name);
  }
}

class TestWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;

  binaryType: BinaryType = 'blob';
  readonly sent: string[] = [];
  readyState = TestWebSocket.CONNECTING;
  private readonly listeners = new Map<string, Array<(event: any) => void>>();

  constructor(
    readonly url: URL,
    sockets: TestWebSocket[],
  ) {
    sockets.push(this);
  }

  addEventListener(type: string, listener: (event: any) => void): void {
    const listeners = this.listeners.get(type) ?? [];
    listeners.push(listener);
    this.listeners.set(type, listeners);
  }

  close(code = 1000, reason = ''): void {
    if (code !== 1000 && (code < 3000 || code > 4999))
      throw new DOMException('Invalid close code', 'InvalidAccessError');
    this.disconnect(code, reason);
  }

  disconnect(code: number, reason = ''): void {
    if (this.readyState === TestWebSocket.CLOSED) return;
    this.readyState = TestWebSocket.CLOSED;
    this.emit('close', { code, reason });
  }

  open(): void {
    this.readyState = TestWebSocket.OPEN;
    this.emit('open', {});
  }

  receiveJson(value: unknown): void {
    this.emit('message', { data: JSON.stringify(value) });
  }

  receiveBinary(data: Uint8Array): void {
    this.emit('message', { data: data.slice().buffer });
  }

  send(data: string | ArrayBufferLike): void {
    this.sent.push(typeof data === 'string' ? data : '[binary]');
  }

  private emit(type: string, event: unknown): void {
    for (const listener of this.listeners.get(type) ?? []) listener(event);
  }
}
