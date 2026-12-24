import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createBuiltInRegistry,
  inspectNodePrefabInstance,
  type ChartNode,
  type FrozenNodeOutputsByGraph,
  type GraphId,
  type NodeConnection,
  type NodeGraph,
  type NodeId,
  type PortId,
  type Project,
  type ProjectId,
  type NodePrefabId,
} from '@valerypopoff/rivet2-core';
import { createStore } from 'jotai/vanilla';
import { commandHistoryStackStatePerGraph, redoStackStatePerGraph } from '../../commands/Command.js';
import { graphState } from '../../state/graph.js';
import { activeGraphBuilderSessionOwnerState, graphBuilderModelSelectionState } from '../../state/graphBuilderAi.js';
import { selectedNodesState } from '../../state/graphBuilder.js';
import { frozenNodeOutputsState, runningGraphsState, graphRunningState } from '../../state/dataFlow.js';
import { projectNodeRegistryState } from '../../state/plugins.js';
import { recoverableNodeConnectionsStatePerGraph } from '../../state/recoverableNodeConnections.js';
import { loadedProjectState, projectState } from '../../state/savedGraphs.js';
import { NodeLibraryRestorationError } from '../../domain/nodeLibrary/nodeLibraryHistory.js';
import { fullscreenOutputNodeState } from '../../state/fullscreenOutput.js';
import {
  captureGraphBuilderEditorContext,
  createGraphBuilderSessionCapture,
  prepareGraphBuilderCommit,
  tryCommitGraphBuilderDraftState,
} from './editorGateway.js';

const projectId = 'project' as ProjectId;
const graphId = 'graph' as GraphId;
const siblingGraphId = 'sibling' as GraphId;
const createdGraphId = 'created' as GraphId;
const unrelatedGraphId = 'unrelated' as GraphId;

function graph(id: GraphId, name: string): NodeGraph {
  return {
    metadata: { id, name, description: '' },
    nodes: [],
    connections: [],
  };
}

function node(id: string): ChartNode {
  return {
    id: id as NodeId,
    type: 'text',
    title: id,
    visualData: { x: 0, y: 0 },
    data: { text: id },
  };
}

function connection(outputNodeId: string, inputNodeId: string): NodeConnection {
  return {
    outputNodeId: outputNodeId as NodeId,
    outputId: 'output' as PortId,
    inputNodeId: inputNodeId as NodeId,
    inputId: 'input' as PortId,
  };
}

function project(activeGraph = graph(graphId, 'Before')): Omit<Project, 'data'> {
  return {
    metadata: { id: projectId, title: 'Project', description: '' },
    graphs: {
      [graphId]: activeGraph,
      [siblingGraphId]: graph(siblingGraphId, 'Sibling'),
    },
    plugins: [],
  };
}

function createReadyStore() {
  const store = createStore();
  store.set(projectState, project());
  store.set(graphState, graph(graphId, 'Before'));
  store.set(projectNodeRegistryState, createBuiltInRegistry());
  return store;
}

test('session snapshots follow editor inputs independently of the revision counter and never authorize Apply', () => {
  const store = createReadyStore();
  const capture = createGraphBuilderSessionCapture(store);
  const first = capture();
  assert.equal(capture().snapshot, first.snapshot);
  store.set(graphState, graph(graphId, 'Edited'));
  const second = capture();
  assert.notEqual(second.base.projectFingerprint, first.base.projectFingerprint);
  const next = project();
  next.graphs[siblingGraphId]!.metadata!.name = 'Updated sibling';
  store.set(projectState, next);
  const last = capture();
  assert.notEqual(last.base.projectFingerprint, second.base.projectFingerprint);
  const prepared = prepareChangedCommit(store);
  // Even an in-place edit missed by every state subscriber conflicts at publication.
  next.graphs[siblingGraphId]!.metadata!.name = 'External change';
  assert.equal(store.set(tryCommitGraphBuilderDraftState, { prepared }).status, 'conflicted');
  assert.equal(store.get(graphState).metadata!.name, 'Edited');
});

function prepareChangedCommit(store: ReturnType<typeof createStore>, name = 'After', ownerSessionId?: string) {
  const context = captureGraphBuilderEditorContext(store, ownerSessionId);
  const draft = structuredClone(context.snapshot.authoringProject);
  draft.graphs[graphId]!.metadata!.name = name;
  return prepareGraphBuilderCommit({
    base: context.base,
    commitId: 'commit',
    draft,
    draftRevision: 1,
    ownerSessionId,
    summary: 'Renamed the graph.',
  });
}

