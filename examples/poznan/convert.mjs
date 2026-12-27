// Turn an OpenStreetMap extract, 5 m NMT elevation tiles and GUGiK LoD1 GML buildings into poznan.json.
//   node convert.mjs <osm-dir> <nmt-dir> <lod1-zip-or-dir> <output-dir>
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { mapBuildingEvidence } from '../../osm/index.js';

const [osmDir, nmtDir, lod1Path, outDir] = process.argv.slice(2);
if (!osmDir || !nmtDir || !lod1Path || !outDir) {
  console.error('Usage: node convert.mjs <osm-dir> <nmt-dir> <lod1-zip-or-dir> <output-dir>');
  process.exit(1);
}

// Poznań, Jeżyce: Owalnica on ul. Kościelna and surrounding streets.
const ORIGIN_LON = 16.9060;
const ORIGIN_LAT = 52.4158;
const HALF = 350;
const FAR_HALF = 1100;
const SURROUND_HALF = 840;
const NEAR_CELL = 10;
const FAR_CELL = 40;
const COVER_CELL = 20;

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

// 2. Load OSM elements from matching g1 tiles (or all JSON/GZ files in osmDir).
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

// 3. Load GUGiK LoD1 buildings from zip or folder covering SURROUND_HALF.
function readLod1Buildings() {
  const boxMinE = origin[0] - SURROUND_HALF - 80, boxMaxE = origin[0] + SURROUND_HALF + 80;
  const boxMinN = origin[1] - SURROUND_HALF - 80, boxMaxN = origin[1] + SURROUND_HALF + 80;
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
      if (ring.length < 3 || maxX < -SURROUND_HALF - 60 || minX > SURROUND_HALF + 60 || maxY < -SURROUND_HALF - 60 || minY > SURROUND_HALF + 60) continue;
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

function cleanRing(raw, minStep = 0.25) {
  const pts = [];
  for (const p of raw) {
    if (!p) continue;
    const pt = toLocal(p.lon, p.lat);
    if (!pts.length || Math.hypot(pt[0] - pts.at(-1)[0], pt[1] - pts.at(-1)[1]) >= minStep) pts.push(pt);
  }
  if (pts.length > 1 && Math.hypot(pts[0][0] - pts.at(-1)[0], pts[0][1] - pts.at(-1)[1]) < minStep) pts.pop();
  return pts;
}

function cleanLine(raw, minStep = 0.25) {
  const pts = [];
  for (const p of raw) {
    if (!p) continue;
    const pt = toLocal(p.lon, p.lat);
    if (!pts.length || Math.hypot(pt[0] - pts.at(-1)[0], pt[1] - pts.at(-1)[1]) >= minStep) pts.push(pt);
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

function matchLod1(cx, cy) {
  for (const l of lod1Buildings) {
    if (cx >= l.minX - 2 && cx <= l.maxX + 2 && cy >= l.minY - 2 && cy <= l.maxY + 2 && insideRing(l.ring, cx, cy)) return l;
  }
  let best = null, bestD = 18;
  for (const l of lod1Buildings) {
    if (cx < l.minX - 12 || cx > l.maxX + 12 || cy < l.minY - 12 || cy > l.maxY + 12) continue;
    const d = Math.hypot(cx - l.cx, cy - l.cy);
    if (d < bestD) { bestD = d; best = l; }
  }
  return best;
}

// 4. Buildings: full @map3d/city outlines inside HALF, compact oriented boxes in SURROUND_HALF.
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
  if (s === 'flat') return material ? { shape: 'flat', material } : undefined;
  if (s === 'mansard' || s === 'many') return { shape: 'hipped', ...base };
  const b = (tags.building ?? '').toLowerCase();
  if (b === 'church' || b === 'chapel') return { shape: 'gabled', material: material ?? 'copper' };
  if (levels <= 5) return { shape: 'pitched', assumed: true, ...base };
  return material ? { shape: 'flat', material } : undefined;
}

function orientedBox(ring) {
  let best = [ring[0], ring[1]], bestLen = 0;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i], b = ring[(i + 1) % ring.length];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (len > bestLen) { bestLen = len; best = [a, b]; }
  }
  const yaw = Math.atan2(best[1][1] - best[0][1], best[1][0] - best[0][0]);
  const c = Math.cos(yaw), s = Math.sin(yaw);
  let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
  for (const [x, y] of ring) {
    const u = x * c + y * s, v = y * c - x * s;
    if (u < u0) u0 = u; if (u > u1) u1 = u;
    if (v < v0) v0 = v; if (v > v1) v1 = v;
  }
  const uc = (u0 + u1) / 2, vc = (v0 + v1) / 2;
  return { cx: uc * c - vc * s, cy: uc * s + vc * c, w: u1 - u0, d: v1 - v0, yaw };
}

