import { clamp, mix, step } from '@map3d/kit';

/** One loop shows a summer day, a storm, a night and a winter day. */
export const LOOP = 96;
const TURN = Math.PI * 2;

const fields = ['elevation', 'side', 'daylight', 'night', 'rain', 'snow', 'wetness', 'snowCover', 'fog', 'wind',
  'sun', 'autumn', 'winter', 'radius', 'lift', 'aim', 'exposure', 'swing', 'near'];
const keys = [
  //  t  elev   side  day   night rain snow wet  cover fog   wind  sun  aut  win  rad  lift aim exp   swing near
  [0,   0.03, 2.65, 0.42, 0.55, 0,   0,   0,   0.12, 0.20, 0.15, 1,   0,   0.2, 150, 38, 7,  0.3,  -0.2, 0],
  [7,   0.20, 2.55, 0.85, 0.05, 0,   0,   0,   0,    0.13, 0.2,  1,   0,   0,   146, 52, 5,  0.1,  0.1,  0],
  [18,  0.80, 2.15, 1,    0,    0,   0,   0,   0,    0.07, 0.25, 1,   0,   0,   138, 80, 0,  -0.1, 0.75, 0],
  [30,  0.85, 1.75, 1,    0,    0,   0,   0,   0,    0.08, 0.35, 1,   0.35, 0,  118, 58, 2,  -0.05, 1.35, 0.1],
  [37,  0.70, 1.6,  0.62, 0.3,  0.9, 0,   0.8, 0,    0.24, 1,    0.2, 0.7, 0,   98,  40, 4,  0.2,  1.05, 0.5],
  [44,  0.55, 1.9,  0.58, 0.35, 1,   0,   1,   0,    0.24, 1,    0.16, 0.9, 0,  92,  34, 4,  0.25, 0.6,  0.6],
  [50,  0.26, 2.5,  0.88, 0.05, 0,   0,   0.9, 0,    0.13, 0.4,  1,   1,   0,   120, 44, 4,  0.05, 0.2,  0.2],
  [56,  0.07, 2.75, 0.52, 0.45, 0,   0,   0.6, 0,    0.12, 0.2,  1,   1,   0,   140, 40, 6,  0.25, -0.1, 0],
  [61,  -0.1, 2.8,  0.12, 1,    0,   0,   0.4, 0,    0.09, 0.15, 1,   1,   0,   122, 42, 5,  0.6, -0.3, 0.2],
  [71,  -0.4, 2.8,  0.05, 1,    0,   0.4, 0.1, 0.1,  0.09, 0.2,  1,   0.6, 0.5, 94,  36, 4,  0.5, -0.6, 0.6],
  [77,  -0.1, 2.5,  0.16, 0.9,  0,   1,   0,   0.75, 0.13, 0.3,  1,   0,   1,   110, 42, 4,  0.65, -0.85, 0.4],
  [82,  0.14, 2.3,  0.8,  0.15, 0,   0.7, 0,   1,    0.15, 0.3,  1,   0,   1,   130, 52, 4,  0,    -0.95, 0],
  [89,  0.40, 2.1,  1,    0,    0,   0.1, 0,   1,    0.09, 0.2,  1,   0,   1,   140, 66, 2,  -0.3, -0.7, 0],
  [96,  0.03, 2.65, 0.42, 0.55, 0,   0,   0,   0.12, 0.20, 0.15, 1,   0,   0.2, 150, 38, 7,  0.3,  -0.2, 0],
];

/** Interpolate the day at a time in seconds. */
export function moment(time) {
  const t = ((time % LOOP) + LOOP) % LOOP;
  const i = keys.findIndex((k, n) => n + 1 === keys.length - 1 || t < keys[n + 1][0]);
  const a = keys[i], b = keys[i + 1], u = step(a[0], b[0], t);
  return Object.fromEntries(fields.map((name, k) => [name, mix(a[k + 1], b[k + 1], u)]));
}

const wrap = angle => ((angle % TURN) + TURN) % TURN;

function environment(now, turn) {
  const bearing = angle => wrap(Math.PI / 2 - angle);
  return {
    sunAzimuth: bearing(turn + now.side), sunElevation: now.elevation, daylight: now.daylight, night: now.night,
    wetness: now.wetness, rain: now.rain, snow: now.snow,
    moon: { azimuth: bearing(turn + 2.35), elevation: 0.62, strength: 1 },
    atmosphere: { fog: now.fog, wind: now.wind, sunScale: now.sun, snowCover: now.snowCover },
    heightFog: { base: 0, scale: 16 },
    seasons: { spring: 0, summer: 0, autumn: now.autumn * (1 - now.winter), winter: now.winter },
  };
}

