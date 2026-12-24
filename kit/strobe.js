import { aim, attach } from './polyline.js';
import { clamp, step, wrap } from './shape.js';

/**
 * Flash patterns. Every channel lists its flashes as `[start, end]` in seconds
 * within one `period`. A flash fades in and out over `ramp` seconds.
 */
export const STROBES = {
  /** Two quick flashes on one side and then two on the other. */
  double: { period: 1, ramp: 0.02, channels: [[[0, 0.1], [0.18, 0.28]], [[0.5, 0.6], [0.68, 0.78]]] },
  /** Three quick flashes on one side and then three on the other. */
  triple: { period: 1.3, ramp: 0.02, channels: [[[0, 0.09], [0.17, 0.26], [0.34, 0.43]], [[0.65, 0.74], [0.82, 0.91], [0.99, 1.08]]] },
  /** Two lamps that take turns. */
  warning: { period: 1.2, ramp: 0.1, channels: [[[0, 0.6]], [[0.6, 1.2]]] },
  /** One lamp that swells like a turning light on a slow vehicle. */
  work: { period: 1.4, ramp: 0.22, channels: [[[0, 0.5]]] },
  /** The two lamps of a level crossing. */
  crossing: { period: 1.5, ramp: 0.05, channels: [[[0, 0.75]], [[0.75, 1.5]]] },
  /** One long flash and a dark pause. */
  beacon: { period: 5, ramp: 0.35, channels: [[[0, 1]]] },
};

/**
 * Brightness of one channel at a time in seconds, 0 to 1. `pattern` is a name
 * or a pattern of your own. A channel past the last one starts over, so any
 * number of lamps can share a pattern.
 */
export function strobe(pattern, time, { channel = 0, phase = 0, rate = 1 } = {}) {
  const found = typeof pattern === 'string' ? Object.hasOwn(STROBES, pattern) && STROBES[pattern] : pattern;
  if (!found) throw new RangeError('Unknown strobe pattern ' + pattern);
  const { period, ramp = 0, channels } = found;
  if (!(period > 0) || !channels?.length) throw new RangeError('A strobe pattern needs a period and channels');
  const t = wrap(time * rate + phase, period);
  let level = 0;
  for (const [start, end] of channels[channel % channels.length]) {
    // A flash can run past the end of the period into the next one.
    for (const now of [t, t + period])
      if (now >= start && now < end) level = Math.max(level, ramp > 0 ? step(0, ramp, now - start) * step(0, ramp, end - now) : 1);
  }
  return level;
}

/**
 * Lights for the `lights` of a frame, with the dark ones left out. Places and
 * directions of the lamps are local to `pose` when there is one.
 */
export function strobeLights(pattern, time, lamps, { pose, phase = 0, rate = 1 } = {}) {
  return lamps.flatMap(({ at, radiance, reach, kind = 'point', direction, channel = 0 }) => {
    const level = strobe(pattern, time, { channel, phase, rate });
    if (level <= 0) return [];
    const light = {
      at: pose ? attach(pose, at) : [...at], radiance: radiance.map(v => clamp(v * level, 0, 8)), reach, kind,
    };
    if (direction) light.direction = pose ? aim(pose, direction) : [...direction];
    return [light];
  });
}

/** Signals that switch the two lenses of a `lightbar` actor with channels 0 and 1. */
export function strobeSignals(pattern, time, options = {}) {
  const lit = channel => strobe(pattern, time, { ...options, channel }) >= 0.5;
  return { headlights: false, taillights: false, braking: lit(0), reversing: lit(1), indicator: 0 };
}

/** Headings of evenly spread beams that turn once in `period` seconds. */
export const sweep = (time, { period = 8, beams = 1, phase = 0 } = {}) =>
  Array.from({ length: beams }, (_, i) => wrap((time / period + i / beams) * Math.PI * 2 + phase));

/** Turning spot lights for the `lights` of a frame. `dip` is how far the beams point down in radians. */
export function sweepLights(time, { at, radiance, reach, dip = 0, ...turn }) {
  return sweep(time, turn).map(yaw => ({
    at: [...at], radiance: radiance.map(v => clamp(v, 0, 8)), reach, kind: 'spot', direction: aim({ yaw, pitch: -dip }, [0, 1, 0]),
  }));
}
