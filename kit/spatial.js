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

/** Shortest ground distance to the polyline, or Infinity for an empty line. */
export function toLine(x, y, line) {
  let nearest = line.length === 1 ? toSegment(x, y, line[0], line[0]) : Infinity;
  for (let i = 1; i < line.length; i++) nearest = Math.min(nearest, toSegment(x, y, line[i - 1], line[i]));
  return nearest;
}

/** Supply the outline before the holes. Uses the even-odd rule. */
export function insideArea(rings, x, y) {
  return rings.reduce((odd, ring) => odd !== inside(ring, x, y), false);
}

/** Box around a ring, turned along the longest edge of the ring. */
export function orientedBox(ring) {
  let longest = -1, yaw = 0;
  ring.forEach((a, i) => {
    const b = ring[(i + 1) % ring.length], length = Math.hypot(b[0] - a[0], b[1] - a[1]);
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

const WIDE = 1024;
const key = (i, j) => i * 0x4000000 + j;
const visitNear = Symbol('visitNear');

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

  add(item, box) {
    if (!box.every(Number.isFinite) || box[0] > box[2] || box[1] > box[3]) throw new RangeError('A box needs finite and ordered sides');
    const entry = { item, box: [box[0], box[1], box[2], box[3]], order: this.#entries.length, seen: 0 };
    this.#entries.push(entry);
    const inv = 1 / this.cell;
    const i0 = Math.floor(box[0] * inv), j0 = Math.floor(box[1] * inv);
    const i1 = Math.floor(box[2] * inv), j1 = Math.floor(box[3] * inv);
    if ((i1 - i0 + 1) * (j1 - j0 + 1) > WIDE) { this.#wide.push(entry); return; }
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const k = key(i, j);
      let cell = this.#cells.get(k);
      if (cell) cell.push(entry);
      else this.#cells.set(k, [entry]);
    }
  }

  [visitNear](x0, y0, x1, y1, fn) {
    const id = ++this.#query;
    const scan = list => {
      for (let m = 0; m < list.length; m++) {
        const entry = list[m], b = entry.box;
        if (entry.seen === id || b[0] > x1 || b[2] < x0 || b[1] > y1 || b[3] < y0) continue;
        entry.seen = id;
        if (fn(entry.item) === true) return true;
      }
      return false;
    };
    const inv = 1 / this.cell;
    const i0 = Math.floor(x0 * inv), j0 = Math.floor(y0 * inv);
    const i1 = Math.floor(x1 * inv), j1 = Math.floor(y1 * inv);
    if ((i1 - i0 + 1) * (j1 - j0 + 1) > this.#entries.length + WIDE) return scan(this.#entries);
    if (this.#wide.length && scan(this.#wide)) return true;
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const cell = this.#cells.get(key(i, j));
      if (cell && scan(cell)) return true;
    }
    return false;
  }

  /** Touching boxes count as matches. Results follow insertion order. */
  query(box) {
    const x0 = box[0], y0 = box[1], x1 = box[2], y1 = box[3];
    const found = [], id = ++this.#query;
    const inv = 1 / this.cell;
    const i0 = Math.floor(x0 * inv), j0 = Math.floor(y0 * inv);
    const i1 = Math.floor(x1 * inv), j1 = Math.floor(y1 * inv);
    if ((i1 - i0 + 1) * (j1 - j0 + 1) > this.#entries.length + WIDE) {
      const list = this.#entries;
      for (let m = 0; m < list.length; m++) {
        const entry = list[m], b = entry.box;
        if (b[0] > x1 || b[2] < x0 || b[1] > y1 || b[3] < y0) continue;
        found.push(entry);
      }
    } else {
      const wide = this.#wide;
      for (let m = 0; m < wide.length; m++) {
        const entry = wide[m], b = entry.box;
        if (entry.seen === id || b[0] > x1 || b[2] < x0 || b[1] > y1 || b[3] < y0) continue;
        entry.seen = id;
        found.push(entry);
      }
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
        const cell = this.#cells.get(key(i, j));
        if (!cell) continue;
        for (let m = 0; m < cell.length; m++) {
          const entry = cell[m], b = entry.box;
          if (entry.seen === id || b[0] > x1 || b[2] < x0 || b[1] > y1 || b[3] < y0) continue;
          entry.seen = id;
          found.push(entry);
        }
      }
    }
    const len = found.length;
    if (len > 1) found.sort((a, b) => a.order - b.order);
    for (let m = 0; m < len; m++) found[m] = found[m].item;
    return found;
  }

  /** Items whose boxes touch a square of `reach` metres around a point. */
  near(x, y, reach = 0) { return this.query([x - reach, y - reach, x + reach, y + reach]); }
}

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

  /** Supply the outline before the holes. */
  area(rings) {
    if (!rings[0]?.length) return this;
    const copy = rings.map(ring => ring.map(([x, y]) => [x, y]));
    this.#areas.add(copy, bounds(copy.flat()));
    for (const ring of copy) ring.forEach((a, i) => this.#edge(a, ring[(i + 1) % ring.length], 0));
    return this;
  }

  /** Distance in metres. Returns 0 inside an obstacle or Infinity if none is within `reach`. */
  distance(x, y, reach = Infinity) {
    if (this.#areas.size && this.#areas[visitNear](x, y, x, y, rings => insideArea(rings, x, y))) return 0;
    let nearest = Infinity;
    if (this.#edges.size) {
      this.#edges[visitNear](x - reach, y - reach, x + reach, y + reach, ({ a, b, radius }) => {
        const d = toSegment(x, y, a, b) - radius;
        if (d < nearest) nearest = d;
        return false;
      });
    }
    return nearest > reach ? Infinity : Math.max(0, nearest);
  }

  /** Whether a circle of `radius` metres touches no obstacle. */
  free(x, y, radius = 0) { return this.distance(x, y, radius) > radius; }
}
