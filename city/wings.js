import { split } from './shape.js';
import { earcut } from './earcut.js';

const EPS = 1e-7;
const snap = n => Math.abs(n) < EPS ? 0 : n;

export function broken(planes, rise, bend) {
  if (!bend) return planes;
  const { run: q, rise: b } = bend;
  const lower = b / q, upper = (1 - b) / (1 - q);
  return planes.flatMap(f => [p => lower * f(p), p => rise * (b - upper * q) + upper * f(p)]);
}

// In the coordinates of the principal walls, enumerate maximal solid rectangles.
// Their union is the building. A hole contributes four inner eaves, not a lid.
function rectangles(rings) {
  const values = axis => rings.flat().map(p => p[axis]).sort((a, b) => a - b).filter((x, i, v) => !i || x - v[i - 1] > EPS);
  const x = values(0), y = values(1), w = x.length - 1, h = y.length - 1;
  if (w * h <= 1 || w > 16 || h > 16) return;
  const solid = (u, v) => {
    let hit = false;
    for (const ring of rings) {
      let a = ring.at(-1);
      for (const b of ring) {
        if (a[1] > v !== b[1] > v && a[0] > u) hit = !hit;
        a = b;
      }
    }
    return hit;
  };
  const mask = x.slice(1).map((u, i) => y.slice(1).map((v, j) => solid((x[i] + u) / 2, (y[j] + v) / 2)));
  const strip = (i, bottom, top, all) => {
    if (i < 0 || i >= w) return false;
    for (let j = bottom; j < top; j++) if (mask[i][j] !== all) return !all;
    return all;
  };
  const result = [];
  for (let left = 0; left < w; ++left) {
    const run = Array(h).fill(true);
    for (let right = left + 1; right <= w; ++right) {
      for (let j = 0; j < h; ++j) run[j] &&= mask[right - 1][j];
      for (let bottom = 0; bottom < h; ++bottom) {
        if (!run[bottom]) continue;
        let top = bottom + 1;
        while (run[top]) ++top;
        if (!strip(left - 1, bottom, top, true) && !strip(right, bottom, top, true)) {
          const outside = j => !mask.slice(left, right).some(column => column[j]);
          const u = x[right] - x[left], v = y[top] - y[bottom];
          result.push({
            l: x[left], r: x[right], b: y[bottom], t: y[top], run: Math.min(u, v) / 2,
            // A gable can terminate only at an entirely exposed end. An end at a
            // junction tapers to zero so the adjacent slopes meet continuously.
            ends: [u > v && !strip(left - 1, bottom, top, false), u > v && !strip(right, bottom, top, false),
              v > u && outside(bottom - 1), v > u && outside(top)],
          });
        }
        bottom = top - 1;
      }
    }
  }
  if (result.length > 1 && result.length <= 12) return result;
}

function patch(box, shape, slope, bend) {
  const { l, r, b, t, ends, run } = box;
  const rise = slope * run;
  const sides = [p => p[0] - l, p => r - p[0], p => p[1] - b, p => t - p[1]];
  const planes = sides.flatMap((f, i) => {
    if (shape === 'gabled' && ends[i]) return [];
    if (shape === 'halfHipped' && ends[i]) return [p => rise * 0.55 + slope * f(p)];
    return [p => slope * f(p)];
  });
  return { corners: [[l, b], [r, b], [r, t], [l, t]], sides, planes: broken(planes, rise, bend) };
}

function area(points) {
  let sum = 0;
  const [x, y] = points[0];
  for (let i = 2; i < points.length; ++i) {
    const [a, b] = points[i - 1], [c, d] = points[i];
    sum += (a - x) * (d - y) - (b - y) * (c - x);
  }
  return sum / 2;
}

const solid = polygon => polygon.length >= 3 && area(polygon) > 1e-9;

