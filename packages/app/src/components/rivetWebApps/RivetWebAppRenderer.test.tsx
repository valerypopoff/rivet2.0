import assert from 'node:assert/strict';
import test from 'node:test';
import { act } from 'react-dom/test-utils';
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import {
  createUiGraphInteractionController,
  getUiGraphChatDraftStateKey,
  getUiGraphChatMessagesStateKey,
  getUiGraphChatPinsStateKey,
  type GraphProgress,
  type UiComponentId,
  type UiGraph,
  type UiGraphId,
} from '@valerypopoff/rivet2-core';
import { getUiGraphChatStorageKey } from '@valerypopoff/rivet2-core/web-app-runtime';
import { createRendererTest } from './rendererTestDom.js';
import { RivetWebAppRenderer, type RivetWebAppActionResult } from './RivetWebAppRenderer.js';

test('React web app actions keep independent loading, reject stale patches, and reset after cancellation', async (t) => {
  const { dom, root, rootElement } = createRendererTest(t);

  const action = {
    outputs: [{ outputKey: 'value', stateKey: 'result' }],
    type: 'runGraph' as const,
  };
  const uiGraph: UiGraph = {
    components: [
      { action, id: 'first-button' as UiComponentId, label: 'First', type: 'button' },
      { action, id: 'second-button' as UiComponentId, label: 'Second', type: 'button' },
      { id: 'result-output' as UiComponentId, label: 'Result', stateKey: 'result', type: 'output' },
    ],
    id: 'ui-graph' as UiGraphId,
    name: 'Test app',
  };
  const pendingActions = new Map<
    UiComponentId,
    {
      abortSignal: AbortSignal;
      reportProgress(progress: GraphProgress): void;
      resolve(result: RivetWebAppActionResult): void;
    }
  >();

  await act(async () => {
    root.render(
      <RivetWebAppRenderer
        uiGraph={uiGraph}
        onRunAction={(componentId, _state, abortSignal, reportProgress) =>
          new Promise((resolve) => pendingActions.set(componentId, { abortSignal, reportProgress, resolve }))
        }
      />,
    );
  });

  await act(async () => {
    const buttons = rootElement.querySelectorAll<HTMLButtonElement>('.rivet-web-app-button');
    buttons[0]?.click();
    buttons[1]?.click();
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 350));
  });

  let buttons = rootElement.querySelectorAll<HTMLButtonElement>('.rivet-web-app-button');
  assert.equal(buttons[0]?.textContent, 'First');
  assert.equal(buttons[1]?.textContent, 'Second');
  assert.equal(buttons[0]?.querySelector('.rivet-web-app-running-indicator') != null, true);
  assert.equal(buttons[1]?.querySelector('.rivet-web-app-running-indicator') != null, true);
  assert.equal(rootElement.querySelectorAll('.rivet-web-app-abort-button').length, 2);
  assert.equal(buttons[0]?.type, 'button');

  await act(async () => {
    pendingActions.get('first-button' as UiComponentId)?.reportProgress({ message: 'Preparing response' });
  });
  const firstActionStack = buttons[0]?.closest('.rivet-web-app-action-stack');
  assert.equal(firstActionStack?.querySelector('.rivet-web-app-progress')?.textContent, 'Preparing response');
  assert.deepEqual(
    [...(firstActionStack?.children ?? [])].map((child) => child.className),
    ['rivet-web-app-button', 'rivet-web-app-abort-button', 'rivet-web-app-progress'],
  );

  await act(async () => {
    pendingActions.get('first-button' as UiComponentId)?.resolve({ outputs: {}, statePatch: { result: 'stale' } });
  });

  buttons = rootElement.querySelectorAll<HTMLButtonElement>('.rivet-web-app-button');
  assert.equal(buttons[0]?.textContent, 'First');
  assert.equal(buttons[1]?.textContent, 'Second');
  assert.equal(rootElement.querySelector('.rivet-web-app-output-content'), null);

  await act(async () => {
    pendingActions.get('second-button' as UiComponentId)?.resolve({
      outputs: {},
      statePatch: { result: 'current' },
    });
  });
  assert.equal(rootElement.querySelector('.rivet-web-app-output pre')?.textContent, 'current');

  await act(async () => {
    rootElement.querySelector<HTMLButtonElement>('.rivet-web-app-reset-button')?.click();
  });
  assert.equal(rootElement.querySelector('.rivet-web-app-output-content'), null);

  await act(async () => {
    rootElement.querySelector<HTMLButtonElement>('.rivet-web-app-button')?.click();
  });
  const pagehideSignal = pendingActions.get('first-button' as UiComponentId)?.abortSignal;

  await act(async () => {
    dom.window.dispatchEvent(new dom.window.Event('pagehide'));
  });
  assert.equal(pagehideSignal?.aborted, true);
  assert.equal(rootElement.querySelector<HTMLButtonElement>('.rivet-web-app-button')?.textContent, 'First');

  await act(async () => {
    rootElement.querySelector<HTMLButtonElement>('.rivet-web-app-button')?.click();
  });
  const unmountSignal = pendingActions.get('first-button' as UiComponentId)?.abortSignal;

  await act(async () => root.render(null));
  assert.equal(unmountSignal?.aborted, true);
});

