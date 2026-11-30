import type { ChartNode } from './NodeBase.js';
import type { NodeGraph } from './NodeGraph.js';
import type { NodePrefabId, Project } from './Project.js';

export const NODE_PREFAB_INSTANCE_TYPE = 'nodePrefabInstance';

export type NodePrefabInstanceNodeData = {
  prefabId?: NodePrefabId;
};

export type NodePrefabInstanceNode = ChartNode<typeof NODE_PREFAB_INSTANCE_TYPE, NodePrefabInstanceNodeData>;

const BLOCKED_NODE_PREFAB_SOURCE_TYPES = new Set([
  'comment',
  'graphInput',
  'graphOutput',
  'referencedGraphAlias',
  NODE_PREFAB_INSTANCE_TYPE,
]);

export type NodePrefabIntegrityIssue = {
  code: 'missing-library-id' | 'missing-library-definition' | 'invalid-library-definition';
  nodeId: string;
  prefabId?: string;
};

/** Authoring/publication inspection only; ordinary execution keeps its existing resolver. */
export function inspectNodePrefabInstance(
  project: Pick<Project, 'nodePrefabs'>,
  node: ChartNode,
): NodePrefabIntegrityIssue | undefined {
  if (!isNodePrefabInstanceNode(node)) return undefined;
  const prefabId = getNodePrefabInstancePrefabId(node);
  if (!prefabId) return { code: 'missing-library-id', nodeId: node.id };
  const definition = Object.hasOwn(project.nodePrefabs ?? {}, prefabId) ? project.nodePrefabs?.[prefabId] : undefined;
  if (!definition) return { code: 'missing-library-definition', nodeId: node.id, prefabId };
  const source = definition.sourceNode;
  if (
    definition.id !== prefabId ||
    !source ||
    typeof source !== 'object' ||
    typeof source.id !== 'string' ||
    !source.id ||
    typeof source.type !== 'string' ||
    !source.type ||
    !canUseNodeAsPrefabSource(source) ||
    !source.visualData ||
    typeof source.visualData !== 'object' ||
    Array.isArray(source.visualData)
  )
    return { code: 'invalid-library-definition', nodeId: node.id, prefabId };
  return undefined;
}

export function assertGraphLibraryDefinitions(project: Pick<Project, 'nodePrefabs'>, graph: NodeGraph): void {
  for (const node of graph.nodes) {
    const issue = inspectNodePrefabInstance(project, node);
    if (issue)
      throw new Error(
        `Library node ${issue.prefabId ?? '(no definition selected)'} is unavailable at ${graph.metadata?.name ?? graph.metadata?.id ?? 'graph'} / ${node.title || node.id} (${node.id}).`,
      );
  }
}

/** Portable graph files have no project library; copy effective nodes without mutating their owner. */
export function materializeGraphLibraryNodes(project: Project, graph: NodeGraph): NodeGraph {
  assertGraphLibraryDefinitions(project, graph);
  return {
    ...structuredClone(graph),
    nodes: graph.nodes.map((node) => structuredClone(resolveNodePrefabInstance(project, node))),
  };
}

export function isNodePrefabInstanceNode(node: ChartNode | undefined): node is NodePrefabInstanceNode {
  return node?.type === NODE_PREFAB_INSTANCE_TYPE;
}

export function canUseNodeAsPrefabSource(node: ChartNode): boolean {
  return !BLOCKED_NODE_PREFAB_SOURCE_TYPES.has(node.type);
}

export function getNodePrefabInstancePrefabId(node: ChartNode | undefined): NodePrefabId | undefined {
  if (!isNodePrefabInstanceNode(node)) {
    return undefined;
  }

  const prefabId = node.data?.prefabId;
  return typeof prefabId === 'string' && prefabId.length > 0 ? (prefabId as NodePrefabId) : undefined;
}

export function resolveNodePrefabInstance(project: Project, node: ChartNode): ChartNode {
  const prefabId = getNodePrefabInstancePrefabId(node);
  if (!prefabId) {
    return node;
  }

  const sourceNode = project.nodePrefabs?.[prefabId]?.sourceNode;
  if (!sourceNode || !canUseNodeAsPrefabSource(sourceNode)) {
    return {
      ...node,
      title: `Missing library node (${prefabId})`,
    };
  }

  const visualData = {
    ...structuredClone(sourceNode.visualData),
    x: node.visualData.x,
    y: node.visualData.y,
    width: node.visualData.width ?? sourceNode.visualData.width,
    zIndex: node.visualData.zIndex,
  };
  // Channel positions belong to each instance's wiring, not the library source.
  if (Array.isArray(node.visualData.dataBusChannelOrder))
    visualData.dataBusChannelOrder = [...node.visualData.dataBusChannelOrder];
  else delete visualData.dataBusChannelOrder;
  return {
    ...structuredClone(sourceNode),
    id: node.id,
    visualData,
  };
}

/**
 * Turns a valid graph-local library link into its current effective node.
 *
 * The returned node keeps the link's id and graph-local geometry, so existing
 * connections remain valid. All node behavior and settings are cloned from
 * the library source. Missing or invalid sources cannot be detached because
 * there is no concrete node definition to preserve.
 */
export function detachNodePrefabInstance(project: Project, node: ChartNode): ChartNode | undefined {
  const prefabId = getNodePrefabInstancePrefabId(node);
  const sourceNode = prefabId ? project.nodePrefabs?.[prefabId]?.sourceNode : undefined;

  if (!sourceNode || !canUseNodeAsPrefabSource(sourceNode)) {
    return undefined;
  }

  return resolveNodePrefabInstance(project, node);
}

export function resolveNodePrefabInstances(project: Project, nodes: readonly ChartNode[]): ChartNode[] {
  return nodes.map((node) => resolveNodePrefabInstance(project, node));
}

export function getNodePrefabDisplayName(project: Project, prefabId: NodePrefabId | undefined): string {
  if (!prefabId) {
    return 'Missing library node';
  }

  const sourceNode = project.nodePrefabs?.[prefabId]?.sourceNode;
  return sourceNode && canUseNodeAsPrefabSource(sourceNode)
    ? sourceNode.title || 'Untitled library node'
    : 'Missing library node';
}
