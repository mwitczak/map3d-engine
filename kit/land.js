import { Shapes, clamp, cut, mix, step, toSegment } from './shape.js';

/** A grid of values that is read between its points. `values` run along X first. */
export function field({ half, cell, columns, rows, values }) {
  const at = (i, j) => values[clamp(j, 0, rows - 1) * columns + clamp(i, 0, columns - 1)];
  return (x, y) => {
    const u = (x + half[0]) / cell, v = (y + half[1]) / cell, i = Math.floor(u), j = Math.floor(v);
    return mix(mix(at(i, j), at(i + 1, j), u - i), mix(at(i, j + 1), at(i + 1, j + 1), u - i), v - j);
  };
}

const turn = (a, b, p) => (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);

function onFace([a, b, c], p) {
  const area = turn(a, b, c), u = turn(a, p, c) / area, v = turn(a, b, p) / area;
  return (1 - u - v) * a[2] + u * b[2] + v * c[2];
}

function joinSides(inner, outer) {
  const faces = [], m = inner.length - 1, n = outer.length - 1;
  for (let i = 0, j = 0; i < m || j < n;) {
    const a = inner[i], b = outer[j];
    faces.push([a, b, (i + 1) * n <= (j + 1) * m ? inner[++i] : outer[++j]]);
  }
  function height(p) {
    if (turn(inner[0], inner[m], p) > 0 || turn(inner[0], outer[0], p) < 0 || turn(inner[m], outer[n], p) > 0) return;
    let low = 0, high = faces.length;
    while (high - low > 1) {
      const mid = Math.floor((low + high) / 2), [a, b] = faces[mid];
      if (turn(a, b, p) >= 0) low = mid;
      else high = mid;
    }
    return onFace(faces[low], p);
  }
  return { faces, height };
}

function fieldLayer({ half, cell, columns, rows, values }, inner, level) {
  if (!Array.isArray(half) || half.length !== 2 || !half.every(Number.isFinite) || !Number.isFinite(cell) || cell <= 0 ||
      ![columns, rows].every(n => Number.isInteger(n) && n >= 2) || !Number.isSafeInteger(columns * rows) || values?.length !== columns * rows)
    throw new TypeError(`joinFields: invalid grid at level ${level}`);
  const axis = (length, offset) => {
    const a = Array.from({ length }, (_, i) => i * cell - offset);
    if (a.some((v, i) => !Number.isFinite(Math.fround(v)) || (i && Math.fround(v) <= Math.fround(a[i - 1]))))
      throw new RangeError(`joinFields: grid ${level} needs distinct finite coordinates in f32`);
    return a;
  };
  const x = axis(columns, half[0]), y = axis(rows, half[1]);
  const point = (i, j) => {
    const z = values[j * columns + i];
    if (!Number.isFinite(z) || !Number.isFinite(Math.fround(z))) throw new TypeError(`joinFields: invalid height at ${level}/${i}/${j}`);
    return [x[i], y[j], z];
  };
  const ring = (w, s, e, n) => [
    Array.from({ length: e - w + 1 }, (_, i) => point(w + i, s)),
    Array.from({ length: n - s + 1 }, (_, j) => point(e, s + j)),
    Array.from({ length: e - w + 1 }, (_, i) => point(e - i, n)),
    Array.from({ length: n - s + 1 }, (_, j) => point(w, n - j)),
  ];
  let w = 0, s = 0, e = columns - 1, n = rows - 1;
  const sides = ring(w, s, e, n);
  let strips;
  if (inner) {
    const before = (a, b) => Math.fround(a) < Math.fround(b);
    if (cell <= inner.cell || !before(x[w], inner.x[0]) || !before(inner.x.at(-1), x[e]) ||
        !before(y[s], inner.y[0]) || !before(inner.y.at(-1), y[n]))
      throw new RangeError(`joinFields: grid ${level} must be coarser and strictly enclose the previous grid`);
    while (before(x[w + 1], inner.x[0])) w++;
    while (before(y[s + 1], inner.y[0])) s++;
    while (before(inner.x.at(-1), x[e - 1])) e--;
    while (before(inner.y.at(-1), y[n - 1])) n--;
    strips = ring(w, s, e, n).map((side, i) => joinSides(inner.sides[i], side));
  }
  const faces = (i, j) => {
    const sw = point(i, j), se = point(i + 1, j), ne = point(i + 1, j + 1), nw = point(i, j + 1);
    return [[sw, se, nw], [se, ne, nw]];
  };
  function triangles(visit) {
    if (strips) for (const strip of strips) for (const face of strip.faces) visit(face, level);
    for (let j = 0; j < rows - 1; j++) for (let i = 0; i < columns - 1; i++) {
      if (strips && j >= s && j < n && i === w) { i = e - 1; continue; }
      for (const face of faces(i, j)) visit(face, level);
    }
  }
  function height(p) {
    if (strips && p[0] >= x[w] && p[0] <= x[e] && p[1] >= y[s] && p[1] <= y[n]) {
      for (const strip of strips) {
        const z = strip.height(p);
        if (z !== undefined) return z;
      }
    }
    const index = (a, v) => {
      const i = clamp(Math.floor((v - a[0]) / cell), 0, a.length - 2);
      return v < a[i] ? i - 1 : v > a[i + 1] ? i + 1 : i;
    };
    const [south, north] = faces(index(x, p[0]), index(y, p[1]));
    return onFace(turn(south[1], south[2], p) >= 0 ? south : north, p);
  }
  return { x, y, cell, sides, triangles, height };
}

