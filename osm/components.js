const point = (a, b) => a[0] - b[0] || a[1] - b[1];
function compare(a, b, order) {
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    const difference = order(a[i], b[i]);
    if (difference) return difference;
  }
  return a.length - b.length;
}

const ring = (a, b) => compare(a, b, point);
function canonical(points) {
  let start = 0;
  for (let i = 1; i < points.length; i++) if (point(points[i], points[start]) < 0) start = i;
  const path = points.slice(start).concat(points.slice(0, start));
  if (point(path.at(-1), path[1]) < 0) return [path[0], ...path.slice(1).reverse()];
  return path;
}

// Numeric order is translation invariant. Ring start, winding and hole
// order are not part of a component's identity.
export function sortComponents(polygons) {
  if (polygons.length < 2) return;
  const keys = new Map(polygons.map(p => [p, [canonical(p.outer), ...p.holes.map(canonical).sort(ring)]]));
  polygons.sort((a, b) => compare(keys.get(a), keys.get(b), ring));
}

// Fraction of the parent covered by the union of ground-floor parts.
// Cut at every vertex and crossing. Within a strip each edge is linear
// and their order is fixed, so the midpoint gives the exact integral.
export function partCoverage(parent, parts) {
  if (!parts.length) return 0;
  const events = new Set(), edges = [];
  for (const [id, polygon] of [parent, ...parts].entries()) {
    for (const points of [polygon.outer, ...polygon.holes]) for (let i = 0; i < points.length; i++) {
      let [x, y] = points.at(i - 1), [u, v] = points[i];
      if (x === u) continue;
      if (x > u) { [x, u] = [u, x]; [y, v] = [v, y]; }
      events.add(x);
      events.add(u);
      edges.push({ id, x, u, y, slope: (v - y) / (u - x) });
    }
  }
  const at = (e, x) => e.y + e.slope * (x - e.x);
  edges.sort((a, b) => a.x - b.x);
  for (const [i, a] of edges.entries()) for (let j = i + 1; j < edges.length && edges[j].x < a.u; j++) {
    const b = edges[j];
    if (a.id === b.id || a.slope === b.slope) continue;
    const cross = b.x + (b.y - at(a, b.x)) / (a.slope - b.slope);
    if (cross > b.x && cross < Math.min(a.u, b.u)) events.add(cross);
  }
  const xs = [...events].sort((a, b) => a - b);
  let whole = 0, covered = 0, next = 0;
  let active = [];
  for (let i = 1; i < xs.length; i++) {
    const x = (xs[i] + xs[i - 1]) / 2, width = xs[i] - xs[i - 1];
    while (next < edges.length && edges[next].x <= xs[i - 1]) active.push(edges[next++]);
    active = active.filter(e => e.u >= xs[i]).sort((a, b) => at(a, x) - at(b, x));
    const inside = new Set();
    let last = 0;
    for (const e of active) {
      const y = at(e, x);
      if (inside.has(0)) {
        const area = (y - last) * width;
        whole += area;
        if (inside.size > 1) covered += area;
      }
      if (!inside.delete(e.id)) inside.add(e.id);
      last = y;
    }
  }
  return whole > 0 ? covered / whole : 0;
}