test('multi-graph Undo rejects unavailable plugins atomically and retries missing definitions', () => {
  const store = createReadyStore();
  const id = 'history-source' as NodePrefabId;
  const source = node('source');
  const linked = { ...node('linked'), type: 'nodePrefabInstance', data: { prefabId: id } };
  const value = project({ ...graph(graphId, 'Before'), nodes: [linked] });
  value.graphs[siblingGraphId]!.nodes = [{ ...linked, id: 'sibling-link' as NodeId }];
  value.nodePrefabs = { [id]: { id, sourceNode: source } };
  store.set(projectState, value);
  store.set(graphState, value.graphs[graphId]!);
  const context = captureGraphBuilderEditorContext(store);
  const draft = structuredClone(context.snapshot.authoringProject);
  draft.graphs[graphId]!.nodes = [];
  draft.graphs[siblingGraphId]!.nodes = [];
  const prepared = prepareGraphBuilderCommit({
    base: context.base,
    commitId: 'delete-linked',
    draft,
    draftRevision: 1,
    summary: 'Delete linked nodes',
  });
  const outcome = store.set(tryCommitGraphBuilderDraftState, {
    prepared,
  });
  assert.equal(outcome.status, 'committed');
  const entry = store.get(commandHistoryStackStatePerGraph)[graphId]!.at(-1)!;
  const blockedProject = {
    ...store.get(projectState),
    nodePrefabs: { [id]: { id, sourceNode: { ...source, type: 'unavailable-history-plugin' } } },
  };
  store.set(projectState, blockedProject);
  const beforeGraph = store.get(graphState);
  const beforeRecovery = store.get(recoverableNodeConnectionsStatePerGraph);
  const beforeHistory = store.get(commandHistoryStackStatePerGraph);
  assert.throws(() => entry.command.undo(entry.data, entry.appliedData, {} as never), NodeLibraryRestorationError);
  assert.equal(store.get(projectState), blockedProject);
  assert.equal(store.get(graphState), beforeGraph);
  assert.equal(store.get(recoverableNodeConnectionsStatePerGraph), beforeRecovery);
  assert.equal(store.get(commandHistoryStackStatePerGraph), beforeHistory);
  store.set(projectState, { ...store.get(projectState), nodePrefabs: {} });
  entry.command.undo(entry.data, entry.appliedData, {} as never);
  assert.deepEqual(store.get(projectState).nodePrefabs?.[id], { id, sourceNode: source });
  for (const current of [store.get(graphState), store.get(projectState).graphs[siblingGraphId]!]) {
    assert.equal(inspectNodePrefabInstance(store.get(projectState), current.nodes[0]!), undefined);
  }
});

test('a sibling-only change cannot overwrite the active canvas or its newer state on Undo or Redo', () => {
  const store = createReadyStore();
  const id = 'shared-source' as NodePrefabId;
  const source = node('source');
  const linked = { ...node('linked'), type: 'nodePrefabInstance', data: { prefabId: id } };
  const active = { ...graph(graphId, 'Active'), nodes: [linked] };
  const value = { ...project(active), nodePrefabs: { [id]: { id, sourceNode: source } } };
  store.set(projectState, value);
  store.set(graphState, active);
  store.set(selectedNodesState, [linked.id]);
  store.set(frozenNodeOutputsState, {
    [graphId]: { [linked.id]: [{ ['output' as PortId]: { type: 'string', value: 'saved output' } }] },
  });
  const context = captureGraphBuilderEditorContext(store);
  const draft = structuredClone(context.snapshot.authoringProject);
  draft.graphs[siblingGraphId]!.metadata!.name = 'Related change';
  const prepared = prepareGraphBuilderCommit({
    base: context.base,
    commitId: 'related-only-capture',
    draft,
    draftRevision: 1,
    summary: 'Rename the related graph.',
  });
  assert.deepEqual(Object.keys(prepared.nextGraphs), [siblingGraphId]);
  const result = store.set(tryCommitGraphBuilderDraftState, {
    prepared,
  });
  assert.equal(result.status, 'committed');
  const entry = store.get(commandHistoryStackStatePerGraph)[graphId]!.at(-1)!;
  const later = { ...active, nodes: [{ ...linked, title: 'Later user edit' }] };
  store.set(graphState, later);
  store.set(selectedNodesState, []);
  store.set(frozenNodeOutputsState, {});
  for (const [action, name] of [
    ['undo', 'Sibling'],
    ['apply', 'Related change'],
  ] as const) {
    entry.command[action](entry.data, entry.appliedData, {} as never);
    assert.equal(store.get(graphState), later);
    assert.deepEqual(store.get(selectedNodesState), []);
    assert.deepEqual(store.get(frozenNodeOutputsState), {});
    assert.equal(store.get(projectState).graphs[siblingGraphId]!.metadata!.name, name);
  }
});

