import { Tiles, clamp, cutLayers, frame, house, leaning, levelled, mix, noise, random, step } from '@map3d/kit';
import { consumeTiles } from '../viewer/tiles.js';
import { groupPlants } from '../viewer/vegetation.js';
import { church } from './buildings.js';
import { CROPS, FAR_CROPS, TREE } from './pack.js';

const bend = noise(11), roll = noise(23), woods = noise(37), patch = noise(41), sway = noise(53), worn = noise(67);

export const stream = x => 70 * Math.sin(x / 390) + 34 * Math.sin(x / 171 + 1.3);
export const across = (u, v) => [
  u + 46 * bend(u / 640, v / 640, 2) * step(20, 300, Math.abs(v)),
  v + stream(u) * Math.exp(-Math.abs(v) / 1500) + 38 * bend(v / 700 + 9, u / 700, 2) * step(20, 300, Math.abs(v)),
];

/** Ground height in metres. The stream stays level at zero. */
export function height(x, y) {
  const d = Math.abs(y - stream(x)), away = step(25, 520, d);
  const hills = 0.9 + 25 * away + 21 * away * roll(x / 520, y / 520, 2) + 5 * step(40, 260, d) * roll(x / 170 + 5, y / 170, 2);
  const rim = step(1500, 4200, Math.hypot(x, y)) * (55 + 60 * roll(x / 1500 + 3, y / 1500, 3));
  const knoll = 7 * Math.exp(-(((x - CHURCH[0]) / 60) ** 2 + ((y - CHURCH[1]) / 46) ** 2));
  return hills + rim + knoll;
}

const off = (line, at, across) => Math.abs(across - line(at)) / Math.hypot(1, (line(at + 1) - line(at - 1)) / 2);

export const street = x => stream(x) + 62 + 7 * Math.sin(x / 90);
export const avenue = y => { const t = (y - 40) / 1280; return -60 + 250 * t + 95 * Math.sin(t * 4.2); };
export const track = y => { const t = (100 - y) / 1300; return 90 - 330 * t + 60 * Math.sin(t * 5); };
export const CHURCH = [96, stream(96) + 118];
const POND = -150;
const pond = u => 20 * Math.exp(-(((u - POND) / 34) ** 2));

const END = 2400;
export function road(x, y) {
  const sy = street(x);
  let best = 99;
  if (Math.abs(x) < END) best = off(street, x, y) - 2.7;
  if (y > sy && y < END) {
    const d = off(avenue, y, x) - 2.5;
    if (d < best) best = d;
  } else if (y < sy && y > -END) {
    const d = off(track, y, x) - 1.7;
    if (d < best) best = d;
  }
  return best;
}
function roadBeyond(x, y, limit) {
  const sy = street(x);
  if (Math.abs(x) < END && Math.abs(y - sy) <= (limit + 2.7) * 1.15) {
    const d = Math.abs(y - sy) / Math.hypot(1, (street(x + 1) - street(x - 1)) / 2) - 2.7;
    if (d <= limit) return false;
  }
  if (y > sy && y < END) {
    const ax = avenue(y);
    if (Math.abs(x - ax) <= (limit + 2.5) * 1.15) {
      const d = Math.abs(x - ax) / Math.hypot(1, (avenue(y + 1) - avenue(y - 1)) / 2) - 2.5;
      if (d <= limit) return false;
    }
  } else if (y < sy && y > -END) {
    const tx = track(y);
    if (Math.abs(x - tx) <= (limit + 1.7) * 1.15) {
      const d = Math.abs(x - tx) / Math.hypot(1, (track(y + 1) - track(y - 1)) / 2) - 1.7;
      if (d <= limit) return false;
    }
  }
  return true;
}
const settled = (x, y) => 66 - Math.hypot(Math.max(0, Math.abs(x + 10) - 330), y - stream(x) - 74);
const forest = (x, y) => {
  const r = Math.hypot(x, y), open = Math.min(step(330, 700, r), step(150, 330, Math.abs(y - stream(x))));
  return Math.min(60 * (woods(x / 560, y / 560, 2) + 0.12 * step(900, 2600, r) - mix(0.75, 0.2, open)), y > 0 && y < END ? off(avenue, y, x) - 26 : 60);
};

const NEAR = { u: 1160, south: -940, north: 1240 }, LANES = [-940, -520, -112, 112, 560, 900, 1240];

function strips(next, from, to, spread) {
  const list = [];
  const end = NEAR.u - 10;
  for (let u = -end; u < end;) {
    const wide = Math.min(end - u, spread * (0.5 + 1.3 * next() * next() + 0.4 * next()));
    list.push({ from: u, to: u + wide, v0: from, v1: to, margin: next() < 0.3 ? 2.6 : 1, pick: next(), hedge: next() < 0.28 });
    u += wide;
  }
  list[0].from = -NEAR.u;
  list.at(-1).to = NEAR.u;
  let last = -1;
  for (const s of list) {
    let crop = Math.floor(s.pick * CROPS.order.length);
    while (CROPS.order[crop] === last) crop = (crop + 1) % CROPS.order.length;
    last = s.crop = CROPS.order[crop];
  }
  return list;
}

