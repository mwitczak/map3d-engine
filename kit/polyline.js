import { mix, wrap } from './shape.js';

const MODES = ['clamp', 'loop', 'pingpong'];

/** Where a distance lies on `length` metres, and whether the way leads back. */
function fold(distance, length, mode) {
  if (!MODES.includes(mode)) throw new RangeError('Unknown mode ' + mode);
  if (!(length > 0)) return [0, false];
  if (mode === 'clamp') return [Math.min(length, Math.max(0, distance)), false];
  if (mode === 'loop') return [wrap(distance, length), false];
  const way = wrap(distance, 2 * length);
  return way > length ? [2 * length - way, true] : [way, false];
}

/** Heading of a direction for an actor that faces +Y, and its rise over the ground. */
const heading = ([x, y, z]) => ({ yaw: Math.atan2(-x, y) + 0, pitch: Math.atan2(z, Math.hypot(x, y)) });

/**
 * A line that is read by the metres along it. Points are `[x, y]` or
 * `[x, y, z]`, and doubled points are left out. A closed line returns to its
 * first point.
 */
export function polyline(points, { closed = false } = {}) {
  const all = points.map(p => [p[0], p[1], p[2] ?? 0]);
  if (!all.every(p => p.every(Number.isFinite))) throw new RangeError('A line needs finite points');
  if (closed && all.length) all.push([...all[0]]);
  const line = [], along = [];
  for (const p of all) {
    const last = line.at(-1), gap = last ? Math.hypot(p[0] - last[0], p[1] - last[1], p[2] - last[2]) : 0;
    if (last && gap < 1e-6) continue;
    line.push(p);
    along.push((along.at(-1) ?? 0) + gap);
  }
  if (line.length < 2) throw new RangeError('A line needs two or more places');
  const length = along.at(-1);

  /** A place and its direction. An open line goes on straight past its ends. */
  const read = s => {
    if (closed) s = wrap(s, length);
    let low = 1, high = line.length - 1;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (along[middle] > s) high = middle; else low = middle + 1;
    }
    const a = line[low - 1], b = line[low], span = along[low] - along[low - 1], t = (s - along[low - 1]) / span;
    return { at: a.map((v, i) => mix(v, b[i], t)), tangent: a.map((v, i) => (b[i] - v) / span) };
  };
  /** The same for something that stands on the line at two places `base` metres apart. */
  const stand = (s, base) => {
    if (!(base > 0)) return read(s);
    const a = read(s - base / 2).at, b = read(s + base / 2).at, d = b.map((v, i) => v - a[i]), reach = Math.hypot(...d);
    return { at: a.map((v, i) => (v + b[i]) / 2), tangent: reach > 1e-6 ? d.map(v => v / reach) : read(s).tangent };
  };

  return {
    points: line,
    length,
    closed,
    at(distance, { mode = closed ? 'loop' : 'clamp', base = 0 } = {}) {
      const [s, reversed] = fold(distance, length, mode), { at, tangent } = stand(s, base);
      const ahead = reversed ? tangent.map(v => 0 - v) : tangent;
      return { at, tangent: ahead, ...heading(ahead), distance: s, reversed };
    },
    share(u, options) { return this.at(u * length, options); },
  };
}

/** Evenly spaced places on a line that all move at the same speed in metres per second. */
export function fleet(line, time, { count, speed, phase = 0, mode = 'loop', base = 0 }) {
  if (mode === 'clamp') throw new RangeError('A fleet needs the mode loop or pingpong');
  const gap = line.length * (mode === 'pingpong' ? 2 : 1) / count;
  return Array.from({ length: count }, (_, i) => line.at(phase + time * speed + i * gap, { mode, base }));
}

/**
 * Places of coupled vehicles from the first to the last. `distance` is how far
 * the set has moved since its tail stood at the start of the line. A set that
 * goes to and fro never turns round, so on the way back its last vehicle leads.
 */
export function convoy(line, distance, vehicles, { gap = 0.4, mode = line.closed ? 'loop' : 'clamp' } = {}) {
  const set = vehicles.map(v => (typeof v === 'number' ? { length: v } : v));
  const total = set.reduce((sum, v) => sum + v.length + gap, -gap);
  // Only a loop lets a set run off the end of the line.
  const [moved, reversed] = mode === 'loop' ? [distance, false] : fold(distance, Math.max(0, line.length - total), mode);
  let front = moved + total;
  return set.map(({ length, base = length * 0.6 }) => {
    const middle = front - length / 2;
    front -= length + gap;
    return { ...line.at(middle, { mode: mode === 'loop' ? 'loop' : 'clamp', base }), reversed };
  });
}

/** A direction in the frame of an actor, turned into the world as the engine turns the actor. */
export function aim({ yaw = 0, pitch = 0, tilt = [pitch, 0] }, [x, y, z]) {
  const [a, b] = tilt, [ca, sa, cb, sb, c, s] = [Math.cos(a), Math.sin(a), Math.cos(b), Math.sin(b), Math.cos(yaw), Math.sin(yaw)];
  const v = y * ca - z * sa, w = y * sa + z * ca, u = x * cb + w * sb;
  return [u * c - v * s, u * s + v * c, w * cb - x * sb];
}

/** A place on an actor in local metres, such as its roof, as a place in the world. */
export function attach(pose, offset) {
  const { at, scale = [1, 1, 1] } = pose, turned = aim(pose, offset.map((v, i) => v * scale[i]));
  return at.map((v, i) => v + turned[i]);
}

/** How a floating thing moves on the waves. `lift` is in metres and `tilt` goes into the tilts of a frame. */
export function sway(time, { lift = 0.06, pitch = 0.03, roll = 0.05, heel = 0, period = 4, phase = 0 } = {}) {
  const t = time * Math.PI * 2 / period + phase;
  // Unrelated rates keep the three movements from repeating together.
  return { lift: lift * Math.sin(t * 1.21), tilt: [pitch * Math.sin(t), heel + roll * Math.sin(t * 0.79 + phase)] };
}

/** Actors for birds that circle a place in a wedge and beat their wings. */
export function flock(time, {
  count = 9, at = [0, 0, 60], radius = 200, speed = 12, spacing = 3, beat = 1.1, model = 'bird', id = model, scale = 1.3, tint = [1, 1, 1],
} = {}) {
  return Array.from({ length: count }, (_, i) => {
    const side = (i % 2 ? 1 : -1) * Math.ceil(i / 2), r = radius + side * spacing;
    const a = wrap((time * speed - Math.abs(side) * spacing) / radius);
    const wings = Math.max(0.1, Math.abs(1 + 1.8 * Math.sin(time * beat * Math.PI * 2 + i)));
    return {
      id: id + '/' + i, model, yaw: a, scale: [scale, scale, wings], tint: [...tint],
      at: [at[0] + Math.cos(a) * r, at[1] + Math.sin(a) * r, at[2] + Math.sin(time * 0.6 + i)],
    };
  });
}
