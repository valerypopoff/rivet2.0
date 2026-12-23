import { type ChartNode, type GraphId, type NodeGraph, type Project } from '@valerypopoff/rivet2-core';

type TemplateProject = Pick<Project, 'metadata' | 'graphs' | 'nodePrefabs'>;

type GraphIdMapping = Record<GraphId, GraphId>;

export function remapTemplateProjectGraphIds(project: TemplateProject, graphIdMapping: GraphIdMapping): void {
  const main = project.metadata.mainGraphId;
  if (main && Object.hasOwn(graphIdMapping, main)) project.metadata.mainGraphId = graphIdMapping[main];

  remapGraphNodeReferences(Object.values(project.graphs), graphIdMapping);
  for (const { sourceNode } of Object.values(project.nodePrefabs ?? {})) remapNodeGraphIds(sourceNode, graphIdMapping);
}

/** Remaps references within copied graphs without changing destination project metadata. */
export function remapGraphNodeReferences(graphs: readonly NodeGraph[], graphIdMapping: GraphIdMapping): void {
  for (const graph of graphs) {
    for (const node of graph.nodes) remapNodeGraphIds(node, graphIdMapping);
  }
}

export function remapNodeGraphIds(node: ChartNode, graphIdMapping: GraphIdMapping): void {
  visitLocalGraphIds(node, (id, replace) => {
    if (Object.hasOwn(graphIdMapping, id)) replace(graphIdMapping[id]!);
  });
}

/** Stored local links include disabled nodes and variants, even when they cannot currently run. */
export function referencesLocalGraph(node: ChartNode, ids: ReadonlySet<GraphId>): boolean {
  let found = false;
  visitLocalGraphIds(node, (id) => {
    if (ids.has(id)) found = true;
  });
  return found;
}

function visitLocalGraphIds(node: ChartNode, visit: (id: GraphId, replace: (next: GraphId) => void) => void) {
  function field(value: unknown, key: string) {
    if (!value || typeof value !== 'object') return;
    const data = value as Record<string, unknown>;
    const id = data[key];
    if (typeof id === 'string')
      visit(id as GraphId, (next) => {
        data[key] = next;
      });
  }

  function visitData(value: unknown) {
    if (!value || typeof value !== 'object') return;
    const data = value as Record<string, unknown>;
    switch (node.type) {
      case 'subGraph':
      case 'graphReference':
        if (!data.targetProjectId) field(data, 'graphId');
        break;
      case 'loopUntil':
      case 'cron':
        field(data, 'targetGraph');
        break;
      case 'delegateFunctionCall':
        if (Array.isArray(data.handlers)) for (const handler of data.handlers) field(handler, 'value');
        field(data, 'unknownHandler');
        break;
      case 'openaiRunThread':
        if (Array.isArray(data.toolCallHandlers)) for (const handler of data.toolCallHandlers) field(handler, 'value');
        field(data, 'onMessageCreationSubgraphId');
        break;
    }
  }

  visitData(node.data);
  for (const variant of node.variants ?? []) visitData(variant?.data);
}
