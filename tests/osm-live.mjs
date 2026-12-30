import assert from 'node:assert/strict';
import test from 'node:test';
import { source } from '../buildings-pl/index.js';
import { manifest } from '../roads-pl/index.js';
import * as city from '../city/index.js';
import * as kit from '../kit/index.js';
import * as osm from '../osm/index.js';
import { readDistrict } from '../examples/osm-live/district.js';
import { terrainPose, visibleHit } from '../examples/osm-live/ground.js';
import { windowLighting } from '../examples/osm-live/lighting.js';
import { checkBudget, limits, phoneLimits } from '../examples/osm-live/stream.js';
import { coordinates, readView, viewHash } from '../examples/osm-live/location.js';
import { age, download, fresh, geocoder, OVERPASS, retryDelay, TileQueue, TTL } from '../examples/osm-live/requests.js';
import { deckProfile, surfaces } from '../examples/osm-live/surfaces.js';
import { anchor, height, MARGIN, mergeElements, owns, padded, projectionAt, queryFor, runsIn, SIZE, tileAt, tilesAround } from '../examples/osm-live/tiles.js';

const origin = { lat: 52.4128, lon: 16.9037 };
const projection = osm.createProjection(origin);
const west = tileAt([0, 0]), east = tileAt([SIZE, 0]);

test('live window lighting preserves daytime glass and targets the old median warm room', () => {
  const regional = JSON.parse(source().text);
  const lamp = { trigger: 'downlight', reach: 28, radiance: [6.4, 1.95, 0.32] };
  const glass = { trigger: 'night', reach: 0, radiance: [3.2, 1.75, 0.65] };
  const local = {
    materials: { litGlass: {}, lamp: {}, signal: {} }, finishes: { litGlass: 'window' },
    lighting: { emitters: { litGlass: glass, lamp, signal: { ...glass } } },
  };
  const windows = windowLighting(local, regional);
  const { emitters } = windows.lighting;
  assert.deepEqual(Object.keys(emitters).sort(), ['bp.archWarm', 'bp.warm', 'litGlass']);
  for (const [id, emitter] of Object.entries(emitters)) {
    const original = id === 'litGlass' ? local : regional;
    assert.deepEqual(windows.materials[id], original.materials[id]);
    assert.equal(windows.finishes[id], original.finishes[id]);
    assert.equal(emitter.trigger, 'night');
    assert.equal(emitter.reach, 0);
    assert.ok(emitter.radiance.every(v => v > 0 && v <= 8));
  }
  const [r, g, b] = emitters['bp.warm'].radiance;
  const power = (0.2126 * r + 0.7152 * g + 0.0722 * b) * (0.018 + 0.54 * 0.5 ** 3);
  assert.ok(Math.abs(power - 0.48 * 1.12 * (0.5 + 2.1 * 0.5 ** 2)) < 0.03);
  assert.deepEqual(emitters['bp.archWarm'].radiance, [r, g, b]);
  assert.deepEqual(regional.lighting.emitters['bp.warm'].radiance, [0.48, 0.32, 0.16]);
  assert.deepEqual(glass.radiance, [3.2, 1.75, 0.65]);
});

test('one owner on edges and corners, including negative grid coordinates', () => {
  assert.deepEqual(west.bounds, [[-200, -200], [200, 200]]);
  const reach = SIZE / 2 + MARGIN;
  assert.deepEqual(padded(west.bounds), [[-reach, -reach], [reach, reach]]);
  assert.equal(tileAt([-200.01, -200]).id, '-1,0');
  assert.equal(tileAt([-200, -200]).id, west.id);
  assert.equal(tileAt([200, -200]).id, east.id);
  for (const point of [[0, 0], [200, -200], [-600, 0], [19, 17], [-1200, 1400]]) {
    const window = tilesAround(point, 1000);
    assert.ok(window.length <= 4);
    assert.deepEqual(window.filter(t => owns(t.bounds, point)).map(t => t.id), [tileAt(point).id]);
  }
  assert.deepEqual(tilesAround([0, 0], 195).map(t => t.id), [west.id]);
  assert.equal(tilesAround([199, 201], 30).length, 4);
  assert.equal(tilesAround([205, 0], 130)[0].id, east.id);
});

