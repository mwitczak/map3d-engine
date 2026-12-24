import { earcut } from './earcut.js';
import { GeometryLimitError, split } from './shape.js';

/** The grid lines and the diagonals along which a cell of the ground folds. */
const planes = [([x]) => x, ([, y]) => y, ([x, y]) => x - y];
const lerp = (a, b, t) => (t === 1 ? b : a + (b - a) * t);
const onGrid = n => (Math.abs(n - Math.round(n)) < 1e-9 ? Math.round(n) : n);
const along = (a, b, t) => [lerp(a[0], b[0], t), lerp(a[1], b[1], t)];

/** Height inside a cell with the corners a, b in its northern and c, d in its southern row. It folds from a to d. */
function triangleHeight(a, b, c, d, u, v) {
  if (u === 1) return lerp(b, d, v);
  if (v === 1) return lerp(c, d, u);
  if (u >= v) return a + u * (b - a) + v * (d - b);
  return a + v * (c - a) + u * (d - c);
}

/** Places this near to the border of the ground lie on it. */
const SNAP = 0.0001;
const CONTOUR_SCALE = 2 ** 18;
const toBorder = (v, min, max) => (Math.abs(v - min) <= SNAP ? min : Math.abs(v - max) <= SNAP ? max : undefined);
const snap = (v, min, max) => toBorder(v, min, max) ?? Math.round(v * CONTOUR_SCALE) / CONTOUR_SCALE;

/** Adds the places where a ring crosses a line of the border, so that both neighbours round them alike. */
function pin(ring, axis, edge) {
  let a = ring.at(-1);
  let result;
  for (let i = 0; i < ring.length; i++) {
    const b = ring[i];
    const u = a[axis] - edge;
    const v = b[axis] - edge;
    if (u * v < 0 && Math.min(Math.abs(u), Math.abs(v)) > SNAP) {
      result ??= ring.slice(0, i);
      result.push(along(a, b, u / (u - v)));
    }
    result?.push(b);
    a = b;
  }
  return result ?? ring;
}

/** Two edges can each move one snap towards the border and then half a step of a 32-bit number towards each other. */
function uncertainty(a, b) {
  const magnitude = Math.max(Math.abs(a), Math.abs(b));
  const step = 2 ** (Math.floor(Math.log2(magnitude)) - 23);
  return 2 * SNAP + step;
}

/** Twice the area of a triangle, with coordinates as `f` rounds them. */
function area(a, b, c, f) {
  return (f(b[0]) - f(a[0])) * (f(c[1]) - f(a[1])) - (f(c[0]) - f(a[0])) * (f(b[1]) - f(a[1]));
}

/** Whether four places are a convex shape. Turns it to face up. */
function convexQuad(points) {
  if (points.length !== 4) return false;
  let winding = 0;
  for (let i = 0; i < 4; i++) {
    const [x, y] = points[i];
    const [u, v] = points[(i + 1) % 4];
    const [a, b] = points[(i + 2) % 4];
    const turn = Math.sign((u - x) * (b - y) - (v - y) * (a - x));
    if (!turn || (i && winding !== turn)) return false;
    winding = turn;
  }
  if (winding > 0) points.reverse();
  return true;
}

/** Joins triangles over an edge that crosses cells, so that the cells cut one shape and not two. */
function pairTriangles(points, indices, emit) {
  const next = i => (i % 3 === 2 ? i - 2 : i + 1);
  const at = i => points[indices[i]];
  const edges = new Map();
  const paired = new Uint8Array(indices.length / 3);
  for (let i = 0; i < indices.length; i++) {
    const face = Math.floor(i / 3);
    if (paired[face]) continue;
    const a = indices[i],
      b = indices[next(i)];
    const j = edges.get(b * points.length + a);
    if (j === undefined) {
      edges.set(a * points.length + b, i);
      continue;
    }
    const other = Math.floor(j / 3);
    if (paired[other] || face === other) continue;
    const p = points[a],
      q = points[b];
    if (!planes.some(plane => Math.floor(Math.min(plane(p), plane(q))) + 1 < Math.max(plane(p), plane(q)))) continue;
    const quad = [p, at(next(next(j))), q, at(next(next(i)))];
    if (!convexQuad(quad)) continue;
    paired[face] = paired[other] = 1;
    emit(quad);
  }
  return paired;
}

/** A sheet of ground cut into cells. Surfaces and walls laid on it follow each of its triangles. Y points south. */
export class Ground {
  constructor({ columns, rows, points }, budget, profile) {
    this.columns = columns;
    this.rows = rows;
    this.points = points;
    this.budget = budget;
    this.profile = profile;
    const first = points[0], last = points.at(-1);
    this.left = first[0];
    this.top = -first[1];
    this.right = last[0];
    this.bottom = -last[1];
    this.minSpan = Math.hypot(uncertainty(this.left, this.right), uncertainty(this.top, this.bottom));
  }

  /** Its border as a polygon. */
  box() {
    const { left, top, right, bottom } = this;
    return [[[left, top], [right, top], [right, bottom], [left, bottom], [left, top]]];
  }

