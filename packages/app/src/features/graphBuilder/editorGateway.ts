import {
  type FrozenNodeOutputsByGraph,
  type GraphId,
  type NodeConnection,
  type NodeGraph,
  type NodeId,
  type NodeRegistration,
  type Project,
  type ProjectId,
  newId,
} from '@valerypopoff/rivet2-core';
import { cloneDeep } from 'lodash-es';
import { atom } from 'jotai';
import type { createStore, Getter, Setter } from 'jotai/vanilla';
import {
  type Command,
  type CommandData,
  GraphHistoryConflictError,
  commandHistoryStackStatePerGraph,
  redoStackStatePerGraph,
  type GraphCommandState,
} from '../../commands/Command.js';
import {
  captureNodeLibrary,
  prepareNodeLibraryGraph,
  type NodeLibraryCapture,
} from '../../domain/nodeLibrary/nodeLibraryHistory.js';
import { canonicalGraphBuilderAuthoringStringify, graphBuilderConnectionKey } from '../../domain/graphBuilder/index.js';
import {
  expandedOutputNodeIdsState,
  editingNodeState,
  fullscreenOutputNodeState,
  selectedNodesState,
} from '../../state/graphBuilder.js';
import {
  activeGraphBuilderSessionOwnerState,
  graphBuilderEditorRevisionState,
  graphBuilderModelState,
} from '../../state/graphBuilderAi.js';
import {
  frozenNodeOutputsState,
  graphRunningState,
  runningGraphsState,
  lastRunDataByNodeState,
  selectedProcessPageNodesState,
  type RunDataByNodeId,
} from '../../state/dataFlow.js';
import { graphState, historicalGraphState, isGraphContentReadOnlyState } from '../../state/graph.js';
import { pluginRefreshCounterState, pluginsState, projectNodeRegistryState } from '../../state/plugins.js';
import {
  projectDataState,
  projectState,
  projectUnsavedChangesState,
  referencedProjectsState,
  replaceProjectGraphs,
} from '../../state/savedGraphs.js';
import {
  type RecoverableNodeConnectionsByGraph,
  type RecoverableNodeConnectionsByNode,
  recoverableNodeConnectionsStatePerGraph,
} from '../../state/recoverableNodeConnections.js';
import { resolveEditorPreferences, settingsState, type EditorPreferences } from '../../state/settings.js';
import type { ResolvedAiAssistModelSettings } from '../../utils/aiAssistModelSettings.js';
import { markProjectDirtyFlag } from '../../utils/projectUnsavedChanges.js';
import { clearRemovedGraphState } from '../../state/clearRemovedGraphState.js';
import { getUiGraphIdsReferencingGraph } from '../../utils/graphReachability.js';
import { findHelperReference, helperNameTaken } from './helperGraphs.js';
import { createGraphBuilderEditorSnapshot } from './editorSnapshot.js';
import {
  createGraphBuilderBaseIdentity,
  graphBuilderBaseIdentityMatches,
  type GraphBuilderBaseIdentity,
} from './identity.js';

export type GraphBuilderEligibility = { eligible: true } | { eligible: false; reason: string };

export type GraphBuilderEditorContext = {
  assistModel: ResolvedAiAssistModelSettings;
  authoringPreferences: Pick<EditorPreferences, 'applyDefaultNodeColors'>;
  base: GraphBuilderBaseIdentity;
  eligibility: GraphBuilderEligibility;
  project: Omit<Project, 'data'>;
  referencedProjects: Record<ProjectId, Project>;
  registry: NodeRegistration<any, any>;
  snapshot: ReturnType<typeof createGraphBuilderEditorSnapshot>;
};

type JotaiStore = ReturnType<typeof createStore>;

export type PreparedGraphBuilderCommit = {
  base: GraphBuilderBaseIdentity;
  canonicalContent: string;
  commitId: string;
  draftRevision: number;
  /** Only changed snapshots. A null entry removes a non-active graph. */
  nextGraphs: Project['graphs'];
  ownerSessionId?: string;
  summary: string;
};

export type GraphBuilderCommitOutcome =
  | {
      status: 'committed';
      commitId: string;
      draftRevision: number;
      summary: string;
    }
  | {
      status: 'conflicted';
      commitId: string;
      currentFingerprint: string;
      reason: string;
    }
  | {
      status: 'ineligible';
      commitId: string;
      reason: string;
    }
  | {
      status: 'protocol-error';
      commitId: string;
      reason: string;
    };

