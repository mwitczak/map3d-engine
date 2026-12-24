// Turn an OpenStreetMap extract, 5 m NMT elevation tiles and GUGiK LoD1 GML buildings into poznan.json.
//   node convert.mjs <osm-dir> <nmt-dir> <lod1-zip-or-dir> <output-dir>
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';

const [osmDir, nmtDir, lod1Path, outDir] = process.argv.slice(2);
if (!osmDir || !nmtDir || !lod1Path || !outDir) {
  console.error('Usage: node convert.mjs <osm-dir> <nmt-dir> <lod1-zip-or-dir> <output-dir>');
  process.exit(1);
}

// Poznań city centre: Plac Mickiewicza, Park Mickiewicza, Zamek Cesarski, Opera and Most Uniwersytecki.
const ORIGIN_LON = 16.9165;
const ORIGIN_LAT = 52.4086;
const HALF = 340;
const FAR_HALF = 1100;
const NEAR_CELL = 10;
const FAR_CELL = 40;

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

const origin = toGrid(ORIGIN_LON, ORIGIN_LAT);
const round1 = v => Math.round(v * 10) / 10;
const round2 = v => Math.round(v * 100) / 100;
const toLocal = (lon, lat) => {
  const [x, y] = toGrid(lon, lat);
  return [round1(x - origin[0]), round1(y - origin[1])];
};

function walkFiles(dir, match, out = []) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) walkFiles(full, match, out);
    else if (match(name, full)) out.push(full);
  }
  return out;
}

function readJsonOrGz(file) {
  const raw = readFileSync(file);
  return JSON.parse(file.endsWith('.gz') ? gunzipSync(raw).toString('utf8') : raw.toString('utf8'));
}

// 1. Load NMT elevation grids overlapping FAR_HALF.
const marginDegLat = (FAR_HALF + 150) / 111320;
const marginDegLon = (FAR_HALF + 150) / (111320 * Math.cos(ORIGIN_LAT * Math.PI / 180));
const minLat = ORIGIN_LAT - marginDegLat, maxLat = ORIGIN_LAT + marginDegLat;
const minLon = ORIGIN_LON - marginDegLon, maxLon = ORIGIN_LON + marginDegLon;

const elevFiles = walkFiles(nmtDir, n => n.endsWith('.json') || n.endsWith('.json.gz'));
const elevTiles = [];
const tileCoords = [];
for (const file of elevFiles) {
  const tile = readJsonOrGz(file);
  if (!tile.bounds || !tile.heights) continue;
  const [s, w, n, e] = tile.bounds;
  if (n < minLat || s > maxLat || e < minLon || w > maxLon) continue;
  elevTiles.push(tile);
  const m = /g1_(-?\d+)_(-?\d+)\.json/.exec(file);
  if (m) tileCoords.push([m[1], m[2]]);
}
if (!elevTiles.length) throw new Error(`No NMT elevation tiles found near ${ORIGIN_LAT}, ${ORIGIN_LON}`);

// Build a lookup from local (x, y) to NMT elevation using bilinear interpolation.
const ky = 111320;
const kx = 111320 * Math.cos(ORIGIN_LAT * Math.PI / 180);
function sampleNmt(x, y) {
  const lat = ORIGIN_LAT + y / ky;
  const lon = ORIGIN_LON + x / kx;
  for (const g of elevTiles) {
    const [s, w, n, e] = g.bounds;
    if (lat >= s && lat <= n && lon >= w && lon <= e) {
      const u = ((lon - w) / (e - w)) * (g.size - 1);
      const v = ((n - lat) / (n - s)) * (g.size - 1);
      const i = Math.min(g.size - 2, Math.max(0, Math.floor(u)));
      const j = Math.min(g.size - 2, Math.max(0, Math.floor(v)));
      const fx = u - i, fy = v - j;
      const at = (a, b) => g.heights[b * g.size + a];
      return (1 - fx) * (1 - fy) * at(i, j) + fx * (1 - fy) * at(i + 1, j) + (1 - fx) * fy * at(i, j + 1) + fx * fy * at(i + 1, j + 1);
    }
  }
  return NaN;
}

