import {
  type Project,
  type ChartNode,
  type NodeConnection,
  type GraphId,
  type NodeId,
  type ProjectId,
} from '@valerypopoff/rivet2-core';
import { useAtomValue, useSetAtom, useStore } from 'jotai';
import { connectionsState, graphMetadataState, nodesState, isGraphContentReadOnlyState } from '../state/graph';
import { useStableCallback } from '../hooks/useStableCallback';
import { projectState, referencedProjectsState } from '../state/savedGraphs';
import { isRecordingProjectState } from '../state/execution.js';
import { editingNodeState } from '../state/graphBuilder';
import { projectScopedAtom } from '../state/projectScopedAtom.js';
import {
  clearRecoverableNodeConnectionsForGraph,
  recoverableNodeConnectionsStatePerGraph,
} from '../state/recoverableNodeConnections';
import { isDetachedInspectionProject } from '../utils/projectComparisonDocument.js';
import { NodeLibraryRestorationError } from '../domain/nodeLibrary/nodeLibraryHistory.js';
import { toast } from 'react-toastify';

export class GraphHistoryConflictError extends Error {}

export interface Command<T, U> {
  type: string;

  apply(data: T, appliedData: U | undefined, currentState: GraphCommandState): U;

  undo(data: T, appliedData: U, currentState: GraphCommandState): void;
}

export type CommandData<T, U> = {
  command: Command<T, U>;
  data: T;
  appliedData: U;
  timestamp: number;
};

/** The current state of the graph. Any "current" state a command needs should be added here. */
export type GraphCommandState = {
  nodes: ChartNode[];
  connections: NodeConnection[];
  recoverableNodeConnections: Record<NodeId, NodeConnection[]>;
  project: Project;
  commandHistoryStack: CommandData<any, any>[];
  graphId: GraphId | undefined;
  editingNodeId: NodeId | null;
  referencedProjects: Record<ProjectId, Project>;
  readOnly?: boolean;
};

export const commandHistoryStackStatePerGraph = projectScopedAtom<Record<GraphId, CommandData<any, any>[]>>({});
export const redoStackStatePerGraph = projectScopedAtom<Record<GraphId, CommandData<any, any>[]>>({});

export function clearHistoryEntriesForGraph<T>(
  entries: Record<GraphId, T[]>,
  graphId: GraphId | undefined,
): Record<GraphId, T[]> {
  if (!graphId) {
    return entries;
  }

  if (!(graphId in entries)) {
    return entries;
  }

  const nextEntries = { ...entries };
  delete nextEntries[graphId];
  return nextEntries;
}

export function readGraphCommandState(store: ReturnType<typeof useStore>): GraphCommandState {
  const graphId = store.get(graphMetadataState)?.id;
  const nodes = store.get(nodesState);
  const connections = store.get(connectionsState);
  const project = store.get(projectState);
  const commandHistoryStacks = store.get(commandHistoryStackStatePerGraph);
  const commandHistoryStack = graphId ? commandHistoryStacks[graphId] ?? [] : [];
  const recoverableNodeConnectionsPerGraph = store.get(recoverableNodeConnectionsStatePerGraph);
  const recoverableNodeConnections = graphId ? recoverableNodeConnectionsPerGraph[graphId] ?? {} : {};
  const editingNodeId = store.get(editingNodeState);
  const referencedProjects = store.get(referencedProjectsState);

  return {
    nodes,
    connections,
    recoverableNodeConnections,
    project,
    commandHistoryStack,
    graphId,
    editingNodeId,
    referencedProjects,
    readOnly: store.get(isGraphContentReadOnlyState) || isDetachedInspectionProject(project.metadata.id),
  };
}

export function warnRecordingReadOnly() {
  toast.warn('This recording is read-only. You can still move nodes.', { toastId: 'recording-read-only-edit' });
}