test('undo cannot remove a newly published canvas referenced by another graph', () => {
  const store = createReadyStore();
  const projectBefore = structuredClone(store.get(projectState));
  delete projectBefore.graphs[graphId];
  projectBefore.metadata.mainGraphId = siblingGraphId;
  store.set(projectState, projectBefore);
  const prepared = prepareChangedCommit(store);
  assert.equal(store.set(tryCommitGraphBuilderDraftState, { prepared }).status, 'committed');
  const entry = store.get(commandHistoryStackStatePerGraph)[graphId]!.at(-1)!;
  const applied = store.get(projectState);
  const caller = graph(siblingGraphId, 'Caller');
  caller.nodes = [{ ...node('uses-main'), type: 'subGraph', data: { graphId } }];
  store.set(projectState, { ...applied, graphs: { ...applied.graphs, [siblingGraphId]: caller } });
  assert.throws(() => entry.command.undo(entry.data, entry.appliedData, {} as never), /uses/);
  store.set(projectState, applied);
  entry.command.undo(entry.data, entry.appliedData, {} as never);
  assert.equal(store.get(projectState).graphs[graphId], undefined);
  const undone = store.get(projectState);
  store.set(projectState, { ...undone, graphs: { ...undone.graphs, [graphId]: graph(graphId, 'Different graph') } });
  assert.throws(() => entry.command.apply(entry.data, entry.appliedData, {} as never), /changed/);
  store.set(projectState, undone);
  entry.command.apply(entry.data, entry.appliedData, {} as never);
  assert.deepEqual(store.get(projectState).graphs[graphId], applied.graphs[graphId]);
});

test('commit publishes graph, project and one history entry as one observable transaction', () => {
  const store = createReadyStore();
  const prepared = prepareChangedCommit(store);
  let notificationCount = 0;
  const assertCompletePublication = () => {
    notificationCount += 1;
    assert.equal(store.get(graphState).metadata?.name, 'After');
    assert.equal(store.get(projectState).graphs[graphId]?.metadata?.name, 'After');
    assert.equal(store.get(commandHistoryStackStatePerGraph)[graphId]?.length, 1);
  };
  const unsubscribers = [
    store.sub(graphState, assertCompletePublication),
    store.sub(projectState, assertCompletePublication),
    store.sub(commandHistoryStackStatePerGraph, assertCompletePublication),
  ];

  const outcome = store.set(tryCommitGraphBuilderDraftState, {
    prepared,
  });

  for (const unsubscribe of unsubscribers) {
    unsubscribe();
  }
  assert.equal(outcome.status, 'committed');
  assert.ok(notificationCount >= 1);
});

test('Apply replays a private copy of its outcome and rejects a different valid draft with the same ID', () => {
  const store = createReadyStore();
  const prepared = prepareChangedCommit(store);
  const other = prepareChangedCommit(store, 'Different draft');
  assert.equal(other.commitId, prepared.commitId);
  assert.notEqual(other.canonicalContent, prepared.canonicalContent);
  const apply = (draft = prepared) => store.set(tryCommitGraphBuilderDraftState, { prepared: draft });
  const expected = {
    status: 'committed',
    commitId: prepared.commitId,
    draftRevision: 1,
    summary: 'Renamed the graph.',
  };

  const unchanged = structuredClone(prepared);
  const first = apply();
  assert.deepEqual(first, expected);
  Object.assign(first, { status: 'protocol-error', summary: 'Caller mutation' });
  const replay = apply();
  assert.deepEqual(replay, expected);
  Object.assign(replay, { summary: 'Second caller mutation' });
  assert.equal(apply(other).status, 'protocol-error');

  // Even with the original fingerprint, mutated content must not hit the replay cache.
  prepared.nextGraphs[graphId]!.metadata!.name = 'Mutated after commit';
  assert.equal(apply().status, 'protocol-error');
  assert.deepEqual(apply(unchanged), expected);
  assert.equal(store.get(graphState).metadata?.name, 'After');
  assert.equal(store.get(projectState).graphs[graphId]?.metadata?.name, 'After');
  assert.equal(store.get(commandHistoryStackStatePerGraph)[graphId]?.length, 1);
});

