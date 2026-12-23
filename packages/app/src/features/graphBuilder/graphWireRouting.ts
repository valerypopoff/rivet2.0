import type { ChartNode, NodeConnection, NodeId } from '@valerypopoff/rivet2-core';
import { portY, type CardGeometry } from './graphGeometry.js';

export const HORIZONTAL_GAP = 120;
export const VERTICAL_GAP = 144;
export const COLLISION_PADDING = 24;
export type PositionedNode = { id: NodeId; x: number; y: number; width: number; height: number };
type Point = { x: number; y: number };
type WirePath = { start: Point; end: Point; bend?: Point };

export function intersectsRow(y: number, height: number, other: { y: number; height: number }) {
  return y + height + COLLISION_PADDING > other.y && y < other.y + other.height + COLLISION_PADDING;
}
export function overlaps(left: PositionedNode, right: PositionedNode): boolean {
  return (
    left.x < right.x + right.width + COLLISION_PADDING &&
    left.x + left.width + COLLISION_PADDING > right.x &&
    intersectsRow(left.y, left.height, right)
  );
}

// Forward wires are scaled copies of the same cubic with both handles at
// the midpoint. Invert x(t) once instead of solving it per card per trial.
const steps = 1024;
const heights = Float64Array.from({ length: steps + 1 }, (_, i) => {
  const x = i / steps;
  let t = x;
  for (let j = 0; j < 3; j++) {
    // Newton's method. The derivative stays between 0.75 and 1.5.
    t -= (t * (1.5 - 1.5 * t + t * t) - x) / (1.5 - 3 * t + 3 * t * t);
  }
  return t * t * (3 - 2 * t);
});
function curveY(start: Point, end: Point, x: number) {
  if (x <= start.x) return start.y;
  if (x >= end.x) return end.y;
  const scaled = ((x - start.x) / (end.x - start.x)) * steps;
  const i = Math.min(steps - 1, Math.floor(scaled));
  const y = heights[i]! + (heights[i + 1]! - heights[i]!) * (scaled - i);
  return start.y + (end.y - start.y) * y;
}

export function endpoints(wire: NodeConnection, nodes: Map<NodeId, ChartNode>, cards: Map<NodeId, CardGeometry>) {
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
  if (
    box.x + box.width <= a.x ||
    box.x >= b.x ||
    Math.max(a.y, b.y) < box.y - padding ||
    Math.min(a.y, b.y) > box.y + box.height + padding
  )
    return false;
  const left = curveY(a, b, box.x - padding);
  const right = curveY(a, b, box.x + box.width + padding);
  return Math.max(left, right) >= box.y - padding && Math.min(left, right) <= box.y + box.height + padding;
}

