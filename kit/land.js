import { Shapes, clamp, cut, mix, step, toSegment } from './shape.js';

/** A grid of values that is read between its points. `values` run along X first. */
export function field({ half, cell, columns, rows, values }) {
  const at = (i, j) => values[clamp(j, 0, rows - 1) * columns + clamp(i, 0, columns - 1)];
  return (x, y) => {
    const u = (x + half[0]) / cell, v = (y + half[1]) / cell, i = Math.floor(u), j = Math.floor(v);
    return mix(mix(at(i, j), at(i + 1, j), u - i), mix(at(i, j + 1), at(i + 1, j + 1), u - i), v - j);
  };
}

/**
 * Ground that is straight between the points of a square grid. Cells of
 * different sizes then meet without gaps, as long as no cell is larger than
 * `size` and none crosses a grid line.
 */
export function levelled(height, size) {
  const grid = new Map();
  const corner = (i, j) => {
    const key = i * 100003 + j;
    if (!grid.has(key)) grid.set(key, height(i * size, j * size));
    return grid.get(key);
  };
  return (x, y) => {
    const i = Math.floor(x / size), j = Math.floor(y / size), u = x / size - i, v = y / size - j;
    const row = k => u === 0 ? corner(i, k) : mix(corner(i, k), corner(i + 1, k), u);
    return v === 0 ? row(j) : mix(row(j), row(j + 1), v);
  };
}

/**
 * Distance to the nearest shore, read from a grid of `cell` metres: positive on
 * land and negative in the water. Water is what lies in a ring of `lake` and in
 * no ring of `land`. Distances are cut off at `reach` metres.
 */
export function shoreField({ land, lake, half, cell, reach }) {
  const columns = Math.round(2 * half[0] / cell) + 1, rows = Math.round(2 * half[1] / cell) + 1;
  const near = new Float32Array(columns * rows).fill(reach), wet = new Uint8Array(columns * rows);
  for (const ring of [...land, ...lake]) for (let n = 0; n < ring.length; n++) {
    const a = ring[n], b = ring[(n + 1) % ring.length];
    if (Math.max(a[0], b[0]) < -half[0] - reach || Math.min(a[0], b[0]) > half[0] + reach
      || Math.max(a[1], b[1]) < -half[1] - reach || Math.min(a[1], b[1]) > half[1] + reach) continue;
    const low = k => Math.max(0, Math.floor((Math.min(a[k], b[k]) - reach + half[k]) / cell));
    const high = (k, size) => Math.min(size - 1, Math.ceil((Math.max(a[k], b[k]) + reach + half[k]) / cell));
    for (let j = low(1); j <= high(1, rows); j++) for (let i = low(0); i <= high(0, columns); i++) {
      const d = toSegment(i * cell - half[0], j * cell - half[1], a, b), k = j * columns + i;
      if (d < near[k]) near[k] = d;
    }
  }
  for (let j = 0; j < rows; j++) {
    const y = j * cell - half[1];
    /** Marks the grid points of this row that lie in a ring. */
    const fill = (ring, value) => {
      const crossings = ring.flatMap((a, n) => {
        const b = ring[(n + 1) % ring.length];
        return a[1] > y !== b[1] > y ? [a[0] + (y - a[1]) / (b[1] - a[1]) * (b[0] - a[0])] : [];
      }).sort((a, b) => a - b);
      for (let k = 0; k < crossings.length; k += 2) {
        const last = Math.min(columns - 1, Math.floor((crossings[k + 1] + half[0]) / cell));
        for (let i = Math.max(0, Math.ceil((crossings[k] + half[0]) / cell)); i <= last; i++) wet[j * columns + i] = value;
      }
    };
    for (const ring of lake) fill(ring, 1);
    for (const ring of land) fill(ring, 0);
  }
  const signed = near.map((d, k) => wet[k] ? -d : d);
  return field({ half, cell, columns, rows, values: signed });
}

const key = (x, y, size) => Math.floor(x / size) + ':' + Math.floor(y / size);

/** Splits shapes and plants over square tiles, so that the engine can skip what is out of view. */
export class Tiles {
  shapes = new Map();
  plants = new Map();
  constructor(size) { this.size = size; }
  at(x, y) {
    const k = key(x, y, this.size);
    if (!this.shapes.has(k)) this.shapes.set(k, new Shapes());
    return this.shapes.get(k);
  }
  /** `tilt` leans a plant with its ground, as `leaning` finds it. */
  plant(model, at, yaw, scale, variation = 0, tilt) {
    const k = key(at[0], at[1], this.size);
    if (!this.plants.has(k)) this.plants.set(k, []);
    this.plants.get(k).push({ model, at: [...at], yaw, scale: [...scale], variation, ...(tilt && { tilt: [...tilt] }) });
  }
  list(name) {
    return [...new Set([...this.shapes.keys(), ...this.plants.keys()])].map(k => {
      const id = name + '/' + k;
      const plants = (this.plants.get(k) ?? []).sort((a, b) => a.model < b.model ? -1 : a.model > b.model ? 1 : 0);
      const count = new Map();
      const named = p => {
        const n = count.get(p.model) ?? 0;
        count.set(p.model, n + 1);
        return { id: `${id}/${p.model}/${String(n).padStart(5, '0')}`, ...p };
      };
      return { id, meshes: this.shapes.get(k)?.meshes(id) ?? [], instances: plants.map(named) };
    });
  }
}

