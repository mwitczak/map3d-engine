import { checkDeckLayers, checkDeckOptions } from './check.js';
import { ROAD_LIFT } from './raised.js';
import { BED_LIFT } from './tracks.js';

/** The form of the packed data, so that a page and a worker of different versions do not misread one another. */
const FORMAT = 1;
/** Surfaces at one place that are not further apart than this in height are one level. */
const LEVEL = 1;
/** Metres beyond its edges that a triangle still counts. It closes the seams between surfaces, and triangles that are
 * narrower are left out. */
const SEAM = 0.002;
const CELL = 4;
const HYSTERESIS = 1;
/** Cells grow beyond the wanted size where there would be more than this. */
const MAX_CELLS = 2 ** 20;

/** What stands on a street or beside it, by the end of the mesh name. Walls have no area from above and undersides
 * face down, so only things with a top of their own are here. */
const notStreet = new Set(['handrail', 'tunnel-portal', 'tunnel-mouth', 'piers']);
const roleOf = mesh => mesh.id.slice(mesh.id.lastIndexOf('/') + 1);

/** At one level a street counts before a track, and both before the ground. */
const GROUND = 0, TRACK = 1, STREET = 2;
const kinds = ['ground', 'track', 'street'];

/** Calls `visit` with each cell that a triangle touches. */
function eachCell(grid, vertices, a, b, c, visit) {
  const { left, bottom, cell, columns, rows } = grid;
  const x = [vertices[3 * a], vertices[3 * b], vertices[3 * c]];
  const y = [vertices[3 * a + 1], vertices[3 * b + 1], vertices[3 * c + 1]];
  const clamp = (v, count) => Math.max(0, Math.min(count - 1, Math.floor(v / cell)));
  const col0 = clamp(Math.min(...x) - SEAM - left, columns), col1 = clamp(Math.max(...x) + SEAM - left, columns);
  const row0 = clamp(Math.min(...y) - SEAM - bottom, rows), row1 = clamp(Math.max(...y) + SEAM - bottom, rows);
  const half = cell / 2;
  // For each edge, how far the middle of a cell can lie outside it while the cell still touches the triangle.
  const edges = [0, 1, 2].map(i => {
    const j = (i + 1) % 3;
    const dx = x[j] - x[i], dy = y[j] - y[i];
    return { x: x[i], y: y[i], dx, dy, reach: -half * (Math.abs(dx) + Math.abs(dy)) - 2 * SEAM * Math.hypot(dx, dy) };
  });
  for (let row = row0; row <= row1; row++)
    for (let col = col0; col <= col1; col++) {
      const u = left + (col + 0.5) * cell, v = bottom + (row + 0.5) * cell;
      if (edges.every(e => e.dx * (v - e.y) - e.dy * (u - e.x) >= e.reach)) visit(row * columns + col);
    }
}

/** The triangles that can carry a wheel, with their vertices in the precision in which they are drawn. */
function collect(streets, tracks, railLift) {
  const vertices = [], triangles = [], owners = [], layers = [];
  const add = ({ meshes, level = 0 }, kind, lift, wanted) => {
    const layer = layers.push({ kind, level }) - 1;
    for (const mesh of meshes) {
      if (!wanted(roleOf(mesh))) continue;
      const places = new Map();
      const place = i => {
        let k = places.get(i);
        if (k === undefined) {
          places.set(i, (k = vertices.length / 3));
          const [x, y, z] = mesh.vertices[i];
          vertices.push(Math.fround(x), Math.fround(y), Math.fround(z + lift));
        }
        return k;
      };
      for (let i = 0; i < mesh.indices.length; i += 3) {
        const [a, b, c] = [0, 1, 2].map(j => mesh.vertices[mesh.indices[i + j]].map(Math.fround));
        const twice = (b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1]);
        const longest = Math.max(Math.hypot(b[0] - a[0], b[1] - a[1]), Math.hypot(c[0] - b[0], c[1] - b[1]), Math.hypot(a[0] - c[0], a[1] - c[1]));
        if (!(twice > SEAM * longest)) continue;
        for (let j = 0; j < 3; j++) triangles.push(place(mesh.indices[i + j]));
        owners.push(layer);
      }
    }
  };
  for (const layer of streets) add(layer, 'street', 0, role => !notStreet.has(role));
  // The wheels of a train run on the rails, but its middle is between them. So the bed counts as high as the rails.
  for (const layer of tracks) add(layer, 'track', railLift, role => role === 'bed');
  return { vertices: Float32Array.from(vertices), triangles: Uint32Array.from(triangles), owners: Uint32Array.from(owners), layers };
}

