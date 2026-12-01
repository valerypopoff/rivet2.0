import type {
  WorkflowProjectItem,
  WorkflowReferenceOverview,
  WorkflowReferenceRecoveryResponse,
  WorkflowReferenceRecoveryScope,
  WorkflowSavedProjectReferences,
} from '../../studio-server-shared/workflow-types';
import { getWorkflowReferenceProjectId } from './workflowProjectPublicationStatus';

export type CachedReferenceRecovery = { response: WorkflowReferenceRecoveryResponse; binding: string; expires: number };
export type ReferenceRecoveryCache = Map<string, CachedReferenceRecovery>;
export const referenceRecoveryScopeKey = (scope: WorkflowReferenceRecoveryScope) => JSON.stringify(scope);
export function hasMismatchedReferenceRevision(
  overview: WorkflowReferenceOverview,
  projects: readonly WorkflowProjectItem[],
  scope: WorkflowReferenceRecoveryScope,
) {
  const current = new Map(projects.map((p) => [getWorkflowReferenceProjectId(p), p.revisionId]));
  return (overview.savedProjects ?? []).some(
    (source) =>
      (scope.kind !== 'references' || source.projectId === scope.projectId) &&
      current.has(source.projectId) &&
      current.get(source.projectId) !== source.revisionId,
  );
}
/** Mutable publication selections, never names or the summary being repaired. */
export function referenceRecoveryBinding(
  overview: WorkflowReferenceOverview | null | undefined,
  projects: readonly WorkflowProjectItem[],
) {
  return JSON.stringify([
    projects.map((p) => [getWorkflowReferenceProjectId(p), p.revisionId, p.bundleId]).sort(),
    overview?.endpoints.map((p) => [p.projectId, p.rootRevisionId]).sort(),
    overview?.webApps?.map((p) => [p.projectId, p.uiGraphId, p.rootRevisionId]).sort(),
  ]);
}
export function currentRecoverySources(
  cached: CachedReferenceRecovery | undefined,
  binding: string,
  projects: readonly WorkflowProjectItem[],
) {
  if (!cached || cached.expires <= performance.now() || cached.response.status === 'changed') return [];
  const current = new Map(projects.map((p) => [getWorkflowReferenceProjectId(p), p.revisionId]));
  return cached.response.sources.filter((source) =>
    source.analysisVersion !== 1
      ? false
      : source.role === 'saved'
        ? current.get(source.projectId) === source.revisionId
        : cached.binding === binding && current.has(source.projectId),
  );
}

/** Failed/partial rechecks cannot erase facts already verified for this exact revision. */
export function mergeReferenceRecovery(
  response: WorkflowReferenceRecoveryResponse,
  previous: CachedReferenceRecovery | undefined,
  binding: string,
  projects: readonly WorkflowProjectItem[],
): CachedReferenceRecovery {
  let sources = response.sources;
  let retained = false;
  if (['partial', 'busy', 'cooldown', 'unavailable'].includes(response.status)) {
    const identity = (source: WorkflowReferenceRecoveryResponse['sources'][number]) =>
      JSON.stringify([source.projectId, source.revisionId, source.role, source.analysisVersion]);
    const merged = new Map(sources.map((source) => [identity(source), source]));
    const priorSources = currentRecoverySources(previous, binding, projects);
    for (const prior of priorSources) {
      const key = identity(prior);
      const incoming = merged.get(key);
      if (!incoming) {
        merged.set(key, prior);
        retained = true;
      } else if (!incoming.complete || incoming.truncated) {
        const targets = [...new Set([...incoming.targets, ...prior.targets])];
        if (targets.length > incoming.targets.length) {
          merged.set(key, { ...incoming, targets });
          retained = true;
        }
      }
    }
    if (retained)
      sources =
        previous && !response.sources.length && priorSources.length === previous.response.sources.length
          ? previous.response.sources
          : [...merged.values()];
  }
  const expires =
    performance.now() +
    (sources.some((source) => source.issues.some((issue) => issue.code === 'unreadable-artifact')) ? 5 : 10) * 60_000;
  return {
    response: { ...response, sources },
    binding,
    // Retaining an earlier observation must not renew its original lifetime.
    expires: retained ? Math.min(expires, previous!.expires) : expires,
  };
}
/** Overlay only for display. It never changes the authoritative context's coverage or contribution status. */
type SavedReferenceView = Omit<WorkflowSavedProjectReferences, 'projects'> & {
  projects: readonly WorkflowSavedProjectReferences['projects'][number][];
};
export function overlayRecoveredReferences(
  saved: ReadonlyMap<string, SavedReferenceView>,
  sources: WorkflowReferenceRecoveryResponse['sources'],
  projects: readonly WorkflowProjectItem[],
) {
  const result = new Map(saved);
  const byId = new Map(projects.map((p) => [getWorkflowReferenceProjectId(p), p]));
  for (const source of sources) {
    if (
      source.role !== 'saved' ||
      byId.get(source.projectId)?.revisionId !== source.revisionId ||
      saved.get(source.projectId)?.complete
    )
      continue;
    const targets = new Map((saved.get(source.projectId)?.projects ?? []).map((target) => [target.projectId, target]));
    for (const id of source.targets) {
      const target = byId.get(id);
      const known = targets.get(id);
      targets.set(id, {
        projectId: id,
        name: target?.name ?? known?.name ?? id,
        relativePath: target?.relativePath ?? known?.relativePath ?? null,
      });
    }
    result.set(source.projectId, {
      projectId: source.projectId,
      revisionId: source.revisionId,
      complete: false,
      projects: [...targets.values()],
    });
  }
  return result;
}
export function cacheReferenceRecovery(cache: ReferenceRecoveryCache, key: string, value: CachedReferenceRecovery) {
  cache.delete(key);
  cache.set(key, value);
  let bytes = 0;
  for (const [entryKey, entry] of cache) bytes += (entryKey.length + JSON.stringify(entry).length) * 2;
  while (cache.size > 32 || bytes > 4 * 1024 * 1024) {
    const first = cache.entries().next().value;
    if (!first) break;
    bytes -= (first[0].length + JSON.stringify(first[1]).length) * 2;
    cache.delete(first[0]);
  }
}
