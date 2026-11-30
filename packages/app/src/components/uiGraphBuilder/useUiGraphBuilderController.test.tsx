import assert from 'node:assert/strict';
import test from 'node:test';
import { act } from 'react-dom/test-utils';
import { createRoot } from 'react-dom/client';
import { JSDOM } from 'jsdom';
import {
  type GraphId,
  type Project,
  type ProjectId,
  type UiComponentId,
  type UiGraph,
  type UiGraphId,
} from '@valerypopoff/rivet2-core';
import { useCallback, useState } from 'react';
import { createStore, Provider } from 'jotai';
import { useUiGraphBuilderController } from './useUiGraphBuilderController.js';
import { overlayOpenState } from '../../state/ui.js';

test('builder controller owns selection, confirmed deletion, keyboard deletion, and insertion', async () => {
  const dom = new JSDOM('<div id="root"></div>', { url: 'https://example.test/' });
  const globals = {
    document: dom.window.document,
    HTMLElement: dom.window.HTMLElement,
    window: dom.window,
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  const previousGlobals = new Map(
    Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]),
  );
  for (const [key, value] of Object.entries(globals))
    Object.defineProperty(globalThis, key, { configurable: true, value });

  const project = makeProject();
  const initialUiGraph = project.uiGraphs!['app' as UiGraphId]!;
  let latest!: {
    controller: ReturnType<typeof useUiGraphBuilderController>;
    replaceUiGraph(uiGraph: UiGraph): void;
    uiGraph: UiGraph;
  };

  const Harness = () => {
    const [uiGraph, setUiGraph] = useState(initialUiGraph);
    const updateUiGraph = useCallback((updater: (draft: UiGraph) => void) => {
      setUiGraph((current) => {
        const draft = structuredClone(current);
        updater(draft);
        return draft;
      });
    }, []);
    const controller = useUiGraphBuilderController({ project, uiGraph, updateUiGraph });
    latest = { controller, replaceUiGraph: setUiGraph, uiGraph };
    return null;
  };

  const root = createRoot(dom.window.document.getElementById('root')!);
  const store = createStore();
  try {
    await act(async () =>
      root.render(
        <Provider store={store}>
          <Harness />
        </Provider>,
      ),
    );
    const initialComponentId = initialUiGraph.components[0]!.id;

    await act(async () => latest.controller.activateSettingsComponent(initialComponentId));
    assert.deepEqual([...latest.controller.selectedComponentIdSet], [initialComponentId]);

    const assertIgnoredDelete = async (options: KeyboardEventInit = {}, target: EventTarget = dom.window) => {
      const event = new dom.window.KeyboardEvent('keydown', {
        bubbles: true,
        cancelable: true,
        code: 'Delete',
        ...options,
      });
      await act(async () => target.dispatchEvent(event));
      assert.equal(event.defaultPrevented, false);
      assert.deepEqual(latest.controller.pendingDeleteComponentIds, []);
      assert.equal(latest.uiGraph, initialUiGraph);
      assert.deepEqual([...latest.controller.selectedComponentIdSet], [initialComponentId]);
    };
    const dialog = dom.window.document.createElement('dialog');
    dialog.setAttribute('open', '');
    const dialogButton = dom.window.document.createElement('button');
    dialog.append(dialogButton);
    dom.window.document.body.append(dialog);
    dialogButton.focus();
    await assertIgnoredDelete({}, dialogButton);
    dialog.remove();

    const app = dom.window.document.getElementById('root')!;
    app.classList.add('app');
    app.setAttribute('inert', '');
    await assertIgnoredDelete();
    app.removeAttribute('inert');
    store.set(overlayOpenState, 'evaluations');
    await assertIgnoredDelete();
    store.set(overlayOpenState, undefined);
    await assertIgnoredDelete({ isComposing: true });

    const consumedDelete = new dom.window.KeyboardEvent('keydown', { cancelable: true, code: 'Delete' });
    consumedDelete.preventDefault();
    await act(async () => dom.window.dispatchEvent(consumedDelete));
    assert.deepEqual(latest.controller.pendingDeleteComponentIds, []);
    assert.equal(latest.uiGraph, initialUiGraph);

    const deleteEvent = new dom.window.KeyboardEvent('keydown', { cancelable: true, code: 'Delete' });
    await act(async () => dom.window.dispatchEvent(deleteEvent));
    assert.equal(deleteEvent.defaultPrevented, true);
    assert.deepEqual(latest.controller.pendingDeleteComponentIds, [initialComponentId]);

    await act(async () => latest.controller.confirmDeleteComponents());
    assert.equal(latest.uiGraph.components.length, 0);
    assert.equal(latest.controller.selectedComponentIdSet.size, 0);

    await act(async () => latest.controller.addComponent('markdown'));
    assert.equal(latest.uiGraph.components[0]?.type, 'markdown');
    assert.deepEqual([...latest.controller.selectedComponentIdSet], [latest.uiGraph.components[0]?.id]);

    const externallyRemovedId = latest.uiGraph.components[0]!.id;
    await act(async () => latest.controller.requestDeleteComponents([externallyRemovedId]));
    await act(async () => latest.replaceUiGraph({ ...latest.uiGraph, components: [] }));
    assert.equal(latest.controller.selectedComponentIdSet.size, 0);
    assert.deepEqual(latest.controller.pendingDeleteComponentIds, []);

    await act(async () => latest.controller.addComponent('text'));
    const replacementId = latest.uiGraph.components[0]!.id;
    const secondDeleteEvent = new dom.window.KeyboardEvent('keydown', { cancelable: true, code: 'Delete' });
    await act(async () => dom.window.dispatchEvent(secondDeleteEvent));
    assert.equal(secondDeleteEvent.defaultPrevented, true);
    assert.deepEqual(latest.controller.pendingDeleteComponentIds, [replacementId]);
  } finally {
    try {
      await act(async () => root.unmount());
    } finally {
      dom.window.close();
      for (const [key, descriptor] of previousGlobals) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else Reflect.deleteProperty(globalThis, key);
      }
    }
  }
});

function makeProject(): Project {
  const graphId = 'main' as GraphId;
  const uiGraphId = 'app' as UiGraphId;
  return {
    graphs: {
      [graphId]: {
        connections: [],
        metadata: { description: '', id: graphId, name: 'Main' },
        nodes: [],
      },
    },
    metadata: {
      description: '',
      id: 'project' as ProjectId,
      mainGraphId: graphId,
      title: 'Project',
    },
    uiGraphs: {
      [uiGraphId]: {
        components: [{ id: 'text' as UiComponentId, text: 'Hello', type: 'text' }],
        id: uiGraphId,
        name: 'App',
      },
    },
  };
}
