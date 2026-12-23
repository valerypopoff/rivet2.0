import type { ChartNode, NodeConnection, NodeId, NodeGraph } from '@valerypopoff/rivet2-core';
import { graphBuilderConnectionKey } from '../../domain/graphBuilder/index.js';
import { fitCreatedNodeTitle, measureCards, portY, type CardSource } from './graphGeometry.js';
import {
  COLLISION_PADDING,
  HORIZONTAL_GAP,
  VERTICAL_GAP,
  type PositionedNode,
  type PlacedWire,
  intersectsRow,
  retainedBands,
  endpoints,
  crossesCard,
  routeNewWires,
} from './graphWireRouting.js';

const DEFAULT_NODE_HEIGHT = 180;

function median(values: readonly number[]): number | undefined {
  if (values.length === 0) {
    return undefined;
  }
  const sorted = [...values].sort((left, right) => left - right);
  const midpoint = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[midpoint - 1]! + sorted[midpoint]!) / 2 : sorted[midpoint]!;
}

function safeCoordinate(value: number): number {
  return Math.max(-Number.MAX_SAFE_INTEGER, Math.min(Number.MAX_SAFE_INTEGER, Math.round(value)));
}

function buildCreatedAdjacency(
  createdNodes: readonly ChartNode[],
  connections: readonly NodeConnection[],
): Map<NodeId, NodeId[]> {
  const createdIds = new Set(createdNodes.map((node) => node.id));
  const order = new Map(createdNodes.map((node, index) => [node.id, index]));
  const adjacency = new Map(createdNodes.map((node) => [node.id, [] as NodeId[]]));

  for (const connection of connections) {
    if (createdIds.has(connection.outputNodeId) && createdIds.has(connection.inputNodeId)) {
      adjacency.get(connection.outputNodeId)!.push(connection.inputNodeId);
    }
  }

  for (const targets of adjacency.values()) {
    targets.sort((left, right) => order.get(left)! - order.get(right)!);
  }
  return adjacency;
}

function findStronglyConnectedComponents(
  createdNodes: readonly ChartNode[],
  adjacency: ReadonlyMap<NodeId, readonly NodeId[]>,
): NodeId[][] {
  const order = new Map(createdNodes.map((node, index) => [node.id, index]));
  const indices = new Map<NodeId, number>();
  const lowLinks = new Map<NodeId, number>();
  const stack: NodeId[] = [];
  const inStack = new Set<NodeId>();
  const components: NodeId[][] = [];
  let nextIndex = 0;

  const visit = (nodeId: NodeId): void => {
    indices.set(nodeId, nextIndex);
    lowLinks.set(nodeId, nextIndex);
    nextIndex += 1;
    stack.push(nodeId);
    inStack.add(nodeId);

    for (const targetId of adjacency.get(nodeId) ?? []) {
      if (!indices.has(targetId)) {
        visit(targetId);
        lowLinks.set(nodeId, Math.min(lowLinks.get(nodeId)!, lowLinks.get(targetId)!));
      } else if (inStack.has(targetId)) {
        lowLinks.set(nodeId, Math.min(lowLinks.get(nodeId)!, indices.get(targetId)!));
      }
    }

    if (lowLinks.get(nodeId) !== indices.get(nodeId)) {
      return;
    }

    const component: NodeId[] = [];
    while (stack.length > 0) {
      const member = stack.pop()!;
      inStack.delete(member);
      component.push(member);
      if (member === nodeId) {
        break;
      }
    }
    component.sort((left, right) => order.get(left)! - order.get(right)!);
    components.push(component);
  };

  for (const node of createdNodes) {
    if (!indices.has(node.id)) {
      visit(node.id);
    }
  }

  components.sort((left, right) => order.get(left[0]!)! - order.get(right[0]!)!);
  return components;
}

