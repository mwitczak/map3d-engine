import { mix, step } from '@map3d/kit';
import { flock, frame, sceneAt } from '../viewer/frame.js';
import { conditions } from '../viewer/weather.js';

const PLACE = { latitude: 53.607 * Math.PI / 180 };

/** The scenes of the film. Each one has its own season, hour, weather and camera move. */
const above = (from, to, radius, height, aim = 0) => ({ kind: 'above', from, to, radius, height, aim });
const low = (from, to, offshore, height, ahead) => ({ kind: 'low', from, to, offshore, height, ahead });
export const SCENES = [
  { season: 'summer', hour: 6.3, weather: 'clear', move: above(3.9, 4.35, [1500, 1150], [520, 330]) },
  { season: 'summer', hour: 7.4, weather: 'fog', move: low(4.6, 4.85, 42, [2.4, 3.2], 0.2) },
  { season: 'summer', hour: 13, weather: 'cloudy', move: above(5.4, 5.75, [760, 560], [250, 130]) },
  { season: 'summer', hour: 16, weather: 'storm', move: low(0.5, 0.7, 60, [5, 9], 0.24) },
  { season: 'autumn', hour: 10.5, weather: 'clear', move: above(4.3, 4.75, [900, 700], [330, 200]) },
  { season: 'autumn', hour: 16.2, weather: 'clear', move: low(1.15, 0.92, 38, [2, 4], -0.2) },
  { season: 'autumn', hour: 20.9, weather: 'clear', move: low(1.86, 1.72, 120, [3, 8], -0.45) },
  { season: 'winter', hour: 11, weather: 'clear', move: above(3.6, 4.05, [1050, 780], [360, 210]) },
  { season: 'winter', hour: 14, weather: 'snow', move: low(2.9, 3.1, 45, [2.6, 6], 0.22) },
  { season: 'spring', hour: 9, weather: 'clear', move: low(5.75, 6.05, 48, [3, 26], 0.22) },
  { season: 'spring', hour: 17.8, weather: 'clear', move: above(2.6, 2.2, [820, 1350], [160, 480]) },
];
export const LENGTH = 13, LOOP = SCENES.length * LENGTH;

function shot(land, move, t) {
  const u = mix(t, step(0, 1, t), 0.35), angle = mix(move.from, move.to, u);
  if (move.kind === 'above') {
    const r = mix(...move.radius, u);
    return { eye: [Math.cos(angle) * r, Math.sin(angle) * r, mix(...move.height, u)], target: [0, 0, move.aim] };
  }
  const [x, y] = land.course(move.offshore, angle), [a, b] = land.course(move.offshore * 0.2, angle + move.ahead);
  const z = mix(...move.height, u);
  return { eye: [x, y, z], target: [a, b, z * 0.5 + 6] };
}

const WHITE = [1, 1, 1];
function animate(land, time, now) {
  const actors = [], tilts = {}, add = (id, model, at, yaw, scale = 1) => actors.push({ id, model, at, yaw, scale: [scale, scale, scale], tint: WHITE });
  const heading = (a, b) => Math.atan2(a[0] - b[0], b[1] - a[1]);
  const { environment: e, wind } = now, cold = e.seasons.winter > 0.5, bob = 0.02 + 0.09 * wind * wind;
  const sailing = !cold && wind < 0.8 && now.day > 0.3 ? 6 : 0, paddling = sailing && e.rain === 0 ? 4 : 0;
  const cruise = (id, model, start, speed, offshore, scale) => {
    const angle = start + speed * time, a = land.course(offshore, angle), b = land.course(offshore, angle + Math.sign(speed) * 0.01);
    add(id, model, [a[0], a[1], bob * Math.sin(time * 1.9 + start * 9)], heading(a, b), scale);
    tilts[id] = [bob * 0.8 * Math.sin(time * 1.4 + start), bob * Math.sin(time * 1.1 + start) + (model === 'yacht' ? 0.05 + 0.25 * wind : 0)];
  };
  for (let i = 0; i < sailing; i++) cruise('yacht/' + i, 'yacht', i * 1.07 + 0.5, (i % 2 ? -1 : 1) * 0.0028, 110 + (i % 3) * 45, 1.1);
  for (let i = 0; i < paddling; i++) cruise('kayak/' + i, 'kayak', 4.86 + (i % 2) * 0.03 + (i > 1 ? 1.2 : 0), 0.0022, 30 + (i % 2) * 5, 1);
  if (wind < 0.8) for (let i = 0; i < 9; i++) cruise('swan/' + i, 'swan', [4.77, 1.02, 5.95][i % 3] + Math.floor(i / 3) * 0.006, 0.0006, 26 + Math.floor(i / 3) * 3, 1);
  actors.push(...flock(time, now, { radius: 420, height: 62 }));
  return { actors, tilts };
}

/**
 * The complete engine frame. `choice` replaces the season, hour or weather of
 * the film, and `free` is an orbiting camera of the viewer.
 */
export function frameAt(land, time, aspect, choice = {}, free) {
  const { scene, u, fade, chosen } = sceneAt(SCENES, LENGTH, time, choice, free);
  const now = conditions(chosen, PLACE);
  let { eye, target } = free ?? shot(land, scene.move, u);
  eye = [eye[0], eye[1], Math.max(1.3, land.ground(eye[0], eye[1]) + 1.7, eye[2])];
  return { chosen, fade, frame: frame({ time, aspect, eye, target, near: 0.5, high: eye[2] > 60, now, ...animate(land, time, now) }) };
}