const WHITE = [1, 1, 1];
const actor = (id, model, at, yaw, scale = 1, tint = WHITE) =>
  ({ id, model, at, yaw, scale: typeof scale === 'number' ? [scale, scale, scale] : scale, tint });

/** Place everything that moves. The same time always gives the same picture. */
export function animate(island, time, now) {
  const actors = [], tilts = {}, signals = {};
  const { rail } = island;
  const lights = { headlights: true, taillights: false, braking: false, reversing: false, indicator: 0 };

  const speed = rail.length * 3 / LOOP, front = 40 + time * speed;
  const train = [['engine', 0], ['tender', 3.7], ['coach', 7.3], ['saloon', 11.7], ['coach', 16.1], ['saloon', 20.5]];
  train.forEach(([model, gap], i) => {
    const { at, yaw } = rail.at(front - gap);
    const id = 'train/' + i;
    actors.push(actor(id, model, at, yaw));
    if (i === 0) signals[id] = lights;
  });

  for (let i = 0; i < 26; i++) {
    const age = (time * 5.5 + i) % 26 / 5.5, place = rail.at(front - age * speed + 1.65);
    if (place.ground > 9) continue;
    const grow = 0.5 + age * 0.44, fade = step(4.7, 2.6, age);
    actors.push(actor('steam/' + i, 'puff', [place.at[0] + age * age * 0.16 * (0.4 + now.wind), place.at[1], place.at[2] + 3 + age * 1.15],
      i, Math.max(0.02, grow * fade)));
  }
  island.chimneys.slice(0, 9).forEach((p, i) => {
    for (let k = 0; k < 5; k++) {
      const age = (time * 0.55 + k + i * 0.37) % 5;
      const size = (0.3 + age * 0.2) * step(5, 3.6, age) * step(0, 0.3, age);
      actors.push(actor('smoke/' + i + '/' + k, 'puff', [p[0] + age * age * 0.3 * now.wind + age * 0.1, p[1], p[2] + age * 0.85],
        i + k, Math.max(0.02, size)));
    }
  });

  const boats = [['sloop', 0.2, 1, 9], ['yacht', 1.9, 1, 15], ['trawler', 3.3, -1, 20], ['sloop', 4.4, 1, 12], ['yacht', 5.4, -1, 24]];
  boats.forEach(([model, start, way, margin], i) => {
    const angle = start + way * time / LOOP * TURN / 2 * (i === 2 ? 2 : 1);
    const spot = a => {
      let r = 0;
      for (let k = -4; k <= 4; k++) r += island.offshore(a + k * 0.09, margin) / 9;
      return [Math.cos(a) * r, Math.sin(a) * r];
    };
    const a = spot(angle), b = spot(angle + way * 0.02), id = 'boat/' + i;
    const yaw = Math.atan2(a[0] - b[0], b[1] - a[1]), sway = 0.03 + 0.07 * now.wind;
    actors.push(actor(id, model, [a[0], a[1], -0.12 + 0.07 * Math.sin(time * 1.7 + i)], yaw, 1.25));
    tilts[id] = [sway * 0.5 * Math.sin(time * 1.5 + i), sway * Math.sin(time * 1.1 + i * 2) + (model === 'trawler' ? 0 : now.wind * 0.1)];
    actors.push(actor('wake/' + i, 'wake', [a[0], a[1], 0], yaw, [1.25, 1.25, 1]));
  });
  for (let i = 0; i < 3; i++) {
    const a = island.plan.south + [-0.12, 0.1, 0.14][i], r = [58, 60, 56][i], id = 'dinghy/' + i;
    actors.push(actor(id, 'dinghy', [Math.cos(a) * r, Math.sin(a) * r, -0.06 + 0.04 * Math.sin(time * 2 + i * 2)], a + i));
    tilts[id] = [0.04 * Math.sin(time * 1.6 + i), 0.05 * Math.sin(time * 1.9 + i)];
  }

  const { hub, millYaw, beacon } = island, out = 2.35;
  actors.push(actor('mill/sails', 'sails', [hub[0] - Math.sin(millYaw) * out, hub[1] + Math.cos(millYaw) * out, hub[2] + 0.3], millYaw));
  tilts['mill/sails'] = [0, wrap(time * TURN * 12 / LOOP)];

  for (const half of [0, 1]) {
    const id = 'beacon/' + half;
    actors.push(actor(id, 'beam', [beacon[0], beacon[1], beacon[2] + 0.75], wrap(time * TURN * 12 / LOOP + half * Math.PI), half ? 0.4 : 1));
    signals[id] = { ...lights, headlights: now.night > 0.2 };
    tilts[id] = [-0.17, 0];
  }

  const storm = 1 - now.sun;
  for (let i = 0; i < 9; i++) {
    const drift = ((i * 0.618 + time / LOOP) % 1) * 2 - 1, across = ((i * 0.379) % 1) * 2 - 1;
    const size = (0.55 + (i * 0.27) % 0.5) * step(1, 0.75, Math.abs(drift)) * (1 + 0.35 * storm);
    const grey = mix(1, 0.5, storm);
    actors.push(actor('cloud/' + i, 'cloud', [drift * 150, across * 105, 37 + (i % 4) * 3.5], 0.2 + i, Math.max(0.02, size), [grey, grey, grey * 1.03].map(v => clamp(v))));
  }
  const rise = time / LOOP * TURN;
  actors.push(actor('balloon', 'balloon', [Math.cos(rise + 0.5) * 47, Math.sin(rise + 0.5) * 47, 25 + 3 * Math.sin(rise * 2)], rise, 1.15));
  for (let i = 0; i < 8; i++) {
    const a = time * TURN * (3 + i % 2) / LOOP + i * 0.5 + (i > 4 ? 2 : 0), r = 11 + (i % 3) * 3.4, id = 'gull/' + i;
    const center = i > 4 ? beacon : [island.plan.bay[0] * 0.9, island.plan.bay[1] * 0.9, 9];
    const flap = 0.75 + 0.75 * Math.sin(time * 9 + i * 2) * step(-0.2, 0.5, Math.sin(time * 0.9 + i));
    actors.push(actor(id, 'gull', [center[0] + Math.cos(a) * r, center[1] + Math.sin(a) * r, center[2] + 1 + (i % 4) * 1.3], a, [0.95, 0.95, flap]));
    tilts[id] = [0, -0.35];
  }
  return { actors, tilts, signals };
}

