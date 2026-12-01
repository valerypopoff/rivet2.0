import type { WorkflowProjectItem, WorkflowSavedProjectReferences } from '../../studio-server-shared/workflow-types';
import { getWorkflowReferenceProjectId } from './workflowProjectPublicationStatus';

export type ConnectionProject = {
  id: string;
  name: string;
  project?: WorkflowProjectItem;
  member: boolean;
  relativePath?: string | null;
};
export type ProjectConnection = { from: string; to: string };
export type BundleProjectConnections = {
  nodes: ConnectionProject[];
  edges: ProjectConnection[];
  unverifiedProjects: { bundle: number; connected: number };
};

const compareProjects = (a: ConnectionProject, b: ConnectionProject) =>
  Number(b.member) - Number(a.member) || a.name.localeCompare(b.name) || a.id.localeCompare(b.id);

/** The overview owner has already bound these references to the current saved revisions. */
export function buildBundleProjectConnections(
  bundleId: string,
  projects: readonly WorkflowProjectItem[],
  references: ReadonlyMap<
    string,
    { complete: boolean; projects: readonly WorkflowSavedProjectReferences['projects'][number][] }
  >,
): BundleProjectConnections {
  const nodes = new Map<string, ConnectionProject>();
  for (const project of projects) {
    const id = getWorkflowReferenceProjectId(project);
    nodes.set(id, { id, name: project.name, project, member: project.bundleId === bundleId });
  }
  // Read references only from reachable catalog projects. Excluded consumers must
  // not supply edges or display hints, and missing targets cannot own a summary.
  const pending = [...nodes.values()].filter((node) => node.member).map((node) => node.id);
  const includedIds = new Set(pending);
  const edges = new Map<string, ProjectConnection>();
  for (let i = 0; i < pending.length; i++) {
    const id = pending[i]!;
    if (!nodes.get(id)?.project) continue;
    for (const target of references.get(id)?.projects ?? []) {
      if (target.projectId === id) continue;
      if (!nodes.has(target.projectId))
        nodes.set(target.projectId, {
          id: target.projectId,
          name: target.name && target.name !== target.projectId ? target.name : 'Unavailable project',
          member: false,
          relativePath: target.relativePath,
        });
      edges.set(JSON.stringify([id, target.projectId]), { from: id, to: target.projectId });
      if (!includedIds.has(target.projectId)) {
        includedIds.add(target.projectId);
        pending.push(target.projectId);
      }
    }
  }
  const included = pending.map((id) => nodes.get(id)!).sort(compareProjects);
  const unverifiedProjects = { bundle: 0, connected: 0 };
  for (const node of included) {
    if (node.project && references.get(node.id)?.complete) continue;
    if (node.member) unverifiedProjects.bundle++;
    else unverifiedProjects.connected++;
  }
  return {
    nodes: included,
    edges: [...edges.values()].sort((a, b) => a.from.localeCompare(b.from) || a.to.localeCompare(b.to)),
    unverifiedProjects,
  };
}