const drift = (u, v) => 1.9 * sway(u / 90, v / 52, 2) * step(112, 150, Math.abs(v)) * step(0, 40, Math.min(NEAR.u - Math.abs(u), v - NEAR.south, NEAR.north - v));
const roadside = (x, y) => road(x, y) - 3.2 - 0.8 * worn(x / 6, y / 6, 1);

function rows(strip, crop) {
  const own = random(Math.round(strip.from * 10) + 40000), list = [], start = strip.from + strip.margin, end = strip.to - strip.margin, lean = Math.min(0.5, crop.tall * 0.35 + 0.1);
  const side = flank(crop.rows[0], crop.tall);
  list.push([strip.from, start - FRINGE, 'verge', 0, 0], [start - FRINGE, start, 'verge', 0, 0], [start, start + lean, side, 0, 1]);
  let u = start + lean, n = 0, next = u + 9, last = 1;
  while (u < end - lean - 0.01) {
    const stop = end - lean;
    if (crop.track && u >= next && u + 3.4 < stop) {
      list.push([u, u + 0.45, crop.track, 1, 1], [u + 0.45, u + 1.85, crop.rows[0], 1, 1], [u + 1.85, u + 2.3, crop.track, 1, 1]);
      u += 2.3; next = u + 21;
    } else {
      const to = Math.min(stop, u + crop.wide * (0.55 + 0.9 * own()), crop.track && u < next ? Math.max(next, u + 0.4) : Infinity);
      const top = crop.ridge ? n++ % 2 ? 0.35 * own() : 0.6 + 0.6 * own() : 1;
      list.push([u, to, crop.rows[Math.floor(own() * crop.rows.length)], last, top]);
      last = top; u = to;
    }
  }
  list.push([end - lean, end, side, last, 0], [end, end + FRINGE, 'verge', 0, 0], [end + FRINGE, strip.to, 'verge', 0, 0]);
  return list;
}

const flank = (material, tall) => tall > 0.3 ? material.replace(/[12]$/, 'Side') : material;
const FRINGE = 0.75, LANE = 1.8;

const steps = (from, to, size) => {
  const list = [from];
  for (let v = (Math.floor(from / size) + 1) * size; v < to - 0.01; v += size) list.push(v);
  return [...list, to];
};

const CLOSE = [[147, 350], [62, 330], [40, 640]].map(p => across(...p)), NEARBY = 95;
const LEVEL_BASE = 0x2000000;
const LEVEL_STRIDE = 0x4000000;

function levelled3(fn, step) {
  const cache = new Map();
  const at = (i, j) => {
    const key = i >= -LEVEL_BASE && i < LEVEL_BASE && j >= -LEVEL_BASE && j < LEVEL_BASE
      ? (i + LEVEL_BASE) * LEVEL_STRIDE + (j + LEVEL_BASE)
      : i + ':' + j;
    let v = cache.get(key);
    if (v === undefined) {
      v = fn(i * step, j * step);
      cache.set(key, v);
    }
    return v;
  };
  return (x, y) => {
    const u = x / step, v = y / step;
    const i = Math.floor(u), j = Math.floor(v);
    const s = u - i, t = v - j;
    const a = at(i, j), b = at(i + 1, j), c = at(i, j + 1), d = at(i + 1, j + 1);
    const m0 = 1 - s, m1 = 1 - t;
    return [
      (a[0] * m0 + b[0] * s) * m1 + (c[0] * m0 + d[0] * s) * t,
      (a[1] * m0 + b[1] * s) * m1 + (c[1] * m0 + d[1] * s) * t,
      (a[2] * m0 + b[2] * s) * m1 + (c[2] * m0 + d[2] * s) * t,
    ];
  };
}

const flat = p => [p[0], p[1], p[2]];
const insideRoad = p => -road(p[0], p[1]) - 0.16 * worn(p[0] / 2.3, p[1] / 2.3, 2);
const wanderRoad = p => insideRoad(p) - 0.3 * worn(p[0] / 13 + 7, p[1] / 13);
const vergeLayer = p => -roadside(p[0], p[1]);
const yardLayer = p => settled(p[0], p[1]);
const forestLayer = p => forest(p[0], p[1]);
const nearRoadLayers = [
  ['road', p => wanderRoad(p) - 1.45, flat, ['worn', 0.5]],
  ['worn', p => wanderRoad(p) - 0.7, flat, ['road', 0.4]],
];
const baseRoadLayers = [
  ['road', p => insideRoad(p) - 0.25, flat, ['shoulder', 0.4]],
  ['shoulder', p => insideRoad(p) + 0.35, flat, ['verge', 0.5]],
];
const fullClose = (x, y) => {
  let d = Infinity;
  for (let i = 0; i < CLOSE.length; i++) {
    const h = Math.hypot(x - CLOSE[i][0], y - CLOSE[i][1]);
    if (h < d) d = h;
  }
  return mix(0.55, 1, step(NEARBY - 25, NEARBY, d));
};

