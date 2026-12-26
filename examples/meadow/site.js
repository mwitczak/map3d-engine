// A made-up stretch of land, three kilometres wide: a meadow between woods, a village, a lake and a road that
// hedges follow. Nothing in it comes from a map. Every call gives the same land.
import {
  Tiles, alley, boxRing, broadleafTree, car, clamp, coniferTree, deciduous, evergreen, frame, house, inside, leaning, levelled, meadow, noise, part, random,
  scatter, shrub, step, toLine, turf, toSegment, withDistance,
} from '@map3d/kit';

/** The land reaches this far from its middle in every direction. It holds whole tiles. */
export const HALF = 1536;
export const TILE = 256;
/** The ground is straight between the points of a grid with this many metres to a cell. */
const CELL = 16;

const road = [[-HALF, -118], [-640, -96], [-260, -62], [0, -58], [300, -66], [760, -128], [HALF, -110]];
const lane = [[-600, HALF], [-612, 700], [-590, 330], [-560, 60], [-566, -97]];
const track = [[210, -64], [236, 180], [300, 520], [430, 900], [470, HALF]];
/** Lines with their width in metres. No plant may stand on them. */
export const ROUTES = [{ key: 'road', line: road, width: 6.5 }, { key: 'lane', line: lane, width: 4.5 }, { key: 'track', line: track, width: 3 }];

const ring = (x, y, w, h, count, uneven, seed) => {
  const next = random(seed);
  return Array.from({ length: count }, (_, i) => {
    const turn = i / count * Math.PI * 2, far = 1 + uneven * (next() - 0.5);
    return [Math.round((x + Math.cos(turn) * w * far) * 10) / 10, Math.round((y + Math.sin(turn) * h * far) * 10) / 10];
  });
};
const lake = ring(640, -420, 230, 130, 40, 0.22, 7);
const shore = grow => lake.map(([x, y]) => [640 + (x - 640) * (1 + grow / 200), -420 + (y + 420) * (1 + grow / 115)]);

const wood = [[-1400, 262], [-1010, 236], [-700, 270], [-430, 214], [-190, 268], [-150, 420], [-210, 700], [-120, 1010], [-260, 1390], [-900, 1420], [-1420, 1330]];
const pines = [[330, 420], [620, 360], [960, 430], [1010, 760], [900, 1130], [560, 1210], [380, 980]];
const copse = [[-980, -760], [-700, -820], [-560, -640], [-640, -470], [-900, -500]];
/** Glades in the wood. */
const glades = [ring(-420, 430, 62, 44, 14, 0.3, 11), ring(-860, 760, 90, 70, 16, 0.3, 12), ring(690, 760, 48, 60, 12, 0.3, 13)];

const toRing = (line, x, y) => line.reduce((d, a, i) => Math.min(d, toSegment(x, y, a, line[(i + 1) % line.length])), Infinity);

const swell = noise(20);
/** Water stands at this height. */
export const WATER = -1.4;
/** Height of the ground. It rises and falls by a few metres and falls away under the lake. */
export const ground = levelled((x, y) => {
  const land = 5 * swell(x / 420, y / 420, 2), bank = Math.abs(x - 640) < 330 && Math.abs(y + 420) < 230 ? toRing(lake, x, y) : 200;
  const wet = bank < 200 && inside(lake, x, y) ? 1 : 0;
  return wet ? WATER - 1.6 * step(0, 40, bank) - 0.6 : WATER + 0.5 + (land + 2.4 - WATER) * step(0, 90, bank);
}, CELL);

