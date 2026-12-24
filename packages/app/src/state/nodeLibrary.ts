import { atom } from 'jotai';
import type { GraphId, NodeRegistration, ProjectId } from '@valerypopoff/rivet2-core';
import { graphState, isGraphContentReadOnlyState } from './graph.js';
import { projectState, referencedProjectsState } from './savedGraphs.js';
import { nodeEditorSessionRevisionState } from './graphBuilder.js';
import { projectWorkspaceTargetsState } from './workspaceTarget.js';
import {
  recoverableNodeConnectionsStatePerGraph,
  setRecoverableNodeConnectionsForGraph,
} from './recoverableNodeConnections.js';
import { reconcileNodePrefabInstanceConnectionsInGraph } from '../domain/nodeLibrary/nodePrefabConnectionRecovery.js';
import {
  prepareNodeLibraryOperation,
  type NodeLibraryOperation,
  type NodeLibraryOperationResult,
} from '../domain/nodeLibrary/nodeLibraryOperations.js';

export type NodeLibraryMutationResult =
  | NodeLibraryOperationResult
  | {
      type: 'delete-failed';
      blockedUsageLabels: string[];
      error: unknown;
    };

/** One live, owner-checked transaction for sources and the graphs that link to them. */
export const applyNodeLibraryOperationState = atom(
  null,
  (
    get,
    set,
    input: {
      projectId: ProjectId;
      revision: number;
      registry: NodeRegistration<any, any>;
      operation: NodeLibraryOperation;
    },
  ): NodeLibraryMutationResult => {
    const project = get(projectState);
    if (
      project.metadata.id !== input.projectId ||
      get(nodeEditorSessionRevisionState) !== input.revision ||
      get(projectWorkspaceTargetsState)[input.projectId]?.type !== 'nodeLibrary' ||
      get(isGraphContentReadOnlyState)
    )
      return { type: 'ignored' };

    const liveGraph = get(graphState);
    const prepared = prepareNodeLibraryOperation(project, liveGraph, input.operation);
    const baseProject = prepared.project;
    if (!baseProject) return prepared.result;
    const referencedProjects = get(referencedProjectsState);
    const liveGraphId = liveGraph.metadata?.id;
    let recoverable = get(recoverableNodeConnectionsStatePerGraph);
    const graphs = { ...baseProject.graphs };
    const reconcile = (graph: typeof liveGraph, graphId: GraphId | undefined) => {
      const result = reconcileNodePrefabInstanceConnectionsInGraph({
        graph,
        project: baseProject,
        projectNodeRegistry: input.registry,
        recoverableConnections: graphId ? recoverable[graphId] ?? {} : {},
        referencedProjects,
      });
      recoverable = setRecoverableNodeConnectionsForGraph(recoverable, graphId, result.recoverableConnections);
      return result.graph;
    };
    let nextLiveGraph: typeof liveGraph;
    try {
      for (const [graphId, graph] of Object.entries(graphs)) {
        // The active graph is the live overlay, not the older project snapshot.
        if (graphId !== liveGraphId)
          graphs[graphId as GraphId] = reconcile(graph, (graph.metadata?.id ?? graphId) as GraphId);
      }
      nextLiveGraph = reconcile(liveGraph, liveGraphId);
    } catch (error) {
      // Preserve blocked-use feedback even if another selected source cannot be deleted.
      if (prepared.result.type === 'deleted')
        return { type: 'delete-failed', blockedUsageLabels: prepared.result.blockedUsageLabels, error };
      throw error;
    }
    if (liveGraphId && liveGraphId in graphs) graphs[liveGraphId] = nextLiveGraph;
    set(projectState, { ...baseProject, graphs });
    set(graphState, nextLiveGraph);
    set(recoverableNodeConnectionsStatePerGraph, recoverable);
    return prepared.result;
  },
);
