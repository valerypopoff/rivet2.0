import { useAtom, useAtomValue } from 'jotai';
import { useEffect, useMemo, useRef } from 'react';
import type { ChartNode, GraphId, NodeGraph, SubGraphNode } from '@valerypopoff/rivet2-core';
import { getSubgraphProjectKey, resolveNodePrefabInstance } from '@valerypopoff/rivet2-core';
import { graphState } from '../state/graph';
import { searchingGraphState } from '../state/graphBuilder';
import { useNodeTypes } from './useNodeTypes';
import { useDependsOnPlugins } from './useDependsOnPlugins';
import { useProjectNodeRegistry } from './useProjectNodeRegistry';
import { projectState, referencedProjectsState } from '../state/savedGraphs';
import { isRecordingProjectState, recordedSubgraphTargetsState } from '../state/execution.js';
import { getRecordedSubgraphTarget } from '../utils/recordedSubgraphTargets.js';
import { useSubgraphSearch } from './useSubgraphSearch.js';
import { subgraphSearchKey, subgraphSearchText } from './subgraphSearch.js';
import {
  buildProjectGraphSearchItems,
  clampGraphSearchSelectedIndex,
  NODE_LIBRARY_GRAPH_SEARCH_ID,
  getSynchronousSearchableEditorDataKeys,
  type GraphSearchNodeMetadata,
  type GraphSearchMatch,
  searchGraphNodesWithMode,
} from './graphSearch';

