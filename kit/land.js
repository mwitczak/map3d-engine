import { Shapes, clamp, mix, toSegment } from './shape.js';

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
  plant(model, at, yaw, scale) {
    const k = key(at[0], at[1], this.size);
    if (!this.plants.has(k)) this.plants.set(k, []);
    this.plants.get(k).push({ model, at: [...at], yaw, scale: [...scale], variation: 0 });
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

