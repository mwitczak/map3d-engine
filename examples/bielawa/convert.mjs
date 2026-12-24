// Turn an OpenStreetMap extract and 1 m height grids into the data file of this example.
//   node convert.mjs <folder with osm-*.json and asc/*.asc> <output folder>
// Heights come from two ESRI ASCII grids per sheet: NMT (ground) and NMPT (tree tops).
import { createReadStream, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { join } from 'node:path';

const [input, output] = process.argv.slice(2);
const ISLAND = 61939181, LAKE = 961596;
const NEAR = { half: [660, 760], cell: 2.5 };
const FAR = { half: [3000, 3000], cell: 20 };

/** WGS 84 to the Polish national grid, EPSG:2180, in metres. */
function toGrid(lon, lat) {
  const a = 6378137, f = 1 / 298.257222101, e = f * (2 - f), q = e / (1 - e), k = 0.9993, r = Math.PI / 180;
  const p = lat * r, s = Math.sin(p), c = Math.cos(p), t = Math.tan(p) ** 2, n = a / Math.sqrt(1 - e * s * s);
  const h = q * c * c, l = (lon - 19) * r * c;
  const m = a * ((1 - e / 4 - 3 * e ** 2 / 64 - 5 * e ** 3 / 256) * p - (3 * e / 8 + 3 * e ** 2 / 32 + 45 * e ** 3 / 1024) * Math.sin(2 * p)
    + (15 * e ** 2 / 256 + 45 * e ** 3 / 1024) * Math.sin(4 * p) - 35 * e ** 3 / 3072 * Math.sin(6 * p));
  return [500000 + k * n * (l + (1 - t + h) * l ** 3 / 6 + (5 - 18 * t + t * t + 72 * h - 58 * q) * l ** 5 / 120),
    -5300000 + k * (m + n * Math.tan(p) * (l * l / 2 + (5 - t + 9 * h + 4 * h * h) * l ** 4 / 24 + (61 - 58 * t + t * t + 600 * h - 330 * q) * l ** 6 / 720))];
}

const nodes = new Map(), ways = new Map(), relations = new Map();
for (const name of readdirSync(input).filter(f => /^osm-.*\.json$/.test(f))) {
  for (const e of JSON.parse(readFileSync(join(input, name))).elements) ({ node: nodes, way: ways, relation: relations })[e.type].set(e.id, e);
}
const outline = ways.get(ISLAND).nodes.map(id => nodes.get(id));
const middle = key => (Math.min(...outline.map(p => p[key])) + Math.max(...outline.map(p => p[key]))) / 2;
const origin = toGrid(middle('lon'), middle('lat'));
const line = way => way.nodes.map(id => nodes.get(id)).filter(Boolean).map(p => {
  const [x, y] = toGrid(p.lon, p.lat);
  return [Math.round((x - origin[0]) * 10) / 10, Math.round((y - origin[1]) * 10) / 10];
});

function assemble(parts) {
  const rings = [];
  const open = parts.filter(p => p.length > 1).map(p => [...p]);
  const same = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]) < 0.2;
  while (open.length) {
    const ring = open.pop();
    for (let found = true; found && !same(ring[0], ring.at(-1));) {
      found = false;
      for (let i = 0; i < open.length; i++) {
        const p = open[i];
        if (same(p.at(-1), ring.at(-1))) p.reverse();
        if (!same(p[0], ring.at(-1))) continue;
        ring.push(...p.slice(1));
        open.splice(i, 1);
        found = true;
        break;
      }
    }
    rings.push(ring);
  }
  return rings;
}

/** Fill a grid with values from 1 m sheets. `pick` combines the samples that fall into one cell. */
async function raster(kind, areas) {
  const files = readdirSync(join(input, 'asc')).filter(f => f.startsWith(kind + '_') && f.endsWith('.asc'));
  await Promise.all(files.map(async file => {
    const head = {};
    let row = 0;
    for await (const text of createInterface({ input: createReadStream(join(input, 'asc', file)) })) {
      const name = /^([a-z_]+)\s+(\S+)/i.exec(text);
      if (name && !/^[-\d]/.test(text.trim())) { head[name[1].toLowerCase()] = Number(name[2]); continue; }
      const left = (head.xllcorner ?? head.xllcenter - 0.5) - origin[0], low = (head.yllcorner ?? head.yllcenter - 0.5) - origin[1];
      const y = low + head.nrows - row - 0.5;
      row++;
      if (!areas.some(a => Math.abs(y) < a.half[1] + a.cell)) continue;
      const values = text.trim().split(/\s+/);
      for (const a of areas) {
        const j = Math.round((y + a.half[1]) / a.cell);
        if (j < 0 || j >= a.rows) continue;
        for (let i = 0; i < values.length; i++) {
          const k = Math.round((left + i + 0.5 + a.half[0]) / a.cell);
          const v = Number(values[i]);
          if (k < 0 || k >= a.columns || v < -100) continue;
          a.add(j * a.columns + k, v);
        }
      }
    }
  }));
}
function area({ half, cell }, highest) {
  const columns = Math.round(2 * half[0] / cell) + 1, rows = Math.round(2 * half[1] / cell) + 1;
  const sum = new Float64Array(columns * rows).fill(highest ? -Infinity : 0), count = new Uint32Array(columns * rows);
  return { half, cell, columns, rows, sum, count,
    add(k, v) { count[k]++; if (highest) sum[k] = Math.max(sum[k], v); else sum[k] += v; },
    get(k) { return count[k] ? (highest ? sum[k] : sum[k] / count[k]) : NaN; } };
}