test('Apply binds each prepared field independently and never publishes a mutated or non-portable draft', () => {
  const store = createReadyStore();
  store.set(activeGraphBuilderSessionOwnerState, { projectId, sessionId: 'owner' });
  const original = prepareChangedCommit(store, 'After', 'owner');
  function reject(label: string, mutate: (draft: typeof original) => void) {
    const prepared = structuredClone(original);
    mutate(prepared);
    assert.equal(store.set(tryCommitGraphBuilderDraftState, { prepared }).status, 'protocol-error', label);
    assert.equal(store.get(graphState).metadata?.name, 'Before', label);
    assert.equal(store.get(projectState).graphs[graphId]?.metadata?.name, 'Before', label);
    assert.equal(store.get(commandHistoryStackStatePerGraph)[graphId], undefined, label);
  }
  reject('fingerprint', (p) => {
    p.canonicalContent += ' changed';
  });
  reject('graph', (p) => {
    p.nextGraphs[graphId]!.metadata!.name = 'Mutated';
  });
  reject('policy', (p) => {
    p.base.policyConfigFingerprint = 'mutated';
  });
  reject('summary', (p) => {
    p.summary = 'Mutated';
  });
  reject('revision', (p) => p.draftRevision++);
  reject('owner', (p) => {
    p.ownerSessionId = 'different-owner';
  });
  reject('cycle', (p) => {
    const active = p.nextGraphs[graphId]!;
    Object.assign(active.metadata!, { cycle: active });
  });
  assert.equal(store.set(tryCommitGraphBuilderDraftState, { prepared: original }).status, 'committed');
});

test('Apply checks the reasoning configuration captured with the model', () => {
  const store = createReadyStore();
  const model = 'openai:gpt-6.1-terra';
  store.set(graphBuilderModelSelectionState, { model, reasoning: 'low' });
  const prepared = prepareChangedCommit(store);
  store.set(graphBuilderModelSelectionState, { model, reasoning: 'high' });
  assert.equal(store.set(tryCommitGraphBuilderDraftState, { prepared }).status, 'conflicted');
  assert.equal(store.get(graphState).metadata!.name, 'Before');
});

test('a stale authoritative graph conflicts without writes', () => {
  const store = createReadyStore();
  const prepared = prepareChangedCommit(store);
  store.set(graphState, graph(graphId, 'User edit'));

  const outcome = store.set(tryCommitGraphBuilderDraftState, {
    prepared,
  });

  assert.equal(outcome.status, 'conflicted');
  assert.equal(store.get(graphState).metadata?.name, 'User edit');
  assert.equal(store.get(projectState).graphs[graphId]?.metadata?.name, 'Before');
  assert.equal(store.get(commandHistoryStackStatePerGraph)[graphId], undefined);
});

test('captured sessions must retain exact ownership of the current project', () => {
  const store = createReadyStore();
  assert.equal(captureGraphBuilderEditorContext(store).eligibility.eligible, true);

  store.set(activeGraphBuilderSessionOwnerState, {
    projectId,
    sessionId: 'owner',
  });
  assert.equal(captureGraphBuilderEditorContext(store).eligibility.eligible, false);
  assert.equal(captureGraphBuilderEditorContext(store, 'owner').eligibility.eligible, true);
  assert.equal(captureGraphBuilderEditorContext(store, 'different-owner').eligibility.eligible, false);

  store.set(activeGraphBuilderSessionOwnerState, undefined);
  assert.equal(captureGraphBuilderEditorContext(store, 'owner').eligibility.eligible, false);
});

