import { Tiles, axle, car, frame, model, noise, part, random, step, streetLamp, van } from '@map3d/kit';
import { streetWear } from '@map3d/city';
import { FAR_CROPS, pack as village } from './pack.js';

const color = (r, g, b, roughness = 0.9) => ({ color: [r, g, b], roughness, metallic: 0 });
const carParts = { body: 'enamel', glass: 'tint', tyre: 'rubber', headlight: 'head', taillight: 'tail', trim: 'iron' };
function passenger(style, body = carParts.body) {
  const hatch = style === 'hatchback', sedan = style === 'sedan';
  const w = hatch ? 1.76 : 1.82, l = hatch ? 4.05 : 4.7, h = hatch ? 1.48 : sedan ? 1.44 : 1.5;
  const fixed = { fixedColor: true };
  return model([
    car({ ...carParts, style, body, width: w, length: l, height: h }).parts,
    part('taperedBox', body, [0, -0.23, h * 0.78], [w * 0.94, 0.13, h * 0.365],
      { taper: hatch ? 0.8 : sedan ? 0.74 : 0.84 }),
    part('box', 'iron', [0, l / 2, h * 0.45], [w * 0.46, 0.055, 0.16], fixed),
    [-1, 1].map(s => [
      part('box', 'white', [0, s * (l / 2 + 0.028), 0.47], [0.52, 0.04, 0.115], fixed),
      part('box', body, [s * w / 2, 0.53, h * 0.64], [0.23, 0.13, 0.11]),
      [-0.3, 0.31].map(f => axle('silver', [s * (w / 2 + 0.02), f * l, h * 0.22], h * 0.26, 0.035, fixed)),
    ]),
  ]);
}
export const pack = {
  ...village, id: 'example.valley',
  materials: {
    ...village.materials, white: color(0.94, 0.94, 0.89), paving: color(0.65, 0.62, 0.56), kerb: color(0.76, 0.74, 0.68),
    footway: color(0.51, 0.49, 0.46), asphalt: color(0.26, 0.25, 0.26), paint: color(0.86, 0.85, 0.8),
    iron: color(0.22, 0.23, 0.25), enamel: color(0.95, 0.94, 0.92, 0.28), tint: color(0.16, 0.22, 0.26, 0.16),
    rubber: color(0.07, 0.07, 0.07), head: color(1, 0.94, 0.86), tail: color(0.75, 0.12, 0.06), bulb: color(1, 0.87, 0.64),
    rock: color(0.46, 0.43, 0.42), hedge: color(0.26, 0.36, 0.18), gravel: color(0.53, 0.47, 0.38),
    blue: color(0.19, 0.33, 0.42, 0.36), red: color(0.58, 0.21, 0.15, 0.32), silver: color(0.61, 0.62, 0.63, 0.29),
  },
  finishes: {
    ...village.finishes, asphalt: 'asphalt', footway: 'paving', paving: 'paving', kerb: 'grain', gravel: 'gravel', rock: 'rock', hedge: 'grass',
  },
  weather: { wet: [...village.weather.wet, 'paving', 'footway', 'asphalt'], snow: [...village.weather.snow, 'paving', 'kerb', 'hedge', 'gravel'] },
  models: {
    ...village.models, estate: passenger('estate'), delivery: van(carParts), hatch: passenger('hatchback'),
    redCar: passenger('hatchback', 'red'), blueCar: passenger('estate', 'blue'), silverCar: passenger('sedan', 'silver'),
    lamp: streetLamp({ pole: 'iron', bulb: 'bulb', height: 6.1 }),
    lantern: streetLamp({ pole: 'iron', bulb: 'bulb', style: 'park' }),
    fence: { parts: [
      part('box', 'timber', [0, 0, 0.55], [0.115, 0.13, 1.1]),
      ...[0.35, 0.83].map(z => part('box', 'trim', [1, 0, z], [2, 0.075, 0.155])),
    ] },
  },
  lighting: { fixtures: {}, emitters: { ...village.lighting.emitters,
    bulb: { trigger: 'night', radiance: [3.7, 2.8, 1.4], reach: 10 },
    head: { trigger: 'headlights', radiance: [5, 4, 3.5], reach: 14 },
    tail: { trigger: 'taillights', radiance: [3, 0.08, 0.04], reach: 0 },
  } },
};