export function createLand(season) {
  return generateLand(season, false).next().value;
}

export function phoneLand(season, options) {
  return generateLand(season, true, options);
}

function* flush(tiles, prefix) {
  const batch = tiles.list(prefix);
  tiles.shapes.clear();
  tiles.plants.clear();
  yield* consumeTiles(batch);
}

function* generateLand(season, compact, { phone = compact, farOnly = false, initial = true } = {}) {
  const next = random(7), tiles = new Tiles(170), wide = new Tiles(1100);
  const terrain = levelled3((u, v) => {
    const [x, y] = across(u + drift(u, v), v);
    return [x, y, height(x, y)];
  }, 10);
  // Different crops and the river bank split the same lane at different
  // points. Put every extra edge vertex on the coarser line on both sides.
  const pos = phone ? (u, v) => {
    if (!LANES.includes(v) || u % 20 === 0) return terrain(u, v);
    const left = Math.floor(u / 20) * 20, t = (u - left) / 20;
    const a = terrain(left, v), b = terrain(left + 20, v);
    return a.map((n, i) => mix(n, b[i], t));
  } : terrain;
  const east = (u, v) => pos(u, v)[0], north = (u, v) => pos(u, v)[1];
  const depth = levelled((u, v) => 1 + 0.45 * sway(u / 14 + 40, v / 23, 2), 10);
  const point = (u, v, k, w = 0) => {
    const p = pos(u, v);
    return [p[0], p[1], p[2], k, w];
  };
  const crops = CROPS[season];

  const layS = new Float64Array(16), layF = new Float64Array(16);
  const lay = (out, polygon, material, tall, near = true, into = material) => {
    const len = polygon.length;
    const useCache = len <= 16;
    let mx = 0, my = 0;
    let needRoad = false, maxSettled = -Infinity, maxForest = -Infinity;
    for (let k = 0; k < len; k++) {
      const p = polygon[k];
      const x = p[0], y = p[1];
      mx += x; my += y;
      if (!needRoad && !roadBeyond(x, y, 4.0)) needRoad = true;
      const s = settled(x, y);
      const f = forest(x, y);
      if (useCache) { layS[k] = s; layF[k] = f; }
      if (s > maxSettled) maxSettled = s;
      if (f > maxForest) maxForest = f;
    }
    const needYard = maxSettled > 0;
    const needForest = maxForest > 0;
    let rest, sameVerts;
    if (!needRoad && !needYard && !needForest) {
      rest = polygon;
      sameVerts = useCache;
    } else {
      mx /= len; my /= len;
      const layers = [];
      if (needRoad) {
        if (near) layers.push(nearRoadLayers[0], nearRoadLayers[1]);
        layers.push(baseRoadLayers[0], baseRoadLayers[1]);
        const field = flank(material, tall);
        const beside = settled(mx, my) > 0 ? 'yard' : forest(mx, my) > 0 ? 'forestFloor' : field;
        layers.push(['verge', vergeLayer, flat, [beside, 1]]);
      }
      if (needYard) layers.push(['yard', yardLayer, flat, [forest(mx, my) > 0 ? 'forestFloor' : material, 3]]);
      if (needForest) layers.push(['forestFloor', forestLayer, flat, [material, 2.5]]);
      rest = cutLayers(out, polygon, layers);
      if (rest.length < 3) return;
      sameVerts = false;
    }
    const blend = into !== material ? [into, rest.map(p => p[4])] : undefined;
    if (tall === 0) {
      out.polygon(material, rest, blend);
      return;
    }
    const lifted = new Array(rest.length);
    for (let k = 0; k < rest.length; k++) {
      const p = rest[k];
      const x = p[0], y = p[1], z = p[2], c = p[3];
      if (c === 0) {
        lifted[k] = p;
        continue;
      }
      const s = sameVerts ? layS[k] : settled(x, y);
      const f = sameVerts ? layF[k] : forest(x, y);
      const edge = (s <= -1.8 && f <= -1.8 && roadBeyond(x, y, 5.5))
        ? 1
        : clamp((Math.min(roadside(x, y), -s, -f) - 0.3) / 1.5);
      lifted[k] = [x, y, z + fullClose(x, y) * tall * c * edge];
    }
    out.polygon(material, lifted, blend);
  };
  const cell = (u0, u1, v0, v1, k, material, tall, into) => {
    const mid = pos((u0 + u1) / 2, (v0 + v1) / 2);
    const open = (u, v) => { const p = pos(u, v); return settled(p[0], p[1]) < -2.5 && forest(p[0], p[1]) < -2.5 && roadBeyond(p[0], p[1], 6.5); };
    const coarse = phone && Math.max(u1 - u0, v1 - v0) > 10;
    const near = !roadBeyond(mid[0], mid[1], coarse ? 21 : 14) &&
      !(open(u0, v0) && open(u1, v0) && open(u0, v1) && open(u1, v1) && (!coarse || roadBeyond(mid[0], mid[1], 7)));
    const spacing = phone && mid[0] ** 2 + mid[1] ** 2 > 850 ** 2 ? 3 : 2;
    const parts = near ? Math.ceil((v1 - v0) / spacing) : 1, columns = near ? Math.ceil((u1 - u0) / spacing) : 1;
    for (let n = 0; n < columns; n++) for (let i = 0, next; i < parts; i = next) {
      const s = n / columns, t = (n + 1) / columns, [c, d] = [mix(u0, u1, s), mix(u0, u1, t)], [left, right] = [mix(k.left, k.right, s), mix(k.left, k.right, t)];
      const free = i => open(c, mix(v0, v1, i / parts)) && open(d, mix(v0, v1, i / parts));
      next = i + 1;
      if (parts > 1 && free(i)) while (next < parts && free(next) && free(next + 1)) next++;
      const a = mix(v0, v1, i / parts), b = mix(v0, v1, next / parts);
      const e0 = clamp(Math.min(a - k.v0, k.v1 - a) / 0.6), e1 = clamp(Math.min(b - k.v0, k.v1 - b) / 0.6);
      const at = (u, v, tall) => point(u, v, tall && tall * depth(u, v), into && into.weight(u, v));
      lay(tiles.at(mid[0], mid[1]), [at(c, a, left * e0), at(d, a, right * e0), at(d, b, right * e1), at(c, b, left * e1)], material, tall, true, into?.material);
    }
  };

  const fields = [];
  for (let i = 1; !farOnly && i < LANES.length; i++) {
    const [v0, v1] = [LANES[i - 1], LANES[i]];
    if (v0 === -112) continue;
    for (const strip of strips(next, v0, v1, Math.abs(v0 + v1) > 1300 ? 62 : 46)) {
      const crop = crops[strip.crop];
      fields.push({ ...strip, plan: crop });
      // Keep individual furrows in the three low passes over the fields.
      const detailed = v0 >= 112 && v0 < 900 && strip.to > -100 && strip.from < 300;
      const pitch = phone && !detailed ? 20 : 10;
      const pattern = compact && !detailed ? { ...crop, wide: phone ? 16 : 10, track: undefined } : crop;
      // Share the same north/south samples across strip boundaries. Keep
      // the fine profile across the low passes and the banks of each lane.
      const grid = steps(v0 + LANE + 0.6, v1 - LANE - 0.6, 10).slice(1);
      const along = phone ? grid.filter((v, j) => j === grid.length - 1 || v % 20 === 0 ||
        (v >= 250 && v <= 430) || (v >= 570 && v <= 710)) : grid;
      const v = [v0, v0 + LANE - FRINGE, v0 + LANE, v0 + LANE + 0.6, ...along, v1 - LANE, v1 - LANE + FRINGE, v1];
      const edges = [strip.from + strip.margin, strip.to - strip.margin, v0 + LANE, v1 - LANE];
      const fringe = (u, w) => clamp(1 - Math.max(edges[0] - u, u - edges[1], edges[2] - w, w - edges[3]) / FRINGE);
      for (const [a, b, material, left, right] of rows(strip, pattern)) {
        for (const [u0, u1] of steps(a, b, pitch).slice(1).map((to, n, all) => [n ? all[n - 1] : a, to])) {
          const at = u => b === a ? left : mix(left, right, (u - a) / (b - a));
          for (let j = 1; j < v.length; j++) {
            const lane = j < 3 || j > v.length - 3, grass = lane || material === 'verge';
            const into = grass && { material: flank(material === 'verge' ? crop.rows[0] : material, crop.tall), weight: fringe };
            cell(u0, u1, v[j - 1], v[j], { left: lane ? 0 : at(u0), right: lane ? 0 : at(u1), v0: v0 + LANE, v1: v1 - LANE }, lane ? 'verge' : material, crop.tall, into);
          }
        }
      }
    }
    if (compact) yield* flush(tiles, 'near/fields/' + i);
  }

  const meadow = crops.meadow;
  const sides = [30, 40, 50, 60, 70, 80, 90, 100, 110, 112];
  for (let u = -NEAR.u; !farOnly && u < NEAR.u; u += 5) {
    const profile = at => {
      const w = 1.9 + 0.5 * Math.sin(at / 23) + pond(at);
      const bank = [[-w - 6, 0.9], [-w - 1.6, 0.55], [-w, -0.02], [-w * 0.55, -0.9], [w * 0.55, -0.9], [w, -0.02], [w + 1.6, 0.55], [w + 6, 0.9]];
      return [point(at, -30, 0), ...bank.map(([v, z]) => [...across(at, v), z, 0, 0]), point(at, 30, 0)];
    };
    const [a, b] = [profile(u), profile(u + 5)], between = (p, q, t) => p.map((v, i) => mix(v, q[i], t));
    for (let j = 1; j < a.length; j++) {
      const parts = road(a[j][0], a[j][1]) < 14 ? 4 : 1, material = j > 3 && j < 7 ? 'bed' : j === 1 || j === 9 ? meadow.rows[0] : 'bank';
      for (let i = 0; i < parts; i++) {
        const [s, t] = [i / parts, (i + 1) / parts];
        lay(tiles.at(a[j][0], a[j][1]), [between(a[j - 1], b[j - 1], s), between(a[j - 1], b[j - 1], t), between(a[j], b[j], t), between(a[j], b[j], s)], material, 0);
      }
    }
    for (let j = 1; j < sides.length; j++) for (const side of [-1, 1]) {
      const [v0, v1] = side < 0 ? [-sides[j], -sides[j - 1]] : [sides[j - 1], sides[j]];
      cell(u, u + 5, v0, v1, { left: 0, right: 0, v0, v1 }, meadow.rows[(j >> 1) % meadow.rows.length], 0);
    }
    tiles.at(a[4][0], a[4][1]).polygon('water', [a[3], b[3], b[6], a[6]].map(([x, y]) => [x, y, 0]));
  }
  if (!farOnly) {
    bridge(tiles);
    if (compact) yield* flush(tiles, 'near/bank');
  }

  // Keep the 40 m grid along the field boundary so the two surfaces still meet.
  const LIMIT = 5200, far = FAR_CROPS[season], axis = [];
  for (let p = -LIMIT; p <= LIMIT; p += compact && (p < -1280 || p >= 1280) ? 80 : 40) axis.push(p);
  const farCols = axis.length;
  const farX = new Float64Array(farCols * farCols);
  const farY = new Float64Array(farCols * farCols);
  const farZ = new Float64Array(farCols * farCols);
  for (let r = 0; r < farCols; r++) {
    const b = axis[r];
    const off = r * farCols;
    for (let c = 0; c < farCols; c++) {
      const a = axis[c];
      const [x, y] = across(a, b);
      farX[off + c] = x;
      farY[off + c] = y;
      farZ[off + c] = height(x, y);
    }
  }
  const farCorner = (i, j) => {
    const a = axis[i], b = axis[j], idx = j * farCols + i;
    const dip = Math.abs(a) <= NEAR.u + 1 && b >= NEAR.south - 1 && b <= NEAR.north + 1 ? 0.25 : 0;
    return [farX[idx], farY[idx], farZ[idx] - dip, 0];
  };
  for (let r = 0; r + 1 < farCols; r++) for (let col = 0; col + 1 < farCols; col++) {
    const u = axis[col], v = axis[r];
    if (u >= -NEAR.u && u < NEAR.u && v >= NEAR.south && v < NEAR.north) continue;
    const c = [(u + axis[col + 1]) / 2, (v + axis[r + 1]) / 2], block = Math.floor(v / 440), shift = 1000 * bend(block * 7.3, 3);
    const lot = Math.floor((c[0] + shift) / (block % 2 ? 80 : 120)), n = Math.abs(Math.floor(9973 * bend(lot * 3.7 + 0.5, block * 5.1 + 0.5)));
    const c0 = farCorner(col, r), c1 = farCorner(col + 1, r), c2 = farCorner(col + 1, r + 1), c3 = farCorner(col, r + 1);
    const on = (s, t) => [0, 1, 2, 3].map(i => mix(mix(c0[i], c1[i], s), mix(c3[i], c2[i], s), t));
    const mid = on(0.5, 0.5);
    const parts = Math.abs(road(mid[0], mid[1])) < (compact ? 60 : 40) ? (compact ? 8 : 16) : 1;
    if (parts === 1) {
      lay(wide.at(c0[0], c0[1]), [c0, c1, c2, c3], far[n % far.length], 0, false);
    } else {
      const target = wide.at(c0[0], c0[1]), mat = far[n % far.length];
      for (let i = 0; i < parts; i++) for (let j = 0; j < parts; j++) {
        const [s, t, k] = [i / parts, j / parts, 1 / parts];
        lay(target, [on(s, t), on(s + k, t), on(s + k, t + k), on(s, t + k)], mat, 0, false);
      }
    }
  }

  if (compact) {
    yield* flush(wide, 'far');
    if (farOnly) return;
    if (initial) {
      plantTrees({ next, tiles, wide, fields, point, compact });
      if (phone) groupPlants(wide);
      yield* flush(wide, 'fixed/forest');
      const free = settle({ next, tiles });
      plantVerges(tiles, free);
      if (phone) groupPlants(tiles);
      yield* flush(tiles, 'fixed/village');
    }
    // A separate seed keeps the crop layout independent of the first season.
    plantCrops({ next: random(809), tiles, fields, pos, compact });
    if (phone) groupPlants(tiles);
    yield* flush(tiles, 'near/crops');
    return;
  }
  plantTrees({ next, tiles, wide, fields, point, compact });
  const free = settle({ next, tiles });
  plantCrops({ next, tiles, fields, pos, compact });
  plantVerges(tiles, free);
  return { tiles: [...tiles.list('near'), ...wide.list('far')], fields };
}

