import assert from 'node:assert/strict';
import test from 'node:test';
import { createStore } from 'jotai';
import type {
  ChartNode,
  GraphId,
  NodeGraph,
  NodePrefabId,
  NodeRegistration,
  Project,
  PortId,
} from '@valerypopoff/rivet2-core';
import { graphState, isReadOnlyGraphState } from './graph.js';
import { projectState } from './savedGraphs.js';
import { nodeEditorSessionRevisionState } from './graphBuilder.js';
import { projectWorkspaceTargetsState } from './workspaceTarget.js';
import { configureHybridStorageBackend, MemoryAsyncStorage, memoryStorage } from './storage.js';
import { applyNodeLibraryOperationState } from './nodeLibrary.js';
import { recoverableNodeConnectionsStatePerGraph } from './recoverableNodeConnections.js';
import { commandHistoryStackStatePerGraph, redoStackStatePerGraph } from '../commands/Command.js';

const node = {
  id: 'source',
  type: 'code',
  title: 'Source',
  data: { code: 'original' },
  visualData: { x: 0, y: 0 },
} as ChartNode;
const graph = { metadata: { id: 'g', name: 'Main' }, nodes: [node], connections: [] } as unknown as NodeGraph;
const project = {
  metadata: { id: 'A', title: 'A' },
  graphs: { g: graph },
  plugins: [],
  references: [],
  nodePrefabs: {
    first: { id: 'first', sourceNode: node },
    second: { id: 'second', sourceNode: { ...node, id: 'second-source' } },
  },
} as unknown as Project;
const registry = {
  createDynamicImpl() {
    return { getInputDefinitionsIncludingBuiltIn: () => [], getOutputDefinitions: () => [] };
  },
} as unknown as NodeRegistration<any, any>;
const graphId = 'g' as GraphId;

function fixture() {
  const original = new Map(memoryStorage);
  memoryStorage.clear();
  const backend = configureHybridStorageBackend(new MemoryAsyncStorage());
  const store = createStore();
  store.set(projectState, project);
  store.set(graphState, graph);
  store.set(projectWorkspaceTargetsState, { A: { type: 'nodeLibrary' } } as any);
  const input = { projectId: project.metadata.id, revision: store.get(nodeEditorSessionRevisionState), registry };
  return {
    store,
    input,
    cleanup() {
      configureHybridStorageBackend(backend);
      memoryStorage.clear();
      for (const [key, value] of original) memoryStorage.set(key, value);
    },
  };
}

test('library transactions preserve consecutive source edits, project changes and the live graph overlay', () => {
  const f = fixture();
  try {
    f.store.set(projectState, { ...project, metadata: { ...project.metadata, title: 'New title' } });
    const liveGraph = { ...graph, nodes: [{ ...node, title: 'Live unsaved graph node' }] };
    f.store.set(graphState, liveGraph);
    let inconsistent = false;
    const stop = f.store.sub(projectState, () => {
      if (f.store.get(projectState).graphs[graphId] !== f.store.get(graphState)) inconsistent = true;
    });
    for (const prefabId of ['first', 'second']) {
      assert.deepEqual(
        f.store.set(applyNodeLibraryOperationState, {
          ...f.input,
          operation: {
            type: 'update',
            prefabId: prefabId as NodePrefabId,
            node: {
              ...f.store.get(projectState).nodePrefabs![prefabId as NodePrefabId]!.sourceNode,
              data: { code: `edited-${prefabId}` },
            },
          },
        }),
        { type: 'updated' },
      );
    }
    stop();
    const result = f.store.get(projectState);
    assert.equal(result.metadata.title, 'New title');
    assert.deepEqual(
      Object.values(result.nodePrefabs!).map((entry) => entry.sourceNode.data),
      [{ code: 'edited-first' }, { code: 'edited-second' }],
    );
    assert.equal(result.graphs[graphId]!.nodes[0]!.title, 'Live unsaved graph node');
    assert.equal(result.graphs[graphId], f.store.get(graphState));
    assert.equal(inconsistent, false, 'subscribers must see the committed project and overlay together');
  } finally {
    f.cleanup();
  }
});