type SearchBudget = { remaining: number };
function routeWire(
  start: Point,
  end: Point,
  boxes: PositionedNode[],
  budget: SearchBudget,
  pending = 1,
): Point | undefined {
  // Even adjacent columns can have a wider sibling in the wire's path.
  if (end.x <= start.x || budget.remaining <= 0) return;
  const between = boxes.filter((b) => b.x + b.width > start.x && b.x < end.x);
  if (!between.some((box) => crosses(start, end, box, 12))) return;

  // Aim for the gaps on either side of obstructions, including on long wires
  // where a fixed percentage of the span can land inside a column.
  const mid = (start.x + end.x) / 2;
  const xs = new Set([mid, start.x + 62, end.x - 62]);
  const levels = new Set([start.y, end.y, (start.y + end.y) / 2]);
  for (const box of between) {
    xs.add(box.x - 60);
    xs.add(box.x);
    xs.add(box.x + box.width);
    xs.add(box.x + box.width / 2);
    xs.add(box.x + box.width + 60);
    for (const gap of [COLLISION_PADDING, VERTICAL_GAP / 2, HORIZONTAL_GAP]) {
      levels.add(box.y - gap);
      levels.add(box.y + box.height + gap);
    }
  }
  // Minimize obstructions first, then distance. A wide path beats a tight
  // one even when both miss all cards. The direct wire wins equal scores.
  const wide = -1;
  let best: Point | undefined;
  let fewest = between.filter((box) => crosses(start, end, box, 3)).length;
  let bestCost = 0;
  // Share the remaining work across pending wires. On a very wide graph
  // one horizontal sweep alone could otherwise consume every attempt.
  const limit = Math.min(2048, Math.floor(budget.remaining / (pending * between.length)));
  const perLevel = Math.max(3, Math.floor(limit / 8));
  const candidates = xs.size <= perLevel ? xs : [...xs].slice(0, perLevel);
  let attempts = 0;
  for (const y of levels) {
    const distance = Math.abs(start.y - y) + Math.abs(end.y - y);
    if (distance > Math.abs(start.y - end.y) + 1600 || (fewest === wide && distance >= bestCost)) continue;
    candidateLoop: for (const candidate of candidates) {
      const x = Math.round(candidate);
      if (x <= start.x || x >= end.x) continue;
      if (++attempts > limit) return best;
      budget.remaining -= between.length;
      const cost = distance + Math.abs(x - mid) * 0.08 + Math.abs(y - curveY(start, end, x)) * 0.2;
      if (fewest === wide && cost >= bestCost) continue;
      const point = { x, y: Math.round(y) };
      let hits = wide;
      for (const box of between) {
        if (!crosses(start, point, box, 12) && !crosses(point, end, box, 12)) continue;
        if (fewest === wide) continue candidateLoop;
        if (hits === wide) hits = 0;
        if (crosses(start, point, box, 3) || crosses(point, end, box, 3)) hits++;
        if (hits > fewest || (hits === fewest && cost >= bestCost)) continue candidateLoop;
      }
      fewest = hits;
      bestCost = cost;
      best = point;
    }
  }
  return best;
}

// Project a retained wire onto the new card's x range. Forward cubic paths
// are monotone, so the two edge heights give the complete forbidden band.
export function retainedBands(candidate: PositionedNode, paths: readonly WirePath[]) {
  const bands: { y: number; height: number }[] = [];
  const left = candidate.x - COLLISION_PADDING,
    right = candidate.x + candidate.width + COLLISION_PADDING;
  function add(y1: number, y2: number) {
    bands.push({ y: Math.min(y1, y2), height: Math.abs(y1 - y2) });
  }
  function reserve(a: Point, b: Point) {
    if (a.x <= b.x) {
      if (b.x > left && a.x < right) add(curveY(a, b, left), curveY(a, b, right));
      return;
    }
    // The editor draws two turns outside the endpoints and a flat bridge
    // between them. Only reserve a turn where its control hull overlaps.
    const middle = (a.y + b.y) / 2;
    const handle = Math.abs(a.y - b.y) * 0.6;
    if (a.x < right && a.x + handle > left) add(a.y, middle);
    if (a.x > left && b.x < right) add(middle, middle);
    if (b.x > left && b.x - handle < right) add(middle, b.y);
  }
  for (const { start, end, bend } of paths) {
    reserve(start, bend ?? end);
    if (bend) reserve(bend, end);
  }
  return bands;
}

export function crossesCard({ start, end, bend }: WirePath, box: PositionedNode, padding: number) {
  return crosses(start, bend ?? end, box, padding) || (!!bend && crosses(bend, end, box, padding));
}

// Resolve each new wire once. Keep its chosen bend while exploring small
// column shifts, unless that bend would now send the wire through a card.
export type PlacedWire = WirePath & { wire: NodeConnection };
type Route = PlacedWire & { blocked: PositionedNode[] };

function obstructions(path: WirePath, boxes: PositionedNode[]) {
  return boxes.filter((box) => crossesCard(path, box, 3));
}