function bridge(tiles) {
  let x = 90;
  for (let i = 0; i < 30; i++) x = track(stream(x));
  const y = stream(x), place = frame([x, y, 0], Math.atan2(2, track(y + 1) - track(y - 1))), out = tiles.at(x, y);
  out.box('timber', place, [0, 0, 0.82], [17, 4.4, 0.3]);
  for (const side of [-2.05, 2.05]) {
    out.box('trim', place, [0, side, 1.85], [15, 0.1, 0.12]);
    for (let i = -3; i <= 3; i++) out.box('trim', place, [i * 2.4, side, 1.4], [0.13, 0.13, 1]);
  }
}

const planter = (next, tiles) => (model, x, y, tall, broad = 1, sink = 0.2, to = tiles) => {
  const s = tall / TREE;
  to.plant(model, [x, y, height(x, y) - sink], next() * 6.28, [s * broad, s * broad, s]);
};

function plantTrees({ next, tiles, wide, fields, point, compact }) {
  const put = planter(next, tiles);
  const one = names => names[Math.floor(next() * names.length)];
  const near = (x, y) => Math.abs(x) < 1100 && y > -900 && y < 1200;
  for (let y = -1200; y < 1500; y += 6.6) for (let x = -1400; x < 1400; x += 6.6) {
    const px = x + next() * 5.5, py = y + next() * 5.5, inside = forest(px, py);
    if (inside < 1 || !near(px, py) || road(px, py) < 3) continue;
    const pines = patch(px / 210, py / 210) > 0.1;
    put(inside < 7 ? one(['linden1', 'maple1', 'shrub1', 'shrub1']) : pines ? one(['pine1', 'pine2', 'pine1', 'birch1']) : one(['linden2', 'maple2', 'birch1', 'birch2', 'spruce1']), px, py, inside < 7 ? 9 + 8 * next() : 17 + 8 * next());
  }
  for (let y = -5100; y < 5100; y += 17) for (let x = -5100; x < 5100; x += 17) {
    const px = x + next() * 14, py = y + next() * 14;
    if (near(px, py) || forest(px, py) < 3 || road(px, py) < 5) continue;
    const model = patch(px / 380, py / 380) > 0.05 ? 'grovePine' : one(['groveLinden', 'groveMaple']);
    const tall = 17 + 7 * next();
    // Consume the same yaw for skipped groves so settlement positions never change.
    if (compact && (x + y) % 34) { next(); continue; }
    put(model, px, py, tall, compact ? 1.5 : 1.15, 0.6, wide);
  }
  for (let y = 40; y < 1310; y += 11) for (const k of [-5.4, 5.4]) {
    const x = avenue(y) + k;
    if (settled(x, y) < 6 && next() < 0.94) put(one(['maple1', 'maple2', 'linden1', 'maple1']), x, y, 14 + 4 * next(), 0.95);
  }
  for (let u = -1100; u < 1100; u += 7) for (const side of [-1, 1]) {
    if (next() > 0.34) continue;
    const v = side * (3.4 + pond(u) + 5 * next()), [x, y] = across(u, v);
    if (road(x, y) > 1.5) put(next() < 0.72 ? one(['willow1', 'willow2']) : 'shrub1', x, y, next() < 0.2 ? 6 : 9 + 5 * next(), 1.1);
  }
  for (const f of fields) {
    const v0 = f.v0 + 8, v1 = f.v1 - 8;
    for (let v = v0; v < v1; v += f.hedge ? 5 : 46) {
      if (!f.hedge && next() > 0.3) continue;
      const [x, y] = point(f.from + 0.4 * next(), v + 4 * next(), 0);
      if (road(x, y) < 7 || forest(x, y) > -8 || settled(x, y) > -4) continue;
      if (f.hedge) put(next() < 0.16 ? one(['linden1', 'birch1', 'fruit1']) : one(['shrub1', 'shrub2']), x, y, next() < 0.1 ? 11 : 15, 1);
      else put(one(['linden1', 'fruit1', 'fruit2', 'shrub1']), x, y, 9 + 7 * next(), 1.1);
    }
  }
}

