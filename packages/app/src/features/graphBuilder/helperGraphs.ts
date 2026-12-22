import type { GraphId, NodeId, SubGraphNode } from '@valerypopoff/rivet2-core';
import { referencesLocalGraph } from '../../utils/templateProjectGraphIds.js';
import type { GraphBuilderAuthoringProject } from '../../domain/graphBuilder/index.js';
import {
  createGraphDependencyDiscovery,
  getGraphDependencyIndex,
  collectGraphDependencyEdges,
} from '../../utils/graphDependencyDiscovery.js';

export function helperNameTaken(names: readonly string[], name: string) {
  const key = (value: string) => value.trim().normalize('NFC').toLowerCase();
  const normalized = key(name);
  return names.some((candidate) => {
    const other = key(candidate);
    return other === normalized || other.startsWith(normalized + '/');
  });
}

// Follow plain values through the effective wiring. A transform can only
// supply an unconditional input once all its own sources are unconditional.
// Conditional branches, unknown nodes and data cycles never enter that set.
function unconditionalCalls(index: NonNullable<ReturnType<typeof getGraphDependencyIndex>>) {
  const calls: GraphId[] = [];
  const remaining = new Map<NodeId, number>();
  const ready = index.graph.nodes.filter((node) => !index.connectionsByInputNodeId.has(node.id));
  for (const node of ready) {
    if (node.disabled || node.isConditional || node.isSplitRun) continue;
    if (node.type === 'subGraph') {
      const { graphId, targetProjectId, skipUnusedOutputs, useAsGraphPartialOutput } = (node as SubGraphNode).data;
      if (
        !targetProjectId &&
        (!skipUnusedOutputs || useAsGraphPartialOutput) &&
        Object.hasOwn(index.project.graphs, graphId)
      )
        calls.push(graphId);
      continue;
    }
    if (!['graphInput', 'number', 'boolean', 'text', 'compare'].includes(node.type)) continue;
    for (const { inputNodeId } of index.connectionsByOutputNodeId.get(node.id) ?? []) {
      const count = remaining.get(inputNodeId) ?? index.connectionsByInputNodeId.get(inputNodeId)!.length;
      remaining.set(inputNodeId, count - 1);
      const next = index.nodesById.get(inputNodeId);
      if (count === 1 && next) ready.push(next);
    }
  }
  return calls;
}

// Dynamic targets cannot prove a specific local invocation. In particular, a
// dynamic Call Graph can potentially target every graph, including its caller.
function staticCalls(project: GraphBuilderAuthoringProject) {
  const discovery = createGraphDependencyDiscovery(project);
  return (id: GraphId, unconditional = false) => {
    const index = getGraphDependencyIndex(discovery, id);
    if (!index) return [];
    if (unconditional) return unconditionalCalls(index);
    return collectGraphDependencyEdges({ index }).flatMap((edge) =>
      edge.kind === 'direct-static' || edge.kind === 'static-via-callgraph' ? edge.targets : [],
    );
  };
}

/** Check retained callers before an entire batch disappears, including disabled local links. */
export function findHelperReference(
  project: GraphBuilderAuthoringProject,
  removing: ReadonlySet<GraphId>,
  skip: ReadonlySet<GraphId> = removing,
) {
  if (Object.values(project.nodePrefabs ?? {}).some(({ sourceNode }) => referencesLocalGraph(sourceNode, removing)))
    return 'the node library';
  const calls = staticCalls(project);
  for (const id of Object.keys(project.graphs) as GraphId[]) {
    if (skip.has(id)) continue;
    if (
      project.graphs[id]!.nodes.some((node) => referencesLocalGraph(node, removing)) ||
      calls(id).some((target) => removing.has(target))
    )
      return 'graph ' + id;
  }
}

export function checkHelperGraphs(project: GraphBuilderAuthoringProject, root: GraphId, helpers: readonly GraphId[]) {
  const issues: { graphId: GraphId; ruleId: string; message: string }[] = [];
  if (!helpers.length) return issues;
  const calls = staticCalls(project);
  const pending = [root];
  const edges = new Map<GraphId, readonly GraphId[]>();
  while (pending.length) {
    const id = pending.pop()!;
    if (edges.has(id)) continue;
    const targets = calls(id);
    edges.set(id, targets);
    for (const child of targets) pending.push(child);
  }
  // Shared children and repeated calls are fine. Only cycles through a new
  // helper belong to this transaction. Ignore unrelated existing recursion.
  for (const graphId of helpers) {
    const graph = project.graphs[graphId]!;
    if (!graph.nodes.some((n) => !n.disabled && n.type !== 'comment' && n.type !== 'graphInput'))
      issues.push({ graphId, ruleId: 'empty-helper', message: 'Build the helper or discard it before review.' });
    if (!edges.has(graphId)) {
      issues.push({
        graphId,
        ruleId: 'unreachable-helper',
        message: 'Call this helper from the active workflow through an enabled local call, or discard it.',
      });
      continue;
    }
    const seen = new Set<GraphId>();
    const stack = [...(edges.get(graphId) ?? [])];
    while (stack.length) {
      const next = stack.pop()!;
      if (next === graphId) {
        issues.push({
          graphId,
          ruleId: 'recursive-helper',
          message: 'Remove the recursive call path through this helper.',
        });
        break;
      }
      if (seen.has(next)) continue;
      seen.add(next);
      for (const child of edges.get(next) ?? []) stack.push(child);
    }
  }
  return issues;
}

// Look only at new edges (including removing the guard on an existing edge).
// A return path can pass through untouched graphs. New helpers already have
// stricter reachability and recursion checks.
export function checkNewCallCycles(
  base: GraphBuilderAuthoringProject,
  project: GraphBuilderAuthoringProject,
  changed: readonly GraphId[],
  helpers: readonly GraphId[],
) {
  const before = staticCalls(base);
  const after = staticCalls(project);
  const issues: { graphId: GraphId; message: string; blocking: boolean }[] = [];
  const created = new Set(helpers);
  function returnPath(from: GraphId, to: GraphId, unconditional: boolean) {
    const parents = new Map<GraphId, GraphId | undefined>([[from, undefined]]);
    for (const id of parents.keys()) {
      if (id === to) {
        const path: GraphId[] = [];
        for (let cursor: GraphId | undefined = id; cursor !== undefined; cursor = parents.get(cursor))
          path.push(cursor);
        return path.reverse();
      }
      for (const next of after(id, unconditional)) {
        if (!parents.has(next) && !created.has(next)) parents.set(next, id);
      }
    }
  }
  for (const graphId of new Set(changed)) {
    if (created.has(graphId)) continue;
    const targets = new Set(after(graphId));
    if (!targets.size) continue;
    const previous = new Set(before(graphId));
    const direct = new Set(after(graphId, true));
    const previousDirect = new Set(before(graphId, true));
    for (const target of targets) {
      if (created.has(target)) continue;
      const unguarded = direct.has(target) && !previousDirect.has(target);
      if (previous.has(target) && !unguarded) continue;
      const definite = unguarded ? returnPath(target, graphId, true) : undefined;
      const path = definite ?? returnPath(target, graphId, false);
      if (!path) continue;
      const chain = [graphId, ...path].map((id) => project.graphs[id]?.metadata?.name || id).join(' → ');
      issues.push({
        graphId,
        blocking: !!definite,
        message: definite
          ? 'Remove or guard this unconditional recursive call path: ' + chain
          : 'Check that this recursive call path has a stopping condition: ' + chain,
      });
    }
  }
  return issues;
}