test('one bounded Overpass query asks for complete geometry across the date line', () => {
  const projection = projectionAt({ lat: -17, lon: 179.999 }, osm.createProjection);
  const query = queryFor(west, projection);
  assert.match(query, /out geom;/);
  assert.match(query, /traffic_sign.*forward\|backward.*\(area\.region\)/);
  assert.match(query, /stop\|give_way\|bus_stop.*\(area\.region\)/);
  assert.doesNotMatch(osm.queryFor(west, projection), /traffic_sign\(|give_way|bus_stop/);
  assert.match(query, /is_in\(-17\.0000000,179\.9990000\)/);
  const [s, w, n, e] = query.match(/\(([-\d.,]+)\);/)[1].split(',').map(Number);
  assert.ok(w > 179 && e < -179 && s < -17 && n > -17);
  for (const [i, p] of [[0, { lat: s, lon: w }], [1, { lat: n, lon: e }]]) {
    const expected = padded(west.bounds)[i];
    projection.toMeters(p).forEach((m, j) => assert.ok(Math.abs(m - expected[j]) < 0.1));
  }
});

test('polar tiles cover the closest edge and the pole on both sides of the date line', () => {
  for (const lat of [89.997, 90, -89.997, -90]) {
    const origin = coordinates(lat + ',179.999');
    const projection = projectionAt(origin, osm.createProjection);
    for (const tile of [west, east, tileAt([0, Math.sign(lat) * 400])]) {
      const query = queryFor(tile, projection);
      assert.doesNotMatch(query, /NaN|Infinity/);
      const [s, w, n, e] = query.match(/\(([-\d.,]+)\);/)[1].split(',').map(Number);
      assert.ok(s >= -90 && s < n && n <= 90 && n - s < 0.01);
      const [[x, y], [u, v]] = padded(tile.bounds);
      if (x <= 0 && u >= 0 && y <= projection.poleY && v >= projection.poleY) {
        assert.deepEqual([w, e], [-180, 180]);
        assert.equal(lat > 0 ? n : s, Math.sign(lat) * 90);
      }
      for (const a of [x, x + 300, u]) for (const b of [y, y + 300, v]) {
        const point = projection.toLatLon([a, b]);
        assert.ok(s - 1e-7 <= point.lat && point.lat <= n + 1e-7);
        const rightOfWest = point.lon >= w - 1e-7, leftOfEast = point.lon <= e + 1e-7;
        assert.ok(w > e ? rightOfWest || leftOfEast : rightOfWest && leftOfEast);
        const [p, q] = projection.toMeters(point);
        assert.ok(Math.hypot(p - a, q - b) < 0.001);
      }
    }
  }
});

test('newest source wins by type and id, with a stable tie break', () => {
  const a = { id: '0,0', stamp: 10, data: { elements: [
    { type: 'way', id: 8, version: 1 }, { type: 'node', id: 8 }, { type: 'area', id: 1 },
  ] } };
  const b = { id: '-1,0', stamp: 11, data: { elements: [{ type: 'way', id: 8, version: 2 }] } };
  const merged = mergeElements([b, a]);
  assert.deepEqual([...merged.keys()], ['node/8', 'way/8']);
  assert.equal(merged.get('way/8').version, 2);
  assert.deepEqual([...merged], [...mergeElements([a, b])]);
  a.stamp = b.stamp;
  assert.deepEqual([...mergeElements([b, a])], [...mergeElements([a, b])]);
});

test('retain original segments and give a re-entering track two different keys', () => {
  const line = [[-500, 60], [500, 60], [500, 80], [-500, 80]];
  const tracks = runsIn([{ key: 'w1', line }], west.bounds);
  assert.deepEqual(tracks.map(t => t.line), [line.slice(0, 2), line.slice(2)]);
  assert.notEqual(tracks[0].key, tracks[1].key);
  assert.deepEqual(runsIn([{ key: 'w2', line: line.slice(1, 3) }], west.bounds), []);
});

const way = (id, tags, line) => ({ type: 'way', id, tags, geometry: line.map(projection.toLatLon) });
const box = (x, y, u, v) => [[x, y], [u, y], [u, v], [x, v], [x, y]];
const town = [
  way(1, { highway: 'secondary', lanes: '2', width: '8' }, [[90, 0], [320, 0]]),
  way(2, { highway: 'primary', tunnel: 'yes' }, [[80, 20], [310, 20]]),
  way(3, { railway: 'tram' }, [[60, 30], [350, 30]]),
  way(4, { natural: 'water' }, box(110, 40, 290, 65)),
  way(5, { barrier: 'fence' }, [[150, 85], [240, 85]]),
  way(6, { highway: 'footway' }, [[170, -60], [230, -60]]),
  way(7, { highway: 'residential', bridge: 'yes' }, [[160, -100], [240, -100]]),
  way(8, { building: 'house', name: 'Corner house' }, box(188, -40, 212, -25)),
  way(9, { 'building:part': 'yes', height: '6' }, box(188, -40, 200, -25)),
  way(10, { 'building:part': 'yes', height: '9' }, box(200, -40, 212, -25)),
  { type: 'node', id: 1, tags: { natural: 'tree' }, ...projection.toLatLon([200, 115]) },
  { type: 'node', id: 2, tags: { highway: 'street_lamp', location: 'underground' }, ...projection.toLatLon([200, 9]) },
];
const answer = (tile, elements) => ({ ...tile, saved: 100, blob: new Blob([JSON.stringify({ elements })]) });
test('street heads have one owner across a seam and a mapped post suppresses the whole way', async () => {
  const land = way(10, { landuse: 'residential' }, box(-180, -180, 580, 180));
  const road = way(11, { highway: 'residential' }, [[80, 0], [320, 0]]);
  const read = async extra => (await readDistrict({ osm, kit }, { origin,
    tiles: [answer(west, [road, land]), answer(east, [road, land, ...extra])] })).districts;
  const districts = await read([]);
  assert.deepEqual(districts.map(d => d.urbanShare), [1, 1]);
  const lamps = districts.flatMap(d => d.lamps);
  assert.equal(lamps.length, 5);
  assert.ok(lamps.every(({ at, material }) => at[2] === 6 && material === 'lampSodium'));
  for (const [i, d] of districts.entries())
    assert.ok(d.lamps.every(l => owns([west, east][i].bounds, l.at)));
  const mapped = await read([{ type: 'node', id: 12, tags: { highway: 'street_lamp' }, ...projection.toLatLon([215, 5]) }]);
  assert.equal(mapped.flatMap(d => d.lamps).length, 0);
  assert.equal(mapped[1].city.lamps.length, 1);
});

test('inferred street lighting requires built-up ground and respects exclusions', async () => {
  const road = (id, highway, lit, y) => way(id, { highway, lit }, [[-120, y], [120, y]]);
  const ways = [road(1, 'service', 'yes', 0), road(2, 'secondary', 'no', 35),
    road(3, 'track', 'yes', 70), road(4, 'footway', 'yes', 105), road(5, 'residential', 'yes', -70)];
  const read = async extra => (await readDistrict({ osm, kit }, { origin,
    tiles: [answer(west, [...ways, ...extra])] })).districts[0];
  const rural = await read([]);
  assert.equal(rural.lamps.length, 0);
  assert.equal(rural.urbanShare, 0);
  const town = await read([way(6, { landuse: 'residential' }, box(-180, -180, 180, 180)),
    way(7, { natural: 'wood' }, box(-150, -100, 150, -40))]);
  assert.equal(town.lamps.length, 5);
  assert.ok(town.lamps.every(l => Math.abs(l.at[1]) < 0.01));
});

test('London selects left-hand traffic in the district and its bridges', async () => {
  const origin = { lat: 51.5, lon: -0.1 };
  const projection = osm.createProjection(origin);
  const elements = [false, true].map((bridge, i) => ({
    type: 'way', id: i + 1, geometry: [[i * 50, 0], [i * 50 + 50, 0]].map(projection.toLatLon),
    tags: { highway: 'secondary', oneway: 'yes', cycleway: 'lane', ...(bridge && { bridge: 'yes' }) },
  }));
  const { districts: [district] } = await readDistrict({ osm, kit }, { origin, tiles: [answer(west, elements)] });
  assert.equal(district.city.drivingSide, 'left');
  assert.equal(district.bridges[0].city.drivingSide, 'left');
  assert.deepEqual(district.city.streets[0].bikes, { left: 1.5 });
});
const district = () => readDistrict({ osm, kit }, { origin, tiles: [
  answer(west, [...town, { type: 'area', id: 1 }]), answer(east, town.slice().reverse()),
] });

test('overlapping answers agree on parent, parts, point ownership and hidden tunnels', async () => {
  const { districts, stamp } = await district();
  assert.equal(stamp, 100);
  assert.deepEqual(districts.map(d => d.polish), [true, false]);
  assert.deepEqual(districts.map(d => d.trees.length), [0, 1]);
  for (const [i, { city, tags }] of districts.entries()) {
    assert.equal(city.buildings.length, 2);
    assert.equal(city.buildings.filter(b => owns([west, east][i].bounds, anchor(b))).length, i * 2);
    assert.deepEqual(city.buildings.map(b => b.evidence.parent), ['way/8', 'way/8']);
    assert.equal(tags['way/8'].name, 'Corner house');
    assert.equal(city.streets.length, 1);
    assert.equal(city.lamps.length, 0);
    assert.equal(city.tracks.length, 1);
  }
});

test('a village centre only changes the residential area containing it', async () => {
  const tiles = [answer(west, [
    { type: 'node', id: 11, tags: { place: 'village' }, ...projection.toLatLon([0, 0]) },
    way(12, { landuse: 'residential' }, box(-100, -90, 60, 110)),
    way(13, { landuse: 'residential' }, box(100, 110, 150, 152)),
    way(14, { place: 'square' }, box(-10, -5, 15, 5)),
    way(15, { highway: 'pedestrian', surface: 'sett' }, [[-40, 4], [70, 5]]),
    way(16, { highway: 'track', surface: 'dirt' }, [[-40, 15], [70, 16]]),
    way(17, { highway: 'track', surface: 'gravel' }, [[-40, 25], [70, 26]]),
  ])];
  const { districts: [district] } = await readDistrict({ osm, kit }, { origin, tiles });
  assert.deepEqual(district.city.areas.map(a => a.kind), ['homeLawn', 'urban', 'pavement']);
  assert.equal(district.paving.w15, 'setts');
  assert.equal(district.paving.w16, 'dirt');
  assert.equal(district.paving.w17, 'gravel');
});

const style = {
  land: { terrain: 'ground', cover: { water: 'water' } },
  streets: { road: 'road', sidewalk: 'path', kerb: 'stone', lane: 'paint', crossing: 'zebra', kerbWidth: 0.2,
    kerbHeight: 0.12, lineWidth: 0.16, dashLength: 3, dashGap: 4, crossingWidth: 4, stripeWidth: 0.5, stripeGap: 0.5, junctionClearance: 1 },
  rail: { ballast: 'bed', steel: 'rail', wire: 'wire', mast: 'mast', gauge: 1.435, railWidth: 0.07, railHeight: 0.15,
    wireWidth: 0.03, wireHeight: 5.5, mastOffset: 3, mastSpacing: 40, bedMargin: 0.6 },
  bridges: { slab: 'slab', parapet: 'parapet', thickness: 0.8, parapetHeight: 1 },
  furniture: { fence: 'fence', hedge: 'hedge', wall: 'wall' }, tree: 20,
};

test('only a Polish tile uses PL lane paint, combined crossings, mapped limits and named plates', async () => {
  const elements = [
    way(1, { highway: 'secondary', lanes: '2', width: '8', lit: 'no', name: 'Polna', maxspeed: '30' },
      [[-170, 0], [100, 0], [170, 0]]),
    way(2, { highway: 'residential', width: '6', lit: 'no', name: 'Łąkowa' }, [[100, 0], [100, 100]]),
    { type: 'node', id: 3, tags: { highway: 'crossing', foot: 'designated', bicycle: 'designated' }, ...projection.toLatLon([0, 0]) },
    { type: 'node', id: 4, tags: { 'traffic_sign:forward': 'PL:B-33[30]' }, ...projection.toLatLon([-80, 0]) },
  ];
  const { patterns, rules, signs } = manifest('compact');
  const streets = { ...style.streets, lane: 'pl-lane', crossing: 'pl-crossing', cycleway: 'pl-cycleway', markings: patterns };
  const context = { kit, city, style: { ...style, roads: { streets, rules, signs } }, scene: { seed: 7 } };
  const read = async inside => {
    const { districts: [data] } = await readDistrict({ osm, kit }, { origin,
      tiles: [answer(west, inside ? [...elements, { type: 'area', id: 1 }] : elements)] });
    assert.equal(!!data.roadSurvey, inside);
    return surfaces(context, data, west, data.ground);
  };
  const poland = await read(true);
  for (const material of ['pl-lane', 'pl-crossing', 'pl-cycleway', 'sign-white'])
    assert(poland.meshes.some(m => m.material === material), material);
  assert.equal(poland.instances.filter(p => p.model === 'sign-D-6b').length, 2);
  assert(poland.instances.some(p => p.model === 'sign-B-33-30'));
  assert(poland.instances.some(p => p.model === 'sign-street'));
  const other = await read(false);
  assert(other.meshes.some(m => m.material === 'paint'));
  assert(other.meshes.some(m => m.material === 'zebra'));
  assert(!other.meshes.some(m => /^(pl-|sign-)/.test(m.material)));
  assert(!other.instances.some(p => p.model.startsWith('sign-')));
});

test('both tiles agree on station and ownership after dropping different segments in the margin', async () => {
  const elements = [
    { type: 'area', id: 1 },
    way(10, { highway: 'secondary', lit: 'no', width: '8' }, [[-170, 0], [0, 0], [380, 0]]),
    { type: 'node', id: 3, tags: { highway: 'crossing' }, ...projection.toLatLon([200, 0]) },
  ];
  const { districts } = await readDistrict({ osm, kit }, { origin, tiles: [answer(west, elements), answer(east, elements)] });
  assert.equal(districts[1].roadSurvey.ways['w10:2'].station, 170);
  const { patterns, rules, signs } = manifest('compact');
  const streets = { ...style.streets, cycleway: 'bike', markings: patterns };
  const context = { kit, city, style: { ...style, roads: { streets, rules, signs } }, scene: { seed: 7 } };
  const panels = districts.map((data, i) => surfaces(context, data, [west, east][i], data.ground)
    .instances.filter(p => p.model === 'sign-D-6'));
  assert.deepEqual(panels.map(items => items.length), [1, 1]);
  assert(panels[0][0].at[0] < 200 && panels[1][0].at[0] > 200);
});

test('the live district resolves the road material before adding wear', () => {
  const ground = city.flatGround([-200, -200], [200, 200]);
  const local = { ...style, streets: { ...style.streets, road: 'asphalt' }, land: { terrain: 'park' },
    wear: { tier: 'medium', asphalt: 'asphalt' } };
  const street = { key: 'w1', width: 3.8, line: [[-175, 0], [175, 0]] };
  const roads = { buildings: [], streets: [street], paths: [], tracks: [], lamps: [] };
  const draw = paving => surfaces({ kit, city, style: local, scene: { seed: 7 } },
    { city: roads, trees: [], bridges: [], paving }, west, ground);
  const paved = draw({});
  assert(paved.meshes.some(m => m.material === 'asphalt' && m.blend?.material === 'park'));
  assert(paved.decals.length > 0 && paved.decals.length <= 128);
  const unpaved = draw({ w1: 'dirt' });
  assert(unpaved.meshes.some(m => m.material === 'dirt'));
  assert(!unpaved.meshes.some(m => m.blend));
  assert.deepEqual(unpaved.decals, []);
});

test('both city mesh sets meet with identical edge samples, including the raised deck', async () => {
  const { districts } = await district();
  const deck = deckProfile(districts[0].bridges[0]);
  assert.equal(deck.height(160, -100, 0), 0);
  assert.ok(deck.height(200, -100, 0) > 2);
  assert.equal(deck.height(240, -100, 0), 0);
  const borders = [west, east].map((tile, i) => {
    const ground = osm.groundFromHeights(height, tile.bounds, 50);
    const { meshes, instances } = surfaces({ kit, city, style, scene: { seed: 7 } }, districts[i], tile, ground);
    assert.equal(instances.filter(t => t.id.startsWith('tree/')).length, i);
    const border = new Set();
    for (const { material, vertices, indices } of meshes) for (const j of indices) {
      const [x, y, z] = vertices[j];
      if (!['road', 'path', 'rail', 'water', 'slab', 'bed'].includes(material)) continue;
      assert.ok(i === 0 ? x <= 200 : x >= 200);
      if (x === 200) border.add([material, Math.fround(y), Math.fround(z)].join('/'));
    }
    for (const name of ['road', 'path', 'rail', 'water', 'slab', 'bed'])
      assert.ok([...border].some(key => key.startsWith(name + '/')), name);
    return border;
  });
  assert.deepEqual(borders[0], borders[1]);
});

test('compact streets build together with bridges in a phone district', async () => {
  const { districts } = await district();
  const ground = osm.groundFromHeights(height, west.bounds, 50);
  const build = tier => surfaces({ kit, city, style: { ...style, wear: { tier, asphalt: 'asphalt' } }, scene: { seed: 7 } },
    districts[0], west, ground).meshes;
  const low = build('low'), medium = build('medium');
  assert.ok(low.some(m => m.material === 'slab'));
  const corners = meshes => meshes.reduce((sum, m) => sum + m.indices.length, 0);
  assert.ok(corners(low) < corners(medium));
});

test('reject incomplete and excessive surveys before constructing any geometry', async () => {
  const read = data => readDistrict({ osm, kit }, { origin, tiles: [{ ...west, blob: new Blob([JSON.stringify(data)]) }] });
  await assert.rejects(read({ elements: [], remark: 'runtime error: timeout' }), /incomplete/);
  await assert.rejects(read({ elements: [], remark: 'out of memory' }), /too dense/);
  await assert.rejects(read({ elements: Array(12001).fill(null) }), /too dense/);
  await assert.rejects(read({}), /Invalid map response/);
});

test('coordinates and the sharing URL round-trip without a place lookup', () => {
  assert.deepEqual(coordinates('52.4128, 16.9037'), origin);
  assert.deepEqual(coordinates('-12.5 179.1'), { lat: -12.5, lon: 179.1 });
  for (const input of ['91,0', '0,180.1', '', 'a town', '0,1,2']) assert.equal(coordinates(input), undefined);
  for (const query of ['?lat=52.4128&lon=16.9037', '?q=52.4128,16.9037', '#52.4128,%2016.9037', '#lat=52.4128&lon=16.9037'])
    assert.deepEqual(readView(new URL(query, OVERPASS)).place, origin);
  const place = { lat: 52.4127, lon: 16.9 };
  const orbit = { yaw: -1.42, pitch: 0.55, distance: 45 };
  const lighting = { hour: 13.25, season: 'autumn', weather: 'rain' };
  const hash = viewHash(place, origin, orbit, lighting);
  assert.deepEqual(readView({ hash, search: '?lat=1&lon=2' }), { place, origin, ...orbit, ...lighting });
});

test('debounce, keep a single slot through cancellation, then evict completed jobs', async t => {
  const timers = t.mock.timers;
  timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 });
  const calls = [];
  const queue = new TileQueue((tile, signal, refresh, reserve) => {
    if (reserve()) return new Promise(resolve => calls.push({ tile, signal, resolve }));
  }, () => {});
  queue.update([east]);
  timers.tick(270);
  queue.update([west, east]);
  timers.tick(349);
  assert.equal(calls.length, 0);
  timers.tick(1);
  assert.equal(calls[0].tile.id, west.id);
  queue.update([east]);
  assert.ok(calls[0].signal.aborted);
  timers.tick(3000);
  assert.equal(calls.length, 1);
  calls[0].resolve();
  await Promise.resolve();
  timers.tick(1);
  assert.equal(calls[1].tile.id, east.id);
  calls[1].resolve();
  await Promise.resolve();
  queue.update([east]);
  timers.tick(5000);
  assert.equal(calls.length, 2);
  queue.update([]);
  assert.equal(queue.jobs.size, 0);
});

