import { conditions, mix, sceneAt, stageFrame, step } from '@map3d/kit';
import { flock } from '../viewer/frame.js';
import { CHURCH, across, avenue, height } from './land.js';

const PLACE = { latitude: 51.2 * Math.PI / 180, mist: { height: 9, fog: 0.72, haze: 0.035 }, clear: 0.6 };

const from = (eye, target, zoom = 1) => ({ eye, target, zoom });
const tower = up => [[...CHURCH, up], [...CHURCH, up]];
export const SCENES = [
  { name: 'Dawn mist over the fields', season: 'spring', hour: 6.1, weather: 'fog', move: from([[640, -470, 90], [500, -380, 70]], [[30, 130, 12], [60, 150, 14]]) },
  { name: 'Spring over the valley', season: 'spring', hour: 7.7, weather: 'fair', move: from([[-560, 760, 120], [-420, 700, 90]], [[60, 160, 0], [90, 160, 5]]) },
  { name: 'Across the fields to church', season: 'spring', hour: 9.2, weather: 'fair', move: from([[...across(64, 345), 3.2], [...across(60, 315), 2.6]], tower(9), 1.25) },
  { name: 'Summer fields from above', season: 'summer', hour: 18.1, weather: 'fair', move: from([[-700, -500, 210], [-520, -560, 170]], [[80, 200, 0], [120, 220, 0]]) },
  { name: 'Evening at the church tower', season: 'summer', hour: 18.7, weather: 'fair', move: from([[...across(149, 372), 2], [...across(145, 340), 1.7]], tower(8), 1.25) },
  { name: 'Autumn fog over the valley', season: 'autumn', hour: 8.2, weather: 'fog', move: from([[500, 640, 75], [420, 600, 65]], [[40, 120, 5], [60, 140, 5]]) },
  { name: 'Along the tree-lined avenue', season: 'autumn', hour: 15.4, weather: 'clear', move: from([[avenue(520), 520, 2.4], [avenue(580), 580, 2.4]], [[avenue(700), 700, 6], [avenue(760), 760, 6]]) },
  { name: 'Winter fields from above', season: 'winter', hour: 9.7, weather: 'clear', move: from([[-560, 620, 110], [-430, 560, 90]], [[70, 140, 0], [90, 150, 0]]) },
  { name: 'Winter light on the village', season: 'winter', hour: 16.4, weather: 'clear', move: from([[250, -70, 18], [210, -30, 14]], [[60, 140, 9], [70, 150, 10]]) },
];
export const LENGTH = 13, LOOP = SCENES.length * LENGTH;

function shot({ eye, target }, t) {
  const u = mix(t, step(0, 1, t), 0.35), at = ([a, b]) => { const x = mix(a[0], b[0], u), y = mix(a[1], b[1], u); return [x, y, height(x, y) + mix(a[2], b[2], u)]; };
  return { eye: at(eye), target: at(target) };
}

export function frameAt(world, time, aspect, choice = {}, free) {
  const { scene, u, fade, chosen } = sceneAt(SCENES, LENGTH, time, choice, free);
  world.show(chosen.season);
  const now = conditions(chosen, PLACE);
  let { eye, target } = free ?? shot(scene.move, u);
  const ground = height(eye[0], eye[1]);
  eye = [eye[0], eye[1], Math.max(eye[2], ground + 1.7)];
  return {
    chosen, fade, ready: world.season === chosen.season,
    frame: stageFrame({ time, aspect, eye, target, near: free ? 0.4 : 2.2, zoom: free ? 1 : scene.move.zoom, high: eye[2] - ground > 40, now,
      actors: flock(time, now, { y: 150, radius: 340, height: 75 }), effects: { surfaceDetail: true } }),
  };
}
