import { useAtomValue } from 'jotai';
import { useEffect, useMemo, useState } from 'react';
import type { GraphId, NodeGraph } from '@valerypopoff/rivet2-core';
import { useSubgraphProjectCatalog } from '../providers/ProvidersContext.js';
import { loadedProjectState, projectState, projectsState } from '../state/savedGraphs.js';
import { isRecordingProjectState } from '../state/execution.js';
import { isComparisonInspectionProject, isPublishedHistoryInspection } from '../utils/projectComparisonDocument.js';
import { collectSubgraphSearchTargets, loadSubgraphSearchTargets } from './subgraphSearch.js';

export function useSubgraphSearch(graphs: Record<GraphId, NodeGraph>, enabled: boolean) {
  const projectId = useAtomValue(projectState).metadata.id;
  const loadedProject = useAtomValue(loadedProjectState);
  const membership = useAtomValue(projectsState).openedProjects[projectId]?.hostedBundleKey;
  const recording = useAtomValue(isRecordingProjectState);
  const catalog = useSubgraphProjectCatalog();
  const historical = isPublishedHistoryInspection(projectId);
  const remote = !!catalog && enabled && !recording && !isComparisonInspectionProject(projectId);
  // Query edits and unrelated node edits must not repeat project reads.
  const targetsKey = useMemo(
    () => JSON.stringify(remote ? collectSubgraphSearchTargets(graphs, projectId, historical) : []),
    [remote, graphs, projectId, historical],
  );
  const scope = useMemo(
    () => ({
      targets: JSON.parse(targetsKey) as ReturnType<typeof collectSubgraphSearchTargets>,
      loadedProject,
      membership,
      catalog,
    }),
    [targetsKey, loadedProject, membership, catalog],
  );
  const [result, setResult] = useState<{
    scope: typeof scope;
    value: Awaited<ReturnType<typeof loadSubgraphSearchTargets>>;
  }>();

  useEffect(() => {
    if (!catalog || scope.targets.length === 0) {
      setResult(undefined);
      return;
    }
    const controller = new AbortController();
    void loadSubgraphSearchTargets(scope.targets, catalog, controller.signal).then(
      (value) => {
        if (!controller.signal.aborted) setResult({ scope, value });
      },
      () => {
        /* Closing or replacing the search retires this result. */
      },
    );
    return () => controller.abort();
  }, [catalog, scope]);

  const current = result?.scope === scope ? result.value : undefined;
  return {
    historical,
    remote,
    projects: current?.projects,
    status:
      remote && scope.targets.length > 0
        ? !current
          ? ('loading' as const)
          : current.unavailable
            ? ('unavailable' as const)
            : undefined
        : undefined,
  };
}
