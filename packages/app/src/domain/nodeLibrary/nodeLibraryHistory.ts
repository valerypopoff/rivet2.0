import {
  getNodePrefabInstancePrefabId,
  inspectNodePrefabInstance,
  isNodePrefabInstanceNode,
  listNodePrefabSelections,
  nodePrefabIssueKey,
  UnknownNodeTypeError,
  type ChartNode,
  type GraphId,
  type ProjectId,
  type NodeConnection,
  type NodePrefab,
  type NodePrefabId,
  type NodeRegistration,
  type Project,
} from '@valerypopoff/rivet2-core';
import {
  removeRecoverableNodeConnectionsForNodes,
  type RecoverableNodeConnectionsByNode,
} from '../graphEditing/recoverableConnections.js';
import {
  reconcileNodeEditConnections,
  type ReconcileNodeEditConnectionsResult,
} from '../graphEditing/editNodeConnectionRecovery.js';
import deepEqual from 'fast-deep-equal';

export type NodeLibraryCapture = Readonly<Record<NodePrefabId, NodePrefab>>;
export class NodeLibraryRestorationError extends Error {}

/** Tolerant history capture: damaged nodes must still be deletable. */
export function captureNodeLibrary(
  project: Project,
  nodes: readonly ChartNode[],
  reusable: NodeLibraryCapture = {},
): NodeLibraryCapture {
  const captured: Record<NodePrefabId, NodePrefab> = Object.create(null);
  for (const node of nodes) {
    for (const selection of listNodePrefabSelections(node)) {
      const id = getNodePrefabInstancePrefabId(selection.node);
      if (id && !Object.hasOwn(captured, id) && !inspectNodePrefabInstance(project, selection.node)) {
        const source = project.nodePrefabs![id]!;
        captured[id] =
          Object.hasOwn(reusable, id) && deepEqual(reusable[id], source) ? reusable[id]! : structuredClone(source);
      }
    }
  }
  return captured;
}

/** Prepare all definitions before publishing any graph/history state. Current valid sources win. */
export function prepareNodeLibraryDefinitions(
  project: Project,
  currentNodes: readonly ChartNode[],
  restoredNodes: readonly ChartNode[],
  captured: NodeLibraryCapture,
): Project {
  let next = project;
  const currentById = new Map(currentNodes.map((node) => [node.id, node]));
  for (const node of restoredNodes) {
    const previousNode = currentById.get(node.id);
    let previousIssues: Map<string, number> | undefined;
    for (const selection of listNodePrefabSelections(node)) {
      const issue = inspectNodePrefabInstance(next, selection.node);
      if (!issue) continue;
      if (!previousIssues) {
        previousIssues = new Map();
        for (const previous of previousNode ? listNodePrefabSelections(previousNode) : []) {
          const previousIssue = inspectNodePrefabInstance(project, previous.node);
          if (!previousIssue) continue;
          const key = nodePrefabIssueKey({ ...previousIssue, selectionKey: previous.selectionKey });
          previousIssues.set(key, (previousIssues.get(key) ?? 0) + 1);
        }
      }
      const key = nodePrefabIssueKey({ ...issue, selectionKey: selection.selectionKey });
      const remaining = previousIssues.get(key) ?? 0;
      // Existing damage may be retained or reduced, never duplicated.
      if (remaining > 0) {
        previousIssues.set(key, remaining - 1);
        continue;
      }
      const id = getNodePrefabInstancePrefabId(selection.node);
      if (id && !Object.hasOwn(next.nodePrefabs ?? {}, id) && Object.hasOwn(captured, id)) {
        next = { ...next, nodePrefabs: { ...next.nodePrefabs, [id]: structuredClone(captured[id]) } };
        if (!inspectNodePrefabInstance(next, selection.node)) continue;
      }
      throw new NodeLibraryRestorationError(
        `Cannot restore library node ${node.title || node.id}: ${id ?? 'no definition selected'}. Restore or repair its library definition first.`,
      );
    }
  }
  return next;
}

export type NodeLibraryGraphState = {
  project: Project;
  nodes: ChartNode[];
  connections: NodeConnection[];
  graphId: GraphId | undefined;
  recoverableNodeConnections: RecoverableNodeConnectionsByNode;
  referencedProjects: Record<ProjectId, Project>;
};

export type PrepareNodeLibraryGraphInput = {
  state: NodeLibraryGraphState;
  nodes: ChartNode[];
  connections: NodeConnection[];
  captured: NodeLibraryCapture;
  recoverable?: RecoverableNodeConnectionsByNode;
  registry: NodeRegistration<any, any>;
  project?: Project;
};

export function prepareNodeLibraryGraph(input: PrepareNodeLibraryGraphInput) {
  const { state, nodes, captured, registry } = input;
  const nextNodeIds = new Set(nodes.map((node) => node.id));
  let recoverable = removeRecoverableNodeConnectionsForNodes(
    input.recoverable ?? state.recoverableNodeConnections,
    state.nodes.filter((node) => !nextNodeIds.has(node.id)).map((node) => node.id),
  );
  if (!nodes.some(isNodePrefabInstanceNode)) {
    return {
      project: input.project ?? state.project,
      nodes,
      connections: input.connections,
      recoverable,
    };
  }
  const project = prepareNodeLibraryDefinitions(input.project ?? state.project, state.nodes, nodes, captured);
  let connections = input.connections;
  const currentById = new Map(state.nodes.map((node) => [node.id, node]));
  const connectionKey = (wire: NodeConnection) =>
    JSON.stringify([wire.outputNodeId, wire.outputId, wire.inputNodeId, wire.inputId]);
  const previousWires = new Set(state.connections.map(connectionKey));
  const restoredWireNodes = new Set(
    connections
      .filter((wire) => !previousWires.has(connectionKey(wire)))
      .flatMap((wire) => [wire.inputNodeId, wire.outputNodeId]),
  );
  for (const node of nodes) {
    if (
      !isNodePrefabInstanceNode(node) ||
      (node === currentById.get(node.id) && !restoredWireNodes.has(node.id)) ||
      inspectNodePrefabInstance(project, node)
    )
      continue;
    let result: ReconcileNodeEditConnectionsResult;
    try {
      result = reconcileNodeEditConnections({
        nodeId: node.id,
        newNode: {},
        nodes,
        liveConnections: connections,
        recoverableConnections: recoverable[node.id] ?? [],
        project,
        referencedProjects: state.referencedProjects,
        projectNodeRegistry: registry,
      });
    } catch (error) {
      if (!(error instanceof UnknownNodeTypeError)) throw error;
      throw new NodeLibraryRestorationError(
        `Cannot restore library node "${node.title || node.id}": node type "${error.nodeType}" is unavailable. Enable or reload its plugin, then retry the action.`,
        { cause: error },
      );
    }
    connections = result.nextConnections;
    recoverable = { ...recoverable, [node.id]: result.nextRecoverableConnections };
  }
  return { project, nodes, connections, recoverable };
}