// 2. Load OSM elements (use matching g1 tiles if present, otherwise all JSON/GZ files in osmDir).
const elements = new Map();
const targetedOsm = [];
for (const [tx, ty] of tileCoords) {
  for (const ext of ['.json.gz', '.json']) {
    const candidate = join(osmDir, tx, `g1_${tx}_${ty}${ext}`);
    if (existsSync(candidate)) targetedOsm.push(candidate);
  }
}
const osmFiles = targetedOsm.length ? targetedOsm : walkFiles(osmDir, n => n.endsWith('.json') || n.endsWith('.json.gz'));
for (const file of osmFiles) {
  const data = readJsonOrGz(file);
  for (const e of data.elements ?? []) elements.set(`${e.type}/${e.id}`, e);
}

// 3. Load GUGiK LoD1 buildings from zip or folder, keeping sheets overlapping FAR_HALF.
function readLod1Buildings() {
  const boxMinE = origin[0] - HALF - 80, boxMaxE = origin[0] + HALF + 80;
  const boxMinN = origin[1] - HALF - 80, boxMaxN = origin[1] + HALF + 80;
  const sheets = [];
  if (statSync(lod1Path).isDirectory()) {
    for (const file of walkFiles(lod1Path, n => n.endsWith('.gml'))) sheets.push(readFileSync(file, 'utf8'));
  } else {
    const names = execFileSync('unzip', ['-Z1', lod1Path], { encoding: 'utf8' })
      .trim().split('\n').filter(n => n.endsWith('.gml'));
    for (const name of names) {
      const head = execFileSync('unzip', ['-p', lod1Path, name], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
      const lo = /<gml:lowerCorner>([^<]+)<\/gml:lowerCorner>/.exec(head)?.[1]?.trim().split(/\s+/).map(Number);
      const hi = /<gml:upperCorner>([^<]+)<\/gml:upperCorner>/.exec(head)?.[1]?.trim().split(/\s+/).map(Number);
      if (!lo || !hi) continue;
      if (hi[0] < boxMinE || lo[0] > boxMaxE || hi[1] < boxMinN || lo[1] > boxMaxN) continue;
      sheets.push(head);
    }
  }
  const buildings = [];
  for (const gml of sheets) {
    for (const m of gml.matchAll(/<bldg:Building\b[\s\S]*?<\/bldg:Building>/g)) {
      const block = m[0];
      const h = Number(/<bldg:measuredHeight[^>]*>([^<]+)<\/bldg:measuredHeight>/.exec(block)?.[1]);
      const pos = /<gml:posList>([^<]+)<\/gml:posList>/.exec(block)?.[1];
      if (!pos || !Number.isFinite(h)) continue;
      const nums = pos.trim().split(/\s+/).map(Number);
      const ring = [];
      let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, sx = 0, sy = 0;
      for (let i = 0; i + 2 < nums.length; i += 3) {
        const x = nums[i] - origin[0], y = nums[i + 1] - origin[1];
        ring.push([x, y]);
        sx += x; sy += y;
        if (x < minX) minX = x; if (x > maxX) maxX = x;
        if (y < minY) minY = y; if (y > maxY) maxY = y;
      }
      if (ring.length < 3 || maxX < -HALF - 60 || minX > HALF + 60 || maxY < -HALF - 60 || minY > HALF + 60) continue;
      buildings.push({ ring, cx: sx / ring.length, cy: sy / ring.length, minX, maxX, minY, maxY, height: h });
    }
  }
  return buildings;
}

const lod1Buildings = readLod1Buildings();

function ringArea(ring) {
  let sum = 0;
  for (let i = 0; i < ring.length; i++) {
    const [x0, y0] = ring[i], [x1, y1] = ring[(i + 1) % ring.length];
    sum += x0 * y1 - x1 * y0;
  }
  return Math.abs(sum) / 2;
}

function insideRing(ring, x, y) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function cleanRing(raw) {
  const pts = [];
  for (const p of raw) {
    if (!p) continue;
    const pt = toLocal(p.lon, p.lat);
    if (!pts.length || Math.hypot(pt[0] - pts.at(-1)[0], pt[1] - pts.at(-1)[1]) >= 0.15) pts.push(pt);
  }
  if (pts.length > 1 && Math.hypot(pts[0][0] - pts.at(-1)[0], pts[0][1] - pts.at(-1)[1]) < 0.15) pts.pop();
  return pts;
}

function cleanLine(raw) {
  const pts = [];
  for (const p of raw) {
    if (!p) continue;
    const pt = toLocal(p.lon, p.lat);
    if (!pts.length || Math.hypot(pt[0] - pts.at(-1)[0], pt[1] - pts.at(-1)[1]) >= 0.2) pts.push(pt);
  }
  return pts;
}

function intersectsBox(pts, half) {
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const [x, y] of pts) {
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
  }
  return maxX >= -half && minX <= half && maxY >= -half && minY <= half;
}

