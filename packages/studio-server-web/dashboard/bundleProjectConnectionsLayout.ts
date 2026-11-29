import type { ElkNode, ElkPoint } from 'elkjs/lib/elk-api';
import type { BundleProjectConnections, ConnectionProject, ProjectConnection } from './bundleProjectConnections';
import { simplifyProjectConnectionRoutes } from './bundleProjectConnectionsRoutes';

const CONNECTION_CARD_MAX_WIDTH = 230;
export const CONNECTION_CARD_HEIGHT = 66;
export const CONNECTION_PATH_FONT = '11px monospace';
export const CONNECTION_PATH_LINE_HEIGHT = 14;

export function getConnectionProjectPath(node: ConnectionProject) {
  return (node.project?.relativePath ?? node.relativePath)?.replace(/\.rivet-project$/i, '') ?? null;
}
const nodeKey = (id: string) => `project:${id}`;
// Apply these to both hierarchy levels: root-only options do not refine each cluster.
const placementOptions = {
  'elk.layered.nodePlacement.strategy': 'NETWORK_SIMPLEX',
  'elk.layered.nodePlacement.networkSimplex.nodeFlexibility.default': 'PORT_POSITION',
  'elk.layered.thoroughness': '50',
};

export function createProjectConnectionsLayoutInput(
  graph: BundleProjectConnections,
  measureText: (text: string, kind: 'name' | 'path') => number = (text, kind) =>
    Array.from(text).length * (kind === 'name' ? 8 : 11),
): ElkNode {
  const widths = new Map<string, number>();
  const cardSize = (node: ConnectionProject) => {
    const path = !node.member ? getConnectionProjectPath(node) : null;
    const nameWidth = measureText(node.name, 'name');
    // Short names need no full-width obstacle; external paths retain a readable minimum.
    const width = Math.min(CONNECTION_CARD_MAX_WIDTH, Math.max(path ? 160 : 132, Math.ceil(nameWidth) + 27));
    // Match the card's 12px padding and 1px border, allowing for pixel rounding.
    const availableWidth = width - 2 * (12 + 1) - 1;
    // Two title lines need 30px, plus padding, the status label and their gap.
    const height = Math.max(CONNECTION_CARD_HEIGHT, 38 + (nameWidth > availableWidth ? 30 : 15));
    if (!path) return { width, height };
    let lines = 1,
      lineWidth = 0;
    for (const character of path) {
      let characterWidth = widths.get(character);
      if (characterWidth === undefined) {
        characterWidth = measureText(character, 'path');
        widths.set(character, characterWidth);
      }
      if (lineWidth && lineWidth + characterWidth > availableWidth) {
        lines++;
        lineWidth = 0;
      }
      lineWidth += characterWidth;
    }
    return { width, height: height + 4 + lines * CONNECTION_PATH_LINE_HEIGHT };
  };
  const members = new Set(graph.nodes.filter((node) => node.member).map((node) => node.id));
  const groups = [true, false]
    .map((member) => ({
      id: member ? 'group:bundle' : 'group:external',
      layoutOptions: { ...placementOptions, 'elk.padding': '[top=38,left=18,bottom=18,right=18]' },
      children: graph.nodes
        .filter((node) => node.member === member)
        .map((node) => ({
          id: nodeKey(node.id),
          ...cardSize(node),
        })),
      edges: [] as NonNullable<ElkNode['edges']>,
    }))
    .filter((group) => group.children.length > 0);
  const edges: NonNullable<ElkNode['edges']> = [];
  graph.edges.forEach((edge, index) => {
    const item = { id: `edge:${index}`, sources: [nodeKey(edge.from)], targets: [nodeKey(edge.to)] };
    if (members.has(edge.from) === members.has(edge.to)) {
      groups
        .find((group) => group.id === (members.has(edge.from) ? 'group:bundle' : 'group:external'))!
        .edges.push(item);
    } else edges.push(item);
  });
  return {
    id: 'connections',
    children: groups,
    edges,
    layoutOptions: {
      ...placementOptions,
      'elk.algorithm': 'layered',
      'elk.direction': 'DOWN',
      'elk.hierarchyHandling': 'INCLUDE_CHILDREN',
      'elk.edgeRouting': 'ORTHOGONAL',
      'elk.layered.feedbackEdges': 'true',
      'elk.layered.mergeHierarchyEdges': 'false',
      'elk.spacing.nodeNode': '32',
      'elk.layered.spacing.nodeNodeBetweenLayers': '24',
      'elk.layered.spacing.edgeNodeBetweenLayers': '12',
      'elk.layered.spacing.edgeEdgeBetweenLayers': '8',
      'elk.randomSeed': '1',
    },
  };
}

type Box = { x: number; y: number; width: number; height: number };
export type ProjectConnectionsLayout = {
  width: number;
  height: number;
  groups: Array<Box & { id: 'bundle' | 'external'; nodes: Array<Box & { id: string }> }>;
  edges: Array<ProjectConnection & { sections: Array<{ points: ElkPoint[]; end: boolean }> }>;
};

/** ELK edge coordinates belong to their containing group, not always the root. */
export function readProjectConnectionsLayout(
  graph: BundleProjectConnections,
  result: ElkNode,
): ProjectConnectionsLayout {
  const box = (node: ElkNode): Box => {
    const values = [node.x ?? 0, node.y ?? 0, node.width, node.height];
    if (!values.every((value) => typeof value === 'number' && Number.isFinite(value)))
      throw new Error('Invalid layout geometry');
    return { x: node.x ?? 0, y: node.y ?? 0, width: node.width!, height: node.height! };
  };
  const groups = (result.children ?? []).map((group) => ({
    ...box(group),
    id: group.id === 'group:bundle' ? ('bundle' as const) : ('external' as const),
    nodes: (group.children ?? []).map((node) => ({ ...box(node), id: node.id.slice('project:'.length) })),
  }));
  const edges: ProjectConnectionsLayout['edges'] = [];
  const collect = (container: ElkNode, offset: ElkPoint) => {
    for (const edge of container.edges ?? []) {
      const source = graph.edges[Number(edge.id.slice('edge:'.length))];
      if (!source || !edge.sections?.length) throw new Error('Missing connection route');
      edges.push({
        ...source,
        sections: edge.sections.map((section) => ({
          points: [section.startPoint, ...(section.bendPoints ?? []), section.endPoint].map((point) => ({
            x: point.x + offset.x,
            y: point.y + offset.y,
          })),
          end: section.outgoingShape === nodeKey(source.to),
        })),
      });
    }
    for (const child of container.children ?? [])
      collect(child, { x: offset.x + (child.x ?? 0), y: offset.y + (child.y ?? 0) });
  };
  collect(result, { x: 0, y: 0 });
  if (
    edges.length !== graph.edges.length ||
    groups.reduce((count, group) => count + group.nodes.length, 0) !== graph.nodes.length
  )
    throw new Error('Incomplete project layout');
  return simplifyProjectConnectionRoutes({ width: box(result).width, height: box(result).height, groups, edges });
}