/** The complete engine frame for a time, a view and a canvas shape. */
export function frameAt(island, time, aspect, view = {}) {
  const now = moment(time);
  const { south, flip, village } = island.plan;
  const turn = south + flip * now.swing;
  const angle = turn + (view.turn ?? 0), fovY = 0.52;
  const narrow = Math.max(1, 1.5 / aspect) ** 0.88;
  const reach = Math.hypot(now.radius, now.lift) * (view.zoom ?? 1) * narrow;
  const pitch = clamp(Math.atan2(now.lift, now.radius) + (view.pitch ?? 0), 0.08, 1.45);
  const target = [village[0] * 0.8 * now.near, village[1] * 0.8 * now.near, now.aim];
  const eye = [target[0] + Math.cos(angle) * Math.cos(pitch) * reach, target[1] + Math.sin(angle) * Math.cos(pitch) * reach, target[2] + Math.sin(pitch) * reach];
  const { actors, tilts, signals } = animate(island, time, now);
  for (const a of actors) {
    // Keep clouds and the balloon out of the shot when they drift past the lens.
    if (!/^(cloud|balloon)/.test(a.id)) continue;
    const t = clamp(eye.reduce((sum, e, i) => sum + (a.at[i] - target[i]) * (e - target[i]), 0) / reach ** 2);
    const gap = Math.hypot(...eye.map((e, i) => a.at[i] - mix(target[i], e, t)));
    const size = Math.max(0.01, step(9, 24, gap + 10 * step(0.55, 0.3, t)));
    a.scale = a.scale.map(v => v * size);
  }
  return {
    tick: Math.floor(time * 60), seconds: time, actors,
    camera: { eye, target, up: [0, 0, 1], fovY, near: 1, far: 3000, focus: reach, blur: 3.2 },
    dynamics: {
      version: 1, signals, tilts, environment: environment(now, turn),
      effects: {
        tilt: 0.12, focusBand: 0.16, exposure: now.exposure, saturation: 1.04, warmth: 0.05, vignette: 0.22,
        bloom: 0.32, relief: 0.55, reflections: 0.7, sky: 1, srgbInput: true,
      },
    },
  };
}
