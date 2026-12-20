import {
  NODE_PREFAB_INSTANCE_TYPE,
  type BuiltInNodeType,
  type ChartNode,
  type NodePrefabId,
  type NodeUIData,
  getNodePrefabDisplayName,
} from '@valerypopoff/rivet2-core';
import { type ContextMenuItem } from './useContextMenuConfiguration';
import { useMemo, useState } from 'react';
import { useDependsOnPlugins } from './useDependsOnPlugins';
import { useGetRivetUIContext } from './useGetRivetUIContext';
import useAsyncEffect from 'use-async-effect';
import { isNotNull } from '../utils/genericUtilFunctions';
import { orderBy, uniqBy } from 'lodash-es';
import { useAtomValue } from 'jotai';
import { nodeConstructorsState } from '../state/graph';
import { projectState, referencedProjectsState } from '../state/savedGraphs';
import { handleError } from '../utils/errorHandling.js';
import { canUseNodeAsPrefabSource } from '../domain/nodeLibrary/nodePrefabs.js';
import { useProjectWorkspaceTarget } from './useProjectWorkspaceTarget.js';
import { useRivetAppHostUiConfig } from '../providers/HostUiConfigContext.js';

export const addContextMenuGroups = [
  {
    id: 'add-node-group:common',
    label: 'Common',
  },
  {
    id: 'add-node-group:text',
    label: 'Text',
  },
  {
    id: 'add-node-group:code',
    label: 'Code',
  },
  {
    id: 'add-node-group:ai',
    label: 'AI',
  },
  {
    id: 'add-node-group:classifier',
    label: 'Decision AI',
  },
  {
    id: 'add-node-group:knowledge',
    label: 'Knowledge',
  },
  {
    id: 'add-node-group:lists',
    label: 'Lists',
  },
  {
    id: 'add-node-group:numbers',
    label: 'Numbers',
  },
  {
    id: 'add-node-group:objects',
    label: 'Objects',
  },
  {
    id: 'add-node-group:data',
    label: 'Data',
  },
  {
    id: 'add-node-group:logic',
    label: 'Logic',
  },
  {
    id: 'add-node-group:streaming',
    label: 'Streaming',
  },
  {
    id: 'add-node-group:input-output',
    label: 'Input/Output',
  },
  {
    id: 'add-node-group:advanced',
    label: 'Advanced',
  },
  {
    id: 'add-node-group:debug',
    label: 'Debug',
  },
  {
    id: 'add-node-group:custom',
    label: 'Custom',
  },
  {
    id: 'add-node-group:mcp',
    label: 'MCP',
  },
] as const satisfies readonly ContextMenuItem[] & {
  items?: readonly ContextMenuItem[];
};

const ADD_NODE_MENU_HIDDEN_TYPES = new Set(['chat', 'loopController']);

const streamingNodeOrder = new Map(
  ['streamValue', 'catchStreamingChunks', 'watchStreamingOutput', 'stopWatchingStreamingOutput'].map((type, index) => [
    `add-node:${type}`,
    index,
  ]),
);

export function getAddNodeMenuItems(groupLabel: string, items: ContextMenuItem[]): ContextMenuItem[] {
  // Some provider nodes put the marker inside the provider label, e.g. Chat (Google, Legacy).
  const visible = items.filter((item) => !/\((?:[^()]+,\s*)?legacy\)/i.test(item.label));
  return orderBy(visible, [
    (item) => (groupLabel === 'Streaming' ? streamingNodeOrder.get(item.id) ?? Number.MAX_SAFE_INTEGER : 0),
    (item) => item.label,
  ]);
}

/** Legacy types remain registered for saved projects, but cannot be newly added from the palette. */
export function isAddNodeMenuTypeVisible(type: string): boolean {
  return !ADD_NODE_MENU_HIDDEN_TYPES.has(type);
}

/** Node Library may create only independently usable node sources. */
export function isAddNodeMenuTypeAllowed(type: string, nodeLibraryOpen: boolean, workflowEvents = false): boolean {
  if (type === 'referencedGraphAlias' || type === NODE_PREFAB_INSTANCE_TYPE || !isAddNodeMenuTypeVisible(type)) {
    return false;
  }
  if (!workflowEvents && (type === 'recordWorkflowEvent' || type === 'queryWorkflowEvents')) return false;

  return !nodeLibraryOpen || canUseNodeAsPrefabSource({ type } as ChartNode);
}

/** Do not let a plugin restore the retired Convenience category by label. */
export function isAddNodeMenuGroupVisible(label: string): boolean {
  return label !== 'Convenience';
}

