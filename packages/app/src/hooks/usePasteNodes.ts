import { clipboardState } from '../state/clipboard';
import { clientToCanvasPosition, getCanvasClientOffset } from './useCanvasPositioning';
import { useStore } from 'jotai';
import { usePasteNodesCommand } from '../commands/pasteNodesCommand.js';
import { canvasPositionState } from '../state/graphBuilder.js';
import { dataBusFullRowCountState, uiFontSizeState } from '../state/ui.js';
import { materializeGraphLibraryNodes, assertGraphLibraryDefinitions } from '@valerypopoff/rivet2-core';
import { projectState } from '../state/savedGraphs.js';
import { toast } from 'react-toastify';

export function usePasteNodes() {
  const store = useStore();
  const pasteNodesCommand = usePasteNodesCommand();

  const pasteNodes = (mousePosition: { x: number; y: number }) => {
    const clipboard = store.get(clipboardState);
    if (clipboard?.type !== 'nodes' || clipboard.nodes.length === 0) {
      return;
    }

    const canvasPosition = clientToCanvasPosition(
      store.get(canvasPositionState),
      getCanvasClientOffset(store.get(dataBusFullRowCountState), store.get(uiFontSizeState)),
    )(mousePosition.x, mousePosition.y);

    try {
      const project = store.get(projectState);
      const graph = { nodes: clipboard.nodes, connections: clipboard.connections };
      let nodes = clipboard.nodes;
      if (nodes.some((node) => node.type === 'nodePrefabInstance')) {
        if (!clipboard.sourceProjectId) throw new Error('Copy these nodes again to include their library definitions.');
        if (clipboard.sourceProjectId === project.metadata.id) assertGraphLibraryDefinitions(project, graph);
        else nodes = materializeGraphLibraryNodes({ ...project, nodePrefabs: clipboard.nodePrefabs }, graph).nodes;
      }
      pasteNodesCommand({ nodes, connections: clipboard.connections, position: canvasPosition });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not paste nodes');
    }
  };

  return pasteNodes;
}