function settle({ next, tiles }) {
  const homes = [], put = planter(next, tiles);
  const free = (x, y, r) => homes.every(h => Math.hypot(h.at[0] - x, h.at[1] - y) > r + h.r) && Math.hypot(x - CHURCH[0], y - CHURCH[1]) > r + 24;
  const add = (x, y, yaw, options) => {
    const place = frame([x, y, 0], yaw), corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([i, j]) => place(i * options.w / 2, j * options.d / 2, 0));
    if (!free(x, y, options.w * 0.55) || [[x, y], ...corners].some(p => road(p[0], p[1]) < 2)) return false;
    const base = Math.min(...corners.map(p => height(p[0], p[1])));
    house(tiles.at(x, y), frame([x, y, base], yaw), options);
    homes.push({ at: [x, y], r: options.w * 0.6 });
    return true;
  };
  for (let x = -345; x < 325; x += 23 + 9 * next()) for (const side of [-1, 1]) {
    if (next() < 0.12) continue;
    const yaw = Math.atan((street(x + 4) - street(x - 4)) / 8);
    const y = street(x) + side * (12.5 + 4 * next()), gable = next() < 0.45;
    if (side < 0 && y - stream(x) < 14 + pond(x)) continue;
    if (Math.abs(x + 60) < 11 && side > 0) continue;
    const wall = ['white', 'white', 'cream', 'ochre', 'brick'][Math.floor(next() * 5)];
    if (!add(x, y, yaw + (gable ? Math.PI / 2 : 0) + 0.06 * (next() - 0.5), { w: 10 + 4 * next(), d: 7.5 + next(), tall: 3 + (next() < 0.25 ? 2.4 : 0.3), pitch: 0.95, wall, roof: next() < 0.78 ? 'tiles' : 'slate', chimney: 'brick', window: 'window', trim: 'trim', plinth: 'plinth', canopy: next() < 0.65 })) continue;
    if (side > 0) {
      const back = 21;
      if (next() < 0.7) add(x + 5 * next(), y + back + 3 * next(), yaw + (next() < 0.5 ? Math.PI / 2 : 0), { w: 12 + 7 * next(), d: 8.5, tall: 4, pitch: 0.85, wall: next() < 0.55 ? 'timber' : 'brick', roof: next() < 0.6 ? 'tiles' : 'slate', trim: 'trim', plinth: 'plinth' });
    }
    if (side > 0) for (let i = 0; i < 3; i++) for (let j = 0; j < 5; j++) {
      const px = x - 7 + i * 6.4 + next(), py = y + 34 + j * 6.4 + next();
      if (settled(px, py) > -16 && free(px, py, 3) && road(px, py) > 5 && next() < 0.86) put(next() < 0.5 ? 'fruit1' : 'fruit2', px, py, 5 + 1.6 * next(), 1.35);
    }
    if (next() < 0.8) { const px = x + 10 + 3 * next(), py = street(x) + side * (7 + 2 * next()); if (free(px, py, 2) && road(px, py) > 2) put(next() < 0.5 ? 'linden1' : 'fruit1', px, py, 7 + 7 * next()); }
    if (side > 0 && road(x, y - 6.2) > 4.2 && free(x, y - 6.2, 2)) {
      const fBase = Math.min(height(x - 6, y - 6.2), height(x + 6, y - 6.2));
      const fPlace = frame([x, y - 6.2, fBase], yaw), fOut = tiles.at(x, y - 6.2);
      fOut.box('timber', fPlace, [0, 0, 0.88], [11.5, 0.08, 0.1]);
      fOut.box('timber', fPlace, [0, 0, 0.48], [11.5, 0.08, 0.1]);
      for (let p = -5.4; p <= 5.4; p += 2.7) tiles.plant('post', fPlace(p, 0, 0), yaw, [1, 1, 1]);
    }
    if (side < 0 && next() < 0.35) next();
  }
  const base = height(...CHURCH) - 0.4;
  church(tiles.at(...CHURCH), frame([...CHURCH, base], 0.12));
  tiles.plant('bench', [CHURCH[0] - 11, CHURCH[1] - 14, height(CHURCH[0] - 11, CHURCH[1] - 14)], -0.4, [1, 1, 1]);
  tiles.plant('bench', [CHURCH[0] + 12, CHURCH[1] - 12, height(CHURCH[0] + 12, CHURCH[1] - 12)], 0.5, [1, 1, 1]);
  for (let i = 0; i < 11; i++) { const a = i / 11 * 6.28 + 0.3; put(i % 3 ? 'linden1' : 'maple1', CHURCH[0] + Math.cos(a) * 25, CHURCH[1] + Math.sin(a) * 21, 13 + 5 * next()); }
  return free;
}