type GraphBuilderCommitLedgerEntry = {
  canonicalContent: string;
  outcome: GraphBuilderCommitOutcome;
};

const MAX_GRAPH_BUILDER_COMMIT_LEDGER_ENTRIES = 64;

type CanvasState = {
  editingNodeId: NodeId | null;
  expandedOutputNodeIds: NodeId[];
  fullscreenOutputNodeId: NodeId | null;
  lastRunDataByNode: RunDataByNodeId;
  selectedNodeIds: NodeId[];
  selectedProcessPages: Record<NodeId, number | 'latest'>;
};

type GraphHistoryEntry = {
  graph: NodeGraph | undefined;
  // A transient canvas stays open on Undo but leaves the project graph list.
  transient?: boolean;
  frozenNodeOutputs: FrozenNodeOutputsByGraph[GraphId] | undefined;
  recoverableConnections: RecoverableNodeConnectionsByNode | undefined;
};

type GraphBuilderHistorySnapshot = {
  library: NodeLibraryCapture;
  graphs: Map<GraphId, GraphHistoryEntry>;
  canvas?: CanvasState;
  mainGraphId: GraphId | undefined;
};

type GraphBuilderHistoryCommandData = {
  after: GraphBuilderHistorySnapshot;
  before: GraphBuilderHistorySnapshot;
  publish: (snapshot: GraphBuilderHistorySnapshot, expected: GraphBuilderHistorySnapshot) => void;
};

const graphBuilderCommitLedgerState = atom<Record<string, GraphBuilderCommitLedgerEntry>>({});

function checkHistoryTransition(
  get: Getter,
  active: GraphId,
  snapshot: GraphBuilderHistorySnapshot,
  expected: GraphBuilderHistorySnapshot,
) {
  const project = get(projectState);
  const removed = new Set<GraphId>();
  const live = get(graphState);
  const running = new Set(get(runningGraphsState));
  if (live.metadata?.id !== active || get(graphRunningState))
    throw new GraphHistoryConflictError('Return to the original graph and stop execution before changing history.');
  for (const [id, before] of expected.graphs) {
    const after = snapshot.graphs.get(id)!;
    const current = id === active ? live : project.graphs[id];
    if (running.has(id)) throw new GraphHistoryConflictError('Stop the running graph before changing history.');
    if (
      (before.transient && Object.hasOwn(project.graphs, id)) ||
      canonicalGraphBuilderAuthoringStringify(current ?? null) !==
        canonicalGraphBuilderAuthoringStringify(before.graph ?? null)
    )
      throw new GraphHistoryConflictError(
        id === active
          ? 'The active graph has changed. Undo its later changes first.'
          : 'A related graph has changed since this action. Undo its later changes first.',
      );
    if (before.graph && !before.transient && (!after.graph || after.transient)) removed.add(id);
    if (
      !before.graph &&
      after.graph?.metadata?.name &&
      helperNameTaken(
        Object.values(project.graphs).map((graph) => graph.metadata?.name ?? ''),
        after.graph.metadata.name,
      )
    )
      throw new GraphHistoryConflictError(
        'Another graph or folder now has the same name. Rename it before restoring this helper.',
      );
  }
  const main = project.metadata.mainGraphId;
  if (main !== expected.mainGraphId && (snapshot.mainGraphId !== expected.mainGraphId || (main && removed.has(main))))
    throw new GraphHistoryConflictError('The project entry point changed. Restore it before undoing this action.');
  if (
    removed.size &&
    (findHelperReference(
      { ...project, graphs: { ...project.graphs, [active]: live } },
      removed,
      new Set(expected.graphs.keys()),
    ) ||
      [...removed].some((id) => getUiGraphIdsReferencingGraph(project, id).size))
  )
    throw new GraphHistoryConflictError(
      'A workflow, library node or web app uses a graph this action would remove. Remove that reference first.',
    );
  return {
    removed: [...removed].filter((id) => id !== active),
    main: snapshot.mainGraphId === expected.mainGraphId ? main : snapshot.mainGraphId,
  };
}