const next = random(31);
/** Houses along the road, as box, height and turn. */
export const HOUSES = Array.from({ length: 22 }, (_, i) => {
  const side = i % 2 ? 1 : -1, x = -470 + Math.floor(i / 2) * 33 + (next() - 0.5) * 9, w = 10 + 4 * next(), d = 8 + 2 * next();
  const y = toRoad(x) + side * (19 + 11 * next());
  return { at: [x, y], w, d, tall: 3 + 2.8 * Math.round(next()), yaw: (next() - 0.5) * 0.16, wall: ['render', 'cream', 'brick'][i % 3] };
});
function toRoad(x) {
  const i = road.findIndex((p, k) => k > 0 && p[0] >= x), [a, b] = [road[i - 1], road[i]];
  return a[1] + (b[1] - a[1]) * (x - a[0]) / (b[0] - a[0]);
}

/** A line beside another one. Positive is to the left of its direction. */
const beside = (line, away) => line.map((p, i) => {
  const a = line[Math.max(0, i - 1)], b = line[Math.min(line.length - 1, i + 1)], long = Math.hypot(b[0] - a[0], b[1] - a[1]);
  return [p[0] - (b[1] - a[1]) / long * away, p[1] + (b[0] - a[0]) / long * away];
});
/** The part of the road between two places. */
const stretch = (from, to) => [[from, toRoad(from)], ...road.filter(p => p[0] > from && p[0] < to), [to, toRoad(to)]];

/**
 * What grows where, without saying which plants. `role` names a habitat of whoever plants the land.
 * Rows follow lines, and single plants stand for themselves.
 */
export const PLANTING = {
  stands: [
    { key: 'wood', role: 'mixedWood', rings: [wood] }, { key: 'pines', role: 'dryWood', rings: [pines] }, { key: 'copse', role: 'mixedWood', rings: [copse] },
    { key: 'shore', role: 'wetMargin', rings: [shore(26), shore(5)] },
  ],
  rows: [
    // The hedges cross x = 0 beside the road and leave gaps where the lanes meet it.
    { key: 'hedge/north', role: 'hedge', line: beside(stretch(-130, 196), 7.5) }, { key: 'hedge/south', role: 'clippedHedge', line: beside(stretch(-130, 420), -7.5) },
    { key: 'alley/north', role: 'avenue', line: beside(stretch(-1400, -520), 8) }, { key: 'alley/south', role: 'avenue', line: beside(stretch(-1400, -520), -8) },
    { key: 'alley/track', role: 'avenue', line: beside(track.slice(0, 3), 6) },
  ],
  plants: [
    { key: 'lone', role: 'lone', at: [96, 34] }, { key: 'pair/a', role: 'lone', at: [-52, 96] }, { key: 'pair/b', role: 'lone', at: [-44, 103] },
    ...HOUSES.map(({ at, d }, i) => ({ key: 'garden/' + i, role: 'garden', at: [at[0] + 13, at[1] + (i % 2 ? 1 : -1) * (d / 2 + 6)] })),
  ],
  openings: glades,
  solids: [...HOUSES.map(({ at, w, d, yaw }) => boxRing({ at, size: [w + 5, d + 5], yaw })), lake],
};

/** Views of the land. `eye` and `target` stand above the ground by their last number. */
const views = {
  drive: { eye: [-96, -60.5, 2.2], target: [20, -56, 3.4], fovY: 0.9 },
  hedge: { eye: [-14, -57, 1.8], target: [8, -51, 1.4], fovY: 0.9 },
  lone: { eye: [70, 0, 2.6], target: [96, 34, 8], fovY: 0.9 },
  edge: { eye: [-330, 60, 34], target: [-330, 300, 8], fovY: 0.9 },
  glade: { eye: [-420, 250, 120], target: [-420, 440, 0], fovY: 0.8 },
  village: { eye: [-250, -170, 42], target: [-330, -70, 3], fovY: 0.8 },
  shore: { eye: [430, -240, 26], target: [640, -440, 0], fovY: 0.8 },
  pines: { eye: [480, 300, 22], target: [600, 460, 12], fovY: 0.9 },
  zenith: { eye: [-250, 330, 320], target: [-250, 330.01, 0], fovY: 1.047 },
  far: { eye: [80, -300, 260], target: [-300, 700, 0], fovY: 0.9 },
};
/** A camera of the engine for one of the views. */
export function cameraAt(name) {
  const { eye, target, fovY } = views[name];
  const at = ([x, y, z]) => [x, y, z + ground(x, y)];
  const [e, t] = [at(eye), at(target)], down = Math.hypot(e[0] - t[0], e[1] - t[1]) < 1;
  return { eye: e, target: t, up: down ? [0, 1, 0] : [0, 0, 1], fovY, near: 0.3, far: 4000, focus: Math.hypot(...e.map((v, i) => v - t[i])), blur: 0 };
}
export const VIEWS = Object.keys(views);