/** Indexes the meshes of streets and tracks by place, for the height of what a vehicle stands on. */
export function buildDeckSurface(streets = [], tracks = [], options = {}) {
  checkDeckLayers(streets, 'streets');
  checkDeckLayers(tracks, 'tracks');
  checkDeckOptions(options, tracks.length > 0);
  const { cellSize = CELL, hysteresis = HYSTERESIS, railHeight = 0 } = options;
  const { vertices, triangles, owners, layers } = collect(streets, tracks, ROAD_LIFT + railHeight - BED_LIFT);

  let left = Infinity, bottom = Infinity, right = -Infinity, top = -Infinity;
  for (let i = 0; i < vertices.length; i += 3) {
    left = Math.min(left, vertices[i]);
    right = Math.max(right, vertices[i]);
    bottom = Math.min(bottom, vertices[i + 1]);
    top = Math.max(top, vertices[i + 1]);
  }
  const grid = { left: 0, bottom: 0, cell: cellSize, columns: 0, rows: 0 };
  if (owners.length) {
    const width = right - left + 2 * SEAM, height = top - bottom + 2 * SEAM;
    const cells = () => Math.ceil(width / grid.cell) * Math.ceil(height / grid.cell);
    while (cells() > MAX_CELLS) grid.cell *= 1.25;
    Object.assign(grid, { left: left - SEAM, bottom: bottom - SEAM, columns: Math.ceil(width / grid.cell), rows: Math.ceil(height / grid.cell) });
  }

  // The triangles of cell i are items[starts[i]] up to items[starts[i + 1]].
  const starts = new Uint32Array(grid.columns * grid.rows + 1);
  const each = visit => {
    for (let t = 0; t < owners.length; t++)
      eachCell(grid, vertices, triangles[3 * t], triangles[3 * t + 1], triangles[3 * t + 2], cell => visit(cell, t));
  };
  each(cell => starts[cell + 1]++);
  for (let i = 1; i < starts.length; i++) starts[i] += starts[i - 1];
  const items = new Uint32Array(starts.at(-1));
  const next = starts.slice();
  each((cell, t) => (items[next[cell]++] = t));
  return new DeckSurface({ format: FORMAT, ...grid, hysteresis, layers, vertices, triangles, owners, starts, items });
}

const buffers = { vertices: Float32Array, triangles: Uint32Array, owners: Uint32Array, starts: Uint32Array, items: Uint32Array };

function checkPacked(packed) {
  if (packed?.format !== FORMAT) throw new TypeError(`DeckSurface: the packed data must have the format ${FORMAT}`);
  for (const [name, type] of Object.entries(buffers))
    if (!(packed[name] instanceof type)) throw new TypeError(`DeckSurface: ${name} must be a ${type.name}`);
  const { columns, rows, triangles, owners, starts, items } = packed;
  if (starts.length !== columns * rows + 1 || items.length !== starts.at(-1) || triangles.length !== 3 * owners.length)
    throw new TypeError('DeckSurface: the packed data is not complete, or its buffers were transferred');
}

/** Heights of streets and tracks on several levels. */
export class DeckSurface {
  #data;
  // What the last search found at its place, the ground first, with -1 for its face. Reused by the next search.
  #heights = [];
  #ranks = [];
  #faces = [];

  constructor(packed) {
    checkPacked(packed);
    const { transfer, ...data } = packed;
    this.#data = data;
  }

  static fromTransfer(packed) {
    return new DeckSurface(packed);
  }

  pack() {
    this.#checkAttached();
    const data = this.#data;
    return { ...data, transfer: [...new Set(Object.keys(buffers).map(name => data[name].buffer))] };
  }

  contactHeight(x, y, refZ, groundHeight, probe) {
    return this.#heights[this.#probe(x, y, refZ, groundHeight, probe)];
  }

  wheelTilt(x, y, yaw, wheelbase, trackWidth, refZ, groundHeight, probe) {
    if (!Number.isFinite(yaw)) throw new RangeError('DeckSurface: yaw must be a finite number');
    if (!(wheelbase > 0 && wheelbase < Infinity && trackWidth > 0 && trackWidth < Infinity))
      throw new RangeError('DeckSurface: wheelbase and trackWidth must be positive numbers');
    const found = this.#probe(x, y, refZ, groundHeight, probe);
    const middle = this.#heights[found];
    const [dx, dy] = this.#slope(this.#faces[found]);
    const cos = Math.cos(yaw), sin = Math.sin(yaw);
    // A wheel over the edge of a bridge has nothing below it on this level. It stays in the plane of the middle.
    const wheel = (right, ahead) => {
      const u = cos * right - sin * ahead, v = sin * right + cos * ahead;
      const plane = middle + dx * u + dy * v;
      const height = this.#heights[this.#search(x + u, y + v, plane, groundHeight, probe?.on)];
      return Math.abs(height - plane) <= LEVEL ? height : plane;
    };
    const w = trackWidth / 2, l = wheelbase / 2;
    const frontRight = wheel(w, l), frontLeft = wheel(-w, l), rearRight = wheel(w, -l), rearLeft = wheel(-w, -l);
    const across = (frontRight - frontLeft + rearRight - rearLeft) / (2 * trackWidth);
    const along = (frontRight - rearRight + frontLeft - rearLeft) / (2 * wheelbase);
    return {
      height: (frontRight + frontLeft + rearRight + rearLeft) / 4,
      pitch: Math.atan2(along, Math.hypot(1, across)),
      roll: -Math.atan(across),
    };
  }