const FAR_WALLS = ['cream', 'ochre', 'terracotta', 'sandstone', 'sage', 'rose', 'paleGrey', 'brick'];
const buildings = [];
const farBuildingsList = [];
let matchedLod1 = 0;

for (const e of elements.values()) {
  if (!e.polygons || !e.tags?.building) continue;
  const bTag = String(e.tags.building).toLowerCase();
  if (bTag === 'roof' || bTag === 'construction' || bTag === 'ruins') continue;
  for (let pIdx = 0; pIdx < e.polygons.length; pIdx++) {
    const poly = e.polygons[pIdx];
    const outer = cleanRing(poly[0] ?? [], 0.25);
    if (outer.length < 3) continue;
    const area = ringArea(outer);
    if (area < 12) continue;
    const cx = outer.reduce((s, p) => s + p[0], 0) / outer.length;
    const cy = outer.reduce((s, p) => s + p[1], 0) / outer.length;

    const inCore = intersectsBox(outer, HALF + 15);
    const inSurround = !inCore && Math.abs(cx) <= SURROUND_HALF && Math.abs(cy) <= SURROUND_HALF && area >= 55;
    if (!inCore && !inSurround) continue;

    const match = matchLod1(cx, cy);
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
        : round1(levels * 3.4);

    if (inCore) {
      if (match) matchedLod1++;
      const holes = poly.slice(1).map(r => cleanRing(r, 0.25)).filter(h => h.length >= 3 && ringArea(h) >= 4);
      const kind = mapKind(e.tags);
      const facade = mapFacade(e.tags);
      const roof = mapRoof(e.tags, levels);
      const windows = bTag === 'garage' || bTag === 'garages' || bTag === 'shed' ? false : undefined;
      buildings.push({
        key: pIdx ? `${e.type[0]}${e.id}_${pIdx}` : `${e.type[0]}${e.id}`,
        evidence: mapBuildingEvidence(e.tags),
        outer,
        ...(holes.length ? { holes } : {}),
        levels,
        height,
        ...(kind !== 'generic' ? { kind } : {}),
        ...(facade ? { facade } : {}),
        ...(roof ? { roof } : {}),
        ...(windows === false ? { windows } : {}),
      });
    } else {
      const box = orientedBox(outer);
      if (box.w < 3 || box.d < 3) continue;
      const facade = mapFacade(e.tags);
      const wallIdx = facade && FAR_WALLS.includes(facade)
        ? FAR_WALLS.indexOf(facade)
        : Math.abs(e.id) % FAR_WALLS.length;
      const pitched = levels <= 5 ? 1 : 0;
      const roofMat = Math.abs(e.id) % 3;
      const styleByte = (wallIdx & 7) | (pitched << 3) | ((roofMat & 3) << 4);
      farBuildingsList.push([box.cx, box.cy, box.w, box.d, box.yaw, height, styleByte]);
    }
  }
}

// 5. Streets, paths, crossings and tracks.
const ROAD_TYPES = new Set(['primary', 'secondary', 'tertiary', 'tertiary_link', 'unclassified', 'residential', 'living_street', 'service', 'pedestrian']);
const DEFAULT_WIDTH = { primary: 11, secondary: 9.5, tertiary: 8.5, tertiary_link: 6.5, unclassified: 7, residential: 6.5, living_street: 5.5, service: 4.5, pedestrian: 7 };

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