function parseNumeric(value) {
  if (!value) return NaN;
  const n = parseFloat(String(value).replace(',', '.'));
  return Number.isFinite(n) ? n : NaN;
}

// 4. Buildings (OSM footprints + GUGiK LoD1 heights).
function mapFacade(tags) {
  const m = `${tags['building:material'] ?? ''} ${tags['building:facade:material'] ?? ''}`.toLowerCase();
  if (m.includes('glass')) return 'glass';
  if (m.includes('brick')) return 'brick';
  if (m.includes('sandstone')) return 'sandstone';
  if (m.includes('stone')) return 'stone';
  if (m.includes('plaster') || m.includes('stucco')) return 'plaster';
  const c = (tags['building:colour'] ?? '').toLowerCase();
  if (c === 'white' || c === '#ffffff') return 'cream';
  if (c.includes('yellow') || c.includes('beige') || c.includes('ochre')) return 'ochre';
  if (c.includes('red') || c.includes('terracotta')) return 'terracotta';
  if (c.includes('grey') || c.includes('gray')) return 'stone';
  return undefined;
}

function mapKind(tags) {
  const b = (tags.building ?? '').toLowerCase();
  if (b === 'apartments' || b === 'residential') return 'apartments';
  if (b === 'house' || b === 'detached' || b === 'semidetached_house' || b === 'terrace') return 'house';
  if (b === 'retail' || b === 'commercial' || b === 'kiosk') return 'retail';
  if (b === 'office') return 'office';
  if (b === 'church' || b === 'chapel' || b === 'cathedral' || b === 'monastery') return 'church';
  if (b === 'university' || b === 'school' || b === 'college') return 'university';
  if (b === 'hotel') return 'hotel';
  if (b === 'civic' || b === 'public' || b === 'theatre' || b === 'museum') return 'civic';
  return 'generic';
}

function mapRoof(tags, levels) {
  const s = (tags['roof:shape'] ?? '').toLowerCase();
  const h = parseNumeric(tags['roof:height']);
  const mat = (tags['roof:material'] ?? '').toLowerCase();
  const material = mat.includes('copper') ? 'copper' : mat.includes('slate') ? 'slate' : mat.includes('metal') ? 'slate' : undefined;
  const base = material ? { material } : {};
  if (s === 'dome' || s === 'onion') return { shape: 'dome', ...base, ...(h >= 1 ? { height: round1(h) } : {}) };
  if (s === 'gabled') return { shape: 'gabled', ...base, ...(h >= 1 ? { height: round1(h) } : {}) };
  if (s === 'hipped' || s === 'half-hipped') return { shape: 'hipped', ...base, ...(h >= 1 ? { height: round1(h) } : {}) };
  if (s === 'pyramidal') return { shape: 'pyramidal', ...base, ...(h >= 1 ? { height: round1(h) } : {}) };
  if (s === 'skillion') return { shape: 'skillion', ...base, ...(h >= 1 ? { height: round1(h) } : {}) };
  if (s === 'flat') return { shape: 'flat', ...base };
  if (s === 'mansard' || s === 'many') return { shape: 'hipped', ...base };
  const b = (tags.building ?? '').toLowerCase();
  if (b === 'church' || b === 'chapel') return { shape: 'gabled', material: material ?? 'copper' };
  if ((tags.name ?? '').includes('Teatr Wielki')) return { shape: 'hipped', material: 'copper', height: 4.5 };
  if (levels <= 5) return { shape: 'pitched', assumed: true, ...base };
  return { shape: 'flat', ...base };
}

