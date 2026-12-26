// Arithmetic that gives the same bits on every machine: only sums, products, quotients and square roots.
export const TAU = 6.283185307179586;

/** Sine of a turn, where 1 is a full circle. */
export function sin(turn) {
  let t = turn - Math.floor(turn);
  const sign = t >= 0.5 ? -1 : 1;
  if (t >= 0.5) t -= 0.5;
  if (t > 0.25) t = 0.5 - t;
  const x = t * TAU, s = x * x;
  let term = x, sum = x;
  for (let k = 1; k < 10; k++) { term *= -s / ((2 * k) * (2 * k + 1)); sum += term; }
  return sign * sum;
}
export const cos = turn => sin(turn + 0.25);

/** Angle of a direction in radians. */
export function angle(y, x) {
  if (x === 0 && y === 0) return 0;
  const a = Math.abs(y), b = Math.abs(x);
  let t = Math.min(a, b) / Math.max(a, b), halves = 1;
  // Halve the angle until the series is short.
  for (let i = 0; i < 4; i++) { t = t / (1 + Math.sqrt(1 + t * t)); halves *= 2; }
  let term = t, sum = t;
  for (let k = 1; k < 9; k++) { term *= -t * t; sum += term / (2 * k + 1); }
  let r = sum * halves;
  if (a > b) r = TAU / 4 - r;
  if (x < 0) r = TAU / 2 - r;
  return y < 0 ? -r : r;
}

/** Numbers from 0 to 1 that follow from a seed. */
export function random(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t = (t + Math.imul(t ^ (t >>> 7), t | 61)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
/** One such number for a place and a seed. */
export function hash(x, y, seed) {
  let h = Math.imul(x | 0, 0x8da6b343) ^ Math.imul(y | 0, 0xd8163841) ^ seed;
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
  h = Math.imul(h ^ (h >>> 12), 0x297a2d39);
  return ((h ^ (h >>> 15)) >>> 0) / 4294967296;
}

export const mix = (a, b, t) => a + (b - a) * t;
export const clamp = (v, low, high) => Math.min(high, Math.max(low, v));
export const add = (a, b, k = 1) => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];
export const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const long = a => Math.sqrt(dot(a, a));
export function unit(a, or = [0, 0, 1]) { const l = long(a); return l > 1e-9 ? [a[0] / l, a[1] / l, a[2] / l] : or; }
/** A piecewise straight curve through points [x, y] in order of x. */
export function curve(points, x) {
  let i = 1;
  while (i < points.length - 1 && x > points[i][0]) i++;
  const [a, b] = [points[i - 1], points[i]];
  return mix(a[1], b[1], clamp((x - a[0]) / (b[0] - a[0]), 0, 1));
}
