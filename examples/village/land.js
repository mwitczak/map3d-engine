import { Tiles, clamp, cutLayers, frame, house, leaning, levelled, mix, noise, random, step } from '@map3d/kit';
import { church } from './buildings.js';
import { CROPS, FAR_CROPS, TREE } from './pack.js';

/**
 * A made-up village in a valley between rolling fields. Fields are laid out in
 * their own coordinates: U runs along the stream and V away from it, so long
 * narrow strips climb the slopes on both sides and bend with the land.
 */
const bend = noise(11), roll = noise(23), woods = noise(37), patch = noise(41), sway = noise(53), worn = noise(67);

export const stream = x => 70 * Math.sin(x / 390) + 34 * Math.sin(x / 171 + 1.3);
/** From field coordinates to the ground. */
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

/** Distance to a line that is given as a function of the other coordinate. */
const off = (line, at, across) => Math.abs(across - line(at)) / Math.hypot(1, (line(at + 1) - line(at - 1)) / 2);

/** The village street follows the stream. The avenue climbs north and a track leaves to the south. */
export const street = x => stream(x) + 62 + 7 * Math.sin(x / 90);
export const avenue = y => { const t = (y - 40) / 1280; return -60 + 250 * t + 95 * Math.sin(t * 4.2); };
export const track = y => { const t = (100 - y) / 1300; return 90 - 330 * t + 60 * Math.sin(t * 5); };
export const CHURCH = [96, stream(96) + 118];
const POND = -150;
const pond = u => 20 * Math.exp(-(((u - POND) / 34) ** 2));

/** Roads end this far from the village. */
const END = 2400;
export const road = (x, y) => Math.min(Math.abs(x) < END ? off(street, x, y) - 2.7 : 99,
  y > street(x) && y < END ? off(avenue, y, x) - 2.5 : 99, y < street(x) && y > -END ? off(track, y, x) - 1.7 : 99);
const settled = (x, y) => 66 - Math.hypot(Math.max(0, Math.abs(x + 10) - 330), y - stream(x) - 74);
const forest = (x, y) => {
  const r = Math.hypot(x, y), open = Math.min(step(330, 700, r), step(150, 330, Math.abs(y - stream(x))));
  return Math.min(60 * (woods(x / 560, y / 560, 2) + 0.12 * step(900, 2600, r) - mix(0.75, 0.2, open)), y > 0 && y < END ? off(avenue, y, x) - 26 : 60);
};

const NEAR = { u: 1160, south: -940, north: 1240 }, LANES = [-940, -520, -112, 112, 560, 900, 1240];

/** Long strips between two field lanes, with a grass margin on both sides. */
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
  // Neighbours grow something else, which gives the land its pattern.
  let last = -1;
  for (const s of list) {
    let crop = Math.floor(s.pick * CROPS.order.length);
    while (CROPS.order[crop] === last) crop = (crop + 1) % CROPS.order.length;
    last = s.crop = CROPS.order[crop];
  }
  return list;
}

/** No tractor drives quite straight, so rows and the edges of fields sway by up to a metre or two. */
const drift = (u, v) => 1.9 * sway(u / 90, v / 52, 2) * step(112, 150, Math.abs(v)) * step(0, 40, Math.min(NEAR.u - Math.abs(u), v - NEAR.south, NEAR.north - v));
/** The grass beside a road grows out into the field unevenly. */
const roadside = (x, y) => road(x, y) - 3.2 - 0.8 * worn(x / 6, y / 6, 1);

/** Sown rows from one side of a strip to the other, broken by the tracks of the sprayer. Each has its own width, height and shade. */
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

/** The material on the sides of a crop. Those of a tall one lie in the shade. */
const flank = (material, tall) => tall > 0.3 ? material.replace(/[12]$/, 'Side') : material;
/** Grass and crop grow into each other over this many metres. */
const FRINGE = 0.75, LANE = 1.8;

const steps = (from, to, size) => {
  const list = [from];
  for (let v = (Math.floor(from / size) + 1) * size; v < to - 0.01; v += size) list.push(v);
  return [...list, to];
};

/** Where the film comes close to the ground. Single stalks stand only here. */
const CLOSE = [[147, 350], [62, 330], [40, 640]].map(p => across(...p)), NEARBY = 95;