const buildings = [];
let matchedLod1 = 0;
for (const e of elements.values()) {
  if (!e.polygons || !e.tags?.building) continue;
  const bTag = String(e.tags.building).toLowerCase();
  if (bTag === 'roof' || bTag === 'construction' || bTag === 'ruins') continue;
  for (let pIdx = 0; pIdx < e.polygons.length; pIdx++) {
    const poly = e.polygons[pIdx];
    const outer = cleanRing(poly[0] ?? []);
    if (outer.length < 3 || ringArea(outer) < 12 || !intersectsBox(outer, HALF + 15)) continue;
    const holes = poly.slice(1).map(cleanRing).filter(h => h.length >= 3 && ringArea(h) >= 4);
    const cx = outer.reduce((s, p) => s + p[0], 0) / outer.length;
    const cy = outer.reduce((s, p) => s + p[1], 0) / outer.length;

    let match = null;
    for (const l of lod1Buildings) {
      if (cx >= l.minX - 2 && cx <= l.maxX + 2 && cy >= l.minY - 2 && cy <= l.maxY + 2 && insideRing(l.ring, cx, cy)) {
        match = l;
        break;
      }
    }
    if (!match) {
      let bestD = 18;
      for (const l of lod1Buildings) {
        if (cx < l.minX - 12 || cx > l.maxX + 12 || cy < l.minY - 12 || cy > l.maxY + 12) continue;
        const d = Math.hypot(cx - l.cx, cy - l.cy);
        if (d < bestD) { bestD = d; match = l; }
      }
    }
    if (match) matchedLod1++;

    const rawLevels = parseNumeric(e.tags['building:levels']);
    const levels = Number.isFinite(rawLevels) && rawLevels >= 1
      ? Math.min(20, Math.round(rawLevels))
      : match
        ? Math.max(1, Math.min(20, Math.round(match.height / 3.4)))
        : 3;
    const osmHeight = parseNumeric(e.tags.height);
    const height = match
      ? round1(Math.max(3, Math.min(75, match.height)))
      : Number.isFinite(osmHeight) && osmHeight >= 2.5
        ? round1(Math.min(75, osmHeight))
        : undefined;

    const kind = mapKind(e.tags);
    const facade = mapFacade(e.tags);
    const roof = mapRoof(e.tags, levels);
    const windows = bTag === 'garage' || bTag === 'garages' || bTag === 'shed' ? false : undefined;

    buildings.push({
      key: pIdx ? `${e.type[0]}${e.id}_${pIdx}` : `${e.type[0]}${e.id}`,
      outer,
      ...(holes.length ? { holes } : {}),
      levels,
      ...(height ? { height } : {}),
      kind,
      ...(facade ? { facade } : {}),
      roof,
      ...(windows === false ? { windows } : {}),
    });
  }
}

// 5. Streets, bridge, paths, crossings and tracks.
const ROAD_TYPES = new Set(['primary', 'secondary', 'tertiary', 'unclassified', 'residential', 'living_street', 'service', 'pedestrian']);
const DEFAULT_WIDTH = { primary: 11, secondary: 9.5, tertiary: 8.5, unclassified: 7, residential: 6.5, living_street: 5.5, service: 4.5, pedestrian: 7 };

function streetWidth(tags) {
  const w = parseNumeric(tags.width);
  if (Number.isFinite(w) && w >= 2.5 && w <= 24) return round1(w);
  const lanes = parseNumeric(tags.lanes);
  if (Number.isFinite(lanes) && lanes >= 1) return round1(Math.max(3.5, Math.min(18, lanes * 3.2)));
  return DEFAULT_WIDTH[tags.highway] ?? 6.5;
}

