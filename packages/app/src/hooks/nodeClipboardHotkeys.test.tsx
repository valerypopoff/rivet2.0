import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import React from 'react';
import { JSDOM } from 'jsdom';
import { createRoot } from 'react-dom/client';
import { act } from 'react-dom/test-utils';
import { createStore, getDefaultStore, Provider } from 'jotai';
import {
  createBuiltInRegistry,
  ExecutionRecorder,
  inspectNodePrefabInstance,
  pluginNodeDefinition,
  type ChartNode,
  type NodeId,
  type NodePrefabId,
} from '@valerypopoff/rivet2-core';
import { toast } from 'react-toastify';
import { HostUiConfigProvider, type RivetAppHostUiConfig } from '../providers/HostUiConfigContext.js';
import { graphState, nodesState } from '../state/graph.js';
import { loadedRecordingState } from '../state/execution.js';
import { projectState } from '../state/savedGraphs.js';
import { projectNodeRegistryState } from '../state/plugins.js';
import { clipboardState } from '../state/clipboard.js';
import {
  canvasPositionState,
  editingNodeState,
  hoveringNodeState,
  lastMousePositionState,
  selectedNodesState,
} from '../state/graphBuilder.js';
import {
  dataBusFullRowCountState,
  deleteGraphInputConfirmState,
  overlayOpenState,
  uiFontSizeState,
  type GraphInputDeletionTarget,
} from '../state/ui.js';
import { projectBindingRegistryState } from '../state/projectBindings.js';
import { configureHybridStorageBackend, MemoryAsyncStorage } from '../state/storage.js';
import { createBlankProjectWithDefaultGraph } from '../utils/blankProject.js';
import { commandHistoryStackStatePerGraph, redoStackStatePerGraph, useRedo, useUndo } from '../commands/Command.js';
import { getCanvasClientOffset } from './useCanvasPositioning.js';
import { useCopyNodesHotkeys } from './useCopyNodesHotkeys.js';
import { useCopyNodes } from './useCopyNodes.js';
import { useDeleteNodesCommand } from '../commands/deleteNodeCommand.js';
import { useAddNodeCommand } from '../commands/addNodeCommand.js';
import { useDuplicateNodesCommand } from '../commands/duplicateNodesCommand.js';
import { useDuplicateNodeCommand } from '../commands/duplicateNodeCommand.js';
import { recoverableNodeConnectionsStatePerGraph } from '../state/recoverableNodeConnections.js';
import { usePasteNodesCommand } from '../commands/pasteNodesCommand.js';
import { useEditNodeCommand } from '../commands/editNodeCommand.js';
import { useResizeNodesCommand } from '../commands/resizeNodesCommand.js';
import {
  makeGraph,
  makeGraphInputNode,
  makeSubGraphNode,
  makeTextNode,
  makeConnection,
} from '../domain/graphEditing/testGraphBuilders.js';

async function mount(t: TestContext, policy?: RivetAppHostUiConfig['nodeClipboard']) {
  const dom = new JSDOM(
    '<div id="root"></div><input/><textarea></textarea><select><option>x</option></select><div role="dialog"><button>Confirm</button></div>',
    { url: 'https://rivet.test/' },
  );
  const keys = ['React', 'document', 'localStorage', 'navigator', 'window', 'IS_REACT_ACT_ENVIRONMENT'] as const;
  const previous = keys.map((key) => Object.getOwnPropertyDescriptor(globalThis, key));
  const values = [React, dom.window.document, dom.window.localStorage, dom.window.navigator, dom.window, true];
  keys.forEach((key, index) => Object.defineProperty(globalThis, key, { configurable: true, value: values[index] }));
  const oldStorage = configureHybridStorageBackend(new MemoryAsyncStorage());
  const root = createRoot(dom.window.document.getElementById('root')!);
  t.after(async () => {
    try {
      await act(async () => root.unmount());
    } finally {
      configureHybridStorageBackend(oldStorage);
      keys.forEach((key, index) => {
        if (previous[index]) Object.defineProperty(globalThis, key, previous[index]!);
        else Reflect.deleteProperty(globalThis, key);
      });
      dom.window.close();
    }
  });
  const store = createStore();
  const project = createBlankProjectWithDefaultGraph();
  const graph = project.graphs[project.metadata.mainGraphId!]!;
  graph.nodes = ['a', 'b'].map(
    (id, index) =>
      ({
        id: id as NodeId,
        type: 'text',
        title: id,
        data: { text: id },
        visualData: { x: 100 + index * 400, y: 100, width: 200 },
      }) as ChartNode,
  );
  store.set(projectState, project);
  store.set(graphState, graph);
  let undo!: () => void;
  let redo!: () => void;
  let copy!: ReturnType<typeof useCopyNodes>;
  let remove!: ReturnType<typeof useDeleteNodesCommand>;
  let actions!: {
    add: ReturnType<typeof useAddNodeCommand>;
    duplicate: ReturnType<typeof useDuplicateNodesCommand>;
    duplicateOne: ReturnType<typeof useDuplicateNodeCommand>;
    paste: ReturnType<typeof usePasteNodesCommand>;
    edit: ReturnType<typeof useEditNodeCommand>;
    resize: ReturnType<typeof useResizeNodesCommand>;
  };
  function Harness() {
    useCopyNodesHotkeys();
    undo = useUndo();
    redo = useRedo();
    copy = useCopyNodes();
    remove = useDeleteNodesCommand();
    actions = {
      add: useAddNodeCommand(),
      duplicate: useDuplicateNodesCommand(),
      duplicateOne: useDuplicateNodeCommand(),
      paste: usePasteNodesCommand(),
      edit: useEditNodeCommand(),
      resize: useResizeNodesCommand(),
    };
    return null;
  }
  const render = (nextPolicy = policy) =>
    act(async () =>
      root.render(
        <Provider store={store}>
          <HostUiConfigProvider config={{ nodeClipboard: nextPolicy }}>
            <Harness />
          </HostUiConfigProvider>
        </Provider>,
      ),
    );
  await render();
  const fire = (key: string, target: EventTarget = dom.window.document.body, options: KeyboardEventInit = {}) => {
    const event = new dom.window.KeyboardEvent('keydown', {
      bubbles: true,
      cancelable: true,
      key,
      code: `Key${key.toUpperCase()}`,
      ctrlKey: true,
      ...options,
    });
    target.dispatchEvent(event);
    return event;
  };
  const native = (type: string, target: EventTarget = dom.window.document.body) => {
    const event = new dom.window.Event(type, { bubbles: true, cancelable: true });
    target.dispatchEvent(event);
    return event;
  };
  return {
    dom,
    store,
    graph,
    fire,
    native,
    undo: () => undo(),
    redo: () => redo(),
    copy: () => copy(),
    remove: (...args: Parameters<typeof remove>) => remove(...args),
    get actions() {
      return actions;
    },
    root,
    render,
  };
}