const streets = [];
const farRoads = [];
const paths = [];
const crossings = [];
const trams = [];
const rails = [];
const roundabouts = [];
const calming = [];
const tunnels = [];
const barriers = [];
const lamps = [];
const signals = [];
const stops = [];
const benches = [];
const bollards = [];
const racks = [];
const signs = [];
const signNodes = [];
const seenWaySegments = new Set();
const BARRIER_KINDS = new Set(['fence', 'hedge', 'wall', 'retaining_wall', 'city_wall', 'guard_rail']);
const ROAD_RANK = { primary: 4, secondary: 3, tertiary: 2, tertiary_link: 2, unclassified: 1, residential: 1, living_street: 0, service: 0 };

function mapSignShape(tags) {
  if (tags.highway === 'give_way') return 'yield';
  if (tags.highway === 'stop') return 'octagon';
  const raw = String(tags.traffic_sign ?? '').toUpperCase();
  if (!raw) return 'circle';
  if (raw.includes('B-20')) return 'octagon';
  if (raw.includes('A-7')) return 'yield';
  if (raw.includes('D-1')) return 'diamond';
  if (/^(?:[A-Z]{2}:)?A-/.test(raw)) return 'triangle';
  if (/^(?:[A-Z]{2}:)?[DEFG]-/.test(raw)) return 'square';
  return 'circle';
}

function parkingSide(val) {
  if (!val) return undefined;
  const v = String(val).toLowerCase();
  if (v === 'parallel' || v === 'diagonal' || v === 'perpendicular') return v;
  return undefined;
}

function streetParking(t) {
  const both = parkingSide(t['parking:both'] ?? t['parking:lane:both']);
  const left = parkingSide(t['parking:left'] ?? t['parking:lane:left']) ?? both;
  const right = parkingSide(t['parking:right'] ?? t['parking:lane:right']) ?? both;
  return left || right ? { ...(left ? { left } : {}), ...(right ? { right } : {}) } : undefined;
}

function stepHandrail(val) {
  if (val === 'no') return false;
  if (val === 'left' || val === 'right') return val;
  return 'both';
}

function deduplicateLine(pts) {
  const out = [pts[0]];
  for (let i = 1; i < pts.length; i++) {
    const a = out.at(-1), b = pts[i];
    if (Math.hypot(b[0] - a[0], b[1] - a[1]) < 0.25) continue;
    if (out.length >= 2 && Math.hypot(b[0] - out.at(-2)[0], b[1] - out.at(-2)[1]) < 0.25) continue;
    out.push(b);
  }
  return out;
}

function simplifyLine(pts, minStep) {
  const out = [[Math.round(pts[0][0]), Math.round(pts[0][1])]];
  for (let i = 1; i < pts.length - 1; i++) {
    const p = pts[i];
    if (Math.hypot(p[0] - out.at(-1)[0], p[1] - out.at(-1)[1]) >= minStep) out.push([Math.round(p[0]), Math.round(p[1])]);
  }
  const last = [Math.round(pts.at(-1)[0]), Math.round(pts.at(-1)[1])];
  if (Math.hypot(last[0] - out.at(-1)[0], last[1] - out.at(-1)[1]) >= 2) out.push(last);
  return out;
}

