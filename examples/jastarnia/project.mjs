/** Convert extract.py output into a portable, attributed local survey. */
import { createInterface } from 'node:readline';
import { latLonToMeters } from '../../osm/index.js';

const origin = { lat: 54.7, lon: 18.68 };
const input = createInterface({ input: process.stdin });
const credit = '© OpenStreetMap contributors, ODbL 1.0, https://www.openstreetmap.org/copyright';
const ways = [], nodes = [];

function encode(line) {
  let x = 0, y = 0;
  const deltas = [];
  for (const [lat, lon] of line) {
    const [east, north] = latLonToMeters(lat, lon, origin).map(m => Math.round(m * 10));
    if (deltas.length && x === east && y === north) continue;
    deltas.push(east - x, north - y);
    x = east; y = north;
  }
  return deltas;
}

let timestamp;
for await (const row of input) {
  if (!timestamp) { timestamp = JSON.parse(row); continue; }
  const [id, tags, line, holes] = JSON.parse(row);
  const deltas = encode(line);
  if (String(id).startsWith('n')) nodes.push([id, tags, deltas]);
  else if (deltas.length >= 4) ways.push(JSON.stringify([id, tags, deltas, ...holes.map(encode)]));
}
if (!ways.length) throw new Error('Empty OpenStreetMap extract');
console.log(JSON.stringify({ credit, timestamp, origin, nodes }).slice(0, -1) + ',"ways":[\n' + ways.join(',\n') + '\n]}');
