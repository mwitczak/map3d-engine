import { frame, inside, toSegment } from './shape.js';

/** Smallest upright box `[minX, minY, maxX, maxY]` around points. */
export function bounds(points) {
  const box = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [x, y] of points) {
    if (x < box[0]) box[0] = x;
    if (y < box[1]) box[1] = y;
    if (x > box[2]) box[2] = x;
    if (y > box[3]) box[3] = y;
  }
  return box;
}

/** Distance from a point to a line of several points. */
export function toLine(x, y, line) {
  let nearest = line.length === 1 ? toSegment(x, y, line[0], line[0]) : Infinity;
  for (let i = 1; i < line.length; i++) nearest = Math.min(nearest, toSegment(x, y, line[i - 1], line[i]));
  return nearest;
}

/** Whether a point lies in an area of rings: the outline first, then its holes. */
export function insideArea(rings, x, y) {
  return rings.reduce((odd, ring) => odd !== inside(ring, x, y), false);
}

/** Box around a ring, turned along the longest edge of the ring. */
export function orientedBox(ring) {
  let longest = -1, yaw = 0;
  ring.forEach((a, i) => {
    const b = ring[(i + 1) % ring.length], length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    // Equal edges differ by rounding, and the first one must win.
    if (length > longest * (1 + 1e-9)) { longest = length; yaw = Math.atan2(b[1] - a[1], b[0] - a[0]); }
  });
  const c = Math.cos(yaw), s = Math.sin(yaw);
  const [u0, v0, u1, v1] = bounds(ring.map(([x, y]) => [x * c + y * s, y * c - x * s]));
  const u = (u0 + u1) / 2, v = (v0 + v1) / 2;
  return { at: [u * c - v * s, u * s + v * c], size: [u1 - u0, v1 - v0], yaw };
}

/** The four corners of a turned box, counterclockwise. */
export function boxRing({ at, size: [w, d], yaw }) {
  const place = frame([at[0], at[1], 0], yaw);
  return [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([i, j]) => place(i * w / 2, j * d / 2, 0).slice(0, 2));
}

/** A box over more cells than this is kept in one list instead. */
const WIDE = 1024;
/** Two cells may share a key: a query compares the boxes anyway. */
const key = (i, j) => i * 0x4000000 + j;

/** Finds items by their upright boxes, through a grid of square cells. */
export class SpatialIndex {
  #cells = new Map();
  #entries = [];
  #wide = [];
  #query = 0;

  constructor(cell = 16) {
    if (!(cell > 0 && cell < Infinity)) throw new RangeError('The cell size must be positive');
    this.cell = cell;
  }

  get size() { return this.#entries.length; }

  #range(box) {
    const [i0, j0, i1, j1] = box.map(v => Math.floor(v / this.cell));
    return { i0, j0, i1, j1, count: (i1 - i0 + 1) * (j1 - j0 + 1) };
  }

  add(item, box) {
    if (!box.every(Number.isFinite) || box[0] > box[2] || box[1] > box[3]) throw new RangeError('A box needs finite and ordered sides');
    const entry = { item, box: [...box], order: this.#entries.length, seen: 0 };
    this.#entries.push(entry);
    const { i0, j0, i1, j1, count } = this.#range(box);
    if (count > WIDE) { this.#wide.push(entry); return; }
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const k = key(i, j), cell = this.#cells.get(k);
      if (cell) cell.push(entry);
      else this.#cells.set(k, [entry]);
    }
  }

  /** Items whose boxes touch the given one, in the order in which they were added. */
  query(box) {
    const found = [], id = ++this.#query;
    const look = list => {
      for (const entry of list) {
        const b = entry.box;
        if (entry.seen === id || b[0] > box[2] || b[2] < box[0] || b[1] > box[3] || b[3] < box[1]) continue;
        entry.seen = id;
        found.push(entry);
      }
    };
    const { i0, j0, i1, j1, count } = this.#range(box);
    if (count > this.#entries.length + WIDE) look(this.#entries);
    else {
      look(this.#wide);
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
        const cell = this.#cells.get(key(i, j));
        if (cell) look(cell);
      }
    }
    return found.sort((a, b) => a.order - b.order).map(entry => entry.item);
  }

  /** Items whose boxes touch a square of `reach` metres around a point. */
  near(x, y, reach = 0) { return this.query([x - reach, y - reach, x + reach, y + reach]); }
}

/** Places that are taken, such as roads, water, buildings and trunks. */
export class Obstacles {
  #edges;
  #areas;

  constructor(cell = 16) {
    this.#edges = new SpatialIndex(cell);
    this.#areas = new SpatialIndex(cell);
  }

  #edge(a, b, radius) {
    const [x0, y0, x1, y1] = bounds([a, b]);
    this.#edges.add({ a: [a[0], a[1]], b: [b[0], b[1]], radius }, [x0 - radius, y0 - radius, x1 + radius, y1 + radius]);
  }

  circle(at, radius) { this.#edge(at, at, radius); return this; }

  /** A line of the given full width, with round ends. */
  line(points, width = 0) {
    if (points.length === 1) this.#edge(points[0], points[0], width / 2);
    for (let i = 1; i < points.length; i++) this.#edge(points[i - 1], points[i], width / 2);
    return this;
  }

  /** An area of rings: the outline first, then its holes. */
  area(rings) {
    if (!rings[0]?.length) return this;
    const copy = rings.map(ring => ring.map(([x, y]) => [x, y]));
    this.#areas.add(copy, bounds(copy.flat()));
    for (const ring of copy) ring.forEach((a, i) => this.#edge(a, ring[(i + 1) % ring.length], 0));
    return this;
  }

  /** Distance to the nearest obstacle: 0 in one, and `Infinity` if none is within `reach` metres. */
  distance(x, y, reach = Infinity) {
    if (this.#areas.near(x, y).some(rings => insideArea(rings, x, y))) return 0;
    let nearest = Infinity;
    for (const { a, b, radius } of this.#edges.near(x, y, reach)) nearest = Math.min(nearest, toSegment(x, y, a, b) - radius);
    return nearest > reach ? Infinity : Math.max(0, nearest);
  }

  /** Whether a circle of `radius` metres touches no obstacle. */
  free(x, y, radius = 0) { return this.distance(x, y, radius) > radius; }
}