for (const e of elements.values()) {
  if (e.type === 'node') {
    const hwNode = e.tags?.highway;
    const tcNode = e.tags?.traffic_calming;
    if (hwNode === 'crossing') {
      const pt = toLocal(e.lon, e.lat);
      if (Math.abs(pt[0]) <= HALF + 10 && Math.abs(pt[1]) <= HALF + 10) crossings.push({ at: pt });
    } else if (hwNode === 'street_lamp') {
      const pt = toLocal(e.lon, e.lat);
      if (Math.abs(pt[0]) <= HALF && Math.abs(pt[1]) <= HALF) {
        lamps.push({ key: `n${e.id}`, at: pt, style: e.tags.lamp_mount === 'straight_mast' ? 'park' : 'road' });
      }
    } else if (hwNode === 'traffic_signals') {
      const pt = toLocal(e.lon, e.lat);
      if (Math.abs(pt[0]) <= HALF && Math.abs(pt[1]) <= HALF) signals.push({ key: `n${e.id}`, at: pt });
    } else if (hwNode === 'bus_stop' || e.tags?.railway === 'tram_stop' || e.tags?.public_transport === 'platform') {
      const pt = toLocal(e.lon, e.lat);
      if (Math.abs(pt[0]) <= HALF && Math.abs(pt[1]) <= HALF) {
        stops.push({ key: `n${e.id}`, at: pt, shelter: e.tags.shelter === 'yes', platform: true });
      }
    } else if (e.tags?.amenity === 'bench') {
      const pt = toLocal(e.lon, e.lat);
      if (Math.abs(pt[0]) <= HALF && Math.abs(pt[1]) <= HALF) {
        benches.push({ key: `n${e.id}`, at: pt, ...(e.tags.backrest === 'no' ? { backrest: false } : {}) });
      }
    } else if (e.tags?.barrier === 'bollard') {
      const pt = toLocal(e.lon, e.lat);
      if (Math.abs(pt[0]) <= HALF && Math.abs(pt[1]) <= HALF) bollards.push({ key: `n${e.id}`, at: pt });
    } else if (e.tags?.amenity === 'bicycle_parking') {
      const pt = toLocal(e.lon, e.lat);
      if (Math.abs(pt[0]) <= HALF && Math.abs(pt[1]) <= HALF) {
        racks.push({ key: `n${e.id}`, at: pt, covered: e.tags.covered === 'yes' });
      }
    } else if (hwNode === 'stop' || hwNode === 'give_way' || e.tags?.traffic_sign) {
      const pt = toLocal(e.lon, e.lat);
      if (hwNode === 'stop' || hwNode === 'give_way') {
        if (Math.abs(pt[0]) <= HALF + 25 && Math.abs(pt[1]) <= HALF + 25) signNodes.push({ kind: hwNode, at: pt });
      }
      if (Math.abs(pt[0]) <= HALF && Math.abs(pt[1]) <= HALF) {
        signs.push({ key: `n${e.id}`, at: pt, shape: mapSignShape(e.tags) });
      }
    } else if (tcNode && ['hump', 'table', 'cushion', 'rumble_strip'].includes(tcNode)) {
      const pt = toLocal(e.lon, e.lat);
      if (Math.abs(pt[0]) <= HALF + 10 && Math.abs(pt[1]) <= HALF + 10) {
        calming.push({ key: `tc${e.id}`, at: pt, kind: tcNode === 'rumble_strip' ? 'rumble' : tcNode });
      }
    }
    continue;
  }
  if (!e.geometry || !e.tags) continue;
  const t = e.tags;
  const pts = deduplicateLine(cleanLine(e.geometry, t.highway === 'footway' || t.highway === 'path' ? 0.4 : 0.25));
  if (pts.length < 2) continue;

  const hw = t.highway;
  if (t.tunnel && t.tunnel !== 'no') {
    if (t.tunnel === 'yes' && hw && ['primary', 'secondary', 'tertiary', 'unclassified', 'residential'].includes(hw) && intersectsBox(pts, HALF + 10)) {
      const w = streetWidth(t);
      const ends = [
        { at: pts[0], dir: [pts[0][0] - pts[1][0], pts[0][1] - pts[1][1]] },
        { at: pts.at(-1), dir: [pts.at(-1)[0] - pts.at(-2)[0], pts.at(-1)[1] - pts.at(-2)[1]] },
      ];
      ends.forEach(({ at, dir }, idx) => {
        if (Math.abs(at[0]) <= HALF && Math.abs(at[1]) <= HALF && Math.hypot(dir[0], dir[1]) > 0.1) {
          tunnels.push({ key: `tun${e.id}_${idx}`, at, direction: dir, width: w });
        }
      });
    }
    continue;
  }
  if (hw && ['primary', 'secondary', 'tertiary'].includes(hw) &&
      pts.some(([x, y]) => (Math.abs(x) > HALF - 10 || Math.abs(y) > HALF - 10) && Math.abs(x) <= SURROUND_HALF && Math.abs(y) <= SURROUND_HALF)) {
    const clipped = pts.filter(([x, y]) => Math.abs(x) <= SURROUND_HALF + 60 && Math.abs(y) <= SURROUND_HALF + 60);
    if (clipped.length >= 2) {
      const simp = simplifyLine(clipped, 16);
      if (simp.length >= 2) farRoads.push({ w: streetWidth(t), pts: simp });
    }
  }

  if (!intersectsBox(pts, HALF + 25)) continue;

  if (hw && ROAD_TYPES.has(hw)) {
    const width = streetWidth(t);
    const lanes = streetLanes(t, width);
    const walks = streetWalks(t);
    const parking = streetParking(t);
    const paved = !['gravel', 'dirt', 'ground', 'unpaved', 'compacted'].includes(t.surface ?? '');
    const lit = t.lit === 'no' || (hw === 'service' && t.lit !== 'yes') ? false : t.lit === 'yes' ? true : undefined;
    const lamp = hw === 'primary' || hw === 'secondary' ? 'major' : undefined;
    const segKey = `${pts[0].join(',')}|${pts.at(-1).join(',')}`;
    const revKey = `${pts.at(-1).join(',')}|${pts[0].join(',')}`;
    if (seenWaySegments.has(segKey) || seenWaySegments.has(revKey)) continue;
    seenWaySegments.add(segKey);
    streets.push({
      key: `w${e.id}`,
      line: pts,
      width,
      ...(walks ? { walks } : {}),
      ...(lanes ? { lanes } : {}),
      ...(parking ? { parking } : {}),
      ...(paved ? {} : { paved: false }),
      ...(lit !== undefined ? { lit } : {}),
      ...(lamp ? { lamp } : {}),
      _rank: ROAD_RANK[hw] ?? 1,
      _name: t.name ?? '',
      _oneway: t.oneway === 'yes' || t.oneway === '1',
    });
  } else if (BARRIER_KINDS.has(t.barrier)) {
    const h = parseNumeric(t.height);
    const w = parseNumeric(t.width);
    barriers.push({
      key: `b${e.id}`,
      kind: t.barrier,
      line: pts,
      ...(Number.isFinite(h) && h > 0.3 && h < 6 ? { height: round1(h) } : e.id === 1355002971 ? { height: 1.05 } : {}),
      ...(Number.isFinite(w) && w > 0.1 && w < 3 ? { width: round1(w) } : {}),
    });
  } else if (t.footway === 'crossing' || t.cycleway === 'crossing') {
    crossings.push({ line: pts, ...(t.cycleway === 'crossing' ? { cycle: true } : {}) });
  } else if (hw === 'cycleway') {
    paths.push({ key: `c${e.id}`, line: pts, width: 2.2, kind: 'cycleway' });
  } else if (hw === 'steps') {
    paths.push({ key: `p${e.id}`, line: pts, width: 2.4, kind: 'steps', handrail: stepHandrail(t.handrail) });
  } else if (hw === 'footway' || hw === 'path') {
    paths.push({ key: `p${e.id}`, line: pts, width: 2.0, kind: 'path' });
  }

  if (t.railway === 'tram') {
    trams.push({ key: `t${e.id}`, line: pts, wire: true, gauge: 1.435 });
  } else if (t.railway === 'rail') {
    rails.push({ key: `r${e.id}`, line: pts, wire: true, gauge: 1.435 });
  }
}

