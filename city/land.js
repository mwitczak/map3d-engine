import { checkGround, checkLand, checkLandOptions, checkLandStyle, checkLimit, checkName, checkSeed } from './check.js';
import { sweep } from './cut.js';
import { Ground } from './ground.js';
import { at, bounds, contains } from './plan.js';
import clip from './polygons.js';
import { GeometryLimitError, MAX_INDICES, hash, stationSpan, surface } from './shape.js';

const COVER_ORDER = [
  'water',
  'pavement',
  'parking',
  'ballast',
  'wetland',
  'bank',
  'garden',
  'orchard',
  'forest',
  'scrub',
  'meadow',
  'grass',
  'farmland',
  'park',
  'embankment',
  'yard',
  'homeLawn',
  'urban',
];

const ARTIFICIAL = new Set(['water', 'pavement', 'parking', 'ballast']);
const BLOCK = 2;
const CLEARANCE = 0.001;

function closeRing(ring, grid) {
  const closed = grid.contour(ring.map(([x, y]) => [x, -y]));
  if (closed.length) closed.push(closed[0]);
  return closed;
}

function resolveMaterial(kind, style) {
  const cover = style.cover ?? {};
  if (cover[kind]) return cover[kind];
  if (kind === 'forest' || kind === 'orchard') return cover.park;
  if (kind === 'meadow' || kind === 'scrub') return cover.grass;
}

function fieldPattern(area, kind, style, frame, seed) {
  if (kind !== 'farmland' && kind !== 'orchard') return;
  const cover = style.cover ?? {};
  const crops = Object.keys(cover).filter(k => /^crop\.[^.]+$/.test(k)).sort();
  const h = hash(`${seed}:${area.key ?? ''}:crop`);
  const role = kind === 'orchard' ? 'orchard' : crops.length ? crops[h % crops.length] : 'farmland';
  const material = cover[role];
  if (!material) return;
  const row = cover[role + '.row'];
  if (!row || row === material) return { material };
  const spacing = style.rows?.[role] ?? style.rows?.[kind];
  const angle = area.axis ?? (((h >>> 8) % 12) * Math.PI) / 12;
  const x = -Math.sin(angle), y = Math.cos(angle);
  const pitch = spacing?.pitch ?? (kind === 'orchard' ? 7 : 10 + ((h >>> 16) % 6));
  const width = spacing?.width ?? (kind === 'orchard' ? 2.8 : 1.15);
  return {
    material,
    rows: {
      material: row,
      x: x * frame.eastScale,
      y,
      offset: (x * frame.east + y * frame.north + ((h >>> 4) % pitch)) % pitch,
      pitch,
      width,
    },
  };
}

function addSplitTriangle(mesh, ring, grid, charged) {
  if (ring.length < 3) return;
  const offset = mesh.vertices.length;
  const a = ring[0];
  mesh.vertices.push(...ring);
  for (let i = 2; i < ring.length; i++) {
    const b = ring[i - 1], c = ring[i];
    if ((Math.fround(b[0]) - Math.fround(a[0])) * (Math.fround(c[1]) - Math.fround(a[1])) >
      (Math.fround(c[0]) - Math.fround(a[0])) * (Math.fround(b[1]) - Math.fround(a[1]))) {
      if (charged.done) grid.reserve(3);
      charged.done = true;
      mesh.indices.push(offset, offset + i - 1, offset + i);
    }
  }
}

function cropBands(mesh, pattern, grid) {
  const rows = pattern.rows;
  if (!rows || !mesh.indices.length) return [mesh];
  const base = surface(mesh.id, pattern.material);
  const band = surface(mesh.id + '/rows', rows.material);
  const across = p => p[0] * rows.x + p[1] * rows.y + rows.offset;
  const { pitch, width } = rows;
  for (let i = 0; i < mesh.indices.length; i += 3) {
    const charged = { done: false };
    let ring = [0, 1, 2].map(j => mesh.vertices[mesh.indices[i + j]]);
    const vals = ring.map(across);
    const low = Math.min(...vals), high = Math.max(...vals);
    const firstRow = Math.floor(low / pitch);
    if (stationSpan(firstRow, Math.floor(high / pitch)) > MAX_INDICES / 6)
      throw new GeometryLimitError('Land: more indices than the limit');
    const start = firstRow * pitch;
    let stripe = low - start < width;
    for (let cutAt = start + (stripe ? width : pitch); cutAt < high;) {
      const [first, second] = split3D(ring, across, cutAt);
      addSplitTriangle(stripe ? band : base, first, grid, charged);
      ring = second;
      stripe = !stripe;
      const next = cutAt + (stripe ? width : pitch - width);
      if (!(next > cutAt)) throw new GeometryLimitError('Land: more indices than the limit');
      cutAt = next;
    }
    addSplitTriangle(stripe ? band : base, ring, grid, charged);
  }
  return [base, band].filter(m => m.indices.length);
}