void test('copied library nodes keep their copy-time definition across a project replacement', async (t) => {
  const { store, graph, copy, fire, undo, redo } = await mount(t);
  const source = structuredClone(graph.nodes[0]!);
  const id = 'copied-library' as NodePrefabId;
  act(() => {
    store.set(projectState, { ...store.get(projectState), nodePrefabs: { [id]: { id, sourceNode: source } } });
    store.set(nodesState, [{ ...source, type: 'nodePrefabInstance', data: { prefabId: id } }]);
    store.set(selectedNodesState, [source.id]);
    copy();
  });
  const clipboard = store.get(clipboardState);
  assert.ok(clipboard?.type === 'nodes');
  assert.equal(clipboard.nodePrefabs?.[id]?.sourceNode.type, 'text');
  const destination = createBlankProjectWithDefaultGraph();
  act(() => {
    store.set(projectState, destination);
    store.set(graphState, destination.graphs[destination.metadata.mainGraphId!]!);
  });
  act(() => {
    fire('v');
  });
  const pasted = store.get(nodesState).find((node) => node.type === 'text');
  assert.ok(pasted);
  assert.deepEqual(pasted.data, source.data);
  assert.notEqual(pasted.id, source.id);
  act(() => undo());
  assert.equal(store.get(nodesState).length, 0);
  act(() => redo());
  assert.deepEqual(store.get(nodesState)[0]?.data, source.data);
});

for (const nativeEvents of [false, true]) {
  test(`failed library Cut preserves the clipboard, graph and history (native=${nativeEvents})`, async (t) => {
    const { store, graph, copy, fire, native } = await mount(t, { nativeEvents });
    act(() => {
      store.set(selectedNodesState, [graph.nodes[1]!.id]);
      copy();
      store.set(nodesState, [{ ...graph.nodes[0]!, type: 'nodePrefabInstance', data: { prefabId: 'missing' } }]);
      store.set(selectedNodesState, [graph.nodes[0]!.id]);
    });
    const before = store.get(graphState);
    const clipboard = store.get(clipboardState);
    const history = store.get(commandHistoryStackStatePerGraph);
    act(() => {
      nativeEvents ? native('cut') : fire('x');
    });
    assert.equal(store.get(graphState), before);
    assert.equal(store.get(clipboardState), clipboard);
    assert.equal(store.get(commandHistoryStackStatePerGraph), history);
    assert.deepEqual(store.get(selectedNodesState), [graph.nodes[0]!.id]);
  });
}

