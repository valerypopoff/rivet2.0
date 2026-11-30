import assert from 'node:assert/strict';
import test from 'node:test';
import type { ChartNode, NodePrefabId, NodeRegistration } from '@valerypopoff/rivet2-core';
import { captureNodeLibrary, prepareNodeLibraryGraph, NodeLibraryRestorationError } from './nodeLibraryHistory.js';
import { makeCommandState, registry } from '../../commands/editNodeCommandTestUtils.js';
import { makeConnection, makeProject, makeTextNode } from '../graphEditing/testGraphBuilders.js';

test('restoration keeps newer sources and parks wires until their ports return', () => {
  const id = 'text-library' as NodePrefabId;
  const source = makeTextNode('source', '{{foo}}');
  const upstream = makeTextNode('upstream', 'value');
  const linked: ChartNode = {
    ...source,
    id: 'linked' as ChartNode['id'],
    type: 'nodePrefabInstance',
    data: { prefabId: id },
  };
  const project = { ...makeProject(), nodePrefabs: { [id]: { id, sourceNode: source } } };
  const capture = captureNodeLibrary(project, [linked]);
  const wire = makeConnection({ outputNodeId: upstream.id, inputNodeId: linked.id, inputId: 'foo' as never });
  project.nodePrefabs[id] = { id, sourceNode: makeTextNode('source', 'no inputs') };
  const state = makeCommandState({ nodes: [upstream], connections: [], project });
  const restored = prepareNodeLibraryGraph({
    state,
    nodes: [upstream, linked],
    connections: [wire],
    captured: capture,
    registry,
  });
  assert.equal(restored.project, project);
  assert.deepEqual(restored.connections, []);
  assert.deepEqual(restored.recoverable[linked.id], [wire]);
  const neighbourRestored = prepareNodeLibraryGraph({
    state: { ...state, nodes: [linked] },
    nodes: [upstream, linked],
    connections: [wire],
    captured: {},
    registry,
  });
  assert.deepEqual(neighbourRestored.connections, [], 'Restored wires respect ports of existing linked neighbours too');
  assert.deepEqual(neighbourRestored.recoverable[linked.id], [wire]);
  project.nodePrefabs[id] = { id, sourceNode: source };
  const returned = prepareNodeLibraryGraph({
    state: { ...state, nodes: restored.nodes, recoverableNodeConnections: restored.recoverable },
    nodes: [upstream, { ...linked }],
    connections: [],
    captured: capture,
    registry,
  });
  assert.deepEqual(returned.connections, [wire]);
});

test('history captures each required definition once and reuses unchanged snapshots', () => {
  const id = 'shared' as NodePrefabId;
  const source = makeTextNode('source', 'x'.repeat(100_000));
  const linked: ChartNode = {
    ...source,
    type: 'nodePrefabInstance',
    data: { prefabId: id },
    variants: [{ id: 'same', data: { prefabId: id } }],
  };
  const project = { ...makeProject(), nodePrefabs: { [id]: { id, sourceNode: source } } };
  const before = captureNodeLibrary(project, [linked, { ...linked, id: 'second-instance' as ChartNode['id'] }]);
  const after = captureNodeLibrary(project, [linked], before);
  assert.equal(Object.keys(before).length, 1);
  assert.equal(after[id], before[id]);
  source.data = { text: 'new' };
  assert.notDeepEqual(captureNodeLibrary(project, [linked], before)[id], before[id]);
});

test('unavailable source plugins reject preparation with an actionable history error', () => {
  const id = 'missing-plugin-source' as NodePrefabId;
  const source = { ...makeTextNode('source', 'value'), type: 'unavailable-history-plugin' };
  const linked: ChartNode = { ...source, type: 'nodePrefabInstance', data: { prefabId: id } };
  const captured = { [id]: { id, sourceNode: source } };
  const state = makeCommandState({ project: makeProject(), nodes: [], connections: [] });
  const before = structuredClone(state);
  assert.throws(
    () => prepareNodeLibraryGraph({ state, nodes: [linked], connections: [], captured, registry }),
    (error) =>
      error instanceof NodeLibraryRestorationError && /unavailable-history-plugin.*unavailable/i.test(error.message),
  );
  assert.deepEqual(state, before);
});

test('unrelated plugin errors are preserved and do not publish partial restoration', () => {
  const id = 'plugin-error-source' as NodePrefabId;
  const source = makeTextNode('source', 'value');
  const linked: ChartNode = { ...source, type: 'nodePrefabInstance', data: { prefabId: id } };
  const state = makeCommandState({ project: makeProject(), nodes: [], connections: [] });
  const before = structuredClone(state);
  const failure = new Error('Plugin port calculation failed');
  const failingRegistry = {
    createDynamicImpl() {
      throw failure;
    },
  } as unknown as NodeRegistration<any, any>;
  assert.throws(
    () =>
      prepareNodeLibraryGraph({
        state,
        nodes: [linked],
        connections: [],
        captured: { [id]: { id, sourceNode: source } },
        registry: failingRegistry,
      }),
    (error) => error === failure,
  );
  assert.deepEqual(state, before);
});