function streetLanes(tags, width) {
  if (tags.highway === 'pedestrian' || tags.highway === 'service' || tags.highway === 'living_street' || width < 5.5) return undefined;
  const total = parseNumeric(tags.lanes);
  const oneway = tags.oneway === 'yes' || tags.oneway === '1';
  if (oneway) {
    const f = Number.isFinite(total) && total >= 1 ? Math.min(4, Math.round(total)) : width >= 7 ? 2 : 1;
    return { forward: f, backward: 0 };
  }
  if (Number.isFinite(total) && total >= 2) {
    const f = Math.ceil(total / 2), b = Math.floor(total / 2);
    return { forward: f, backward: b };
  }
  return { forward: 1, backward: 1 };
}

function streetWalks(tags) {
  if (tags.highway === 'service' || tags.highway === 'pedestrian') return undefined;
  const sw = tags.sidewalk;
  if (sw === 'no' || sw === 'none') return undefined;
  if (sw === 'left') return { left: 2.2 };
  if (sw === 'right') return { right: 2.2 };
  return { left: 2.2, right: 2.2 };
}

// Most Uniwersytecki viaduct corridor over the railway cutting (includes central pier span and tramways).
const inUniCorridor = pts => {
  const minX = Math.min(...pts.map(p => p[0])), maxX = Math.max(...pts.map(p => p[0]));
  const minY = Math.min(...pts.map(p => p[1])), maxY = Math.max(...pts.map(p => p[1]));
  return minX >= -252 && maxX <= -138 && minY >= -142 && maxY <= -55;
};
const isUniBridge = (pts, tags) =>
  tags.railway !== 'rail' &&
  ((tags.bridge && tags.bridge !== 'no' && Number(tags.layer ?? 1) >= 1 &&
    pts.some(([x, y]) => x >= -255 && x <= -135 && y >= -155 && y <= -55)) ||
    (inUniCorridor(pts) && (tags.railway === 'tram' || /Most Uniwersytecki|Dworcowa/.test(tags.name ?? '') || tags.highway === 'tertiary')));

const streets = [];
const bridgeStreets = [];
const paths = [];
const bridgePaths = [];
const crossings = [];
const trams = [];
const bridgeTrams = [];
const rails = [];
const seenWaySegments = new Set();

function deduplicateLine(pts) {
  const out = [pts[0]];
  for (let i = 1; i < pts.length; i++) {
    const a = out.at(-1), b = pts[i];
    if (Math.hypot(b[0] - a[0], b[1] - a[1]) < 0.25) continue;
    // Skip immediate backtracking A -> B -> A.
    if (out.length >= 2 && Math.hypot(b[0] - out.at(-2)[0], b[1] - out.at(-2)[1]) < 0.25) continue;
    out.push(b);
  }
  return out;
}

for (const e of elements.values()) {
  if (e.type === 'node' && e.tags?.highway === 'crossing') {
    const pt = toLocal(e.lon, e.lat);
    if (Math.abs(pt[0]) <= HALF + 10 && Math.abs(pt[1]) <= HALF + 10) crossings.push({ at: pt });
    continue;
  }
  if (!e.geometry || !e.tags) continue;
  const t = e.tags;
  if (t.tunnel && t.tunnel !== 'no') continue;
  const pts = deduplicateLine(cleanLine(e.geometry));
  if (pts.length < 2 || !intersectsBox(pts, HALF + 25)) continue;

  const hw = t.highway;
  if (hw && ROAD_TYPES.has(hw)) {
    const width = streetWidth(t);
    const lanes = streetLanes(t, width);
    const walks = streetWalks(t);
    const paved = !['gravel', 'dirt', 'ground', 'unpaved', 'compacted'].includes(t.surface ?? '');
    const segKey = `${pts[0].join(',')}|${pts.at(-1).join(',')}`;
    const revKey = `${pts.at(-1).join(',')}|${pts[0].join(',')}`;
    if (seenWaySegments.has(segKey) || seenWaySegments.has(revKey)) continue;
    seenWaySegments.add(segKey);
    const obj = {
      key: `w${e.id}`,
      line: pts,
      width,
      ...(walks ? { walks } : {}),
      ...(lanes ? { lanes } : {}),
      ...(paved ? {} : { paved: false }),
    };
    if (isUniBridge(pts, t)) bridgeStreets.push(obj);
    else streets.push(obj);
  } else if (t.footway === 'crossing' || t.cycleway === 'crossing') {
    crossings.push({ line: pts, ...(t.cycleway === 'crossing' ? { cycle: true } : {}) });
  } else if (hw === 'cycleway') {
    const obj = { key: `c${e.id}`, line: pts, width: 2.2, kind: 'cycleway' };
    if (isUniBridge(pts, t)) bridgePaths.push(obj);
    else paths.push(obj);
  } else if (hw === 'footway' || hw === 'path' || hw === 'steps') {
    const obj = { key: `p${e.id}`, line: pts, width: hw === 'steps' ? 2.4 : 2.0, kind: 'path' };
    if (isUniBridge(pts, t)) bridgePaths.push(obj);
    else paths.push(obj);
  }

  if (t.railway === 'tram') {
    const obj = { key: `t${e.id}`, line: pts, wire: true, gauge: 1.435 };
    if (isUniBridge(pts, t)) bridgeTrams.push(obj);
    else trams.push(obj);
  } else if (t.railway === 'rail') {
    // Under Most Teatralny (y ~ 155..215), hide tracks where the road stays at bridge-deck NMT height.
    const hidden = [{ line: [[-185, 160], [-185, 212]], width: 45 }, { line: [[-145, 160], [-145, 212]], width: 45 }];
    rails.push({ key: `r${e.id}`, line: pts, wire: true, gauge: 1.435, hidden });
  }
}