test('persistent previews save IndexedDB writes across unmount and reattach', { timeout: 5000 }, async (t) => {
  const { dom, root, rootElement, setGlobal } = createRendererTest(t);
  Object.defineProperty(dom.window, 'indexedDB', { value: new IDBFactory() });
  setGlobal('IDBKeyRange', IDBKeyRange);
  const clickRun = async (started: Promise<void>) => {
    const deadline = performance.now() + 2000;
    while (!rootElement.querySelector('.rivet-web-app-button')) {
      assert.ok(performance.now() < deadline, 'IndexedDB preview did not finish loading');
      await act(async () => {
        await new Promise((resolve) => setImmediate(resolve));
      });
    }
    await act(async () => {
      rootElement.querySelector<HTMLButtonElement>('.rivet-web-app-button')!.click();
      await started;
    });
  };

  const button = {
    action: { outputs: [{ outputKey: 'value', stateKey: 'result' }], type: 'runGraph' as const },
    id: 'run-button' as UiComponentId,
    label: 'Run',
    type: 'button' as const,
  };
  const uiGraph = {
    components: [
      button,
      { id: 'result-output' as UiComponentId, label: 'Result', stateKey: 'result', type: 'output' as const },
    ],
    id: 'persistent-preview' as UiGraphId,
    name: 'Persistent preview',
  } satisfies UiGraph;
  const interactionController = createUiGraphInteractionController(uiGraph);
  let abortSignal: AbortSignal | undefined;
  const actionResult = Promise.withResolvers<RivetWebAppActionResult>();
  let resumedStorage: Record<string, unknown> | undefined;
  const started = Promise.withResolvers<void>();
  const resumed = Promise.withResolvers<void>();

  await act(async () => {
    root.render(
      <RivetWebAppRenderer
        interactionController={interactionController}
        preserveActionsOnUnmount
        uiGraph={uiGraph}
        onRunAction={(_componentId, _state, signal) => {
          abortSignal = signal;
          started.resolve();
          return actionResult.promise;
        }}
      />,
    );
  });

  await clickRun(started.promise);
  assert.equal(abortSignal?.aborted, false);

  await act(async () => root.render(null));
  assert.equal(abortSignal?.aborted, false);
  assert.equal(interactionController.getSnapshot().runningComponentIds.has(button.id), true);

  await act(async () => {
    root.render(
      <RivetWebAppRenderer
        interactionController={interactionController}
        preserveActionsOnUnmount
        uiGraph={uiGraph}
        onRunAction={async (_componentId, _state, _signal, _onProgress, storage) => {
          resumedStorage = storage;
          resumed.resolve();
          return { outputs: {} };
        }}
      />,
    );
  });

  const actionCompleted = new Promise<void>((resolve) => {
    const unsubscribe = interactionController.subscribe(() => {
      if (interactionController.getSnapshot().state.result === 'finished') {
        unsubscribe();
        resolve();
      }
    });
  });
  await act(async () => {
    actionResult.resolve({
      outputs: {},
      statePatch: { result: 'finished' },
      storagePatch: { analysis: { summary: 'finished' } },
    });
    await actionCompleted;
  });
  assert.equal(interactionController.getSnapshot().state.result, 'finished');
  assert.equal(interactionController.getSnapshot().runningComponentIds.size, 0);

  await clickRun(resumed.promise);
  assert.equal(rootElement.querySelector('.rivet-web-app-output pre')?.textContent, 'finished');
  assert.deepEqual(resumedStorage, { analysis: { summary: 'finished' } });
});