  #checkAttached() {
    // Even an empty surface has one start, but a buffer that was transferred has no length.
    if (!this.#data.starts.length) throw new Error('DeckSurface: its buffers were transferred, so only the receiver can use them');
  }

  /** Searches from where the probe was before and writes down what it finds. */
  #probe(x, y, refZ, groundHeight, probe) {
    const found = this.#search(x, y, refZ, groundHeight, probe?.on, probe?.height);
    if (!probe) return found;
    const face = this.#faces[found];
    probe.height = this.#heights[found];
    probe.kind = kinds[this.#ranks[found]];
    if (face < 0) probe.level = probe.normal = undefined;
    else {
      const [dx, dy] = this.#slope(face);
      const length = Math.hypot(dx, dy, 1);
      probe.level = this.#data.layers[this.#data.owners[face]].level;
      probe.normal = [-dx / length, -dy / length, 1 / length];
    }
    return found;
  }

  /** Which of the heights at a place belongs to a vehicle at `refZ` that stood at `last` before. */
  #search(x, y, refZ, groundHeight, on, last) {
    this.#checkAttached();
    if (!(Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(refZ))) throw new RangeError('DeckSurface: the place and refZ must be finite numbers');
    if (on !== undefined && on !== 'street' && on !== 'track') throw new TypeError('DeckSurface: on must be street or track');
    // The function can ask this surface as well, so it comes before the lists are in use.
    const ground = typeof groundHeight === 'function' ? groundHeight(x, y, refZ) : groundHeight;
    if (!Number.isFinite(ground)) throw new RangeError('DeckSurface: groundHeight must be or give a finite number');
    const heights = this.#heights, ranks = this.#ranks, faces = this.#faces;
    heights.length = ranks.length = faces.length = 0;
    heights.push(ground);
    ranks.push(GROUND);
    faces.push(-1);
    this.#collect(x, y, on);

    let best = -1, held = -1;
    for (let i = 0; i < heights.length; i++) {
      if (this.#hidden(i)) continue;
      if (best < 0 || Math.abs(heights[i] - refZ) < Math.abs(heights[best] - refZ)) best = i;
      const moved = Math.abs(heights[i] - last);
      if (moved <= LEVEL && (held < 0 || moved < Math.abs(heights[held] - last))) held = i;
    }
    return held >= 0 && Math.abs(heights[held] - refZ) <= Math.abs(heights[best] - refZ) + this.#data.hysteresis ? held : best;
  }

  /** Lists all surfaces at a place. */
  #collect(x, y, on) {
    const { left, bottom, cell, columns, rows, layers, vertices, triangles, owners, starts, items } = this.#data;
    const col = Math.floor((x - left) / cell), row = Math.floor((y - bottom) / cell);
    if (col < 0 || row < 0 || col >= columns || row >= rows) return;
    for (let i = starts[row * columns + col], end = starts[row * columns + col + 1]; i < end; i++) {
      const face = items[i], { kind } = layers[owners[face]];
      if (on !== undefined && kind !== on) continue;
      const a = 3 * triangles[3 * face], b = 3 * triangles[3 * face + 1], c = 3 * triangles[3 * face + 2];
      if (!beside(vertices, a, b, x, y) || !beside(vertices, b, c, x, y) || !beside(vertices, c, a, x, y)) continue;
      const [dx, dy] = this.#slope(face);
      this.#heights.push(vertices[a + 2] + dx * (x - vertices[a]) + dy * (y - vertices[a + 1]));
      this.#ranks.push(kind === 'street' ? STREET : TRACK);
      this.#faces.push(face);
    }
  }

  /** Whether another surface of the same level lies on this one. */
  #hidden(i) {
    const heights = this.#heights, ranks = this.#ranks;
    for (let j = 0; j < heights.length; j++) {
      if (Math.abs(heights[j] - heights[i]) > LEVEL) continue;
      if (ranks[j] > ranks[i] || (ranks[j] === ranks[i] && heights[j] > heights[i])) return true;
    }
    return false;
  }

  /** Metres that a triangle rises for each metre to the east and to the north. */
  #slope(face) {
    if (face < 0) return [0, 0];
    const { vertices: v, triangles } = this.#data;
    const a = 3 * triangles[3 * face], b = 3 * triangles[3 * face + 1], c = 3 * triangles[3 * face + 2];
    const ux = v[b] - v[a], uy = v[b + 1] - v[a + 1], uz = v[b + 2] - v[a + 2];
    const wx = v[c] - v[a], wy = v[c + 1] - v[a + 1], wz = v[c + 2] - v[a + 2];
    const twice = ux * wy - wx * uy;
    return [(uz * wy - wz * uy) / twice, (ux * wz - wx * uz) / twice];
  }
}

/** Whether a place is on the inner side of an edge, or on its seam. */
function beside(v, a, b, x, y) {
  const dx = v[b] - v[a], dy = v[b + 1] - v[a + 1];
  const cross = dx * (y - v[a + 1]) - dy * (x - v[a]);
  return cross >= 0 || cross * cross <= SEAM * SEAM * (dx * dx + dy * dy);
}
