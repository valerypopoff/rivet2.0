import {
  getGraphBoundary,
  type GraphBoundary,
  type ChartNode,
  type GraphId,
  type NodeGraph,
  type NodeId,
  type Project,
  type SubGraphNode,
} from '@valerypopoff/rivet2-core';
import { referencesLocalGraph } from '../../utils/templateProjectGraphIds.js';
import type { GraphBuilderAuthoringProject } from '../../domain/graphBuilder/index.js';
import {
  createGraphDependencyDiscovery,
  getGraphDependencyIndex,
  collectGraphDependencyEdges,
  type GraphDependencyCall,
  type GraphDependencyIndex,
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
function unconditionalCalls(index: GraphDependencyIndex) {
  const calls = new Set<NodeId>();
  const remaining = new Map<NodeId, number>();
  const ready = index.graph.nodes.filter((node) => !index.connectionsByInputNodeId.has(node.id));
  for (const node of ready) {
    if (node.disabled || node.isConditional || node.isSplitRun) continue;
    if (node.type === 'subGraph' || node.type === 'loopUntil' || node.type === 'callGraph') {
      calls.add(node.id);
      continue;
    }
    if (!['graphInput', 'number', 'boolean', 'text', 'compare', 'graphReference'].includes(node.type)) continue;
    for (const { inputNodeId } of index.connectionsByOutputNodeId.get(node.id) ?? []) {
      const count = remaining.get(inputNodeId) ?? index.connectionsByInputNodeId.get(inputNodeId)!.length;
      remaining.set(inputNodeId, count - 1);
      const next = index.nodesById.get(inputNodeId);
      if (count === 1 && next) ready.push(next);
    }
  }
  return calls;
}

export function requestedNodes(target: GraphDependencyIndex, outputs: ReadonlySet<string>) {
  const nodes = new Set(
    target.graph.nodes
      .filter((n) => n.type === 'graphOutput' && outputs.has((n.data as { id: string }).id))
      .map((n) => n.id),
  );
  for (const id of nodes) {
    for (const wire of target.connectionsByInputNodeId.get(id) ?? []) {
      if (!target.nodesById.get(wire.outputNodeId)?.disabled) nodes.add(wire.outputNodeId);
    }
  }
  return nodes;
}

export type GraphCall = {
  graphId: GraphId;
  node: ChartNode;
  kind: GraphDependencyCall['kind'];
  target?: GraphId;
  state: 'active' | 'disabled' | 'skipped';
  requestedOutputs?: Set<string>;
};

// One discovery per snapshot and preview. No caller or cycle results survive a
// new draft. Dynamic edges list every possible graph, never a proven target.
export function discoverGraphCalls(project: GraphBuilderAuthoringProject) {
  const discovery = createGraphDependencyDiscovery(project);
  const index = (id: GraphId) => getGraphDependencyIndex(discovery, id)!;
  const boundaries = new WeakMap<NodeGraph, GraphBoundary>();
  const boundary = (id: GraphId): GraphBoundary => getGraphBoundary(project as Project, id, boundaries)!;
  const byCaller = new Map<GraphId, GraphCall[]>();
  function calls(id: GraphId) {
    const cached = byCaller.get(id);
    if (cached) return cached;
    const caller = index(id);
    const result: GraphCall[] = [];
    for (const { graphId, nodeId, kind, targets } of collectGraphDependencyEdges({
      index: caller,
      includeDisabled: true,
    })) {
      const node = caller.nodesById.get(nodeId)!;
      const target = kind === 'direct-static' || kind === 'static-via-callgraph' ? targets[0] : undefined;
      const call: GraphCall = { graphId, node, kind, target, state: node.disabled ? 'disabled' : 'active' };
      if (target && !node.disabled && node.type === 'subGraph') {
        const { skipUnusedOutputs, useAsGraphPartialOutput, useErrorOutput } = (node as SubGraphNode).data;
        if (skipUnusedOutputs && !useAsGraphPartialOutput) {
          const outputs = new Set(
            (caller.connectionsByOutputNodeId.get(nodeId) ?? [])
              .filter((w) => !caller.nodesById.get(w.inputNodeId)?.disabled)
              .map((w) => String(w.outputId)),
          );
          if (!useErrorOutput || !outputs.has('error')) {
            call.requestedOutputs = new Set(
              boundary(target)
                .outputs.filter((o) => outputs.has(o.portId))
                .map((o) => o.id),
            );
            if (!call.requestedOutputs.size) call.state = 'skipped';
          }
        }
      }
      result.push(call);
    }
    byCaller.set(id, result);
    return result;
  }
  function active(id: GraphId, unconditional = false) {
    // Requested outputs can prune a return path inside the target, so this
    // edge alone cannot prove an unconditional cycle.
    const ready = unconditional ? unconditionalCalls(index(id)) : undefined;
    return calls(id).filter(
      (call): call is GraphCall & { target: GraphId } =>
        !!call.target && call.state === 'active' && (!ready || (!call.requestedOutputs && ready.has(call.node.id))),
    );
  }
  const targets = (id: GraphId, unconditional = false) => active(id, unconditional).map((call) => call.target);
  return { project, ids: discovery.allGraphIds, index, boundary, calls, active, targets };
}
export type ProjectCalls = ReturnType<typeof discoverGraphCalls>;

/** Check retained callers before an entire batch disappears, including disabled local links. */
export function findHelperReference(
  project: GraphBuilderAuthoringProject,
  removing: ReadonlySet<GraphId>,
  skip: ReadonlySet<GraphId> = removing,
) {
  if (Object.values(project.nodePrefabs ?? {}).some(({ sourceNode }) => referencesLocalGraph(sourceNode, removing)))
    return 'the node library';
  const calls = discoverGraphCalls(project).targets;
  for (const id of Object.keys(project.graphs) as GraphId[]) {
    if (skip.has(id)) continue;
    if (
      project.graphs[id]!.nodes.some((node) => referencesLocalGraph(node, removing)) ||
      calls(id).some((target) => removing.has(target))
    )
      return 'graph ' + id;
  }
}

export function checkHelperGraphs(
  { project, targets: calls }: ProjectCalls,
  root: GraphId,
  helpers: readonly GraphId[],
) {
  const issues: { graphId: GraphId; ruleId: string; message: string }[] = [];
  if (!helpers.length) return issues;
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
  before: ProjectCalls,
  after: ProjectCalls,
  changed: readonly GraphId[],
  helpers: readonly GraphId[],
) {
  const { project } = after;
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
      for (const next of after.targets(id, unconditional)) {
        if (!parents.has(next) && !created.has(next)) parents.set(next, id);
      }
    }
  }
  for (const graphId of new Set(changed)) {
    if (created.has(graphId)) continue;
    const targets = after.active(graphId);
    if (!targets.length) continue;
    const previous = before.active(graphId);
    const direct = new Set(after.active(graphId, true));
    const previousDirect = new Set(before.active(graphId, true));
    for (const call of targets) {
      const { target } = call;
      if (created.has(target)) continue;
      const old = previous.find(
        (c) => c.node.id === call.node.id && c.target === target && c.node.type === call.node.type,
      );
      const unguarded = direct.has(call) && (!old || !previousDirect.has(old));
      if (old && !unguarded) continue;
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
