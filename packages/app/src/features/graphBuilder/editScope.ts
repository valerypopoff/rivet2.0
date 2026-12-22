import type { GraphId, NodeGraph, NodeId } from '@valerypopoff/rivet2-core';
import {
  GRAPH_BUILDER_LIMITS,
  canonicalGraphBuilderAuthoringStringify,
  type GraphBuilderAuthoringProject,
} from '../../domain/graphBuilder/index.js';

export type GraphBuilderEditScope = (
  | { kind: 'selected-nodes'; nodeIds: readonly NodeId[] }
  | { kind: 'current-graph'; allowCreateGraphs?: boolean }
  | { kind: 'additional-graphs'; graphIds: readonly GraphId[]; allowCreateGraphs?: boolean }
) & { readGraphIds?: readonly GraphId[] };

export type GraphBuilderDocumentAccess = 'editable' | 'selected-nodes' | 'read-only' | 'interface-only';

export const MAX_ADDITIONAL_GRAPHS = GRAPH_BUILDER_LIMITS.maxGraphsPerDraft - 1;

export function captureGraphBuilderEditScope(
  base: GraphBuilderAuthoringProject,
  activeGraphId: GraphId,
  scope: GraphBuilderEditScope = { kind: 'current-graph' },
  selectedNodeIds: readonly NodeId[] = [],
) {
  const active = base.graphs[activeGraphId];
  if (!active || !Object.hasOwn(base.graphs, activeGraphId)) throw new Error('The active graph is unavailable.');
  const selected = new Set(scope.kind === 'selected-nodes' ? scope.nodeIds : []);
  const focus = scope.kind === 'selected-nodes' ? selected : new Set(selectedNodeIds);
  const readable = new Set(scope.readGraphIds);
  if ([...readable].some((id) => !Object.hasOwn(base.graphs, id))) throw new Error('Invalid graph context.');
  const writable = new Set([activeGraphId]);
  if (scope.kind === 'selected-nodes') {
    const existing = new Set(active.nodes.map((node) => node.id));
    if (!selected.size || [...selected].some((id) => !existing.has(id))) {
      throw new Error('The selected nodes must exist in the active graph.');
    }
  } else if (scope.kind === 'additional-graphs') {
    if (!scope.graphIds.length || scope.graphIds.length > MAX_ADDITIONAL_GRAPHS) {
      throw new Error(`Choose between 1 and ${MAX_ADDITIONAL_GRAPHS} additional graphs.`);
    }
    for (const id of scope.graphIds) {
      if (writable.has(id) || !Object.hasOwn(base.graphs, id)) throw new Error('Invalid additional graph.');
      writable.add(id);
    }
  } else if (scope.kind !== 'current-graph') {
    throw new Error('Unknown Graph Builder edit scope.');
  }

  // Keep everything outside the grant, including ordering, layout, project
  // metadata, and the complete wires that cross a selection boundary.
  function protectedGraph(graph: NodeGraph, id: GraphId) {
    if (!writable.has(id)) return graph;
    const { nodes, connections, ...envelope } = graph;
    if (!selected.size) return envelope;
    return {
      ...envelope,
      nodes: nodes.filter((node) => !selected.has(node.id)),
      connections: connections.filter((wire) => !selected.has(wire.inputNodeId) || !selected.has(wire.outputNodeId)),
    };
  }

  function protectedState(project: GraphBuilderAuthoringProject, helpers?: ReadonlyMap<GraphId, NodeGraph>) {
    return canonicalGraphBuilderAuthoringStringify({
      ...project,
      graphs: Object.fromEntries(
        Object.entries(project.graphs)
          .filter(([id]) => !helpers?.has(id as GraphId))
          .map(([id, graph]) => [id, protectedGraph(graph, id as GraphId)]),
      ),
    });
  }

  const baseline = protectedState(base);
  const helperLimit =
    scope.kind !== 'selected-nodes' && scope.allowCreateGraphs === true
      ? GRAPH_BUILDER_LIMITS.maxGraphsPerDraft - writable.size
      : 0;
  return {
    activeGraphId,
    helperLimit,
    access(graphId: GraphId): GraphBuilderDocumentAccess {
      if (!writable.has(graphId)) return readable.has(graphId) ? 'read-only' : 'interface-only';
      return selected.size ? 'selected-nodes' : 'editable';
    },
    isSelected: (id: NodeId) => focus.has(id),
    permits(candidate: GraphBuilderAuthoringProject, helpers: ReadonlyMap<GraphId, NodeGraph> = new Map()) {
      if (helpers.size > helperLimit) return false;
      // Only host-allocated shells can extend the original grant. Their envelopes remain immutable.
      for (const [id, shell] of helpers) {
        const graph = candidate.graphs[id];
        if (
          !graph ||
          Object.hasOwn(base.graphs, id) ||
          canonicalGraphBuilderAuthoringStringify({ ...graph, nodes: [], connections: [] }) !==
            canonicalGraphBuilderAuthoringStringify(shell)
        )
          return false;
      }
      return protectedState(candidate, helpers) === baseline;
    },
  };
}

export type CapturedGraphBuilderEditScope = ReturnType<typeof captureGraphBuilderEditScope>;
