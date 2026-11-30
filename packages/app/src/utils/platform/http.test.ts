import assert from 'node:assert/strict';
import test from 'node:test';
import { NativeResponseType, nativeFetch, nativeHttpClientGet } from './http.js';

async function withNativeResponse(
  response: { status: number; data: unknown } | Error,
  run: (requests: Record<string, unknown>[]) => Promise<void>,
) {
  const previousWindow = globalThis.window;
  const requests: Record<string, unknown>[] = [];
  let bodyRead = false;
  const nativeWindow = {
    __TAURI_INTERNALS__: {
      invoke: async (command: string, _args: unknown, options?: { headers: Record<string, string> }) => {
        if (command === 'plugin:http|fetch') {
          if (response instanceof Error) throw response;
          const request = JSON.parse(decodeURIComponent(options!.headers['client-config']!));
          requests.push({ ...request, headers: Object.fromEntries(request.headers) });
          bodyRead = false;
          return 1;
        }
        assert.ok(!(response instanceof Error));
        if (command === 'plugin:http|fetch_send') {
          return { status: response.status, statusText: '', url: 'https://example.test/', headers: [], rid: 2 };
        }
        assert.equal(command, 'plugin:http|fetch_read_body');
        if (bodyRead) return [1];
        bodyRead = true;
        const bytes = Array.isArray(response.data) ? response.data : new TextEncoder().encode(String(response.data));
        return [...bytes, 0];
      },
    },
  };
  globalThis.window = nativeWindow as unknown as typeof window;
  try {
    await run(requests);
  } finally {
    globalThis.window = previousWindow;
  }
}

test('native HTTP preserves JSON, status and request headers', async () => {
  await withNativeResponse({ status: 200, data: '{"version":"1.0.0"}' }, async (requests) => {
    const result = await nativeFetch('https://example.test/', { headers: { Accept: 'application/json' } });
    assert.deepEqual(result.data, { version: '1.0.0' });
    assert.equal(result.status, 200);
    assert.deepEqual(requests[0]?.headers, { accept: 'application/json' });
  });
});

test('native HTTP preserves error statuses and rejects malformed success JSON or transport failure', async () => {
  await withNativeResponse({ status: 404, data: 'Not found' }, async () => {
    const result = await nativeFetch('https://example.test/');
    assert.equal(result.status, 404);
    assert.equal(result.data, 'Not found');
  });
  await withNativeResponse({ status: 200, data: 'invalid JSON' }, async () => {
    await assert.rejects(nativeFetch('https://example.test/'));
  });
  await withNativeResponse(new Error('connection closed'), async () => {
    await assert.rejects(nativeFetch('https://example.test/'), /connection closed/);
  });
});

test('native binary download preserves every byte', async () => {
  const bytes = [0, 1, 127, 128, 254, 255];
  await withNativeResponse({ status: 200, data: bytes }, async () => {
    const result = await nativeHttpClientGet<number[]>('https://example.test/plugin.tgz', {
      responseType: NativeResponseType.Binary,
    });
    assert.deepEqual(result.data, bytes);
    assert.equal(result.status, 200);
  });
});

test('browser HTTP fallback keeps JSON and binary responses without native IPC', async () => {
  const previousWindow = globalThis.window;
  const previousFetch = globalThis.fetch;
  globalThis.window = {} as typeof window;
  globalThis.fetch = async (url) =>
    String(url).endsWith('.tgz')
      ? new Response(new Uint8Array([0, 128, 255]))
      : new Response('{"version":"1.0.0"}', { status: 200 });
  try {
    assert.deepEqual(await nativeFetch('https://example.test/'), { status: 200, data: { version: '1.0.0' } });
    assert.deepEqual(await nativeHttpClientGet('https://example.test/plugin.tgz'), {
      status: 200,
      data: [0, 128, 255],
    });
  } finally {
    globalThis.fetch = previousFetch;
    globalThis.window = previousWindow;
  }
});