test('retired library owners and stale source identities cannot mutate the library', () => {
  const invalidations = [
    (store: ReturnType<typeof createStore>) =>
      store.set(projectState, { ...project, metadata: { ...project.metadata, id: 'B' as any } }),
    (store: ReturnType<typeof createStore>) => store.set(nodeEditorSessionRevisionState, (n) => n + 1),
    (store: ReturnType<typeof createStore>) =>
      store.set(projectWorkspaceTargetsState, { A: { type: 'graph', graphId: 'g' } } as any),
    (store: ReturnType<typeof createStore>) => store.set(isReadOnlyGraphState, true),
    () => {},
  ];
  for (const [index, invalidate] of invalidations.entries()) {
    const f = fixture();
    try {
      invalidate(f.store);
      const before = f.store.get(projectState);
      const overlay = f.store.get(graphState);
      assert.deepEqual(
        f.store.set(applyNodeLibraryOperationState, {
          ...f.input,
          operation: {
            type: 'update',
            prefabId: 'first' as NodePrefabId,
            node: {
              ...node,
              id: index === invalidations.length - 1 ? ('obsolete' as ChartNode['id']) : node.id,
              title: 'Must not commit',
            },
          },
        }),
        { type: 'ignored' },
      );
      assert.equal(f.store.get(projectState), before);
      assert.equal(f.store.get(graphState), overlay);
    } finally {
      f.cleanup();
    }
  }
});

test('failed linked-node reconciliation leaves sources, graphs and recovery state unchanged', () => {
  const f = fixture();
  try {
    const linkedGraph = {
      ...graph,
      nodes: [{ ...node, type: 'nodePrefabInstance', data: { prefabId: 'first' } }],
    };
    f.store.set(graphState, linkedGraph);
    const before = f.store.get(projectState);
    const recoveryBefore = f.store.get(recoverableNodeConnectionsStatePerGraph);
    const brokenRegistry = {
      createDynamicImpl() {
        throw new Error('Unavailable plugin');
      },
    } as unknown as NodeRegistration<any, any>;
    assert.throws(
      () =>
        f.store.set(applyNodeLibraryOperationState, {
          ...f.input,
          registry: brokenRegistry,
          operation: { type: 'update', prefabId: 'first' as NodePrefabId, node: { ...node, title: 'Must not commit' } },
        }),
      /Unavailable plugin/,
    );
    assert.equal(f.store.get(projectState), before);
    assert.equal(f.store.get(graphState), linkedGraph);
    assert.equal(f.store.get(recoverableNodeConnectionsStatePerGraph), recoveryBefore);
  } finally {
    f.cleanup();
  }
});

test('a wire deleted in the live graph is not reintroduced through stale snapshot reconciliation', () => {
  const f = fixture();
  try {
    const linkedGraph = {
      ...graph,
      nodes: [
        { ...node, id: 'upstream', type: 'upstream' },
        { ...node, id: 'instance', type: 'nodePrefabInstance', data: { prefabId: 'first' } },
      ],
      connections: [{ outputNodeId: 'upstream', outputId: 'out', inputNodeId: 'instance', inputId: 'optional' }],
    } as unknown as NodeGraph;
    const firstId = 'first' as NodePrefabId;
    f.store.set(projectState, {
      ...project,
      graphs: { [graphId]: linkedGraph },
      nodePrefabs: {
        ...project.nodePrefabs,
        [firstId]: { ...project.nodePrefabs![firstId]!, sourceNode: { ...node, data: { exposed: true } } },
      },
    });
    f.store.set(graphState, { ...linkedGraph, connections: [] });
    const portsRegistry = {
      createDynamicImpl(source: ChartNode) {
        return {
          getInputDefinitionsIncludingBuiltIn() {
            return (source.data as { exposed?: boolean }).exposed
              ? [{ id: 'optional' as PortId, title: 'Optional', dataType: 'string' }]
              : [];
          },
          getOutputDefinitions() {
            return source.type === 'upstream' ? [{ id: 'out' as PortId, title: 'Output', dataType: 'string' }] : [];
          },
        };
      },
    } as unknown as NodeRegistration<any, any>;
    for (const exposed of [false, true]) {
      f.store.set(applyNodeLibraryOperationState, {
        ...f.input,
        registry: portsRegistry,
        operation: { type: 'update', prefabId: firstId, node: { ...node, data: { exposed } } },
      });
      assert.deepEqual(f.store.get(graphState).connections, []);
      assert.deepEqual(Object.values(f.store.get(recoverableNodeConnectionsStatePerGraph)[graphId] ?? {}).flat(), []);
    }
  } finally {
    f.cleanup();
  }
});

test('library edits neither persist an absent live graph nor change graph history', () => {
  const f = fixture();
  try {
    f.store.set(projectState, { ...project, graphs: {} });
    const entry = {
      command: { type: 'fixture', apply: () => ({}), undo: () => {} },
      data: {},
      appliedData: {},
      timestamp: 1,
    };
    const history = { [graphId]: [entry] };
    const redo = { [graphId]: [{ ...entry, timestamp: 2 }] };
    f.store.set(commandHistoryStackStatePerGraph, history);
    f.store.set(redoStackStatePerGraph, redo);
    assert.deepEqual(
      f.store.set(applyNodeLibraryOperationState, {
        ...f.input,
        operation: { type: 'update', prefabId: 'first' as NodePrefabId, node: { ...node, title: 'Edited source' } },
      }),
      { type: 'updated' },
    );
    assert.deepEqual(f.store.get(projectState).graphs, {});
    assert.equal(f.store.get(graphState), graph);
    assert.equal(f.store.get(commandHistoryStackStatePerGraph), history);
    assert.equal(f.store.get(redoStackStatePerGraph), redo);
  } finally {
    f.cleanup();
  }
});

