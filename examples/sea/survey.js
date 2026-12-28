import { clamp, step } from '@map3d/kit';
import { heightRows } from './height-rows.js';

/** Returns null if the survey is unavailable. Invalid JSON raises a syntax error. */
export const survey = await import('./data/heights.json', { with: { type: 'json' } }).then(m => m.default, error => {
  if (error instanceof SyntaxError) throw error;
  return null;
});

const { columns, rows, cell, axis, start } = survey ?? { columns: 0, rows: 0, cell: 1, axis: [1, 0], start: [0, 0] };
const [a, b] = axis, length = Math.hypot(a, b);
const { ground, tops } = heightRows(columns, rows, survey?.lines ?? []);
const margin = new Uint8Array(ground.length);

const fade = 60 / cell;
for (let k = 0; k < ground.length; k++) {
  if (!ground[k]) continue;
  margin[k] = Math.min(fade, k % columns && ground[k - 1] ? margin[k - 1] + 1 : 0,
    ground[k - columns] ? margin[k - columns] + 1 : 0);
}
for (let k = ground.length - 1; k >= 0; k--) {
  if (!ground[k]) continue;
  margin[k] = Math.min(margin[k], (k + 1) % columns && ground[k + 1] ? margin[k + 1] + 1 : 0,
    ground[k + columns] ? margin[k + columns] + 1 : 0);
}

function sample(values, x, y) {
  if (!survey) return NaN;
  const u = ((x * a + y * b) / length - start[0]) / cell;
  const v = ((y * a - x * b) / length - start[1]) / cell;
  if (!(u >= -1e-9 && v >= -1e-9 && u <= columns - 1 + 1e-9 && v <= rows - 1 + 1e-9)) return NaN;
  const closest = Math.round(v) * columns + Math.round(u);
  if (!ground[closest]) return NaN;
  if (values === tops) return tops[closest] === 255 ? NaN : tops[closest];

  const i = clamp(Math.floor(u), 0, columns - 2), j = clamp(Math.floor(v), 0, rows - 2);
  const k = j * columns + i, fx = clamp(u - i), fy = clamp(v - j);
  if (!ground[k] || !ground[k + 1] || !ground[k + columns] || !ground[k + columns + 1])
    return values === margin ? 0 : values[closest];
  return (1 - fy) * ((1 - fx) * values[k] + fx * values[k + 1]) +
    fy * ((1 - fx) * values[k + columns] + fx * values[k + columns + 1]);
}

/** Bilinear ground elevation in metres in PL-EVRF2007-NH, NaN outside the survey. */
export function terrain(x, y) {
  return (sample(ground, x, y) - 32768) / 10;
}

export function terrainWeight(x, y) {
  const weight = sample(margin, x, y) / fade;
  return Number.isFinite(weight) ? step(0, 1, weight) : 0;
}

/** Returns the local 80th percentile of cover height above ground or NaN outside the survey. */
export function canopy(x, y) {
  return sample(tops, x, y) / 2;
}
