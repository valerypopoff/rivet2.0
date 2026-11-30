import { useRestoreNodeLibraryGraph } from '../state/nodeLibraryHistory.js';
import { useSetAtom } from 'jotai';
import { type GraphCommandState, commandHistoryStackStatePerGraph, type CommandData, useCommand } from './Command';
import { type NodeConnection, type ChartNode, type NodeId } from '@valerypopoff/rivet2-core';
import { useProjectNodeRegistry } from '../hooks/useProjectNodeRegistry';
import { produce } from 'immer';
import { getRecoverableNodeConnectionsForNode } from '../state/recoverableNodeConnections';
import { reconcileNodeEditConnections } from '../domain/graphEditing/editNodeConnectionRecovery';
import { captureNodeLibrary, type NodeLibraryCapture } from '../domain/nodeLibrary/nodeLibraryHistory.js';

const MERGE_WINDOW_MS = 5000;

type EditNodeWithConnectionsParams = {
  nodeId: NodeId;
  newNode: ChartNode;
  nextConnections: NodeConnection[];
  nextRecoverableConnections: NodeConnection[];
  previousNodeOverride?: ChartNode;
};

type EditNodeWithConnectionsAppliedData = {
  beforeLibrary: NodeLibraryCapture;
  afterLibrary: NodeLibraryCapture;
  previousNode: ChartNode;
  previousConnections: NodeConnection[];
  previousRecoverableConnections: NodeConnection[];
  nextConnections: NodeConnection[];
  nextRecoverableConnections: NodeConnection[];
};

export function shouldMergeEditNodeWithConnectionsCommand(
  lastCommand: CommandData<any, any> | undefined,
  nodeId: NodeId,
  now = Date.now(),
): boolean {
  return !!(
    lastCommand &&
    now - lastCommand.timestamp <= MERGE_WINDOW_MS &&
    lastCommand.command.type === 'editNodeWithConnections' &&
    lastCommand.data.nodeId === nodeId
  );
}

function replaceNodeInGraph(nodes: ChartNode[], nodeId: NodeId, nextNode: ChartNode): ChartNode[] {
  return produce(nodes, (draft) => {
    const index = draft.findIndex((node) => node.id === nodeId);

    if (index < 0) {
      throw new Error(`Node with id ${nodeId} not found`);
    }

    draft[index] = structuredClone(nextNode);
  });
}

function removeLastCommandHistoryEntryForGraph(
  stacks: Record<string, CommandData<any, any>[]>,
  graphId: string | undefined,
): Record<string, CommandData<any, any>[]> {
  if (!graphId) {
    return stacks;
  }

  const stack = stacks[graphId] ?? [];

  return {
    ...stacks,
    [graphId]: stack.slice(0, -1),
  };
}

export function useEditNodeWithConnectionsCommand() {
  const setCommandHistories = useSetAtom(commandHistoryStackStatePerGraph);
  const projectNodeRegistry = useProjectNodeRegistry();
  const restore = useRestoreNodeLibraryGraph();

  const applyNodeAndConnections = (
    nodeId: NodeId,
    newNode: ChartNode,
    nextConnections: readonly NodeConnection[],
    nextRecoverableConnections: readonly NodeConnection[],
    currentState: GraphCommandState,
    library: NodeLibraryCapture,
  ) => {
    restore({
      state: currentState,
      nodes: replaceNodeInGraph(currentState.nodes, nodeId, newNode),
      connections: structuredClone([...nextConnections]),
      captured: library,
      recoverable: { ...currentState.recoverableNodeConnections, [nodeId]: [...nextRecoverableConnections] },
    });
  };

  return useCommand<EditNodeWithConnectionsParams, EditNodeWithConnectionsAppliedData>({
    type: 'editNodeWithConnections',
    apply(params, appliedData, currentState) {
      const nodeToEdit = currentState.nodes.find((node) => node.id === params.nodeId);

      if (!nodeToEdit) {
        throw new Error(`Node with id ${params.nodeId} not found`);
      }

      if (appliedData) {
        applyNodeAndConnections(
          params.nodeId,
          params.newNode,
          appliedData.nextConnections,
          appliedData.nextRecoverableConnections,
          currentState,
          appliedData.afterLibrary,
        );

        return appliedData;
      }

      const lastCommand = currentState.commandHistoryStack.at(-1);
      const shouldMerge = shouldMergeEditNodeWithConnectionsCommand(lastCommand, params.nodeId);
      const currentRecoverableConnections = getRecoverableNodeConnectionsForNode(
        currentState.recoverableNodeConnections,
        params.nodeId,
      );
      const beforeLibrary = shouldMerge
        ? lastCommand!.appliedData.beforeLibrary
        : captureNodeLibrary(currentState.project, [params.previousNodeOverride ?? nodeToEdit]);
      const afterLibrary = captureNodeLibrary(currentState.project, [params.newNode], beforeLibrary);
      // String-list editors first preserve their stable output and companion
      // ports. Reconcile that prepared state as well so generated inputs cannot
      // leave dangling wires or bypass normal recoverable-connection handling.
      const { nextConnections, nextRecoverableConnections } = reconcileNodeEditConnections({
        nodeId: params.nodeId,
        newNode: params.newNode,
        nodes: currentState.nodes,
        liveConnections: params.nextConnections,
        recoverableConnections: params.nextRecoverableConnections,
        project: currentState.project,
        referencedProjects: currentState.referencedProjects,
        projectNodeRegistry,
      });

      if (shouldMerge) {
        applyNodeAndConnections(
          params.nodeId,
          params.newNode,
          nextConnections,
          nextRecoverableConnections,
          currentState,
          afterLibrary,
        );
        setCommandHistories((stacks) => removeLastCommandHistoryEntryForGraph(stacks, currentState.graphId));

        const commandToMergeWith = lastCommand!;

        return {
          beforeLibrary,
          afterLibrary,
          previousNode: structuredClone(commandToMergeWith.appliedData.previousNode),
          previousConnections: structuredClone(commandToMergeWith.appliedData.previousConnections),
          previousRecoverableConnections: structuredClone(
            commandToMergeWith.appliedData.previousRecoverableConnections,
          ),
          nextConnections: structuredClone(nextConnections),
          nextRecoverableConnections: structuredClone(nextRecoverableConnections),
        };
      }

      applyNodeAndConnections(
        params.nodeId,
        params.newNode,
        nextConnections,
        nextRecoverableConnections,
        currentState,
        afterLibrary,
      );

      return {
        beforeLibrary,
        afterLibrary,
        previousNode: structuredClone(params.previousNodeOverride ?? nodeToEdit),
        previousConnections: structuredClone(currentState.connections),
        previousRecoverableConnections: structuredClone(currentRecoverableConnections),
        nextConnections: structuredClone(nextConnections),
        nextRecoverableConnections: structuredClone(nextRecoverableConnections),
      };
    },
    undo({ nodeId }, appliedData, currentState) {
      applyNodeAndConnections(
        nodeId,
        appliedData.previousNode,
        appliedData.previousConnections,
        appliedData.previousRecoverableConnections,
        currentState,
        appliedData.beforeLibrary,
      );
    },
  });
}