test('429 and 504 respect server cooldowns and pause after one retry, even while panning', async t => {
  const timers = t.mock.timers;
  timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 });
  const calls = [];
  const queue = new TileQueue(async (tile, signal, refresh, reserve) => {
    if (!reserve()) return;
    calls.push({ tile, refresh });
    if (calls.length <= 2) throw { status: calls.length === 1 ? 429 : 504, retryAfter: '20' };
  }, () => {});
  queue.update([west]);
  timers.tick(350);
  await Promise.resolve();
  assert.equal(queue.busy, 429);
  queue.update([east]);
  timers.tick(350);
  await Promise.resolve();
  timers.tick(19649);
  assert.equal(calls.length, 1);
  timers.tick(1);
  await Promise.resolve();
  assert.equal(calls[1].tile.id, east.id);
  assert.equal(queue.busy, 504);
  assert.ok(queue.paused);
  timers.tick(25000);
  queue.refresh([east]);
  timers.tick(4999);
  assert.equal(calls.length, 2);
  timers.tick(1);
  await Promise.resolve();
  assert.equal(calls.length, 3);
  assert.ok(calls[2].refresh);
  assert.equal(queue.failures, 0);
  assert.equal(queue.busy, undefined);
  assert.equal(retryDelay('Thu, 01 Jan 1970 00:01:00 GMT', 1, 1000), 59000);
  assert.equal(retryDelay(null, 1), 15000);
  assert.equal(retryDelay('bad date', 15), 300000);
});

