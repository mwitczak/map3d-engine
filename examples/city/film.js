import { clamp, conditions, fleet, mix, sceneAt, stageFrame, step, wrap } from '@map3d/kit';
import { flock } from '../viewer/frame.js';

const PLACE = { latitude: 52.4158 * Math.PI / 180, clear: 2.2 };

export const SCENES = [
  { name: 'Morning on Kościelna', season: 'summer', hour: 9.2, weather: 'clear', move: { from: [-90, -214, 7.5], to: [-58, -166, 7.0], aimFrom: [-30, -118, 2.2], aimTo: [-8, -60, 2.2] } },
  { name: 'Noon in the square', season: 'summer', hour: 12.6, weather: 'clear', move: { from: [-22, -104, 6.5], to: [8, -12, 6.5], aimFrom: [16, 12, 2.0], aimTo: [42, 72, 2.0] } },
  { name: 'Afternoon on the west side', season: 'summer', hour: 16.4, weather: 'fair', move: { from: [-58, -102, 7.5], to: [-28, -28, 7.5], aimFrom: [-16, 8, 2.2], aimTo: [4, 68, 2.2] } },
  { name: 'Storm over the oval', season: 'summer', hour: 15.8, weather: 'storm', move: { from: [18, 126, 8.0], to: [-4, 48, 7.5], aimFrom: [-12, 18, 2.0], aimTo: [-36, -48, 2.0] } },
  { name: 'Autumn on the east side', season: 'autumn', hour: 15.4, weather: 'clear', move: { from: [66, 122, 8.5], to: [34, 54, 8.0], aimFrom: [18, 18, 2.2], aimTo: [-6, -54, 2.2] } },
  { name: 'Streetlights in Jeżyce', season: 'autumn', hour: 21.1, weather: 'clear', move: { from: [-44, -144, 7.5], to: [-16, -88, 7.5], aimFrom: [-6, -56, 3.0], aimTo: [18, 18, 3.0] } },
  { name: 'Winter sun on the square', season: 'winter', hour: 11.5, weather: 'clear', move: { from: [76, 152, 11.5], to: [54, 100, 10.5], aimFrom: [16, 18, 1.8], aimTo: [-12, -56, 1.8] } },
  { name: 'Snow on Kościelna', season: 'winter', hour: 13.8, weather: 'snow', move: { from: [14, 8, 6.8], to: [48, 84, 6.8], aimFrom: [52, 92, 2.0], aimTo: [78, 154, 2.0] } },
  { name: 'Spring at the south end', season: 'spring', hour: 8.6, weather: 'clear', move: { from: [-67, -162, 7.5], to: [-46, -72, 7.5], aimFrom: [-34, -42, 2.2], aimTo: [-10, 26, 2.2] } },
];
export const LENGTH = 12;
export const LOOP = SCENES.length * LENGTH;

const WHITE = [1, 1, 1];
function animate(city, time, now) {
  const actors = [], signals = {}, tilts = {};
  const lightsOn = now.environment.night > 0.25 || now.environment.rain > 0.3;
  city.tramRoutes.forEach((route, idx) => {
    if (route.length < 40) return;
    const [{ at: [x, y], yaw, reversed }] = fleet(route, time, {
      mode: 'pingpong', count: 1, speed: 7.5, phase: idx * route.length * 0.45 + 60,
    });
    const z = city.ground(x, y) + 0.17;
    const id = `tram/${idx}`;
    actors.push({ id, model: 'tram', at: [x, y, z], yaw: reversed ? wrap(yaw) : yaw, scale: [1, 1, 1], tint: WHITE });
    signals[id] = { headlights: lightsOn, taillights: lightsOn, braking: false, reversing: false, indicator: 0 };
  });
  actors.push(...flock(time, now, { x: 15, y: 30, radius: 210, height: 66 }));
  return { actors, signals, tilts };
}

export function frameAt(city, time, aspect, choice = {}, free) {
  const { scene, u, fade, chosen } = sceneAt(SCENES, LENGTH, time, choice, free);
  const now = conditions(chosen, PLACE);
  now.environment.atmosphere.fog = clamp(now.environment.atmosphere.fog, 0.12, 0.4);
  const s = mix(u, step(0, 1, u), 0.35);
  let eye, target;
  if (free) {
    eye = free.eye;
    target = free.target;
  } else {
    const [fx, fy, fh] = scene.move.from;
    const [tx, ty, th] = scene.move.to;
    const [ax0, ay0, ah0] = scene.move.aimFrom;
    const [ax1, ay1, ah1] = scene.move.aimTo;
    const ex = mix(fx, tx, s), ey = mix(fy, ty, s);
    const ax = mix(ax0, ax1, s), ay = mix(ay0, ay1, s);
    eye = [ex, ey, city.ground(ex, ey) + mix(fh, th, s)];
    target = [ax, ay, city.ground(ax, ay) + mix(ah0, ah1, s)];
  }
  eye = [eye[0], eye[1], Math.max(city.ground(eye[0], eye[1]) + 2.5, eye[2])];
  now.environment.puddles = 0.6 * now.environment.wetness;
  now.environment.iceCover = chosen.season === 'winter' ? 0.35 : 0;
  const { actors, signals, tilts } = animate(city, time, now);
  const night = now.environment.night;
  const base = stageFrame({
    time,
    aspect,
    eye,
    target,
    near: 0.4,
    zoom: scene.zoom ?? 1,
    high: false,
    now,
    actors,
    signals,
    tilts,
    effects: {
      shadowRange: 180, nearShadowRange: 40, wetMirror: city.ground(target[0], target[1]), weatherShelter: 80,
      cityLights: { outsideLmPerM2: 0.34, color: [1, 0.54, 0.25] },
      exposure: now.exposure - 0.2 * night,
      saturation: mix(mix(0.5, 0.86, now.day), 0.96, night),
    },
  });
  if (city.decals) base.dynamics.decals = city.decals(base);
  return { chosen, fade, frame: base };
}