const turn = Math.PI / 2;
const unit = [1, 1, 1];
const cars = [
  ['estate', -32, 9.8, [0.67, 0.25, 0.17]], ['hatch', 35, -8.6, [0.32, 0.49, 0.59]],
  ['delivery', 90, 9.8, [0.98, 0.94, 0.86]], ['estate', 168, -8.6, [0.39, 0.43, 0.42]],
];
export function traffic(time, x, environment) {
  const actors = [], signals = {};
  const lights = environment.night > 0.25 || environment.rain > 0.3;
  for (const [model, offset, speed, tint] of cars) {
    const sign = Math.sign(speed);
    const center = Math.round((x - offset - speed * time) / 208);
    for (let k = center - 3; k <= center + 3; k++) {
      const along = offset + 208 * k + speed * time;
      if (Math.abs(along - x) <= 540) actors.push({
        id: 'car/' + k + '/' + offset, model, at: [along, -sign * 1.62, 0.04], yaw: -sign * turn, scale: unit, tint,
      });
    }
  }
  for (const { id } of actors)
    signals[id] = { headlights: lights, taillights: lights, braking: false, reversing: false, indicator: 0 };
  return { actors, signals };
}

function countryside(tiles, hills, random) {
  const rise = noise(811);
  const height = (x, y) => {
    const d = Math.abs(y);
    return step(220, 1110, d) * (hills ? 410 : 76) * (0.63 + rise(x / 575, y / 420, 4));
  };
  const crop = FAR_CROPS.summer;
  for (let i = -29; i < 35; i++) for (let j = -26; j < 26; j++) {
    const x = i * 84, y = j * 84, world = tiles.at(x, y);
    const v = Math.abs(y + 42), z = height(x + 42, y + 42), tree = v >= 378 && z < 320;
    const field = crop[Math.floor(random() * crop.length)];
    const mat = z > 330 ? 'rock' : tree ? 'forestFloor' : v < 100 ? 'verge' : field;
    world.polygon(mat, [[x, y], [x + 84, y], [x + 84, y + 84], [x, y + 84]].map(([u, w]) => [u, w, height(u, w)]));
    if (tree && v < 850 && Math.abs(x) < 1400) {
      for (let n = 0; n < 7; ++n) {
        const a = x + 84 * random(), b = y + 84 * random();
        tiles.plant(z < 80 && random() < 0.42 ? 'groveLinden' : 'grovePine',
          [a, b, height(a, b) - 2], turn * random(), [1.7, 1.7, 1.1 + random() * 0.38]);
      }
    }
  }
}