export function createLand(season) {
  const next = random(7), tiles = new Tiles(170), wide = new Tiles(1100);
  const east = levelled((u, v) => across(u + drift(u, v), v)[0], 10), north = levelled((u, v) => across(u + drift(u, v), v)[1], 10);
  const rise = levelled((u, v) => height(...across(u + drift(u, v), v)), 10);
  // Furrows are deeper in some places than in others.
  const depth = levelled((u, v) => 1 + 0.45 * sway(u / 14 + 40, v / 23, 2), 10);
  const point = (u, v, k, w = 0) => [east(u, v), north(u, v), rise(u, v), k, w];
  const crops = CROPS[season];

  /**
   * Lay one cell of a field and cut out what covers it: woods, the village and roads. Each cover fades into what lies
   * beside it. Wheel tracks show only `near` the village. The field itself fades into `into` by the weights of its corners.
   */
  const lay = (out, polygon, material, tall, near = true, into = material) => {
    const flat = ([x, y, z]) => [x, y, z];
    // From the middle of a road outwards: the crown, a wheel track, the outer lane and a gritty edge.
    // Traffic wanders a little, and frost and roots nibble at the edge.
    const inside = p => -road(p[0], p[1]) - 0.16 * worn(p[0] / 2.3, p[1] / 2.3, 2);
    const wander = p => inside(p) - 0.3 * worn(p[0] / 13 + 7, p[1] / 13);
    const middle = [0, 1].map(k => polygon.reduce((sum, p) => sum + p[k], 0) / polygon.length);
    // The sides of a tall crop stand in the shade, so that is what the grass in front of them fades into.
    const field = flank(material, tall);
    const beside = settled(...middle) > 0 ? 'yard' : forest(...middle) > 0 ? 'forestFloor' : field;
    const rest = cutLayers(out, polygon, [
      ...near ? [['road', p => wander(p) - 1.45, flat, ['worn', 0.5]], ['worn', p => wander(p) - 0.7, flat, ['road', 0.4]]] : [],
      ['road', p => inside(p) - 0.25, flat, ['shoulder', 0.4]],
      ['shoulder', p => inside(p) + 0.35, flat, ['verge', 0.5]],
      ['verge', p => -roadside(p[0], p[1]), flat, [beside, 1]],
      ['yard', p => settled(p[0], p[1]), flat, [forest(...middle) > 0 ? 'forestFloor' : material, 3]],
      ['forestFloor', p => forest(p[0], p[1]), flat, [material, 2.5]],
    ]);
    if (rest.length < 3) return;
    // Single stalks need room to stand out of the crop.
    const full = (x, y) => mix(0.55, 1, step(NEARBY - 25, NEARBY, Math.min(...CLOSE.map(([a, b]) => Math.hypot(x - a, y - b)))));
    // A cut runs straight between the corners of a cell, so the crop only starts to rise a little behind it.
    const lift = ([x, y, z, k]) => [x, y, z + full(x, y) * tall * k * clamp((Math.min(roadside(x, y), -settled(x, y), -forest(x, y)) - 0.3) / 1.5)];
    out.polygon(material, rest.map(lift), [into, rest.map(p => p[4])]);
  };
  const cell = (u0, u1, v0, v1, k, material, tall, into) => {
    const middle = [east((u0 + u1) / 2, (v0 + v1) / 2), north((u0 + u1) / 2, (v0 + v1) / 2)];
    /** Whether nothing covers a place and the crop has its full height. */
    const open = (u, v) => { const x = east(u, v), y = north(u, v); return road(x, y) > 6.5 && settled(x, y) < -2.5 && forest(x, y) < -2.5; };
    // Roads are narrow, so the ground near them needs small cells. Those of open field join again.
    const near = Math.abs(road(...middle)) < 14 && !(open(u0, v0) && open(u1, v0) && open(u0, v1) && open(u1, v1));
    const parts = near ? Math.ceil((v1 - v0) / 2) : 1, columns = near ? Math.ceil((u1 - u0) / 2) : 1;
    for (let n = 0; n < columns; n++) for (let i = 0, next; i < parts; i = next) {
      const s = n / columns, t = (n + 1) / columns, [c, d] = [mix(u0, u1, s), mix(u0, u1, t)], [left, right] = [mix(k.left, k.right, s), mix(k.left, k.right, t)];
      const free = i => open(c, mix(v0, v1, i / parts)) && open(d, mix(v0, v1, i / parts));
      next = i + 1;
      if (parts > 1 && free(i)) while (next < parts && free(next) && free(next + 1)) next++;
      const a = mix(v0, v1, i / parts), b = mix(v0, v1, next / parts);
      const ends = [a, b].map(v => clamp(Math.min(v - k.v0, k.v1 - v) / 0.6)), at = (u, v, tall) => point(u, v, tall && tall * depth(u, v), into && into.weight(u, v));
      lay(tiles.at(...middle), [at(c, a, left * ends[0]), at(d, a, right * ends[0]), at(d, b, right * ends[1]), at(c, b, left * ends[1])], material, tall, true, into?.material);
    }
  };

  const fields = [];
  for (let i = 1; i < LANES.length; i++) {
    const [v0, v1] = [LANES[i - 1], LANES[i]];
    if (v0 === -112) continue;
    for (const strip of strips(next, v0, v1, Math.abs(v0 + v1) > 1300 ? 62 : 46)) {
      const crop = crops[strip.crop];
      fields.push({ ...strip, plan: crop });
      const v = [v0, v0 + LANE - FRINGE, v0 + LANE, v0 + LANE + 0.6, ...steps(v0 + LANE + 0.6, v1 - LANE - 0.6, 10).slice(1), v1 - LANE, v1 - LANE + FRINGE, v1];
      const edges = [strip.from + strip.margin, strip.to - strip.margin, v0 + LANE, v1 - LANE];
      const fringe = (u, w) => clamp(1 - Math.max(edges[0] - u, u - edges[1], edges[2] - w, w - edges[3]) / FRINGE);
      for (const [a, b, material, left, right] of rows(strip, crop)) {
        for (const [u0, u1] of steps(a, b, 10).slice(1).map((to, n, all) => [n ? all[n - 1] : a, to])) {
          const at = u => b === a ? left : mix(left, right, (u - a) / (b - a));
          for (let j = 1; j < v.length; j++) {
            const lane = j < 3 || j > v.length - 3, grass = lane || material === 'verge';
            const into = grass && { material: flank(material === 'verge' ? crop.rows[0] : material, crop.tall), weight: fringe };
            cell(u0, u1, v[j - 1], v[j], { left: lane ? 0 : at(u0), right: lane ? 0 : at(u1), v0: v0 + LANE, v1: v1 - LANE }, lane ? 'verge' : material, crop.tall, into);
          }
        }
      }
    }
  }

  // The valley floor with the stream. Meadows lie on both sides.
  const meadow = crops.meadow;
  const sides = [30, 40, 50, 60, 70, 80, 90, 100, 110, 112];
  for (let u = -NEAR.u; u < NEAR.u; u += 5) {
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
  bridge(tiles);

  // The land beyond, in large cells with one crop each.
  const size = 40, LIMIT = 5200, far = FAR_CROPS[season];
  for (let v = -LIMIT; v < LIMIT; v += size) for (let u = -LIMIT; u < LIMIT; u += size) {
    if (u >= -NEAR.u && u < NEAR.u && v >= NEAR.south && v < NEAR.north) continue;
    const c = [u + size / 2, v + size / 2], block = Math.floor(v / 440), shift = 1000 * bend(block * 7.3, 3);
    const lot = Math.floor((c[0] + shift) / (block % 2 ? 80 : 120)), n = Math.abs(Math.floor(9973 * bend(lot * 3.7 + 0.5, block * 5.1 + 0.5)));
    const corners = [[u, v], [u + size, v], [u + size, v + size], [u, v + size]].map(([a, b]) => { const [x, y] = across(a, b); return [x, y, height(x, y) - (Math.abs(a) <= NEAR.u + 1 && b >= NEAR.south - 1 && b <= NEAR.north + 1 ? 0.25 : 0), 0]; });
    const on = (s, t) => corners[0].map((_, i) => mix(mix(corners[0][i], corners[1][i], s), mix(corners[3][i], corners[2][i], s), t));
    const parts = Math.abs(road(...on(0.5, 0.5))) < 40 ? 16 : 1;
    for (let i = 0; i < parts; i++) for (let j = 0; j < parts; j++) {
      const [s, t, k] = [i / parts, j / parts, 1 / parts];
      lay(wide.at(corners[0][0], corners[0][1]), [on(s, t), on(s + k, t), on(s + k, t + k), on(s, t + k)], far[n % far.length], 0, false);
    }
  }

  plantTrees({ next, tiles, wide, fields, point });
  const free = settle({ next, tiles });
  plantCrops({ next, tiles, fields, point });
  plantVerges(tiles, free);
  return { tiles: [...tiles.list('near'), ...wide.list('far')], fields };
}

/** A plank bridge carries the track over the stream. */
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

function plantTrees({ next, tiles, wide, fields, point }) {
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
    put(patch(px / 380, py / 380) > 0.05 ? 'grovePine' : one(['groveLinden', 'groveMaple']), px, py, 17 + 7 * next(), 1.15, 0.6, wide);
  }
  // Old trees line the avenue, willows the stream, and single trees stand between the fields.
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
    if (side > 0 || y - stream(x) > 60) {
      const back = side > 0 ? 21 : -14;
      if (next() < 0.7) add(x + 5 * next(), y + back + 3 * next(), yaw + (next() < 0.5 ? Math.PI / 2 : 0), { w: 12 + 7 * next(), d: 8.5, tall: 4, pitch: 0.85, wall: next() < 0.55 ? 'timber' : 'brick', roof: next() < 0.6 ? 'tiles' : 'slate', trim: 'trim', plinth: 'plinth' });
    }
    // An orchard lies behind most houses on the sunny side.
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
    if (side < 0 && next() < 0.35) {
      const bx = x + 6 * (next() - 0.5), by = street(bx) - 5.2;
      if (road(bx, by) > 3.5 && free(bx, by, 2)) tiles.plant('bench', [bx, by, height(bx, by)], yaw, [1, 1, 1]);
    }
  }
  const base = height(...CHURCH) - 0.4;
  church(tiles.at(...CHURCH), frame([...CHURCH, base], 0.12));
  tiles.plant('bench', [CHURCH[0] - 11, CHURCH[1] - 14, height(CHURCH[0] - 11, CHURCH[1] - 14)], -0.4, [1, 1, 1]);
  tiles.plant('bench', [CHURCH[0] + 12, CHURCH[1] - 12, height(CHURCH[0] + 12, CHURCH[1] - 12)], 0.5, [1, 1, 1]);
  for (let i = 0; i < 11; i++) { const a = i / 11 * 6.28 + 0.3; put(i % 3 ? 'linden1' : 'maple1', CHURCH[0] + Math.cos(a) * 25, CHURCH[1] + Math.sin(a) * 21, 13 + 5 * next()); }
  return free;
}

