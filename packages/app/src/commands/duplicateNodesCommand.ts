import { useRestoreNodeLibraryGraph } from '../state/nodeLibraryHistory.js';
import { type ChartNode, type NodeConnection, type NodeId } from '@valerypopoff/rivet2-core';
import { useSetAtom, useStore } from 'jotai';
import { hoveringNodeState, selectedNodesState } from '../state/graphBuilder';
import { useCommand } from './Command';
import { duplicateNodesWithConnections, deleteNodesFromGraph } from '../domain/graphEditing/nodeActions.js';
import { selectedConnectionBendsState } from '../state/connectionBends.js';
import { getConnectionBendKeys } from '../domain/graphEditing/connectionBendSelection.js';
import { captureNodeLibrary, type NodeLibraryCapture } from '../domain/nodeLibrary/nodeLibraryHistory.js';

export function useDuplicateNodesCommand() {
  const store = useStore();
  const setSelectedNodeIds = useSetAtom(selectedNodesState);
  const setSelectedBends = useSetAtom(selectedConnectionBendsState);
  const setHoveringNode = useSetAtom(hoveringNodeState);
  const restore = useRestoreNodeLibraryGraph();

  return useCommand<
    {
      nodeIds: NodeId[];
      delta: { x: number; y: number };
    },
    {
      duplicatedNodes: ChartNode[];
      duplicatedConnections: NodeConnection[];
      previousSelectedNodeIds: NodeId[];
      previousSelectedBends: string[];
      library: NodeLibraryCapture;
    }
  >({
    type: 'duplicateNodes',
    apply({ nodeIds, delta }, appliedData, currentState) {
      if (!appliedData) {
        const { newNodes, duplicatedConnections } = duplicateNodesWithConnections({
          nodes: currentState.nodes,
          nodeIds,
          connections: currentState.connections,
          delta,
        });
        appliedData = {
          duplicatedNodes: newNodes,
          duplicatedConnections,
          previousSelectedNodeIds: store.get(selectedNodesState),
          previousSelectedBends: store.get(selectedConnectionBendsState),
          library: captureNodeLibrary(currentState.project, newNodes),
        };
      }
      const { duplicatedNodes, duplicatedConnections } = appliedData;
      restore({
        state: currentState,
        nodes: [...currentState.nodes, ...duplicatedNodes],
        connections: [...currentState.connections, ...duplicatedConnections],
        captured: appliedData.library,
      });
      setHoveringNode(undefined);
      setSelectedNodeIds(duplicatedNodes.map((node) => node.id));
      setSelectedBends(getConnectionBendKeys(duplicatedConnections));
      return appliedData;
    },
    undo(_data, appliedData, currentState) {
      const { newNodes, newConnections } = deleteNodesFromGraph({
        nodeIds: appliedData.duplicatedNodes.map((node) => node.id),
        nodes: currentState.nodes,
        connections: currentState.connections,
      });
      restore({ state: currentState, nodes: newNodes, connections: newConnections, captured: {} });
      setHoveringNode(undefined);
      setSelectedNodeIds(appliedData.previousSelectedNodeIds);
      setSelectedBends(appliedData.previousSelectedBends);
    },
  });
}
