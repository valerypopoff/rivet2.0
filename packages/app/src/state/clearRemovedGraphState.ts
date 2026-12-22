import {
  clearHistoryEntriesForGraph,
  commandHistoryStackStatePerGraph,
  redoStackStatePerGraph,
} from '../commands/Command.js';
import type { Getter, Setter } from 'jotai/vanilla';
import type { GraphId, Project } from '@valerypopoff/rivet2-core';
import { frozenNodeOutputsState } from './dataFlow.js';
import { removeFrozenNodeOutputsForGraphs } from '../utils/frozenNodeOutputs.js';
import {
  graphNavigationStackState,
  lastCanvasPositionByGraphState,
  removeCanvasPositionsForGraphs,
} from './graphBuilder.js';
import {
  clearRecoverableNodeConnectionsForGraphs,
  recoverableNodeConnectionsStatePerGraph,
} from './recoverableNodeConnections.js';
import { projectEditorStateByProjectIdState } from './projectEditor.js';
import {
  sanitizeNavigationStackForProject,
  sanitizeProjectEditorStateForProject,
} from '../utils/projectEditorState.js';
import { clearProjectWorkspaceTargetState, projectWorkspaceTargetsState } from './workspaceTarget.js';
import { isProjectWorkspaceTargetValid } from '../domain/workspace/projectWorkspaceTarget.js';

/** Remove editor references to graphs removed by deletion or a history transition. */
export function clearRemovedGraphState(
  get: Getter,
  set: Setter,
  nextProject: Project,
  deletedGraphIds: GraphId[],
  currentGraphWasDeleted = false,
) {
  for (const history of [commandHistoryStackStatePerGraph, redoStackStatePerGraph]) {
    set(history, (entries) =>
      deletedGraphIds.reduce((current, id) => clearHistoryEntriesForGraph(current, id), entries),
    );
  }
  set(frozenNodeOutputsState, (previousOutputs) => removeFrozenNodeOutputsForGraphs(previousOutputs, deletedGraphIds));
  set(recoverableNodeConnectionsStatePerGraph, (previousConnections) =>
    clearRecoverableNodeConnectionsForGraphs(previousConnections, deletedGraphIds),
  );
  set(lastCanvasPositionByGraphState, (previousPositions) =>
    removeCanvasPositionsForGraphs(previousPositions, deletedGraphIds),
  );
  set(projectEditorStateByProjectIdState, (previousEditorStateByProjectId) => {
    const projectId = nextProject.metadata.id;
    const previousEditorState = previousEditorStateByProjectId[projectId];
    if (!previousEditorState) {
      return previousEditorStateByProjectId;
    }

    return {
      ...previousEditorStateByProjectId,
      [projectId]: sanitizeProjectEditorStateForProject(nextProject, previousEditorState),
    };
  });

  // The blank placeholder is deliberately not a project graph. It cannot
  // share a navigation entry with a deleted graph, otherwise the target and
  // visible canvas disagree until the next project transition.
  set(graphNavigationStackState, (previousNavigationStack) =>
    currentGraphWasDeleted
      ? { stack: [], index: undefined }
      : sanitizeNavigationStackForProject(nextProject, previousNavigationStack, { preserveForeignViews: true }),
  );

  const projectId = nextProject.metadata.id;
  const workspaceTarget = get(projectWorkspaceTargetsState)[projectId];
  if (workspaceTarget && !isProjectWorkspaceTargetValid(workspaceTarget, nextProject)) {
    set(clearProjectWorkspaceTargetState, projectId);
  }
}