test('Delete/Undo restores the removed library definition and parked wires across repeated history', async (t) => {
  const { store, graph, remove, undo, redo } = await mount(t);
  const id = 'history-library' as NodePrefabId;
  const definition = { id, sourceNode: structuredClone(graph.nodes[0]!) };
  const nodeId = graph.nodes[0]!.id;
  const graphId = graph.metadata!.id!;
  const wire = makeConnection({
    outputNodeId: graph.nodes[1]!.id,
    inputNodeId: nodeId,
    inputId: 'missing-input' as never,
  });
  const assertRestoredLink = () => {
    const restored = store.get(nodesState).find((node) => node.id === nodeId);
    assert.ok(restored, 'Undo must restore the deleted link');
    assert.equal(inspectNodePrefabInstance(store.get(projectState), restored), undefined);
    assert.deepEqual(store.get(projectState).nodePrefabs?.[id], definition);
    assert.deepEqual(store.get(recoverableNodeConnectionsStatePerGraph)[graphId]?.[nodeId], [wire]);
  };
  act(() => {
    store.set(projectState, { ...store.get(projectState), nodePrefabs: { [id]: definition } });
    store.set(nodesState, [
      { ...graph.nodes[0]!, type: 'nodePrefabInstance', data: { prefabId: id } },
      graph.nodes[1]!,
    ]);
    store.set(recoverableNodeConnectionsStatePerGraph, { [graphId]: { [nodeId]: [wire] } });
    remove({ nodeIds: [nodeId] });
    assert.equal(store.get(recoverableNodeConnectionsStatePerGraph)[graphId]?.[nodeId], undefined);
    store.set(projectState, { ...store.get(projectState), nodePrefabs: {} });
    undo();
  });
  assertRestoredLink();
  act(() => {
    redo();
    assert.equal(
      store.get(nodesState).some((node) => node.id === nodeId),
      false,
    );
    assert.equal(store.get(recoverableNodeConnectionsStatePerGraph)[graphId]?.[nodeId], undefined);
    undo();
  });
  assertRestoredLink();
});

for (const action of ['add', 'paste', 'duplicate', 'duplicateOne'] as const) {
  test(`${action} Redo restores required library definitions`, async (t) => {
    const view = await mount(t);
    const { store, graph, undo, redo } = view;
    const source = graph.nodes[0]!;
    const id = 'redo-source' as NodePrefabId;
    const linked = { ...source, type: 'nodePrefabInstance', data: { prefabId: id } };
    act(() => {
      store.set(projectState, { ...store.get(projectState), nodePrefabs: { [id]: { id, sourceNode: source } } });
      store.set(nodesState, action === 'duplicate' || action === 'duplicateOne' ? [linked] : []);
      if (action === 'add') view.actions.add({ nodeType: `nodePrefabInstance:${id}`, position: { x: 0, y: 0 } });
      if (action === 'paste') view.actions.paste({ nodes: [linked], connections: [], position: { x: 0, y: 0 } });
      if (action === 'duplicate') view.actions.duplicate({ nodeIds: [linked.id], delta: { x: 10, y: 10 } });
      if (action === 'duplicateOne') view.actions.duplicateOne({ nodeId: linked.id });
      undo();
      if (action === 'duplicate' || action === 'duplicateOne') store.set(nodesState, []);
      store.set(projectState, { ...store.get(projectState), nodePrefabs: {} });
      redo();
    });
    assert.equal(store.get(nodesState).length, 1);
    assert.equal(inspectNodePrefabInstance(store.get(projectState), store.get(nodesState)[0]!), undefined);
  });
}

test('merged Detach Undo keeps its first library capture and never overwrites a newer source', async (t) => {
  const view = await mount(t);
  const { store, graph, undo } = view;
  const source = graph.nodes[0]!;
  const id = 'detach-source' as NodePrefabId;
  act(() => {
    store.set(projectState, { ...store.get(projectState), nodePrefabs: { [id]: { id, sourceNode: source } } });
    store.set(nodesState, [{ ...source, type: 'nodePrefabInstance', data: { prefabId: id } }]);
    view.actions.edit({ nodeId: source.id, newNode: source });
    store.set(projectState, { ...store.get(projectState), nodePrefabs: {} });
    view.actions.edit({ nodeId: source.id, newNode: { title: 'After detach' } });
    undo();
  });
  assert.equal(store.get(nodesState)[0]!.type, 'nodePrefabInstance');
  assert.deepEqual(store.get(projectState).nodePrefabs?.[id]?.sourceNode, source);
  act(() => {
    view.remove({ nodeIds: [source.id] });
    store.set(projectState, {
      ...store.get(projectState),
      nodePrefabs: { [id]: { id, sourceNode: { ...source, data: { text: 'newer' } } } },
    });
    undo();
  });
  assert.deepEqual(store.get(projectState).nodePrefabs?.[id]?.sourceNode.data, { text: 'newer' });
});

test('malformed current definitions reject Undo without consuming history or modifying the graph', async (t) => {
  const { store, graph, remove, undo } = await mount(t);
  const source = graph.nodes[0]!;
  const id = 'malformed-source' as NodePrefabId;
  act(() => {
    store.set(projectState, { ...store.get(projectState), nodePrefabs: { [id]: { id, sourceNode: source } } });
    store.set(nodesState, [{ ...source, type: 'nodePrefabInstance', data: { prefabId: id } }]);
    remove({ nodeIds: [source.id] });
    store.set(projectState, {
      ...store.get(projectState),
      nodePrefabs: { [id]: { id, sourceNode: { ...source, type: 'nodePrefabInstance' } } },
    });
  });
  const before = store.get(graphState);
  const history = store.get(commandHistoryStackStatePerGraph);
  act(() => undo());
  assert.equal(store.get(graphState), before);
  assert.equal(store.get(commandHistoryStackStatePerGraph), history);
});

