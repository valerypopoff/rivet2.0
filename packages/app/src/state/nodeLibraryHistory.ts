import { atom, useSetAtom } from 'jotai';
import {
  prepareNodeLibraryGraph,
  type PrepareNodeLibraryGraphInput,
} from '../domain/nodeLibrary/nodeLibraryHistory.js';
import type { RecoverableNodeConnectionsByNode } from '../domain/graphEditing/recoverableConnections.js';
import { graphState } from './graph.js';
import { projectState } from './savedGraphs.js';
import { projectNodeRegistryState } from './plugins.js';
import {
  recoverableNodeConnectionsStatePerGraph,
  setRecoverableNodeConnectionsForGraph,
} from './recoverableNodeConnections.js';

type RestoreNodeLibraryGraphInput = Omit<PrepareNodeLibraryGraphInput, 'registry'> & {
  relatedRecoverable?: Record<string, RecoverableNodeConnectionsByNode>;
};

const restoreNodeLibraryGraphState = atom(null, (get, set, input: RestoreNodeLibraryGraphInput) => {
  const prepared = prepareNodeLibraryGraph({ ...input, registry: get(projectNodeRegistryState) });
  // All validation and port resolution must succeed before publishing any state.
  if (prepared.project !== get(projectState)) set(projectState, prepared.project);
  set(graphState, { ...get(graphState), nodes: prepared.nodes, connections: prepared.connections });
  set(recoverableNodeConnectionsStatePerGraph, (entries) =>
    setRecoverableNodeConnectionsForGraph(
      { ...entries, ...input.relatedRecoverable },
      input.state.graphId,
      prepared.recoverable,
    ),
  );
});

export function useRestoreNodeLibraryGraph() {
  return useSetAtom(restoreNodeLibraryGraphState);
}