export function landscape(preset, tier) {
  const tiles = new Tiles(384), rng = random(7021);
  countryside(tiles, preset === 'foothills', rng);
  const top = (mat, x, y, w, d, z) => tiles.at(x, y).polygon(mat, [[x, y, z], [x + w, y, z], [x + w, y + d, z], [x, y + d, z]]);
  const box = (mat, x, y, w, d, z) => tiles.at(x, y).box(mat, frame([x, y, 0], 0), [w / 2, d / 2, z / 2], [w, d, z]);
  const plant = (model, x, y, s, yaw = 6.28 * rng(), z = 0) => tiles.plant(model, [x, y, z], yaw, [s, s, s]);
  const tree = (name, x, y, h) => plant(name, x, y, h / 20, undefined, -0.07);
  function fence(x, y, length, tall = false, vertical = false) {
    const u = vertical ? 0 : 1, v = 1 - u;
    if (tall) box('hedge', x - 0.36, y - 0.36, vertical ? 0.72 : length, vertical ? length : 0.72, 0.8);
    for (let i = 0; i < length; i += 2) {
      const a = x + i * u, b = y + i * v;
      if (tall) plant('shrub1', a, b, 0.72 + 0.14 * rng());
      else plant('fence', a, b, 1, vertical ? turn : 0);
      if (rng() < 0.45) plant('weeds1', a + 0.3, b + 0.2, 0.8 + rng() * 0.3);
    }
    if (!tall) plant('post', x + length * u, y + length * v, 1);
  }

  for (let x = -2100; x < 2400; x += 100) {
    top('shoulder', x, -4.1, 100, 8.2, 0.018);
    top('asphalt', x, -3.2, 100, 6.4, 0.04);
    for (let i = x; i < x + 100; i += 10)
      if (![12, 300, 610, 900].some(c => Math.abs(i - c) < 8)) top('paint', i, -0.055, 3.3, 0.11, 0.052);
    if (x >= 500 && x < 1000) for (const y of [-8, 3.2]) {
      box('footway', x, y, 100, 4.8, 0.112);
      box('kerb', x, y < 0 ? -3.41 : 3.2, 100, 0.21, 0.139);
    }
  }
  for (const x of [300, 610, 900]) {
    for (let i = 0; i < 7; ++i) top('paint', x - 1.7, -2.95 + i * 0.9, 3.4, 0.43, 0.064);
    top('paint', x - 4.7, -3, 0.5, 2.9, 0.064);
    top('paint', x + 4.2, 0.1, 0.5, 2.9, 0.064);
  }
  for (let x = -110; x < 1010; x += 32) {
    const town = x > 500;
    plant(x > 805 ? 'lantern' : 'lamp', x, town ? 3.8 : -4.7, 1, town ? -turn : turn);
  }

  for (let i = 0; i < 25; ++i) {
    const x = -380 + 36 * i, w = 34.8;
    const crop = ['wheatGold', 'meadowCut', 'barleyPale', 'stubble', 'beet'][i % 5];
    for (let j = 0; j < 12; ++j) top(crop + (j % 2 + 1), x + w * j / 12, 64, w / 12, 143, 0.06);
    for (const dx of [7.6, 9.1, 25.6, 27.1]) top('tracks', x + dx, 66, 0.3, 139, 0.069);
    if (i % 5 === 3) for (let j = 0; j < 9; ++j) plant('bale', x + 2 + 29 * rng(), 68 + rng() * 115, 1, turn, 0.06);
    for (let j = 0; j < 6; ++j) tree(rng() < 0.5 ? 'birch1' : 'pine2', x + rng() * 30, 204 + rng() * 7, 11 + rng() * 9);
  }
  for (const x of [-283, -239, -194, -146, -94, 79, 119, 164]) {
    top('gravel', x + 16, 3.2, 3.7, 29, 0.033);
    fence(x - 3, 6, 18, true);
    tree('linden2', x + 23, 16, 10 + rng() * 5);
    tree('spruce1', x - 6, 21, 12 + rng() * 7);
  }
  for (let i = 0; i < 9; i++) {
    const x = 211 + i * 31;
    top('paving', x + 18, 3.25, 3.6, 20, 0.045);
    top('gravel', x + 3, 7.3, 16, 1.25, 0.053);
    fence(x - 4, 6, 20, i % 2);
    fence(x - 4, 6, 34, true, true);
    tree('maple1', x + 15, 30, 9 + rng() * 6);
    tree('spruce1', x + 24, 13, 8 + rng() * 4);
    plant(i % 2 ? 'silverCar' : 'redCar', x + 20, 14, 1, 0, 0.045);
  }
  top('gravel', 10.1, 3.25, 4.7, 28, 0.035);
  top('gravel', -7.5, 23, 27, 11.9, 0.05);
  top('gravel', 12, 6, 14, 5, 0.032);
  top('paving', -3, 9.75, 14, 2.25, 0.053);
  top('paving', -5.87, 3.2, 1.8, 5.8, 0.045);
  top('paving', -3.1, 7.65, 1.35, 2.15, 0.041);
  top('paving', -5.3, 7.5, 3.52, 1.5, 0.04);
  top('gravel', -28, 3.2, 3.7, 29, 0.034);
  top('gravel', 56, 3.2, 3.6, 29.8, 0.039);
  for (const x of [-56, -19, 31, 68]) fence(x, 6, 56, false, true);
  for (const [x, w, hedge] of [[-56, 26, true], [-18, 12], [-4, 14], [16, 14, true], [32, 22], [60, 8]])
    fence(x, 6, w, hedge);
  for (const [x, y, model, h] of [
    [-16, 12, 'spruce1', 11], [-14, 20, 'fruit1', 8], [-22, 28, 'linden1', 16],
    [-58, 13, 'birch2', 17], [-35, 22, 'fruit2', 8], [31, 11, 'pine2', 18], [36, 24, 'fruit1', 10],
    [6, 50, 'birch1', 12], [8, 57, 'willow1', 17], [17, 53, 'spruce1', 12], [-23, 46, 'pine2', 17],
    [-26, -8, 'spruce1', 16], [-19, -12, 'birch2', 14], [-15, -20, 'spruce1', 18], [31, -8, 'maple1', 13],
  ]) tree(model, x, y, h);
  for (let i = 0; i < 14; i++) tree('fruit' + (i % 2 + 1), -54 + i % 7 * 4.8, 49 + Math.floor(i / 7) * 7, 5 + rng() * 2);
  for (let i = 0; i < 13; ++i) {
    const x = -10 + 1.23 * i;
    if (x < -6.5 || x > -1) plant('shrub2', x, 7.5, 0.42 + rng() * 0.26);
  }
  for (let i = 0; i < 500; ++i) {
    const x = -79 + rng() * 170;
    if (x > 9.8 && x < 15 || x > -6.3 && x < -3.7 || x > -29 && x < -23 || x > 55 && x < 60) continue;
    plant(i % 6 ? 'rough1' : 'weeds2', x, 4.45 + rng() * 1.2, 0.67 + rng() * 0.6);
  }
  for (let i = 0; i < 4; ++i) plant('bale', -6 + 1.65 * i, 33, 1, 0, 0.05);
  plant('blueCar', 13.1, 16.4, 1, -0.07, 0.035);
  plant('bench', -1.6, 11.25, 1, 0, 0.053);

  top('asphalt', 497, 48, 225, 6, 0.038);
  top('paving', 816, 22, 159, 27, 0.074);
  top('asphalt', 812, 51, 168, 6, 0.042);
  top('paving', 815, -52, 100, 44, 0.093);
  top('paving', 902, 8, 6, 14, 0.074);
  top('paving', 634.3, 8, 2, 2, 0.074);
  for (const x of [628.5, 641.6]) fence(x, 8.5, 14, true, true);
  for (const x of [629, 636.7]) fence(x, 8.5, 4, true);
  tree('fruit1', 643.2, 16, 5);
  tree('linden2', 632, 36, 12);
  for (const x of [501, 566, 646, 812, 977]) top('footway', x, 8, 3.8, 43, 0.063);
  for (const [x, y, w] of [[504, 24, 56], [568, 14, 56], [649, 22, 56], [570, 62, 56], [655, 68, 56]]) {
    top('footway', x - 1, y - 2.5, w + 2, 2.5, 0.056);
    for (let i = 0; i < 4; ++i) {
      const u = x + 7.25 + i * 13.9;
      const bottom = y < 40 ? 8 : 54;
      top('footway', u - 1.1, bottom, 2.2, y - 2.5 - bottom, 0.056);
      plant('bench', u - 3, y - 1.8, 1, 0, 0.056);
      tree(i % 2 ? 'birch2' : 'maple2', u - 6, bottom + 1.6, 7 + rng() * 6);
    }
    fence(x + 10, y - 3.2, 8, true);
    fence(x + 38, y - 3.2, 8, true);
    if (y === 24 || y === 22) {
      top('footway', x - 1, y + 12, w + 2, 2.5, 0.056);
      for (let i = 0; i < 4; ++i) top('footway', x + 6.7 + i * 13.9, y + 14.5, 2.2, 33.5 - y, 0.056);
    }
  }
  for (let x = 494; x < 718; x += 8) tree(rng() < 0.6 ? 'linden1' : 'pine2', x, 39 + rng() * 5, 10 + rng() * 8);
  for (let x = 524; x < 995; x += 19) {
    tree(x < 798 ? 'maple2' : 'linden1', x, -9.1, 7 + rng() * 7);
    if (x > 797) {
      tree('linden2', x, 4.75, 4.5 + rng() * 2);
      plant('bench', x + 2.5, 5, 1, 0, 0.112);
    }
  }
  for (const base of [541, 570, 616, 677, 834, 876, 930]) {
    top('asphalt', base, -7.92, 17, 4.55, 0.154);
    for (let i = 0; i < 7; i++) {
      const x = base + 2.4 * i;
      top('paint', x, -7.88, 0.08, 4.44, 0.16);
      if (rng() < 0.72) plant(['redCar', 'blueCar', 'silverCar', 'hatch'][i % 4], x + 1.18, -5.67, 1, Math.PI, 0.154);
    }
  }
  const field = tiles.list('valley'), decals = [];
  if (tier === 'low') return { tiles: field, decals };
  const protectedMeshes = field.flatMap(t => t.meshes.filter(m => m.material === 'paint' || m.material === 'kerb'));
  for (const tile of field) {
    const ground = tile.meshes.filter(m => m.material === 'shoulder');
    if (!ground.length) continue;
    const asphalt = m => m.material === 'asphalt';
    const worn = streetWear([...tile.meshes.filter(asphalt), ...protectedMeshes], { tier, seed: 7, ground, asphalt: 'asphalt' });
    tile.meshes = [...tile.meshes.filter(m => !asphalt(m)), ...worn.meshes.filter(asphalt)];
    decals.push(...worn.decals);
  }
  return { tiles: field, decals };
}
