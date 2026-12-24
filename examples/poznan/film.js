import { mix, step } from '@map3d/kit';
import { flock, frame, sceneAt } from '../viewer/frame.js';
import { conditions } from '../viewer/weather.js';

const PLACE = { latitude: 52.4086 * Math.PI / 180 };

export const SCENES = [
  { season: 'summer', hour: 9.2, weather: 'clear', move: { from: [320, -290, 175], to: [180, -320, 130], aim: [-20, -20, 12] } },
  { season: 'summer', hour: 12.6, weather: 'clear', move: { from: [-105, -240, 40], to: [-240, -195, 34], aim: [-190, -105, 14] } },
  { season: 'summer', hour: 16.5, weather: 'fair', move: { from: [20, -155, 62], to: [110, -145, 52], aim: [90, 20, 14] } },
  { season: 'summer', hour: 15.8, weather: 'storm', move: { from: [165, 195, 58], to: [-20, 170, 44], aim: [75, 10, 12] } },
  { season: 'autumn', hour: 15.4, weather: 'clear', move: { from: [-45, -190, 56], to: [155, -210, 62], aim: [85, -20, 13] } },
  { season: 'autumn', hour: 21.1, weather: 'clear', move: { from: [-90, -235, 68], to: [155, -225, 52], aim: [20, -35, 15] } },
  { season: 'winter', hour: 11.5, weather: 'clear', move: { from: [-280, 260, 165], to: [240, 260, 145], aim: [0, -20, 12] } },
  { season: 'winter', hour: 13.8, weather: 'snow', move: { from: [-130, -220, 34], to: [-225, -165, 28], aim: [-165, -90, 14] } },
  { season: 'spring', hour: 8.6, weather: 'clear', move: { from: [215, 235, 92], to: [45, 240, 68], aim: [85, -10, 14] } },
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
    const travel = (time * speed + idx * total * 0.45 + 150) % (total * 2);
    const forward = travel <= total;
    const dist = forward ? travel : 2 * total - travel;
    const p = samplePolyline(route, dist);
    const yaw = forward ? p.yaw : (p.yaw + Math.PI) % (Math.PI * 2);
    const onBridge = idx === 0 && p.x >= -245 && p.x <= -135 && p.y >= -155 && p.y <= -65;
    const z = (onBridge ? Math.max(city.ground(p.x, p.y), city.bridgeHeight(p.x)) : city.ground(p.x, p.y)) + 0.17;
    const id = `tram/${idx}`;
    actors.push({ id, model: 'tram', at: [p.x, p.y, z], yaw, scale: [1, 1, 1], tint: WHITE });
    signals[id] = { headlights: lightsOn, taillights: lightsOn, braking: false, reversing: false, indicator: 0 };
  });
  actors.push(...flock(time, now, { x: 80, y: -15, radius: 220, height: 68 }));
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