test('a later graph failure does not publish earlier prepared library changes', () => {
  const f = fixture();
  try {
    const linked = (id: string, prefabId: string) =>
      ({
        ...graph,
        metadata: { ...graph.metadata, id },
        nodes: [{ ...node, id: `instance-${id}`, type: 'nodePrefabInstance', data: { prefabId } }],
      }) as NodeGraph;
    f.store.set(projectState, {
      ...project,
      graphs: { ...project.graphs, earlier: linked('earlier', 'first'), later: linked('later', 'second') },
    });
    const before = f.store.get(projectState);
    const recovery = f.store.get(recoverableNodeConnectionsStatePerGraph);
    const visited: string[] = [];
    const failure = new Error('Later source unavailable');
    const failingRegistry = {
      createDynamicImpl(source: ChartNode) {
        visited.push(source.id);
        if (source.id === 'instance-later') throw failure;
        return { getInputDefinitionsIncludingBuiltIn: () => [], getOutputDefinitions: () => [] };
      },
    } as unknown as NodeRegistration<any, any>;
    assert.throws(
      () =>
        f.store.set(applyNodeLibraryOperationState, {
          ...f.input,
          registry: failingRegistry,
          operation: { type: 'update', prefabId: 'first' as NodePrefabId, node: { ...node, title: 'Must not commit' } },
        }),
      (error) => error === failure,
    );
    assert.ok(visited.includes('instance-earlier'));
    assert.ok(visited.includes('instance-later'));
    assert.equal(f.store.get(projectState), before);
    assert.equal(f.store.get(graphState), graph);
    assert.equal(f.store.get(recoverableNodeConnectionsStatePerGraph), recovery);
  } finally {
    f.cleanup();
  }
});

test('canvas edits merge with current sources, preserve omitted sources and admit Alt-drag copies', () => {
  const f = fixture();
  try {
    f.store.set(applyNodeLibraryOperationState, {
      ...f.input,
      operation: { type: 'update', prefabId: 'first' as NodePrefabId, node: { ...node, title: 'Newer title' } },
    });
    f.store.set(applyNodeLibraryOperationState, {
      ...f.input,
      operation: {
        type: 'canvas',
        renderedNodes: [node],
        nodes: [
          { ...node, visualData: { x: 100, y: 200 } },
          { ...node, id: 'alt-copy' as ChartNode['id'], visualData: { x: 200, y: 300 } },
          { ...node, id: 'unsupported' as ChartNode['id'], type: 'graphInput' },
        ],
      },
    });
    const sources = f.store.get(projectState).nodePrefabs!;
    assert.equal(sources['first' as NodePrefabId]!.sourceNode.title, 'Newer title');
    assert.deepEqual(sources['first' as NodePrefabId]!.sourceNode.visualData, { x: 100, y: 200 });
    assert.ok(sources['second' as NodePrefabId]);
    assert.equal(Object.values(sources).filter((entry) => entry.sourceNode.id === 'alt-copy').length, 1);
    assert.equal(Object.keys(sources).length, 3);
  } finally {
    f.cleanup();
  }
});

test('create, duplicate and paste keep separate IDs, current source data and skipped-type results', () => {
  const f = fixture();
  try {
    const created = f.store.set(applyNodeLibraryOperationState, {
      ...f.input,
      operation: { type: 'create', node: { ...node, id: 'created-source' as ChartNode['id'], title: '' } },
    });
    assert.equal(created.type, 'created');
    if (created.type !== 'created') return;
    assert.equal(created.prefabs[0]!.sourceNode.title, 'Untitled library node');
    assert.equal(created.prefabs[0]!.sourceNode.visualData.width, 240);
    const latestData = { code: 'saved since the original render' };
    f.store.set(applyNodeLibraryOperationState, {
      ...f.input,
      operation: { type: 'update', prefabId: 'first' as NodePrefabId, node: { ...node, data: latestData } },
    });
    const duplicate = f.store.set(applyNodeLibraryOperationState, {
      ...f.input,
      operation: { type: 'duplicate', sourceNodeId: node.id },
    });
    assert.equal(duplicate.type, 'created');
    if (duplicate.type !== 'created') return;
    assert.notEqual(duplicate.prefabs[0]!.sourceNode.id, node.id);
    assert.notEqual(duplicate.prefabs[0]!.id, created.prefabs[0]!.id);
    assert.deepEqual(duplicate.prefabs[0]!.sourceNode.data, latestData);
    const clipboard = [
      { ...node, type: 'graphInput' },
      { ...node, id: 'copied' as ChartNode['id'] },
    ];
    const before = structuredClone(clipboard);
    const pasted = f.store.set(applyNodeLibraryOperationState, {
      ...f.input,
      operation: { type: 'paste', nodes: clipboard, position: { x: 500, y: 600 } },
    });
    assert.equal(pasted.type, 'created');
    if (pasted.type !== 'created') return;
    assert.equal(pasted.skippedNodeCount, 1);
    assert.deepEqual(pasted.prefabs[0]!.sourceNode.visualData, { x: 500, y: 600, width: 240 });
    assert.deepEqual(clipboard, before);
  } finally {
    f.cleanup();
  }
});