test('add rejects a malformed library source without throwing or changing history', async (t) => {
  const view = await mount(t);
  const { store, graph } = view;
  const id = 'malformed-add-source' as NodePrefabId;
  for (const sourceNode of [undefined, { ...graph.nodes[0]!, visualData: undefined }]) {
    act(() => {
      store.set(projectState, {
        ...store.get(projectState),
        nodePrefabs: { [id]: { id, sourceNode: sourceNode as unknown as ChartNode } },
      });
    });
    const before = store.get(graphState);
    const history = store.get(commandHistoryStackStatePerGraph);
    assert.doesNotThrow(() =>
      act(() => view.actions.add({ nodeType: `nodePrefabInstance:${id}`, position: { x: 0, y: 0 } })),
    );
    assert.equal(store.get(graphState), before);
    assert.equal(store.get(commandHistoryStackStatePerGraph), history);
  }
});

test('add Redo rejects a missing source body without throwing or consuming the entry', async (t) => {
  const view = await mount(t);
  const { store, graph, undo, redo } = view;
  const id = 'add-redo-source' as NodePrefabId;
  act(() => {
    store.set(projectState, { ...store.get(projectState), nodePrefabs: { [id]: { id, sourceNode: graph.nodes[0]! } } });
    store.set(nodesState, []);
    view.actions.add({ nodeType: `nodePrefabInstance:${id}`, position: { x: 0, y: 0 } });
    undo();
    store.set(projectState, {
      ...store.get(projectState),
      nodePrefabs: { [id]: { id, sourceNode: undefined as never } },
    });
  });
  const before = store.get(graphState);
  const redoBefore = store.get(redoStackStatePerGraph);
  const historyBefore = store.get(commandHistoryStackStatePerGraph);
  assert.doesNotThrow(() => act(() => redo()));
  assert.equal(store.get(graphState), before);
  assert.equal(store.get(redoStackStatePerGraph), redoBefore);
  assert.equal(store.get(commandHistoryStackStatePerGraph), historyBefore);
  act(() => {
    store.set(projectState, {
      ...store.get(projectState),
      nodePrefabs: { [id]: { id, sourceNode: graph.nodes[0]! } },
    });
    redo();
  });
  assert.equal(store.get(nodesState).length, 1, 'A repaired definition must permit retrying the same Redo entry');
  assert.equal(inspectNodePrefabInstance(store.get(projectState), store.get(nodesState)[0]!), undefined);
});

for (const action of ['undo', 'redo'] as const) {
  test(`${action} reports an unavailable source plugin and preserves the complete history state`, async (t) => {
    const view = await mount(t);
    const { store, graph, undo, redo } = view;
    const id = 'plugin-history-source' as NodePrefabId;
    const source: ChartNode = { ...graph.nodes[0]!, type: 'history-plugin-node' };
    const loadedRegistry = createBuiltInRegistry();
    loadedRegistry.registerPlugin({
      id: 'history-test-plugin',
      register(register) {
        register(
          pluginNodeDefinition(
            {
              create: () => structuredClone(source),
              getInputDefinitions: () => [],
              getOutputDefinitions: () => [],
              process: async () => ({}),
              getUIData: () => ({}),
              getEditors: () => [],
              getBody: () => undefined,
            },
            'History plugin node',
          ),
        );
      },
    });
    const messages: unknown[] = [];
    t.mock.method(toast, 'error', (message: unknown) => {
      messages.push(message);
      return 'history-error';
    });
    act(() => {
      store.set(projectNodeRegistryState, loadedRegistry);
    });
    act(() => {
      store.set(projectState, { ...store.get(projectState), nodePrefabs: { [id]: { id, sourceNode: source } } });
      if (action === 'undo') {
        store.set(nodesState, [{ ...source, type: 'nodePrefabInstance', data: { prefabId: id } }]);
        view.remove({ nodeIds: [source.id] });
      } else {
        store.set(nodesState, []);
        view.actions.add({ nodeType: `nodePrefabInstance:${id}`, position: { x: 0, y: 0 } });
        undo();
      }
      store.set(projectState, { ...store.get(projectState), nodePrefabs: {} });
      store.set(projectNodeRegistryState, createBuiltInRegistry());
    });
    const before = {
      project: store.get(projectState),
      graph: store.get(graphState),
      recovery: store.get(recoverableNodeConnectionsStatePerGraph),
      history: store.get(commandHistoryStackStatePerGraph),
      redo: store.get(redoStackStatePerGraph),
      selection: store.get(selectedNodesState),
    };
    assert.doesNotThrow(() => act(() => view[action]()));
    assert.equal(store.get(projectState), before.project);
    assert.equal(store.get(graphState), before.graph);
    assert.equal(store.get(recoverableNodeConnectionsStatePerGraph), before.recovery);
    assert.equal(store.get(commandHistoryStackStatePerGraph), before.history);
    assert.equal(store.get(redoStackStatePerGraph), before.redo);
    assert.equal(store.get(selectedNodesState), before.selection);
    assert.equal(messages.length, 1);
    assert.match(String(messages[0]), /history-plugin-node.*unavailable/i);
    assert.match(String(messages[0]), /plugin.*retry|plugin.*try.*again/i);
    act(() => {
      store.set(projectNodeRegistryState, loadedRegistry);
      view[action]();
    });
    assert.equal(store.get(nodesState).length, 1);
    assert.equal(inspectNodePrefabInstance(store.get(projectState), store.get(nodesState)[0]!), undefined);
    assert.equal(messages.length, 1, 'Retry succeeds without another error');
  });
}