test('a cache hit passes a paused network queue without restarting it', async t => {
  const timers = t.mock.timers;
  timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 });
  let hits = 0, requests = 0;
  const queue = new TileQueue(async (tile, signal, refresh, reserve) => {
    if (tile === east) { hits++; return; }
    if (!reserve()) return;
    requests++;
    throw { status: 504 };
  }, () => {});
  queue.update([west]);
  timers.tick(350);
  await Promise.resolve();
  timers.tick(15000);
  await Promise.resolve();
  assert.ok(queue.paused);
  queue.update([west, east]);
  timers.tick(350);
  await Promise.resolve();
  assert.equal(hits, 1);
  assert.ok(queue.jobs.get(east.id).done);
  timers.tick(600000);
  assert.equal(requests, 2);
  assert.ok(queue.paused);
  queue.update([]);
});

test('cache age expires on the hour and source age remains readable', () => {
  const now = 123456789;
  assert.ok(fresh(now - TTL + 1, now));
  assert.ok(!fresh(now - TTL, now));
  assert.ok(!fresh(now + 1, now));
  assert.ok(!fresh(0, now));
  assert.equal(age(now - 1000, now), 'just now');
  assert.equal(age(now - 120000, now), '2 min ago');
  assert.equal(age(now - TTL, now), '1 h ago');
  assert.equal(age(now - 86400000, now), '1 d ago');
});

