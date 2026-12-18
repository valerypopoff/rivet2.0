import assert from 'node:assert/strict';
import test from 'node:test';
import 'fake-indexeddb/auto';
import { UiGraphBrowserPersistence } from '@valerypopoff/rivet2-core/web-app-runtime';
import { runWithPreviewStorage } from './RivetWebAppRenderer.js';
import { JSDOM } from 'jsdom';
import { createRoot } from 'react-dom/client';
import { act } from 'react-dom/test-utils';
import type { UiComponentId, UiGraph, UiGraphId } from '@valerypopoff/rivet2-core';
import {
  clearRivetWebAppPreviewPayload,
  RIVET_WEB_APP_PREVIEW_PARAM,
  RivetWebAppPreviewWindow,
  type PreviewActionRequest,
  type PreviewActionResponse,
  writeRivetWebAppPreviewPayload,
} from './RivetWebAppPreviewWindow.js';

test('editor preview storage survives reopening and ignores cancelled writes', async (t) => {
  const graph = makeUiGraph();
  const options = { databaseName: crypto.randomUUID(), location: new URL('https://editor.test/app') };
  const open = async () => {
    const persistence = new UiGraphBrowserPersistence(graph, options);
    t.after(() => persistence.dispose());
    assert.equal((await persistence.initialize()).durable, true);
    return persistence;
  };
  // The editor receives a detached window's first action before opening its store.
  const editor = new UiGraphBrowserPersistence(graph, options);
  t.after(() => editor.dispose());
  const controller = new AbortController();
  const result = await runWithPreviewStorage(editor, controller.signal, async () => ({
    outputs: { unused: { type: 'any', value: () => {} } },
    storagePatch: { chapter: 5 },
  }));
  assert.equal('storagePatch' in result, false);
  assert.equal('outputs' in result, false);
  const detached = await open();
  await assert.rejects(
    runWithPreviewStorage(detached, controller.signal, async (storage) => {
      assert.deepEqual(storage, { chapter: 5 });
      controller.abort();
      return { outputs: {}, storagePatch: { chapter: 6 } };
    }),
    { name: 'AbortError' },
  );
  assert.deepEqual(await detached.loadStoredValues(), { chapter: 5 });
});

test('detached preview requests the parent payload, leaves storage to the editor, and cancels pending work on close', async () => {
  const token = 'preview-token';
  const dom = new JSDOM(`<div id="root"></div>`, {
    url: `https://example.test/?${RIVET_WEB_APP_PREVIEW_PARAM}=${token}`,
  });
  const restoreGlobals = installPreviewGlobals(dom);
  const uiGraph = makeUiGraph();
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem() {
        throw new Error('Browser storage is unavailable.');
      },
    },
  });
  assert.doesNotThrow(() => writeRivetWebAppPreviewPayload(token, { uiGraph }));
  assert.doesNotThrow(() => clearRivetWebAppPreviewPayload(token));
  const rootElement = dom.window.document.getElementById('root')!;
  const root = createRoot(rootElement);
  let unmounted = false;

  try {
    await act(async () => root.render(<RivetWebAppPreviewWindow />));
    const channel = MockBroadcastChannel.instances[0]!;
    const payloadRequest = channel.messages.find(
      (message): message is Extract<PreviewActionRequest, { type: 'requestPayload' }> =>
        message.type === 'requestPayload',
    )!;
    await act(async () => {
      channel.emit({
        payload: { uiGraph },
        requestId: payloadRequest.requestId,
        type: 'previewPayload',
      });
    });
    assert.equal(dom.window.document.title, 'Preview app');

    await act(async () => rootElement.querySelector<HTMLButtonElement>('.rivet-web-app-button')?.click());
    const runRequest = channel.messages.find(
      (message): message is Extract<PreviewActionRequest, { type: 'runAction' }> => message.type === 'runAction',
    )!;
    assert.deepEqual(runRequest.state, { prompt: 'Hello' });
    assert.equal('storage' in runRequest, false);

    await act(async () => {
      channel.emit({
        requestId: runRequest.requestId,
        result: { statePatch: { result: 'Done' } },
        type: 'actionResult',
      });
    });
    assert.equal(rootElement.querySelector('.rivet-web-app-output pre')?.textContent, 'Done');

    await act(async () => rootElement.querySelector<HTMLButtonElement>('.rivet-web-app-button')?.click());
    const pendingRequest = channel.messages.findLast(
      (message): message is Extract<PreviewActionRequest, { type: 'runAction' }> => message.type === 'runAction',
    )!;
    assert.equal('storage' in pendingRequest, false);
    await act(async () => root.unmount());
    unmounted = true;
    assert.equal(
      channel.messages.some(
        (message) => message.type === 'cancelAction' && message.requestId === pendingRequest.requestId,
      ),
      true,
    );
    assert.equal(channel.closed, true);
  } finally {
    if (!unmounted) {
      await act(async () => root.unmount());
    }
    restoreGlobals();
    dom.window.close();
  }
});

