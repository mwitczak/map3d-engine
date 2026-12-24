import { conditions, mix, sceneAt, stageFrame, step } from '@map3d/kit';
import { flock } from '../viewer/frame.js';

const PLACE = { latitude: 52.4158 * Math.PI / 180, clear: 2.2 };

// Nine third-person street-level views framing Owalnica on ul. Kościelna (Jeżyce, Poznań) without distant horizon.
export const SCENES = [
  { season: 'summer', hour: 9.2, weather: 'clear', move: { from: [-90, -214, 7.5], to: [-58, -166, 7.0], aimFrom: [-30, -118, 2.2], aimTo: [-8, -60, 2.2] } },
  { season: 'summer', hour: 12.6, weather: 'clear', move: { from: [-22, -104, 6.5], to: [8, -12, 6.5], aimFrom: [16, 12, 2.0], aimTo: [42, 72, 2.0] } },
  { season: 'summer', hour: 16.4, weather: 'fair', move: { from: [-58, -102, 7.5], to: [-28, -28, 7.5], aimFrom: [-16, 8, 2.2], aimTo: [4, 68, 2.2] } },
  { season: 'summer', hour: 15.8, weather: 'storm', move: { from: [18, 126, 8.0], to: [-4, 48, 7.5], aimFrom: [-12, 18, 2.0], aimTo: [-36, -48, 2.0] } },
  { season: 'autumn', hour: 15.4, weather: 'clear', move: { from: [66, 122, 8.5], to: [34, 54, 8.0], aimFrom: [18, 18, 2.2], aimTo: [-6, -54, 2.2] } },
  { season: 'autumn', hour: 21.1, weather: 'clear', move: { from: [-44, -144, 7.5], to: [-16, -88, 7.5], aimFrom: [-6, -56, 3.0], aimTo: [18, 18, 3.0] } },
  { season: 'winter', hour: 11.5, weather: 'clear', move: { from: [76, 152, 11.5], to: [54, 100, 10.5], aimFrom: [16, 18, 1.8], aimTo: [-12, -56, 1.8] } },
  { season: 'winter', hour: 13.8, weather: 'snow', move: { from: [14, 8, 6.8], to: [48, 84, 6.8], aimFrom: [52, 92, 2.0], aimTo: [78, 154, 2.0] } },
  { season: 'spring', hour: 8.6, weather: 'clear', move: { from: [-67, -162, 7.5], to: [-46, -72, 7.5], aimFrom: [-34, -42, 2.2], aimTo: [-10, 26, 2.2] } },
];
export const LENGTH = 12;
export const LOOP = SCENES.length * LENGTH;

function samplePolyline(route, distance) {
  let left = distance;
  for (let i = 1; i < route.length; i++) {
    const a = route[i - 1], b = route[i];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (len < 1e-4) continue;
    if (left <= len || i === route.length - 1) {
      const t = Math.max(0, Math.min(1, left / len));
      return {
        x: mix(a[0], b[0], t),
        y: mix(a[1], b[1], t),
        yaw: Math.atan2(-(b[0] - a[0]), b[1] - a[1]),
      };
    }
    left -= len;
  }
  return { x: route[0][0], y: route[0][1], yaw: 0 };
}

function routeLength(route) {
  let sum = 0;
  for (let i = 1; i < route.length; i++) sum += Math.hypot(route[i][0] - route[i - 1][0], route[i][1] - route[i - 1][1]);
  return sum;
}

const WHITE = [1, 1, 1];
function animate(city, time, now) {
  const actors = [], signals = {}, tilts = {};
  const lightsOn = now.environment.night > 0.25 || now.environment.rain > 0.3;
  city.tramRoutes.forEach((route, idx) => {
    const total = routeLength(route);
    if (total < 40) return;
    const speed = 7.5;
    const travel = (time * speed + idx * total * 0.45 + 60) % (total * 2);
    const forward = travel <= total;
    const dist = forward ? travel : 2 * total - travel;
    const p = samplePolyline(route, dist);
    const yaw = forward ? p.yaw : (p.yaw + Math.PI) % (Math.PI * 2);
    const z = city.ground(p.x, p.y) + 0.17;
    const id = `tram/${idx}`;
    actors.push({ id, model: 'tram', at: [p.x, p.y, z], yaw, scale: [1, 1, 1], tint: WHITE });
    signals[id] = { headlights: lightsOn, taillights: lightsOn, braking: false, reversing: false, indicator: 0 };
  });
  actors.push(...flock(time, now, { x: 15, y: 30, radius: 210, height: 66 }));
  return { actors, signals, tilts };
}

export function frameAt(city, time, aspect, choice = {}, free) {
  const { scene, u, fade, chosen } = sceneAt(SCENES, LENGTH, time, choice, free);
  const now = conditions(chosen, PLACE);
  now.environment.atmosphere.fog = Math.min(0.4, Math.max(0.12, now.environment.atmosphere.fog));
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
  // Rain gathers in the hollows of the streets, and winter leaves ice there.
  now.environment.puddles = 0.6 * now.environment.wetness;
  now.environment.iceCover = chosen.season === 'winter' ? 0.35 : 0;
  const { actors, signals, tilts } = animate(city, time, now);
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
    effects: { shadowRange: 180, nearShadowRange: 40, wetMirror: city.ground(target[0], target[1]), weatherShelter: 80 },
  });
  return { chosen, fade, frame: base };
}
