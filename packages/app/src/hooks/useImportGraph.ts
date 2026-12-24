import { useSetAtom, useStore } from 'jotai';
import { graphState, isGraphContentReadOnlyState } from '../state/graph';
import { duplicateGraph } from '../utils/duplicateGraph';
import { savedGraphsState, projectState } from '../state/savedGraphs';
import { nodeEditorSessionRevisionState } from '../state/graphBuilder.js';
import { assertGraphLibraryDefinitions } from '@valerypopoff/rivet2-core';
import { toast } from 'react-toastify';
import { useCenterViewOnGraph } from './useCenterViewOnGraph';
import { useIOProvider } from '../providers/ProvidersContext';

export function useImportGraph() {
  const ioProvider = useIOProvider();
  const store = useStore();
  const setGraphData = useSetAtom(graphState);
  const setSavedGraphs = useSetAtom(savedGraphsState);
  const centerViewOnGraph = useCenterViewOnGraph();

  return () => {
    const projectId = store.get(projectState).metadata.id;
    const revision = store.get(nodeEditorSessionRevisionState);
    if (store.get(isGraphContentReadOnlyState)) return;
    void ioProvider
      .loadGraphData((data) => {
        if (
          store.get(projectState).metadata.id !== projectId ||
          store.get(nodeEditorSessionRevisionState) !== revision ||
          store.get(isGraphContentReadOnlyState)
        )
          return;
        try {
          // A standalone file carries no provenance for a destination library ID.
          assertGraphLibraryDefinitions({}, data);
          // Duplicate so that we get a fresh set of IDs for the imported graph
          const duplicated = duplicateGraph(data);
          setGraphData(duplicated);
          setSavedGraphs((prev) => [...prev, duplicated]);
          centerViewOnGraph(duplicated);
        } catch (error) {
          toast.error(error instanceof Error ? error.message : 'Could not import graph');
        }
      })
      .catch((error) => {
        if (error instanceof DOMException && error.name === 'AbortError') return;
        toast.error(error instanceof Error ? error.message : 'Could not import graph');
      });
  };
}