/** Tall plants reach farther than the dense grass at their feet. */
const sward = { reach: 32, tall: 0.78, straw: 'straw', leaves: 'herb', flowers: 'umbel', seeds: 'dock' };
const plain = (color, roughness = 0.95) => ({ color, roughness, metallic: 0 });
/** The materials of the land and what stands on it, except for plants. */
export const land = {
  format: 1, id: 'example.meadow', version: '1.0.0', minEngine: '0.4.0',
  materials: {
    grass: plain([0.375, 0.375, 0.265]), straw: plain([0.55, 0.5, 0.38]), herb: plain([0.31, 0.4, 0.23]), umbel: plain([0.84, 0.84, 0.76]), dock: plain([0.4, 0.23, 0.15]), litter: plain([0.31, 0.29, 0.18]), tar: plain([0.33, 0.33, 0.33]), dirt: plain([0.47, 0.4, 0.29]), lake: plain([0.09, 0.13, 0.12], 0.2),
    render: plain([0.86, 0.84, 0.78]), cream: plain([0.84, 0.75, 0.58]), brick: plain([0.55, 0.3, 0.22]), roof: plain([0.58, 0.24, 0.16]), pane: plain([0.2, 0.23, 0.26], 0.3),
    paint: plain([0.6, 0.12, 0.1], 0.4), dark: plain([0.08, 0.08, 0.09], 0.6), pole: plain([0.4, 0.34, 0.27]), wire: plain([0.1, 0.1, 0.1], 0.5),
  },
  finishes: { grass: 'meadow', herb: 'grass', litter: 'forestFloor', tar: 'asphalt', dirt: 'dirt', lake: 'water', render: 'plaster', cream: 'plaster', brick: 'brick', roof: 'tiles', pole: 'timber', wire: 'wire' },
  weather: { wet: ['tar', 'roof', 'paint'], snow: ['grass', 'herb', 'straw', 'litter', 'tar', 'dirt', 'roof'] },
  models: {
    car: car({ style: 'estate', body: 'paint', glass: 'pane', tyre: 'dark' }), pole: { parts: [part('box', 'pole', [0, 0, 3.6], [0.22, 0.22, 7.6])] },
    ...Object.fromEntries([1, 2].flatMap(i => [
      ['verge' + i, turf(40 + i, 'grass', { blades: 190, tall: [0.07, 0.2], reach: 18 })],
      ['meadow/dry' + i, meadow(50 + i, 'grass', { ...sward, blades: 14, stalks: 50, herbs: 1 })],
      ['meadow/green' + i, meadow(60 + i, 'grass', { ...sward, blades: 52, stalks: 14, herbs: 4 })],
      ['meadow/flowers' + i, meadow(70 + i, 'grass', { ...sward, blades: 40, stalks: 14, herbs: 4, heads: 14 })],
    ])),
    'meadow/foot1': meadow(90, 'grass', { ...sward, reach: 16, tall: 0.6, blades: 180, stalks: 8, herbs: 1 }), 'meadow/foot2': meadow(91, 'grass', { ...sward, reach: 16, tall: 0.6, blades: 180, stalks: 8, herbs: 1 }),
    'meadow/dock': meadow(80, 'grass', { ...sward, blades: 50, stalks: 16, herbs: 3, spikes: 4 }),
  },
};