class MockBroadcastChannel {
  static instances: MockBroadcastChannel[] = [];
  readonly messages: PreviewActionRequest[] = [];
  closed = false;
  private readonly listeners = new Set<(event: MessageEvent<PreviewActionResponse>) => void>();

  constructor(readonly name: string) {
    MockBroadcastChannel.instances.push(this);
  }

  addEventListener(_type: 'message', listener: (event: MessageEvent<PreviewActionResponse>) => void): void {
    this.listeners.add(listener);
  }

  close(): void {
    this.closed = true;
  }

  emit(data: PreviewActionResponse): void {
    for (const listener of this.listeners) {
      listener({ data } as MessageEvent<PreviewActionResponse>);
    }
  }

  postMessage(message: PreviewActionRequest): void {
    if (this.closed) throw new DOMException('Channel is closed', 'InvalidStateError');
    this.messages.push(message);
  }

  removeEventListener(_type: 'message', listener: (event: MessageEvent<PreviewActionResponse>) => void): void {
    this.listeners.delete(listener);
  }
}

function makeUiGraph(): UiGraph {
  return {
    components: [
      {
        defaultValue: 'Hello',
        id: 'input' as UiComponentId,
        label: 'Prompt',
        stateKey: 'prompt',
        type: 'input',
      },
      {
        action: {
          inputMappings: [{ inputKey: 'prompt', stateKey: 'prompt' }],
          outputs: [{ outputKey: 'result', stateKey: 'result' }],
          type: 'runGraph',
        },
        id: 'button' as UiComponentId,
        label: 'Run',
        type: 'button',
      },
      { id: 'output' as UiComponentId, stateKey: 'result', type: 'output' },
    ],
    id: 'preview-app' as UiGraphId,
    name: 'Preview app',
  };
}

function installPreviewGlobals(dom: JSDOM): () => void {
  const previous = {
    BroadcastChannel: globalThis.BroadcastChannel,
    document: globalThis.document,
    indexedDB: globalThis.indexedDB,
    localStorage: globalThis.localStorage,
    navigator: globalThis.navigator,
    window: globalThis.window,
  };
  MockBroadcastChannel.instances = [];
  Object.defineProperties(globalThis, {
    BroadcastChannel: { configurable: true, value: MockBroadcastChannel },
    document: { configurable: true, value: dom.window.document },
    indexedDB: { configurable: true, value: undefined },
    localStorage: { configurable: true, value: dom.window.localStorage },
    navigator: { configurable: true, value: dom.window.navigator },
    window: { configurable: true, value: dom.window },
  });
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

  return () => {
    Object.defineProperties(globalThis, {
      BroadcastChannel: { configurable: true, value: previous.BroadcastChannel },
      document: { configurable: true, value: previous.document },
      indexedDB: { configurable: true, value: previous.indexedDB },
      localStorage: { configurable: true, value: previous.localStorage },
      navigator: { configurable: true, value: previous.navigator },
      window: { configurable: true, value: previous.window },
    });
    delete (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT;
  };
}