const publishGraphBuilderHistorySnapshotState = atom(
  null,
  (
    get,
    set,
    input: { activeGraphId: GraphId; snapshot: GraphBuilderHistorySnapshot; expected: GraphBuilderHistorySnapshot },
  ) => {
    const { removed, main } = checkHistoryTransition(get, input.activeGraphId, input.snapshot, input.expected);
    const currentProject = get(projectState);
    const graphs = new Map(input.snapshot.graphs);
    let project = currentProject;
    // Prepare all restored graphs and library definitions before the first write.
    for (const [id, entry] of graphs) {
      if (!entry.graph) continue;
      const current = id === input.activeGraphId ? get(graphState) : currentProject.graphs[id];
      const state: GraphCommandState = {
        nodes: current?.nodes ?? [],
        connections: current?.connections ?? [],
        project,
        graphId: id,
        commandHistoryStack: [],
        editingNodeId: null,
        referencedProjects: get(referencedProjectsState),
        recoverableNodeConnections: get(recoverableNodeConnectionsStatePerGraph)[id] ?? {},
      };
      const restored = prepareNodeLibraryGraph({
        state,
        nodes: entry.graph.nodes,
        connections: entry.graph.connections,
        recoverable: entry.recoverableConnections ?? {},
        captured: input.snapshot.library,
        registry: get(projectNodeRegistryState),
      });
      project = restored.project;
      graphs.set(id, {
        ...entry,
        graph: { ...entry.graph, nodes: restored.nodes, connections: restored.connections },
        recoverableConnections: restored.recoverable,
      });
    }
    const nextGraphs = { ...project.graphs };
    for (const [id, entry] of graphs) {
      if (entry.graph && !entry.transient) nextGraphs[id] = cloneDeep(entry.graph);
      else delete nextGraphs[id];
    }
    const next = replaceProjectGraphs(project, nextGraphs, main);
    publishProjectState(get, set, next, input.activeGraphId, { ...input.snapshot, graphs }, removed);
  },
);

const graphBuilderHistoryCommand: Command<GraphBuilderHistoryCommandData, Record<string, never>> = {
  type: 'graphBuilderCommit',
  apply(data, appliedData) {
    if (appliedData) {
      data.publish(data.after, data.before);
    }
    return {};
  },
  undo(data) {
    data.publish(data.before, data.after);
  },
};

