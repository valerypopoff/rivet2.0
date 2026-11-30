import {
  inspectProjectNodePrefabReferences,
  nodePrefabIssueKey,
  type ProjectNodePrefabIssue,
} from '@valerypopoff/rivet2-core/project-references';
import type { Project } from '@valerypopoff/rivet2-node';

/** Save-only policy. Loading, export and execution deliberately do not call this. */
export function getNodeLibrarySaveError(candidate: Project, readBaseline?: () => Project): string | undefined {
  const issues = inspectProjectNodePrefabReferences(candidate);
  if (!issues.length) return undefined;
  const allowed = new Map<string, number>();
  if (readBaseline) {
    for (const issue of inspectProjectNodePrefabReferences(readBaseline())) {
      const key = nodePrefabIssueKey(issue);
      allowed.set(key, (allowed.get(key) ?? 0) + 1);
    }
  }
  const introduced: ProjectNodePrefabIssue[] = [];
  for (const issue of issues) {
    const key = nodePrefabIssueKey(issue);
    const count = allowed.get(key) ?? 0;
    if (count) allowed.set(key, count - 1);
    else introduced.push(issue);
  }
  if (!introduced.length) return undefined;
  const details = introduced.slice(0, 8).map((issue) => {
    const graph = candidate.graphs[issue.graphId as keyof typeof candidate.graphs];
    const node = graph?.nodes.find((item) => item.id === issue.nodeId);
    return `${String(graph?.metadata?.name ?? issue.graphId).slice(0, 100)} / ${String(node?.title || issue.nodeId).slice(0, 100)} (${issue.nodeId.slice(0, 80)}, ${issue.location.slice(0, 100)}): ${issue.code}, ${String(issue.prefabId ?? 'no definition selected').slice(0, 100)}`;
  });
  return `Could not save project: ${introduced.length} new unresolved library reference(s). Repair the library links before saving. ${details.join('; ')}${introduced.length > details.length ? '; additional locations omitted' : ''}`;
}
