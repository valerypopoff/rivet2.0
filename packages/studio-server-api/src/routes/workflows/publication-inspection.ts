import { deserializeDatasets, deserializeProject } from '@valerypopoff/rivet2-core/serialization';
import { validateUiGraphActionBindings } from '@valerypopoff/rivet2-core/project-references';
import type { GraphId } from '@valerypopoff/rivet2-node';
import { listEndpointGraphCalls } from './endpoint-release-graphs.js';
import { badRequest } from '../../utils/httpError.js';

export type PublicationProjectInspection = {
  datasetsValid: boolean;
  metadata: { id: string; mainGraphId?: GraphId; title: string };
  references: Array<{ id: string }>;
  graphs: Record<
    string,
    {
      metadata: { name: string };
      calls: Array<{
        node: { id: string; title: string };
        targetGraphId: GraphId;
        targetProjectId?: string;
        selector?: 'latest' | 'published' | 'project-reference';
      }>;
      callsAnyLocalGraph: boolean;
      error?: string;
    }
  >;
  apps: Record<string, { name: string; graphIds: GraphId[]; error?: string }>;
};

export function publicationEntryGraphs(
  project: PublicationProjectInspection,
  uiGraphIds?: readonly string[],
): GraphId[] {
  if (uiGraphIds)
    return uiGraphIds.flatMap((id) => {
      const app = Object.hasOwn(project.apps, id) ? project.apps[id] : undefined;
      if (!app) throw badRequest('The selected web app is missing.');
      if (app.error) throw badRequest(app.error);
      return app.graphIds;
    });
  if (!project.metadata.mainGraphId) throw badRequest('Select a main graph before publishing the endpoint.');
  return [project.metadata.mainGraphId];
}

/** Runs in the preparation worker. It never executes graph nodes or loads providers. */
export function inspectPublicationContents(
  contents: string,
  datasetsContents?: string | null,
): PublicationProjectInspection {
  let project;
  try {
    [project] = deserializeProject(contents, null, { logErrors: false });
  } catch {
    throw new Error('The project artifact could not be inspected.');
  }
  const result: PublicationProjectInspection = {
    datasetsValid: true,
    metadata: { id: project.metadata.id, mainGraphId: project.metadata.mainGraphId, title: project.metadata.title },
    references: (project.references ?? []).map((reference) => ({ id: reference.id })),
    graphs: Object.create(null),
    apps: Object.create(null),
  };
  if (datasetsContents !== undefined && datasetsContents !== null) {
    try {
      result.datasetsValid = Array.isArray(deserializeDatasets(datasetsContents));
    } catch {
      result.datasetsValid = false;
    }
  }
  if (Object.keys(project.graphs).length > 12_000) throw new Error('The project contains too many graphs to inspect.');
  for (const [id, graph] of Object.entries(project.graphs)) {
    const metadata = { name: graph.metadata?.name ?? id };
    try {
      const calls = listEndpointGraphCalls(project, id as GraphId);
      result.graphs[id] = {
        metadata,
        callsAnyLocalGraph: calls.callsAnyLocalGraph,
        calls: calls.calls.map((call) => ({ ...call, node: { id: call.node.id, title: call.node.title } })),
      };
    } catch (error) {
      result.graphs[id] = {
        metadata,
        calls: [],
        callsAnyLocalGraph: false,
        error: error instanceof Error ? error.message.slice(0, 1024) : 'The graph could not be inspected.',
      };
    }
  }
  for (const [id, app] of Object.entries(project.uiGraphs ?? {})) {
    const issues = validateUiGraphActionBindings(project, app);
    result.apps[id] = {
      name: app.name,
      graphIds: [
        ...new Set(
          app.components.flatMap((component) =>
            (component.type === 'button' || component.type === 'chat') && component.action.graphId
              ? [component.action.graphId]
              : [],
          ),
        ),
      ],
      ...(issues.length
        ? {
            error: issues
              .map((issue) => issue.message)
              .join(' ')
              .slice(0, 2048),
          }
        : {}),
    };
  }
  return result;
}
