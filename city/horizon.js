import { checkHeight, checkHorizon, checkHorizonOptions, checkHorizonStyle, checkLimit, checkName, checkSeed, failHorizon } from './check.js';
import { GeometryLimitError, MAX_INDICES, hash, quad, spend, surface } from './shape.js';

/** Angle between two rays that makes the outer border look round. */
const WIDEST = Math.PI / 64;
/** How far a place of the edge can lie beside a straight line that joins its neighbours. */
const STRAIGHT = 0.001;
/** Most cells of a ring. */
const MAX_CELLS = MAX_INDICES / 6;
/** Buildings and tree crowns reach this far into the ground. */
const SUNK = 0.5;
/** Lots are about this wide, at most two in a cell. */
const LOT = 45;
/** Kinds of open land that make patches where the application does not name the cover. */
const OPEN = ['meadow', 'farmland', 'grass'];

const clamp = (v, low = 0, high = 1) => Math.min(high, Math.max(low, v));
const mix = (a, b, t) => a + (b - a) * t;
const smooth = v => { const t = clamp(v); return t * t * (3 - 2 * t); };
const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
const far = (a, b) => Math.hypot(b[0] - a[0], b[1] - a[1]);

/** A number from 0 up to 1 for whole numbers, always the same one. */
function dice(seed, a, b, c = 0) {
  let h = seed ^ Math.imul(a, 0x8da6b343) ^ Math.imul(b, 0xd8163841) ^ Math.imul(c, 0xcb1ab31f);
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
  h = Math.imul(h ^ (h >>> 12), 0x297a2d39);
  return ((h ^ (h >>> 15)) >>> 0) / 2 ** 32;
}

/** Smooth noise from 0 up to 1 with bumps of about `size` metres. */
function noise(seed, size) {
  const single = (x, y, octave) => {
    const i = Math.floor(x), j = Math.floor(y), u = smooth(x - i), v = smooth(y - j);
    const row = k => mix(dice(seed, i, k, octave), dice(seed, i + 1, k, octave), u);
    return mix(row(j), row(j + 1), v);
  };
  return (x, y) => {
    const [u, v] = [x / size, y / size];
    const n = 0.7 * single(u, v, 0) + 0.3 * single(u * 1.6 - v * 1.2, u * 1.2 + v * 1.6, 1);
    return clamp(0.5 + (n - 0.5) * 1.5, 0, 1 - 1e-9);
  };
}

/** Places on the border of the hole, counterclockwise and `step` apart, without heights. */
function border(inner, center, step) {
  if (typeof inner === 'number') {
    const count = Math.max(3, Math.ceil((2 * Math.PI * inner) / step - 1e-6));
    return Array.from({ length: count }, (_, i) => {
      const angle = (2 * Math.PI * i) / count;
      return [center[0] + inner * Math.cos(angle), center[1] + inner * Math.sin(angle)];
    });
  }
  const [[west, north], [east, south]] = inner;
  const columns = Math.max(1, Math.round((east - west) / step)), rows = Math.max(1, Math.round((north - south) / step));
  // Counted from the north-western corner, as the points of a `Ground` are.
  const x = i => (i === columns ? east : west + ((east - west) * i) / columns);
  const y = j => (j === rows ? south : north - ((north - south) * j) / rows);
  const out = [];
  for (let i = 0; i < columns; i++) out.push([x(i), south]);
  for (let j = rows; j > 0; j--) out.push([east, y(j)]);
  for (let i = columns; i > 0; i--) out.push([x(i), north]);
  for (let j = 0; j < rows; j++) out.push([west, y(j)]);
  return out;
}

/** Twice the area, and the middle of the area. */
function middle(ring) {
  const o = ring[0];
  let area = 0, x = 0, y = 0;
  for (let i = 1; i + 1 < ring.length; i++) {
    const a = ring[i], b = ring[i + 1], part = cross(o, a, b);
    area += part;
    x += (part * (a[0] + b[0] - 2 * o[0])) / 3;
    y += (part * (a[1] + b[1] - 2 * o[1])) / 3;
  }
  return { area, center: [o[0] + x / area, o[1] + y / area] };
}

/** Whether every place between `from` and `to` lies on the line that joins the two. */
function straight(ring, from, to) {
  const a = ring[from], b = ring[to % ring.length], length = far(a, b);
  for (let i = from + 1; i < to; i++) if (Math.abs(cross(a, b, ring[i])) > STRAIGHT * length) return false;
  return true;
}

