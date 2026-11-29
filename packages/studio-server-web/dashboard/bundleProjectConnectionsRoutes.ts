import type { ElkPoint } from 'elkjs/lib/elk-api';
import type { ProjectConnectionsLayout } from './bundleProjectConnectionsLayout';

type Segment = { a: ElkPoint; b: ElkPoint };
const epsilon = 1e-5;
const near = (a: number, b: number) => Math.abs(a - b) < epsilon;
const between = (value: number, a: number, b: number, margin = 0) =>
  value > Math.min(a, b) + margin && value < Math.max(a, b) - margin;
const segments = (points: ElkPoint[]): Segment[] => points.slice(1).map((b, i) => ({ a: points[i]!, b }));
const length = (points: ElkPoint[]) =>
  segments(points).reduce((sum, { a, b }) => sum + Math.abs(a.x - b.x) + Math.abs(a.y - b.y), 0);

function tidy(points: ElkPoint[]) {
  const result: ElkPoint[] = [];
  for (const point of points) {
    if (result.length && near(result.at(-1)!.x, point.x) && near(result.at(-1)!.y, point.y)) continue;
    while (result.length > 1) {
      const a = result.at(-2)!,
        b = result.at(-1)!;
      if (!(near(a.x, b.x) && near(b.x, point.x)) && !(near(a.y, b.y) && near(b.y, point.y))) break;
      result.pop();
    }
    result.push(point);
  }
  return result;
}

const direction = (a: ElkPoint, b: ElkPoint) => `${Math.sign(b.x - a.x)},${Math.sign(b.y - a.y)}`;

/** Remove local detours only; keep ELK's cards, ports and distinct connections. */
export function simplifyProjectConnectionRoutes(layout: ProjectConnectionsLayout): ProjectConnectionsLayout {
  const edges = layout.edges.map((edge) => ({ ...edge, sections: edge.sections.map((section) => ({ ...section })) }));
  const boxes = layout.groups.flatMap((group) => [
    ...group.nodes.map((node) => ({ ...node, x: node.x + group.x, y: node.y + group.y })),
    // Reserve the visible cluster title, not the entire cluster boundary.
    { id: '', x: group.x + 12, y: group.y + 8, width: Math.min(140, group.width - 24), height: 24 },
  ]);
  const routes = edges.map((edge) => edge.sections.flatMap((section) => segments(section.points)));
  // A large map keeps its valid ELK routes once this optional cleanup budget is spent.
  let budget = 100_000;
  const contacts = (points: ElkPoint[], index: number) => {
    const crossings = new Map<number, Set<string>>(),
      touches = new Set<string>();
    let overlap = false;
    const own = segments(points);
    for (const [part, s] of own.entries())
      for (let j = 0; j < routes.length; j++) {
        // Adjacent parts share a bend; nonadjacent parts must not gain self-intersections.
        for (const other of j === index ? own.slice(part + 2) : routes[j]!) {
          if (--budget < 0) return;
          const horizontal = near(s.a.y, s.b.y),
            otherHorizontal = near(other.a.y, other.b.y);
          if (horizontal === otherHorizontal) {
            const aligned = horizontal ? near(s.a.y, other.a.y) : near(s.a.x, other.a.x);
            const start = horizontal
              ? Math.max(Math.min(s.a.x, s.b.x), Math.min(other.a.x, other.b.x))
              : Math.max(Math.min(s.a.y, s.b.y), Math.min(other.a.y, other.b.y));
            const end = horizontal
              ? Math.min(Math.max(s.a.x, s.b.x), Math.max(other.a.x, other.b.x))
              : Math.min(Math.max(s.a.y, s.b.y), Math.max(other.a.y, other.b.y));
            if (aligned && end > start + epsilon) overlap = true;
            else if (aligned && near(end, start)) {
              const x = horizontal ? start : s.a.x,
                y = horizontal ? s.a.y : start;
              touches.add(`${j}:${x.toFixed(4)}:${y.toFixed(4)}`);
            }
            continue;
          }
          const h = horizontal ? s : other,
            v = horizontal ? other : s;
          const x = v.a.x,
            y = h.a.y;
          if (!between(x, h.a.x, h.b.x, -epsilon) || !between(y, v.a.y, v.b.y, -epsilon)) continue;
          const key = `${j}:${x.toFixed(4)}:${y.toFixed(4)}`;
          if (between(x, h.a.x, h.b.x, epsilon) && between(y, v.a.y, v.b.y, epsilon)) {
            const values = crossings.get(j) ?? new Set<string>();
            values.add(key);
            crossings.set(j, values);
          } else touches.add(key);
        }
      }
    return { crossings, touches, overlap };
  };
  for (const [index, edge] of edges.entries()) {
    // Multi-section routes can contain junctions; leave their topology to ELK.
    if (edge.sections.length !== 1 || edge.sections[0]!.points.length < 4) continue;
    let points = edge.sections[0]!.points;
    let before = contacts(points, index);
    if (!before) break;
    for (let i = 0; i + 3 < points.length; i++) {
      const a = points[i]!,
        b = points[i + 3]!;
      for (const corner of [
        { x: a.x, y: b.y },
        { x: b.x, y: a.y },
      ]) {
        const candidate = tidy([...points.slice(0, i + 1), corner, ...points.slice(i + 3)]);
        if (candidate.length < 2 || candidate.length >= points.length || length(candidate) > length(points) + epsilon)
          continue;
        if (
          direction(candidate[0]!, candidate[1]!) !== direction(points[0]!, points[1]!) ||
          direction(candidate.at(-2)!, candidate.at(-1)!) !== direction(points.at(-2)!, points.at(-1)!)
        )
          continue;
        let blocked = false;
        collision: for (const { a, b } of segments(candidate))
          for (const box of boxes) {
            if (--budget < 0) return { ...layout, edges };
            const pad = box.id === edge.from || box.id === edge.to ? 0 : 6;
            if (
              near(a.y, b.y)
                ? between(a.y, box.y - pad, box.y + box.height + pad) &&
                  Math.max(a.x, b.x) > box.x - pad &&
                  Math.min(a.x, b.x) < box.x + box.width + pad
                : between(a.x, box.x - pad, box.x + box.width + pad) &&
                  Math.max(a.y, b.y) > box.y - pad &&
                  Math.min(a.y, b.y) < box.y + box.height + pad
            ) {
              blocked = true;
              break collision;
            }
          }
        if (blocked) continue;
        const after = contacts(candidate, index);
        if (!after) return { ...layout, edges };
        if (
          after.overlap ||
          [...after.touches].some((key) => !before!.touches.has(key)) ||
          [...after.crossings].some(([other, values]) => values.size > (before!.crossings.get(other)?.size ?? 0))
        )
          continue;
        points = candidate;
        before = after;
        edge.sections[0]!.points = points;
        routes[index] = segments(points);
        i = -1;
        break;
      }
    }
  }
  return { ...layout, edges };
}
