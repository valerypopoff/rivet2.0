import { produce } from 'immer';
import {
  type ChartNode,
  type CodeNewNode,
  type NodeGraph,
  type NodeId,
  type NodePrefab,
  type NodePrefabId,
  type Project,
  prepareCodeOutputEdit,
} from '@valerypopoff/rivet2-core';
import { duplicateNodesWithConnections } from '../graphEditing/nodeActions.js';
import { mergeNodeEditorChange } from '../../utils/nodeEditorSession.js';
import { createPastedNodeLibraryPrefabs } from './nodePrefabClipboard.js';
import {
  buildNodePrefab,
  canUseNodeAsPrefabSource,
  getNodePrefabUsages,
  getNodePrefabUsageLabel,
} from './nodePrefabs.js';

export type NodeLibraryOperation =
  | { type: 'create'; node: ChartNode }
  | { type: 'update'; prefabId: NodePrefabId; node: ChartNode }
  | { type: 'canvas'; nodes: readonly ChartNode[]; renderedNodes: readonly ChartNode[] }
  | { type: 'delete'; sourceNodeIds: readonly NodeId[] }
  | { type: 'duplicate'; sourceNodeId: NodeId }
  | { type: 'paste'; nodes: readonly ChartNode[]; position: { x: number; y: number } };

export type NodeLibraryOperationResult =
  | { type: 'ignored' }
  | { type: 'updated' }
  | { type: 'unsupported'; nodeType: string }
  | { type: 'empty-paste'; skippedNodeCount: number }
  | { type: 'created'; prefabs: NodePrefab[]; skippedNodeCount: number }
  | { type: 'deleted'; prefabIds: NodePrefabId[]; sourceNodeIds: NodeId[]; blockedUsageLabels: string[] };

type PreparedNodeLibraryOperation = { project?: Project; result: NodeLibraryOperationResult };

function changeSources(project: Project, change: (prefabs: Record<NodePrefabId, NodePrefab>) => void): Project {
  return produce(project, (draft) => {
    draft.nodePrefabs ??= {};
    change(draft.nodePrefabs as Record<NodePrefabId, NodePrefab>);
    if (Object.keys(draft.nodePrefabs).length === 0) delete draft.nodePrefabs;
  });
}

function insertSources(project: Project, prefabs: NodePrefab[], skippedNodeCount = 0): PreparedNodeLibraryOperation {
  return {
    project: changeSources(project, (sources) => {
      for (const prefab of prefabs) sources[prefab.id] = prefab;
    }),
    result: { type: 'created', prefabs, skippedNodeCount },
  };
}

/** Prepare a supported action once; creation helpers allocate IDs, but nothing publishes state here. */
export function prepareNodeLibraryOperation(
  project: Project,
  liveGraph: NodeGraph,
  operation: NodeLibraryOperation,
): PreparedNodeLibraryOperation {
  switch (operation.type) {
    case 'create':
      return canUseNodeAsPrefabSource(operation.node)
        ? insertSources(project, [buildNodePrefab(operation.node)])
        : { result: { type: 'unsupported', nodeType: operation.node.type } };
    case 'update': {
      const nextNode = operation.node;
      if (!canUseNodeAsPrefabSource(nextNode)) return { result: { type: 'unsupported', nodeType: nextNode.type } };
      const prefab = project.nodePrefabs?.[operation.prefabId];
      if (!prefab || prefab.sourceNode.id !== nextNode.id) return { result: { type: 'ignored' } };
      return {
        project: changeSources(project, (sources) => {
          sources[operation.prefabId]!.sourceNode =
            nextNode.type === 'codeNew' && prefab.sourceNode.type === 'codeNew'
              ? {
                  ...nextNode,
                  data: prepareCodeOutputEdit((prefab.sourceNode as CodeNewNode).data, (nextNode as CodeNewNode).data),
                }
              : nextNode;
        }),
        result: { type: 'updated' },
      };
    }
    case 'canvas':
      return {
        project: changeSources(project, (sources) => {
          for (const nextNode of operation.nodes) {
            const prefab = Object.values(sources).find((entry) => entry.sourceNode.id === nextNode.id);
            if (prefab) {
              const rendered = operation.renderedNodes.find((entry) => entry.id === nextNode.id);
              prefab.sourceNode = rendered ? mergeNodeEditorChange(prefab.sourceNode, rendered, nextNode) : nextNode;
            } else if (canUseNodeAsPrefabSource(nextNode)) {
              const nextPrefab = buildNodePrefab(nextNode);
              sources[nextPrefab.id] = nextPrefab;
            }
          }
        }),
        result: { type: 'updated' },
      };
    case 'delete': {
      const prefabIds: NodePrefabId[] = [];
      const sourceNodeIds = new Set<NodeId>();
      const blockedUsageLabels: string[] = [];
      let usagesByPrefabId: ReturnType<typeof getNodePrefabUsages> | undefined;
      for (const sourceNodeId of operation.sourceNodeIds) {
        const prefab = Object.values(project.nodePrefabs ?? {}).find((entry) => entry.sourceNode.id === sourceNodeId);
        if (!prefab) continue;
        usagesByPrefabId ??= getNodePrefabUsages(project, [liveGraph]);
        const usages = usagesByPrefabId.get(prefab.id) ?? [];
        if (usages.length) blockedUsageLabels.push(...usages.map(getNodePrefabUsageLabel));
        else {
          prefabIds.push(prefab.id);
          sourceNodeIds.add(sourceNodeId);
        }
      }
      return {
        project: prefabIds.length
          ? changeSources(project, (sources) => {
              for (const id of prefabIds) delete sources[id];
            })
          : undefined,
        result: { type: 'deleted', prefabIds, sourceNodeIds: [...sourceNodeIds], blockedUsageLabels },
      };
    }
    case 'duplicate': {
      const prefab = Object.values(project.nodePrefabs ?? {}).find(
        (entry) => entry.sourceNode.id === operation.sourceNodeId,
      );
      if (!prefab) return { result: { type: 'ignored' } };
      if (!canUseNodeAsPrefabSource(prefab.sourceNode))
        return { result: { type: 'unsupported', nodeType: prefab.sourceNode.type } };
      const { newNodes } = duplicateNodesWithConnections({
        nodes: [prefab.sourceNode],
        nodeIds: [prefab.sourceNode.id],
        connections: [],
      });
      return insertSources(project, [buildNodePrefab(newNodes[0]!)]);
    }
    case 'paste': {
      const { prefabs, skippedNodeCount } = createPastedNodeLibraryPrefabs(operation);
      return prefabs.length
        ? insertSources(project, prefabs, skippedNodeCount)
        : { result: { type: 'empty-paste', skippedNodeCount } };
    }
  }
}
