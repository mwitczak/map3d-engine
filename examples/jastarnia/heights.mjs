/** Rebuild the local height field from the four public GUGiK ASCII grids.
 * node heights.mjs <directory containing the grids> > data/heights.json
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { metersToLatLon, parseAsciiGrid, sampleBilinear, sampleNearest, toGrid } from '../../osm/index.js';

const directory = process.argv[2];
if (!directory) throw new Error('Supply the directory containing the NMT and NMPT grids');
const base = 'https://opendata.geoportal.gov.pl/NumDaneWys';
const sources = [
  'NMT/76564/76564_1230657_N-34-38-C-d-3-2.asc',
  'NMT/76564/76564_1230659_N-34-38-C-d-4-1.asc',
  'NMPT/76562/76562_1230658_N-34-38-C-d-3-2.asc',
  'NMPT/76562/76562_1230660_N-34-38-C-d-4-1.asc',
];
const meta = {
  credit: 'GUGiK, NMT and NMPT LiDAR, 1 m grids', date: '2022-04-20',
  crs: 'EPSG:2180', vertical: 'PL-EVRF2007-NH', sources: sources.map(name => base + '/' + name),
  origin: { lat: 54.7, lon: 18.68 }, axis: [3, -2], start: [-2050, -980], cell: 5, columns: 991, rows: 293,
  encoding: 'Rows from the start along the right-handed perpendicular. Each row gives the first column and base64 triples. ' +
    'Ground in decimetres plus 32768 as uint16 LE (0 missing), then p80 surface above ground in half metres as uint8 (255 missing).',
};
const grids = sources.map(name => parseAsciiGrid(readFileSync(join(directory, name.split('/').at(-1)), 'utf8')));
const sheets = [0, 1].map(i => {
  const bare = grids[i], surface = grids[i + 2];
  if (bare.cell !== 1 || ['columns', 'rows', 'cell', 'west', 'south'].some(k => bare[k] !== surface[k]))
    throw new Error('Expected aligned NMT and NMPT sheets at 1 m resolution');
  return { bare, surface };
});

// Use matched cells even across the join between sheets. A single high
// return on a branch or wire should not set the height of the whole block.
const heights = new Float32Array(25);
function aboveGround(east, north) {
  let count = 0;
  for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
    for (const { bare, surface } of sheets) {
      const z = sampleNearest(bare, east + dx, north + dy);
      if (!Number.isFinite(z)) continue;
      const top = sampleNearest(surface, east + dx, north + dy);
      if (!Number.isFinite(top)) continue;
      heights[count++] = Math.max(0, top - z);
      break;
    }
  }
  if (!count) return 255;
  const p80 = heights.subarray(0, count).sort()[Math.ceil(count * 0.8) - 1];
  const code = Math.round(p80 * 2);
  if (code >= 255) throw new Error('Surface height exceeds the sample range');
  return code;
}

const [a, b] = meta.axis, length = Math.hypot(a, b), lines = [];
for (let j = 0; j < meta.rows; j++) {
  const t = meta.start[1] + j * meta.cell, line = Buffer.alloc(3 * meta.columns);
  let first = meta.columns, end = 0;
  for (let i = 0; i < meta.columns; i++) {
    const s = meta.start[0] + i * meta.cell;
    const { lon, lat } = metersToLatLon((s * a - t * b) / length, (s * b + t * a) / length, meta.origin);
    const [east, north] = toGrid(lon, lat);
    let z = NaN;
    for (const { bare } of sheets) {
      z = sampleBilinear(bare, east, north);
      if (Number.isFinite(z)) break;
    }
    if (!Number.isFinite(z)) continue;
    first = Math.min(first, i);
    end = i + 1;
    const code = Math.round(z * 10) + 32768;
    if (code < 1 || code > 65535) throw new Error('Terrain height exceeds the sample range');
    line.writeUInt16LE(code, 3 * i);
    line[3 * i + 2] = aboveGround(east, north);
  }
  lines.push(JSON.stringify([first, line.toString('base64', 3 * first, 3 * end)]));
}
console.log(JSON.stringify(meta).slice(0, -1) + ',"lines":[\n' + lines.join(',\n') + '\n]}');