test('cancel a dense answer even when no response size was advertised', async t => {
  const megabyte = new Uint8Array(1024 * 1024);
  let cancelled = false;
  t.mock.method(globalThis, 'fetch', async () => new Response(new ReadableStream({
    pull(controller) { controller.enqueue(megabyte); },
    cancel() { cancelled = true; },
  })));
  await assert.rejects(download(OVERPASS, new AbortController().signal), /too dense/);
  assert.ok(cancelled);
});

test('no referrer, no stale HTTP response and a rate limit on submitted names', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 10000 });
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(init.referrerPolicy, 'no-referrer');
    assert.equal(init.credentials, 'omit');
    calls.push(url);
    if (url === OVERPASS) {
      assert.equal(init.cache, 'no-store');
      return new Response('busy', { status: 429, headers: { 'Retry-After': '60' } });
    }
    return Response.json([{ lat: '52.4', lon: '16.9', display_name: url.searchParams.get('q') }]);
  });
  const { signal } = new AbortController();
  await assert.rejects(download(OVERPASS, signal), { status: 429, retryAfter: '60' });
  const search = geocoder();
  const first = await search('Poznań', signal);
  assert.equal(first.name, 'Poznań');
  assert.equal(first.lat, 52.4);
  assert.deepEqual(await search('Poznań', signal), first);
  t.mock.timers.tick(999);
  await assert.rejects(search('Warsaw', signal), /wait a second/);
  assert.equal(calls.length, 2);
  t.mock.timers.tick(1);
  assert.equal((await search('Warsaw', signal)).name, 'Warsaw');
  assert.equal(calls.length, 3);
});

