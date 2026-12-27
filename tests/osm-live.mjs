import assert from 'node:assert/strict';
import test from 'node:test';
import * as city from '../city/index.js';
import * as kit from '../kit/index.js';
import * as osm from '../osm/index.js';
import { readDistrict } from '../examples/osm-live/district.js';
import { coordinates, readView, viewHash } from '../examples/osm-live/location.js';
import { age, download, fresh, geocoder, OVERPASS, retryDelay, TileQueue, TTL } from '../examples/osm-live/requests.js';
import { deckProfile, surfaces } from '../examples/osm-live/surfaces.js';
import { anchor, height, MARGIN, mergeElements, owns, padded, projectionAt, queryFor, runsIn, SIZE, tileAt, tilesAround } from '../examples/osm-live/tiles.js';

const origin = { lat: 52.4128, lon: 16.9037 };
const projection = osm.createProjection(origin);
const west = tileAt([0, 0]), east = tileAt([SIZE, 0]);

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

// Two overlapping responses from a tiny town. The house has two mapped
// parts. The shared outline, tree and centre of the bridge lie on the edge.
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
  ])];
  const { districts: [district] } = await readDistrict({ osm, kit }, { origin, tiles });
  assert.deepEqual(district.city.areas.map(a => a.kind), ['homeLawn', 'urban', 'pavement']);
  assert.equal(district.paving.w15, 'setts');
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
