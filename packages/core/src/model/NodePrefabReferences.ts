import type { ChartNode } from './NodeBase.js';
import type { Project } from './Project.js';
import {
  getNodePrefabInstancePrefabId,
  inspectNodePrefabInstance,
  isNodePrefabInstanceNode,
  type NodePrefabIntegrityIssue,
} from './NodePrefabResolver.js';

export type NodePrefabSelection = { node: ChartNode; location: string; selectionKey: string };
export type ProjectNodePrefabIssue = NodePrefabIntegrityIssue & {
  graphId: string;
  location: string;
  selectionKey: string;
};

/** Stored authoring selections, including inactive variants. Never evaluates a node. */
export function listNodePrefabSelections(node: ChartNode): NodePrefabSelection[] {
  if (!isNodePrefabInstanceNode(node)) return [];
  const selections: NodePrefabSelection[] = [{ node, location: 'current', selectionKey: 'current' }];
  const variants = node.variants;
  if (variants == null) return selections;
  if (!Array.isArray(variants))
    return [
      ...selections,
      { node: { ...node, data: undefined }, location: 'invalid-variants', selectionKey: 'invalid-variants' },
    ];
  const counts = new Map<string, number>();
  for (const variant of variants) {
    if (typeof variant?.id === 'string' && variant.id) counts.set(variant.id, (counts.get(variant.id) ?? 0) + 1);
  }
  const occurrences = new Map<string, number>();
  for (const variant of variants) {
    const id = typeof variant?.id === 'string' && variant.id ? variant.id : null;
    const occurrence = occurrences.get(id ?? '') ?? 0;
    occurrences.set(id ?? '', occurrence + 1);
    const location = JSON.stringify(id && counts.get(id) === 1 ? ['variant', id] : ['variant', id, occurrence]);
    // Occurrences distinguish diagnostic locations, but removal/reordering must not
    // turn an existing damaged variant into new damage. Callers compare issue counts.
    selections.push({
      node: { ...node, data: variant?.data, variants: undefined },
      location,
      selectionKey: JSON.stringify(['variant', id]),
    });
  }
  return selections;
}

export function inspectProjectNodePrefabReferences(project: Project): ProjectNodePrefabIssue[] {
  const issues: ProjectNodePrefabIssue[] = [];
  for (const [graphId, graph] of Object.entries(project.graphs)) {
    for (const node of graph.nodes) {
      for (const selection of listNodePrefabSelections(node)) {
        const issue = inspectNodePrefabInstance(project, selection.node);
        if (issue)
          issues.push({ ...issue, graphId, location: selection.location, selectionKey: selection.selectionKey });
      }
    }
  }
  return issues;
}

export function nodePrefabIssueKey(
  issue: NodePrefabIntegrityIssue & { selectionKey: string; graphId?: string },
): string {
  return JSON.stringify([issue.graphId ?? null, issue.nodeId, issue.selectionKey, issue.prefabId ?? null, issue.code]);
}

export function getNodePrefabSelectionIds(node: ChartNode): string[] {
  return [
    ...new Set(
      listNodePrefabSelections(node)
        .map(({ node: selection }) => getNodePrefabInstancePrefabId(selection))
        .filter((id): id is NonNullable<typeof id> => !!id),
    ),
  ];
}