export function useSearchGraph(enabled = true) {
  const project = useAtomValue(projectState);
  const currentGraph = useAtomValue(graphState);
  const referencedProjects = useAtomValue(referencedProjectsState);
  const recording = useAtomValue(isRecordingProjectState);
  const recordedTargets = useAtomValue(recordedSubgraphTargetsState);
  const [searchState, setSearchState] = useAtom(searchingGraphState);

  useDependsOnPlugins();
  const nodeTypes = useNodeTypes();
  const projectNodeRegistry = useProjectNodeRegistry();
  const previousQueryRef = useRef(searchState.query);
  const hasSearchQuery = enabled && searchState.searching && searchState.query.trim().length > 0;

  const searchableGraphs = useMemo<Record<GraphId, NodeGraph>>(() => {
    if (!hasSearchQuery) {
      return {};
    }

    const graphs =
      currentGraph.metadata?.id != null
        ? { ...project.graphs, [currentGraph.metadata.id]: currentGraph }
        : project.graphs;
    const searchableGraphs = Object.fromEntries(
      Object.entries(graphs).map(([graphId, graph]) => [
        graphId,
        {
          ...graph,
          nodes: graph.nodes.map((node) => resolveNodePrefabInstance(project, node)),
        },
      ]),
    );
    const nodeLibraryGraph =
      Object.keys(project.nodePrefabs ?? {}).length > 0
        ? {
            [NODE_LIBRARY_GRAPH_SEARCH_ID]: {
              metadata: {
                id: NODE_LIBRARY_GRAPH_SEARCH_ID,
                name: 'Node library',
              },
              nodes: Object.values(project.nodePrefabs ?? {}).map((prefab) => prefab.sourceNode),
              connections: [],
            },
          }
        : {};

    return { ...searchableGraphs, ...nodeLibraryGraph };
  }, [currentGraph, hasSearchQuery, project]);
  const subgraphs = useSubgraphSearch(searchableGraphs, hasSearchQuery);

  const searchableNodes = useMemo(() => {
    return buildProjectGraphSearchItems(searchableGraphs, (node: ChartNode, graphId): GraphSearchNodeMetadata => {
      const nodeTypeLabel = node.type in nodeTypes ? projectNodeRegistry.getDynamicDisplayName(node.type) : node.type;
      let additionalContent: string | undefined;
      if (node.type === 'subGraph') {
        const subgraph = node as SubGraphNode;
        if (recording && subgraph.data.targetProjectId) {
          const target = getRecordedSubgraphTarget(recordedTargets, graphId, subgraph);
          additionalContent = [target?.projectName, target?.graphName].filter(Boolean).join(' / ');
        } else {
          const target = subgraph.data.targetProjectId
            ? subgraphs.remote
              ? subgraphs.projects?.get(subgraphSearchKey(subgraph, graphId, subgraphs.historical))
              : referencedProjects[
                  getSubgraphProjectKey({
                    projectId: subgraph.data.targetProjectId,
                    version: subgraph.data.targetVersion ?? 'latest',
                  })
                ]
            : undefined;
          additionalContent = subgraphSearchText(
            node,
            { metadata: project.metadata, graphs: searchableGraphs },
            target,
          );
        }
      }

      return {
        nodeTypeLabel,
        searchableContentKeys: getSearchableContentKeys(node, projectNodeRegistry),
        additionalContent,
      };
    });
  }, [
    searchableGraphs,
    nodeTypes,
    project.metadata,
    projectNodeRegistry,
    recording,
    recordedTargets,
    referencedProjects,
    subgraphs.remote,
    subgraphs.projects,
    subgraphs.historical,
  ]);

  const searchResult = useMemo(
    () =>
      hasSearchQuery
        ? searchGraphNodesWithMode(searchableNodes, searchState.query)
        : { matches: [], fallbackToTerms: false },
    [hasSearchQuery, searchState.query, searchableNodes],
  );

  useEffect(() => {
    if (!enabled) {
      return;
    }

    const queryChanged = previousQueryRef.current !== searchState.query;
    previousQueryRef.current = searchState.query;

    setSearchState((current) => {
      if (current.searching !== searchState.searching || current.query !== searchState.query) {
        return current;
      }

      if (!current.searching) {
        return current.matches.length === 0 &&
          current.selectedIndex === 0 &&
          !current.fallbackToTerms &&
          !current.referenceStatus
          ? current
          : { ...current, matches: [], fallbackToTerms: false, selectedIndex: 0, referenceStatus: undefined };
      }

      const nextSelectedIndex = queryChanged
        ? 0
        : clampGraphSearchSelectedIndex(current.selectedIndex, searchResult.matches.length);

      if (
        current.selectedIndex === nextSelectedIndex &&
        current.referenceStatus === subgraphs.status &&
        current.fallbackToTerms === searchResult.fallbackToTerms &&
        areGraphSearchMatchesEqual(current.matches, searchResult.matches)
      ) {
        return current;
      }

      return {
        ...current,
        matches: searchResult.matches,
        fallbackToTerms: searchResult.fallbackToTerms,
        selectedIndex: nextSelectedIndex,
        referenceStatus: subgraphs.status,
      };
    });
  }, [enabled, searchResult, searchState.query, searchState.searching, setSearchState, subgraphs.status]);
}

function getSearchableContentKeys(
  node: ChartNode,
  projectNodeRegistry: ReturnType<typeof useProjectNodeRegistry>,
): string[] {
  return getSynchronousSearchableEditorDataKeys(() =>
    projectNodeRegistry.createDynamicImpl(node).getEditors(undefined as never),
  );
}

function areGraphSearchMatchesEqual(first: readonly GraphSearchMatch[], second: readonly GraphSearchMatch[]): boolean {
  return (
    first.length === second.length &&
    first.every((value, index) => {
      const other = second[index];

      return (
        other != null &&
        value.kind === other.kind &&
        value.graphId === other.graphId &&
        value.graphName === other.graphName &&
        value.occurrenceCount === other.occurrenceCount &&
        value.locations.join('|') === other.locations.join('|') &&
        value.contentSnippets.join('|') === other.contentSnippets.join('|') &&
        (value.kind !== 'node' ||
          (other.kind === 'node' &&
            value.nodeId === other.nodeId &&
            value.nodeTitle === other.nodeTitle &&
            value.nodeType === other.nodeType))
      );
    })
  );
}
