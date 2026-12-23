import type { GraphId, NodeGraph } from '@valerypopoff/rivet2-core';
import { checkEditingRewrite } from './editingChecks.js';
import { groupBy, isEqual } from 'lodash-es';
import { canonicalGraphBuilderAuthoringStringify } from '../graphBuilderDomain.js';
import type { GraphBuilderEvaluationExpectation } from './contracts.js';
import type { GraphBuilderSyntheticProject } from './syntheticProjects.js';

type Snapshot = Pick<GraphBuilderSyntheticProject, 'activeGraphId' | 'project' | 'referencedProjects' | 'hostState'>;
type Changes = NonNullable<GraphBuilderEvaluationExpectation['changes']>;

export function captureEvaluationProject({ activeGraphId, project, referencedProjects, hostState }: Snapshot): string {
  return canonicalGraphBuilderAuthoringStringify({ activeGraphId, project, referencedProjects, hostState });
}

// Core can run a disconnected call. A visit alone doesn't prove the requested
// helper participates in the answer, so trace results back from the outputs.
function callsAreWired(graph: NodeGraph, graphs: Snapshot['project']['graphs']) {
  const incoming = groupBy(graph.connections, (wire) => wire.inputNodeId);
  const needed = new Set(graph.nodes.filter((node) => node.type === 'graphOutput').map((node) => node.id));
  for (const id of needed) {
    for (const wire of incoming[id] ?? []) needed.add(wire.outputNodeId);
  }
  return graph.nodes.every((node) => {
    if (node.type !== 'subGraph') return true;
    const { graphId } = node.data as { graphId: GraphId };
    if (!Object.hasOwn(graphs, graphId) || !needed.has(node.id)) return false;
    const target = graphs[graphId]!;
    // These fixtures require every declared argument, including values
    // that could otherwise silently fall back to the Graph Input default.
    const required = target.nodes.filter((n) => n.type === 'graphInput').map((n) => (n.data as { id: string }).id);
    const supplied = (incoming[node.id] ?? []).map((wire) => wire.inputId);
    return isEqual(supplied.sort(), required.sort());
  });
}

// A generated ID must resolve to exactly one requested role. Preserve repeated
// calls (including two calls to the same helper) when comparing topology.
function matchesTree(candidate: Snapshot, added: GraphId[], tree: NonNullable<Changes['workflowTree']>) {
  const roles = new Map<string, GraphId>([['Main', candidate.activeGraphId]]);
  for (const id of added) {
    const graph = candidate.project.graphs[id]!;
    const name = graph.metadata?.name;
    if (!name || roles.has(name) || !Object.hasOwn(tree, name) || graph.metadata?.id !== id) return false;
    roles.set(name, id);
  }
  if (roles.size !== Object.keys(tree).length) return false;
  function ports(graph: NodeGraph, type: string) {
    return graph.nodes
      .filter((n) => n.type === type)
      .map((n) => {
        const { id, dataType } = n.data as { id: string; dataType: string };
        return [id, dataType];
      })
      .sort();
  }
  for (const [name, id] of roles) {
    const graph = candidate.project.graphs[id];
    const role = tree[name]!;
    if (
      !graph ||
      !graph.connections.length ||
      graph.nodes.some((node) => node.disabled) ||
      !callsAreWired(graph, candidate.project.graphs) ||
      !isEqual(ports(graph, 'graphInput'), Object.entries(role.inputs).sort()) ||
      !isEqual(ports(graph, 'graphOutput'), Object.entries(role.outputs).sort())
    )
      return false;
    const calls = graph.nodes
      .filter((n) => n.type === 'subGraph')
      .map((n) => {
        const data = n.data as { targetProjectId?: string; graphId: GraphId };
        return data.targetProjectId ? undefined : data.graphId;
      });
    if (!isEqual(calls.sort(), role.calls.map((target) => roles.get(target)).sort())) return false;
  }
  return true;
}

