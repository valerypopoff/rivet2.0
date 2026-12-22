import type { ChartNode, NodeConnection, NodeId, NodeGraph } from '@valerypopoff/rivet2-core';
import { measureCards, portY, type CardGeometry, type PortResolver } from './graphGeometry.js';

const DEFAULT_NODE_HEIGHT = 180;
const HORIZONTAL_GAP = 120;
const VERTICAL_GAP = 104;
const COLLISION_PADDING = 24;

type PositionedNode = {
  id: NodeId;
  x: number;
  y: number;
  width: number;
  height: number;
};

function median(values: readonly number[]): number | undefined {
  if (values.length === 0) {
    return undefined;
  }
  const sorted = [...values].sort((left, right) => left - right);
  const midpoint = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[midpoint - 1]! + sorted[midpoint]!) / 2 : sorted[midpoint]!;
}

function overlaps(left: PositionedNode, right: PositionedNode): boolean {
  return (
    left.x < right.x + right.width + COLLISION_PADDING &&
    left.x + left.width + COLLISION_PADDING > right.x &&
    left.y < right.y + right.height + COLLISION_PADDING &&
    left.y + left.height + COLLISION_PADDING > right.y
  );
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

function findCollisionFreeY(candidate: PositionedNode, occupied: readonly PositionedNode[]): number {
  const step = candidate.height + VERTICAL_GAP;
  let y = candidate.y;
  const maximumAttempts = occupied.length + 1;
  for (let attempt = 0; attempt < maximumAttempts; attempt += 1) {
    const positioned = { ...candidate, y };
    if (!occupied.some((other) => overlaps(positioned, other))) {
      return y;
    }
    y += step;
  }

  return occupied.reduce((bottom, node) => Math.max(bottom, node.y + node.height + VERTICAL_GAP), y);
}

// The caller owns the isolated candidate. Always derive additions from the
// graph's original nodes, including additions from earlier session edits.
export function layoutGraphBuilderCreatedNodes(base: NodeGraph, graph: NodeGraph, resolvePorts: PortResolver): void {
  const baseNodeIds = new Set(base.nodes.map((node) => node.id));
  const createdNodes = graph.nodes.filter((node) => !baseNodeIds.has(node.id));
  if (!createdNodes.length) return;

  const createdIds = new Set(createdNodes.map((node) => node.id));
  const nodesById = new Map(graph.nodes.map((node) => [node.id, node]));
  const existingNodes = graph.nodes.filter((node) => !createdIds.has(node.id));
  const cards = measureCards(graph, resolvePorts);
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

      for (const nodeId of rankedNodeIds) {
        const node = nodesById.get(nodeId)!;
        const candidate: PositionedNode = {
          id: node.id,
          x: safeCoordinate(groupBaseX + offsets[rank]!),
          y: safeCoordinate(nextY),
          width: nodeWidth(node),
          height: nodeHeight(node),
        };
        candidate.y = safeCoordinate(findCollisionFreeY(candidate, occupied));
        node.visualData.x = candidate.x;
        node.visualData.y = candidate.y;
        occupied.push(candidate);
        nextY = candidate.y + candidate.height + VERTICAL_GAP;
      }
    }
  }

  // Only generated-to-generated edges are ours to route. Recompute them
  // after each batch so an old bend cannot be stranded inside a new node.
  if (occupied.length <= 256 && edges.length <= 512) {
    for (const wire of edges) {
      delete wire.bendPoint;
      const { start, end } = endpoints(wire, nodesById, cards);
      const bend = routeWire(start, end, occupied);
      if (bend) wire.bendPoint = bend;
    }
  }
}

type Point = { x: number; y: number };

// The editor draws forward cubic wires with both handles at the midpoint.
// Their y is monotone, so testing the two sides of a card is sufficient.
function curveY(start: Point, end: Point, x: number) {
  if (x <= start.x) return start.y;
  if (x >= end.x) return end.y;
  const fraction = (x - start.x) / (end.x - start.x);
  let lo = 0,
    hi = 1;
  for (let i = 0; i < 10; i++) {
    const t = (lo + hi) / 2;
    if (t * (1.5 - 1.5 * t + t * t) < fraction) lo = t;
    else hi = t;
  }
  const t = (lo + hi) / 2;
  return start.y + (end.y - start.y) * t * t * (3 - 2 * t);
}