test('deleting a node and Undo/Redo restore only the owning tab full-output selection', () => {
  const store = createReadyStore();
  const original = node('shared-node');
  const beforeGraph = { ...store.get(graphState), nodes: [original] };
  const a = { ...store.get(projectState), graphs: { ...store.get(projectState).graphs, [graphId]: beforeGraph } };
  const b = { ...a, metadata: { ...a.metadata, id: 'neighbor-project' as ProjectId } };
  store.set(graphState, beforeGraph);
  store.set(projectState, b);
  store.set(fullscreenOutputNodeState, original.id);
  store.set(projectState, a);
  store.set(fullscreenOutputNodeState, original.id);
  const context = captureGraphBuilderEditorContext(store);
  const draft = structuredClone(context.snapshot.authoringProject);
  draft.graphs[graphId]!.nodes = [];
  const prepared = prepareGraphBuilderCommit({
    base: context.base,
    commitId: 'remove-full-output-node',
    draft,
    draftRevision: 1,
    summary: 'Remove the selected node.',
  });
  const outcome = store.set(tryCommitGraphBuilderDraftState, {
    prepared,
  });
  assert.equal(outcome.status, 'committed');
  assert.equal(store.get(fullscreenOutputNodeState), null);
  const entry = store.get(commandHistoryStackStatePerGraph)[graphId]![0]!;
  entry.command.undo(entry.data, entry.appliedData, {} as never);
  assert.equal(store.get(fullscreenOutputNodeState), original.id);
  entry.command.apply(entry.data, entry.appliedData, {} as never);
  assert.equal(store.get(fullscreenOutputNodeState), null);
  store.set(projectState, b);
  store.set(graphState, beforeGraph);
  assert.equal(store.get(fullscreenOutputNodeState), original.id, 'neighbor selection survives commit, undo and redo');
});

test('history inverse and forward snapshots preserve an unrelated sibling graph', () => {
  const store = createReadyStore();
  const prepared = prepareChangedCommit(store);
  store.set(tryCommitGraphBuilderDraftState, {
    prepared,
  });
  const entry = store.get(commandHistoryStackStatePerGraph)[graphId]![0]!;

  store.set(projectState, {
    ...store.get(projectState),
    graphs: {
      ...store.get(projectState).graphs,
      [siblingGraphId]: graph(siblingGraphId, 'Sibling user edit'),
    },
  });
  entry.command.undo(entry.data, entry.appliedData, {} as never);
  assert.equal(store.get(graphState).metadata?.name, 'Before');
  assert.equal(store.get(projectState).graphs[siblingGraphId]?.metadata?.name, 'Sibling user edit');

  entry.command.apply(entry.data, entry.appliedData, {} as never);
  assert.equal(store.get(graphState).metadata?.name, 'After');
  assert.equal(store.get(projectState).graphs[siblingGraphId]?.metadata?.name, 'Sibling user edit');
});

test('commit preserves disconnected recovery wires only while their endpoints survive and they remain disconnected', () => {
  const store = createReadyStore();
  const beforeGraph = graph(graphId, 'Before');
  beforeGraph.nodes = [node('source'), node('target'), node('removed')];
  store.set(projectState, project(beforeGraph));
  store.set(graphState, structuredClone(beforeGraph));

  const recoverable = connection('source', 'target');
  const removedEndpoint = connection('source', 'removed');
  const restoredLive = connection('target', 'source');
  const stale = connection('source', 'reused');
  const frozen = { ['output' as PortId]: { type: 'string' as const, value: 'stale' } };
  store.set(frozenNodeOutputsState, { [graphId]: { ['reused' as NodeId]: [frozen], ['source' as NodeId]: [frozen] } });
  store.set(recoverableNodeConnectionsStatePerGraph, {
    [graphId]: {
      ['source' as NodeId]: [recoverable, removedEndpoint, restoredLive, stale],
    },
  });

  const context = captureGraphBuilderEditorContext(store);
  const draft = structuredClone(context.snapshot.authoringProject);
  draft.graphs[graphId]!.metadata!.name = 'After';
  draft.graphs[graphId]!.nodes = draft.graphs[graphId]!.nodes.filter((candidate) => candidate.id !== 'removed');
  draft.graphs[graphId]!.nodes.push(node('reused'));
  draft.graphs[graphId]!.connections = [restoredLive];
  const prepared = prepareGraphBuilderCommit({
    base: context.base,
    commitId: 'recoverable-connections',
    draft,
    draftRevision: 1,
    summary: 'Edited the graph without touching an unrelated disconnected wire.',
  });

  const outcome = store.set(tryCommitGraphBuilderDraftState, {
    prepared,
  });

  assert.equal(outcome.status, 'committed');
  assert.deepEqual(Object.keys(store.get(frozenNodeOutputsState)[graphId]!), ['source']);
  assert.deepEqual(store.get(recoverableNodeConnectionsStatePerGraph)[graphId], {
    ['source' as NodeId]: [recoverable],
  });

  const entry = store.get(commandHistoryStackStatePerGraph)[graphId]![0]!;
  entry.command.undo(entry.data, entry.appliedData, {} as never);
  assert.deepEqual(store.get(recoverableNodeConnectionsStatePerGraph)[graphId], {
    ['source' as NodeId]: [recoverable, removedEndpoint, restoredLive, stale],
  });

  entry.command.apply(entry.data, entry.appliedData, {} as never);
  assert.deepEqual(store.get(recoverableNodeConnectionsStatePerGraph)[graphId], {
    ['source' as NodeId]: [recoverable],
  });
});