test('editor selection handles modifier clicks and leaves a lone chat unfocused', async (t) => {
  const { dom, root, rootElement } = createRendererTest(t);

  const firstComponentId = 'first' as UiComponentId;
  const secondComponentId = 'second' as UiComponentId;
  const uiGraph: UiGraph = {
    components: [
      { id: firstComponentId, text: 'First', type: 'text' },
      { id: secondComponentId, text: 'Second', type: 'text' },
    ],
    id: 'ui-graph' as UiGraphId,
    name: 'Test app',
  };
  const interactionController = createUiGraphInteractionController(uiGraph);
  const displayUiGraph: UiGraph = {
    ...uiGraph,
    components: [
      ...uiGraph.components,
      { defaultValue: 'unsaved', id: 'unsaved' as UiComponentId, label: 'Unsaved', stateKey: 'unsaved', type: 'input' },
    ],
  };
  const selectionChanges: Array<[UiComponentId, 'replace' | 'toggle']> = [];

  await act(async () => {
    root.render(
      <RivetWebAppRenderer
        interactionController={interactionController}
        interactionUiGraph={uiGraph}
        uiGraph={displayUiGraph}
        selectedComponentIds={new Set([firstComponentId])}
        onComponentSelectionChange={(componentId, mode) => selectionChanges.push([componentId, mode])}
        onRunAction={async () => ({ outputs: {} })}
      />,
    );
  });

  const frames = rootElement.querySelectorAll<HTMLElement>('.rivet-web-app-component-frame');
  assert.equal(frames[0]?.classList.contains('active'), true);
  assert.equal(frames[1]?.classList.contains('active'), false);
  assert.equal(Object.hasOwn(interactionController.getSnapshot().state, 'unsaved'), false);

  await act(async () => {
    frames[1]?.dispatchEvent(new dom.window.MouseEvent('pointerdown', { bubbles: true, shiftKey: true }));
  });
  assert.deepEqual(selectionChanges, [[secondComponentId, 'toggle']]);

  selectionChanges.length = 0;
  await act(async () => {
    frames[1]?.dispatchEvent(new dom.window.FocusEvent('focusin', { bubbles: true }));
  });
  assert.deepEqual(selectionChanges, [[secondComponentId, 'replace']]);

  selectionChanges.length = 0;
  const chat: UiGraph = {
    ...uiGraph,
    components: [{ id: firstComponentId, type: 'chat', action: { type: 'runGraph' } }],
  };
  await act(async () => {
    root.render(
      <RivetWebAppRenderer
        uiGraph={chat}
        onComponentSelectionChange={(id, mode) => selectionChanges.push([id, mode])}
        onRunAction={async () => ({ outputs: {} })}
      />,
    );
  });
  const composer = rootElement.querySelector('.rivet-web-app-chat-composer textarea');
  assert.ok(composer);
  assert.notEqual(dom.window.document.activeElement, composer);
  assert.deepEqual(selectionChanges, []);
});

