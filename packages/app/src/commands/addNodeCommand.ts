import { useRestoreNodeLibraryGraph } from '../state/nodeLibraryHistory.js';
import { useAtomValue, useSetAtom } from 'jotai';
import { useCommand } from './Command';
import { isNodePrefabInstanceNode, type ChartNode, type NodeId } from '@valerypopoff/rivet2-core';
import { createAddedNode, deleteNodesFromGraph } from '../domain/graphEditing/nodeActions.js';
import { useProjectNodeRegistry } from '../hooks/useProjectNodeRegistry';
import { resolveEditorPreferences, settingsState } from '../state/settings.js';
import { editingNodeState } from '../state/graphBuilder.js';
import {
  captureNodeLibrary,
  prepareNodeLibraryDefinitions,
  type NodeLibraryCapture,
} from '../domain/nodeLibrary/nodeLibraryHistory.js';

export function useAddNodeCommand() {
  const setEditingNodeId = useSetAtom(editingNodeState);
  const restore = useRestoreNodeLibraryGraph();
  const projectNodeRegistry = useProjectNodeRegistry();
  const settings = useAtomValue(settingsState);
  const editorPreferences = resolveEditorPreferences(settings);

  return useCommand<
    { nodeType: string; position: { x: number; y: number } },
    { id: NodeId; library: NodeLibraryCapture; libraryNode?: ChartNode }
  >({
    type: 'addNode',
    apply(params, appliedData, currentState) {
      const project = appliedData?.libraryNode
        ? prepareNodeLibraryDefinitions(
            currentState.project,
            currentState.nodes,
            [appliedData.libraryNode],
            appliedData.library,
          )
        : currentState.project;
      const newNode = createAddedNode({
        nodeType: params.nodeType,
        position: params.position,
        registry: projectNodeRegistry,
        project,
        referencedProjects: currentState.referencedProjects,
        appliedId: appliedData?.id,
        applyDefaultColor: editorPreferences.applyDefaultNodeColors,
      });

      const library = appliedData?.library ?? captureNodeLibrary(currentState.project, [newNode]);
      restore({
        state: currentState,
        project,
        nodes: [...currentState.nodes, newNode],
        connections: currentState.connections,
        captured: library,
      });
      if (editorPreferences.openNodeSettingsOnCreate) {
        setEditingNodeId(newNode.id);
      }

      return {
        id: newNode.id,
        library,
        ...(isNodePrefabInstanceNode(newNode) ? { libraryNode: structuredClone(newNode) } : {}),
      };
    },
    undo(_data, { id }, currentState) {
      const { newNodes, newConnections } = deleteNodesFromGraph({
        nodeIds: [id],
        nodes: currentState.nodes,
        connections: currentState.connections,
      });
      restore({ state: currentState, nodes: newNodes, connections: newConnections, captured: {} });
      setEditingNodeId((currentNodeId: NodeId | null) => (currentNodeId === id ? null : currentNodeId));
    },
  });
}