// Compute shared joints where bridge streets meet ground streets so kerbs and parapets open cleanly.
const bridgeJoints = [];
const groundEndNodes = [];
for (const s of streets) {
  groundEndNodes.push({ s, idx: 0, pt: s.line[0] }, { s, idx: s.line.length - 1, pt: s.line.at(-1) });
}
let jointSeq = 0;
for (const bs of bridgeStreets) {
  for (const bIdx of [0, bs.line.length - 1]) {
    const bp = bs.line[bIdx];
    const matches = groundEndNodes.filter(g => Math.hypot(g.pt[0] - bp[0], g.pt[1] - bp[1]) < 0.8);
    if (!matches.length) continue;
    const name = `j${jointSeq++}`;
    bridgeJoints.push(name);
    bs.nodes ??= bs.line.map(() => null);
    bs.nodes[bIdx] = name;
    for (const m of matches) {
      m.s.nodes ??= m.s.line.map(() => null);
      m.s.nodes[m.idx] = name;
      m.s.line[m.idx] = [...bp];
    }
  }
}

// 6. Build smoothed tram routes for animated trams in film.js.
function buildTramCorridor(yPred) {
  const segs = [...trams, ...bridgeTrams]
    .filter(t => t.line.some(p => yPred(p)))
    .map(t => t.line);
  // Assemble longest continuous chain of segments.
  const used = new Set();
  let best = [];
  for (let start = 0; start < segs.length; start++) {
    if (used.has(start)) continue;
    let chain = [...segs[start]];
    used.add(start);
    let grew = true;
    while (grew) {
      grew = false;
      for (let i = 0; i < segs.length; i++) {
        if (used.has(i)) continue;
        const p = segs[i];
        const dEnd = Math.hypot(p[0][0] - chain.at(-1)[0], p[0][1] - chain.at(-1)[1]);
        const dEndRev = Math.hypot(p.at(-1)[0] - chain.at(-1)[0], p.at(-1)[1] - chain.at(-1)[1]);
        const dStart = Math.hypot(p.at(-1)[0] - chain[0][0], p.at(-1)[1] - chain[0][1]);
        const dStartRev = Math.hypot(p[0][0] - chain[0][0], p[0][1] - chain[0][1]);
        if (dEnd < 1) { chain.push(...p.slice(1)); used.add(i); grew = true; }
        else if (dEndRev < 1) { chain.push(...[...p].reverse().slice(1)); used.add(i); grew = true; }
        else if (dStart < 1) { chain = [...p.slice(0, -1), ...chain]; used.add(i); grew = true; }
        else if (dStartRev < 1) { chain = [...[...p].reverse().slice(0, -1), ...chain]; used.add(i); grew = true; }
      }
    }
    if (chain.length > best.length) best = chain;
  }
  return best;
}

