import assert from 'node:assert/strict';
import test from 'node:test';
import { crc32, deflateSync } from 'node:zlib';
import * as osm from '../osm/index.js';
import { terrainField } from '../osm/terrarium.js';

function chunk(name, body = Buffer.alloc(0)) {
  const part = Buffer.alloc(body.length + 12);
  part.writeUInt32BE(body.length);
  part.write(name, 4);
  body.copy(part, 8);
  part.writeUInt32BE(crc32(part.subarray(4, -4)), part.length - 4);
  return part;
}

// PNG filters reconstruct bytes modulo 256 and can reference the preceding row.
function png(channels, pixel) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(256);
  header.writeUInt32BE(256, 4);
  header[8] = 8;
  header[9] = channels === 3 ? 2 : 6;
  const stride = 256 * channels;
  const raw = Buffer.alloc((stride + 1) * 256);
  let previous = Buffer.alloc(stride);
  for (let y = 0; y < 256; y++) {
    const row = Buffer.alloc(stride);
    for (let x = 0; x < 256; x++) row.set(pixel(x, y), x * channels);
    const start = y * (stride + 1);
    raw[start] = y % 5;
    for (let i = 0; i < stride; i++) {
      const a = row[i - channels] ?? 0, b = previous[i], c = previous[i - channels] ?? 0;
      const p = a + b - c;
      const nearest = [a, b, c].reduce((x, z) => Math.abs(p - x) <= Math.abs(p - z) ? x : z);
      raw[start + 1 + i] = row[i] - [0, a, b, (a + b) >> 1, nearest][y % 5];
    }
    previous = row;
  }
  const compressed = deflateSync(raw);
  return new Blob([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header),
    chunk('gAMA', Buffer.from([0, 0, 177, 143])), chunk('IDAT', compressed.subarray(0, 20)),
    chunk('IDAT', compressed.subarray(20)), chunk('IEND')]);
}

test('Terrarium reads the encoded RGB, ignoring gamma and preserving partial alpha', async () => {
  const blob = png(4, (x, y) => [y % 2 ? 127 : 128, x, y, x === 17 ? 0 : 7]);
  const values = await osm.decodeTerrarium(blob);
  for (const y of [0, 1, 2, 3, 4, 255]) {
    assert.equal(values[256 * y + 253], (y % 2 ? -256 : 0) + 253 + y / 256);
    assert.ok(Number.isNaN(values[256 * y + 17]));
  }
  const rgb = png(3, () => [129, 17, 7]);
  assert.equal((await osm.decodeTerrarium(rgb))[65535], 273 + 7 / 256);
  await assert.rejects(osm.decodeTerrarium(rgb.slice(0, -1)), /PNG/);
  const bytes = new Uint8Array(await rgb.arrayBuffer());
  bytes[54] ^= 1;
  await assert.rejects(osm.decodeTerrarium(new Blob([bytes])), /PNG/);
});

test('bilinear sampling crosses four XYZ tiles and wraps the date line', () => {
  const tiles = new Map();
  for (const [key, z] of [['1/0/0', 2], ['1/1/0', 4], ['1/0/1', 6], ['1/1/1', 12]])
    tiles.set(key, new Float32Array(65536).fill(z));
  for (const lon of [0, -180, 180]) assert.equal(osm.sampleTerrarium(tiles, 1, { lat: 0, lon }), 6);
  assert.equal(osm.sampleTerrarium(tiles, 1, { lat: 0, lon: 360 / 1024 }), 8);
  tiles.delete('1/0/0');
  assert.throws(() => osm.sampleTerrarium(tiles, 1, { lat: 0, lon: 0 }), /Missing/);
});

const west = [[-300, -300], [300, 300]], east = [[100, -300], [700, 300]];
const projection = osm.createProjection({ lat: 0, lon: 179.9982 });

