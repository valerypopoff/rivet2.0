import {
  assertGraphLibraryDefinitions,
  inspectNodePrefabInstance,
  type ChartNode,
  type GraphId,
  type NodeGraph,
  type NodeId,
  type NodePrefabId,
  type Project,
} from '@valerypopoff/rivet2-core';
import { nanoid } from 'nanoid/non-secure';
import deepEqual from 'fast-deep-equal';
import type { GraphsClipboardItem } from '../../state/clipboard.js';
import { remapGraphNodeReferences } from '../../utils/templateProjectGraphIds.js';

function libraryStates(graphs: NodeGraph[]): ChartNode[] {
  return graphs.flatMap(graph => graph.nodes.flatMap(node => node.type === 'nodePrefabInstance'
    ? [node, ...(node.variants ?? []).map(variant => ({ ...node, data: variant.data, variants: undefined }))] : []));
}

export function captureGraphLibrary(graphs: NodeGraph[], project?: Pick<Project, 'metadata' | 'nodePrefabs'>) {
  const states = libraryStates(graphs);
  const ids = new Set(states.map(node => (node.data as { prefabId?: string } | null)?.prefabId));
  if (!ids.size) return project ? { sourceProjectId: project.metadata.id } : {};
  if (!project) throw new Error('Copy this graph from its owning project so its library definitions can be included.');
  assertGraphLibraryDefinitions(project, { nodes: states, connections: [] });
  return {
    sourceProjectId: project.metadata.id,
    nodePrefabs: Object.fromEntries(
      [...ids].map((id) => [id!, structuredClone(project.nodePrefabs![id as NodePrefabId]!)]),
    ),
  };
}

export function copyGraphToClipboard(
  graph: NodeGraph,
  currentGraph: NodeGraph,
  project?: Pick<Project, 'metadata' | 'nodePrefabs'>,
): GraphsClipboardItem | undefined {
  const source = currentGraph.metadata?.id === graph.metadata?.id ? currentGraph : graph;
  if (!source.metadata?.id || !source.metadata.name) return undefined;

  return {
    type: 'graphs',
    source: 'graph',
    graphs: structuredClone([source]),
    ...captureGraphLibrary([source], project),
  };
}

export function copyFolderToClipboard(
  folderPath: string,
  savedGraphs: readonly NodeGraph[],
  currentGraph: NodeGraph,
  project?: Pick<Project, 'metadata' | 'nodePrefabs'>,
): GraphsClipboardItem | undefined {
  const graphs = savedGraphs
    .filter((graph) => graph.metadata?.name?.startsWith(`${folderPath}/`) && graph.metadata.id)
    .map((graph) => (graph.metadata!.id === currentGraph.metadata?.id ? currentGraph : graph));
  if (graphs.length === 0) return undefined;

  return {
    type: 'graphs',
    source: 'folder',
    sourceFolderPath: folderPath,
    graphs: structuredClone(graphs),
    ...captureGraphLibrary(graphs, project),
  };
}

