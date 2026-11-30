import { useRestoreNodeLibraryGraph } from '../state/nodeLibraryHistory.js';
import { useSetAtom } from 'jotai';
import { useCommand } from './Command';
import { nodesState } from '../state/graph';
import { applyResizeChangesToNodes, type NodeResizeChange } from '../utils/nodeResize.js';
import { captureNodeLibrary, type NodeLibraryCapture } from '../domain/nodeLibrary/nodeLibraryHistory.js';

export function useResizeNodesCommand() {
  const setNodes = useSetAtom(nodesState);
  const restore = useRestoreNodeLibraryGraph();

  return useCommand<
    {
      changes: NodeResizeChange[];
    },
    { library: NodeLibraryCapture }
  >({
    type: 'resizeNodes',
    apply(params, appliedData, currentState) {
      const result = appliedData ?? {
        library: captureNodeLibrary(
          currentState.project,
          params.changes.map((change) => change.previousNode),
        ),
      };
      setNodes(applyResizeChangesToNodes(currentState.nodes, params.changes, { requireAllChanges: true }));

      return result;
    },
    undo(params, appliedData, currentState) {
      const previousNodesByNodeId = new Map(
        params.changes.map((change) => [change.nodeId, structuredClone(change.previousNode)]),
      );

      restore({
        state: currentState,
        nodes: currentState.nodes.map((node) => previousNodesByNodeId.get(node.id) ?? node),
        connections: currentState.connections,
        captured: appliedData.library,
      });
    },
  });
}