export const tryCommitGraphBuilderDraftState = atom(
  null,
  (
    get,
    set,
    input: {
      prepared: PreparedGraphBuilderCommit;
    },
  ): GraphBuilderCommitOutcome => {
    let currentPreparedContent: string;
    try {
      currentPreparedContent = canonicalPreparedCommitContent(input.prepared);
    } catch {
      return {
        status: 'protocol-error',
        commitId: input.prepared.commitId,
        reason: 'The prepared graph is no longer a valid portable graph.',
      };
    }
    if (input.prepared.canonicalContent !== currentPreparedContent) {
      return {
        status: 'protocol-error',
        commitId: input.prepared.commitId,
        reason: 'The prepared graph content changed after the commit was prepared.',
      };
    }

    const ledger = get(graphBuilderCommitLedgerState);
    const previousLedgerEntry = Object.hasOwn(ledger, input.prepared.commitId) && ledger[input.prepared.commitId];
    if (previousLedgerEntry) {
      return previousLedgerEntry.canonicalContent === input.prepared.canonicalContent
        ? cloneDeep(previousLedgerEntry.outcome)
        : {
            status: 'protocol-error',
            commitId: input.prepared.commitId,
            reason: 'The same commit ID was reused with different content.',
          };
    }

    const current = captureGraphBuilderEditorContextFromGetter(get, input.prepared.ownerSessionId);
    if (!current.eligibility.eligible) {
      return rememberOutcome(get, set, input.prepared, {
        status: 'ineligible',
        commitId: input.prepared.commitId,
        reason: current.eligibility.reason,
      });
    }

    if (!graphBuilderBaseIdentityMatches(input.prepared.base, current.base)) {
      return rememberOutcome(get, set, input.prepared, {
        status: 'conflicted',
        commitId: input.prepared.commitId,
        currentFingerprint: current.base.projectFingerprint,
        reason: 'The project, active graph, plugins, references, or AI configuration changed during generation.',
      });
    }

    const activeGraphId = input.prepared.base.activeGraphId;
    const { nextGraphs } = input.prepared;
    for (const [rawGraphId, nextGraph] of Object.entries(nextGraphs)) {
      const graphId = rawGraphId as GraphId;
      if (nextGraph?.metadata?.id !== graphId) {
        return rememberOutcome(get, set, input.prepared, {
          status: 'protocol-error',
          commitId: input.prepared.commitId,
          reason: `Prepared graph "${graphId}" has a mismatched graph identity.`,
        });
      }
    }

    const changedGraphIds = Object.keys(nextGraphs) as GraphId[];
    if (get(runningGraphsState).some((id) => Object.hasOwn(nextGraphs, id)))
      return rememberOutcome(get, set, input.prepared, {
        status: 'ineligible',
        commitId: input.prepared.commitId,
        reason: 'Stop the running graph before applying Graph Builder changes.',
      });
    const currentProject = get(projectState);
    const committedProjectGraphs = { ...currentProject.graphs, ...cloneDeep(nextGraphs) };
    // A project opened without graphs starts on a transient canvas. Its
    // first publication must reopen on that graph even if helpers sort first.
    const nextMainGraphId =
      Object.keys(currentProject.graphs).length === 0 && nextGraphs[activeGraphId]
        ? activeGraphId
        : currentProject.metadata.mainGraphId;
    const nextProject = replaceProjectGraphs(currentProject, committedProjectGraphs, nextMainGraphId);
    const before = captureHistorySnapshot(get, activeGraphId, changedGraphIds);
    const after = createPostCommitHistorySnapshot(before, nextProject, activeGraphId);
    const historyData: GraphBuilderHistoryCommandData = {
      before,
      after,
      publish: (snapshot, expected) =>
        set(publishGraphBuilderHistorySnapshotState, { activeGraphId, snapshot, expected }),
    };
    const historyEntry: CommandData<GraphBuilderHistoryCommandData, Record<string, never>> = {
      appliedData: {},
      command: graphBuilderHistoryCommand,
      data: historyData,
      timestamp: Date.now(),
    };

    // All potentially fallible work is complete. Jotai batches these synchronous
    // writes so subscribers cannot observe graph/project without its history.
    publishProjectState(get, set, nextProject, activeGraphId, after, []);
    set(commandHistoryStackStatePerGraph, {
      ...get(commandHistoryStackStatePerGraph),
      [activeGraphId]: [...(get(commandHistoryStackStatePerGraph)[activeGraphId] ?? []), historyEntry],
    });
    set(redoStackStatePerGraph, {
      ...get(redoStackStatePerGraph),
      [activeGraphId]: [],
    });
    return rememberOutcome(get, set, input.prepared, {
      status: 'committed',
      commitId: input.prepared.commitId,
      draftRevision: input.prepared.draftRevision,
      summary: input.prepared.summary,
    });
  },
);

export function captureGraphBuilderEditorContext(
  store: JotaiStore,
  ownerSessionId?: string,
): GraphBuilderEditorContext {
  return captureGraphBuilderEditorContextFromGetter((target) => store.get(target), ownerSessionId);
}

export function prepareGraphBuilderCommit(options: {
  base: GraphBuilderBaseIdentity;
  commitId?: string;
  draft: Omit<Project, 'data'>;
  draftRevision: number;
  ownerSessionId?: string;
  summary: string;
}): PreparedGraphBuilderCommit {
  const nextGraphs = collectChangedGraphSnapshots(options.base, options.draft);
  const canonicalContent = canonicalPreparedCommitContent({
    base: options.base,
    draftRevision: options.draftRevision,
    nextGraphs,
    ownerSessionId: options.ownerSessionId,
    summary: options.summary,
  });

  return {
    base: options.base,
    canonicalContent,
    commitId: options.commitId ?? newId(),
    draftRevision: options.draftRevision,
    nextGraphs,
    ...(options.ownerSessionId ? { ownerSessionId: options.ownerSessionId } : {}),
    summary: options.summary,
  };
}

