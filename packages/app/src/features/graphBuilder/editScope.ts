import type { ChartNode, GraphId, NodeGraph, NodeId } from '@valerypopoff/rivet2-core';
import {
  GRAPH_BUILDER_LIMITS,
  canonicalGraphBuilderAuthoringStringify,
  graphBuilderConnectionKey,
  type GraphBuilderAuthoringProject,
} from '../../domain/graphBuilder/index.js';
import { captureSelectionRegion, type SelectionEdit } from './selectionRegion.js';

export function boundaryIdentity(
  node: ChartNode | undefined,
): { type: string; id: unknown; dataType: unknown } | undefined {
  if (!node || (node.type !== 'graphInput' && node.type !== 'graphOutput')) {
    return undefined;
  }
  const data = node.data as { id?: unknown; dataType?: unknown } | undefined;
  return {
    type: node.type,
    id: data?.id,
    dataType: data?.dataType,
  };
}

export type GraphBuilderEditScope = (
  | { kind: 'selected-nodes'; nodeIds: readonly NodeId[]; allowRestructuring?: boolean }
  | { kind: 'current-graph'; allowCreateGraphs?: boolean }
  | { kind: 'additional-graphs'; graphIds: readonly GraphId[]; allowCreateGraphs?: boolean }
) & { readGraphIds?: readonly GraphId[]; allowRepositioning?: boolean };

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

  const region =
    scope.kind === 'selected-nodes' && scope.allowRestructuring === true
      ? captureSelectionRegion(active, selected)
      : undefined;
  // The canonical snapshot protects layout and order outside the grant.
  // Only restructuring permits explicit one-for-one boundary reconnections.
  function protectedGraph(graph: NodeGraph, id: GraphId) {
    if (!writable.has(id)) return graph;
    const { nodes, connections, ...envelope } = graph;
    if (!selected.size) return envelope;
    if (region) {
      return {
        envelope,
        nodes: nodes.filter((n) => region.outside.has(n.id)),
        connections: connections.filter((w) => region.outside.has(w.inputNodeId) && region.outside.has(w.outputNodeId)),
        ports: nodes
          .filter((n) => n.type === 'graphInput' || n.type === 'graphOutput')
          .map((n) => [n.id, boundaryIdentity(n)]),
      };
    }
    return {
      ...envelope,
      nodes: nodes.map((node) => (selected.has(node.id) ? { id: node.id, type: node.type } : node)),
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

  // Capture the user's canvas independently of which records survive. A
  // position grant never permits replacing the rest of a card's styling.
  const allowRepositioning = scope.allowRepositioning === true;
  function presentation(node: ChartNode) {
    const { x, y, ...style } = node.visualData;
    return canonicalGraphBuilderAuthoringStringify([
      node.description ?? '',
      allowRepositioning ? style : node.visualData,
    ]);
  }
  function captureCanvas(graph: NodeGraph) {
    const cards = new Map(graph.nodes.map((n) => [n.id, presentation(n)]));
    // A damaged graph can contain duplicate endpoints with different bends.
    // Keep either original when a repair removes the duplicate.
    const bends = new Map<string, Set<string>>();
    for (const wire of graph.connections) {
      const key = graphBuilderConnectionKey(wire);
      const positions = bends.get(key) ?? new Set<string>();
      positions.add(canonicalGraphBuilderAuthoringStringify(wire.bendPoint ?? null));
      bends.set(key, positions);
    }
    return (next: NodeGraph | undefined) =>
      next &&
      next.nodes.every((n) => !cards.has(n.id) || cards.get(n.id) === presentation(n)) &&
      next.connections.every((wire) => {
        const positions = bends.get(graphBuilderConnectionKey(wire));
        return !positions || positions.has(canonicalGraphBuilderAuthoringStringify(wire.bendPoint ?? null));
      });
  }
  const canvases = [...writable].map((id) => ({ id, matches: captureCanvas(base.graphs[id]!) }));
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
    allowRestructuring: !!region,
    allowRepositioning,
    isSelected: (id: NodeId) => (region ? !region.outside.has(id) : focus.has(id)),
    permits(
      candidate: GraphBuilderAuthoringProject,
      helpers: ReadonlyMap<GraphId, NodeGraph> = new Map(),
      edit?: SelectionEdit,
      reviewed?: GraphBuilderAuthoringProject,
    ) {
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
      // New helpers and cards from a previous preview are now anchors too.
      if (reviewed) {
        for (const id of [...writable, ...helpers.keys()]) {
          const prior = reviewed.graphs[id];
          if (prior && !captureCanvas(prior)(candidate.graphs[id])) return false;
        }
      }
      return (
        protectedState(candidate, helpers) === baseline &&
        canvases.every(({ id, matches }) => matches(candidate.graphs[id])) &&
        (!region || region.permits(candidate.graphs[activeGraphId]!, edit))
      );
    },
  };
}

export type CapturedGraphBuilderEditScope = ReturnType<typeof captureGraphBuilderEditScope>;
