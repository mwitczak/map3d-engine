const TURN = Math.PI * 2;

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
  return { azimuth: (Math.atan2(east, north) + TURN) % TURN, elevation: Math.asin(Math.min(1, Math.max(-1, up))) };
}