function split3D(ring, value, cutAt) {
  const low = [], high = [];
  let a = ring.at(-1), da = value(a) - cutAt;
  for (const b of ring) {
    const db = value(b) - cutAt;
    if (da * db < 0) {
      const t = da / (da - db);
      const hit = [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1]), a[2] + t * (b[2] - a[2])];
      low.push(hit);
      high.push(hit);
    }
    if (db <= 0) low.push(b);
    if (db >= 0) high.push(b);
    a = b;
    da = db;
  }
  return [low, high];
}

function waterwayPolygons(ways, grid, lakePolys, extraVerge) {
  const result = [];
  const lakes = lakePolys.map(poly => ({ poly, ...bounds(poly[0]) }));
  const sorted = ways
    .map((w, i) => ({ w, key: String(w.key ?? i) }))
    .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  for (const { w } of sorted) {
    const radius = w.width / 2 + extraVerge(w);
    if (!(radius > 0)) continue;
    for (let i = 1; i < w.line.length; i++) {
      const [ax, ay] = w.line[i - 1], [bx, by] = w.line[i];
      const dx = bx - ax, dy = -by - -ay;
      const len = Math.hypot(dx, dy);
      if (len < 1e-4) continue;
      const s = { a: [ax, -ay], ux: dx / len, uy: dy / len };
      const k = radius * Math.SQRT1_2;
      const ring = grid.contour([
        at(s, 0, -radius), at(s, len, -radius), at(s, len + k, -k),
        at(s, len + radius, 0), at(s, len + k, k), at(s, len, radius),
        at(s, 0, radius), at(s, -k, k), at(s, -radius, 0), at(s, -k, -k),
      ]);
      ring.push(ring[0]);
      const box = bounds(ring);
      if (box.right <= grid.left || box.left >= grid.right || box.bottom <= grid.top || box.top >= grid.bottom) continue;
      const nearby = lakes
        .filter(l => l.left < box.right && l.right > box.left && l.top < box.bottom && l.bottom > box.top)
        .map(l => l.poly);
      const poly = [[ring]];
      const clipped = nearby.length ? sweep(clip.difference, poly, nearby) : poly;
      for (const piece of clipped) if (piece[0]?.length >= 4) result.push(piece);
    }
  }
  return result;
}

function crossedBlocks(polygon, grid, blockCols, blockRows) {
  const crossed = new Uint8Array(blockCols * blockRows);
  const bw = ((grid.right - grid.left) * BLOCK) / grid.columns;
  const bh = ((grid.bottom - grid.top) * BLOCK) / grid.rows;
  const colOf = x => Math.floor((x - grid.left) / bw);
  const rowOf = y => Math.floor((y - grid.top) / bh);
  for (const ring of polygon) {
    let a = ring.at(-1);
    for (const b of ring) {
      const [u, v] = a, [x, y] = b;
      a = b;
      const left = Math.min(u, x), right = Math.max(u, x);
      const top = Math.min(v, y), bottom = Math.max(v, y);
      const endRow = Math.min(blockRows - 1, rowOf(bottom + CLEARANCE));
      for (let j = Math.max(0, rowOf(top - CLEARANCE)); j <= endRow; j++) {
        let from = left, to = right;
        if (v !== y) {
          const lo = Math.max(top, grid.top + j * bh - CLEARANCE);
          const hi = Math.min(bottom, grid.top + (j + 1) * bh + CLEARANCE);
          const p = u + ((lo - v) / (y - v)) * (x - u);
          const q = u + ((hi - v) / (y - v)) * (x - u);
          from = Math.max(left, Math.min(p, q));
          to = Math.min(right, Math.max(p, q));
        }
        const endCol = Math.min(blockCols - 1, colOf(to + CLEARANCE));
        for (let i = Math.max(0, colOf(from - CLEARANCE)); i <= endCol; i++) crossed[j * blockCols + i] = 1;
      }
    }
  }
  return crossed;
}