for (const action of ['add', 'paste', 'duplicate', 'duplicateOne'] as const) {
  test(`${action} Undo removes only the retired node's parked-wire entry`, async (t) => {
    const view = await mount(t);
    const { store, graph, undo } = view;
    const id = 'undo-owner' as NodePrefabId;
    const source = graph.nodes[0]!;
    const other = graph.nodes[1]!;
    const linked = { ...source, type: 'nodePrefabInstance', data: { prefabId: id } };
    act(() => {
      store.set(projectState, { ...store.get(projectState), nodePrefabs: { [id]: { id, sourceNode: source } } });
      store.set(nodesState, action.startsWith('duplicate') ? [linked, other] : [other]);
      if (action === 'add') view.actions.add({ nodeType: `nodePrefabInstance:${id}`, position: { x: 0, y: 0 } });
      if (action === 'paste') view.actions.paste({ nodes: [linked], connections: [], position: { x: 0, y: 0 } });
      if (action === 'duplicate') view.actions.duplicate({ nodeIds: [linked.id], delta: { x: 10, y: 10 } });
      if (action === 'duplicateOne') view.actions.duplicateOne({ nodeId: linked.id });
    });
    const added = store.get(nodesState).at(-1)!;
    const parked = makeConnection({ outputNodeId: other.id, inputNodeId: added.id, inputId: 'missing-input' as never });
    const unrelated = { ...parked, inputNodeId: other.id };
    act(() => {
      // Source edits can park wires without adding a graph-history entry.
      store.set(recoverableNodeConnectionsStatePerGraph, {
        [graph.metadata!.id!]: { [added.id]: [parked], [other.id]: [unrelated] },
      });
      undo();
    });
    assert.deepEqual(store.get(recoverableNodeConnectionsStatePerGraph)[graph.metadata!.id!], {
      [other.id]: [unrelated],
    });
  });
}

for (const action of ['duplicate', 'duplicateOne'] as const) {
  test(`${action} rejects a broken library source without creating another broken node`, async (t) => {
    const view = await mount(t);
    const { store, graph } = view;
    const linked = { ...graph.nodes[0]!, type: 'nodePrefabInstance', data: { prefabId: 'missing' } };
    act(() => {
      store.set(nodesState, [linked]);
      if (action === 'duplicate') view.actions.duplicate({ nodeIds: [linked.id], delta: { x: 10, y: 10 } });
      else view.actions.duplicateOne({ nodeId: linked.id });
    });
    assert.deepEqual(store.get(nodesState), [linked]);
    assert.deepEqual(store.get(commandHistoryStackStatePerGraph), {});
  });
}

test('removing a broken duplicate-ID variant is an allowed repair', async (t) => {
  const view = await mount(t);
  const { store, graph } = view;
  const id = 'valid-current' as NodePrefabId;
  const variants = [
    { id: 'duplicate', data: { prefabId: 'missing-a' } },
    { id: 'duplicate', data: { prefabId: 'missing-b' } },
  ];
  act(() => {
    store.set(projectState, { ...store.get(projectState), nodePrefabs: { [id]: { id, sourceNode: graph.nodes[0]! } } });
    store.set(nodesState, [{ ...graph.nodes[0]!, type: 'nodePrefabInstance', data: { prefabId: id }, variants }]);
    view.actions.edit({ nodeId: graph.nodes[0]!.id, newNode: { variants: [variants[1]!] } });
  });
  assert.deepEqual(store.get(nodesState)[0]!.variants, [variants[1]!]);
  const history = store.get(commandHistoryStackStatePerGraph);
  act(() => {
    view.actions.edit({ nodeId: graph.nodes[0]!.id, newNode: { variants: [variants[1]!, variants[1]!] } });
  });
  assert.deepEqual(store.get(nodesState)[0]!.variants, [variants[1]!], 'A repair must not permit duplicating damage');
  assert.equal(store.get(commandHistoryStackStatePerGraph), history);
});

test('ordinary edits to broken links and resize history remain safe', async (t) => {
  const view = await mount(t);
  const { store, graph, undo } = view;
  const source = graph.nodes[0]!;
  const id = 'resize-source' as NodePrefabId;
  act(() => {
    store.set(nodesState, [{ ...source, type: 'nodePrefabInstance', data: { prefabId: id } }]);
    view.actions.edit({ nodeId: source.id, newNode: { title: 'Repair notes' } });
    undo();
  });
  assert.equal(store.get(nodesState)[0]!.title, source.title);
  act(() => {
    store.set(projectState, { ...store.get(projectState), nodePrefabs: { [id]: { id, sourceNode: source } } });
    const previousNode = store.get(nodesState)[0]!;
    view.actions.resize({ changes: [{ nodeId: source.id, previousNode, nextBounds: { x: 0, width: 400 } }] });
    store.set(nodesState, [{ ...source, visualData: { ...source.visualData, width: 400 } }]);
    store.set(projectState, { ...store.get(projectState), nodePrefabs: {} });
    undo();
  });
  assert.equal(inspectNodePrefabInstance(store.get(projectState), store.get(nodesState)[0]!), undefined);
  assert.equal(store.get(nodesState)[0]!.visualData.width, source.visualData.width);
});