// Remove the convex region where every plane of a second wing is higher.
// Equal coplanar pieces belong to the first wing only.
function subtract(poly, f, other, first) {
  let inside = poly;
  const outside = [];
  const cuts = [
    ...other.sides.map(side => p => snap(-side(p))),
    ...other.planes.map(g => p => snap(f(p) - g(p))),
  ];
  for (const cut of cuts) {
    if (inside.every(p => cut(p) === 0)) {
      if (first) return [poly];
      continue;
    }
    const [low, high] = split(inside, cut, 0);
    if (!solid(low)) return [poly];
    if (solid(high)) outside.push(high);
    inside = low;
  }
  return outside;
}

function orthogonal(paths) {
  return paths.every(ring => ring.every(([x, y], i) => {
    const [u, v] = ring.at(i - 1);
    return Math.min(Math.abs(x - u), Math.abs(y - v)) < EPS && Math.max(Math.abs(x - u), Math.abs(y - v)) > EPS;
  }));
}

// Coordinates in the survey are independent centimetres. Estimate the
// common rotation from all walls (a quarter turn is equivalent), then
// coalesce only coordinates whose spread can be explained by that rounding.
function rectify(paths) {
  let u = 0, v = 0;
  for (const ring of paths) for (const [i, [x, y]] of ring.entries()) {
    const [a, b] = ring.at(i - 1), dx = x - a, dy = y - b;
    const angle = 4 * Math.atan2(dy, dx), weight = dx * dx + dy * dy;
    u += Math.cos(angle) * weight;
    v += Math.sin(angle) * weight;
  }
  const angle = Math.atan2(v, u) / 4;
  if (Math.abs(angle) > 0.005) return;
  const c = Math.cos(angle), s = Math.sin(angle);
  const aligned = paths.map(r => r.map(([x, y]) => [x * c + y * s, y * c - x * s]));
  for (const axis of [0, 1]) {
    const points = aligned.flat().sort((a, b) => a[axis] - b[axis]);
    for (let i = 0, j; i < points.length; i = j) {
      j = i + 1;
      while (j < points.length && points[j][axis] - points[i][axis] <= 0.02) ++j;
      const mean = (points[i][axis] + points[j - 1][axis]) / 2;
      for (let k = i; k < j; ++k) points[k][axis] = mean;
    }
  }
  if (orthogonal(aligned)) return aligned;
}

function barycentric([a, b, c]) {
  const x = b[0] - a[0], y = b[1] - a[1], u = c[0] - a[0], v = c[1] - a[1];
  const det = x * v - y * u;
  return p => {
    const dx = p[0] - a[0], dy = p[1] - a[1];
    const i = (dx * v - dy * u) / det, j = (dy * x - dx * y) / det;
    return [1 - i - j, i, j];
  };
}

function interpolate([a, b, c], [, i, j]) {
  return [a[0] + (b[0] - a[0]) * i + (c[0] - a[0]) * j, a[1] + (b[1] - a[1]) * i + (c[1] - a[1]) * j];
}

// Piecewise affine correspondence. Each patch of the ideal roof is clipped
// to this triangulation before it moves back to the exact measured outline.
// Adjacent facets, wall tops and the height function then agree on every edge.
function surveyMap(paths, rings) {
  const grid = paths.flat(), measured = rings.flat(), holes = [];
  let n = 0;
  for (const r of paths) { if (n) holes.push(n); n += r.length; }
  const indices = earcut(grid.flat(), holes), triangles = [];
  for (let i = 0; i < indices.length; i += 3) {
    const ids = indices.slice(i, i + 3);
    const src = ids.map(j => grid[j]), dst = ids.map(j => measured[j]);
    if (!solid(src) || !solid(dst)) return;
    const from = barycentric(src), to = barycentric(dst);
    triangles.push({ src, dst, from, to });
  }
  return {
    emit(poly, f, facets) {
      for (const { dst, from } of triangles) {
        let piece = poly;
        for (let k = 0; k < 3 && piece.length >= 3; ++k)
          piece = split(piece, p => from(p)[k], 0)[1];
        if (solid(piece)) facets.push(piece.map(p => [...interpolate(dst, from(p)), Math.max(0, f(p))]));
      }
    },
    grid(point) {
      for (const { src, to } of triangles) {
        const w = to(point);
        if (w.every(v => v >= -1e-9)) return interpolate(src, w);
      }
    },
  };
}