function endpoints(wire: NodeConnection, nodes: Map<NodeId, ChartNode>, cards: Map<NodeId, CardGeometry>) {
  const from = nodes.get(wire.outputNodeId)!.visualData;
  const to = nodes.get(wire.inputNodeId)!.visualData;
  const source = cards.get(wire.outputNodeId)!;
  const target = cards.get(wire.inputNodeId)!;
  return {
    start: { x: from.x + source.width, y: from.y + portY(source, 'outputs', wire.outputId) },
    end: { x: to.x, y: to.y + portY(target, 'inputs', wire.inputId) },
  };
}

function crosses(a: Point, b: Point, box: PositionedNode, padding: number) {
  if (box.x + box.width <= a.x || box.x >= b.x) return false;
  const left = curveY(a, b, box.x - padding);
  const right = curveY(a, b, box.x + box.width + padding);
  return Math.max(left, right) >= box.y - padding && Math.min(left, right) <= box.y + box.height + padding;
}

function routeWire(start: Point, end: Point, boxes: PositionedNode[]): Point | undefined {
  if (end.x - start.x < 2 * HORIZONTAL_GAP) return;
  const between = boxes.filter((b) => b.x + b.width > start.x && b.x < end.x);
  if (!between.some((box) => crosses(start, end, box, 12))) return;

  // Aim for the gaps on either side of obstructions, including on long wires
  // where a fixed percentage of the span can land inside a column.
  const mid = (start.x + end.x) / 2;
  const xs = new Set([mid, start.x + 62, end.x - 62]);
  const levels = new Set([start.y, end.y]);
  for (const box of between) {
    xs.add(box.x - 60);
    xs.add(box.x + box.width + 60);
    levels.add(box.y - 40);
    levels.add(box.y + box.height + 40);
  }
  let best: Point | undefined;
  let score = Infinity;
  let attempts = 0;
  for (const y of levels) {
    const distance = Math.abs(start.y - y) + Math.abs(end.y - y);
    if (distance > Math.abs(start.y - end.y) + 1600 || distance > score) continue;
    for (const x of xs) {
      if (x <= start.x || x >= end.x) continue;
      if (++attempts > 2048) return best;
      const cost = distance + Math.abs(x - mid) * 0.08 + Math.abs(y - curveY(start, end, x)) * 0.2;
      if (cost >= score) continue;
      const point = { x: Math.round(x), y: Math.round(y) };
      if (between.some((box) => crosses(start, point, box, 12) || crosses(point, end, box, 12))) continue;
      score = cost;
      best = point;
    }
  }
  return best;
}

// Use the same card and path estimates as layout. Only report forward wires,
// never treat the estimate as a render or block a valid draft on a warning.
export function estimateObstructions(graph: NodeGraph, added: Set<NodeId>, resolve: PortResolver) {
  if (graph.nodes.length > 256 || graph.connections.length > 512) return;
  const cards = measureCards(graph, resolve);
  const nodes = new Map(graph.nodes.map((n) => [n.id, n]));
  const boxes = graph.nodes.map((n) => ({
    id: n.id,
    x: n.visualData.x,
    y: n.visualData.y,
    width: cards.get(n.id)!.width,
    height: cards.get(n.id)!.height,
  }));
  return graph.connections.filter((w) => {
    if (!added.has(w.outputNodeId) && !added.has(w.inputNodeId)) return false;
    const { start, end } = endpoints(w, nodes, cards);
    if (start.x >= end.x) return false;
    const bend = w.bendPoint;
    return boxes.some(
      (box) =>
        box.id !== w.outputNodeId &&
        box.id !== w.inputNodeId &&
        (bend ? crosses(start, bend, box, -4) || crosses(bend, end, box, -4) : crosses(start, end, box, -4)),
    );
  }).length;
}