test('filtered, independently requested fields agree in both margins and keep the origin level', async () => {
  const load = keys => new Map([...keys].map(key => {
    const [z, x, y] = key.split('/').map(Number);
    assert.ok(z <= 14 && x >= 0 && x < 2 ** z);
    return [key, Float32Array.from({ length: 65536 }, (_, i) =>
      900 + ((x * 256 + i % 256 + 256) % 512) / 8 + ((y * 256 + (i >> 8) + 256) % 512) / 4)];
  }));
  const a = await terrainField(projection, west, load);
  const b = await terrainField(projection, east, load);
  assert.equal(a.level, b.level);
  const first = osm.terrainHeight(a), second = osm.terrainHeight(b);
  assert.equal(first(0, 0), 0);
  assert.notEqual(first(0, 0), first(50, 50));
  for (const x of [100, 200, 300]) for (let y = -300; y <= 300; y += 10) assert.equal(first(x, y), second(x, y));
  for (const x of [100, 195.25, 200, 300]) for (let y = -300; y <= 300; y += 2.5)
    assert.ok(Math.abs(first(x, y) - second(x, y)) < 1e-9);
});

test('one shared height request per key, whole-window failure, refresh and fixed vertical datum', async t => {
  const template = 'https://example.invalid/{z}/{x}/{y}.png';
  const source = new osm.TerrainSource(template);
  const good = png(3, () => [128, 10, 0]), newer = png(3, () => [128, 12, 0]);
  const seen = new Set();
  let active = 0, peak = 0, broken = true, image = newer;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(options.credentials, 'omit');
    assert.equal(options.referrerPolicy, 'no-referrer');
    assert.equal(options.cache, 'no-store');
    assert.ok(!seen.has(url));
    seen.add(url);
    peak = Math.max(peak, ++active);
    await Promise.resolve();
    active--;
    return broken && url.endsWith('/8192.png') ? new Response('', { status: 404 }) : new Response(image);
  });
  assert.equal(await source.load(projection, [[-300, -300], [700, 300]]), null);
  assert.equal(osm.terrainHeight(null)(200, 20), 0);
  assert.ok(peak <= 3);
  broken = false;
  seen.clear();
  const recovered = await source.load(projection, west, true);
  assert.equal(recovered.level, 12);
  assert.ok(await source.load(projection, east));
  assert.equal(seen.size, 4);
  seen.clear();
  image = good;
  const refresh = await source.load(projection, west, true);
  assert.equal(refresh.level, 12);
  assert.equal(osm.terrainHeight(refresh)(0, 0), -2);
  assert.equal(await source.load(osm.createProjection({ lat: 88, lon: 0 }), west), null);
});

test('the package worker inputs are service-independent and expose one ground per tile', async () => {
  const tiles = osm.tilesAround([200, 0], 100);
  assert.doesNotMatch(osm.queryFor(tiles[0], projection), /is_in|https?:/);
  assert.match(osm.queryFor(tiles[0], projection, 'PL'), /ISO3166-1/);
  const elements = [{ type: 'node', id: 8, tags: { natural: 'tree' }, ...projection.toLatLon([125, 50]) }];
  const input = await osm.readTileWindow({ origin: projection.origin,
    tiles: tiles.map(t => ({ ...t, blob: new Blob([JSON.stringify({ elements })]), saved: 1 })) });
  const result = osm.surveyWindow(input);
  assert.equal(result.trees.length, 1);
  assert.equal(result.field, null);
  assert.deepEqual(result.tiles.map(t => t.ground.columns), [8, 8]);
  assert.deepEqual(osm.windowBounds(result.tiles), [[-300, -300], [700, 300]]);
});

