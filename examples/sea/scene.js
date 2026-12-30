import * as kit from '@map3d/kit';
import { peninsula, place } from './peninsula.js';
import { town } from './town.js';
import { mainland, seaTowers } from './mainland.js';
import { shelf, seaState } from './sea.js';

export const profiles = {
  compact: { samples: 1, shadowSize: 1024, pixels: 1280 * 720 },
  balanced: { samples: 1, shadowSize: 1536, pixels: 1920 * 1080 },
  ultra: { samples: 4, shadowSize: 3072, pixels: 3840 * 2160 },
};

export function coastScene(compact = false) {
  const regions = [peninsula(kit, compact), town(), mainland(kit)];
  const merge = key => Object.assign({}, ...regions.map(r => r[key]));
  const pack = {
    id: 'example.sea', version: '1.0.0', format: 1, minEngine: '0.4.0',
    materials: merge('materials'), finishes: merge('finishes'), models: merge('models'),
    windowGrids: merge('windowGrids'), cards: merge('cards'),
    lighting: { fixtures: {}, emitters: {
      townBulb: { trigger: 'downlight', radiance: [5.3, 3.37, 1.78], reach: 36 },
      townGlass: { trigger: 'night', radiance: [3.4, 1.65, 0.62], reach: 0 },
      townArch: { trigger: 'night', radiance: [1.6, 0.72, 0.28], reach: 0 },
      localPorthole: { trigger: 'night', radiance: [0.78, 0.43, 0.18], reach: 6 },
      localDeckLamp: { trigger: 'night', radiance: [2.2, 1.35, 0.59], reach: 23 },
      localLantern: { trigger: 'night', radiance: [7.4, 6.7, 5.2], reach: 36 },
      farGlass: { trigger: 'night', radiance: [1.35, 0.94, 0.52], reach: 0 },
      farCool: { trigger: 'night', radiance: [1, 1.45, 1.9], reach: 0 },
      farBeacon: { trigger: 'night', radiance: [4.6, 0.12, 0.04], reach: 0 },
    } },
  };
  return { pack, seaFloor: shelf(compact), tiles: regions.flatMap(r => r.tiles) };
}

const rad = Math.PI / 180;
const station = (label, s, t, height, heading, tilt, fov) =>
  ({ label, xy: place(s, t), height, heading, tilt, fov });
const far = station('Gdynia', 65, -1050, 165, 0, 0.55, 3.8);
far.heading = 180 + Math.atan2(far.xy[0] - seaTowers[0], far.xy[1] - seaTowers[1]) / rad;

// Bearings increase clockwise from north. Tilt measures depression below the horizon.
export const views = {
  beach: station('Surf', 490, 342, 58, 285, 24, 53),
  baltic: station('Baltic Sea', -260, 720, 7, 62, 15, 54),
  bay: station('Puck Bay', 1010, -630, 12, 258, 13, 49),
  port: station('Harbour', 95, -750, 42, 17, 17, 50),
  spit: station('Peninsula', 1040, 232, 200, 289, 22, 56),
  top: station('Overhead', -195, 278, 155, 304, 90, 62),
  gdynia: far,
};

export function frameAt({ view, height, heading, tilt, fov, hour, bft, quality, time, sky = 'auto' }, aspect) {
  const xy = views[view].xy;
  const h = heading * rad, t = tilt * rad;
  const eye = [...xy, height - (xy[0] ** 2 + xy[1] ** 2) / (2 * 6371000)];
  const direction = [Math.sin(h) * Math.cos(t), Math.cos(h) * Math.cos(t), -Math.sin(t)];
  const up = [Math.sin(h) * Math.sin(t), Math.cos(h) * Math.sin(t), Math.cos(t)];
  const reach = kit.clamp(height / Math.max(0.1, Math.sin(t)), 75, 420);
  const target = eye.map((v, i) => v + direction[i] * reach);
  const fine = quality === 'ultra';
  const ocean = seaState(bft, fine);
  const now = kit.conditions({ season: 'summer', weather: 'fair', hour }, { latitude: 54.7 * rad });
  const windEN = ocean.open.windEN;
  const blow = Math.max(0, bft - 6) / 6;
  const storm = sky === 'auto' ? blow : sky === 'overcast' ? 0.94 : 0;
  const lowSun = Math.max(0, 1 - Math.abs(now.sun.elevation) * 2.7);
  const offsetEN = (sky === 'auto' ? windEN : [-6.9,-6.9]).map(v => v * time);
  const mist = [{ baseZ: 0, scaleM: 145, sigmaPerM: 0.000026 + 0.00027 * storm, haze: 0.32 }];
  if (blow > 0) mist.push({ baseZ: 1.5, scaleM: 3 + 4*blow, sigmaPerM: 0.0028 * blow**3, haze: 0 });
  const environment = kit.physicalEnvironment(now.environment, {
    quality: fine ? 'volume' : 'fast', cloudDetail: true, seed: 45, windEN,
    mist,
    mistOffsetEN: offsetEN,
    layers: sky === 'clear' ? [] : [
      { kind: 'cumulus', baseZ: 1100 - storm * 720, topZ: 1880, cover: 0.11 + storm * 0.85 - 0.067*lowSun*(1-storm), erosion: 0.86,
        tau: 4.5 + 6 * storm, offsetEN: [844 + offsetEN[0], 978 + offsetEN[1]] },
      { kind: 'cirrus', baseZ: 6450, topZ: 6900, cover: 0.22, tau: 0.055, offsetEN: [-527 + time * 14, 1254 - time * 8] },
    ],
  });
  const near = Math.max(0.045, height * 0.016, (height - 45) * Math.cos(0.5 * fov * rad));
  return kit.stageFrame({
    now, environment, time, aspect, eye, target, up, blur: 0,
    near, far: 68000, fovY: fov * rad,
    effects: {
      ocean, shadowRange: 540, nearShadowRange: 125,
      cityLights: { quality: quality === 'compact' ? 'low' : fine ? 'high' : 'medium' },
      mirror: fine || view === 'port' ? 0 : undefined,
      saturation: 0.94, vignette: 0.13, bloom: 0.12, sunVeil: 0.27,
      exposure: now.exposure - 0.2 * now.day + 0.22 * (1 - now.day) - 0.22 * now.environment.night,
      surfaceDetail: fine, precipitation: 1,
    },
  });
}