/** Joins nested grids from finest to coarsest, keeping the fine heights at each seam. */
export function joinFields(grids) {
  if (!Array.isArray(grids) || !grids.length) throw new TypeError('joinFields: expected a nonempty list of grids');
  const layers = [];
  for (const grid of grids) layers.push(fieldLayer(grid, layers.at(-1), layers.length));
  const { x, y, sides } = layers.at(-1);
  return {
    edge: sides.flatMap(side => side.slice(0, -1)),
    height(east, north) {
      if (!Number.isFinite(east) || !Number.isFinite(north)) throw new TypeError('joinFields: expected a finite place');
      const p = [clamp(east, x[0], x.at(-1)), clamp(north, y[0], y.at(-1))];
      const layer = layers.find(g => p[0] >= g.x[0] && p[0] <= g.x.at(-1) && p[1] >= g.y[0] && p[1] <= g.y.at(-1));
      return layer.height(p);
    },
    triangles(visit) { for (const layer of layers) layer.triangles(visit); },
  };
}

/** Cells meet without gaps if they stay within a grid cell of side `size`. */
export function levelled(height, size) {
  const grid = new Map();
  const corner = (i, j) => {
    const key = i >= -0x2000000 && i < 0x2000000 && j >= -0x2000000 && j < 0x2000000
      ? i * 0x4000000 + j
      : i + ':' + j;
    let value = grid.get(key);
    if (value === undefined) {
      value = height(i * size, j * size);
      grid.set(key, value);
    }
    return value;
  };
  return (x, y) => {
    const sx = x / size, sy = y / size;
    const i = Math.floor(sx), j = Math.floor(sy);
    const u = sx - i, v = sy - j;
    const lo = u === 0 ? corner(i, j) : mix(corner(i, j), corner(i + 1, j), u);
    if (v === 0) return lo;
    const hi = u === 0 ? corner(i, j + 1) : mix(corner(i, j + 1), corner(i + 1, j + 1), u);
    return mix(lo, hi, v);
  };
}

/**
 * Shore distance in metres, positive on land and negative
 * in water, capped at `reach`. Land rings exclude water.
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

/** Assigns shapes and plants to square tiles. */
export class Tiles {
  shapes = new Map();
  plants = new Map();
  constructor(size) { this.size = size; }
  at(x, y) {
    const k = key(x, y, this.size);
    if (!this.shapes.has(k)) this.shapes.set(k, new Shapes());
    return this.shapes.get(k);
  }
  /** Use the local tilt returned by `leaning`. */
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
      let prev = ring[ring.length - 1];
      let u = prev[0], v = prev[1];
      for (let k = 0; k < ring.length; k++) {
        const p = ring[k];
        const a = p[0], b = p[1];
        if ((b > y) !== (v > y) && x < u + ((a - u) * (y - v)) / (b - v)) hit = !hit;
        const d = toSegment(x, y, prev, p);
        if (d < nearest) nearest = d;
        prev = p;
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
    const remap = new Uint32Array(mesh.vertices.length), vertices = [], weights = [], creases = [];
    for (let i = 0; i < indices.length; i++) {
      const orig = indices[i];
      if (!remap[orig]) {
        remap[orig] = vertices.push(mesh.vertices[orig]);
        if (mesh.blend) weights.push(mesh.blend.weights[orig]);
        if (mesh.creases) creases.push(mesh.creases[orig]);
      }
      indices[i] = remap[orig] - 1;
    }
    return { id, material, vertices, indices, ...mesh.creases && { creases },
      ...mesh.blend && material === mesh.material && { blend: { ...mesh.blend, weights } } };
  };
  return [subset(mesh.id, mesh.material, flat), subset(mesh.id + '/rock', rock, steep)];
}