/** The upper envelope of the wing roofs produces ridges, hips and re-entrant valleys.
 * Irregular or very complex plans keep the ordinary triangulated roof. */
export function wingProfile(rings, frame, shape, rise, bend, maxSlope = Infinity) {
  if (rings[0].length <= 4 && rings.length === 1 || rings.reduce((n, r) => n + r.length, 0) > 64) return;
  const { ux, uy, along, across, u0, v0 } = frame;
  const local = p => [along(p) - u0, across(p) - v0];
  const world = ([x, y]) => [(u0 + x) * ux - (v0 + y) * uy, (u0 + x) * uy + (v0 + y) * ux];
  const raw = rings.map(r => r.map(local));
  const paths = orthogonal(raw) ? raw : rectify(raw);
  if (!paths) return;
  const boxes = rectangles(paths);
  if (!boxes) return;
  const survey = paths !== raw && surveyMap(paths, rings);
  if (paths !== raw && !survey) return;
  const run = Math.max(...boxes.map(b => b.run));
  const slope = Math.min(maxSlope, rise / run);
  const wings = boxes.map(box => patch(box, shape, slope, bend));
  const facets = [];
  for (const [i, wing] of wings.entries()) {
    for (const f of wing.planes) {
      let face = wing.corners;
      for (const g of wing.planes) {
        if (f !== g) face = split(face, p => snap(f(p) - g(p)), 0)[0];
        if (!solid(face)) break;
      }
      if (!solid(face)) continue;
      let pieces = [face];
      for (const [j, other] of wings.entries()) {
        if (i !== j) pieces = pieces.flatMap(poly => subtract(poly, f, other, i < j));
      }
      for (const poly of pieces) {
        if (survey) survey.emit(poly, f, facets);
        else facets.push(poly.map(p => [...world(p), Math.max(0, f(p))]));
      }
    }
  }
  const expected = raw.reduce((sum, ring) => sum + area(ring), 0);
  const actual = facets.reduce((sum, face) => sum + area(face), 0);
  if (!facets.length || Math.abs(expected - actual) > 1e-6 * expected) return;
  const height = point => {
    const p = (survey && survey.grid(point)) || local(point);
    let z = -Infinity;
    for (const wing of wings) {
      if (wing.sides.some(test => test(p) < -EPS)) continue;
      z = Math.max(z, Math.min(...wing.planes.map(f => f(p))));
    }
    // Continue the eaves slope outwards over the fascia.
    if (z === -Infinity) return Math.max(...wings.map(w => Math.min(...w.sides.map(s => slope * s(p)))));
    return Math.max(0, z);
  };
  // Clip wall tops at exactly the same vertices as the upper envelope.
  function boundary(a, b) {
    const dx = b[0] - a[0], dy = b[1] - a[1], length = Math.hypot(dx, dy);
    const cuts = [0, 1];
    if (shape !== 'hipped') for (const face of facets) for (const [x, y] of face) {
      if (Math.abs(dx * (y - a[1]) - dy * (x - a[0])) > EPS * length) continue;
      const t = (dx * (x - a[0]) + dy * (y - a[1])) / length ** 2;
      if (t > EPS && t < 1 - EPS) cuts.push(t);
    }
    return cuts.sort((a, b) => a - b).filter((v, i, a) => !i || v - a[i - 1] > EPS)
      .map(t => [a[0] + dx * t, a[1] + dy * t]);
  }
  return { height, facets, boundary, rise: slope * run };
}