function shoreDistance(outline, x, y) {
  let nearest = Infinity, wet = false;
  for (const polygon of outline) {
    let covered = true;
    for (let i = 0; i < polygon.length; i++) {
      const ring = polygon[i];
      if (!ring?.length) continue;
      let hit = false;
      let u = ring.at(-1)[0], v = ring.at(-1)[1];
      for (const p of ring) {
        const a = p[0], b = p[1];
        if (b > y !== v > y && x < u + ((a - u) * (y - v)) / (b - v)) hit = !hit;
        nearest = Math.min(nearest, toSegment(x, y, [u, v], p));
        u = a;
        v = b;
      }
      if (hit !== (i === 0)) covered = false;
    }
    wet ||= covered;
  }
  return (wet ? -1 : 1) * nearest;
}

/** Validate a reported water elevation against a measured sample within `tolerance` metres. */
export function lakeLevel(elevation, measured, provisional, tolerance = 20) {
  const reference = measured ?? provisional;
  if (reference === undefined || !Number.isFinite(reference)) return;
  if (elevation !== undefined && Math.abs(elevation - reference) <= tolerance) return elevation;
  return measured;
}

/** Water surface height and signed shore distance for one standing-water lake polygon list. */
export function lakeBank({ outline, level }, height, reach) {
  let west = Infinity, south = Infinity, east = -Infinity, north = -Infinity;
  for (const polygon of outline) for (const [x, y] of polygon[0] ?? []) {
    west = Math.min(west, x); east = Math.max(east, x);
    south = Math.min(south, y); north = Math.max(north, y);
  }
  if (!(east > west && north > south)) return;
  const bank = waterLevel => ({
    level: waterLevel,
    distance(x, y) {
      if (x < west - reach || x > east + reach || y < south - reach || y > north + reach) return Infinity;
      return shoreDistance(outline, x, y);
    },
  });
  if (level !== undefined) return Number.isFinite(level) ? bank(level) : undefined;
  const samples = [];
  let deepest = 0;
  const cols = Math.min(16, Math.max(3, Math.ceil((east - west) / 20)));
  const rows = Math.min(16, Math.max(3, Math.ceil((north - south) / 20)));
  for (let i = 0; i < cols; i++) for (let j = 0; j < rows; j++) {
    const x = west + ((east - west) * (i + 0.5)) / cols, y = south + ((north - south) * (j + 0.5)) / rows;
    const depth = -shoreDistance(outline, x, y);
    if (depth <= 0) continue;
    const z = height(x, y);
    if (z === undefined || !Number.isFinite(z)) continue;
    deepest = Math.max(depth, deepest);
    samples.push({ z, depth });
  }
  if (!samples.length) return;
  const values = samples.filter(s => s.depth >= Math.min(30, deepest * 0.6)).map(s => s.z).sort((a, b) => a - b);
  const mid = Math.floor(values.length / 2);
  const median = values.length % 2 ? values[mid] : (values[mid - 1] + values[mid]) / 2;
  return bank(median);
}

/** Flatten terrain inside `diagonal` of lakes and smoothly blend the shore over `blend` metres. */
export function bankHeight(banks, x, y, z, diagonal, blend) {
  let nearest = diagonal + blend, level = z;
  for (const bank of banks) {
    const d = bank.distance(x, y);
    if (d < nearest) { nearest = d; level = bank.level; }
  }
  if (nearest <= diagonal) return level;
  return mix(level, z, step(diagonal, diagonal + blend, nearest));
}

/** Wrap a terrain `height` field so standing-water lakes are flat and shores blend smoothly. */
export function flattenLakes(height, lakes, options = {}) {
  const { cell = 10, diagonal = cell * Math.SQRT2 + 0.001, blend = cell * 2 } = options;
  const reach = diagonal + blend;
  const banks = lakes.map(lake => lakeBank(lake, height, reach)).filter(Boolean);
  if (!banks.length) return height;
  return (x, y) => {
    const z = height(x, y);
    return z === undefined ? undefined : bankHeight(banks, x, y, z, diagonal, blend);
  };
}

