// Offline comparison only. See buildings-pl/survey/README.md for the two
// independent inputs. No addresses, source IDs or geometry enter the report.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { initialize, buildingSite, compileBuildings, readBuildingProgram } from '../../sdk/index.js';
import { mapBuildingEvidence, wgs84ToEpsg2180 } from '../../osm/index.js';
import { manifest, source } from '../../buildings-pl/index.js';

const root = process.argv[2];
assert(root, 'Expected a directory of local GUGiK and OSM responses');
const read = file => readFileSync(join(root, file), 'utf8');
const sha = text => createHash('sha256').update(text).digest('hex');
const areas = JSON.parse(readFileSync(new URL('../../buildings-pl/survey/yard-areas.json', import.meta.url)));
const text = read('ways.json');
const { osm3s, elements: ways, remark } = JSON.parse(text);
assert(osm3s.timestamp_osm_base && !remark && Array.isArray(ways), 'Incomplete OSM response');
const project = ({ lon, lat }) => wgs84ToEpsg2180(lon, lat);

// This reader is deliberately limited to the combined WFS 2.0 GML 3.2
// response, one closed polygon per feature and lat,lon coordinate pairs.
function register(gml) {
  const count = Number(/numberMatched="(\d+)"/.exec(gml)?.[1]);
  assert(gml.includes('srsName="urn:ogc:def:crs:EPSG::4326"'));
  const time = /timeStamp="([^"]+)"/.exec(gml)[1];
  const digest = sha(gml), source = 'EGiB/' + time + '/' + digest;
  const buildings = [], parcels = [];
  let total = 0, degenerate = 0, multipart = 0;
  for (const [, layer, f] of gml.matchAll(/<ms:(dzialki|budynki)\b[^>]*>([\s\S]*?)<\/ms:\1>/g)) {
    ++total;
    // This survey compares single footprints. A second exterior must
    // never become a courtyard of the first one.
    const polygons = f.match(/<gml:Polygon\b/g)?.length;
    assert(polygons);
    if (polygons !== 1) { ++multipart; continue; }
    const [outer, ...holes] = Array.from(f.matchAll(/<gml:posList[^>]*>([^<]*)<\/gml:posList>/g), m => {
      const pairs = m[1].trim().split(/\s+/).map(Number);
      assert(pairs.length >= 8 && pairs.length % 2 === 0 && pairs.every(Number.isFinite));
      assert.deepEqual(pairs.slice(0, 2), pairs.slice(-2));
      return Array.from({ length: pairs.length / 2 - 1 }, (_, i) => wgs84ToEpsg2180(pairs[2 * i + 1], pairs[2 * i]));
    });
    assert(outer);
    // Reject zero-area geometry before forming either labels or predictions.
    // The WFS response rounds coordinates to six places before projection.
    if ([outer, ...holes].some(ring => {
      const points = ring.map(p => p.map(n => Math.round(n * 100)));
      const [u, v] = points[0];
      return !points.reduce((sum, [x, y], i) => sum + (points.at(i - 1)[0] - u) * (y - v) -
        (points.at(i - 1)[1] - v) * (x - u), 0);
    })) { ++degenerate; continue; }
    const key = sha(JSON.stringify([outer, holes]));
    if (layer === 'dzialki') { parcels.push({ key, outer, holes }); continue; }
    const kind = /<ms:RODZAJ>([^<]*)</.exec(f)?.[1];
    const use = ['m', 'mieszkalny'].includes(kind) ? 1 :
      ['g', 'produkcyjnyUslugowyIGospodarczy'].includes(kind) ? 3 : undefined;
    if (use) buildings.push({ key, outer, holes, evidence: mapBuildingEvidence({}, { use, source }) });
  }
  assert.equal(total, count, 'Truncated WFS response');
  return { time, digest, parcels, buildings, degenerate, multipart };
}

function contains(ring, [x, y]) {
  let inside = false;
  for (let i = 0; i < ring.length; i++) {
    const [a, b] = ring.at(i - 1), [u, v] = ring[i];
    if (b > y !== v > y && x < a + (u - a) * (y - b) / (v - b)) inside = !inside;
  }
  return inside;
}

function labels(buildings, yards) {
  const members = new Map(yards.map(y => [y, { homes: [], auxiliaries: [] }]));
  for (const { key, outer, evidence } of buildings) {
    const center = [0, 1].map(i => {
      const values = outer.map(p => p[i]);
      return (Math.min(...values) + Math.max(...values)) / 2;
    });
    const within = yards.filter(y => contains(y, center));
    if (within.length !== 1) continue;
    const { homes, auxiliaries } = members.get(within[0]);
    (evidence.attributes.registerUse === 1 ? homes : auxiliaries).push(key);
  }
  return [...members.values()].filter(m => m.homes.length === 1 && m.auxiliaries.length);
}

async function evaluate(name, [s, w, n, e], program) {
  const { time, digest, buildings, parcels, degenerate, multipart } = register(read(name + '.gml'));
  const local = p => p.lat >= s && p.lat <= n && p.lon >= w && p.lon <= e;
  const streets = ways.filter(a => a.tags.highway && a.geometry.some(local)).map(a => ({ line: a.geometry.map(project) }));
  const mapped = ways.filter(a => a.tags.landuse === 'farmyard' && a.nodes[0] === a.nodes.at(-1) && a.geometry.every(local));
  const truth = labels(buildings, mapped.map(y => y.geometry.map(project)));
  const expected = truth.flatMap(({ homes, auxiliaries }) => auxiliaries.map(key => [key, homes[0]]));
  async function score(plots) {
    const result = { correct: 0, wrong: 0, missing: 0 };
    if (!expected.length) return result;
    const site = buildingSite({ buildings, streets }, { release: digest, frame: 'EPSG:2180', registerStatus: 'ready',
      parcels: plots, parcelToleranceCm: 15 });
    const { plans } = await compileBuildings(site, program, 8723);
    const owners = new Map(plans.map(p => [p.key, p.groups.yard]));
    for (const [key, home] of expected) {
      const yard = owners.get(key);
      if (!yard) result.missing++;
      else if (yard === owners.get(home)) result.correct++;
      else result.wrong++;
    }
    return result;
  }
  return { name, time, digest, degenerate, multipart, buildings: buildings.length, parcels: parcels.length, mapped: mapped.length,
    yards: truth.length, pairs: expected.length, baseline: await score([]), plots: await score(parcels) };
}

await initialize(readFileSync(new URL('../../sdk/wasm/map3d_engine_bg.wasm', import.meta.url)));
const rules = manifest('rural');
const program = await readBuildingProgram(rules, [source()]);
const samples = [];
try {
  for (const [name, box] of Object.entries(areas)) samples.push(await evaluate(name, box, program));
} finally { program.dispose(); }
const yardRule = JSON.parse(rules.rules).groups.find(rule => rule.id === 'yard');
console.log(JSON.stringify({ osm: { time: osm3s.timestamp_osm_base, digest: sha(text) },
  yardRule: sha(JSON.stringify(yardRule)), samples }, null, 2));