const tramRoutes = [
  buildTramCorridor(([, y]) => y > -160 && y < -70),
  buildTramCorridor(([x, y]) => x < -140 && y > 0 && y < 320),
].filter(r => r.length >= 2);

// 7. Parks, water basins and trees.
const parks = [];
const water = [];
for (const e of elements.values()) {
  if (!e.polygons || !e.tags) continue;
  const t = e.tags;
  const isPark = t.leisure === 'park' || t.landuse === 'grass' || t.leisure === 'garden' || t.landuse === 'meadow' || t.natural === 'wood';
  const isWater = t.natural === 'water';
  if (!isPark && !isWater) continue;
  for (const poly of e.polygons) {
    const outer = cleanRing(poly[0] ?? []);
    if (outer.length < 3 || ringArea(outer) < (isWater ? 8 : 30) || !intersectsBox(outer, HALF + 40)) continue;
    const holes = poly.slice(1).map(cleanRing).filter(h => h.length >= 3 && ringArea(h) >= 4);
    (isWater ? water : parks).push({ outer, ...(holes.length ? { holes } : {}) });
  }
}

const SPECIES = ['linden', 'maple', 'oak', 'birch', 'pine', 'spruce'];
function speciesIndex(tags) {
  const s = `${tags.genus ?? ''} ${tags.species ?? ''} ${tags['species:pl'] ?? ''}`.toLowerCase();
  if (s.includes('tilia') || s.includes('lipa')) return 0;
  if (s.includes('acer') || s.includes('klon')) return 1;
  if (s.includes('quercus') || s.includes('dąb') || s.includes('dab')) return 2;
  if (s.includes('betula') || s.includes('brzoz')) return 3;
  if (s.includes('pinus') || s.includes('sosn')) return 4;
  if (s.includes('picea') || s.includes('świerk') || s.includes('swierk')) return 5;
  if (tags.leaf_type === 'needleleaved') return 4;
  return 0;
}

const trees = [];
for (const e of elements.values()) {
  if (e.type !== 'node' || e.tags?.natural !== 'tree') continue;
  const [x, y] = toLocal(e.lon, e.lat);
  if (Math.abs(x) > HALF - 2 || Math.abs(y) > HALF - 2) continue;
  const h = parseNumeric(e.tags.height);
  const crown = parseNumeric(e.tags.diameter_crown);
  const tall = Number.isFinite(h) && h >= 3 && h <= 35 ? h : Number.isFinite(crown) ? Math.min(24, Math.max(7, crown * 1.6)) : 11;
  trees.push([x, y, round1(tall), speciesIndex(e.tags)]);
}

// 8. Pack NMT grids cleanly, lowering the ALS bridge-deck spikes on the railway cutting under Most Uniwersytecki.
function distToSegments(x, y, list) {
  let best = Infinity;
  for (const item of list) {
    const line = item.line;
    for (let i = 1; i < line.length; i++) {
      const [ax, ay] = line[i - 1], [bx, by] = line[i];
      const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy || 1;
      const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / l2));
      const d = Math.hypot(x - ax - t * dx, y - ay - t * dy);
      if (d < best) best = d;
    }
  }
  return best;
}

function sampleGrid(half, cell, carveCutting) {
  const columns = Math.round((2 * half) / cell);
  const rows = Math.round((2 * half) / cell);
  const values = new Float32Array((columns + 1) * (rows + 1));
  // Compute flat floor height for Park Mickiewicza reflecting basin if present.
  const pond = water[0]?.outer;
  const pondZ = pond ? Math.min(...pond.map(([px, py]) => sampleNmt(px, py))) : NaN;
  const pondBox = pond ? [
    Math.min(...pond.map(p => p[0])) - 4, Math.max(...pond.map(p => p[0])) + 4,
    Math.min(...pond.map(p => p[1])) - 4, Math.max(...pond.map(p => p[1])) + 4,
  ] : null;
  for (let row = 0; row <= rows; row++) {
    const y = half - row * cell;
    for (let col = 0; col <= columns; col++) {
      const x = -half + col * cell;
      let z = sampleNmt(x, y);
      if (carveCutting) {
        // Under Most Uniwersytecki and the southern cutting (y < 60), ALS returns bridge decks (~82 m) instead of track bed (~76 m).
        if (y < 60 && distToSegments(x, y, rails) < 16 && z > 77.6) {
          const floor = x < -180 ? 76.8 : 75.8;
          z = Math.min(z, floor);
        }
        // Keep the eastern abutment of Most Uniwersytecki flush with the approach street (~81.2 m).
        if (x >= -144 && x <= -122 && y >= -132 && y <= -85 && z < 81.2) {
          z = 81.2;
        }
        // Level the ground across the Park Mickiewicza reflecting basin so the water surface sits flush.
        if (pondBox && Number.isFinite(pondZ) && x >= pondBox[0] && x <= pondBox[1] && y >= pondBox[2] && y <= pondBox[3]) {
          z = pondZ;
        }
      }
      values[row * (columns + 1) + col] = z;
    }
  }
  return { columns, rows, values };
}