function buildComponentTopology(
  components: readonly (readonly NodeId[])[],
  adjacency: ReadonlyMap<NodeId, readonly NodeId[]>,
): {
  componentByNodeId: ReadonlyMap<NodeId, number>;
  outgoing: ReadonlyMap<number, readonly number[]>;
  ranks: readonly number[];
  weakGroups: readonly (readonly number[])[];
} {
  const componentByNodeId = new Map<NodeId, number>();
  components.forEach((component, componentIndex) => {
    component.forEach((nodeId) => componentByNodeId.set(nodeId, componentIndex));
  });

  const outgoingSets = new Map<number, Set<number>>();
  const incomingCount = components.map(() => 0);
  components.forEach((_component, index) => outgoingSets.set(index, new Set()));
  for (const [sourceId, targetIds] of adjacency) {
    const sourceComponent = componentByNodeId.get(sourceId)!;
    for (const targetId of targetIds) {
      const targetComponent = componentByNodeId.get(targetId)!;
      if (sourceComponent === targetComponent || outgoingSets.get(sourceComponent)!.has(targetComponent)) {
        continue;
      }
      outgoingSets.get(sourceComponent)!.add(targetComponent);
      incomingCount[targetComponent]! += 1;
    }
  }

  const outgoing = new Map<number, readonly number[]>(
    [...outgoingSets].map(([index, targets]) => [index, [...targets].sort((left, right) => left - right)]),
  );
  const ranks = components.map(() => 0);
  const ready = incomingCount
    .map((count, index) => ({ count, index }))
    .filter(({ count }) => count === 0)
    .map(({ index }) => index);
  let readyIndex = 0;
  while (readyIndex < ready.length) {
    const component = ready[readyIndex++]!;
    for (const target of outgoing.get(component) ?? []) {
      ranks[target] = Math.max(ranks[target]!, ranks[component]! + 1);
      incomingCount[target]! -= 1;
      if (incomingCount[target] === 0) {
        ready.push(target);
      }
    }
  }

  const undirected = new Map<number, Set<number>>(components.map((_component, index) => [index, new Set<number>()]));
  for (const [source, targets] of outgoing) {
    for (const target of targets) {
      undirected.get(source)!.add(target);
      undirected.get(target)!.add(source);
    }
  }
  const seen = new Set<number>();
  const weakGroups: number[][] = [];
  for (let component = 0; component < components.length; component += 1) {
    if (seen.has(component)) {
      continue;
    }
    const group: number[] = [];
    const queue = [component];
    seen.add(component);
    for (let index = 0; index < queue.length; index += 1) {
      const current = queue[index]!;
      group.push(current);
      for (const neighbor of [...undirected.get(current)!].sort((left, right) => left - right)) {
        if (!seen.has(neighbor)) {
          seen.add(neighbor);
          queue.push(neighbor);
        }
      }
    }
    group.sort((left, right) => left - right);
    weakGroups.push(group);
  }

  return { componentByNodeId, outgoing, ranks, weakGroups };
}

function findCollisionFreeY(
  candidate: PositionedNode,
  occupied: readonly PositionedNode[],
  local: boolean,
  retained: PlacedWire[],
): number {
  const column: { y: number; height: number }[] = occupied.filter(
    (b) => b.x < candidate.x + candidate.width + COLLISION_PADDING && b.x + b.width + COLLISION_PADDING > candidate.x,
  );
  const bands = retainedBands(candidate, retained);
  column.push(...bands);
  const anchored = local || bands.length > 0;
  // Walk a stack once. Disconnected groups keep their regular row spacing.
  const step = candidate.height + VERTICAL_GAP;
  let below = candidate.y;
  for (const box of column.sort((a, b) => a.y - b.y)) {
    if (!intersectsRow(below, candidate.height, box)) continue;
    const edge = box.y + box.height + COLLISION_PADDING;
    below = anchored ? edge : below + Math.ceil((edge - below) / step) * step;
  }
  if (!anchored || below === candidate.y) return below;
  // An insertion can often stay closer to its neighbours above the stack.
  let above = candidate.y;
  for (const box of column.sort((a, b) => b.y + b.height - a.y - a.height)) {
    if (intersectsRow(above, candidate.height, box)) above = box.y - candidate.height - COLLISION_PADDING;
  }
  return candidate.y - above < below - candidate.y ? above : below;
}