for (const nativeEvents of [false, true]) {
  test(`clipboard uses current provider state, canvas coordinates and undo history (native=${nativeEvents})`, async (t) => {
    const { store, fire, native, graph, undo, redo } = await mount(t, { nativeEvents });
    const defaultStore = getDefaultStore();
    const oldClipboard = defaultStore.get(clipboardState);
    t.after(() => defaultStore.set(clipboardState, oldClipboard));
    defaultStore.set(clipboardState, undefined);
    // Consecutive events have no intervening React render.
    act(() => {
      store.set(selectedNodesState, ['b' as NodeId]);
      assert.equal(fire('c').defaultPrevented, true);
      assert.equal(defaultStore.get(clipboardState), undefined);
      const copied = store.get(clipboardState);
      assert.equal(copied?.type, 'nodes');
      if (copied?.type !== 'nodes') throw new Error('Expected copied nodes');
      assert.deepEqual(
        copied.nodes.map((node) => node.id),
        ['b'],
      );
      store.set(canvasPositionState, { x: 20, y: -10, zoom: 2 });
      store.set(dataBusFullRowCountState, 2);
      store.set(uiFontSizeState, 14);
      const offset = getCanvasClientOffset(2, 14);
      assert.deepEqual(offset, { x: 0, y: 100 }, 'Two full Data Bus rows reserve client space');
      store.set(lastMousePositionState, { x: 640, y: 400 + offset.y });
      const event = nativeEvents ? native('paste') : fire('v');
      assert.equal(event.defaultPrevented, true);
      const nodes = store.get(nodesState);
      assert.equal(nodes.length, 3, 'One event must apply exactly one paste');
      assert.equal(nodes[2]!.visualData.x, 300);
      assert.equal(nodes[2]!.visualData.y, 210);
      assert.equal(store.get(commandHistoryStackStatePerGraph)[graph.metadata!.id!]!.length, 1);
    });
    await act(async () => undo());
    assert.equal(store.get(nodesState).length, 2);
    await act(async () => redo());
    assert.equal(store.get(nodesState).length, 3);
    act(() => {
      store.set(selectedNodesState, ['a' as NodeId]);
      const cut = nativeEvents ? native('cut') : fire('x');
      assert.equal(cut.defaultPrevented, true);
      assert.equal(store.get(nodesState).length, 2);
      const clipboard = store.get(clipboardState);
      assert.equal(clipboard?.type === 'nodes' && clipboard.nodes[0]!.id, 'a');
    });
    await act(async () => undo());
    assert.equal(store.get(nodesState).length, 3);
  });
}

test('an attached recording protects live edits and history until unload', async (t) => {
  const { store, graph, fire, undo, redo, actions } = await mount(t);
  const a = graph.nodes[0]!.id;
  const b = graph.nodes[1]!.id;
  act(() => {
    actions.edit({ nodeId: a, newNode: { title: 'Before playback' } });
    const edited = store.get(nodesState);
    assert.equal(edited[0]!.title, 'Before playback');
    store.set(loadedRecordingState, {
      path: 'local.rivet-recording',
      recorder: new ExecutionRecorder(),
      projectId: store.get(projectState).metadata.id,
      projectPath: null,
    });
    actions.edit({ nodeId: b, newNode: { title: 'Blocked' } });
    assert.equal(store.get(nodesState), edited);
    undo();
    assert.equal(store.get(nodesState), edited);

    store.set(selectedNodesState, [b]);
    fire('c');
    const copied = store.get(clipboardState);
    assert.equal(copied?.type, 'nodes');
    assert.deepEqual(
      copied.nodes.map((node) => node.id),
      [b],
    );
    store.set(selectedNodesState, [a]);
    for (const key of ['x', 'v', 'd']) {
      assert.ok(fire(key).defaultPrevented, key);
      assert.equal(store.get(nodesState), edited, key);
    }
    assert.equal(store.get(clipboardState), copied);

    store.set(loadedRecordingState, null);
    undo();
    assert.deepEqual(store.get(nodesState), graph.nodes);
    redo();
    assert.deepEqual(store.get(nodesState), edited);
  });
});

test('hosted hovered-node fallback is opt-in and never permits hover-only cut', async (t) => {
  const { store, fire, native, root, render } = await mount(t);
  store.set(hoveringNodeState, 'a' as NodeId);
  assert.equal(fire('c').defaultPrevented, false);
  assert.equal(fire('d').defaultPrevented, false);
  assert.equal(native('copy').defaultPrevented, false);
  // Change policy without remounting the hook; no old listeners may survive.
  await render({ useHoveredNodeFallback: true, nativeEvents: true });
  act(() => {
    assert.equal(native('copy').defaultPrevented, true);
    assert.equal(native('cut').defaultPrevented, false);
    assert.equal(fire('d').defaultPrevented, true);
    assert.equal(store.get(nodesState).length, 3);
  });
  await render({ useHoveredNodeFallback: false, nativeEvents: false });
  assert.equal(native('copy').defaultPrevented, false);
  assert.equal(fire('d').defaultPrevented, false);
  await act(async () => root.unmount());
  assert.equal(fire('d').defaultPrevented, false, 'Unmount releases all clipboard listeners');
  assert.equal(native('paste').defaultPrevented, false);
});

