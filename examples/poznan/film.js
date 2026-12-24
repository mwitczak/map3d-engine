import { mix, step } from '@map3d/kit';
import { flock, frame, sceneAt } from '../viewer/frame.js';
import { conditions } from '../viewer/weather.js';

const PLACE = { latitude: 52.4158 * Math.PI / 180 };

// Nine views framing Owalnica on ul. Kościelna (Jeżyce, Poznań) from the air, street level and across seasons.
export const SCENES = [
  { season: 'summer', hour: 9.2, weather: 'clear', move: { from: [-140, -315, 165], to: [-40, -325, 145], aim: [18, 32, 8] } },
  { season: 'summer', hour: 12.6, weather: 'clear', move: { from: [-102, -245, 20], to: [-68, -172, 17], aim: [22, 65, 9] } },
  { season: 'summer', hour: 16.4, weather: 'fair', move: { from: [-15, -95, 23], to: [12, -15, 21], aim: [55, 155, 9] } },
  { season: 'summer', hour: 15.8, weather: 'storm', move: { from: [140, 260, 48], to: [70, 265, 42], aim: [-8, -25, 11] } },
  { season: 'autumn', hour: 15.4, weather: 'clear', move: { from: [115, 255, 58], to: [60, 225, 48], aim: [-5, -30, 10] } },
  { season: 'autumn', hour: 21.1, weather: 'clear', move: { from: [-115, -205, 58], to: [55, -215, 52], aim: [15, 35, 11] } },
  { season: 'winter', hour: 11.5, weather: 'clear', move: { from: [195, 325, 165], to: [85, 340, 150], aim: [8, 10, 10] } },
  { season: 'winter', hour: 13.8, weather: 'snow', move: { from: [82, 190, 26], to: [38, 115, 22], aim: [-18, -45, 10] } },
  { season: 'spring', hour: 8.6, weather: 'clear', move: { from: [95, -275, 86], to: [35, -260, 74], aim: [5, 35, 10] } },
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
  const s = mix(u, step(0, 1, u), 0.35);
  let { eye, target } = free ?? {
    eye: scene.move.from.map((v, i) => mix(v, scene.move.to[i], s)),
    target: scene.move.aim,
  };
  eye = [eye[0], eye[1], Math.max(city.ground(eye[0], eye[1]) + 2.5, eye[2])];
  const { actors, signals, tilts } = animate(city, time, now);
  const { frame: base } = { frame: frame({ time, aspect, eye, target, near: 0.6, high: eye[2] > 65, now, actors, tilts }) };
  base.dynamics.signals = signals;
  return { chosen, fade, frame: base };
}