test('Chat restores browser state, preserves it through Reset, and flushes only its history from New chat or the options menu', async (t) => {
  const { dom, root, rootElement } = createRendererTest(t, 'https://example.test/apps/chat');

  const chatId = 'chat' as UiComponentId;
  const uiGraph: UiGraph = {
    components: [
      {
        defaultValue: 'ordinary state',
        id: 'input' as UiComponentId,
        label: 'Input',
        stateKey: 'input',
        type: 'input',
      },
      { action: { type: 'runGraph' }, id: chatId, type: 'chat' },
    ],
    id: 'chat-app' as UiGraphId,
    name: 'Chat app',
  };
  const draftKey = getUiGraphChatDraftStateKey(chatId);
  const messagesKey = getUiGraphChatMessagesStateKey(chatId);
  const pinsKey = getUiGraphChatPinsStateKey(chatId);
  const storageKey = getUiGraphChatStorageKey(uiGraph, dom.window.location)!;
  dom.window.localStorage.setItem(
    storageKey,
    JSON.stringify({
      [draftKey]: 'Unsaved draft',
      [messagesKey]: [
        { content: 'Question', role: 'user' },
        { content: 'Response\n\n| Column | Value |\n| --- | --- |\n| Status | Ready |', role: 'assistant' },
      ],
      [pinsKey]: [1],
    }),
  );

  await act(async () => {
    root.render(<RivetWebAppRenderer uiGraph={uiGraph} onRunAction={async () => ({ outputs: {} })} />);
  });

  assert.equal(rootElement.querySelectorAll('.rivet-web-app-chat-message').length, 2);
  assert.equal(
    rootElement.querySelector<HTMLTextAreaElement>('.rivet-web-app-chat-composer textarea')?.value,
    'Unsaved draft',
  );

  await act(async () => rootElement.querySelector<HTMLButtonElement>('.rivet-web-app-reset-button')?.click());
  assert.equal(rootElement.querySelectorAll('.rivet-web-app-chat-message').length, 2);
  assert.equal(rootElement.querySelector<HTMLInputElement>('.rivet-web-app-control')?.value, 'ordinary state');

  const secondUiGraph: UiGraph = { ...uiGraph, id: 'second-chat-app' as UiGraphId, name: 'Second chat app' };
  await act(async () => {
    root.render(<RivetWebAppRenderer uiGraph={secondUiGraph} onRunAction={async () => ({ outputs: {} })} />);
  });
  assert.equal(JSON.parse(dom.window.localStorage.getItem(storageKey)!)[messagesKey].length, 2);
  await act(async () => {
    root.render(<RivetWebAppRenderer uiGraph={uiGraph} onRunAction={async () => ({ outputs: {} })} />);
  });
  assert.equal(rootElement.querySelectorAll('.rivet-web-app-chat-message').length, 2);

  await act(async () => {
    rootElement
      .querySelector<HTMLElement>('[data-rivet-chat-message-index="1"] .rivet-web-app-chat-message')
      ?.dispatchEvent(
        new dom.window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 32, clientY: 48 }),
      );
  });
  assert.deepEqual(
    [...rootElement.querySelectorAll<HTMLButtonElement>('.rivet-web-app-chat-message-context-menu button')].map(
      (button) => button.textContent,
    ),
    ['Open in reading view', 'Remove message'],
  );
  await act(async () =>
    rootElement.querySelector<HTMLButtonElement>('.rivet-web-app-chat-message-context-menu button')?.click(),
  );
  assert.equal(rootElement.querySelector('.rivet-web-app-chat-reading-view')?.getAttribute('role'), 'dialog');
  assert.deepEqual(
    [...rootElement.querySelectorAll('.rivet-web-app-chat-reading-view th, .rivet-web-app-chat-reading-view td')].map(
      (cell) => cell.textContent?.trim(),
    ),
    ['Column', 'Value', 'Status', 'Ready'],
  );
  await act(async () =>
    rootElement.querySelector<HTMLButtonElement>('.rivet-web-app-chat-reading-view-close')?.click(),
  );

  const inspectableUiGraph: UiGraph = {
    ...uiGraph,
    components: uiGraph.components.map((component) =>
      component.type === 'chat' ? { ...component, allowResponseInspection: true } : component,
    ),
  };
  await act(async () => {
    root.render(<RivetWebAppRenderer uiGraph={inspectableUiGraph} onRunAction={async () => ({ outputs: {} })} />);
  });
  await act(async () => {
    rootElement
      .querySelector<HTMLElement>('[data-rivet-chat-message-index="1"] .rivet-web-app-chat-message')
      ?.dispatchEvent(new dom.window.MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
  });
  assert.deepEqual(
    [...rootElement.querySelectorAll<HTMLButtonElement>('.rivet-web-app-chat-message-context-menu button')].map(
      (button) => button.textContent,
    ),
    ['Open in reading view', 'Inspect response', 'Remove message'],
  );
  await act(async () =>
    rootElement.querySelectorAll<HTMLButtonElement>('.rivet-web-app-chat-message-context-menu button')[1]?.click(),
  );
  assert.equal(rootElement.querySelector('.rivet-agent-response-inspector')?.getAttribute('role'), 'dialog');
  assert.match(
    rootElement.querySelector('.rivet-agent-response-inspector-unavailable')?.textContent ?? '',
    /Trace unavailable/,
  );
  await act(async () =>
    rootElement.querySelector<HTMLButtonElement>('.rivet-agent-response-inspector header button')?.click(),
  );

  await act(async () => {
    rootElement
      .querySelector<HTMLElement>('[data-rivet-chat-message-index="1"] .rivet-web-app-chat-message')
      ?.dispatchEvent(new dom.window.MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
  });
  await act(async () =>
    rootElement.querySelectorAll<HTMLButtonElement>('.rivet-web-app-chat-message-context-menu button')[2]?.click(),
  );
  assert.equal(rootElement.querySelectorAll('.rivet-web-app-chat-message').length, 1);
  assert.deepEqual(JSON.parse(dom.window.localStorage.getItem(storageKey)!), {
    [draftKey]: 'Unsaved draft',
    [messagesKey]: [{ content: 'Question', role: 'user' }],
  });

  const newChatButton = rootElement.querySelector<HTMLButtonElement>('.rivet-web-app-chat-new-button');
  assert.equal(newChatButton?.textContent, 'New chat');
  assert.equal(newChatButton?.parentElement?.textContent, 'New chat');
  assert.equal(newChatButton?.nextElementSibling?.classList.contains('rivet-web-app-chat-menu-anchor'), true);
  await act(async () => newChatButton?.click());
  assert.equal(rootElement.querySelectorAll('.rivet-web-app-chat-message').length, 0);
  assert.equal(
    rootElement.querySelector<HTMLTextAreaElement>('.rivet-web-app-chat-composer textarea')?.value,
    'Unsaved draft',
  );
  assert.deepEqual(JSON.parse(dom.window.localStorage.getItem(storageKey)!), { [draftKey]: 'Unsaved draft' });

  await act(async () => rootElement.querySelector<HTMLButtonElement>('.rivet-web-app-chat-menu-button')?.click());
  assert.equal(rootElement.querySelector('.rivet-web-app-chat-menu')?.textContent, 'Flush chat history');
  await act(async () => rootElement.querySelector<HTMLButtonElement>('.rivet-web-app-chat-menu button')?.click());
  assert.equal(rootElement.querySelectorAll('.rivet-web-app-chat-message').length, 0);
  assert.equal(
    rootElement.querySelector<HTMLTextAreaElement>('.rivet-web-app-chat-composer textarea')?.value,
    'Unsaved draft',
  );
  assert.deepEqual(JSON.parse(dom.window.localStorage.getItem(storageKey)!), { [draftKey]: 'Unsaved draft' });
});