test('deletion uses live and inactive-variant references and reports only actual deletions', () => {
  const f = fixture();
  try {
    const unusedId = 'unused' as NodePrefabId;
    f.store.set(projectState, {
      ...project,
      nodePrefabs: {
        ...project.nodePrefabs,
        [unusedId]: { id: unusedId, sourceNode: { ...node, id: 'unused-source' as ChartNode['id'] } },
      },
    });
    f.store.set(graphState, {
      ...graph,
      nodes: [
        {
          ...node,
          id: 'link' as ChartNode['id'],
          type: 'nodePrefabInstance',
          data: { prefabId: 'first' },
          variants: [{ id: 'inactive', data: { prefabId: 'second' } }],
        },
      ],
    });
    const result = f.store.set(applyNodeLibraryOperationState, {
      ...f.input,
      operation: {
        type: 'delete',
        sourceNodeIds: [node.id, 'second-source', 'unused-source', 'absent'] as ChartNode['id'][],
      },
    });
    assert.deepEqual(result, {
      type: 'deleted',
      prefabIds: [unusedId],
      sourceNodeIds: ['unused-source'],
      blockedUsageLabels: ['Main (link)', 'Main (link)'],
    });
    assert.deepEqual(Object.keys(f.store.get(projectState).nodePrefabs!), ['first', 'second']);
    const before = f.store.get(projectState);
    const blocked = f.store.set(applyNodeLibraryOperationState, {
      ...f.input,
      operation: { type: 'delete', sourceNodeIds: [node.id] },
    });
    assert.equal(blocked.type, 'deleted');
    assert.equal(f.store.get(projectState), before, 'wholly blocked deletion does not publish a no-op transaction');
  } finally {
    f.cleanup();
  }
});

test('failed mixed deletion retains blocked-use feedback and the original failure without committing', () => {
  const f = fixture();
  try {
    f.store.set(graphState, {
      ...graph,
      nodes: [{ ...node, id: 'link' as ChartNode['id'], type: 'nodePrefabInstance', data: { prefabId: 'first' } }],
    });
    const before = f.store.get(projectState);
    const overlay = f.store.get(graphState);
    const failure = new Error('Port resolution failed');
    const result = f.store.set(applyNodeLibraryOperationState, {
      ...f.input,
      registry: {
        createDynamicImpl() {
          throw failure;
        },
      } as unknown as NodeRegistration<any, any>,
      operation: { type: 'delete', sourceNodeIds: [node.id, 'second-source' as ChartNode['id']] },
    });
    assert.ok(result.type === 'delete-failed');
    assert.deepEqual(result.blockedUsageLabels, ['Main (link)']);
    assert.equal(result.error, failure, 'propagate the exact plugin exception, not a reconstructed error');
    assert.equal(f.store.get(projectState), before);
    assert.equal(f.store.get(graphState), overlay);
  } finally {
    f.cleanup();
  }
});

test('Code source edits retain stable field-port identities through renames', () => {
  const f = fixture();
  try {
    const source = { ...node, type: 'codeNew', data: { code: 'return { foo: 1 };' } };
    const id = 'first' as NodePrefabId;
    f.store.set(projectState, { ...project, nodePrefabs: { [id]: { id, sourceNode: source } } });
    const result = f.store.set(applyNodeLibraryOperationState, {
      ...f.input,
      operation: { type: 'update', prefabId: id, node: { ...source, data: { code: 'return { bar: 1 };' } } },
    });
    assert.deepEqual(result, { type: 'updated' });
    const data = f.store.get(projectState).nodePrefabs![id]!.sourceNode.data as {
      code: string;
      inferredOutputFields: { id: string; key: string }[];
    };
    assert.equal(data.code, 'return { bar: 1 };');
    assert.deepEqual(data.inferredOutputFields, [{ id: 'field:foo', key: 'bar' }]);
    assert.equal(source.data.code, 'return { foo: 1 };');
  } finally {
    f.cleanup();
  }
});