export function getGraphBuilderEligibilityFromGetter(get: Getter, ownerSessionId?: string): GraphBuilderEligibility {
  if (get(isGraphContentReadOnlyState)) {
    return { eligible: false, reason: 'The current graph is read-only.' };
  }
  if (get(historicalGraphState)) {
    return { eligible: false, reason: 'Exit graph history comparison before using Graph Builder.' };
  }
  if (get(graphRunningState)) {
    return { eligible: false, reason: 'Stop the current graph run before using Graph Builder.' };
  }
  if (get(pluginsState).some((plugin) => !plugin.loaded && !plugin.error)) {
    return { eligible: false, reason: 'Wait for project plugins to finish loading.' };
  }

  const projectId = get(projectState).metadata.id;
  const graphId = get(graphState).metadata?.id;
  if (!projectId || !graphId) {
    return { eligible: false, reason: 'Graph Builder requires a stable project and graph identity.' };
  }

  const activeOwner = get(activeGraphBuilderSessionOwnerState);
  if (ownerSessionId) {
    if (!activeOwner || activeOwner.sessionId !== ownerSessionId || activeOwner.projectId !== projectId) {
      return {
        eligible: false,
        reason: 'This Graph Builder session no longer owns the current project.',
      };
    }
  } else if (activeOwner) {
    return {
      eligible: false,
      reason:
        activeOwner.projectId === projectId
          ? 'A Graph Builder session is already active for this project.'
          : 'Another Graph Builder session is active in this window.',
    };
  }

  return { eligible: true };
}

function readProjectSnapshot(get: Getter) {
  return createGraphBuilderEditorSnapshot({
    graph: get(graphState),
    project: get(projectState),
    projectData: get(projectDataState),
  });
}

// Jotai invalidates this session-local value on any project, canvas or data
// replacement. Other eligibility and identity checks stay live on every read.
// The atomic commit above always rebuilds its own snapshot from the editor.
export function createGraphBuilderSessionCapture(store: JotaiStore) {
  const snapshotState = atom((get) => {
    get(graphBuilderEditorRevisionState);
    return readProjectSnapshot(get);
  });
  return (ownerSessionId?: string) =>
    captureGraphBuilderEditorContextFromGetter(store.get, ownerSessionId, store.get(snapshotState));
}

function captureGraphBuilderEditorContextFromGetter(
  get: Getter,
  ownerSessionId?: string,
  snapshot = readProjectSnapshot(get),
): GraphBuilderEditorContext {
  const project = get(projectState);
  const referencedProjects = get(referencedProjectsState);
  const registry = get(projectNodeRegistryState);
  const { assistModel } = get(graphBuilderModelState);
  const authoringPreferences = resolveEditorPreferences(get(settingsState));

  return {
    assistModel,
    authoringPreferences,
    base: createGraphBuilderBaseIdentity({
      assistModel,
      authoringPreferences,
      editorRevision: get(graphBuilderEditorRevisionState),
      plugins: get(pluginsState),
      pluginRefreshCounter: get(pluginRefreshCounterState),
      projectPlugins: project.plugins,
      referencedProjects,
      registry,
      snapshot,
    }),
    eligibility: getGraphBuilderEligibilityFromGetter(get, ownerSessionId),
    project,
    referencedProjects,
    registry,
    snapshot,
  };
}

function captureHistorySnapshot(
  get: Getter,
  activeGraphId: GraphId,
  ids: readonly GraphId[],
): GraphBuilderHistorySnapshot {
  const project = get(projectState);
  const graphs = new Map<GraphId, GraphHistoryEntry>();
  for (const id of ids) {
    const active = id === activeGraphId;
    graphs.set(id, {
      graph: cloneDeep(active ? get(graphState) : project.graphs[id]),
      transient: active && !Object.hasOwn(project.graphs, id),
      frozenNodeOutputs: cloneDeep(get(frozenNodeOutputsState)[id]),
      recoverableConnections: cloneDeep(get(recoverableNodeConnectionsStatePerGraph)[id]),
    });
  }
  const canvas = graphs.has(activeGraphId)
    ? {
        editingNodeId: get(editingNodeState),
        expandedOutputNodeIds: [...get(expandedOutputNodeIdsState)],
        fullscreenOutputNodeId: get(fullscreenOutputNodeState),
        lastRunDataByNode: cloneDeep(get(lastRunDataByNodeState)),
        selectedNodeIds: [...get(selectedNodesState)],
        selectedProcessPages: { ...get(selectedProcessPageNodesState) },
      }
    : undefined;
  return {
    graphs,
    canvas,
    mainGraphId: project.metadata.mainGraphId,
    library: captureNodeLibrary(
      project,
      [...graphs.values()].flatMap((entry) => entry.graph?.nodes ?? []),
    ),
  };
}