/** Add-node descriptions stay text-only; node images belong to node cards, not this picker. */
export function createAddNodeMenuInfoBox(type: string, uiData: NodeUIData): NonNullable<ContextMenuItem['infoBox']> {
  return {
    title: uiData.infoBoxTitle ?? type,
    description: uiData.infoBoxBody ?? '',
  };
}

export function useContextMenuAddNodeConfiguration() {
  const referencedProjects = useAtomValue(referencedProjectsState);
  const project = useAtomValue(projectState);
  const nodeLibraryOpen = useProjectWorkspaceTarget()?.type === 'nodeLibrary';
  const workflowEvents = useRivetAppHostUiConfig().workflowEvents === true;
  const constructors = useAtomValue(nodeConstructorsState);
  const getUIContext = useGetRivetUIContext();

  const [nodeTypesWithUiData, setNodeTypesWithUiData] = useState<readonly { type: string; uiData: NodeUIData }[]>([]);

  useAsyncEffect(async () => {
    const context = await getUIContext({});

    let nodeTypesWithUiData = (
      await Promise.all(
        constructors.map(async (constructor) => {
          try {
            const { type } = constructor.create();

            const uiData = constructor.getUIData
              ? await constructor.getUIData(context)
              : ({
                  group: 'Custom',
                  contextMenuTitle: type,
                  infoBoxTitle: type,
                  infoBoxBody: '',
                } satisfies NodeUIData);

            return { type, uiData };
          } catch (err) {
            handleError(err, `Error getting UI data for node type ${constructor.name}`, {
              metadata: {
                constructorName: constructor.name,
              },
            });
            return undefined;
          }
        }),
      )
    ).filter(isNotNull);

    nodeTypesWithUiData = nodeTypesWithUiData.filter((x) =>
      isAddNodeMenuTypeAllowed(x.type, nodeLibraryOpen, workflowEvents),
    );

    if (!nodeLibraryOpen) {
      for (const project of Object.values(referencedProjects)) {
        for (const graph of Object.values(project.graphs)) {
          const type: BuiltInNodeType = 'referencedGraphAlias';

          const uiData: NodeUIData = {
            group: 'Library',
            contextMenuTitle: graph.metadata?.name ?? 'Unknown Graph',
            infoBoxBody: graph.metadata?.description ?? 'Creates a node that references a graph from another project.',
            infoBoxTitle: graph.metadata?.name ?? 'Unknown Graph',
          };

          nodeTypesWithUiData.push({
            type: `${type}:${project.metadata!.id!}:${graph.metadata!.id!}`,
            uiData,
          });
        }
      }
    }

    setNodeTypesWithUiData(nodeTypesWithUiData);
  }, [constructors, referencedProjects, getUIContext, nodeLibraryOpen, workflowEvents]);

  const plugins = useDependsOnPlugins();
  const groupsWithItems = useMemo(() => {
    const allGroups = uniqBy(
      [...addContextMenuGroups, ...plugins.flatMap((plugin) => plugin.contextMenuGroups ?? [])].filter((group) =>
        isAddNodeMenuGroupVisible(group.label),
      ),
      (g) => g.id,
    );

    if (!nodeLibraryOpen && Object.values(referencedProjects).length > 0) {
      allGroups.push({
        id: 'add-node-group:references',
        label: 'Library',
      });
    }

    if (!nodeLibraryOpen && Object.keys(project.nodePrefabs ?? {}).length > 0) {
      allGroups.push({
        id: 'add-node-group:node-library',
        label: 'Library',
      });
    }

    const groups = allGroups.map((group) => {
      const items =
        group.label === 'Library'
          ? Object.values(project.nodePrefabs ?? {}).map((prefab): ContextMenuItem => {
              const label = getNodePrefabDisplayName(project, prefab.id as NodePrefabId);

              return {
                id: `add-node:${NODE_PREFAB_INSTANCE_TYPE}:${prefab.id}`,
                label,
                data: `${NODE_PREFAB_INSTANCE_TYPE}:${prefab.id}`,
                infoBox: {
                  title: label,
                  description: 'Creates a linked node.',
                },
              };
            })
          : nodeTypesWithUiData
              .filter((item) =>
                Array.isArray(item.uiData.group)
                  ? item.uiData.group.includes(group.label)
                  : item.uiData.group === group.label,
              )
              .map((item): ContextMenuItem => {
                const { type } = item;

                return {
                  id: `add-node:${type}`,
                  label: item.uiData.contextMenuTitle ?? type,
                  data: type,
                  infoBox: createAddNodeMenuInfoBox(type, item.uiData),
                };
              });

      return { ...group, items: getAddNodeMenuItems(group.label, items) };
    });

    return groups.filter((group) => group.items.length > 0);
  }, [nodeLibraryOpen, nodeTypesWithUiData, plugins, project, referencedProjects]);

  return groupsWithItems;
}
