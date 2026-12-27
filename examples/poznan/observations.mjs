// Restore only unambiguous single-ring ways in the old local export.
// The same conversion, decimetre rounding and minimum step as convert.mjs
// are essential. An ID alone does not establish that a footprint still fits.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { mapBuildingEvidence, wgs84ToEpsg2180 } from '../../osm/index.js';

const sha = value => createHash('sha256').update(value).digest('hex');
const round = value => Math.round(value * 10) / 10;
const near = ([x, y], [u, v]) => Math.hypot(x - u, y - v) < 0.25;

function matches(outer, geometry, origin) {
  if (geometry.length < 4 || !geometry[0] || !geometry.at(-1) ||
      geometry[0].lon !== geometry.at(-1).lon || geometry[0].lat !== geometry.at(-1).lat) return false;
  const ring = [];
  for (const p of geometry) {
    if (!p) return false;
    const [x, y] = wgs84ToEpsg2180(p.lon, p.lat);
    const point = [round(x - origin[0]), round(y - origin[1])];
    if (!ring.length || !near(ring.at(-1), point)) ring.push(point);
  }
  if (ring.length > 1 && near(ring[0], ring.at(-1))) ring.pop();
  if (ring.length !== outer.length) return false;
  const n = ring.length;
  const same = (i, [x, y]) => ring[i][0] === x && ring[i][1] === y;
  const start = ring.findIndex((_, i) => same(i, outer[0]));
  return start !== -1 && [1, -1].some(sign =>
    outer.every((p, i) => same((start + n + sign * i) % n, p)));
}

export function observations(data, text) {
  const { osm3s, remark, elements } = JSON.parse(text);
  if (!osm3s?.timestamp_osm_base || remark || !Array.isArray(elements)) throw Error('Incomplete Overpass response');
  const ways = new Map();
  for (const e of elements) {
    if (e.type !== 'way' || !e.tags?.building) continue;
    if (ways.has('w' + e.id)) throw Error('Duplicate way ' + e.id);
    ways.set('w' + e.id, e);
  }
  const origin = wgs84ToEpsg2180(data.lon, data.lat), facts = {};
  for (const { key, outer, holes } of data.buildings) {
    const way = ways.get(key);
    if (!way?.geometry?.length || holes?.length || !matches(outer, way.geometry, origin)) continue;
    facts[key] = mapBuildingEvidence(way.tags);
  }
  return {
    credit: '© OpenStreetMap contributors, ODbL 1.0, https://www.openstreetmap.org/copyright',
    timestamp: osm3s.timestamp_osm_base, sourceSha256: sha(text),
    buildingsSha256: sha(JSON.stringify([data.lon, data.lat, data.buildings])), facts,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , path, output] = process.argv;
  if (!path || !output) throw Error('Expected an Overpass JSON input and an output path');
  const data = JSON.parse(readFileSync(new URL('./poznan.json', import.meta.url)));
  const { facts, ...meta } = observations(data, readFileSync(path, 'utf8'));
  const rows = Object.entries(facts).map(([k, v]) => '    ' + JSON.stringify(k) + ': ' + JSON.stringify(v));
  writeFileSync(output, JSON.stringify(meta, null, 2).slice(0, -2) + ',\n  "facts": {\n' + rows.join(',\n') + '\n  }\n}\n');
  console.log(Object.keys(facts).length, 'matched single-ring ways for', meta.timestamp);
}