const ROADS = [
  { at: t => [t, street(t)], from: -420, to: 400, half: 2.7 },
  { at: t => [avenue(t), t], from: street(-60) + 4, to: NEAR.north - 40, half: 2.5 },
  { at: t => [track(t), t], from: -260, to: street(90) - 4, half: 1.7 },
];

function plantVerges(tiles, free) {
  const next = random(977), one = (name, count) => name + (1 + Math.floor(next() * count));
  const put = (model, x, y, size, tall = size) => {
    const yaw = next() * 6.28;
    tiles.plant(model, [x, y, height(x, y)], yaw, [size, size, tall], 0, leaning(height, x, y, yaw));
  };
  const trees = [...tiles.plants.values()].flat().filter(p => /^(linden|maple|birch|willow|fruit|shrub)\d$/.test(p.model));
  const bare = (x, y) => Math.abs(y - stream(x)) < 3 + pond(x);
  for (const line of ROADS) for (const side of [-1, 1]) for (let t = line.from; t < line.to; t += 1.5) {
    const [x, y] = line.at(t), [a, b] = [line.at(t - 1), line.at(t + 1)], long = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const [nx, ny] = [-(b[1] - a[1]) / long * side, (b[0] - a[0]) / long * side];
    for (const [out, tall] of [[1.2, 0.8], [2.35, 1.2]]) {
      const away = line.half + out + 0.5 * (next() - 0.5), along = 1.1 * (next() - 0.5);
      const px = x + nx * away - ny * along, py = y + ny * away + nx * along, patchy = 0.5 + worn(px / 9, py / 9);
      if (road(px, py) < 0.95 || roadside(px, py) > -0.45 && settled(px, py) < 0 || bare(px, py) || !free(px, py, 0) || next() > 0.75 + patchy) continue;
      put(one('turf', 3), px, py, 0.85 + 0.3 * next(), tall * (0.75 + 0.6 * next()));
      if (out > 2 && settled(px, py) < 4 && next() < 0.25 + 0.5 * patchy) put(next() < 0.5 ? one('tallGrass', 2) : one('weeds', 2), px + next() - 0.5, py + next() - 0.5, 0.7 + 0.5 * next());
    }
  }
  for (const { model, at: [x, y] } of trees) {
    if (road(x, y) > 40) continue;
    const wild = settled(x, y) < 0, start = next() * 6.28;
    for (let i = 0; i < 7; i++) {
      const turn = start + i * 0.898 + 0.5 * next(), out = 0.42 + 0.4 * next(), px = x + Math.cos(turn) * out, py = y + Math.sin(turn) * out;
      if (road(px, py) < 0.8) continue;
      const kind = next();
      if (model.startsWith('shrub')) {
        if (i < 4) put(kind < 0.6 ? one('bramble', 2) : kind < 0.8 ? one('fern', 2) : one('tallGrass', 2), x + Math.cos(turn) * out * 3, y + Math.sin(turn) * out * 3, 0.8 + 0.5 * next());
        continue;
      }
      put(!wild || kind < 0.45 ? one('rough', 2) : kind < 0.72 ? one('weeds', 2) : kind < 0.9 ? one('tallGrass', 2) : one('fern', 2), px, py, 0.7 + 0.5 * next(), wild ? 0.7 + 0.5 * next() : 0.55);
    }
  }
}

