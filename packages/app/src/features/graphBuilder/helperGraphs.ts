import type { GraphId } from '@valerypopoff/rivet2-core';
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

// Dynamic targets cannot prove a specific local invocation. In particular, a
// dynamic Call Graph can potentially target every graph, including its caller.
function staticCalls(project: GraphBuilderAuthoringProject) {
  const discovery = createGraphDependencyDiscovery(project);
  return (id: GraphId) => {
    const index = getGraphDependencyIndex(discovery, id);
    if (!index) return [];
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
