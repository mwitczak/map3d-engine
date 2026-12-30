import { clamp, conditions, convoy, mix, sceneAt, stageFrame, step } from '@map3d/kit';
import { sections } from './pack.js';

export const LENGTH = 12;
export const scenes = [
  { name: 'Aerial', season: 'autumn', hour: 15.3, weather: 'fair', fov: 0.73, width: 0.68,
    eye: [[403, -572, 216], [313, -610, 198]], target: [[-21, -20, 4], [-38, -30, 6]] },
  { name: 'Street', season: 'summer', hour: 18.15, weather: 'clear', fov: 1.06, width: 0.48,
    eye: [[-380.8, -132, 1.68], [-366.3, -130.05, 1.68]], target: [[-346, -141.5, 12], [-333, -142.2, 11]] },
  { name: 'Facade', season: 'summer', hour: 9.3, weather: 'clear', fov: 0.62, width: 0.39,
    eye: [[65, -78, 18], [46, -82, 20.5]], target: [[49, -66.7, 17.4], [31, -70.6, 19]] },
  { name: 'Night', season: 'autumn', hour: 21.3, weather: 'fair', fov: 0.78, width: 0.73,
    eye: [[358, -465, 118], [316, -481, 109]], target: [[-2, 31, 8], [-12, 25, 10]] },
].map(scene => ({ ...scene, thumbnail: false }));

function tram(route, time, lit) {
  const signals = {};
  const actors = convoy(route, 20 + time * 7, sections, { gap: 0.32 }).map(({ at: [x, y], yaw }, i) => {
    const id = 'tram/' + i;
    signals[id] = { headlights: lit, taillights: lit, braking: false, reversing: false, indicator: 0 };
    return { id, model: ['tram', 'middle', 'rear'][i], at: [x, y, 0.17], yaw, scale: [1, 1, 1], tint: [1, 1, 1] };
  });
  return { actors, signals };
}

export function frameAt({ route, latitude }, time, aspect, choice, free) {
  const { scene, u, fade, chosen } = sceneAt(scenes, LENGTH, time, choice, free);
  const s = mix(u, step(0, 1, u), 0.35);
  const along = ([a, b]) => a.map((v, i) => mix(v, b[i], s));
  const eye = free?.eye ?? along(scene.eye), target = free?.target ?? along(scene.target);
  const now = conditions(chosen, { latitude, clear: 2 });
  const { night, rain, atmosphere } = now.environment;
  atmosphere.fog = clamp(atmosphere.fog, 0.085, 0.4);
  now.environment.puddles = 0.5 * now.environment.wetness;
  const frame = stageFrame({
    now, time, aspect, eye, target, near: eye[2] < 40 ? 0.14 : 1, far: 4500, blur: 0,
    fovY: Math.max(scene.fov, 2 * Math.atan(scene.width / aspect)),
    ...tram(route, u * LENGTH, night > 0.25 || rain > 0.3),
    effects: {
      shadowRange: 180, nearShadowRange: 30, weatherShelter: 60, surfaceDetail: true,
      wallShelter: 0.6, wallBounce: 0.4, cityLights: { quality: 'medium', outsideLmPerM2: 0.34, color: [1, 0.54, 0.25] },
      exposure: now.exposure - 0.2 * night, saturation: mix(mix(0.5, 0.88, now.day), 0.96, night),
    },
  });
  return { chosen, fade, frame };
}