test('clipboard admission preserves state across controls, dialogs, locks and empty clipboards', async (t) => {
  const { dom, store, fire, native } = await mount(t, { nativeEvents: true });
  act(() => {
    store.set(selectedNodesState, ['a' as NodeId]);
    fire('c');
    const clipboard = store.get(clipboardState);
    for (const selector of ['input', 'textarea', 'select', 'button']) {
      const element = dom.window.document.querySelector<HTMLElement>(selector)!;
      element.focus();
      assert.equal(fire('x').defaultPrevented, false, `Active ${selector}`);
      element.blur();
      assert.equal(fire('x', element).defaultPrevented, false, `Target ${selector}`);
      assert.equal(native('cut', element).defaultPrevented, false);
    }
    const editable = dom.window.document.createElement('div');
    Object.defineProperty(editable, 'isContentEditable', { value: true });
    dom.window.document.body.append(editable);
    assert.equal(fire('x', editable).defaultPrevented, false);
    for (const options of [{ altKey: true }, { shiftKey: true }, { isComposing: true }]) {
      assert.equal(fire('x', undefined, options).defaultPrevented, false);
    }
    const consumed = new dom.window.KeyboardEvent('keydown', {
      bubbles: true,
      cancelable: true,
      key: 'x',
      ctrlKey: true,
    });
    consumed.preventDefault();
    dom.window.document.body.dispatchEvent(consumed);
    store.set(overlayOpenState, 'evaluations');
    assert.equal(fire('x').defaultPrevented, false);
    store.set(overlayOpenState, undefined);

    const dialog = dom.window.document.createElement('dialog');
    dialog.setAttribute('open', '');
    dialog.innerHTML = '<button>Confirm</button>';
    dom.window.document.body.append(dialog);
    const button = dialog.querySelector('button')!;
    button.focus();
    assert.equal(fire('x').defaultPrevented, false, 'Native dialog focus');
    assert.equal(native('cut', button).defaultPrevented, false);
    dialog.remove();

    const unfocusedDialog = dom.window.document.querySelector('[role="dialog"]')!;
    unfocusedDialog.setAttribute('aria-modal', 'true');
    for (const key of ['x', 'd', 'v']) assert.equal(fire(key, dom.window).defaultPrevented, false);
    for (const type of ['copy', 'cut', 'paste']) assert.equal(native(type, dom.window).defaultPrevented, false);
    unfocusedDialog.removeAttribute('aria-modal');

    const app = dom.window.document.getElementById('root')!;
    app.classList.add('app');
    for (const element of [dom.window.document.documentElement, dom.window.document.body, app]) {
      element.setAttribute('inert', '');
      assert.equal(fire('x', dom.window).defaultPrevented, false);
      element.removeAttribute('inert');
    }
    assert.equal(store.get(clipboardState), clipboard, 'Blocked shortcuts leave the captured clipboard untouched');
    store.set(editingNodeState, 'a' as NodeId);
    assert.equal(fire('x').defaultPrevented, false);
    store.set(editingNodeState, null);
    store.set(clipboardState, { type: 'nodes', nodes: [], connections: [] });
    assert.equal(fire('v').defaultPrevented, false);
    assert.equal(native('paste').defaultPrevented, false);
    store.set(clipboardState, { type: 'graphs', source: 'graph', graphs: [] });
    assert.equal(fire('v').defaultPrevented, false);
    assert.equal(native('paste').defaultPrevented, false);
    assert.equal(store.get(nodesState).length, 2);
    assert.deepEqual(store.get(commandHistoryStackStatePerGraph), {});
    assert.equal(fire('d').defaultPrevented, true, 'Releasing the guards restores normal commands');
    assert.equal(store.get(nodesState).length, 3);
  });
});

test('cut followed immediately by hover-only shortcuts cannot act on the deleted node', async (t) => {
  const { store, fire, native, graph, copy } = await mount(t, { nativeEvents: true, useHoveredNodeFallback: true });
  act(() => {
    store.set(selectedNodesState, ['a' as NodeId]);
    store.set(hoveringNodeState, 'a' as NodeId);
    assert.equal(native('cut').defaultPrevented, true);
    assert.deepEqual(
      store.get(nodesState).map((node) => node.id),
      ['b'],
    );
    const copied = store.get(clipboardState);
    const history = store.get(commandHistoryStackStatePerGraph)[graph.metadata!.id!]!;
    assert.equal(fire('d').defaultPrevented, false);
    assert.equal(native('copy').defaultPrevented, false);
    store.set(selectedNodesState, ['a' as NodeId]);
    for (const key of ['c', 'x', 'd']) assert.equal(fire(key).defaultPrevented, false, `Deleted selection: ${key}`);
    copy(); // Context-menu copy shares the same current-node filtering.
    assert.equal(store.get(clipboardState), copied, 'Stale hover must not erase the clipboard');
    assert.equal(store.get(commandHistoryStackStatePerGraph)[graph.metadata!.id!], history);
  });
});