/** Separate steep triangles (`slope >= minGrade`) into `<mesh.id>/rock` without altering winding. */
export function slopeMeshes(mesh, rock, minGrade = 0.65) {
  if (mesh.material === rock || !mesh.indices.length) return [mesh];
  const steep = [], target = minGrade * minGrade;
  let flat;
  for (let i = 0; i < mesh.indices.length; i += 3) {
    const i0 = mesh.indices[i], i1 = mesh.indices[i + 1], i2 = mesh.indices[i + 2];
    const a = mesh.vertices[i0], b = mesh.vertices[i1], c = mesh.vertices[i2];
    const dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2];
    const ex = c[0] - a[0], ey = c[1] - a[1], ez = c[2] - a[2];
    const nx = dy * ez - dz * ey, ny = dz * ex - dx * ez, nz = dx * ey - dy * ex;
    if (nx * nx + ny * ny >= target * nz * nz) {
      flat ??= mesh.indices.slice(0, i);
      steep.push(i0, i1, i2);
    } else flat?.push(i0, i1, i2);
  }
  if (!flat) return [mesh];
  if (!flat.length) {
    const { blend, ...solid } = mesh;
    return [{ ...solid, id: mesh.id + '/rock', material: rock }];
  }
  const subset = (id, material, indices) => {
    const remap = new Uint32Array(mesh.vertices.length), vertices = [], weights = [];
    for (let i = 0; i < indices.length; i++) {
      const orig = indices[i];
      if (!remap[orig]) {
        remap[orig] = vertices.push(mesh.vertices[orig]);
        if (mesh.blend) weights.push(mesh.blend.weights[orig]);
      }
      indices[i] = remap[orig] - 1;
    }
    return { id, material, vertices, indices, ...mesh.blend && material === mesh.material && { blend: { ...mesh.blend, weights } } };
  };
  return [subset(mesh.id, mesh.material, flat), subset(mesh.id + '/rock', rock, steep)];
}

/**
 * Lay one cell of ground whose material `kindAt(x, y)` names. The cell takes the kind at its middle and fades towards
 * corners of another kind, so that two kinds meet without a step. A cell can fade into one other kind only, the one at
 * most of its corners, so a small step stays where three kinds meet. Kinds in `solid`, such as water, keep a sharp edge.
 */
export function layCell(out, points, kindAt, solid = []) {
  const middle = [0, 1].map(k => points.reduce((sum, p) => sum + p[k], 0) / points.length);
  const own = kindAt(...middle), kinds = solid.includes(own) ? [] : points.map(p => kindAt(p[0], p[1]));
  const others = kinds.filter(k => k !== own && !solid.includes(k)), count = kind => others.filter(k => k === kind).length;
  const other = others.reduce((best, k) => best === undefined || count(k) > count(best) ? k : best, undefined);
  out.polygon(own, points, other && [other, kinds.map(k => k === own || solid.includes(k) ? 0 : 1)]);
}

/** Recursively subdivide square grid cells while `split(x, y, size)` returns true, then call `emit(x, y, size)`. */
export function refine({ minX, minY, maxX, maxY, step: size }, split, emit) {
  const visit = (x, y, s) => {
    if (split(x, y, s)) {
      const half = s / 2;
      for (const [i, j] of [[0, 0], [1, 0], [0, 1], [1, 1]]) visit(x + i * half, y + j * half, half);
    } else emit(x, y, s);
  };
  for (let y = minY; y < maxY; y += size) for (let x = minX; x < maxX; x += size) visit(x, y, size);
}

/**
 * Cut a convex polygon across ordered `[material, field, map?, edge?]` layers and return the uncovered remainder.
 * `edge` is `[material, width]`: where the field falls from `width` to zero, the layer fades into that material.
 */
export function cutLayers(out, polygon, layers) {
  let rest = polygon;
  for (const [material, field, map, edge] of layers) {
    if (rest.length < 3) break;
    if (!rest.some(p => field(p) > 0)) continue;
    const [match, other] = cut(rest, field);
    if (match.length >= 3) {
      const lay = (points, blend) => { if (points.length >= 3) out.polygon(material, map ? points.map(map) : points, blend); };
      if (edge && edge[0] !== material) {
        // The field is bent inside a cell, but the cut runs straight. Reading it as zero there keeps the border clean.
        const reach = new Map(match.map(p => [p, rest.includes(p) ? field(p) : 0]));
        const [whole, fading] = cut(match.map(p => [...p, reach.get(p)]), p => p.at(-1) - edge[1]);
        const bare = list => list.map(p => p.slice(0, -1));
        lay(bare(whole));
        lay(bare(fading), [edge[0], fading.map(p => clamp(1 - p.at(-1) / edge[1]))]);
      } else lay(match);
    }
    rest = other;
  }
  return rest;
}