/** Surroundings beyond the detailed tiles: one sheet of ground from their border to a far circle, with simple
 * buildings and woods. Cells grow with the distance. Rays leave the centre through places of the inner edge, so each
 * cell lies between two rays and two rings and no cell can fold over. */
export class Horizon {
  #style;
  #seed;
  #cover;
  #town;
  #woods;
  #skirt;
  #center;
  /** For each ray its places from the inner edge outwards. */
  #rays = [];
  /** Angle of each ray, counted from the first one. */
  #angles = [];
  /** For each ray the places of the inner edge up to the next ray, with both ends. */
  #runs = [];
  /** Metres from the inner to the outer end of each ray. */
  #spans = [];
  /** How far along the rays each ring lies, from 0 to 1. */
  #rings = [0];

  constructor(shape, style, { seed = 0 } = {}) {
    checkHorizon(shape);
    checkHorizonStyle(style);
    checkSeed(seed, 'Horizon');
    const { inner, outer, height, hills = {}, town = {}, skirt = 2 } = shape;
    this.#style = style;
    this.#seed = name => hash(`${seed}:${name}`);
    this.#cover = shape.cover;
    this.#woods = shape.woods ?? 0.3;
    this.#skirt = skirt;

    let ring, center = shape.center;
    if (shape.edge) {
      ring = shape.edge.map(p => [...p]).filter((p, i, all) => far(p, all[(i + 1) % all.length]) > 0);
      if (ring.length < 3) failHorizon('edge must have three or more different places');
      const { area, center: own } = middle(ring);
      if (!area) failHorizon('edge must enclose an area');
      if (area < 0) ring.reverse();
      center ??= own;
    } else {
      center ??= typeof inner === 'number' ? [0, 0] : [(inner[0][0] + inner[1][0]) / 2, (inner[0][1] + inner[1][1]) / 2];
    }
    this.#center = center;
    const length = ring
      ? ring.reduce((sum, p, i) => sum + far(p, ring[(i + 1) % ring.length]), 0)
      : typeof inner === 'number' ? 2 * Math.PI * inner : 2 * (inner[1][0] - inner[0][0] + inner[0][1] - inner[1][1]);
    const cell = shape.cell ?? Math.max(20, length / 160);
    const step = typeof inner === 'number' ? cell : shape.step ?? cell;
    if (length / Math.min(cell, step) > MAX_CELLS) throw new GeometryLimitError('Horizon: too many cells, make cell or step larger');
    ring ??= border(inner, center, step);

    const level = shape.edge ? ring.reduce((sum, p) => sum + p[2], 0) / ring.length : 0;
    const terrain = height ? (x, y) => checkHeight(height(x, y), x, y) : () => level;
    if (!shape.edge) ring = ring.map(([x, y]) => [x, y, terrain(x, y)]);
    this.#lay(ring, cell, outer);

    const meanSpan = this.#spans.reduce((a, b) => a + b, 0) / this.#spans.length;
    const { blend = meanSpan / 3 } = shape;
    const rise = hills.height ?? (height ? 0 : meanSpan * 0.02);
    const bumps = noise(this.#seed('hills'), hills.size ?? Math.max(400, meanSpan / 4));
    this.#town = { reach: town.reach ?? meanSpan / 2, share: town.share ?? 0.6, height: town.height ?? [6, 18] };

    this.#rays = this.#rays.map(([p, [ux, uy]], k) => {
      const offset = p[2] - terrain(p[0], p[1]), span = this.#spans[k];
      return this.#rings.map((t, i) => {
        if (!i) return p;
        const d = t * span;
        const x = t === 1 ? center[0] + ux * outer : p[0] + ux * d, y = t === 1 ? center[1] + uy * outer : p[1] + uy * d;
        const fade = blend > 0 ? 1 - smooth(d / blend) : 0;
        return [x, y, terrain(x, y) + offset * fade + rise * smooth(2 * t) * bumps(x, y)];
      });
    });
  }

  /** Picks the rays and the rings. */
  #lay(ring, cell, outer) {
    const center = this.#center;
    const turn = (a, b) => Math.atan2(cross(center, a, b), (a[0] - center[0]) * (b[0] - center[0]) + (a[1] - center[1]) * (b[1] - center[1]));
    const fine = [];
    let around = 0;
    ring.forEach((a, i) => {
      const b = ring[(i + 1) % ring.length], angle = turn(a, b);
      if (!(angle > 0 && angle < Math.PI - 1e-6)) failHorizon('the whole edge must be visible from center, which lies inside it');
      around += angle;
      // Only long pieces get places in between, since the detailed ground may not have them.
      const long = far(a, b) > 2 * cell || angle > 4 * WIDEST;
      const parts = long ? Math.ceil(Math.max(far(a, b) / cell, angle / WIDEST)) : 1;
      fine.push(a);
      for (let j = 1; j < parts; j++) fine.push(a.map((v, axis) => mix(v, b[axis], j / parts)));
    });
    if (Math.abs(around - 2 * Math.PI) > 1e-3) failHorizon('edge must go around center once');
    if (!ring.every(p => outer - far(center, p) >= 1)) failHorizon('outer must reach at least a metre beyond the inner edge');

    let angle = 0;
    for (let from = 0; from < fine.length;) {
      let to = from + 1;
      const a = fine[from];
      while (to < fine.length) {
        const b = fine[(to + 1) % fine.length];
        if (far(a, b) > cell * (1 + 1e-6) || turn(a, b) > 1.5 * WIDEST || !straight(fine, from, to + 1)) break;
        to++;
      }
      const b = fine[to % fine.length], r = far(center, a);
      this.#rays.push([a, [(a[0] - center[0]) / r, (a[1] - center[1]) / r]]);
      this.#spans.push(outer - r);
      this.#angles.push(angle);
      this.#runs.push([...fine.slice(from, to), b]);
      angle += turn(a, b);
      from = to;
    }

    const count = this.#rays.length, start = outer - this.#spans.reduce((a, b) => a + b, 0) / count;
    const radii = [start];
    while (radii.at(-1) < outer) {
      if (radii.length * count > MAX_CELLS) throw new GeometryLimitError('Horizon: too many cells, make cell larger');
      const r = radii.at(-1);
      radii.push(r + Math.max(cell, (r * 2.5 * Math.PI) / count));
    }
    const last = radii.length - 1;
    this.#rings = radii.map((r, i) => (i === last ? 1 : (r - start) / (radii[last] - start)));
  }

  #next(k) {
    return this.#rays[(k + 1) % this.#rays.length];
  }

  /** The triangles of a cell, facing up. The first ring keeps every place of the inner edge. */
  #triangles(k, i) {
    const ray = this.#rays[k], next = this.#next(k);
    const b = ray[i + 1], c = next[i + 1];
    if (i) return [[ray[i], b, c], [ray[i], c, next[i]]];
    const run = this.#runs[k], half = run.length >> 1;
    const out = [];
    for (let j = 0; j + 1 < run.length; j++) {
      if (j === half) out.push([run[j], b, c]);
      out.push([run[j], j < half ? b : c, run[j + 1]]);
    }
    if (half === run.length - 1) out.push([run[half], b, c]);
    return out;
  }

  /** Ray and ring of the cell at a place, or undefined where there is none. */
  #find(x, y) {
    const p = [x, y], [cx, cy] = this.#center, [sx, sy] = this.#rays[0][0];
    let angle = Math.atan2((sx - cx) * (y - cy) - (sy - cy) * (x - cx), (sx - cx) * (x - cx) + (sy - cy) * (y - cy));
    if (angle < 0) angle += 2 * Math.PI;
    let k = 0;
    for (let high = this.#angles.length; high - k > 1;) {
      const at = (k + high) >> 1;
      if (this.#angles[at] <= angle) k = at;
      else high = at;
    }
    const ray = this.#rays[k], next = this.#next(k), last = ray.length - 1;
    /** Metres beyond a ring. */
    const beyond = i => -cross(ray[i], next[i], p) / far(ray[i], next[i]);
    if (beyond(0) < -2 * STRAIGHT || beyond(last) > 2 * STRAIGHT) return;
    let i = 0;
    for (let high = last; high - i > 1;) {
      const at = (i + high) >> 1;
      if (beyond(at) >= 0) i = at;
      else high = at;
    }
    return [k, i];
  }

  /** Height of the drawn ground, or null beside the ring. */
  height(x, y) {
    const cell = this.#find(x, y);
    if (!cell) return null;
    const p = [x, y];
    let best = -Infinity, z = null;
    for (const [a, b, c] of this.#triangles(...cell)) {
      const area = cross(a, b, c), u = cross(b, c, p) / area, v = cross(c, a, p) / area, w = 1 - u - v;
      const least = Math.min(u, v, w);
      if (least > best) [best, z] = [least, u * a[2] + v * b[2] + w * c[2]];
    }
    return z;
  }

  /** Tells the cover of a cell from its middle and its distance to the inner edge. */
  #land() {
    const { cover = {}, walls = [], canopy } = this.#style;
    if (this.#cover) {
      return (x, y) => {
        const kind = this.#cover(x, y);
        if (kind !== undefined && typeof kind !== 'string') failHorizon(`cover(${x}, ${y}) must be text or undefined`);
        return kind;
      };
    }
    const { reach, share } = this.#town;
    const town = noise(this.#seed('town'), 500), wood = noise(this.#seed('woods'), 700), open = noise(this.#seed('open'), 600);
    const patches = [undefined, ...OPEN.filter(kind => cover[kind])];
    const urban = walls.length > 0 || cover.urban, forest = canopy || cover.forest;
    return (x, y, d) => {
      if (urban && d < reach && town(x, y) < share * (1 - (d / reach) ** 2)) return 'urban';
      if (forest && wood(x, y) < this.#woods) return 'forest';
      return patches[Math.floor(open(x, y) * patches.length)];
    };
  }

  /** The corners of a footprint with their heights, or nothing if it leaves the ring or covers a corner of the edge. */
  #footing(corners, k, i) {
    const footing = corners.map(([x, y]) => [x, y, this.height(x, y)]);
    if (footing.some(p => p[2] === null)) return;
    const count = this.#runs.length;
    for (let j = -1; i === 0 && j < 2; j++)
      for (const p of this.#runs[(k + j + count) % count])
        if (corners.every((a, n) => cross(a, corners[(n + 1) % corners.length], p) > 0)) return;
    return footing;
  }

  #building(mesh, budget, footing, pick) {
    const { walls, roofs = [] } = this.#style, [low, high] = this.#town.height;
    const wall = walls[Math.floor(pick(1) * walls.length)], tall = mix(low, high, pick(2) ** 2);
    const top = Math.max(...footing.map(p => p[2])) + tall, foot = Math.min(...footing.map(p => p[2])) - SUNK;
    const at = z => footing.map(([x, y]) => [x, y, z]);
    const lower = at(foot), upper = at(top), deep = far(footing[1], footing[2]);
    const pitched = roofs.length > 0 && tall <= 12 && deep <= 20;
    const roof = pitched ? roofs[Math.floor(pick(3) * roofs.length)] : this.#style.flatRoof ?? roofs[0] ?? wall;
    spend(budget, pitched ? 42 : 30);
    const sides = mesh(wall);
    for (let j = 0; j < 4; j++) quad(sides, [...lower[j]], [...lower[(j + 1) % 4]], [...upper[(j + 1) % 4]], [...upper[j]]);
    if (!pitched) return quad(mesh(roof), ...upper);
    const ridge = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, top + deep * 0.3];
    const [a, b, c, d] = upper, west = ridge(d, a), east = ridge(b, c);
    for (const gable of [[b, c, east], [d, a, west]]) {
      const first = sides.vertices.length;
      sides.vertices.push(...gable.map(p => [...p]));
      sides.indices.push(first, first + 1, first + 2);
    }
    quad(mesh(roof), [...a], [...b], [...east], [...west]);
    quad(mesh(roof), [...c], [...d], [...west], [...east]);
  }

  /** A lump of tree crowns with a round top. */
  #trees(mesh, budget, footing, x, y, tall) {
    const count = footing.length, crown = mesh(this.#style.canopy), first = crown.vertices.length;
    spend(budget, count * 9);
    for (const p of footing) crown.vertices.push([p[0], p[1], p[2] - SUNK]);
    for (const p of footing) crown.vertices.push([mix(p[0], x, 0.25), mix(p[1], y, 0.25), p[2] + tall * 0.75]);
    crown.vertices.push([x, y, Math.max(...footing.map(p => p[2])) + tall]);
    for (let j = 0; j < count; j++) {
      const a = first + j, b = first + ((j + 1) % count);
      crown.indices.push(a, b, b + count, a, b + count, a + count, a + count, b + count, first + 2 * count);
    }
  }

  /** What stands in a cell. */
  #fill(mesh, budget, kind, k, i, seed) {
    const { walls = [], canopy } = this.#style;
    const town = kind === 'urban' && walls.length > 0;
    if (!town && !(kind === 'forest' && canopy)) return;
    const ray = this.#rays[k], next = this.#next(k);
    const a = ray[i], b = ray[i + 1], c = next[i + 1], d = next[i];
    const width = far(a, d), deep = -cross(a, d, b) / width;
    const across = town ? clamp(Math.round(width / LOT), 1, 2) : 1, wide = width / across;
    const yaw = Math.atan2(d[1] - a[1], d[0] - a[0]);
    for (let n = 0; n < across; n++) {
      const pick = what => dice(seed, k, i, n * 16 + what);
      const u = (n + 0.5) / across, v = 0.5 + (town ? (pick(10) - 0.5) * 0.3 : 0);
      const [x, y] = [0, 1].map(axis => mix(mix(a[axis], d[axis], u), mix(b[axis], c[axis], u), v));
      /** Places given in metres along the rings and along the rays, turned a little. */
      const around = (places, turn) => {
        const cos = Math.cos(yaw + turn), sin = Math.sin(yaw + turn);
        return this.#footing(places.map(([p, q]) => [x + p * cos - q * sin, y + p * sin + q * cos]), k, i);
      };
      if (town && pick(0) < 0.85) {
        let w = Math.min(60, wide * mix(0.5, 0.75, pick(4))) / 2, s = Math.min(26, deep * mix(0.35, 0.6, pick(5))) / 2;
        let turn = (pick(6) - 0.5) * 0.2;
        if (s > w) [w, s, turn] = [s, w, turn + Math.PI / 2];
        if (s < 2.5) continue;
        const footing = around([[-w, -s], [w, -s], [w, s], [-w, s]], turn);
        if (footing) this.#building(mesh, budget, footing, pick);
      } else if (canopy) {
        const part = (town ? 0.5 : 1) * mix(0.4, 0.5, pick(7)), w = wide * part, s = deep * part;
        const crown = Array.from({ length: 6 }, (_, j) => [w * Math.cos((j * Math.PI) / 3), s * Math.sin((j * Math.PI) / 3)]);
        const footing = around(crown, 0);
        if (footing) this.#trees(mesh, budget, footing, x, y, Math.min(w * 1.2, mix(8, 15, pick(9))));
      }
    }
  }

  /** Tiles named `name/0`, `name/1` and so on, counterclockwise. */
  tiles(name, options = {}) {
    checkName(name, 'Horizon');
    checkHorizonOptions(options);
    const { limit = MAX_INDICES, sectors = 8 } = options;
    checkLimit(limit, 'Horizon');
    const budget = { left: limit, where: 'Horizon' };
    const { terrain, cover = {} } = this.#style, land = this.#land(), seed = this.#seed('lots');
    const count = this.#rays.length, parts = Math.min(sectors, count), rings = this.#rings;
    return Array.from({ length: parts }, (_, part) => {
      const id = `${name}/${part}`, meshes = new Map(), shared = new Map();
      const mesh = material => {
        if (!meshes.has(material)) meshes.set(material, surface(`${id}/${material}`, material));
        return meshes.get(material);
      };
      const from = Math.floor((part * count) / parts), to = Math.floor(((part + 1) * count) / parts);
      for (let k = from; k < to && this.#skirt > 0; k++) {
        const run = this.#runs[k], down = ([x, y, z]) => [x, y, z - this.#skirt];
        spend(budget, 6 * (run.length - 1));
        // It faces the centre, from where a gap at the edge could be seen.
        for (let j = 1; j < run.length; j++) quad(mesh(terrain), down(run[j]), down(run[j - 1]), [...run[j - 1]], [...run[j]]);
      }
      for (let i = 0; i + 1 < rings.length; i++) {
        for (let k = from; k < to; k++) {
          const corners = [this.#rays[k][i], this.#rays[k][i + 1], this.#next(k)[i + 1], this.#next(k)[i]];
          const [x, y] = [0, 1].map(axis => corners.reduce((sum, p) => sum + p[axis], 0) / 4);
          const kind = land(x, y, ((rings[i] + rings[i + 1]) / 2) * this.#spans[k]);
          const material = (kind !== undefined && Object.hasOwn(cover, kind) && cover[kind]) || terrain;
          const sheet = mesh(material), triangles = this.#triangles(k, i);
          if (!shared.has(sheet)) shared.set(sheet, new Map());
          const known = shared.get(sheet);
          spend(budget, triangles.length * 3);
          for (const p of triangles.flat()) {
            if (!known.has(p)) known.set(p, sheet.vertices.push([...p]) - 1);
            sheet.indices.push(known.get(p));
          }
          this.#fill(mesh, budget, kind, k, i, seed);
        }
      }
      return { id, meshes: [...meshes.values()], instances: [] };
    });
  }
}