export function buildPastedGraphs(options: {
  clipboard: GraphsClipboardItem;
  destinationFolderPath?: string;
  destinationGraphs: readonly NodeGraph[];
  destinationFolderPaths: readonly string[];
}): NodeGraph[] {
  const { clipboard, destinationFolderPath, destinationGraphs, destinationFolderPaths } = options;
  if (clipboard.graphs.length === 0) return [];

  const occupiedPaths = new Set([
    ...destinationFolderPaths,
    ...destinationGraphs.map((graph) => graph.metadata?.name).filter((name): name is string => !!name),
  ]);
  const destinationPrefix = destinationFolderPath ? `${destinationFolderPath}/` : '';
  const sourceFolderPath = clipboard.source === 'folder' ? clipboard.sourceFolderPath : undefined;

  const baseName =
    clipboard.source === 'folder'
      ? clipboard.sourceFolderPath.split('/').at(-1)
      : clipboard.graphs[0]?.metadata?.name?.split('/').at(-1);
  if (!baseName) return [];

  const collides = (path: string) =>
    occupiedPaths.has(path) ||
    (clipboard.source === 'folder' && [...occupiedPaths].some((occupied) => occupied.startsWith(`${path}/`)));
  const basePath = `${destinationPrefix}${baseName}`;
  let pasteRoot = basePath;
  for (let copyNumber = 1; collides(pasteRoot); copyNumber++) {
    pasteRoot = `${basePath} (Copy${copyNumber === 1 ? '' : ` ${copyNumber}`})`;
  }

  const graphs = structuredClone(clipboard.graphs);
  const occupiedGraphIds = new Set([
    ...destinationGraphs.map((graph) => graph.metadata?.id).filter(Boolean),
    ...graphs.map((graph) => graph.metadata?.id).filter(Boolean),
  ]);
  const occupiedNodeIds = new Set<NodeId>([
    ...destinationGraphs.flatMap((graph) => graph.nodes.map((node) => node.id)),
    ...graphs.flatMap((graph) => graph.nodes.map((node) => node.id)),
  ]);
  const graphIdMapping = Object.create(null) as Record<GraphId, GraphId>;

  for (const graph of graphs) {
    const oldGraphId = graph.metadata?.id;
    if (!oldGraphId || !graph.metadata?.name) return [];

    let newGraphId = nanoid() as GraphId;
    while (occupiedGraphIds.has(newGraphId)) newGraphId = nanoid() as GraphId;
    occupiedGraphIds.add(newGraphId);
    graphIdMapping[oldGraphId] = newGraphId;

    graph.metadata.id = newGraphId;
    graph.metadata.name = sourceFolderPath
      ? `${pasteRoot}/${graph.metadata.name.slice(sourceFolderPath.length + 1)}`
      : pasteRoot;

    const nodeIdMapping = new Map<NodeId, NodeId>();
    for (const node of graph.nodes) {
      let newNodeId = nanoid() as NodeId;
      while (occupiedNodeIds.has(newNodeId)) newNodeId = nanoid() as NodeId;
      occupiedNodeIds.add(newNodeId);
      nodeIdMapping.set(node.id, newNodeId);
      node.id = newNodeId;
    }
    for (const connection of graph.connections) {
      connection.inputNodeId = nodeIdMapping.get(connection.inputNodeId) ?? connection.inputNodeId;
      connection.outputNodeId = nodeIdMapping.get(connection.outputNodeId) ?? connection.outputNodeId;
    }
  }

  remapGraphNodeReferences(graphs, graphIdMapping);
  return graphs;
}

/** Graphs and their required definitions are prepared together for one project-state commit. */
export function prepareGraphPaste(options: Parameters<typeof buildPastedGraphs>[0] & { project: Project }) {
  const { clipboard, project } = options;
  const graphs = buildPastedGraphs(options);
  const linked = libraryStates(clipboard.graphs);
  if (!linked.length || !graphs.length) return { graphs, nodePrefabs: project.nodePrefabs };
  if (!clipboard.sourceProjectId) throw new Error('Copy these graphs again to include their library definitions.');
  const captured = { nodePrefabs: clipboard.nodePrefabs };
  assertGraphLibraryDefinitions(captured, { nodes: linked, connections: [] });
  const graphIds = Object.fromEntries(
    clipboard.graphs.map((graph, index) => [graph.metadata!.id!, graphs[index]!.metadata!.id!]),
  );
  const nodePrefabs = { ...project.nodePrefabs };
  const remapped = new Map<string, string>();
  for (const linkedNode of linked) {
    const id = (linkedNode.data as { prefabId: NodePrefabId }).prefabId;
    if (remapped.has(id)) continue;
    const capturedDefinition = structuredClone(clipboard.nodePrefabs![id]!);
    if (clipboard.sourceProjectId === project.metadata.id && nodePrefabs[id]) {
      if (inspectNodePrefabInstance(project, linkedNode))
        throw new Error('The destination library definition is invalid. Repair it before pasting.');
      remapped.set(id, id);
      continue;
    }
    remapGraphNodeReferences([{ nodes: [capturedDefinition.sourceNode], connections: [] }], graphIds);
    let nextId = id;
    if (nodePrefabs[id] && !deepEqual(nodePrefabs[id], capturedDefinition)) {
      do {
        nextId = nanoid() as NodePrefabId;
      } while (nodePrefabs[nextId]);
    }
    if (!nodePrefabs[nextId]) {
      capturedDefinition.id = nextId;
      capturedDefinition.sourceNode.id = nanoid() as NodeId;
      nodePrefabs[nextId] = capturedDefinition;
    }
    remapped.set(id, nextId);
  }
  for (const graph of graphs)
    for (const node of graph.nodes) {
      if (node.type !== 'nodePrefabInstance') continue;
      for (const data of [node.data, ...(node.variants ?? []).map((variant) => variant.data)]) {
        if (data && typeof data === 'object' && 'prefabId' in data && typeof data.prefabId === 'string')
          data.prefabId = remapped.get(data.prefabId) ?? data.prefabId;
      }
    }
  return { graphs, nodePrefabs };
}