const fine = { half: NEAR.half, cell: 1 };
const nearGround = area(NEAR), nearDetail = area(fine), nearTop = area(fine, true);
const farGround = area(FAR), farTop = area(FAR, true);
await Promise.all([raster('NMT', [nearGround, nearDetail, farGround]), raster('NMPT', [nearTop, farTop])]);

const lakeRings = assemble(relations.get(LAKE).members.filter(m => m.role === 'outer' && ways.has(m.ref)).map(m => line(ways.get(m.ref))));
const islets = relations.get(LAKE).members.filter(m => m.role === 'inner' && m.ref !== ISLAND && ways.has(m.ref)).map(m => line(ways.get(m.ref)));
const levels = [];
for (let k = 0; k < farGround.sum.length; k++) if (farGround.count[k]) levels.push(farGround.get(k));
const bins = new Map();
for (const v of levels) bins.set(Math.round(v * 10), (bins.get(Math.round(v * 10)) ?? 0) + 1);
const level = [...bins].sort((a, b) => b[1] - a[1])[0][0] / 10;

/** Tree tops are local maxima of the canopy height. Taller trees claim a wider neighbourhood. */
function trees(top, ground, cell, reach) {
  const list = [];
  const height = (i, j) => i < 0 || j < 0 || i >= top.columns || j >= top.rows ? 0 : top.get(j * top.columns + i) - ground(i, j);
  const field = new Float32Array(top.columns * top.rows);
  for (let j = 0; j < top.rows; j++) for (let i = 0; i < top.columns; i++) field[j * top.columns + i] = height(i, j) || 0;
  const blurred = field.map((v, k) => (v * 2 + (field[k - 1] ?? 0) + (field[k + 1] ?? 0) + (field[k - top.columns] ?? 0) + (field[k + top.columns] ?? 0)) / 6);
  for (let j = 1; j < top.rows - 1; j++) for (let i = 1; i < top.columns - 1; i++) {
    const k = j * top.columns + i, h = blurred[k];
    if (field[k] < 2.2 || field[k] > 48) continue;
    const r = Math.max(1, Math.round(reach(h) / cell));
    let highest = true;
    for (let y = -r; y <= r && highest; y++) for (let x = -r; x <= r; x++) {
      if ((x || y) && x * x + y * y <= r * r) {
        const o = blurred[(j + y) * top.columns + i + x];
        if (o > h || (o === h && (y < 0 || (y === 0 && x < 0)))) { highest = false; break; }
      }
    }
    if (highest) list.push([i * cell - top.half[0], j * cell - top.half[1], field[k]]);
  }
  return list;
}
const nearTrees = trees(nearTop, (i, j) => nearDetail.get(j * nearDetail.columns + i), 1, h => 1.3 + h * 0.085);
const close = p => Math.abs(p[0]) < NEAR.half[0] && Math.abs(p[1]) < NEAR.half[1];
const areas = [], paths = [], piers = [], buildings = [];
for (const way of ways.values()) {
  const t = way.tags;
  if (!t) continue;
  const points = line(way);
  if (!points.some(close)) continue;
  if (t.building) buildings.push(points);
  else if (t.man_made === 'pier') piers.push(points);
  else if (t.highway) paths.push(points);
  else if (t.natural || t.landuse) areas.push({ kind: t.wetland ?? t.natural ?? t.landuse, leaf: t.leaf_type, points });
}

const round = (v, n) => Math.round(v * n) / n;
const packed = a => {
  const values = new Int16Array(a.sum.length);
  for (let k = 0; k < values.length; k++) { const v = a.get(k); values[k] = Number.isFinite(v) ? Math.round((v - level) * 50) : -32768; }
  return Buffer.from(values.buffer).toString('base64');
};
const flat = list => { const v = new Int16Array(list.length * 3); list.forEach((t, i) => v.set(t.map((n, k) => Math.round(n * (k === 2 ? 50 : 10))), i * 3)); return Buffer.from(v.buffer).toString('base64'); };
const canopy = Buffer.from(Uint8Array.from(farTop.sum, (v, k) => Math.min(60, Math.max(0, Math.round(farTop.count[k] && farGround.count[k] ? v - farGround.get(k) : 0))))).toString('base64');
const data = {
  credit: 'Map data © OpenStreetMap contributors (ODbL). Heights: GUGiK, NMT and NMPT, 2022.',
  origin: origin.map(v => round(v, 10)), level,
  island: line(ways.get(ISLAND)), lake: lakeRings, islets,
  near: { half: NEAR.half, cell: NEAR.cell, columns: nearGround.columns, rows: nearGround.rows, heights: packed(nearGround) },
  far: { half: FAR.half, cell: FAR.cell, columns: farGround.columns, rows: farGround.rows, heights: packed(farGround), canopy },
  trees: flat(nearTrees), areas, paths, piers, buildings,
};
writeFileSync(join(output, 'bielawa.json'), JSON.stringify(data));
const hs = nearTrees.map(t => t[2]).sort((a, b) => a - b);
console.log({ level, near: [nearGround.columns, nearGround.rows], missingNear: nearGround.count.filter(c => !c).length, missingFar: farGround.count.filter(c => !c).length,
  top: round(Math.max(...levels) - level, 10), nearTrees: nearTrees.length, treeHeights: [0.1, 0.5, 0.9, 1].map(q => hs[Math.min(hs.length - 1, Math.floor(q * hs.length))]),
  wooded: farTop.sum.filter((v, k) => v - farGround.get(k) > 5).length, lake: lakeRings.map(r => r.length), islets: islets.length, areas: areas.length, paths: paths.length, piers: piers.length, buildings: buildings.length });