export function routeNewWires(
  wires: NodeConnection[],
  nodes: Map<NodeId, ChartNode>,
  cards: Map<NodeId, CardGeometry>,
  boxes: PositionedNode[],
  columns: PositionedNode[][],
  retained: PlacedWire[],
) {
  // Charge candidate/card pairs across the graph, including rejected trials.
  // Stop on deterministic work counts so a slow client gets the same layout.
  const budget = { remaining: 12_000_000 };
  const routes: Route[] = [];
  for (const [index, wire] of wires.entries()) {
    const { start, end } = endpoints(wire, nodes, cards);
    delete wire.bendPoint;
    if (end.x <= start.x) continue;
    const bend = routeWire(start, end, boxes, budget, wires.length - index);
    const path = { start, end, bend };
    routes.push({ wire, ...path, blocked: obstructions(path, boxes) });
  }

  if (columns.length && routes.some((r) => r.blocked.length)) {
    improvePlacement(columns, boxes, routes, retained, budget);
    for (const box of columns.flat()) nodes.get(box.id)!.visualData.y = box.y;
  }
  refineBends(routes, retained, boxes, budget);
  for (const route of routes) if (route.bend) route.wire.bendPoint = route.bend;
}

const detour = ({ start, end, bend }: WirePath) =>
  bend ? Math.abs(start.y - bend.y) + Math.abs(end.y - bend.y) : Math.abs(end.y - start.y);

// Shifting an entire column preserves the flow and ordering within it. Evaluate
// all affected wires together, even those that only pass through the column.
function tryShift(
  column: PositionedNode[],
  offset: number,
  others: PositionedNode[],
  affected: Route[],
  retained: PlacedWire[],
  budget: SearchBudget,
) {
  const moved = column.map((b) => ({ ...b, y: b.y + offset }));
  for (const box of moved) {
    if (
      others.some((b) => overlaps(b, box)) ||
      retainedBands(box, retained).some((b) => intersectsRow(box.y, box.height, b))
    )
      return;
  }
  const trial = [...others, ...moved];
  const ids = new Set(column.map((b) => b.id));
  const shift = (pt: Point, id: NodeId) => (ids.has(id) ? { x: pt.x, y: pt.y + offset } : pt);
  const paths: Route[] = [];
  let gain = 0,
    cost = 0;
  for (const route of affected) {
    const { wire } = route;
    const start = shift(route.start, wire.outputNodeId),
      end = shift(route.end, wire.inputNodeId);
    let bend = route.bend;
    const wasClear = !route.blocked.length && start === route.start && end === route.end;
    const obstacles = wasClear ? moved : trial;
    budget.remaining -= obstacles.length;
    if (budget.remaining <= 0) return;
    let blocked = obstructions({ start, end, bend }, obstacles);
    if (blocked.length) {
      const alternative = routeWire(start, end, trial, budget);
      const hits = obstructions({ start, end, bend: alternative }, trial);
      if (hits.length < blocked.length) {
        bend = alternative;
        blocked = hits;
      }
    }
    // Never trade an old obstruction for one behind a different card.
    if (blocked.some((b) => !route.blocked.some((old) => old.id === b.id))) return;
    if (route.blocked.length && !blocked.length) gain++;
    const next = { wire, start, end, bend, blocked };
    cost += detour(next) - detour(route);
    paths.push(next);
  }
  if (gain) return { offset, gain, cost, paths };
}

