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
  unverifiedProjects: { bundle: number; connected: number; elsewhere: number };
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
  const edges = new Map<string, ProjectConnection>();
  const adjacent = new Map<string, Set<string>>();
  for (const project of projects) {
    const id = getWorkflowReferenceProjectId(project);
    const saved = references.get(id);
    for (const target of saved?.projects ?? []) {
      if (target.projectId === id) continue;
      if (!nodes.has(target.projectId))
        nodes.set(target.projectId, {
          id: target.projectId,
          name: target.name && target.name !== target.projectId ? target.name : 'Unavailable project',
          member: false,
          relativePath: target.relativePath,
        });
      edges.set(JSON.stringify([id, target.projectId]), { from: id, to: target.projectId });
      for (const [from, to] of [
        [id, target.projectId],
        [target.projectId, id],
      ] as const) {
        const neighbors = adjacent.get(from) ?? new Set<string>();
        neighbors.add(to);
        adjacent.set(from, neighbors);
      }
    }
  }
  // Reachability selects projects only. Arrows above remain the declared direct references;
  // never add transitive arrows or remove a direct edge because another path also exists.
  const pending = [...nodes.values()].filter((node) => node.member).map((node) => node.id);
  const connected = new Set(pending);
  for (let i = 0; i < pending.length; i++) {
    for (const id of adjacent.get(pending[i]!) ?? []) {
      if (!connected.has(id)) {
        connected.add(id);
        pending.push(id);
      }
    }
  }
  const included = [...nodes.values()].filter((node) => connected.has(node.id)).sort(compareProjects);
  const unverifiedProjects = { bundle: 0, connected: 0, elsewhere: 0 };
  if (included.length) {
    for (const node of nodes.values()) {
      if (node.project && references.get(node.id)?.complete) continue;
      if (connected.has(node.id)) {
        if (node.member) unverifiedProjects.bundle++;
        else unverifiedProjects.connected++;
      } else if (node.project) {
        // These sources may contain incoming connections that are not known yet.
        unverifiedProjects.elsewhere++;
      }
    }
  }
  return {
    nodes: included,
    edges: [...edges.values()]
      .filter((edge) => connected.has(edge.from) && connected.has(edge.to))
      .sort((a, b) => a.from.localeCompare(b.from) || a.to.localeCompare(b.to)),
    unverifiedProjects,
  };
}