  level(profile) {
    return new Ground(this, this.budget, profile);
  }

  section([x, y], cut) {
    const d = cut(lerp(this.left, this.right, x / this.columns), lerp(this.top, this.bottom, y / this.rows));
    return Math.abs(d) < 1e-8 ? 0 : d;
  }

  /** Fails for a width that rounding could close. */
  checkSpan(span, where = 'Streets') {
    if (span > 0 && span <= this.minSpan)
      throw new RangeError(`${where}: a width or gap of ${span} m is too small to draw this far from the scene centre`);
  }

  /** A ring with its places rounded as every neighbour rounds them. */
  contour(ring) {
    ring = pin(pin(ring, 0, this.left), 0, this.right);
    ring = pin(pin(ring, 1, this.top), 1, this.bottom);
    return ring.map(([x, y]) => [snap(x, this.left, this.right), snap(y, this.top, this.bottom)]);
  }

  /** A place in cells from the north-west corner. */
  grid([x, y]) {
    const { left, top, right, bottom } = this;
    function coordinate(value, min, max, cells) {
      const exact = onGrid(((value - min) / (max - min)) * cells);
      if (Number.isInteger(exact)) return exact;
      // Rounding here could push a hole over the edge around it, and then triangles overlap.
      return (((toBorder(value, min, max) ?? value) - min) / (max - min)) * cells;
    }
    return [coordinate(x, left, right, this.columns), coordinate(y, top, bottom, this.rows)];
  }

  height(x, y) {
    const z = this.sample(
      ((x - this.left) / (this.right - this.left)) * this.columns,
      ((y - this.top) / (this.bottom - this.top)) * this.rows
    );
    return this.profile?.height(x, y, z) ?? z;
  }

  sample(x, y, out) {
    const { columns, rows, points } = this;
    x = onGrid(x);
    y = onGrid(y);
    const col = Math.max(0, Math.min(columns - 1, Math.floor(x)));
    const row = Math.max(0, Math.min(rows - 1, Math.floor(y)));
    const i = row * (columns + 1) + col;
    const a = points[i], b = points[i + 1], c = points[i + columns + 1], d = points[i + columns + 2];
    const u = Math.max(0, Math.min(1, x - col));
    const v = Math.max(0, Math.min(1, y - row));
    if (out) {
      out[0] = lerp(a[0], b[0], u);
      out[1] = lerp(a[1], c[1], v);
    }
    return triangleHeight(a[2], b[2], c[2], d[2], u, v);
  }

  point([x, y], lift) {
    const point = [0, 0, 0];
    const base = this.sample(x, y, point);
    point[2] = (this.profile?.height(point[0], -point[1], base) ?? base) + lift;
    return point;
  }

  reserve(count) {
    this.budget.left -= count;
    if (this.budget.left < 0) throw new GeometryLimitError(`${this.budget.where}: more indices than the limit`);
  }

  /** Adds a convex ring, cut along the folds of the ground. */
  face(mesh, ring, lift, axis) {
    if (ring.length < 3) return;
    const plane = planes[axis];
    if (plane) {
      const values = ring.map(plane);
      const end = Math.max(...values);
      for (let k = Math.floor(Math.min(...values)) + 1; k < end; k++) {
        const [low, high] = split(ring, plane, k);
        this.face(mesh, low, lift, axis + 1);
        ring = high;
      }
      this.face(mesh, ring, lift, axis + 1);
      return;
    }
    const cuts = this.profile?.cuts;
    if (cuts) {
      for (let i = axis - planes.length; i < cuts.length; i++) {
        const f = p => this.section(p, cuts[i]);
        if (!ring.some(p => f(p) < 0) || !ring.some(p => f(p) > 0)) continue;
        const [low, high] = split(ring, f, 0);
        this.face(mesh, low, lift, planes.length + i + 1);
        ring = high;
      }
    }
    this.reserve(3 * (ring.length - 2));
    const start = mesh.vertices.length;
    for (const p of ring) mesh.vertices.push(this.point(p, lift));
    const v = mesh.vertices;
    for (let i = start + 2; i < v.length; i++) {
      const a = v[start];
      const b = v[i - 1];
      const c = v[i];
      if (area(a, b, c, Number) > 0 && area(a, b, c, Math.fround) > 0) mesh.indices.push(start, i - 1, i);
    }
  }

  /** Adds a rectangular block of whole ground cells along the NW-to-SE fold without clipping. */
  groundBlock(mesh, col0, row0, span, lift = 0) {
    const col1 = Math.min(this.columns, col0 + span);
    const row1 = Math.min(this.rows, row0 + span);
    if (col1 <= col0 || row1 <= row0) return;
    const cols = col1 - col0 + 1;
    const start = mesh.vertices.length;
    for (let r = row0; r <= row1; r++) {
      for (let c = col0; c <= col1; c++) mesh.vertices.push(this.point([c, r], lift));
    }
    for (let r = 0; r < row1 - row0; r++) {
      for (let c = 0; c < col1 - col0; c++) {
        this.reserve(6);
        const nw = start + r * cols + c;
        const ne = nw + 1;
        const sw = nw + cols;
        const se = sw + 1;
        mesh.indices.push(nw, sw, se, nw, se, ne);
      }
    }
  }