/**
 * Blends the centre material with at most one other corner material.
 * Three-way joins can show a step. Solid materials keep sharp edges.
 */
export function layCell(out, points, kindAt, solid = []) {
  const n = points.length;
  let mx = 0, my = 0;
  for (let i = 0; i < n; i++) { mx += points[i][0]; my += points[i][1]; }
  const own = kindAt(mx / n, my / n);
  if (solid.length && solid.includes(own)) {
    out.polygon(own, points);
    return;
  }
  const kinds = new Array(n);
  let other, bestCount = 0;
  for (let i = 0; i < n; i++) {
    const k = kindAt(points[i][0], points[i][1]);
    kinds[i] = k;
  }
  for (let i = 0; i < n; i++) {
    const k = kinds[i];
    if (k === own || (solid.length && solid.includes(k))) continue;
    if (k === other) continue;
    let count = 1;
    for (let j = i + 1; j < n; j++) if (kinds[j] === k) count++;
    if (count > bestCount) { bestCount = count; other = k; }
  }
  if (other === undefined) {
    out.polygon(own, points);
    return;
  }
  const weights = new Array(n);
  for (let i = 0; i < n; i++) {
    const k = kinds[i];
    weights[i] = k === own || (solid.length && solid.includes(k)) ? 0 : 1;
  }
  out.polygon(own, points, [other, weights]);
}

/** Subdivides while `split` returns true and calls `emit` once per leaf cell. */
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
 * Cuts a convex polygon by ordered layers and returns the remainder. Edge pairs give fade material and width.
 */
function lerpPoint(p, q, t) {
  if (p.length === 3) {
    return [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t, p[2] + (q[2] - p[2]) * t];
  }
  const out = new Array(p.length);
  for (let k = 0; k < p.length; k++) out[k] = p[k] + (q[k] - p[k]) * t;
  return out;
}

export function cutLayers(out, polygon, layers) {
  let rest = polygon;
  for (let l = 0; l < layers.length; l++) {
    const n = rest.length;
    if (n < 3) break;
    const [material, field, map, edge] = layers[l];
    const values = new Array(n);
    let anyAbove = false, anyBelow = false;
    for (let i = 0; i < n; i++) {
      const v = field(rest[i]);
      values[i] = v;
      if (v > 0) anyAbove = true;
      else anyBelow = true;
    }
    if (!anyAbove) continue;
    let match, matchVals, other;
    const needEdge = edge && edge[0] !== material;
    if (!anyBelow) {
      match = rest;
      matchVals = needEdge ? values : null;
      other = [];
    } else {
      match = [];
      matchVals = needEdge ? [] : null;
      other = [];
      for (let i = 0; i < n; i++) {
        const j = i + 1 === n ? 0 : i + 1;
        const p = rest[i], q = rest[j];
        const a = values[i], b = values[j];
        if (a > 0) {
          match.push(p);
          if (matchVals) matchVals.push(a);
        } else {
          other.push(p);
        }
        if ((a > 0) !== (b > 0)) {
          const hit = lerpPoint(p, q, a / (a - b));
          match.push(hit);
          if (matchVals) matchVals.push(0);
          other.push(hit);
        }
      }
    }
    if (match.length >= 3) {
      const lay = (points, blend) => {
        if (points.length >= 3) out.polygon(material, map ? points.map(map) : points, blend);
      };
      if (needEdge) {
        const width = edge[1];
        const whole = [], fading = [], fadeWeights = [];
        const m = match.length;
        for (let i = 0; i < m; i++) {
          const j = i + 1 === m ? 0 : i + 1;
          const p = match[i], q = match[j];
          const a = matchVals[i] - width, b = matchVals[j] - width;
          if (a > 0) whole.push(p);
          else {
            fading.push(p);
            fadeWeights.push(clamp(1 - matchVals[i] / width));
          }
          if ((a > 0) !== (b > 0)) {
            const hit = lerpPoint(p, q, a / (a - b));
            whole.push(hit);
            fading.push(hit);
            fadeWeights.push(0);
          }
        }
        lay(whole);
        lay(fading, [edge[0], fadeWeights]);
      } else lay(match);
    }
    rest = other;
  }
  return rest;
}