function improvePlacement(
  columns: PositionedNode[][],
  boxes: PositionedNode[],
  routes: Route[],
  retained: PlacedWire[],
  budget: SearchBudget,
) {
  const top = Math.min(...boxes.map((b) => b.y)),
    bottom = Math.max(...boxes.map((b) => b.y + b.height));
  const step = VERTICAL_GAP / 3;
  for (let pass = 0; pass < 2; pass++) {
    let changed = false;
    for (const column of columns) {
      if (budget.remaining <= 0) return;
      const left = column[0]!.x,
        right = Math.max(...column.map((b) => b.x + b.width));
      const affected = routes.filter((r) => r.start.x <= right && r.end.x >= left);
      if (!affected.some((r) => r.blocked.length)) continue;
      const others = boxes.filter((b) => !column.includes(b));
      const min = top - Math.min(...column.map((b) => b.y));
      const max = bottom - Math.max(...column.map((b) => b.y + b.height));
      let best: ReturnType<typeof tryShift>;
      // Stay inside the original height. Prefer the smallest displacement on ties.
      for (let distance = step; distance <= 2 * VERTICAL_GAP; distance += step) {
        for (const offset of [-distance, distance]) {
          if (offset < min || offset > max) continue;
          if (budget.remaining <= 0) break;
          const trial = tryShift(column, offset, others, affected, retained, budget);
          if (trial && (!best || trial.gain > best.gain || (trial.gain === best.gain && trial.cost < best.cost)))
            best = trial;
        }
      }
      if (!best) continue;
      for (const box of column) box.y += best.offset;
      for (const [i, path] of best.paths.entries()) Object.assign(affected[i]!, path);
      changed = true;
    }
    if (!changed) break;
  }
}

function heightAt(path: WirePath, x: number) {
  const { start, end, bend } = path;
  return bend && x > bend.x ? curveY(bend, end, x) : curveY(start, bend ?? end, x);
}

// A long shared stretch can look like a single signal. Only intentionally
// fanned-out wires from the same output may share a path. For clear alternatives
// prefer fewer crossings, then the smallest adjustment.
function crossingCost(path: PlacedWire, peers: PlacedWire[], budget: SearchBudget) {
  let crossings = 0;
  for (const other of peers) {
    if (other.wire === path.wire) continue;
    const from = Math.max(path.start.x, other.start.x),
      to = Math.min(path.end.x, other.end.x);
    if (to <= from) continue;
    const related = path.wire.outputNodeId === other.wire.outputNodeId && path.wire.outputId === other.wire.outputId;
    // Keep the sampling pitch stable and include the final partial interval.
    const step = Math.max(32, (to - from) / 96);
    const samples = Math.min(96, Math.ceil((to - from) / step));
    let last = 0;
    let nearStart: number | undefined;
    budget.remaining -= samples + 1;
    if (budget.remaining <= 0) return Infinity;
    for (let i = 0; i <= samples; i++) {
      const x = i === samples ? to : from + i * step;
      const d = heightAt(path, x) - heightAt(other, x);
      if (last * d < 0) crossings++;
      // A sample exactly on the intersection still separates two sides.
      if (d !== 0) last = d;
      if (related || Math.abs(d) >= 6) nearStart = undefined;
      else {
        nearStart ??= x;
        if (x - nearStart >= 96) return Infinity;
      }
    }
  }
  return crossings;
}

function refineBends(routes: Route[], retained: PlacedWire[], boxes: PositionedNode[], budget: SearchBudget) {
  const peers = [
    ...routes,
    ...retained.filter((r) => r.start.x < r.end.x && (!r.bend || (r.start.x < r.bend.x && r.bend.x < r.end.x))),
  ];
  for (const path of routes) {
    if (budget.remaining <= 0) return;
    if (!path.bend || path.blocked.length) continue;
    let best = crossingCost(path, peers, budget);
    // A column shift can open a direct route. Drop the bend when that
    // preserves clearance and does not introduce more crossings.
    const direct = { ...path, bend: undefined };
    if (!boxes.some((box) => crossesCard(direct, box, 12))) {
      const cost = crossingCost(direct, peers, budget);
      if (Number.isFinite(cost) && cost <= best) {
        path.bend = undefined;
        continue;
      }
    }
    const bend = path.bend;
    for (const dy of [-12, 12, -24, 24, -36, 36]) {
      if (best === 0 || budget.remaining <= 0) break;
      const next = { ...path, bend: { x: bend.x, y: bend.y + dy } };
      if (boxes.some((box) => crossesCard(next, box, 6))) continue;
      const score = crossingCost(next, peers, budget);
      if (score < best) {
        best = score;
        path.bend = next.bend;
      }
    }
  }
}
