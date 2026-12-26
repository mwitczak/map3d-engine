import { clamp, mix, step } from './shape.js';

/** Select the active scene of a film at `time`, applying optional `choice` overrides. */
export function sceneAt(scenes, length, time, choice = {}, free) {
  const loop = scenes.length * length;
  const t = ((time % loop) + loop) % loop;
  const scene = scenes[Math.floor(t / length)];
  const u = (t / length) % 1;
  return {
    scene,
    u,
    fade: free ? 1 : step(0, 0.05, u) * step(1, 0.95, u),
    chosen: {
      season: choice.season ?? scene.season,
      hour: choice.hour ?? scene.hour + u * 0.35,
      weather: choice.weather ?? scene.weather,
    },
  };
}

/**
 * Build a complete engine frame from camera, timing, environment (`now` from
 * `conditions` or direct `environment`), actors, signals, tilts and effects.
 */
export function stageFrame({
  time,
  aspect,
  eye,
  target,
  up = [0, 0, 1],
  near = 0.5,
  far = 9000,
  fovY,
  zoom = 1,
  focus,
  blur = 0.35,
  high = false,
  now,
  environment,
  actors = [],
  signals = {},
  tilts = {},
  effects = {},
}) {
  const reach = Math.hypot(...eye.map((v, i) => v - target[i]));
  const baseEffects = now
    ? {
        tilt: 0,
        focusBand: 0.65,
        exposure: now.exposure,
        saturation: mix(0.5, 0.86, now.day),
        warmth: now.warmth,
        vignette: 0.16,
        bloom: 0.16,
        relief: 0.5,
        reflections: 1,
        sky: 1,
        srgbInput: true,
        clouds: now.clouds,
        cloudDepth: 1,
        mirror: 0,
        waves: 0,
        shadowRange: high ? clamp(reach * 0.75, 200, 900) : 300,
        softShadows: now.soft,
        groundVariation: 1,
        precipitation: 8,
        crownShading: 1,
        groundContact: 1,
        fogGlow: now.glow,
      }
    : {};
  const physical = environment?.medium !== undefined;
  if (physical) {
    if (!environment.medium || typeof environment.medium !== 'object' || Array.isArray(environment.medium))
      throw new TypeError('Expected a V2 medium');
    delete baseEffects.clouds;
    delete baseEffects.cloudDepth;
    delete baseEffects.fogGlow;
    baseEffects.sky = 1;
    environment = {
      ...environment,
      medium: { timeS: time, sampleIndex: Math.floor(time * 60), ...environment.medium },
    };
  }
  return {
    tick: Math.floor(time * 60),
    seconds: time,
    actors,
    camera: {
      eye,
      target,
      up,
      fovY: fovY ?? mix(0.62, 0.95, clamp((1.4 - aspect) / 0.9)) / zoom,
      near: high ? 8 : near,
      far,
      focus: focus ?? reach,
      blur,
    },
    dynamics: {
      version: physical ? 2 : 1,
      signals,
      tilts,
      environment: environment ?? now?.environment,
      effects: { ...baseEffects, ...effects },
    },
  };
}