const nearGrid = sampleGrid(HALF, NEAR_CELL, true);
const farGrid = sampleGrid(FAR_HALF, FAR_CELL, false);
let minZ = Infinity, maxZ = -Infinity;
for (const v of nearGrid.values) {
  if (Number.isFinite(v)) {
    if (v < minZ) minZ = v;
    if (v > maxZ) maxZ = v;
  }
}
const level = Math.floor(minZ * 2) / 2;

function packGrid(half, cell, { columns, rows, values }) {
  const packed = new Int16Array(values.length);
  for (let i = 0; i < values.length; i++) {
    packed[i] = Number.isFinite(values[i]) ? Math.round((values[i] - level) * 50) : -32768;
  }
  return { half, cell, columns, rows, heights: Buffer.from(packed.buffer).toString('base64') };
}

const packedTrees = new Int16Array(trees.length * 4);
trees.forEach(([x, y, h, sp], i) => {
  packedTrees[i * 4] = Math.round(x * 10);
  packedTrees[i * 4 + 1] = Math.round(y * 10);
  packedTrees[i * 4 + 2] = Math.round(h * 50);
  packedTrees[i * 4 + 3] = sp;
});

// Compute Most Uniwersytecki bridge deck profile endpoints from ground heights at the west and east abutments.
const deckSpan = {
  westX: -245,
  westZ: round2((sampleNmt(-245, -100) || 82.4) - level),
  eastX: -140,
  eastZ: round2(Math.max(81.0, sampleNmt(-120, -110) || 81.2) - level),
};

const out = {
  credit: 'Map data © OpenStreetMap contributors (ODbL). Terrain NMT and 3D LoD1 building heights: GUGiK.',
  origin: origin.map(v => round1(v)),
  lat: ORIGIN_LAT,
  lon: ORIGIN_LON,
  level,
  near: packGrid(HALF, NEAR_CELL, nearGrid),
  far: packGrid(FAR_HALF, FAR_CELL, farGrid),
  buildings,
  streets,
  paths,
  crossings,
  trams,
  rails,
  bridge: {
    span: deckSpan,
    streets: bridgeStreets,
    paths: bridgePaths,
    trams: bridgeTrams,
    joints: bridgeJoints,
  },
  tramRoutes,
  parks,
  water,
  species: SPECIES,
  trees: Buffer.from(packedTrees.buffer).toString('base64'),
};

mkdirSync(outDir, { recursive: true });
const outFile = join(outDir, 'poznan.json');
writeFileSync(outFile, JSON.stringify(out));
const bytes = statSync(outFile).size;
console.log({
  bytes,
  level,
  elevationRange: [round2(minZ - level), round2(maxZ - level)],
  buildings: buildings.length,
  matchedLod1,
  streets: streets.length,
  bridgeStreets: bridgeStreets.length,
  bridgePaths: bridgePaths.length,
  bridgeTrams: bridgeTrams.length,
  bridgeJoints: bridgeJoints.length,
  paths: paths.length,
  crossings: crossings.length,
  trams: trams.length,
  rails: rails.length,
  tramRoutes: tramRoutes.map(r => r.length),
  parks: parks.length,
  water: water.length,
  trees: trees.length,
});