test('an incomplete draft cannot delete an existing graph on Apply', () => {
  const store = createReadyStore();
  const { base, snapshot } = captureGraphBuilderEditorContext(store);
  for (const id of [graphId, siblingGraphId]) {
    const draft = structuredClone(snapshot.authoringProject);
    delete draft.graphs[id];
    assert.throws(
      () => prepareGraphBuilderCommit({ base, draft, draftRevision: 1, summary: 'Missing graph' }),
      /missing an existing graph/,
    );
  }
});

test('one prepared commit atomically publishes, undoes and redoes multiple graph snapshots', () => {
  const store = createReadyStore();
  const active = graph(graphId, 'Before');
  active.nodes = [node('active-node')];
  const sibling = graph(siblingGraphId, 'Sibling before');
  sibling.nodes = [node('sibling-survives'), node('sibling-removed')];
  const unrelated = graph(unrelatedGraphId, 'Unrelated before');
  const initialProject = project(active);
  store.set(projectState, {
    ...initialProject,
    metadata: { ...initialProject.metadata, mainGraphId: siblingGraphId },
    graphs: {
      [graphId]: active,
      [siblingGraphId]: sibling,
      [unrelatedGraphId]: unrelated,
    },
  });
  store.set(graphState, structuredClone(active));
  const frozenOutputs: FrozenNodeOutputsByGraph = {
    [siblingGraphId]: {
      ['sibling-survives' as NodeId]: [{ ['output' as PortId]: { type: 'string', value: 'keep' } }],
      ['sibling-removed' as NodeId]: [{ ['output' as PortId]: { type: 'string', value: 'remove' } }],
    },
  };
  store.set(frozenNodeOutputsState, frozenOutputs);
  store.set(recoverableNodeConnectionsStatePerGraph, {
    [siblingGraphId]: {
      ['sibling-survives' as NodeId]: [connection('sibling-survives', 'sibling-removed')],
    },
  });

  const context = captureGraphBuilderEditorContext(store);
  const draft = structuredClone(context.snapshot.authoringProject);
  draft.graphs[graphId]!.metadata!.name = 'After';
  draft.graphs[siblingGraphId]!.metadata!.name = 'Sibling after';
  draft.graphs[siblingGraphId]!.nodes = [node('sibling-survives')];
  draft.graphs[createdGraphId] = graph(createdGraphId, 'Created');
  const prepared = prepareGraphBuilderCommit({
    base: context.base,
    commitId: 'multi-graph',
    draft,
    draftRevision: 2,
    summary: 'Changed three graphs.',
  });

  assert.deepEqual(Object.keys(prepared.nextGraphs).sort(), [createdGraphId, graphId, siblingGraphId]);
  const outcome = store.set(tryCommitGraphBuilderDraftState, {
    prepared,
  });

  assert.equal(outcome.status, 'committed');
  assert.equal(store.get(graphState).metadata?.name, 'After');
  assert.equal(store.get(projectState).graphs[siblingGraphId]?.metadata?.name, 'Sibling after');
  assert.equal(store.get(projectState).graphs[createdGraphId]?.metadata?.name, 'Created');
  assert.equal(store.get(projectState).metadata.mainGraphId, siblingGraphId);
  assert.equal(store.get(projectState).graphs[unrelatedGraphId]?.metadata?.name, 'Unrelated before');
  assert.deepEqual(Object.keys(store.get(frozenNodeOutputsState)[siblingGraphId] ?? {}), ['sibling-survives']);
  assert.equal(store.get(recoverableNodeConnectionsStatePerGraph)[siblingGraphId], undefined);
  assert.equal(store.get(commandHistoryStackStatePerGraph)[graphId]?.length, 1);

  const entry = store.get(commandHistoryStackStatePerGraph)[graphId]![0]!;
  store.set(projectState, {
    ...store.get(projectState),
    graphs: {
      ...store.get(projectState).graphs,
      [unrelatedGraphId]: graph(unrelatedGraphId, 'Unrelated user edit'),
    },
  });
  entry.command.undo(entry.data, entry.appliedData, {} as never);
  assert.equal(store.get(graphState).metadata?.name, 'Before');
  assert.equal(store.get(projectState).graphs[siblingGraphId]?.metadata?.name, 'Sibling before');
  assert.equal(store.get(projectState).graphs[createdGraphId], undefined);
  assert.equal(store.get(projectState).metadata.mainGraphId, siblingGraphId);
  assert.equal(store.get(projectState).graphs[unrelatedGraphId]?.metadata?.name, 'Unrelated user edit');
  assert.deepEqual(Object.keys(store.get(frozenNodeOutputsState)[siblingGraphId] ?? {}).sort(), [
    'sibling-removed',
    'sibling-survives',
  ]);
  assert.ok(store.get(recoverableNodeConnectionsStatePerGraph)[siblingGraphId]);

  entry.command.apply(entry.data, entry.appliedData, {} as never);
  assert.equal(store.get(graphState).metadata?.name, 'After');
  assert.equal(store.get(projectState).graphs[siblingGraphId]?.metadata?.name, 'Sibling after');
  assert.equal(store.get(projectState).graphs[createdGraphId]?.metadata?.name, 'Created');
  assert.equal(store.get(projectState).metadata.mainGraphId, siblingGraphId);
  assert.equal(store.get(projectState).graphs[unrelatedGraphId]?.metadata?.name, 'Unrelated user edit');
});