function separateSteep(mesh, rockMesh, minGrade) {
  if (!mesh.indices.length || mesh.material === rockMesh.material) return [mesh];
  const target = minGrade * minGrade;
  const steep = [];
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
  const remap = new Uint32Array(mesh.vertices.length);
  const copyInto = (targetMesh, indices) => {
    remap.fill(0);
    for (let i = 0; i < indices.length; i++) {
      const orig = indices[i];
      if (!remap[orig]) remap[orig] = targetMesh.vertices.push(mesh.vertices[orig]);
      targetMesh.indices.push(remap[orig] - 1);
    }
  };
  copyInto(rockMesh, steep);
  if (!flat.length) return [];
  const keep = surface(mesh.id, mesh.material);
  copyInto(keep, flat);
  return [keep];
}

export class Land {
  #city;
  #style;
  #seed;

  constructor(city, style, { seed = 0 } = {}) {
    checkLand(city);
    checkLandStyle(style);
    checkSeed(seed);
    this.#city = city;
    this.#style = style;
    this.#seed = seed;
  }

  meshes(name, options = {}) {
    checkName(name, 'Land');
    checkLandOptions(options);
    const { ground, limit = MAX_INDICES, frame = { east: 0, north: 0, eastScale: 1 } } = options;
    checkGround(ground, Infinity, 'Land');
    checkLimit(limit, 'Land');
    const grid = new Ground(ground, { left: limit, where: 'Land' });

    const baseOrder = this.#style.order ?? COVER_ORDER;
    const extraKinds = [...new Set((this.#city.areas ?? []).map(a => a.kind))]
      .filter(k => !baseOrder.includes(k))
      .sort();
    const order = [...baseOrder, ...extraKinds];
    const grouped = new Map(order.map(k => [k, new Map()]));
    const names = new Set();
    const meshFor = (key, material, rows) => {
      const base = `${name}/${key}`;
      let id = base;
      for (let n = 1; names.has(id) || (rows && names.has(id + '/rows')); n++) id = `${base}/${n}`;
      names.add(id);
      if (rows) names.add(id + '/rows');
      return surface(id, material);
    };

    for (const area of this.#city.areas ?? []) {
      const group = grouped.get(area.kind);
      const pattern = fieldPattern(area, area.kind, this.#style, frame, this.#seed);
      const key = pattern ? `${area.kind}/${area.key ?? ''}` : area.kind;
      const groupKey = pattern?.rows && area.key === undefined ? area.axis : key;
      let layer = group.get(groupKey);
      if (!layer) {
        const material = pattern?.material ?? resolveMaterial(area.kind, this.#style);
        if (!material && area.kind !== 'water') continue;
        layer = { kind: area.kind, shapes: [] };
        if (pattern) layer.pattern = pattern;
        if (material) layer.mesh = meshFor(key, material, pattern?.rows);
        group.set(groupKey, layer);
      }
      const rings = [area.outer, ...(area.holes ?? [])].map(r => closeRing(r, grid)).filter(r => r.length >= 4);
      if (!rings.length) continue;
      const box = bounds(rings[0]);
      if (box.right <= grid.left || box.left >= grid.right || box.bottom <= grid.top || box.top >= grid.bottom) continue;
      layer.shapes.push({ polygon: rings, box });
    }

    const waterways = this.#city.waterways ?? [];
    if (waterways.length && grouped.has('water')) {
      const waterGroup = grouped.get('water');
      const waterMat = resolveMaterial('water', this.#style);
      const waterLayer = waterGroup.get('water') ?? (waterMat ? { kind: 'water', mesh: meshFor('water', waterMat), shapes: [] } : null);
      if (waterLayer) {
        waterGroup.set('water', waterLayer);
        const lakes = waterLayer.shapes.map(s => s.polygon);
        const bankMat = this.#style.cover?.bank;
        if (bankMat && grouped.has('bank')) {
          const bankDefault = this.#style.bankWidth ?? 1.8;
          const banks = waterwayPolygons(waterways, grid, lakes, w => w.bank ?? bankDefault);
          if (banks.length) {
            const bankGroup = grouped.get('bank');
            const bankLayer = bankGroup.get('bank') ?? { kind: 'bank', mesh: meshFor('bank', bankMat), shapes: [] };
            bankGroup.set('bank', bankLayer);
            for (const polygon of banks) bankLayer.shapes.push({ polygon, box: bounds(polygon[0]) });
          }
        }
        for (const polygon of waterwayPolygons(waterways, grid, lakes, () => 0)) {
          waterLayer.shapes.push({ polygon, box: bounds(polygon[0]) });
        }
      }
    }

    const layers = [...grouped.values()].flatMap(g => [...g.values()]).filter(l => l.shapes.length);
    const base = this.#style.terrain;
    const terrain = meshFor(names.has(`${name}/${base}`) ? 'terrain' : base, base);
    const blockCols = Math.ceil(grid.columns / BLOCK);
    const blockRows = Math.ceil(grid.rows / BLOCK);
    const xAt = i => grid.left + ((grid.right - grid.left) * i) / grid.columns;
    const yAt = j => grid.top + ((grid.bottom - grid.top) * j) / grid.rows;

    if (!layers.some(l => l.mesh)) {
      grid.groundBlock(terrain, 0, 0, Math.max(grid.columns, grid.rows));
    } else {
      for (let j = 0; j < grid.rows; j += BLOCK) {
        const jNext = Math.min(j + BLOCK, grid.rows);
        const top = yAt(j), bottom = yAt(jNext);
        const row = layers
          .map(layer => ({ layer, shapes: layer.shapes.filter(s => s.box.top < bottom && s.box.bottom > top) }))
          .filter(r => r.shapes.length);
        for (let i = 0; i < grid.columns; i += BLOCK) {
          const iNext = Math.min(i + BLOCK, grid.columns);
          const left = xAt(i), right = xAt(iNext);
          if (!row.some(r => r.shapes.some(s => s.box.left < right && s.box.right > left))) {
            grid.groundBlock(terrain, i, j, BLOCK);
            continue;
          }
          let remaining = [[[[left, top], [right, top], [right, bottom], [left, bottom], [left, top]]]];
          let whole = true;
          const cell = (j / BLOCK) * blockCols + i / BLOCK;
          for (const { layer, shapes } of row) {
            if (!remaining.length) break;
            const masks = [];
            let crossed = false;
            for (const s of shapes) {
              if (s.box.left >= right || s.box.right <= left) continue;
              masks.push(s.polygon);
              s.crossed ??= crossedBlocks(s.polygon, grid, blockCols, blockRows);
              crossed ||= s.crossed[cell] === 1;
            }
            if (!masks.length) continue;
            if (!crossed) {
              if (!contains(masks, (left + right) / 2, (top + bottom) / 2)) continue;
              if (whole) {
                if (layer.mesh) grid.groundBlock(layer.mesh, i, j, BLOCK);
                else grid.groundBlock(terrain, i, j, BLOCK);
                remaining = [];
                break;
              }
            }
            const visible = sweep(clip.intersection, remaining, masks);
            if (!visible.length) continue;
            grid.fill(layer.mesh ?? terrain, visible, 0);
            remaining = sweep(clip.difference, remaining, visible);
            whole = false;
          }
          if (remaining.length) grid.fill(terrain, remaining, 0);
        }
      }
    }

    const out = [];
    const rock = this.#style.rock;
    const minGrade = this.#style.rockGrade ?? 0.65;
    const rockMesh = rock ? meshFor(rock, rock) : null;
    const emit = (mesh, natural) => {
      if (!mesh?.indices.length) return;
      if (rockMesh && natural) out.push(...separateSteep(mesh, rockMesh, minGrade));
      else out.push(mesh);
    };

    emit(terrain, true);
    for (const layer of layers) {
      if (!layer.mesh?.indices.length) continue;
      const natural = !ARTIFICIAL.has(layer.kind);
      if (layer.pattern?.rows) {
        for (const m of cropBands(layer.mesh, layer.pattern, grid)) emit(m, natural);
      } else {
        emit(layer.mesh, natural);
      }
    }
    if (rockMesh?.indices.length) {
      const existing = out.find(m => m.material === rock);
      if (existing) {
        const offset = existing.vertices.length;
        existing.vertices.push(...rockMesh.vertices);
        for (const idx of rockMesh.indices) existing.indices.push(idx + offset);
      } else out.push(rockMesh);
    }
    return out.filter(m => m.indices.length);
  }
}
