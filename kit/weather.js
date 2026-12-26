import { mix, step } from './shape.js';
import { moonAt, sunAt } from './sky.js';

export const SEASONS = {
  spring: { tilt: 0.21, weights: [1, 0, 0, 0] },
  summer: { tilt: 0.4, weights: [0, 0.6, 0, 0] },
  autumn: { tilt: -0.14, weights: [0, 0, 1, 0] },
  winter: { tilt: -0.38, weights: [0, 0, 0, 1] },
};

export const WEATHER = {
  clear: { clouds: 0.18, sun: 1, fog: 0.055, wind: 0.12, rain: 0, snow: 0, wet: 0, light: 1 },
  fair: { clouds: 0.36, sun: 1, fog: 0.022, wind: 0.3, rain: 0, snow: 0, wet: 0, light: 1 },
  cloudy: { clouds: 0.58, sun: 0.75, fog: 0.07, wind: 0.28, rain: 0, snow: 0, wet: 0, light: 0.92 },
  rain: { clouds: 0.95, sun: 0.1, fog: 0.15, wind: 0.4, rain: 0.7, snow: 0, wet: 0.9, light: 0.72 },
  storm: { clouds: 1, sun: 0.04, fog: 0.17, wind: 1, rain: 1, snow: 0, wet: 1, light: 0.5 },
  fog: { clouds: 0.3, sun: 0.85, fog: 0.3, wind: 0.04, rain: 0, snow: 0, wet: 0.3, light: 0.92 },
  snow: { clouds: 0.95, sun: 0.12, fog: 0.17, wind: 0.2, rain: 0, snow: 0.9, wet: 0, light: 0.86 },
};

/** Lift low winter noon elevation slightly so only mornings and evenings turn golden. */
export function lifted(season, hour, latitude) {
  const { azimuth, elevation } = sunAt({ latitude, tilt: SEASONS[season].tilt, hour });
  return { azimuth, elevation: elevation + 0.17 * step(0.12, 0.24, elevation) * step(0.6, 0.32, elevation) };
}

/**
 * Light, weather and picture settings for a season, an hour and one kind of weather.
 * `mist` describes a low fog layer (`height`, `fog`, `haze`); `clear` scales the haze of other weather.
 */
export function conditions({ season, hour, weather }, { latitude, mist = { height: 9, fog: 0.3, haze: 0.25 }, clear = 1 }) {
  const sun = lifted(season, hour, latitude);
  const sky = WEATHER[weather];
  const day = step(-0.13, 0.22, sun.elevation);
  const winter = season === 'winter';
  const cover = weather === 'snow' ? 1 : winter ? 0.85 : 0;
  const [spring, summer, autumn, cold] = SEASONS[season].weights;
  const overcast = sky.sun < 0.2 && sun.elevation > 0.03;
  return {
    environment: {
      sunAzimuth: sun.azimuth,
      sunElevation: overcast ? Math.max(0.55, sun.elevation) : sun.elevation,
      daylight: day * sky.light,
      night: 1 - step(-0.16, 0.05, sun.elevation),
      wetness: sky.wet,
      rain: sky.rain,
      snow: sky.snow,
      moon: moonAt(sun),
      atmosphere: {
        fog: weather === 'fog' ? mist.fog : sky.fog * clear,
        wind: sky.wind,
        sunScale: sky.sun,
        snowCover: cover,
      },
      heightFog: weather === 'fog' ? { base: 0, scale: mist.height, haze: mist.haze } : { base: 0, scale: 90 },
      seasons: { spring, summer, autumn, winter: cold },
    },
    warmth: -0.12 * step(0.12, 0.3, sun.elevation) * step(1, 0.45, sun.elevation) * sky.sun,
    clouds: sky.clouds,
    soft: mix(1, 0.55, sky.sun),
    wind: sky.wind,
    day,
    sun,
    glow: 0.9 * (1 - sky.clouds ** 2),
    exposure: mix(0.85, winter ? -0.55 : -0.3, day) + 0.25 * step(0.3, 0.05, Math.abs(sun.elevation)) + (sky.sun < 0.2 ? 0.25 : 0),
  };
}

/** Cyclic smoothstep keyframe interpolation over `[t, ...values]` rows. */
export function keyframes(table, fields, time, loop = table.at(-1)[0]) {
  const t = ((time % loop) + loop) % loop;
  const i = table.findIndex((k, n) => n + 1 === table.length - 1 || t < table[n + 1][0]);
  const a = table[i], b = table[i + 1], u = step(a[0], b[0], t);
  return Object.fromEntries(fields.map((name, k) => [name, mix(a[k + 1], b[k + 1], u)]));
}

/** Preserve the celestial and retained surface state while replacing V1 weather. */
export function physicalEnvironment(environment, medium) {
  const { rain, snow, clouds, atmosphere, heightFog, ...state } = environment;
  if (!medium || typeof medium !== 'object' || Array.isArray(medium)) throw new TypeError('Expected a medium');
  return { ...state, medium };
}

/** Convert a from-bearing clockwise from north into east and north velocity. */
export function windVelocity(speedMps, fromRadians) {
  if (!Number.isFinite(speedMps) || speedMps < 0 || !Number.isFinite(fromRadians))
    throw new RangeError('Expected nonnegative speed and a finite bearing');
  if (speedMps === 0) return [0, 0];
  return [-speedMps * Math.sin(fromRadians), -speedMps * Math.cos(fromRadians)];
}

/** Integrate an interval of linearly changing layer velocity from a checkpoint. */
export function advanceOffset(offsetEN, beforeEN, afterEN, seconds) {
  if (![offsetEN, beforeEN, afterEN].every(v => Array.isArray(v) && v.length === 2 &&
      Number.isFinite(v[0]) && Number.isFinite(v[1])) || !Number.isFinite(seconds) || seconds < 0)
    throw new RangeError('Expected finite EN pairs and nonnegative seconds');
  return offsetEN.map((offset, i) => offset + (beforeEN[i] + afterEN[i]) * (seconds / 2));
}

export function extinctionPerM(visibilityM, transmission) {
  if (!Number.isFinite(visibilityM) || visibilityM <= 0 ||
      !Number.isFinite(transmission) || transmission <= 0 || transmission >= 1)
    throw new RangeError('Expected positive visibility and transmission strictly between zero and one');
  return -Math.log(transmission) / visibilityM;
}

export function precipitationRate(depthM, seconds) {
  if (!Number.isFinite(depthM) || depthM < 0 || !Number.isFinite(seconds) || seconds <= 0)
    throw new RangeError('Expected nonnegative depth and a positive interval');
  return depthM / seconds;
}
