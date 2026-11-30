import { useRestoreNodeLibraryGraph } from '../state/nodeLibraryHistory.js';
import { type ChartNode, type NodeConnection, type NodeId } from '@valerypopoff/rivet2-core';
import { useSetAtom, useStore } from 'jotai';
import { hoveringNodeState, selectedNodesState } from '../state/graphBuilder';
import { useCommand } from './Command';
import { createPastedNodes, deleteNodesFromGraph } from '../domain/graphEditing/nodeActions.js';
import { selectedConnectionBendsState } from '../state/connectionBends.js';
import { getConnectionBendKeys } from '../domain/graphEditing/connectionBendSelection.js';
import { captureNodeLibrary, type NodeLibraryCapture } from '../domain/nodeLibrary/nodeLibraryHistory.js';

export function usePasteNodesCommand() {
  const store = useStore();
  const setSelectedNodeIds = useSetAtom(selectedNodesState);
  const setSelectedBends = useSetAtom(selectedConnectionBendsState);
  const setHoveringNode = useSetAtom(hoveringNodeState);
  const restore = useRestoreNodeLibraryGraph();

  return useCommand<
    {
      nodes: ChartNode[];
      connections: NodeConnection[];
      position: { x: number; y: number };
    },
    {
      newNodes: ChartNode[];
      newConnections: NodeConnection[];
      previousSelectedNodeIds: NodeId[];
      previousSelectedBends: string[];
      library: NodeLibraryCapture;
    }
  >({
    type: 'pasteNodes',
    apply(data, appliedData, currentState) {
      const result = appliedData ?? {
        ...createPastedNodes(data),
        previousSelectedNodeIds: store.get(selectedNodesState),
        previousSelectedBends: store.get(selectedConnectionBendsState),
        library: captureNodeLibrary(currentState.project, data.nodes),
      };
      restore({
        state: currentState,
        nodes: [...currentState.nodes, ...result.newNodes],
        connections: [...currentState.connections, ...result.newConnections],
        captured: result.library,
      });
      setHoveringNode(undefined);
      setSelectedNodeIds(result.newNodes.map((node) => node.id));
      setSelectedBends(getConnectionBendKeys(result.newConnections));
      return result;
    },
    undo(_data, appliedData, currentState) {
      const { newNodes, newConnections } = deleteNodesFromGraph({
        nodeIds: appliedData.newNodes.map((node) => node.id),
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