function slope(sample) {
  const columns = 101, rows = 61, west = -300, south = -300, cell = 10;
  const values = Float32Array.from({ length: columns * rows }, (_, i) =>
    sample(west + i % columns * cell, south + Math.floor(i / columns) * cell));
  return { columns, rows, west, south, cell, level: 500, values };
}

test('measured borders include water, road, rail, path and a deck on the same triangles', async () => {
  const field = slope((x, y) => 0.06 * x + 0.02 * y + 0.0001 * x * y);
  const { districts, height } = await readDistrict({ osm, kit }, { origin, field,
    tiles: [answer(west, town), answer(east, town)] });
  const borders = [west, east].map((tile, i) => {
    const data = districts[i], { ground } = data;
    assert.equal(ground.columns, 40);
    assert.equal(ground.rows, 40);
    const { meshes, instances } = surfaces({ kit, city, style, scene: { seed: 7 }, height }, data, tile, ground);
    const tree = instances.find(t => t.id.startsWith('tree/'));
    if (i) assert.equal(tree.at[2], height(...tree.at) - 0.08);
    const edge = new Set();
    for (const { material, vertices, indices } of meshes) for (const j of indices) {
      const [x, y, z] = vertices[j];
      if (x === 200 && ['road', 'path', 'rail', 'water', 'bed', 'slab'].includes(material))
        edge.add([material, Math.fround(y), Math.fround(z)].join('/'));
      if (material === 'water') assert.equal(z, height(200, 50));
    }
    for (const name of ['road', 'path', 'rail', 'water', 'bed', 'slab'])
      assert.ok([...edge].some(key => key.startsWith(name + '/')), name);
    return edge;
  });
  assert.deepEqual(borders[0], borders[1]);
  const tunnel = districts[0].tunnels[0];
  const below = deckProfile(tunnel, true);
  assert.equal(below.height(80, 20, 7), 7);
  assert.equal(below.height(310, 20, 9), 9);
  assert.ok(below.height(200, 20, 11) <= 11 - 5.5);
  const deck = deckProfile(districts[0].bridges[0]);
  assert.equal(deck.height(160, -100, 4), 4);
  assert.equal(deck.height(240, -100, 10), 10);
  assert.ok(deck.height(200, -100, 7) > 9);
});