test('multi-graph commit rejects changes to a sibling or a running sibling', () => {
  const conflictStore = createReadyStore();
  const conflictContext = captureGraphBuilderEditorContext(conflictStore);
  const conflictDraft = structuredClone(conflictContext.snapshot.authoringProject);
  conflictDraft.graphs[siblingGraphId]!.metadata!.name = 'Generated sibling edit';
  const conflictedPrepared = prepareGraphBuilderCommit({
    base: conflictContext.base,
    commitId: 'stale-sibling',
    draft: conflictDraft,
    draftRevision: 1,
    summary: 'Changed the sibling.',
  });
  conflictStore.set(projectState, {
    ...conflictStore.get(projectState),
    graphs: {
      ...conflictStore.get(projectState).graphs,
      [siblingGraphId]: graph(siblingGraphId, 'User sibling edit'),
    },
  });

  const conflicted = conflictStore.set(tryCommitGraphBuilderDraftState, {
    prepared: conflictedPrepared,
  });
  assert.equal(conflicted.status, 'conflicted');
  assert.equal(conflictStore.get(projectState).graphs[siblingGraphId]?.metadata?.name, 'User sibling edit');

  const siblingStore = createReadyStore();
  const context = captureGraphBuilderEditorContext(siblingStore);
  const siblingDraft = structuredClone(context.snapshot.authoringProject);
  siblingDraft.graphs[siblingGraphId]!.nodes = [node('changed')];
  const prepared = prepareGraphBuilderCommit({
    base: context.base,
    draft: siblingDraft,
    draftRevision: 1,
    summary: 'edit sibling',
  });
  siblingStore.set(runningGraphsState, [siblingGraphId]);
  assert.equal(siblingStore.set(tryCommitGraphBuilderDraftState, { prepared }).status, 'ineligible');
  assert.deepEqual(siblingStore.get(projectState).graphs[siblingGraphId]!.nodes, []);
});

test('Apply rechecks whether a run or recording has locked the graph since preparation', () => {
  for (const lock of ['run', 'recording']) {
    const store = createReadyStore();
    const prepared = prepareChangedCommit(store);
    if (lock === 'run') store.set(graphRunningState, true);
    else store.set(loadedProjectState, { loaded: true, path: 'recording://test/replay.rivet-project' });
    assert.equal(store.set(tryCommitGraphBuilderDraftState, { prepared }).status, 'ineligible', lock);
    assert.equal(store.get(graphState).metadata?.name, 'Before', lock);
    assert.equal(store.get(commandHistoryStackStatePerGraph)[graphId], undefined, lock);
  }
});