function withinLayoutLimit(graph: NodeGraph) {
  return graph.nodes.length <= 256 && graph.connections.length <= 512;
}

// Anchor the last reviewed canvas. Batches in the same turn can still be
// laid out together as their connections and dynamic ports become known.
export function layoutGraphBuilderCreatedNodes(base: NodeGraph, graph: NodeGraph, source: CardSource): void {
  const baseNodeIds = new Set(base.nodes.map((node) => node.id));
  const createdNodes = graph.nodes.filter((node) => !baseNodeIds.has(node.id));
  const anchoredWires = new Set(base.connections.map(graphBuilderConnectionKey));
  const bounded = withinLayoutLimit(graph);
  if (
    !createdNodes.length &&
    (!bounded || graph.connections.every((w) => anchoredWires.has(graphBuilderConnectionKey(w))))
  )
    return;

  const createdIds = new Set(createdNodes.map((node) => node.id));
  const nodesById = new Map(graph.nodes.map((node) => [node.id, node]));
  const existingNodes = graph.nodes.filter((node) => !createdIds.has(node.id));
  for (const node of createdNodes) fitCreatedNodeTitle(node);
  const { cards } = measureCards(graph, source);
  const routes: NodeConnection[] = [];
  const retained: PlacedWire[] = [];
  const columns: PositionedNode[][] = [];
  if (bounded)
    for (const wire of graph.connections) {
      if (!nodesById.has(wire.inputNodeId) || !nodesById.has(wire.outputNodeId)) continue;
      // A port migration can change the key but keep the original manual bend.
      const bend = wire.bendPoint;
      if (
        anchoredWires.has(graphBuilderConnectionKey(wire)) ||
        (bend &&
          base.connections.some(
            (old) =>
              old.outputNodeId === wire.outputNodeId &&
              old.inputNodeId === wire.inputNodeId &&
              old.bendPoint?.x === bend.x &&
              old.bendPoint.y === bend.y,
          ))
      ) {
        retained.push({ ...endpoints(wire, nodesById, cards), bend, wire });
      } else routes.push(wire);
    }
  const nodeHeight = (node: ChartNode) => cards.get(node.id)!.height;
  const nodeWidth = (node: ChartNode) => cards.get(node.id)!.width;
  const occupied = existingNodes.map((node) => ({
    id: node.id,
    x: node.visualData.x,
    y: node.visualData.y,
    width: nodeWidth(node),
    height: nodeHeight(node),
  }));
  const adjacency = buildCreatedAdjacency(createdNodes, graph.connections);
  const components = findStronglyConnectedComponents(createdNodes, adjacency);
  const topology = buildComponentTopology(components, adjacency);
  // Place single-purpose inputs and constants near their first consumer.
  const { outgoing, componentByNodeId } = topology;
  const ranks = [...topology.ranks];
  const ordered = components.map((_, i) => i).sort((a, b) => ranks[b]! - ranks[a]!);
  for (const i of ordered) {
    const children = outgoing.get(i)!;
    if (children.length) ranks[i] = Math.min(...[...children].map((child) => ranks[child]!)) - 1;
  }
  const widths: number[] = [];
  for (const node of createdNodes) {
    const rank = ranks[componentByNodeId.get(node.id)!]!;
    widths[rank] = Math.max(widths[rank] ?? 0, nodeWidth(node));
  }
  const offsets = [0];
  for (const width of widths) offsets.push(offsets.at(-1)! + (width ?? 0) + HORIZONTAL_GAP);
  // Alternate direction so both ends of a branch influence its ordering.
  const positions = new Map(createdNodes.map((n, i) => [n.id, i]));
  const edges = graph.connections.filter((w) => createdIds.has(w.outputNodeId) && createdIds.has(w.inputNodeId));
  for (const forward of [false, true, false, true]) {
    const scores = new Map<NodeId, number[]>();
    for (const w of edges) {
      const id = forward ? w.inputNodeId : w.outputNodeId;
      const peer = forward ? w.outputNodeId : w.inputNodeId;
      const card = cards.get(peer)!;
      const port = forward ? portY(card, 'outputs', w.outputId) : portY(card, 'inputs', w.inputId);
      const values = scores.get(id) ?? [];
      values.push(positions.get(peer)! + port / card.height);
      scores.set(id, values);
    }
    for (const [id, values] of scores) positions.set(id, median(values)!);
  }
  const existingRight =
    existingNodes.length === 0 ? 0 : Math.max(...existingNodes.map((node) => node.visualData.x + nodeWidth(node)));
  const existingTop = existingNodes.length === 0 ? 0 : Math.min(...existingNodes.map((node) => node.visualData.y));
  const externalCentersByComponent = new Map<number, number[]>(components.map((_component, index) => [index, []]));
  const baseXCandidatesByGroup = topology.weakGroups.map(() => [] as number[]);
  const groupByComponent = new Map<number, number>();
  topology.weakGroups.forEach((group, groupIndex) => {
    group.forEach((component) => groupByComponent.set(component, groupIndex));
  });

  for (const connection of graph.connections) {
    const outputCreated = createdIds.has(connection.outputNodeId);
    const inputCreated = createdIds.has(connection.inputNodeId);
    if (outputCreated === inputCreated) {
      continue;
    }

    const createdNodeId = outputCreated ? connection.outputNodeId : connection.inputNodeId;
    const existingNodeId = outputCreated ? connection.inputNodeId : connection.outputNodeId;
    const createdNode = nodesById.get(createdNodeId)!;
    const existingNode = nodesById.get(existingNodeId);
    if (!existingNode) {
      continue;
    }
    const component = topology.componentByNodeId.get(createdNodeId)!;
    const group = groupByComponent.get(component)!;
    const rank = ranks[component]!;
    const desiredNodeX = outputCreated
      ? existingNode.visualData.x - HORIZONTAL_GAP - nodeWidth(createdNode)
      : existingNode.visualData.x + nodeWidth(existingNode) + HORIZONTAL_GAP;
    baseXCandidatesByGroup[group]!.push(desiredNodeX - offsets[rank]!);
    externalCentersByComponent.get(component)!.push(existingNode.visualData.y + nodeHeight(existingNode) / 2);
  }

  for (const [groupIndex, group] of topology.weakGroups.entries()) {
    const groupBaseX =
      median(baseXCandidatesByGroup[groupIndex]!) ?? (existingNodes.length === 0 ? 0 : existingRight + HORIZONTAL_GAP);
    const componentsByRank = new Map<number, number[]>();
    for (const component of group) {
      const rank = ranks[component]!;
      const atRank = componentsByRank.get(rank) ?? [];
      atRank.push(component);
      componentsByRank.set(rank, atRank);
    }

    for (const [rank, rankedComponents] of [...componentsByRank].sort(([left], [right]) => left - right)) {
      const rankedNodeIds = rankedComponents
        .flatMap((component) => components[component]!)
        .sort((a, b) => positions.get(a)! - positions.get(b)!);
      const anchoredCenters = rankedComponents.flatMap((component) => externalCentersByComponent.get(component) ?? []);
      const centerY = median(anchoredCenters) ?? existingTop + DEFAULT_NODE_HEIGHT / 2;
      const totalHeight = rankedNodeIds.reduce(
        (height, nodeId, index) => height + nodeHeight(nodesById.get(nodeId)!) + (index === 0 ? 0 : VERTICAL_GAP),
        0,
      );
      const parents = edges
        .filter((w) => rankedNodeIds.includes(w.inputNodeId) && ranks[componentByNodeId.get(w.outputNodeId)!]! < rank)
        .map((w) => {
          const from = nodesById.get(w.outputNodeId)!;
          return from.visualData.y + nodeHeight(from) / 2;
        });
      let nextY =
        !parents.length && !anchoredCenters.length && rankedNodeIds.length === 1
          ? existingTop
          : (median(parents) ?? centerY) - totalHeight / 2;

      const column: PositionedNode[] = [];
      columns.push(column);
      for (const nodeId of rankedNodeIds) {
        const node = nodesById.get(nodeId)!;
        const candidate: PositionedNode = {
          id: node.id,
          x: safeCoordinate(groupBaseX + offsets[rank]!),
          y: safeCoordinate(nextY),
          width: nodeWidth(node),
          height: nodeHeight(node),
        };
        candidate.y = safeCoordinate(
          findCollisionFreeY(candidate, occupied, baseXCandidatesByGroup[groupIndex]!.length > 0, retained),
        );
        node.visualData.x = candidate.x;
        node.visualData.y = candidate.y;
        occupied.push(candidate);
        column.push(candidate);
        nextY = candidate.y + candidate.height + VERTICAL_GAP;
      }
    }
  }

  if (routes.length) routeNewWires(routes, nodesById, cards, occupied, columns, retained);
}

