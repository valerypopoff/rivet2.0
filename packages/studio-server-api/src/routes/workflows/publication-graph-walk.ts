import type { GraphId } from '@valerypopoff/rivet2-node';
import { badRequest, conflict } from '../../utils/httpError.js';
import type { PublicationProjectInspection } from './publication-inspection.js';
import { MAX_BINDINGS, type EndpointReleaseReference } from './managed/endpoint-release-manifest.js';

/** Shared execution-aware closure. Adapters own immutable reads, version selection and access policy. */
export async function walkPublicationGraphs(options: {
  rootArtifactId: string;
  entryGraphIds: GraphId[];
  signal: AbortSignal;
  project(artifactId: string): PublicationProjectInspection;
  reference(sourceArtifactId: string, projectId: string): Promise<string>;
  target(sourceArtifactId: string, projectId: string, selector: 'latest' | 'published'): Promise<string>;
}) {
  const references: EndpointReleaseReference[] = [];
  const add = (edge: EndpointReleaseReference) => {
    if (references.length >= MAX_BINDINGS) throw badRequest('The publication has too many graph references.');
    references.push(edge);
  };
  const legacyLoaders = new Map<string, Map<string, string>>();
  const loadDeclaredReferences = async (ownerId: string) => {
    const cached = legacyLoaders.get(ownerId);
    if (cached) return cached;
    const loaded = new Map<string, string>([[options.project(ownerId).metadata.id, ownerId]]);
    const pending = [ownerId];
    while (pending.length) {
      const sourceArtifactId = pending.pop()!;
      for (const reference of options.project(sourceArtifactId).references) {
        options.signal.throwIfAborted();
        let id = loaded.get(reference.id);
        if (!id) {
          id = await options.reference(sourceArtifactId, reference.id);
          loaded.set(reference.id, id);
          pending.push(id);
        }
        if (id !== ownerId)
          add({
            sourceArtifactId,
            sourceGraphId: '',
            nodeId: '',
            targetArtifactId: id,
            targetGraphId: '',
            selector: 'project-reference',
          });
      }
    }
    legacyLoaders.set(ownerId, loaded);
    return loaded;
  };
  const visited = new Set<string>(),
    active = new Set<string>(),
    dynamic = new Set<string>();
  const visit = async (artifactId: string, graphId: GraphId, depth: number, crossProject: boolean) => {
    options.signal.throwIfAborted();
    if (depth > 64) throw badRequest('The publication graph dependency depth exceeds 64.');
    const key = JSON.stringify([artifactId, graphId]);
    if (active.has(key) && crossProject) throw badRequest(`A project dependency cycle reaches graph ${graphId}.`);
    if (visited.has(key)) return;
    if (visited.size >= 12_000) throw badRequest('The publication references too many graphs.');
    visited.add(key);
    active.add(key);
    const owner = options.project(artifactId);
    const legacy = await loadDeclaredReferences(artifactId);
    const graph = Object.hasOwn(owner.graphs, graphId) ? owner.graphs[graphId] : undefined;
    if (!graph) throw badRequest(`Graph ${graphId} is missing from ${owner.metadata.title}.`);
    if (graph.error) throw badRequest(graph.error);
    if (graph.callsAnyLocalGraph) dynamic.add(artifactId);
    for (const call of graph.calls) {
      if (!call.targetProjectId) {
        await visit(artifactId, call.targetGraphId, depth + 1, false);
        continue;
      }
      let child: string;
      try {
        if (call.selector === 'project-reference') {
          const declared = legacy.get(call.targetProjectId);
          if (!declared || declared === artifactId)
            throw badRequest('This target is absent from the project reference list.');
          child = declared;
        } else child = await options.target(artifactId, call.targetProjectId, call.selector!);
        if (!Object.hasOwn(options.project(child).graphs, call.targetGraphId))
          throw badRequest(`Graph ${call.targetGraphId} is absent from ${options.project(child).metadata.title}.`);
      } catch (error) {
        if (!(error instanceof Error) || !('status' in error) || Number(error.status) >= 500) throw error;
        throw conflict(`${owner.metadata.title} / ${graph.metadata.name} / ${call.node.title}: ${error.message}`);
      }
      add({
        sourceArtifactId: artifactId,
        sourceGraphId: graphId,
        nodeId: call.node.id,
        targetArtifactId: child,
        targetGraphId: call.targetGraphId,
        selector: call.selector!,
      });
      await visit(child, call.targetGraphId, depth + 1, true);
    }
    active.delete(key);
  };
  for (const graph of new Set(options.entryGraphIds)) await visit(options.rootArtifactId, graph, 0, false);
  for (const artifactId of dynamic)
    for (const graph of Object.keys(options.project(artifactId).graphs) as GraphId[])
      await visit(artifactId, graph, 0, false);
  return references;
}