// Summarize the differences left after matching the requested edit. A failed
// rewrite may leave part of the requested structure unmatched. These are
// review hints, never a substitute for the full preservation comparison.
function unmatchedParts(before: Snapshot, after: Snapshot) {
  const parts = new Set<string>();
  const graphs = after.project.graphs;
  if (!isEqual(Object.keys(before.project.graphs), Object.keys(graphs))) parts.add('unmatched-graphs');
  for (const id of Object.keys(before.project.graphs) as GraphId[]) {
    const base = before.project.graphs[id]!;
    const graph = graphs[id];
    if (!graph) continue;
    if (!isEqual(base.connections, graph.connections)) parts.add('unmatched-wires');
    const nodes = new Map(graph.nodes.map((node) => [node.id, node]));
    if (base.nodes.length !== graph.nodes.length || base.nodes.some((node, i) => node.id !== graph.nodes[i]?.id))
      parts.add('unmatched-nodes');
    for (const node of base.nodes) {
      const edited = nodes.get(node.id);
      if (!edited || isEqual(node, edited)) continue;
      if (!isEqual(node.data, edited.data)) parts.add('unmatched-node-settings');
      if (!isEqual(node.visualData, edited.visualData)) parts.add('unmatched-node-layout');
      if (!isEqual({ ...node, data: edited.data, visualData: edited.visualData }, edited))
        parts.add('unmatched-node-properties');
    }
  }
  return [...parts];
}

// Compare the full project, including fields omitted by the UI delta and
// structural normalizer. Never pass the baseline to the adapter.
export function checkProjectChanges(before: string, after: string, changes: Changes | undefined) {
  if (!changes || before === after) {
    return { projectPreserved: before === after, changesMatched: !changes && before === after };
  }

  const base: Snapshot = JSON.parse(before);
  const candidate: Snapshot = JSON.parse(after);
  let changesMatched = changes.rewrite ? checkEditingRewrite(base.project, candidate.project, changes.rewrite) : true;
  if (changes.workflowTree) {
    const added = (Object.keys(candidate.project.graphs) as GraphId[]).filter(
      (id) => !Object.hasOwn(base.project.graphs, id),
    );
    changesMatched = matchesTree(candidate, added, changes.workflowTree);
    // Only the exact declared additions are allowed through the preservation gate.
    const names = new Set(Object.keys(changes.workflowTree).filter((name) => name !== 'Main'));
    for (const id of added) {
      const name = candidate.project.graphs[id]!.metadata?.name;
      if (name && names.delete(name)) delete candidate.project.graphs[id];
    }
  }
  for (const update of changes.updates ?? []) {
    const graphId = (update.graphId ?? base.activeGraphId) as GraphId;
    const graph = base.project.graphs[graphId];
    const original = graph?.nodes.find((node) => node.id === update.nodeId);
    const edited = candidate.project.graphs[graphId]?.nodes.find((node) => node.id === update.nodeId);
    if (!original || !graph) throw new Error(`Unknown fixture node "${update.nodeId}".`);
    if (!edited) return { projectPreserved: false, changesMatched: false, unmatched: ['unmatched-nodes'] };

    // Compare requested fields separately. A wrong value is a task failure,
    // while changing anything outside the request is a preservation failure.
    for (const key of ['title', 'isConditional', 'isSplitRun', 'isSplitSequential'] as const) {
      if (update[key] === undefined) continue;
      if ((edited[key] ?? false) !== update[key]) changesMatched = false;
      Object.assign(original, { [key]: edited[key] });
    }
    for (const [key, value] of Object.entries(update.data ?? {})) {
      const actual = (edited.data as Record<string, unknown>)?.[key];
      if (actual !== value) changesMatched = false;
      (original.data as Record<string, unknown>)[key] = actual;
    }

    if (update.disconnectInput) {
      const index = graph.connections.findIndex(
        (wire) => wire.inputNodeId === update.nodeId && wire.inputId === update.disconnectInput,
      );
      if (index < 0) throw new Error(`Unknown fixture input "${update.disconnectInput}".`);
      if (candidate.project.graphs[graphId]!.connections.some((wire) => isEqual(wire, graph.connections[index]))) {
        changesMatched = false;
      } else {
        graph.connections.splice(index, 1);
      }
    }
  }

  const active = candidate.project.graphs[base.activeGraphId];
  const seed = base.project.graphs[base.activeGraphId]!;
  if (active && changes.additions) {
    if (changes.additions !== 'connections') {
      const originalIds = new Set(seed.nodes.map((node) => node.id));
      active.nodes = active.nodes.filter((node) => originalIds.has(node.id));
    }
    if (changes.additions !== 'nodes') {
      active.connections = active.connections.filter((wire) => seed.connections.some((prior) => isEqual(prior, wire)));
    }
  }
  const projectPreserved = captureEvaluationProject(base) === captureEvaluationProject(candidate);
  return { projectPreserved, changesMatched, ...(!projectPreserved && { unmatched: unmatchedParts(base, candidate) }) };
}
