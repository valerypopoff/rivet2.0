import { useRestoreNodeLibraryGraph } from '../state/nodeLibraryHistory.js';
import { type ChartNode, type NodeConnection, type NodeId } from '@valerypopoff/rivet2-core';
import { duplicateNodeWithConnections, deleteNodesFromGraph } from '../domain/graphEditing/nodeActions.js';
import { useProjectNodeRegistry } from '../hooks/useProjectNodeRegistry';
import { useCommand } from './Command';
import { captureNodeLibrary, type NodeLibraryCapture } from '../domain/nodeLibrary/nodeLibraryHistory.js';

export function useDuplicateNodeCommand() {
  const projectNodeRegistry = useProjectNodeRegistry();
  const restore = useRestoreNodeLibraryGraph();

  return useCommand<
    {
      nodeId: NodeId;
    },
    {
      newNodeId: NodeId;
      duplicatedConnections: NodeConnection[];
      duplicatedNode: ChartNode;
      library: NodeLibraryCapture;
    }
  >({
    type: 'duplicateNode',
    apply({ nodeId }, appliedData, currentState) {
      if (!appliedData) {
        const node = currentState.nodes.find((candidate) => candidate.id === nodeId);
        if (!node) throw new Error(`Node with id ${nodeId} not found`);
        const { newNode, duplicatedIncomingConnections } = duplicateNodeWithConnections({
          node,
          connections: currentState.connections,
          registry: projectNodeRegistry,
        });
        appliedData = {
          newNodeId: newNode.id,
          duplicatedConnections: duplicatedIncomingConnections,
          duplicatedNode: newNode,
          library: captureNodeLibrary(currentState.project, [newNode]),
        };
      }
      restore({
        state: currentState,
        nodes: [...currentState.nodes, appliedData.duplicatedNode],
        connections: [...currentState.connections, ...appliedData.duplicatedConnections],
        captured: appliedData.library,
      });
      return appliedData;
    },
    undo(_data, appliedData, currentState) {
      const { newNodes, newConnections } = deleteNodesFromGraph({
        nodeIds: [appliedData.newNodeId],
        nodes: currentState.nodes,
        connections: currentState.connections,
      });
      restore({ state: currentState, nodes: newNodes, connections: newConnections, captured: {} });
    },
  });
}