// Infer stop/yield markings from explicit highway=stop/give_way nodes and minor-to-major street junctions.
const pointKey = ([x, y]) => `${Math.round(x * 10)},${Math.round(y * 10)}`;
const atPoint = new Map();
for (const s of streets) {
  for (const p of s.line) {
    const k = pointKey(p);
    let list = atPoint.get(k);
    if (!list) atPoint.set(k, (list = []));
    list.push(s);
  }
}
for (const s of streets) {
  const { _rank: rank, _name: name, _oneway: oneway, paved } = s;
  if (paved === false || s.width < 4.5) continue;
  const ends = [
    ['start', s.line[0], !oneway],
    ['end', s.line.at(-1), true],
  ];
  const yieldEnds = {}, stopEnds = {};
  for (const [which, pt, approaches] of ends) {
    if (!approaches) continue;
    const stopHit = signNodes.some(n => n.kind === 'stop' && Math.hypot(n.at[0] - pt[0], n.at[1] - pt[1]) < 6);
    if (stopHit) { stopEnds[which] = true; continue; }
    const giveWayHit = signNodes.some(n => n.kind === 'give_way' && Math.hypot(n.at[0] - pt[0], n.at[1] - pt[1]) < 6);
    const others = (atPoint.get(pointKey(pt)) ?? []).filter(o => o !== s && o.paved !== false);
    const higher = others.some(o => (o._rank ?? 1) >= Math.max(2, rank + 1) && (!name || o._name !== name));
    if (giveWayHit || higher) yieldEnds[which] = true;
  }
  if (Object.keys(stopEnds).length) s.stop = stopEnds;
  if (Object.keys(yieldEnds).length) s.yield = yieldEnds;
}
for (const s of streets) { delete s._rank; delete s._name; delete s._oneway; }

