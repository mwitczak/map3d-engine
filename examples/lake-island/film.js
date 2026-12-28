import { conditions, mix, oceanState, sceneAt, stageFrame, step, sway } from '@map3d/kit';
import { flock } from '../viewer/frame.js';

const PLACE = { latitude: 53.607 * Math.PI / 180 };
const WIND_FROM = Math.atan2(-1, -0.3);

const above = (from, to, radius, height) => ({ kind: 'above', from, to, radius, height, aim: 0 });
const low = (from, to, offshore, height, ahead) => ({ kind: 'low', from, to, offshore, height, ahead });
export const SCENES = [
  { name: 'Morning over Lake Drawsko', season: 'summer', hour: 6.3, weather: 'clear', move: above(3.9, 4.35, [1500, 1150], [520, 330]) },
  { name: 'Mist along the shore', season: 'summer', hour: 7.4, weather: 'fog', move: low(4.6, 4.85, 42, [2.4, 3.2], 0.2) },
  { name: 'Clouds over the island', season: 'summer', hour: 13, weather: 'cloudy', move: above(5.4, 5.75, [760, 560], [250, 130]) },
  { name: 'Storm on the lake', season: 'summer', hour: 16, weather: 'storm', move: low(0.5, 0.7, 60, [5, 9], 0.24) },
  { name: 'Autumn canopy', season: 'autumn', hour: 10.5, weather: 'clear', move: above(4.3, 4.75, [900, 700], [330, 200]) },
  { name: 'Autumn at water level', season: 'autumn', hour: 16.2, weather: 'clear', move: low(1.15, 0.92, 38, [2, 4], -0.2) },
  { name: 'The island after dark', season: 'autumn', hour: 20.9, weather: 'clear', move: low(1.86, 1.72, 120, [3, 8], -0.45) },
  { name: 'Winter from above', season: 'winter', hour: 11, weather: 'clear', move: above(3.6, 4.05, [1050, 780], [360, 210]) },
  { name: 'Snow by the shore', season: 'winter', hour: 14, weather: 'snow', move: low(2.9, 3.1, 45, [2.6, 6], 0.22) },
  { name: 'Rising above the spring shore', season: 'spring', hour: 9, weather: 'clear', move: low(5.75, 6.05, 48, [3, 26], 0.22) },
  { name: 'Leaving the island', season: 'spring', hour: 17.8, weather: 'clear', move: above(2.6, 2.2, [820, 1350], [160, 480]) },
];
export const LENGTH = 13, LOOP = SCENES.length * LENGTH;

export const TURN_SECONDS = 24;
const views = {
  5: { hour: 4.3691, eye: [-800, -480, 3], tilt: 1, reach: 270 },
  20: { hour: 5.2498, eye: [-628, -359, 3], tilt: 9, reach: 48 },
  60: { hour: 12, eye: [-257, 688, 3], tilt: 48, reach: 16 },
};

export function turnAt(height, time, throughTrees = false) {
  const view = views[height];
  if (!view) throw new RangeError('Choose a solar height of 5, 20 or 60 degrees');
  const choice = { season: 'summer', hour: view.hour, weather: 'clear' };
  const { sunAzimuth } = conditions(choice, PLACE).environment;
  const turn = 2 * Math.PI * (time / TURN_SECONDS - 0.5);
  const angle = sunAzimuth + turn, tilt = view.tilt * Math.PI / 180;
  const eye = [...view.eye];
  if (throughTrees && height === 20) {
    const u = step(0, 1, 1 - Math.abs(turn) * 2);
    eye[0] += 21 * u;
    eye[1] += 11 * u;
  }
  const reach = view.reach * Math.cos(tilt);
  const target = [eye[0] + reach * Math.sin(angle), eye[1] + reach * Math.cos(angle), eye[2] + view.reach * Math.sin(tilt)];
  return { choice, free: { eye, target } };
}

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
function animate(land, time, now, ocean) {
  const actors = [], tilts = {}, add = (id, model, at, yaw, scale = 1) => actors.push({ id, model, at, yaw, scale: [scale, scale, scale], tint: WHITE });
  const heading = (a, b) => Math.atan2(a[0] - b[0], b[1] - a[1]);
  const { environment: e, wind } = now, cold = e.seasons.winter > 0.5;
  const bob = ocean.open.significantHeight / 4;
  const sailing = !cold && wind < 0.8 && now.day > 0.3 ? 6 : 0, paddling = sailing && e.rain === 0 ? 4 : 0;
  const cruise = (id, model, start, speed, offshore, scale) => {
    const angle = start + speed * time, a = land.course(offshore, angle), b = land.course(offshore, angle + Math.sign(speed) * 0.01);
    const { lift, tilt } = sway(time, { period: ocean.open.peakPeriod, phase: start * 9,
      lift: bob, pitch: 0.8 * bob, roll: bob, heel: model === 'yacht' ? 0.2 * wind : 0 });
    add(id, model, [a[0], a[1], ocean.level + lift], heading(a, b), scale);
    tilts[id] = tilt;
  };
  for (let i = 0; i < sailing; i++) cruise('yacht/' + i, 'yacht', i * 1.07 + 0.5, (i % 2 ? -1 : 1) * 0.0028, 110 + (i % 3) * 45, 1.1);
  for (let i = 0; i < paddling; i++) cruise('kayak/' + i, 'kayak', 4.86 + (i % 2) * 0.03 + (i > 1 ? 1.2 : 0), 0.0022, 30 + (i % 2) * 5, 1);
  if (wind < 0.8) for (let i = 0; i < 9; i++) cruise('swan/' + i, 'swan', [4.77, 1.02, 5.95][i % 3] + Math.floor(i / 3) * 0.006, 0.0006, 26 + Math.floor(i / 3) * 3, 1);
  actors.push(...flock(time, now, { radius: 420, height: 62 }));
  return { actors, tilts };
}

export function frameAt(land, time, aspect, choice = {}, free) {
  const { scene, u, fade, chosen } = sceneAt(SCENES, LENGTH, time, choice, free);
  const now = conditions(chosen, PLACE);
  const ocean = {
    level: 0, color: [0.006, 0.022, 0.027],
    ...oceanState({ kind: 'lake', speedMps: 12 * now.wind, fromRadians: WIND_FROM }),
  };
  let { eye, target } = free ?? shot(land, scene.move, u);
  eye = [eye[0], eye[1], Math.max(1.3, land.ground(eye[0], eye[1]) + 1.7, eye[2])];
  return { chosen, fade, frame: stageFrame({
    time, aspect, eye, target, near: 0.5, high: eye[2] > 60, now, ...animate(land, time, now, ocean),
    effects: { surfaceDetail: true, ocean, mirror: ocean.level },
  }) };
}