function writableCommandState(store: ReturnType<typeof useStore>) {
  const state = readGraphCommandState(store);
  if (!state.readOnly) return state;
  if (store.get(isRecordingProjectState)) warnRecordingReadOnly();
  return undefined;
}

export function useCommand<T, U>(command: Command<T, U>) {
  const setCommandHistoryStacks = useSetAtom(commandHistoryStackStatePerGraph);
  const setRedoStacks = useSetAtom(redoStackStatePerGraph);

  const store = useStore();

  return useStableCallback((data: T) => {
    // Multiple editor changes can occur before a React render. Each command
    // must build on the previous committed graph, never the render snapshot.
    const currentState = writableCommandState(store);
    if (!currentState) return undefined;
    const graphId = currentState.graphId;
    let appliedData: U;
    try {
      appliedData = command.apply(data, undefined, currentState);
    } catch (error) {
      if (!(error instanceof NodeLibraryRestorationError || error instanceof GraphHistoryConflictError)) throw error;
      toast.error(error.message);
      return undefined;
    }

    setCommandHistoryStacks((stacks) => {
      if (!graphId) {
        return stacks;
      }

      const stack = stacks[graphId] ?? [];

      return {
        ...stacks,
        [graphId]: [
          ...stack,
          {
            command,
            data,
            appliedData,
            timestamp: Date.now(),
          },
        ],
      };
    });

    setRedoStacks((redoStacks) => {
      if (!graphId) {
        return redoStacks;
      }

      return {
        ...redoStacks,
        [graphId]: [],
      };
    });

    return appliedData;
  });
}

export function useClearGraphHistory() {
  const setCommandHistoryStacks = useSetAtom(commandHistoryStackStatePerGraph);
  const setRedoStacks = useSetAtom(redoStackStatePerGraph);
  const setRecoverableNodeConnections = useSetAtom(recoverableNodeConnectionsStatePerGraph);

  return useStableCallback((graphId: GraphId | undefined) => {
    if (!graphId) {
      return;
    }

    setCommandHistoryStacks((stacks) => clearHistoryEntriesForGraph(stacks, graphId));
    setRedoStacks((redoStacks) => clearHistoryEntriesForGraph(redoStacks, graphId));
    setRecoverableNodeConnections((entries) => clearRecoverableNodeConnectionsForGraph(entries, graphId));
  });
}

export function useClearCurrentGraphHistory() {
  const graphId = useAtomValue(graphMetadataState)?.id;
  const clearGraphHistory = useClearGraphHistory();

  return useStableCallback(() => {
    clearGraphHistory(graphId);
  });
}

function useGraphHistoryStep(direction: 'undo' | 'redo') {
  const store = useStore();
  const source = direction === 'undo' ? commandHistoryStackStatePerGraph : redoStackStatePerGraph;
  const destination = direction === 'undo' ? redoStackStatePerGraph : commandHistoryStackStatePerGraph;

  return () => {
    const current = writableCommandState(store);
    if (!current?.graphId) return;
    const { graphId } = current;
    store.set(source, (stacks) => {
      const stack = stacks[graphId] ?? [];
      const entry = stack.at(-1);
      if (!entry) return stacks;
      try {
        const { command, data, appliedData } = entry;
        if (direction === 'undo') command.undo(data, appliedData, current);
        else command.apply(data, appliedData, current);
      } catch (error) {
        if (!(error instanceof NodeLibraryRestorationError || error instanceof GraphHistoryConflictError)) throw error;
        toast.error(error.message);
        return stacks;
      }
      store.set(destination, (other) => ({ ...other, [graphId]: [...(other[graphId] ?? []), entry] }));
      // A multi-graph action may have removed other graphs' history in this same write.
      return { ...store.get(source), [graphId]: stack.slice(0, -1) };
    });
  };
}

export function useUndo() {
  return useGraphHistoryStep('undo');
}

export function useRedo() {
  return useGraphHistoryStep('redo');
}
