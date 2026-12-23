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
import { projectState } from '../../state/savedGraphs.js';
import { NodeLibraryRestorationError } from '../../domain/nodeLibrary/nodeLibraryHistory.js';
import { fullscreenOutputNodeState } from '../../state/fullscreenOutput.js';
import {
  captureGraphBuilderEditorContext,
  prepareGraphBuilderCommit,
  tryCommitGraphBuilderDraftState,
} from './editorGateway.js';

const projectId = 'project' as ProjectId;
const graphId = 'graph' as GraphId;
const siblingGraphId = 'sibling' as GraphId;
const createdGraphId = 'created' as GraphId;
const removedGraphId = 'removed' as GraphId;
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

function prepareChangedCommit(store: ReturnType<typeof createStore>, commitId = 'commit') {
  const context = captureGraphBuilderEditorContext(store);
  const draft = structuredClone(context.snapshot.authoringProject);
  draft.graphs[graphId]!.metadata!.name = 'After';
  return prepareGraphBuilderCommit({
    base: context.base,
    commitId,
    draft,
    draftRevision: 1,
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

test('commit is idempotent and rejects same-ID different-content reuse', () => {
  const store = createReadyStore();
  const prepared = prepareChangedCommit(store);
  const input = {
    prepared,
  };
  const first = store.set(tryCommitGraphBuilderDraftState, input);
  const replay = store.set(tryCommitGraphBuilderDraftState, input);
  const changed = store.set(tryCommitGraphBuilderDraftState, {
    ...input,
    prepared: { ...prepared, canonicalContent: `${prepared.canonicalContent} changed` },
  });

  assert.equal(first.status, 'committed');
  assert.deepEqual(replay, first);
  assert.equal(changed.status, 'protocol-error');
  assert.equal(store.get(commandHistoryStackStatePerGraph)[graphId]?.length, 1);
});

test('commit replay is isolated from caller mutation of earlier outcomes', () => {
  const store = createReadyStore();
  const prepared = prepareChangedCommit(store, 'isolated-replay');
  const input = {
    prepared,
  };

  const first = store.set(tryCommitGraphBuilderDraftState, input);
  assert.equal(first.status, 'committed');
  (first as { status: string; summary?: string }).status = 'protocol-error';
  (first as { summary?: string }).summary = 'Caller mutation';

  const replay = store.set(tryCommitGraphBuilderDraftState, input);
  assert.notEqual(replay, first);
  assert.deepEqual(replay, {
    status: 'committed',
    commitId: 'isolated-replay',
    draftRevision: 1,
    summary: 'Renamed the graph.',
  });

  (replay as { summary?: string }).summary = 'Second caller mutation';
  assert.deepEqual(store.set(tryCommitGraphBuilderDraftState, input), {
    status: 'committed',
    commitId: 'isolated-replay',
    draftRevision: 1,
    summary: 'Renamed the graph.',
  });
});

test('commit replay revalidates effective content before consulting the idempotency ledger', () => {
  const store = createReadyStore();
  const prepared = prepareChangedCommit(store);
  const input = {
    prepared,
  };
  const first = store.set(tryCommitGraphBuilderDraftState, input);
  prepared.nextGraphs[graphId]!.metadata!.name = 'Mutated after commit';
  const replay = store.set(tryCommitGraphBuilderDraftState, input);

  assert.equal(first.status, 'committed');
  assert.equal(replay.status, 'protocol-error');
  assert.equal(store.get(graphState).metadata?.name, 'After');
  assert.equal(store.get(projectState).graphs[graphId]?.metadata?.name, 'After');
  assert.equal(store.get(commandHistoryStackStatePerGraph)[graphId]?.length, 1);
});

test('commit replay binds the complete base identity and user-visible summary', () => {
  const store = createReadyStore();
  const prepared = prepareChangedCommit(store);
  const input = {
    prepared,
  };
  const first = store.set(tryCommitGraphBuilderDraftState, input);

  prepared.base.policyConfigFingerprint = 'mutated-policy-config';
  prepared.summary = 'Mutated after commit.';
  const replay = store.set(tryCommitGraphBuilderDraftState, input);

  assert.equal(first.status, 'committed');
  assert.equal(replay.status, 'protocol-error');
  assert.equal(store.get(graphState).metadata?.name, 'After');
  assert.equal(store.get(commandHistoryStackStatePerGraph)[graphId]?.length, 1);
});

test('commit rejects a prepared graph mutated after canonicalization', () => {
  const store = createReadyStore();
  const prepared = prepareChangedCommit(store);
  prepared.nextGraphs[graphId]!.metadata!.name = 'Mutated after prepare';

  const outcome = store.set(tryCommitGraphBuilderDraftState, {
    prepared,
  });

  assert.equal(outcome.status, 'protocol-error');
  assert.equal(store.get(graphState).metadata?.name, 'Before');
  assert.equal(store.get(projectState).graphs[graphId]?.metadata?.name, 'Before');
  assert.equal(store.get(commandHistoryStackStatePerGraph)[graphId], undefined);
});

test('commit identity binds the owner session used when it was prepared', () => {
  const store = createReadyStore();
  store.set(activeGraphBuilderSessionOwnerState, {
    projectId,
    sessionId: 'owner',
  });
  const context = captureGraphBuilderEditorContext(store, 'owner');
  const draft = structuredClone(context.snapshot.authoringProject);
  draft.graphs[graphId]!.metadata!.name = 'After';
  const prepared = prepareGraphBuilderCommit({
    base: context.base,
    commitId: 'owned-commit',
    draft,
    draftRevision: 1,
    ownerSessionId: 'owner',
    summary: 'Renamed the graph.',
  });
  prepared.ownerSessionId = 'different-owner';

  const outcome = store.set(tryCommitGraphBuilderDraftState, {
    prepared,
  });

  assert.equal(outcome.status, 'protocol-error');
  assert.equal(store.get(graphState).metadata?.name, 'Before');
  assert.equal(store.get(commandHistoryStackStatePerGraph)[graphId], undefined);
});

test('commit returns a protocol error when prepared content becomes non-portable', () => {
  const store = createReadyStore();
  const prepared = prepareChangedCommit(store);
  const active = prepared.nextGraphs[graphId]!;
  (active.metadata as unknown as Record<string, unknown>).cycle = active;

  const outcome = store.set(tryCommitGraphBuilderDraftState, {
    prepared,
  });

  assert.equal(outcome.status, 'protocol-error');
  assert.equal(store.get(graphState).metadata?.name, 'Before');
  assert.equal(store.get(projectState).graphs[graphId]?.metadata?.name, 'Before');
  assert.equal(store.get(commandHistoryStackStatePerGraph)[graphId], undefined);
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

test('one prepared commit atomically publishes, undoes and redoes multiple graph snapshots', () => {
  const store = createReadyStore();
  const active = graph(graphId, 'Before');
  active.nodes = [node('active-node')];
  const sibling = graph(siblingGraphId, 'Sibling before');
  sibling.nodes = [node('sibling-survives'), node('sibling-removed')];
  const removed = graph(removedGraphId, 'Removed before');
  const unrelated = graph(unrelatedGraphId, 'Unrelated before');
  const initialProject = project(active);
  store.set(projectState, {
    ...initialProject,
    metadata: { ...initialProject.metadata, mainGraphId: removedGraphId },
    graphs: {
      [graphId]: active,
      [siblingGraphId]: sibling,
      [removedGraphId]: removed,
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
  delete draft.graphs[removedGraphId];
  const prepared = prepareGraphBuilderCommit({
    base: context.base,
    commitId: 'multi-graph',
    draft,
    draftRevision: 2,
    summary: 'Changed four graphs.',
  });

  assert.deepEqual(Object.keys(prepared.nextGraphs).sort(), [createdGraphId, graphId, removedGraphId, siblingGraphId]);
  const outcome = store.set(tryCommitGraphBuilderDraftState, {
    prepared,
  });

  assert.equal(outcome.status, 'committed');
  assert.equal(store.get(graphState).metadata?.name, 'After');
  assert.equal(store.get(projectState).graphs[siblingGraphId]?.metadata?.name, 'Sibling after');
  assert.equal(store.get(projectState).graphs[createdGraphId]?.metadata?.name, 'Created');
  assert.equal(store.get(projectState).graphs[removedGraphId], undefined);
  assert.equal(store.get(projectState).metadata.mainGraphId, undefined);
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
  assert.equal(store.get(projectState).graphs[removedGraphId]?.metadata?.name, 'Removed before');
  assert.equal(store.get(projectState).metadata.mainGraphId, removedGraphId);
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
  assert.equal(store.get(projectState).graphs[removedGraphId], undefined);
  assert.equal(store.get(projectState).metadata.mainGraphId, undefined);
  assert.equal(store.get(projectState).graphs[unrelatedGraphId]?.metadata?.name, 'Unrelated user edit');
});

test('multi-graph commit conflicts after a sibling edit and stays ineligible during a run', () => {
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
  const runningStore = createReadyStore();
  const runningPrepared = prepareChangedCommit(runningStore, 'running');
  runningStore.set(graphRunningState, true);
  const ineligible = runningStore.set(tryCommitGraphBuilderDraftState, {
    prepared: runningPrepared,
  });
  assert.equal(ineligible.status, 'ineligible');
  assert.equal(runningStore.get(graphState).metadata?.name, 'Before');
  assert.equal(runningStore.get(commandHistoryStackStatePerGraph)[graphId], undefined);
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