// 6. Build smoothed tram corridors for animated trams in film.js.
function buildTramCorridor(filterFn) {
  const segs = trams.filter(t => t.line.some(filterFn)).map(t => t.line);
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

const tramRoutes = [buildTramCorridor(([, y]) => y < -200)].filter(r => r.length >= 2);

// 7. Landcover areas, waterways, far land cover and trees.
const areas = [];
const planters = [];
const waterways = [];
const farParks = [];
const farWater = [];
const farRailAreas = [];
const buildingBounds = buildings.map(b => ({
  outer: b.outer,
  minX: Math.min(...b.outer.map(p => p[0])), maxX: Math.max(...b.outer.map(p => p[0])),
  minY: Math.min(...b.outer.map(p => p[1])), maxY: Math.max(...b.outer.map(p => p[1])),
}));
const insideBuilding = (x, y) => buildingBounds.some(b =>
  x >= b.minX && x <= b.maxX && y >= b.minY && y <= b.maxY && insideRing(b.outer, x, y)
);

function areaKind(t) {
  if (t.natural === 'water') return 'water';
  if (((t.highway === 'pedestrian' || t.highway === 'footway') && t.area === 'yes') || t.place === 'square') return 'pavement';
  if (t.amenity === 'parking') return 'parking';
  if (t.landuse === 'railway') return 'ballast';
  if (t.leisure === 'park' || t.leisure === 'garden' || t.landuse === 'grass' || t.landuse === 'recreation_ground' ||
      t.landuse === 'allotments' || t.landuse === 'village_green' || (t.landuse === 'construction' && t.construction === 'park'))
    return 'park';
  if (t.natural === 'wood' || t.landuse === 'forest') return 'forest';
  if (t.landuse === 'meadow' || t.natural === 'grassland') return 'meadow';
  if (t.leisure === 'playground' || t.leisure === 'pitch' || t.landuse === 'brownfield' ||
      (t.landuse === 'construction' && t.construction !== 'park'))
    return 'yard';
  if (t.landuse === 'residential' || t.landuse === 'retail' || t.landuse === 'commercial' || t.landuse === 'industrial')
    return 'urban';
  return null;
}

for (const e of elements.values()) {
  if (!e.tags) continue;
  const t = e.tags;
  if (e.geometry && (t.waterway === 'river' || t.waterway === 'canal' || t.waterway === 'stream')) {
    const pts = deduplicateLine(cleanLine(e.geometry, 0.5));
    if (pts.length >= 2 && intersectsBox(pts, HALF + 25)) {
      const w = parseNumeric(t.width);
      waterways.push({
        key: `${e.type[0]}${e.id}`,
        line: pts,
        width: Number.isFinite(w) && w > 0 ? round1(w) : t.waterway === 'river' ? 14 : t.waterway === 'canal' ? 8 : 3,
      });
    }
  }
  if (!e.polygons) continue;
  if (BARRIER_KINDS.has(t.barrier)) {
    const h = parseNumeric(t.height);
    const w = parseNumeric(t.width);
    for (let pIdx = 0; pIdx < e.polygons.length; pIdx++) {
      const outer = cleanRing(e.polygons[pIdx]?.[0] ?? [], 0.4);
      if (outer.length < 3 || !intersectsBox(outer, HALF + 25)) continue;
      barriers.push({
        key: pIdx ? `b${e.id}_${pIdx}` : `b${e.id}`,
        kind: t.barrier,
        line: [...outer, outer[0]],
        ...(Number.isFinite(h) && h > 0.3 && h < 6 ? { height: round1(h) } : e.id === 1355002971 ? { height: 1.05 } : {}),
        ...(Number.isFinite(w) && w > 0.1 && w < 3 ? { width: round1(w) } : {}),
      });
    }
  }
  if (t.amenity === 'shelter' && t.shelter_type === 'public_transport') {
    const outer = cleanRing(e.polygons[0]?.[0] ?? [], 0.3);
    if (outer.length >= 3) {
      const cx = round1(outer.reduce((s, p) => s + p[0], 0) / outer.length);
      const cy = round1(outer.reduce((s, p) => s + p[1], 0) / outer.length);
      if (Math.abs(cx) <= HALF && Math.abs(cy) <= HALF) {
        stops.push({ key: `s${e.id}`, at: [cx, cy], shelter: true, platform: true });
      }
    }
  }
  if (t.leisure === 'garden' || t.man_made === 'planter' || t.landuse === 'grass') {
    for (let pIdx = 0; pIdx < e.polygons.length; pIdx++) {
      const outer = cleanRing(e.polygons[pIdx]?.[0] ?? [], 0.25);
      if (outer.length < 3 || !intersectsBox(outer, HALF)) continue;
      const area = ringArea(outer);
      const xs = outer.map(p => p[0]), ys = outer.map(p => p[1]);
      const spanX = Math.max(...xs) - Math.min(...xs), spanY = Math.max(...ys) - Math.min(...ys);
      const cx = xs.reduce((s, v) => s + v, 0) / outer.length;
      const cy = ys.reduce((s, v) => s + v, 0) / outer.length;
      if (Math.abs(cx) <= HALF && Math.abs(cy) <= HALF && area >= 1.5 && area <= 32 &&
          Math.min(spanX, spanY) >= 0.8 && Math.max(spanX, spanY) <= 6.8 && !insideBuilding(cx, cy)) {
        planters.push({ key: pIdx ? `pl${e.id}_${pIdx}` : `pl${e.id}`, outer });
      }
    }
  }
  const kind = areaKind(t);
  if (!kind) continue;
  const isGreen = kind === 'park' || kind === 'forest' || kind === 'meadow';
  const stepDist = kind === 'water' ? 0.4 : kind === 'pavement' || kind === 'parking' || kind === 'park' ? 0.5 : 1.0;
  const minArea = kind === 'park' || kind === 'pavement' ? 6 : kind === 'water' ? 8 : kind === 'parking' || kind === 'yard' ? 12 : 30;
  for (let pIdx = 0; pIdx < e.polygons.length; pIdx++) {
    const poly = e.polygons[pIdx];
    const outer = cleanRing(poly[0] ?? [], stepDist);
    if (outer.length < 3 || ringArea(outer) < minArea) continue;
    const holes = poly.slice(1).map(r => cleanRing(r, stepDist)).filter(h => h.length >= 3 && ringArea(h) >= 4);
    if (intersectsBox(outer, HALF + 40)) {
      areas.push({
        key: pIdx ? `${e.type[0]}${e.id}_${pIdx}` : `${e.type[0]}${e.id}`,
        kind,
        outer,
        ...(holes.length ? { holes } : {}),
      });
    }
    if ((kind === 'water' || kind === 'ballast' || isGreen) && intersectsBox(outer, FAR_HALF)) {
      const box = [
        Math.min(...outer.map(p => p[0])), Math.max(...outer.map(p => p[0])),
        Math.min(...outer.map(p => p[1])), Math.max(...outer.map(p => p[1])),
      ];
      const item = { outer, holes, box };
      if (kind === 'water') farWater.push(item);
      else if (kind === 'ballast') farRailAreas.push(item);
      else farParks.push(item);
    }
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

// 8. Pack GUGiK NMT elevation grids.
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

function sampleGrid(half, cell) {
  const columns = Math.round((2 * half) / cell);
  const rows = Math.round((2 * half) / cell);
  const values = new Float32Array((columns + 1) * (rows + 1));
  for (let row = 0; row <= rows; row++) {
    const y = half - row * cell;
    for (let col = 0; col <= columns; col++) {
      const x = -half + col * cell;
      values[row * (columns + 1) + col] = sampleNmt(x, y);
    }
  }
  return { columns, rows, values };
}

const nearGrid = sampleGrid(HALF, NEAR_CELL);
const farGrid = sampleGrid(FAR_HALF, FAR_CELL);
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

// Pack 20 m land-cover grid over FAR_HALF: 0 = urban, 1 = green/park, 2 = water, 3 = rail/ballast.
const coverCols = Math.round((2 * FAR_HALF) / COVER_CELL);
const coverRows = Math.round((2 * FAR_HALF) / COVER_CELL);
const farCoverBytes = new Uint8Array(coverCols * coverRows);
const inPolyList = (list, x, y) => list.some(p =>
  x >= p.box[0] && x <= p.box[1] && y >= p.box[2] && y <= p.box[3] &&
  insideRing(p.outer, x, y) && !p.holes.some(h => insideRing(h, x, y))
);
for (let r = 0; r < coverRows; r++) {
  const y = FAR_HALF - (r + 0.5) * COVER_CELL;
  for (let c = 0; c < coverCols; c++) {
    const x = -FAR_HALF + (c + 0.5) * COVER_CELL;
    let code = 0;
    if (inPolyList(farWater, x, y)) code = 2;
    else if (inPolyList(farParks, x, y)) code = 1;
    else if (inPolyList(farRailAreas, x, y) || distToSegments(x, y, rails) < 18) code = 3;
    farCoverBytes[r * coverCols + c] = code;
  }
}

const packedTrees = new Int16Array(trees.length * 4);
trees.forEach(([x, y, h, sp], i) => {
  packedTrees[i * 4] = Math.round(x * 10);
  packedTrees[i * 4 + 1] = Math.round(y * 10);
  packedTrees[i * 4 + 2] = Math.round(h * 50);
  packedTrees[i * 4 + 3] = sp;
});

const packedFarBuildings = new Int16Array(farBuildingsList.length * 7);
farBuildingsList.forEach(([cx, cy, w, d, yaw, h, styleByte], i) => {
  packedFarBuildings[i * 7] = Math.round(cx * 2);
  packedFarBuildings[i * 7 + 1] = Math.round(cy * 2);
  packedFarBuildings[i * 7 + 2] = Math.round(w * 4);
  packedFarBuildings[i * 7 + 3] = Math.round(d * 4);
  packedFarBuildings[i * 7 + 4] = Math.round(yaw * 1000);
  packedFarBuildings[i * 7 + 5] = Math.round(h * 10);
  packedFarBuildings[i * 7 + 6] = styleByte;
});

const out = {
  credit: 'Map data © OpenStreetMap contributors (ODbL). Terrain NMT and 3D LoD1 building heights: GUGiK.',
  origin: origin.map(v => round1(v)),
  lat: ORIGIN_LAT,
  lon: ORIGIN_LON,
  level,
  near: packGrid(HALF, NEAR_CELL, nearGrid),
  far: {
    ...packGrid(FAR_HALF, FAR_CELL, farGrid),
    coverCell: COVER_CELL,
    coverColumns: coverCols,
    coverRows: coverRows,
    cover: Buffer.from(farCoverBytes.buffer).toString('base64'),
  },
  buildings,
  farBuildings: Buffer.from(packedFarBuildings.buffer).toString('base64'),
  farRoads,
  streets,
  paths,
  crossings,
  roundabouts,
  calming,
  tunnels,
  barriers,
  planters,
  lamps,
  signals,
  stops,
  benches,
  bollards,
  racks,
  signs,
  trams,
  rails,
  bridges: [],
  tramRoutes,
  areas,
  waterways,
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
  farBuildings: farBuildingsList.length,
  farRoads: farRoads.length,
  streets: streets.length,
  paths: paths.length,
  crossings: crossings.length,
  roundabouts: roundabouts.length,
  calming: calming.length,
  tunnels: tunnels.length,
  barriers: barriers.length,
  planters: planters.length,
  lamps: lamps.length,
  signals: signals.length,
  stops: stops.length,
  benches: benches.length,
  bollards: bollards.length,
  racks: racks.length,
  signs: signs.length,
  trams: trams.length,
  rails: rails.length,
  tramRoutes: tramRoutes.map(r => r.length),
  areas: areas.length,
  waterways: waterways.length,
  trees: trees.length,
});
