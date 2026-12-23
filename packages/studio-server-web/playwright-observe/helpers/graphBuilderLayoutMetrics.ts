// Measure the actual SVG samples independently of the builder's routing heuristics.
type Point = [number, number];
type Path = { source: string; points: Point[] };

export function crossesCard(points: Point[], box: { x: number; y: number; w: number; h: number }) {
  // Ignore grazing the edge or a single isolated sample inside it.
  const left = box.x + 4,
    right = box.x + box.w - 4,
    top = box.y + 4,
    bottom = box.y + box.h - 4;
  let count = 0;
  for (const [x, y] of points) {
    if (x > left && x < right && y > top && y < bottom && ++count === 2) return true;
  }
  return false;
}

function at(a: Point, b: Point, x: number) {
  return a[1] + ((x - a[0]) / (b[0] - a[0])) * (b[1] - a[1]);
}

// Both paths run left to right. Walk their common x intervals once. A long
// near-coincidence can obscure the origin of two unrelated signals. Branches
// leaving a common port are allowed to share their initial path.
function comparePaths(a: Path, b: Path, zoom: number) {
  let crossings = 0,
    run = 0,
    longest = 0,
    side = 0;
  for (let i = 1, j = 1; i < a.points.length && j < b.points.length; ) {
    const p = a.points[i - 1]!,
      q = a.points[i]!,
      s = b.points[j - 1]!,
      t = b.points[j]!;
    const left = Math.max(p[0], s[0]),
      right = Math.min(q[0], t[0]);
    if (left < right) {
      const start = at(p, q, left) - at(s, t, left);
      const end = at(p, q, right) - at(s, t, right);
      // Ignore subpixel jitter and tangencies at shared endpoints.
      if (Math.abs(start) > 0.25) side = Math.sign(start);
      if (Math.abs(end) > 0.25) {
        if (side && side !== Math.sign(end)) crossings++;
        side = Math.sign(end);
      }
      run = Math.max(Math.abs(start), Math.abs(end)) < 5 * zoom ? run + right - left : 0;
      longest = Math.max(longest, run);
    }
    if (q[0] <= t[0]) i++;
    if (t[0] <= q[0]) j++;
  }
  return { crossings, shared: a.source !== b.source && longest >= 120 * zoom };
}

export function measureForwardPaths(paths: Path[], zoom: number) {
  let crossings = 0,
    sharedRuns = 0;
  for (const [i, a] of paths.entries()) {
    for (let j = 0; j < i; j++) {
      const b = paths[j]!;
      if (a.points.at(-1)![0] <= b.points[0]![0] || b.points.at(-1)![0] <= a.points[0]![0]) continue;
      const result = comparePaths(a, b, zoom);
      crossings += result.crossings;
      if (result.shared) sharedRuns++;
    }
  }
  return { crossings, sharedRuns };
}