function createPostCommitHistorySnapshot(
  before: GraphBuilderHistorySnapshot,
  project: Project,
  activeGraphId: GraphId,
): GraphBuilderHistorySnapshot {
  const graphs = new Map<GraphId, GraphHistoryEntry>();
  let canvas: CanvasState | undefined;
  for (const [id, previous] of before.graphs) {
    const graph = project.graphs[id];
    // IDs can also belong to stale editor state for deleted nodes. Both
    // endpoints must have actually survived this transition.
    const previousTypes = new Map(previous.graph?.nodes.map((n) => [n.id, n.type]));
    const surviving = new Set(graph?.nodes.filter((n) => previousTypes.get(n.id) === n.type).map((n) => n.id));
    graphs.set(id, {
      graph: cloneDeep(graph),
      frozenNodeOutputs: filterNodeRecord(previous.frozenNodeOutputs, surviving),
      recoverableConnections: filterRecoverableConnections(
        previous.recoverableConnections,
        surviving,
        graph?.connections ?? [],
      ),
    });
    if (id === activeGraphId && before.canvas) {
      const prior = before.canvas;
      canvas = {
        editingNodeId: prior.editingNodeId && surviving.has(prior.editingNodeId) ? prior.editingNodeId : null,
        expandedOutputNodeIds: prior.expandedOutputNodeIds.filter((node) => surviving.has(node)),
        fullscreenOutputNodeId:
          prior.fullscreenOutputNodeId && surviving.has(prior.fullscreenOutputNodeId)
            ? prior.fullscreenOutputNodeId
            : null,
        lastRunDataByNode: filterNodeRecord(prior.lastRunDataByNode, surviving) ?? {},
        selectedNodeIds: prior.selectedNodeIds.filter((node) => surviving.has(node)),
        selectedProcessPages: filterNodeRecord(prior.selectedProcessPages, surviving) ?? {},
      };
    }
  }
  return {
    graphs,
    canvas,
    mainGraphId: project.metadata.mainGraphId,
    library: captureNodeLibrary(
      project,
      [...graphs.values()].flatMap((entry) => entry.graph?.nodes ?? []),
      before.library,
    ),
  };
}

function filterRecoverableConnections(
  entries: RecoverableNodeConnectionsByNode | undefined,
  survivingNodeIds: ReadonlySet<NodeId>,
  connections: readonly NodeConnection[],
): RecoverableNodeConnectionsByNode | undefined {
  if (!entries) {
    return undefined;
  }
  const liveConnectionIds = new Set(connections.map(graphBuilderConnectionKey));
  const filtered = Object.fromEntries(
    Object.entries(entries).flatMap(([rawNodeId, nodeConnections]) => {
      const nodeId = rawNodeId as NodeId;
      if (!survivingNodeIds.has(nodeId)) {
        return [];
      }
      const survivingConnections = nodeConnections.filter(
        (connection) =>
          survivingNodeIds.has(connection.inputNodeId) &&
          survivingNodeIds.has(connection.outputNodeId) &&
          !liveConnectionIds.has(graphBuilderConnectionKey(connection)),
      );
      return survivingConnections.length > 0 ? [[nodeId, survivingConnections]] : [];
    }),
  ) as RecoverableNodeConnectionsByNode;
  return Object.keys(filtered).length > 0 ? filtered : undefined;
}

function filterNodeRecord<T>(
  record: Record<NodeId, T> | undefined,
  survivingNodeIds: ReadonlySet<NodeId>,
): Record<NodeId, T> | undefined {
  if (!record) {
    return undefined;
  }
  const filtered = Object.fromEntries(
    Object.entries(record).filter(([rawNodeId]) => survivingNodeIds.has(rawNodeId as NodeId)),
  ) as Record<NodeId, T>;
  return Object.keys(filtered).length > 0 ? filtered : undefined;
}

