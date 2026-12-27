/** How far windows stand out of their wall. */
export const OPENING_OFFSET = 0.045;

/** Free spans of a canonical face at one vertical interval, in metres along it. */
export function exposedSpans(face, length, bottom, top) {
  if (face.role === 'party') return [];
  const hidden = [...face.coveredIntervals];
  for (const o of face.obstructions) if (o.bottom < top && o.top > bottom) hidden.push(o.interval);
  const spans = [];
  let from = 0;
  for (const [a, b] of hidden.sort((a, b) => a[0] - b[0])) {
    if (a > from) spans.push([from, Math.min(length, a)]);
    from = Math.max(from, b);
  }
  if (from < length) spans.push([from, length]);
  return spans;
}
/** Streets farther than this from an entrance are not faced. */
export const STREET_REACH = 26;

/** Whether the segment from `a` to `b` crosses the ring, or else lies inside or outside it. */
function contact(ring, a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  let prev = ring.at(-1);
  let hit = false;
  for (const p of ring) {
    const x = p[0] - prev[0], y = p[1] - prev[1];
    if (prev[1] > a[1] !== p[1] > a[1] && a[0] < prev[0] + (x * (a[1] - prev[1])) / y) hit = !hit;
    const det = dx * y - dy * x;
    if (Math.abs(det) > 1e-10) {
      const px = prev[0] - a[0], py = prev[1] - a[1];
      const u = (px * y - py * x) / det, v = (px * dy - py * dx) / det;
      if (u >= 0 && u <= 1 && v >= 0 && v <= 1) return 'crossing';
    }
    prev = p;
  }
  return hit ? 'inside' : 'outside';
}

/**
 * Height ranges of the other buildings that cover the whole opening from `a` to
 * `b`. Each roof is the lower envelope of affine planes, so its minimum over a
 * segment is at an end.
 */
export function coveringWalls(solids, a, b) {
  const ranges = [];
  for (const { rings, bottom, profile } of solids) {
    if (!rings.every((ring, i) => contact(ring, a, b) === (i === 0 ? 'inside' : 'outside'))) continue;
    let rise = profile.planes.length ? Infinity : 0;
    for (const plane of profile.planes) rise = Math.min(rise, plane(a), plane(b));
    ranges.push({ bottom, top: profile.eaves + rise });
  }
  return ranges;
}

export const buried = (walls, low, high) => walls.some(w => w.bottom <= low - 0.01 && w.top >= high + 0.01);

/**
 * The edge of a counter-clockwise outline that has the entrance: a free one
 * that faces the nearest street, else the longest free one. -1 if none is free.
 */
export function streetFront(outer, context, bayWidth, base, height, windowWidth, ribbon) {
  let best = -1, distance = Infinity, longest = 0;
  for (let i = 0; i < outer.length; i++) {
    const [x, y] = outer[i], [u, v] = outer[(i + 1) % outer.length];
    const length = Math.hypot(u - x, v - y);
    const bays = Math.floor(length / bayWidth);
    if (!bays) continue;
    const ux = (u - x) / length, uy = (v - y) / length;
    const centre = ((Math.floor(bays / 2) + 0.5) * length) / bays;
    const mx = x + ux * centre + uy * OPENING_OFFSET, my = y + uy * centre - ux * OPENING_OFFSET;
    const half = ribbon ? (length / bays) * 0.48 : windowWidth / 2;
    const start = [mx - ux * half, my - uy * half], end = [mx + ux * half, my + uy * half];
    if (context.buildings.some(({ rings, bottom, profile }) =>
      bottom < base + height && profile.eaves > base + 0.04 &&
      rings.every((r, j) => contact(r, start, end) !== (j === 0 ? 'outside' : 'inside')))) continue;
    let nearest = Infinity;
    for (const { a, b } of context.streets) {
      const dx = b[0] - a[0], dy = b[1] - a[1], l = dx * dx + dy * dy;
      if (!l) continue;
      const t = Math.max(0, Math.min(1, ((mx - a[0]) * dx + (my - a[1]) * dy) / l));
      const rx = a[0] + t * dx - mx, ry = a[1] + t * dy - my;
      const d = Math.hypot(rx, ry);
      if (d > STREET_REACH || rx * uy - ry * ux <= d * 0.35) continue;
      if (d < 10 || Math.abs(dx * ux + dy * uy) > 0.5 * Math.sqrt(l)) nearest = Math.min(nearest, d);
    }
    if (nearest < distance || (nearest === distance && length > longest)) {
      best = i;
      distance = nearest;
      longest = length;
    }
  }
  return best;
}