test('a smaller window presents its survivor without a remove callback or another map request', async t => {
  const timers = t.mock.timers;
  timers.enable({ apis: ['Date', 'setTimeout'], now: 10000 });
  const tick = delay => { timers.tick(delay); return new Promise(resolve => setImmediate(resolve)); };
  const original = globalThis.Worker;
  globalThis.Worker = class {
    postMessage({ id, kind, bounds, tiles, field }) {
      if (kind === 'cancel') return;
      const result = kind === 'terrain' ? { bounds } :
        { value: { ids: tiles.map(tile => tile.id).sort(), bounds: field?.bounds }, stamp: Date.now() };
      queueMicrotask(() => this.onmessage({ data: { id, result } }));
    }
    terminate() {}
  };
  t.after(() => {
    if (original) globalThis.Worker = original;
    else delete globalThis.Worker;
  });
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({ elements: [] }));
  for (const heights of [undefined, 'https://example.invalid/{z}/{x}/{y}.png']) {
    const snapshots = [];
    const map = osm.createOsmStream({ api: 'https://example.invalid/map', heights, present: value => snapshots.push(value) });
    t.after(() => map.close());
    map.move({ target: [200, 0], distance: 100 }, projection);
    await tick(350);
    await tick(1200);
    assert.deepEqual(snapshots.at(-1).ids, ['0,0', '1,0']);
    map.move({ target: [0, 0], distance: 100 });
    await tick(350);
    assert.deepEqual(snapshots.at(-1), { ids: ['0,0'], bounds: heights ? west : undefined });
    assert.equal(map.status().count, 1);
    assert.equal(map.status().loading, false);
    map.move({ target: [10, 0], distance: 100 });
    await tick(350);
    assert.equal(snapshots.length, 3);
  }
  assert.equal(fetch.mock.callCount(), 4);
});

test('a failed height window replaces both residents together and Refresh can recover without new OSM data', async t => {
  const timers = t.mock.timers;
  timers.enable({ apis: ['Date', 'setTimeout'], now: 10000 });
  const original = globalThis.Worker;
  let missing = false, calls = 0, received;
  const snapshots = [];
  class LocalWorker {
    async postMessage(data) {
      if (data.kind === 'cancel') return;
      await Promise.resolve();
      let result;
      if (data.kind === 'terrain') {
        calls++;
        const [[west, south], [east, north]] = data.bounds;
        const columns = (east - west) / 10 + 1, rows = (north - south) / 10 + 1;
        result = missing ? null : { west, south, columns, rows, cell: 10, level: 50,
          values: Float32Array.from({ length: columns * rows }, (_, i) => west + i % columns * 10) };
      } else {
        const input = await osm.readTileWindow(data);
        result = { value: osm.surveyWindow(input), stamp: input.tiles[0].stamp };
      }
      this.onmessage({ data: { id: data.id, result } });
    }
    terminate() {}
  }
  globalThis.Worker = LocalWorker;
  t.after(() => {
    if (original) globalThis.Worker = original;
    else delete globalThis.Worker;
  });
  t.mock.method(globalThis, 'fetch', async () => calls > 1 ?
    new Response('unavailable', { status: 503 }) : Response.json({ elements: [] }));
  const map = osm.createOsmStream({
    api: 'https://example.invalid/map', heights: 'https://example.invalid/{z}/{x}/{y}.png',
    present({ tiles }) {
      snapshots.push(tiles.map(t => t.ground.columns));
      received();
    },
  });
  t.after(() => map.close());
  async function next(delay) {
    const painted = new Promise(resolve => { received = resolve; });
    timers.tick(delay);
    await painted;
    await new Promise(resolve => setImmediate(resolve));
  }
  map.move({ target: [200, 0], distance: 100 }, projection);
  await next(350);
  await next(1200);
  assert.deepEqual(snapshots.at(-1), [40, 40]);
  assert.equal(calls, 1);
  missing = true;
  map.refresh();
  await next(350);
  assert.deepEqual(snapshots.at(-1), [8, 8]);
  assert.match(map.status().message, /Heights unavailable/);
  missing = false;
  map.refresh();
  await next(350);
  assert.deepEqual(snapshots.at(-1), [40, 40]);
  assert.doesNotMatch(map.status().message ?? '', /Heights unavailable/);
  assert.equal(calls, 3);
});