// Apply, Undo and Redo publish the same set of affected graphs. A sibling-only
// edit has a history entry on the active graph but owns none of its canvas state.
function publishProjectState(
  get: Getter,
  set: Setter,
  project: Project,
  activeGraphId: GraphId,
  snapshot: GraphBuilderHistorySnapshot,
  removed: GraphId[],
) {
  const canvas = snapshot.canvas;
  set(projectState, project);
  if (removed.length) clearRemovedGraphState(get, set, project, removed);
  if (canvas) {
    set(graphState, cloneDeep(snapshot.graphs.get(activeGraphId)!.graph!));
    set(selectedNodesState, [...canvas.selectedNodeIds]);
    set(editingNodeState, canvas.editingNodeId);
    set(fullscreenOutputNodeState, canvas.fullscreenOutputNodeId);
    set(expandedOutputNodeIdsState, [...canvas.expandedOutputNodeIds]);
    set(lastRunDataByNodeState, cloneDeep(canvas.lastRunDataByNode));
    set(selectedProcessPageNodesState, { ...canvas.selectedProcessPages });
  }
  const recoverableConnections = { ...get(recoverableNodeConnectionsStatePerGraph) };
  const frozenNodeOutputs = { ...get(frozenNodeOutputsState) };
  for (const [graphId, entry] of snapshot.graphs) {
    setGraphScopedRecordEntry(recoverableConnections, graphId, entry.recoverableConnections);
    setGraphScopedRecordEntry(frozenNodeOutputs, graphId, entry.frozenNodeOutputs);
  }
  set(recoverableNodeConnectionsStatePerGraph, recoverableConnections);
  set(frozenNodeOutputsState, frozenNodeOutputs);
  set(graphBuilderEditorRevisionState, get(graphBuilderEditorRevisionState) + 1);
  set(projectUnsavedChangesState, markProjectDirtyFlag(get(projectUnsavedChangesState), project.metadata.id, true));
}

function setGraphScopedRecordEntry<T>(
  record: Record<GraphId, T | undefined>,
  graphId: GraphId,
  value: T | undefined,
): void {
  if (value === undefined) {
    delete record[graphId];
  } else {
    record[graphId] = cloneDeep(value);
  }
}

function rememberOutcome(
  get: Getter,
  set: Setter,
  prepared: PreparedGraphBuilderCommit,
  outcome: GraphBuilderCommitOutcome,
): GraphBuilderCommitOutcome {
  const retainedOutcome = cloneDeep(outcome);
  const retainedEntries = Object.entries(get(graphBuilderCommitLedgerState)).slice(
    -(MAX_GRAPH_BUILDER_COMMIT_LEDGER_ENTRIES - 1),
  );
  set(graphBuilderCommitLedgerState, {
    ...Object.fromEntries(retainedEntries),
    [prepared.commitId]: {
      canonicalContent: prepared.canonicalContent,
      outcome: retainedOutcome,
    },
  });
  return cloneDeep(retainedOutcome);
}

function canonicalPreparedCommitContent(
  prepared: Pick<PreparedGraphBuilderCommit, 'base' | 'draftRevision' | 'nextGraphs' | 'ownerSessionId' | 'summary'>,
): string {
  return canonicalGraphBuilderAuthoringStringify({
    base: prepared.base,
    draftRevision: prepared.draftRevision,
    nextGraphs: prepared.nextGraphs,
    ownerSessionId: prepared.ownerSessionId ?? null,
    summary: prepared.summary,
  });
}

function collectChangedGraphSnapshots(
  base: GraphBuilderBaseIdentity,
  draft: Omit<Project, 'data'>,
): PreparedGraphBuilderCommit['nextGraphs'] {
  const baseProject = readBaseAuthoringProject(base);
  // A discarded private helper never entered the captured project. Only
  // history may remove a published graph when undoing its creation.
  for (const graphId of Object.keys(baseProject.graphs) as GraphId[]) {
    if (!Object.hasOwn(draft.graphs, graphId) || !draft.graphs[graphId]) {
      throw new Error('The Graph Builder draft is missing an existing graph.');
    }
  }

  const changes: PreparedGraphBuilderCommit['nextGraphs'] = {};
  for (const graphId of Object.keys(draft.graphs) as GraphId[]) {
    const before = baseProject.graphs[graphId];
    const after = draft.graphs[graphId]!;
    if (!before || canonicalGraphBuilderAuthoringStringify(before) !== canonicalGraphBuilderAuthoringStringify(after)) {
      changes[graphId] = cloneDeep(after);
    }
  }
  return changes;
}

function readBaseAuthoringProject(base: GraphBuilderBaseIdentity): Omit<Project, 'data'> {
  const identity = JSON.parse(base.projectCanonicalIdentity) as {
    project?: Omit<Project, 'data'>;
  };
  if (!identity.project || typeof identity.project !== 'object' || !identity.project.graphs) {
    throw new Error('The Graph Builder base identity does not contain an authoring project.');
  }
  return identity.project;
}