test('commit rejects a sibling graph snapshot mutated after preparation', () => {
  const store = createReadyStore();
  const context = captureGraphBuilderEditorContext(store);
  const draft = structuredClone(context.snapshot.authoringProject);
  draft.graphs[siblingGraphId]!.metadata!.name = 'Sibling after';
  const prepared = prepareGraphBuilderCommit({
    base: context.base,
    commitId: 'mutated-sibling',
    draft,
    draftRevision: 1,
    summary: 'Changed the sibling.',
  });
  prepared.nextGraphs[siblingGraphId]!.metadata!.name = 'Mutated after preparation';

  const outcome = store.set(tryCommitGraphBuilderDraftState, {
    prepared,
  });

  assert.equal(outcome.status, 'protocol-error');
  assert.equal(store.get(projectState).graphs[siblingGraphId]?.metadata?.name, 'Sibling');
  assert.equal(store.get(commandHistoryStackStatePerGraph)[graphId], undefined);
});

test('undo refuses to delete edited, referenced or promoted helpers and redo detects ID reuse', () => {
  const store = createReadyStore();
  const context = captureGraphBuilderEditorContext(store);
  const draft = structuredClone(context.snapshot.authoringProject);
  const helper = graph(createdGraphId, 'Helper');
  draft.graphs[createdGraphId] = helper;
  draft.graphs[graphId]!.nodes = [{ ...node('use-helper'), type: 'subGraph', data: { graphId: createdGraphId } }];
  const prepared = prepareGraphBuilderCommit({ base: context.base, draft, draftRevision: 1, summary: 'Add helper' });
  assert.equal(store.set(tryCommitGraphBuilderDraftState, { prepared }).status, 'committed');
  const entry = store.get(commandHistoryStackStatePerGraph)[graphId]!.at(-1)!;
  const undo = () => entry.command.undo(entry.data, entry.appliedData, {} as never);
  const projectAfter = store.get(projectState);
  const caller = graph(siblingGraphId, 'New caller');
  caller.nodes = [{ ...node('call'), type: 'subGraph', data: { graphId: createdGraphId } }];
  const variantCaller = graph(siblingGraphId, 'Stored alternative');
  variantCaller.nodes = [
    {
      ...node('variant'),
      type: 'graphReference',
      data: { graphId },
      variants: [{ id: 'alt', data: { graphId: createdGraphId } }],
    },
  ];
  const prefabId = 'helper-call' as NodePrefabId;
  for (const altered of [
    { ...projectAfter, graphs: { ...projectAfter.graphs, [siblingGraphId]: variantCaller } },
    { ...projectAfter, nodePrefabs: { [prefabId]: { id: prefabId, sourceNode: caller.nodes[0]! } } },
    { ...projectAfter, graphs: { ...projectAfter.graphs, [createdGraphId]: graph(createdGraphId, 'Edited') } },
    { ...projectAfter, graphs: { ...projectAfter.graphs, [siblingGraphId]: caller } },
    { ...projectAfter, metadata: { ...projectAfter.metadata, mainGraphId: createdGraphId } },
  ]) {
    store.set(projectState, altered);
    assert.throws(undo, /changed|uses a graph/);
    assert.equal(store.get(projectState), altered);
  }
  store.set(projectState, projectAfter);
  const original = store.get(graphState);
  store.set(graphState, graph(graphId, 'Edited active graph'));
  assert.throws(undo, /active graph/);
  store.set(graphState, original);
  store.set(redoStackStatePerGraph, { [createdGraphId]: [entry] });
  undo();
  assert.equal(store.get(redoStackStatePerGraph)[createdGraphId], undefined);
  const restored = store.get(projectState);
  store.set(projectState, {
    ...restored,
    graphs: { ...restored.graphs, [siblingGraphId]: graph(siblingGraphId, 'HELPER/Child') },
  });
  assert.throws(() => entry.command.apply(entry.data, entry.appliedData, {} as never), /same name/);
  store.set(projectState, projectAfter);
  assert.throws(() => entry.command.apply(entry.data, entry.appliedData, {} as never), /changed/);
});
