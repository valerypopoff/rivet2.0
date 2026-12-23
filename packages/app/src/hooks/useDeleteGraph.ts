import { useStore } from 'jotai';
import { type GraphId, emptyNodeGraph } from '@valerypopoff/rivet2-core';
import { graphState } from '../state/graph.js';
import { projectState, savedGraphsState } from '../state/savedGraphs.js';
import { runningGraphsState } from '../state/dataFlow.js';
import { useStableCallback } from './useStableCallback.js';
import { clearRemovedGraphState } from '../state/clearRemovedGraphState.js';
import { getGraphIdsReferencingGraph, getUiGraphIdsReferencingGraph } from '../utils/graphReachability.js';

export type DeleteGraphsResult = {
  blockedGraphIds: GraphId[];
  deletedGraphIds: GraphId[];
  referencedGraphIds: GraphId[];
};

/**
 * Deletes project graphs as one local editor transition. Project content and
 * graph-scoped session state have different lifetimes, so the latter must not
 * retain references to a graph after the former no longer contains it.
 */
export function useDeleteGraphs() {
  const store = useStore();

  return useStableCallback((requestedGraphIds: readonly GraphId[]): DeleteGraphsResult => {
    const savedProject = store.get(projectState);
    const activeGraph = store.get(graphState);
    const activeId = activeGraph.metadata?.id;
    const project =
      activeId && savedProject.graphs[activeId]
        ? { ...savedProject, graphs: { ...savedProject.graphs, [activeId]: activeGraph } }
        : savedProject;
    const deletedGraphIds = [...new Set(requestedGraphIds.filter((graphId) => project.graphs[graphId] != null))];
    if (deletedGraphIds.length === 0) {
      return { blockedGraphIds: [], deletedGraphIds: [], referencedGraphIds: [] };
    }

    const deletedGraphIdSet = new Set(deletedGraphIds);
    const blockedGraphIds = [
      ...new Set(store.get(runningGraphsState).filter((graphId) => deletedGraphIdSet.has(graphId))),
    ];
    if (blockedGraphIds.length > 0) {
      return { blockedGraphIds, deletedGraphIds: [], referencedGraphIds: [] };
    }

    const referencedGraphIds = deletedGraphIds.filter((targetGraphId) => {
      const isReferencedByRetainedGraph = [
        ...getGraphIdsReferencingGraph(project, targetGraphId, {
          includeDelegateFunctionCallEdges: true,
          includeDynamicCallGraphEdges: false,
        }),
      ].some((referencingGraphId) => !deletedGraphIdSet.has(referencingGraphId));
      return isReferencedByRetainedGraph || getUiGraphIdsReferencingGraph(project, targetGraphId).size > 0;
    });
    if (referencedGraphIds.length > 0) {
      return { blockedGraphIds: [], deletedGraphIds: [], referencedGraphIds };
    }

    const currentGraphId = store.get(graphState).metadata?.id;
    const currentGraphWasDeleted = currentGraphId != null && deletedGraphIdSet.has(currentGraphId);

    store.set(savedGraphsState, (previousGraphs) =>
      previousGraphs.filter((graph) => {
        const graphId = graph.metadata?.id;
        return graphId == null || !deletedGraphIdSet.has(graphId);
      }),
    );

    const nextProject = store.get(projectState);
    clearRemovedGraphState(store.get, store.set, nextProject, deletedGraphIds, currentGraphWasDeleted);

    // Deleting another graph is a project edit; it must not discard the
    // active canvas or its unsaved edits. The deleted active graph has no
    // remaining canvas, so replace only that one with the normal placeholder.
    if (currentGraphWasDeleted) {
      store.set(graphState, emptyNodeGraph());
    }

    return { blockedGraphIds: [], deletedGraphIds, referencedGraphIds: [] };
  });
}