// Compare pairs and routes by identity. Removing one old obstruction must
// never cancel out a new one elsewhere. These are estimates, not renderings.
function inspectLayout(graph: NodeGraph, source: CardSource) {
  const { cards, incomplete } = measureCards(graph, source);
  let missingEndpoint = false;
  const nodes = new Map(graph.nodes.map((n) => [n.id, n]));
  const boxes = graph.nodes.map(({ id, visualData: { x, y } }) => ({
    id,
    x,
    y,
    width: cards.get(id)!.width,
    height: cards.get(id)!.height,
  }));
  const overlaps = new Set<string>();
  for (const [i, a] of boxes.entries()) {
    for (let j = 0; j < i; j++) {
      const b = boxes[j]!;
      if (a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height)
        overlaps.add(JSON.stringify([a.id, b.id].sort()));
    }
  }
  const backward = new Set<string>();
  const obstructions = new Set<string>();
  for (const wire of graph.connections) {
    if (!nodes.has(wire.outputNodeId) || !nodes.has(wire.inputNodeId)) {
      missingEndpoint = true;
      continue;
    }
    const { start, end } = endpoints(wire, nodes, cards);
    const key = graphBuilderConnectionKey(wire);
    const bend = wire.bendPoint;
    if (start.x >= end.x || (bend && (bend.x <= start.x || bend.x >= end.x))) {
      backward.add(key);
      continue;
    }
    for (const box of boxes) {
      if (box.id === wire.outputNodeId || box.id === wire.inputNodeId) continue;
      if (crossesCard({ start, end, bend }, box, -4)) obstructions.add(JSON.stringify([key, box.id]));
    }
  }
  return { overlaps, backward, obstructions, incomplete: incomplete || missingEndpoint };
}

export function compareGraphLayout(base: NodeGraph, draft: NodeGraph, basePorts: CardSource, draftPorts: CardSource) {
  if (!withinLayoutLimit(base) || !withinLayoutLimit(draft)) return;
  const before = inspectLayout(base, basePorts);
  const after = inspectLayout(draft, draftPorts);
  const added = (key: 'overlaps' | 'backward' | 'obstructions') =>
    [...after[key]].filter((id) => !before[key].has(id)).length;
  return {
    overlaps: added('overlaps'),
    backward: added('backward'),
    obstructions: added('obstructions'),
    incomplete: before.incomplete || after.incomplete,
  };
}
