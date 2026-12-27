import { coast, place } from './peninsula.js';

// Speed is representative of each Beaufort interval. Wave height and peak
// period describe one possible wind sea with limited fetch, in m and s.
// The Beaufort number alone cannot determine either of them.
const wind = [0, 0.9, 2.4, 4.4, 6.7, 9.8, 12.3, 15.5, 18.9, 22.6, 26.4, 30.5, 35];
const height = [0, 0.034, 0.14, 0.38, 0.91, 1.72, 2.55, 3.55, 4.48, 5.67, 6.75, 7.84, 9.1];
const period = [1, 1.07, 1.75, 2.84, 4.06, 5.24, 6.15, 7.06, 7.86, 8.67, 9.42, 10.1, 10.8];

export function seaState(bft, fine = false) {
  const state = (speed, significantHeight, peakPeriod, from) => ({
    windEN: [-speed * Math.sin(from), -speed * Math.cos(from)], significantHeight, peakPeriod,
  });
  const breeze = wind[bft];
  const lee = 0.22 + 0.15 * Math.max(0, bft - 5) / 7;
  return {
    planetRadius: 6371000, fine, color: [0.009, 0.036, 0.047], attenuation: [0.57, 0.31, 0.39],
    open: state(breeze, height[bft], period[bft], Math.PI / 4),
    sheltered: state(breeze * lee, height[bft] * (0.056 + Math.max(0, bft - 5) * 0.008),
      Math.max(0.65, 0.31 * period[bft]), Math.PI / 6),
  };
}

const bell = x => Math.exp(-x * x);
const saturate = x => Math.max(0, Math.min(1, x));

/** Modelled bathymetry. Tie zero depth to the mapped waterline on each
 * cross section. Rows follow the sea normal. Depth and exposure vary
 * independently so a dredged basin is still sheltered. */
export function shelf() {
  const step = 6, columns = 1001, rows = 401;
  const depth = new Array(columns * rows), exposure = new Array(depth.length);
  for (let col = 0; col < columns; col++) {
    const s = -3000 + step * col;
    const { bay, baltic } = coast(s);
    const centre = 0.5 * (bay + baltic);
    const basin = saturate((220 - Math.abs(s - 67)) / 64);
    const shoal = 51 + 7 * Math.sin(s / 45) + 6 * Math.sin(s / 18);
    const outer = 118 + 25 * Math.sin(s / 112) + 7 * Math.sin(s / 39);
    const spit = 132 + 38 * Math.sin(s / 171) + 16 * Math.sin(s / 53);
    for (let row = 0; row < rows; row++) {
      const t = -1440 + step * row;
      const i = row * columns + col;
      const d = t >= centre ? t - baltic : bay - t;
      let z;
      if (t >= centre) {
        z = d * 0.045;
        if (d > 0) z *= 1 - 0.39 * bell((d - shoal) / 16) - 0.44 * bell((d - outer) / 34);
      } else {
        z = d * 0.018;
        if (d > 0) z *= 1 - 0.67 * bell((d - spit) / 50) - 0.37 * bell((d - 2.2 * spit) / 80);
        z = Math.max(z, -5 + basin * saturate((-t - 365) / 65) * 8.4);
      }
      depth[i] = Math.round(Math.max(-5, z) * 100) / 100;
      // The boundary between the two independent fields runs under land.
      const u = saturate(0.5 + (t - centre) / 144);
      exposure[i] = Math.round(1000 * u * u * (3 - 2 * u)) / 1000;
    }
  }
  return { origin: place(-3000, -1440), columnStep: place(step, 0), columns, rows, depth, exposure };
}