/** Metres from the edge of a wood, less than zero outside and in glades. */
const intoWood = (x, y) => {
  const into = r => toRing(r, x, y) * (inside(r, x, y) ? 1 : -1);
  return Math.min(Math.max(...[wood, pines, copse].map(into)), ...glades.map(r => -into(r)));
};
const rough = noise(33);
/** How much litter covers the ground. Its border is a few metres wide and uneven. */
const litterAt = (x, y) => clamp(0.5 + (intoWood(x, y) + 2.5 + 7 * rough(x / 9, y / 9, 3)) / 7);

function strip(out, line, width, material, lift) {
  const left = beside(line, width / 2), right = beside(line, -width / 2);
  const at = ([x, y]) => [x, y, ground(x, y) + lift];
  for (let i = 1; i < line.length; i++) {
    const count = Math.ceil(Math.hypot(line[i][0] - line[i - 1][0], line[i][1] - line[i - 1][1]) / 4);
    const along = (side, k) => at([0, 1].map(n => side[i - 1][n] + (side[i][n] - side[i - 1][n]) * k / count));
    for (let k = 0; k < count; k++) {
      const quad = [along(right, k), along(right, k + 1), along(left, k + 1), along(left, k)];
      out(quad[0][0], quad[0][1]).facing(material, quad, [quad[0][0], quad[0][1], -99]);
    }
  }
}

/** Grass grows blade by blade where cameras come close: along this part of the road and the meadow beside it. */
const SOWN = { from: -110, to: 130, south: 10, north: 27 };
const dryness = noise(41), bloom = noise(42);
function sow(plant) {
  const next = random(44), taken = (x, y, room) => ROUTES.some(r => toLine(x, y, r.line) < r.width / 2 + room) || PLANTING.solids.some(r => inside(r, x, y));
  const lay = (model, x, y, size) => {
    const yaw = next() * Math.PI * 2;
    plant(model, [x, y, ground(x, y)], yaw, [size, size, size * (0.8 + 0.4 * next())], next(), leaning(ground, x, y, yaw));
  };
  // Whoever mows the verge keeps to the first metre and a half.
  for (const side of [-1, 1]) for (let x = SOWN.from; x < SOWN.to; x += 1.5) lay('verge' + (1 + Math.floor(2 * next())), x + 0.4 * next(), toRoad(x) + side * 6.5 / 2 + side * (0.95 + 0.25 * next()), 1);
  const step = 2.05;
  for (let y = -SOWN.south; y < SOWN.north; y += step) for (let x = SOWN.from; x < SOWN.to; x += step) {
    const a = x + step * 0.8 * next(), b = toRoad(x) + y + step * 0.8 * next();
    if (taken(a, b, 2.6)) continue;
    const dry = dryness(a / 13, b / 13, 3) + 0.25 * (next() - 0.5), flowers = bloom(a / 9, b / 9, 2) + 0.2 * (next() - 0.5), n = 1 + Math.floor(2 * next());
    lay('meadow/foot' + (1 + Math.floor(2 * next())), a, b, 1);
    lay(next() < 0.035 ? 'meadow/dock' : dry > 0.06 ? 'meadow/dry' + n : flowers > 0 ? 'meadow/flowers' + n : 'meadow/green' + n, a, b, 0.85 + 0.35 * next());
  }
}

/**
 * The land in square tiles. `reach` limits it to the tiles within that distance of `middle`. Of all plants only the grass by the road is
 * a part of it, unless `blades` is false.
 */
