import { packSource } from '@map3d/engine';

function grit(x, y, scale = 1) {
  let n = Math.imul(Math.floor(x / scale), 73856093) ^ Math.imul(Math.floor(y / scale), 19349663);
  n = Math.imul(n ^ (n >>> 16), 0x7feb352d);
  return ((n ^ (n >>> 15)) >>> 0) / 4294967296;
}

function asphalt(x, y) {
  const edge = Math.max(Math.abs(x - 191 + (y - 128) * 0.05) / 28, Math.abs(y - 128) / 49);
  const border = edge + 0.07 * grit(x, y, 4) + 0.05 * grit(x, y);
  const stone = border > 0.95 ? 70 : 102 + 90 * grit(x, y);
  return [stone + 5, stone, stone - 8, border < 1.04 ? 255 : 0];
}

function plaster(x, y) {
  const edge = Math.hypot((x - 128) / 92, (y - 178) / 46);
  const erosion = edge + 0.24 * grit(x, y, 13) + 0.16 * grit(x, y, 4) + 0.1 * grit(x, y);
  const row = Math.floor(y / 8);
  const joint = y % 8 === 0 || (x + 24 * (row % 2)) % 48 < 2;
  const clay = 114 + 65 * grit(x, y) + 28 * grit(x, y, 8);
  const alpha = Math.round(255 * Math.min(1, Math.max(0, (1.17 - erosion) * 6)));
  return joint ? [144, 126, 109, alpha] : [clay, clay * 0.52, clay * 0.34, alpha];
}

export async function makeRepairs() {
  const atlas = new Map(), atlasV1 = {};
  for (const [material, pixel] of [['repair', asphalt], ['wornWall', plaster]]) {
    const bytes = new Uint8Array(256 * 256 * 4);
    for (let y = 0; y < 256; y++) for (let x = 0; x < 256; x++) bytes.set(pixel(x, y), 4 * (y * 256 + x));
    const hash = await crypto.subtle.digest('SHA-256', bytes);
    const sha256 = Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, '0')).join('');
    atlas.set(sha256, bytes);
    atlasV1[material] = { sha256 };
  }
  const source = await packSource(JSON.stringify({
    format: 1, id: 'repairs', version: '1', models: {}, atlasV1,
    materials: {
      repair: { color: [0.31, 0.34, 0.4], roughness: 0.78, metallic: 0 },
      wornWall: { color: [0.67, 0.68, 0.67], roughness: 0.78, metallic: 0 },
    },
    finishes: { repair: 'asphalt', wornWall: 'plaster' },
    weather: { wet: ['repair', 'wornWall'], snow: ['repair'] },
  }));
  return { source, atlas };
}
