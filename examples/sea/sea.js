import { BEAUFORT_MPS, clamp, oceanState } from '@map3d/kit';
import { coast, place, seam } from './peninsula.js';

export function seaState(bft, fine = false) {
  return {
    planetRadius: 6371000, fine, color: [0.009, 0.036, 0.047], attenuation: [0.57, 0.31, 0.39],
    ...oceanState({ kind: 'sea', speedMps: BEAUFORT_MPS[bft], fromRadians: Math.PI / 4, shelteredFromRadians: Math.PI / 6 }),
  };
}

const bell = x => Math.exp(-x * x);

/** Zero depth follows the mapped waterline. Rows run offshore. Exposure is independent of depth. */
export function shelf(compact = false) {
  const step = compact ? 32 : 16, columns = compact ? 1025 : 2048, rows = compact ? 225 : 449, firstRow = -5728;
  const depth = new Array(columns * rows), exposure = new Array(depth.length);
  for (let col = 0; col < columns; col++) {
    const s = seam + step * col;
    const { bay, baltic } = coast(s);
    const centre = 0.5 * (bay + baltic);
    const basin = clamp((220 - Math.abs(s - 67)) / 64);
    const shoal = 51 + 7 * Math.sin(s / 45) + 6 * Math.sin(s / 18);
    const outer = 118 + 25 * Math.sin(s / 112) + 7 * Math.sin(s / 39);
    const spit = 132 + 38 * Math.sin(s / 171) + 16 * Math.sin(s / 53);
    for (let row = 0; row < rows; row++) {
      const t = firstRow + step * row;
      const i = row * columns + col;
      const d = t >= centre ? t - baltic : bay - t;
      let z;
      if (t >= centre) {
        z = d * 0.045;
        if (d > 0) z *= 1 - 0.39 * bell((d - shoal) / 16) - 0.44 * bell((d - outer) / 34);
      } else {
        z = d * 0.018;
        if (d > 0) z *= 1 - 0.67 * bell((d - spit) / 50) - 0.37 * bell((d - 2.2 * spit) / 80);
        z = Math.max(z, -5 + basin * clamp((-t - 365) / 65) * 8.4);
      }
      depth[i] = Math.round(Math.max(-5, z) * 100) / 100;
      const u = clamp(0.5 + (t - centre) / 144);
      exposure[i] = Math.round(1000 * u * u * (3 - 2 * u)) / 1000;
    }
  }
  return { origin: place(seam, firstRow), columnStep: place(step, 0), columns, rows, depth, exposure };
}