export function landTiles({ middle = [0, 0], reach = Infinity, blades = true } = {}) {
  const tiles = new Tiles(TILE);
  const near = (x, y) => Math.hypot(Math.max(0, Math.abs(x - middle[0]) - TILE / 2), Math.max(0, Math.abs(y - middle[1]) - TILE / 2)) <= reach;
  const drop = new Tiles(TILE);
  const kept = (x, y) => near((Math.floor(x / TILE) + 0.5) * TILE, (Math.floor(y / TILE) + 0.5) * TILE) && [x, y].every(v => v >= -HALF && v < HALF);
  /** The shapes of the tile around a place, or of one that nobody keeps. */
  const at = (x, y) => (kept(x, y) ? tiles : drop).at(x, y);
  for (let y = -HALF; y < HALF; y += CELL) for (let x = -HALF; x < HALF; x += CELL) {
    const square = (a, b, s) => [[a, b], [a + s, b], [a + s, b + s], [a, b + s]].map(([p, q]) => [p, q, ground(p, q)]);
    const into = intoWood(x + CELL / 2, y + CELL / 2);
    if (Math.abs(into) > 25) { at(x, y).polygon(into > 0 ? 'litter' : 'grass', square(x, y, CELL)); continue; }
    // Smaller squares along the edge of a wood, where grass and litter mix.
    for (let v = 0; v < CELL; v += 4) for (let u = 0; u < CELL; u += 4) {
      const part = square(x + u, y + v, 4), weights = part.map(([p, q]) => litterAt(p, q));
      if (weights.every(w => w === 1)) at(x, y).polygon('litter', part); else at(x, y).polygon('grass', part, ['litter', weights]);
    }
  }
  for (let y = -608; y < -224; y += 32) for (let x = 320; x < 960; x += 32)
    at(x, y).facing('lake', [[x, y, WATER], [x + 32, y, WATER], [x + 32, y + 32, WATER], [x, y + 32, WATER]], [x, y, -99]);
  strip(at, road, 6.5, 'tar', 0.07);
  strip(at, lane, 4.5, 'tar', 0.05);
  strip(at, track, 3, 'dirt', 0.04);
  for (const { at: [x, y], w, d, tall, yaw, wall } of HOUSES)
    house(at(x, y), frame([x, y, ground(x, y)], yaw), { w, d, tall, pitch: 0.95, wall, roof: 'roof', trim: 'pole', window: 'pane', chimney: 'brick' });
  if (blades) sow((model, place, ...rest) => (kept(place[0], place[1]) ? tiles : drop).plant(model, place, ...rest));
  // A line on poles crosses the meadow and the road, thin enough to tell whether plants behind it stay there.
  const poles = Array.from({ length: 12 }, (_, i) => [150 - i * 8, -150 + i * 36]);
  poles.forEach(([x, y], i) => {
    if (near((Math.floor(x / TILE) + 0.5) * TILE, (Math.floor(y / TILE) + 0.5) * TILE)) tiles.plant('pole', [x, y, ground(x, y)], 0, [1, 1, 1]);
    if (!i) return;
    const [u, v] = poles[i - 1], ends = [[u, v, ground(u, v) + 7.2], [x, y, ground(x, y) + 7.2]];
    const hang = t => ends[0].map((c, n) => c + (ends[1][n] - c) * t - (n === 2 ? 2.4 * t * (1 - t) : 0));
    for (let k = 0; k < 6; k++) {
      const [a, b] = [hang(k / 6), hang((k + 1) / 6)];
      for (const wide of [[0.024, 0, 0], [0, 0, 0.024]]) {
        const over = ([p, q, r]) => [p + wide[0], q, r + wide[2]];
        at(a[0], a[1]).polygon('wire', [a, b, over(b), over(a)]);
      }
    }
  });
  return tiles.list('land');
}

const kinds = {
  mixedWood: [{ model: 'broad', weight: 2, room: 4 }, { model: 'needle', room: 3 }], dryWood: [{ model: 'needle', weight: 5, room: 3 }, { model: 'broad', room: 3 }],
  wetMargin: [{ model: 'broad', room: 3 }], avenue: [{ model: 'broad', room: 0 }], hedge: [{ model: 'bush', room: 0 }], clippedHedge: [{ model: 'bush', room: 0 }], lone: [{ model: 'broad' }], garden: [{ model: 'broad' }],
};