test('different ponds use their own low shores and a river cannot climb over a ridge', async () => {
  const field = slope((x, y) => 40 - x / 20 + 0.01 * y + 5 * Math.sin(x / 40));
  const elements = [
    way(101, { natural: 'water', water: 'pond', ele: '900' }, box(-140, 50, -60, 120)),
    way(102, { natural: 'water', water: 'lake' }, box(270, 75, 365, 155)),
    way(103, { natural: 'water', water: 'river' }, box(-150, -100, 500, -40)),
    way(104, { waterway: 'river' }, [[-150, -70], [180, -70]]),
    way(105, { waterway: 'river' }, [[180, -70], [500, -70]]),
  ];
  const { height } = await readDistrict({ osm, kit }, { origin, field,
    tiles: [answer(west, elements), answer(east, elements)] });
  assert.equal(height(-140, 50), height(-60, 120));
  assert.equal(height(270, 75), height(365, 155));
  assert.ok(height(-100, 90) > height(310, 90));
  assert.ok(height(-100, 90) <= osm.terrainHeight(field)(-140, 50));
  for (const y of [-99, -70, -43]) {
    let last = height(-150, y);
    for (let x = -149; x <= 500; x++) {
      const z = height(x, y);
      assert.ok(z <= last + 1e-6);
      last = z;
    }
    assert.ok(last < height(-150, y));
  }
});

