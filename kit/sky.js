import { clamp, step } from './shape.js';

const TURN = Math.PI * 2;
const RAD = Math.PI / 180;
const DAY_MS = 86400000;
const OBLIQUITY = 23.4397 * RAD;
const EXTINCTION = 0.2;
const ZENITH = 10 ** (-0.4 * EXTINCTION);

const wrap = angle => ((angle % TURN) + TURN) % TURN;
const sinDeg = deg => Math.sin(deg * RAD);
const cosDeg = deg => Math.cos(deg * RAD);

/** Tilt of the sun over the equator in radians on a day of the year, 1 to 365. */
export const declination = day => -0.4091 * Math.cos(TURN * (day + 10) / 365);

/**
 * Where the sun stands at an hour of local solar time. Angles are in radians and
 * fit `sunAzimuth` and `sunElevation` of the environment.
 */
export function sunAt({ latitude, tilt, hour }) {
  const angle = (hour - 12) / 24 * TURN;
  const up = Math.sin(latitude) * Math.sin(tilt) + Math.cos(latitude) * Math.cos(tilt) * Math.cos(angle);
  const north = Math.cos(latitude) * Math.sin(tilt) - Math.sin(latitude) * Math.cos(tilt) * Math.cos(angle);
  const east = -Math.cos(tilt) * Math.sin(angle);
  return { azimuth: wrap(Math.atan2(east, north)), elevation: Math.asin(clamp(up, -1, 1)) };
}

/** Days since J2000.0 for a UTC timestamp in milliseconds, ISO string, or Date. */
export function ephemerisDays(time) {
  const ms = time instanceof Date ? time.getTime() : typeof time === 'string' ? Date.parse(time) : Number(time);
  if (!Number.isFinite(ms)) throw new RangeError('Invalid ephemeris time');
  return ms / DAY_MS - 10957.5;
}

function solarLongitude(days) {
  const anomaly = (357.5291 + 0.98560028 * days) * RAD;
  const center = (1.9148 * Math.sin(anomaly) + 0.02 * Math.sin(2 * anomaly) + 0.0003 * Math.sin(3 * anomaly)) * RAD;
  return anomaly + center + (102.9372 + 180) * RAD;
}

function localSky(dec, ascension, days, latitude, longitude = 0) {
  const hourAngle = (280.16 + 360.9856235 * days) * RAD + longitude - ascension;
  const up = Math.sin(latitude) * Math.sin(dec) + Math.cos(latitude) * Math.cos(dec) * Math.cos(hourAngle);
  const angle = Math.atan2(Math.sin(hourAngle), Math.cos(hourAngle) * Math.sin(latitude) - Math.tan(dec) * Math.cos(latitude)) + Math.PI;
  return { azimuth: wrap(angle), elevation: Math.asin(clamp(up, -1, 1)) };
}

/** Low-order solar ephemeris returning `azimuth` and `elevation` in radians for UTC time and radian coordinates. */
export function sunPosition({ latitude, longitude = 0, time }) {
  const days = ephemerisDays(time);
  const lon = solarLongitude(days);
  const dec = Math.asin(Math.sin(lon) * Math.sin(OBLIQUITY));
  const ascension = Math.atan2(Math.sin(lon) * Math.cos(OBLIQUITY), Math.cos(lon));
  return localSky(dec, ascension, days, latitude, longitude);
}

function airMass(altDeg) {
  return 1 / (sinDeg(altDeg) + 0.50572 * (altDeg + 6.07995) ** -1.6364);
}

/**
 * Lunar sky angles and brightness. Accepts either a sun direction `{ azimuth, elevation }`
 * for the full opposite-sun shorthand or `{ latitude, longitude, time, sunElevation }` in radians.
 */
export function moonAt(input) {
  if (input && 'azimuth' in input && input.time === undefined) {
    return {
      azimuth: wrap(input.azimuth + TURN / 2),
      elevation: Math.max(0.12, Math.min(0.24, -0.6 * input.elevation)),
      strength: 0.28,
    };
  }
  const { latitude, longitude = 0, time, sunElevation } = input;
  const days = ephemerisDays(time);
  const t = days / 36525;
  const lon = (218.32 + 481267.881 * t + 6.29 * sinDeg(135.0 + 477198.87 * t)
    - 1.27 * sinDeg(259.3 - 413335.36 * t) + 0.66 * sinDeg(235.7 + 890534.22 * t)
    + 0.21 * sinDeg(269.9 + 954397.74 * t) - 0.19 * sinDeg(357.5 + 35999.05 * t)
    - 0.11 * sinDeg(186.5 + 966404.03 * t)) * RAD;
  const lat = (5.13 * sinDeg(93.3 + 483202.02 * t) + 0.28 * sinDeg(228.2 + 960400.89 * t)
    - 0.28 * sinDeg(318.3 + 6003.15 * t) - 0.17 * sinDeg(217.6 - 407332.21 * t)) * RAD;
  const parallaxDeg = 0.9508 + 0.0518 * cosDeg(135.0 + 477198.87 * t) + 0.0095 * cosDeg(259.3 - 413335.36 * t)
    + 0.0078 * cosDeg(235.7 + 890534.22 * t) + 0.0028 * cosDeg(269.9 + 954397.74 * t);

  const x = Math.cos(lat) * Math.cos(lon), y = Math.cos(lat) * Math.sin(lon), z = Math.sin(lat);
  const ey = y * Math.cos(OBLIQUITY) - z * Math.sin(OBLIQUITY);
  const ez = y * Math.sin(OBLIQUITY) + z * Math.cos(OBLIQUITY);
  const sky = localSky(Math.asin(ez), Math.atan2(ey, x), days, latitude, longitude);
  const elevation = sky.elevation - parallaxDeg * RAD * Math.cos(sky.elevation);
  const elongation = lon - solarLongitude(days);
  const illumination = (1 - Math.cos(lat) * Math.cos(elongation)) / 2;
  const age = wrap(elongation) / TURN;

  const sunElDeg = (sunElevation ?? sunPosition({ latitude, longitude, time }).elevation) / RAD;
  const moonElDeg = elevation / RAD;
  const strength = moonElDeg <= 0 ? 0
    : (illumination ** 1.5)
      * Math.min(1, (10 ** (-0.4 * EXTINCTION * airMass(moonElDeg))) / ZENITH)
      * step(0, 4, moonElDeg)
      * step(-1, -6, sunElDeg);
  return { azimuth: sky.azimuth, elevation, illumination, age, strength };
}

/** Smooth daylight/night weights and phase name from solar `elevation` in radians. */
export function twilight(elevation) {
  const daylight = step(-8 * RAD, 10 * RAD, elevation);
  const night = 1 - step(-7 * RAD, 1 * RAD, elevation);
  const phase = elevation < -7 * RAD ? 'night' : elevation < 0 ? 'blue' : elevation < 13 * RAD ? 'golden' : 'day';
  return { daylight, night, phase };
}