/**
 * The planting as ordinary instances of the models `broad`, `needle` and `bush`, which any version of the engine
 * draws. Moves apply to single plants by key, so that a test can shift one of them.
 */
export function plainTiles({ middle = [0, 0], reach = 260, moved = {} } = {}) {
  const tiles = new Tiles(TILE), [x0, y0] = middle, box = [x0 - reach, y0 - reach, x0 + reach, y0 + reach];
  const free = ([x, y], room) => !ROUTES.some(r => toLine(x, y, r.line) < r.width / 2 + 1 + room / 2) && ![...glades, ...PLANTING.solids].some(r => inside(r, x, y));
  const stand = p => tiles.plant(p.model, p.at, p.yaw, p.scale, p.variation);
  const within = ([x, y]) => x >= box[0] && x < box[2] && y >= box[1] && y < box[3];
  for (const { rings, role } of PLANTING.stands)
    scatter({ area: rings, box, spacing: 7.4, apart: 4.6, seed: 5, kinds: kinds[role].map(k => ({ ...k, scale: [0.7, 1.1] })), free, height: ground, sink: 0.1 }).forEach(stand);
  for (const { line, role } of PLANTING.rows)
    alley({ line, spacing: role.toLowerCase().endsWith('hedge') ? 1.7 : 9, seed: 6, kinds: kinds[role].map(k => ({ ...k, scale: [0.8, 1.05] })), free: (at, room) => within(at) && free(at, room), height: ground, sink: 0.05 }).forEach(stand);
  PLANTING.plants.forEach(({ key, at, role }, i) => {
    const [x, y] = moved[key] ?? at;
    if (within(at)) stand({ model: kinds[role][0].model, at: [x, y, ground(x, y) - 0.1], yaw: i, scale: [0.9, 0.9, 0.85], variation: 0.5 });
  });
  return tiles.list('plain');
}

/** Plain plants for `plainTiles`. */
export const plants = {
  format: 1, id: 'example.meadow.plants', version: '1.0.0', minEngine: '0.4.0',
  materials: { bark: plain([0.31, 0.27, 0.23]), broadLeaf: plain([0.35, 0.44, 0.18]), needle: plain([0.22, 0.32, 0.2]), bushLeaf: plain([0.3, 0.38, 0.16]) },
  finishes: { bark: 'bark' },
  cards: { broadLeaf: deciduous([[0.6, 0.36, 0.06]]), needle: evergreen(), bushLeaf: deciduous([[0.4, 0.25, 0.06]]) },
  models: {
    ...withDistance({
      broad: broadleafTree(1, { bark: 'bark', leaves: 'broadLeaf', width: 11, low: 0.2, sprays: 72, size: 3.2 }),
      needle: coniferTree(2, { bark: 'bark', needles: 'needle', width: 7, low: 0.3, whorls: 8, each: 5 }),
    }, [{ from: 90, every: 2, grow: 1.35, trunk: true }]),
    bush: shrub(3, 'bushLeaf'),
  },
};

/** What a compiler of plants wants to know about one tile. */
export function siteOf([west, south], { size = TILE, moved = {}, step = 16 } = {}) {
  const reach = 32, columns = (size + 2 * reach) / step + 1;
  return {
    id: 'grove/' + west + ',' + south, revision: '1', terrainRevision: '1', originId: 'example.meadow', bounds: [west, south, west + size, south + size],
    ground: { at: [west - reach, south - reach], step, columns, rows: columns, values: Array.from({ length: columns * columns }, (_, i) => ground(west - reach + i % columns * step, south - reach + Math.floor(i / columns) * step)) },
    stands: PLANTING.stands, rows: PLANTING.rows, openings: PLANTING.openings, solids: PLANTING.solids,
    plants: PLANTING.plants.map(({ key, role, at }) => ({ key, role, at: moved[key] ?? at, ...(key === 'lone' && { landmark: true }) })),
    routes: ROUTES.map(({ line, width }) => ({ line, width, clearance: 0.8 })),
  };
}