function plantCrops({ next, tiles, fields, pos, compact }) {
  const reach = compact ? 58 : NEARBY;
  const open = p => forest(p[0], p[1]) < -2 && settled(p[0], p[1]) < -2 && roadBeyond(p[0], p[1], 3.4);
  for (const { plan, from, to, v0, v1, margin } of fields) {
    if (plan.bales) for (let u = from + 9; u < to - 7; u += 15) for (let v = v0 + 14; v < v1 - 10; v += 34) {
      const p = pos(u + 3 * next(), v + 16 * next());
      if (open(p)) tiles.plant('bale', p, next() * 6.28, [1, 1, 1]);
    }
    for (let u = from + 0.2; u < to; u += compact ? 0.55 : 0.42) {
      const edge = u < from + margin || u > to - margin, model = edge ? plan.edge : plan.stand;
      if (!model) continue;
      let uNear = false;
      for (let i = 0; i < CLOSE.length; i++) if (Math.abs(CLOSE[i][0] - u) < NEARBY + 60) { uNear = true; break; }
      if (!uNear) continue;
      for (let v = v0 + 2.6; v < v1 - 2.6; v += compact ? 1.45 : 1.15) {
        const p = pos(u + 0.3 * next(), v + next());
        let far = Infinity;
        for (let i = 0; i < CLOSE.length; i++) {
          const d = Math.hypot(p[0] - CLOSE[i][0], p[1] - CLOSE[i][1]);
          if (d < far) far = d;
        }
        if (far > reach || next() > 1.25 - far / reach || !open(p)) continue;
        const s = 0.88 + 0.24 * next();
        tiles.plant(model, p, 1.57 + 0.5 * (next() - 0.5), compact ? [1.2, 1.2, s] : [1, 1, s]);
      }
    }
  }
}
