import { type NodeId } from '@valerypopoff/rivet2-core';
import { useStore } from 'jotai';
import { selectedNodesState } from '../state/graphBuilder';
import { connectionsState, nodesState } from '../state/graph';
import { clipboardState } from '../state/clipboard';
import { isNotNull } from '../utils/genericUtilFunctions';
import { projectState } from '../state/savedGraphs.js';
import { captureGraphLibrary } from '../domain/graphEditing/graphClipboardActions.js';
import { toast } from 'react-toastify';

export function useCopyNodes() {
  const store = useStore();

  return (additionalNodeId?: NodeId) => {
    const selectedNodeIds = store.get(selectedNodesState);
    const nodesById = new Map(store.get(nodesState).map((node) => [node.id, node]));
    const connections = store.get(connectionsState);
    const nodes = [...new Set(additionalNodeId ? [...selectedNodeIds, additionalNodeId] : selectedNodeIds)]
      .map((id) => nodesById.get(id))
      .filter(isNotNull);
    if (nodes.length === 0) return;
    const nodeIds = new Set(nodes.map((node) => node.id));

    const copiedConnections = connections.filter((c) => nodeIds.has(c.inputNodeId) && nodeIds.has(c.outputNodeId));

    try {
      const captured = structuredClone({
        type: 'nodes' as const,
        nodes,
        connections: copiedConnections,
        ...captureGraphLibrary([{ nodes, connections: copiedConnections }], store.get(projectState)),
      });
      store.set(clipboardState, captured);
      return captured;
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not copy nodes');
    }
  };
}
