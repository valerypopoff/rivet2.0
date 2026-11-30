import assert from 'node:assert/strict';
import test from 'node:test';
import { createWebviewWindowHandle, getAppWindowHandle, registerGlobalShortcut } from './window.js';

test('createWebviewWindowHandle browser fallback reports popup closure and can close the popup', async () => {
  const originalWindow = globalThis.window;

  let closed = false;
  const popup = {
    get closed() {
      return closed;
    },
    close() {
      closed = true;
    },
  };

  globalThis.window = {
    open: () => popup,
  } as typeof window;

  try {
    const handle = await createWebviewWindowHandle('login', {
      url: 'https://example.com',
      alwaysOnTop: true,
      center: true,
    });

    let closeRequested = 0;
    const unsubscribe = await handle.onCloseRequested?.(() => {
      closeRequested += 1;
    });

    await handle.close();
    await new Promise((resolve) => setTimeout(resolve, 300));

    assert.equal(closed, true);
    assert.equal(closeRequested, 1);

    await unsubscribe?.();
  } finally {
    globalThis.window = originalWindow;
  }
});

test('createWebviewWindowHandle browser fallback fails immediately when the browser blocks the popup', async () => {
  const originalWindow = globalThis.window;
  globalThis.window = {
    open: () => null,
  } as typeof window;

  try {
    await assert.rejects(
      createWebviewWindowHandle('preview', { url: 'https://example.com/preview' }),
      /Browser blocked the detached web app preview\. Allow popups for this site and try again\./,
    );
  } finally {
    globalThis.window = originalWindow;
  }
});

test('native window creation preserves the underlying error and keeps the HTTPS origin', async () => {
  const originalWindow = globalThis.window;
  globalThis.window = { crypto: globalThis.crypto, addEventListener() {} } as unknown as typeof window;
  const { mockIPC, mockWindows, clearMocks } = await import('@tauri-apps/api/mocks');
  let failure: unknown;
  mockIPC((command, args) => {
    assert.equal(command, 'plugin:webview|create_webview_window');
    assert.equal((args as { options: { useHttpsScheme: boolean } }).options.useHttpsScheme, true);
    if (failure) throw failure;
  });
  mockWindows('main');
  try {
    for (const error of ['Window label already exists', { message: 'Permission denied' }, { error: 'Invalid URL' }]) {
      failure = error;
      const message = typeof error === 'string' ? error : 'message' in error ? error.message : error.error;
      await assert.rejects(createWebviewWindowHandle('preview', { url: 'index.html' }), { message });
    }
    failure = undefined;
    await createWebviewWindowHandle('preview', { url: 'index.html' });
  } finally {
    clearMocks();
    globalThis.window = originalWindow;
  }
});

test('native menu subscriptions and pressed-only global shortcuts are disposed once', async () => {
  const originalWindow = globalThis.window;
  globalThis.window = { crypto: globalThis.crypto, addEventListener() {} } as unknown as typeof window;
  const { mockIPC, mockWindows, clearMocks } = await import('@tauri-apps/api/mocks');
  const { emit } = await import('@tauri-apps/api/event');
  let shortcutHandler: { onmessage: (event: { state: string }) => void } | undefined;
  let unregisterCalls = 0;
  let closeError = 'window not found';
  mockIPC(
    (command, args) => {
      if (command === 'plugin:global-shortcut|register') {
        shortcutHandler = (args as { handler: typeof shortcutHandler }).handler;
      } else if (command === 'plugin:global-shortcut|unregister') {
        unregisterCalls += 1;
      } else if (command === 'plugin:window|close') {
        throw new Error(closeError);
      } else {
        assert.fail(`Unexpected native command: ${command}`);
      }
    },
    { shouldMockEvents: true },
  );
  mockWindows('main');
  try {
    const menuEvents: string[] = [];
    const handle = await getAppWindowHandle();
    const unsubscribe = await handle!.onMenuClicked!((event) => menuEvents.push(event.payload));
    await emit('rivet://menu', 'save_project');
    assert.deepEqual(menuEvents, ['save_project']);
    await unsubscribe();
    await emit('rivet://menu', 'open_project');
    assert.deepEqual(menuEvents, ['save_project']);
    let calls = 0;
    const unregister = await registerGlobalShortcut('CommandOrControl+Shift+R', () => {
      calls += 1;
    });
    shortcutHandler!.onmessage({ state: 'Released' });
    shortcutHandler!.onmessage({ state: 'Pressed' });
    assert.equal(calls, 1);
    await unregister();
    await unregister();
    assert.equal(unregisterCalls, 1);
    await handle!.close();
    closeError = 'permission denied';
    await assert.rejects(handle!.close(), /permission denied/);
  } finally {
    clearMocks();
    globalThis.window = originalWindow;
  }
});