test('a foundation reaches a mid-wall valley while raised parts stay lifted', async () => {
  const field = slope(x => Math.abs(x) / 4);
  const elements = [
    way(110, { building: 'yes' }, box(-50, 0, 50, 30)),
    way(111, { 'building:part': 'yes', min_height: '5', height: '10' }, box(-50, 80, 50, 120)),
  ];
  const { districts: [{ city: { buildings } }] } = await readDistrict({ osm, kit }, {
    origin, field, tiles: [answer(west, elements)],
  });
  const house = buildings.find(b => b.key === 'w110'), raised = buildings.find(b => b.key === 'w111');
  assert.equal(house.base, 12.5);
  assert.equal(house.foot, -1);
  assert.equal(house.evidence.footCm, -100);
  assert.equal(raised.base, 17.5);
  assert.equal(raised.foot, raised.base);
});

test('terrain clearance keeps the orbit parameters intact and a ridge blocks a pick', () => {
  const field = slope(x => x / 2);
  const height = osm.terrainHeight(field, { triangles: true });
  const orbit = { target: [20, 40, 0], yaw: 0, pitch: 0.13, distance: 80 };
  const pose = terrainPose(kit, orbit, height);
  assert.equal(pose.target[2], 13);
  assert.ok(pose.eye[2] >= height(...pose.eye) + 2);
  assert.deepEqual(orbit.target, [20, 40, 0]);
  const ray = { origin: [-30, 0, 6] }, hit = { point: [30, 0, 4] };
  const ridge = slope(x => Math.max(0, 10 - Math.abs(x)));
  assert.equal(visibleHit(hit, ray, osm.terrainHeight(ridge), ridge), undefined);
  assert.equal(visibleHit(hit, ray, () => 0, null), hit);
});

test('budget applies to the whole replacement window before upload', () => {
  const tile = { logicalCorners: limits.vertexLimit / 4 - 1, gpuBytes: limits.tileBudgetBytes / 8 };
  checkBudget([tile, tile, tile, tile]);
  assert.throws(() => checkBudget([tile, tile], phoneLimits), /dense/);
  checkBudget([tile], phoneLimits);
  assert.throws(() => checkBudget([tile, tile, tile, { ...tile, gpuBytes: tile.gpuBytes + 1 }]), /dense/);
  assert.throws(() => checkBudget([tile, tile, tile, { ...tile, logicalCorners: tile.logicalCorners + 4 }]), /dense/);
});