  /** Adds polygons `lift` above the ground. */
  fill(mesh, polygons, lift) {
    for (const polygon of polygons) {
      const points = [];
      const holes = [];
      for (const ring of polygon) {
        if (points.length) holes.push(points.length);
        for (const p of ring.slice(0, -1)) points.push(this.grid(p));
      }
      if ((!this.profile || this.profile.linear) && !holes.length && convexQuad(points)) {
        this.face(mesh, points, lift, 0);
        continue;
      }
      const indices = earcut(
        points.flatMap(([x, y]) => [x, -y]),
        holes
      );
      const paired =
        (!this.profile || this.profile.linear) && indices.length > 3
          ? pairTriangles(points, indices, ring => this.face(mesh, ring, lift, 0))
          : undefined;
      for (let i = 0; i < indices.length; i += 3) {
        if (paired?.[i / 3]) continue;
        const triangle = indices.slice(i, i + 3).map(j => points[j]);
        this.face(mesh, triangle, lift, 0);
      }
    }
  }

  /** The part of an edge inside the border, if any. */
  clip(a, b) {
    const { left, top, right, bottom } = this;
    const dx = b[0] - a[0], dy = b[1] - a[1];
    let enter = 0, exit = 1;
    for (const [p, q] of [
      [-dx, a[0] - left],
      [dx, left + (right - left) - a[0]],
      [-dy, a[1] - top],
      [dy, top + (bottom - top) - a[1]],
    ]) {
      if (p === 0) {
        if (q < 0) return;
        continue;
      }
      if (p < 0) enter = Math.max(enter, q / p);
      else exit = Math.min(exit, q / p);
      if (enter > exit) return;
    }
    return [[a[0] + enter * dx, a[1] + enter * dy], [a[0] + exit * dx, a[1] + exit * dy]];
  }

  /** Adds walls along the edges of polygons, from `low` to `high` above the ground. `high` can also be a function of
   * the place, and where it gives `low` there is no wall. An edge on the eastern or
   * southern border belongs to the neighbour. */
  walls(mesh, polygons, low, high, include, toGround = false) {
    for (const polygon of polygons)
      for (const ring of polygon) {
        for (let i = 1; i < ring.length; i++) {
          if (include && !include(ring[i - 1], ring[i])) continue;
          const edge = this.clip(ring[i - 1], ring[i]);
          if (!edge) continue;
          const a = this.grid(edge[0]);
          const b = this.grid(edge[1]);
          const cuts = [0, 1];
          for (const plane of planes) {
            const u = plane(a);
            const v = plane(b);
            if (u === v) continue;
            const start = Math.floor(Math.min(u, v)) + 1;
            for (let k = start; k < Math.max(u, v); k++) cuts.push((k - u) / (v - u));
          }
          if (this.profile) {
            for (const cut of this.profile.cuts) {
              const u = this.section(a, cut);
              const v = this.section(b, cut);
              if (u * v < 0) cuts.push(u / (u - v));
            }
          }
          cuts.sort((p, q) => p - q);
          for (let j = 1; j < cuts.length; j++) {
            const from = cuts[j - 1];
            const to = cuts[j];
            const [x, y] = along(a, b, (from + to) / 2);
            if (x < 0 || y < 0 || x >= this.columns || y >= this.rows) continue;
            const p = along(a, b, from);
            const q = along(a, b, to);
            const top = this.point(p, 0);
            const end = this.point(q, 0);
            const base = [top[0], top[1], top[2] + low];
            const tip = [end[0], end[1], end[2] + low];
            const [rise, fall] = typeof high === 'function' ? [top, end].map(([x, y]) => high(x, -y)) : [high, high];
            if (typeof high === 'function' && rise - low <= 1e-3 && fall - low <= 1e-3) continue;
            top[2] += rise;
            end[2] += fall;
            if (toGround && this.profile) {
              const a = this.sample(p[0], p[1]),
                b = this.sample(q[0], q[1]);
              if (high === low && a === base[2] && b === tip[2]) continue;
              base[2] = a;
              tip[2] = b;
            }
            if (Math.fround(base[0]) === Math.fround(tip[0]) && Math.fround(base[1]) === Math.fround(tip[1])) continue;
            this.reserve(6);
            const k = mesh.vertices.length;
            mesh.vertices.push(base, top, end, tip);
            mesh.indices.push(k, k + 1, k + 2, k, k + 2, k + 3);
          }
        }
      }
  }
}

/** Level ground between two opposite corners, as a single cell. */
export function flatGround([x0, y0], [x1, y1], height = 0) {
  const [west, east] = [Math.min(x0, x1), Math.max(x0, x1)];
  const [south, north] = [Math.min(y0, y1), Math.max(y0, y1)];
  return {
    columns: 1,
    rows: 1,
    points: [[west, north, height], [east, north, height], [west, south, height], [east, south, height]],
  };
}