test('delayed graph-input confirmations reject changed graph, project, binding and workspace identities', async (t) => {
  const { store, graph, remove } = await mount(t);
  const original = store.get(projectState);
  act(() => {
    const bindings = store.get(projectBindingRegistryState);
    for (const change of ['graph', 'project', 'binding', 'workspace']) {
      store.set(projectState, original);
      store.set(graphState, graph);
      bindings.reconcile(change === 'project' ? {} : { [original.metadata.id]: { path: 'Saved.rivet-project' } });
      const target: GraphInputDeletionTarget = {
        projectId: original.metadata.id,
        graphId: graph.metadata!.id,
        workspaceToken: bindings.getWorkspaceToken(),
        bindingToken: bindings.get(original.metadata.id)?.token,
      };
      if (change === 'graph')
        store.set(graphState, {
          ...graph,
          metadata: { ...graph.metadata, id: 'other-graph' as typeof target.graphId },
        });
      if (change === 'project')
        store.set(projectState, {
          ...original,
          metadata: { ...original.metadata, id: 'other-project' as typeof target.projectId },
        });
      if (change === 'binding') bindings.renew(original.metadata.id);
      if (change === 'workspace') {
        bindings.invalidateWorkspace();
        // Isolate the workspace guard rather than also relying on renewal of
        // the project binding, which workspace retirement performs as well.
        target.bindingToken = bindings.get(original.metadata.id)?.token;
      }
      remove({ nodeIds: ['a' as NodeId], skipGraphInputUsageConfirm: true, expectedTarget: target });
      assert.equal(store.get(nodesState).length, 2, change);
      assert.deepEqual(store.get(commandHistoryStackStatePerGraph), {}, change);
    }
  });
});

test('current graph-input confirmation preserves its captured selection and Undo', async (t) => {
  const { store, graph, remove, undo } = await mount(t);
  const original = store.get(projectState);
  const inputGraph = { ...graph, nodes: [makeGraphInputNode('a', 'foo'), graph.nodes[1]!] };
  const caller = makeGraph(
    'caller',
    [makeTextNode('source'), makeSubGraphNode('call', graph.metadata!.id!)],
    [makeConnection({ outputNodeId: 'source' as NodeId, inputNodeId: 'call' as NodeId })],
  );
  act(() => {
    store.set(projectState, { ...original, graphs: { ...original.graphs, [graph.metadata!.id!]: inputGraph, caller } });
    store.set(graphState, inputGraph);
    remove({ nodeIds: ['a' as NodeId] });
    const confirmation = store.get(deleteGraphInputConfirmState);
    assert.equal(confirmation?.usages.length, 1);
    assert.equal(store.get(nodesState).length, 2, 'Admission must not delete before confirmation');
    assert.ok(confirmation);
    store.set(selectedNodesState, ['b' as NodeId]);
    store.set(deleteGraphInputConfirmState, null);
    remove({ nodeIds: confirmation.nodeIds, skipGraphInputUsageConfirm: true, expectedTarget: confirmation.target });
    assert.deepEqual(
      store.get(nodesState).map((node) => node.id),
      ['b'],
    );
  });
  await act(async () => undo());
  assert.deepEqual(new Set(store.get(nodesState).map((node) => node.id)), new Set(['a', 'b']));
});

for (const change of ['selection', 'node', 'clipboard'] as const) {
  test(`pending Cut preserves its capture across ${change} changes`, async (t) => {
    const { store, graph, fire, remove } = await mount(t);
    const inputGraph = { ...graph, nodes: [makeGraphInputNode('a', 'foo'), graph.nodes[1]!] };
    const caller = makeGraph(
      'caller',
      [makeTextNode('source'), makeSubGraphNode('call', graph.metadata!.id!)],
      [makeConnection({ outputNodeId: 'source' as NodeId, inputNodeId: 'call' as NodeId })],
    );
    act(() => {
      store.set(projectState, {
        ...store.get(projectState),
        graphs: { ...store.get(projectState).graphs, [graph.metadata!.id!]: inputGraph, caller },
      });
      store.set(graphState, inputGraph);
      store.set(selectedNodesState, ['a' as NodeId]);
      fire('x');
    });
    const confirmation = store.get(deleteGraphInputConfirmState)!;
    assert.ok(confirmation.cutCapture);
    act(() => {
      if (change === 'selection') store.set(selectedNodesState, ['b' as NodeId]);
      if (change === 'node')
        store.set(
          nodesState,
          inputGraph.nodes.map((node) => ({ ...node, title: 'changed' })),
        );
      if (change === 'clipboard') store.set(clipboardState, undefined);
      remove({
        nodeIds: confirmation.nodeIds,
        expectedTarget: confirmation.target,
        skipGraphInputUsageConfirm: true,
        cutCapture: confirmation.cutCapture,
      });
    });
    assert.deepEqual(
      store.get(nodesState).map((node) => node.id),
      change === 'selection' ? ['b'] : ['a', 'b'],
    );
  });
}