/** Every road as a line with the half of its width, which `road` measures from. */
const ROADS = [
  { at: t => [t, street(t)], from: -420, to: 400, half: 2.7 },
  { at: t => [avenue(t), t], from: street(-60) + 4, to: NEAR.north - 40, half: 2.5 },
  { at: t => [track(t), t], from: -260, to: street(90) - 4, half: 1.7 },
];

/** Grass and herbs on the verges, close to where a camera travels. They have random numbers of their own. */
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
    // The strip beside the road is mown, and the grass gets taller away from it.
    for (const [out, tall] of [[1.2, 0.8], [2.35, 1.2]]) {
      const away = line.half + out + 0.5 * (next() - 0.5), along = 1.1 * (next() - 0.5);
      const px = x + nx * away - ny * along, py = y + ny * away + nx * along, patchy = 0.5 + worn(px / 9, py / 9);
      if (road(px, py) < 0.95 || roadside(px, py) > -0.45 && settled(px, py) < 0 || bare(px, py) || !free(px, py, 0) || next() > 0.75 + patchy) continue;
      put(one('turf', 3), px, py, 0.85 + 0.3 * next(), tall * (0.75 + 0.6 * next()));
      if (out > 2 && settled(px, py) < 4 && next() < 0.25 + 0.5 * patchy) put(next() < 0.5 ? one('tallGrass', 2) : one('weeds', 2), px + next() - 0.5, py + next() - 0.5, 0.7 + 0.5 * next());
    }
  }
  // Nobody mows close to a trunk, so the wild grass, weeds and ferns stay there.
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

