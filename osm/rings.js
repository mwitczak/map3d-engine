/** The name that `@map3d/city` gives a place by itself, so that lines meet and joints match. */
export const placeName = ([x, y]) => (Math.round(x * 100) / 100 + 0) + ',' + (Math.round(y * 100) / 100 + 0);

const same = (a, b) => a[0] === b[0] && a[1] === b[1];

/** Twice the area, positive for a ring that runs counter-clockwise. */
export function doubleArea(ring) {
  let sum = 0;
  for (let i = 0; i < ring.length; i++) {
    const [x, y] = ring[i], [u, v] = ring[(i + 1) % ring.length];
    sum += x * v - u * y;
  }
  return sum;
}

/** A ring without repeated places and without the first place at its end, or nothing if it encloses no area. */
export function cleanRing(points) {
  const ring = points.filter((p, i) => !i || !same(p, points[i - 1]));
  while (ring.length > 1 && same(ring[0], ring.at(-1))) ring.pop();
  return ring.length > 2 && Math.abs(doubleArea(ring)) > 0.02 ? ring : undefined;
}

export function inside(ring, x, y) {
  let hit = false;
  let [u, v] = ring.at(-1);
  for (const [a, b] of ring) {
    if (b > y !== v > y && x < a + ((u - a) * (y - b)) / (v - b)) hit = !hit;
    u = a;
    v = b;
  }
  return hit;
}

/** A place inside a ring: the middle of its widest part halfway up. */
export function innerPlace(ring) {
  const ys = [...new Set(ring.map(p => p[1]))].sort((a, b) => a - b);
  const middle = (ys[0] + ys.at(-1)) / 2;
  // Between two corners, so that the line through it meets none.
  const above = ys.findIndex(y => y > middle);
  const y = (ys[above - 1] + ys[above]) / 2;
  const xs = ring.flatMap(([a, b], i) => {
    const [u, v] = ring[(i + 1) % ring.length];
    return b > y !== v > y ? [a + ((u - a) * (y - b)) / (v - b)] : [];
  }).sort((a, b) => a - b);
  let best = [0, xs[0]];
  for (let i = 1; i < xs.length; i += 2) if (xs[i] - xs[i - 1] > best[0]) best = [xs[i] - xs[i - 1], (xs[i] + xs[i - 1]) / 2];
  return [best[1], y];
}

export function boxOf(points) {
  const box = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [x, y] of points) {
    box[0] = Math.min(box[0], x);
    box[1] = Math.min(box[1], y);
    box[2] = Math.max(box[2], x);
    box[3] = Math.max(box[3], y);
  }
  return box;
}

/** Joins lines that share an end into closed rings. What stays open is left out. */
export function joinRings(lines) {
  const rings = [], rest = [];
  for (const line of lines) if (line.length > 1) (same(line[0], line.at(-1)) ? rings : rest).push(line);
  while (rest.length) {
    const ring = [...rest.pop()];
    while (!same(ring[0], ring.at(-1))) {
      const end = ring.at(-1);
      const i = rest.findIndex(line => same(line[0], end) || same(line.at(-1), end));
      if (i < 0) break;
      const [line] = rest.splice(i, 1);
      ring.push(...(same(line[0], end) ? line : [...line].reverse()).slice(1));
    }
    if (same(ring[0], ring.at(-1))) rings.push(ring);
  }
  return rings.map(cleanRing).filter(Boolean);
}

/** Outer rings with the holes that lie in them. */
export function polygonsOf(outers, inners) {
  const polygons = outers.map(outer => ({ outer, holes: [], size: Math.abs(doubleArea(outer)) }));
  for (const hole of inners) {
    const [x, y] = innerPlace(hole);
    const around = polygons.filter(p => inside(p.outer, x, y)).sort((a, b) => a.size - b.size)[0];
    around?.holes.push(hole);
  }
  return polygons.map(({ outer, holes }) => ({ outer, holes }));
}

function toSegment([x, y], [ax, ay], [bx, by]) {
  const dx = bx - ax, dy = by - ay;
  const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(x - ax - t * dx, y - ay - t * dy);
}

/** The ring moved inwards, or nothing if there is no room for it. */
export function shrink(ring, distance) {
  const sign = Math.sign(doubleArea(ring));
  const edges = ring.map(([x, y], i) => {
    const [u, v] = ring[(i + 1) % ring.length], length = Math.hypot(u - x, v - y);
    return [(-sign * (v - y)) / length, (sign * (u - x)) / length];
  });
  const small = ring.map(([x, y], i) => {
    const [ax, ay] = edges.at(i - 1), [bx, by] = edges[i];
    const scale = distance / Math.max(0.2, 1 + ax * bx + ay * by);
    return [x + (ax + bx) * scale, y + (ay + by) * scale];
  });
  if (sign * doubleArea(small) < 6) return;
  const free = small.every(p => inside(ring, ...p) && ring.every((a, i) => toSegment(p, a, ring[(i + 1) % ring.length]) > distance * 0.95));
  return free ? small : undefined;
}
