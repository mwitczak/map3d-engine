import { clamp, mix, step } from '@map3d/kit';

/** The scene of a film at a time, with what the visitor chose instead of its season, hour or weather. */
export function sceneAt(scenes, length, time, choice, free) {
  const loop = scenes.length * length, t = ((time % loop) + loop) % loop, scene = scenes[Math.floor(t / length)], u = t / length % 1;
  return {
    scene, u, fade: free ? 1 : step(0, 0.05, u) * step(1, 0.95, u),
    chosen: { season: choice.season ?? scene.season, hour: choice.hour ?? scene.hour + u * 0.35, weather: choice.weather ?? scene.weather },
  };
}

/** Birds that circle in a wedge, unless it is dark or raining hard. */
export function flock(time, now, { x = 0, y = 0, radius, height }) {
  if (now.day < 0.3 || now.environment.rain > 0.9) return [];
  return Array.from({ length: 9 }, (_, i) => {
    const a = time * 0.06 + 0.5, side = (i % 2 ? 1 : -1) * Math.ceil(i / 2), flap = Math.abs(1 + 2.4 * Math.sin(time * 7 + i));
    const at = [x + Math.cos(a) * radius - side * 3, y + Math.sin(a) * radius - Math.abs(side) * 3, height + Math.sin(time * 0.6 + i)];
    return { id: 'bird/' + i, model: 'bird', at, yaw: a, scale: [1.3, 1.3, Math.max(0.1, flap)], tint: [1, 1, 1] };
  });
}

/**
 * The complete engine frame for a view. `now` comes from `conditions`, `high`
 * tells a view from the air, and `effects` replaces single picture settings.
 */
export function frame({ time, aspect, eye, target, near, zoom = 1, high, now, actors, tilts = {}, effects }) {
  const reach = Math.hypot(...eye.map((v, i) => v - target[i]));
  return {
    tick: Math.floor(time * 60), seconds: time, actors,
    camera: { eye, target, up: [0, 0, 1], fovY: mix(0.62, 0.95, clamp((1.4 - aspect) / 0.9)) / zoom, near: high ? 8 : near, far: 9000, focus: reach, blur: 0.35 },
    dynamics: {
      version: 1, signals: {}, tilts, environment: now.environment,
      effects: {
        tilt: 0, focusBand: 0.65, exposure: now.exposure, saturation: mix(0.5, 0.86, now.day), warmth: now.warmth, vignette: 0.16, bloom: 0.16, relief: 0.5,
        reflections: 1, sky: 1, srgbInput: true, clouds: now.clouds, cloudDepth: 1, mirror: 0, waves: 0, shadowRange: high ? clamp(reach * 0.75, 200, 900) : 300,
        softShadows: now.soft, groundVariation: 1, precipitation: 8, crownShading: 1, fogGlow: now.glow, ...effects,
      },
    },
  };
}