/** Bales on the stubble and single stalks close to the camera. */
function plantCrops({ next, tiles, fields, point }) {
  const open = p => road(p[0], p[1]) > 3.4 && forest(p[0], p[1]) < -2 && settled(p[0], p[1]) < -2;
  for (const { plan, from, to, v0, v1, margin } of fields) {
    if (plan.bales) for (let u = from + 9; u < to - 7; u += 15) for (let v = v0 + 14; v < v1 - 10; v += 34) {
      const p = point(u + 3 * next(), v + 16 * next(), 0);
      if (open(p)) tiles.plant('bale', p.slice(0, 3), next() * 6.28, [1, 1, 1]);
    }
    for (let u = from + 0.2; u < to; u += 0.42) {
      const edge = u < from + margin || u > to - margin, model = edge ? plan.edge : plan.stand;
      if (!model || !CLOSE.some(([x]) => Math.abs(x - u) < NEARBY + 60)) continue;
      for (let v = v0 + 2.6; v < v1 - 2.6; v += 1.15) {
        const p = point(u + 0.3 * next(), v + next(), 0), far = Math.min(...CLOSE.map(([x, y]) => Math.hypot(p[0] - x, p[1] - y)));
        if (far > NEARBY || next() > 1.25 - far / NEARBY || !open(p)) continue;
        const s = 0.88 + 0.24 * next();
        tiles.plant(model, p.slice(0, 3), 1.57 + 0.5 * (next() - 0.5), [1, 1, s]);
      }
    }
  }
}
