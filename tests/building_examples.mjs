import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Worker } from 'node:worker_threads';
import '../scripts/buildings/examples.mjs';
import { sdk as engine } from './support/wasm.mjs';
import { Buildings } from '../city/index.js';

const { prepare, follow, selectBuilding } = await import('../examples/buildings/prepare.js');

test('phone labels dismiss on the next tap or timeout, desktop inspection stays detailed', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const building = { key: 'main', sourceKey: 'w42', archetype: 'historic.main', detail: 'near' };
  const plan = { key: 'main', levels: 4, roof: { shape: 'hipped' } };
  const district = { stream: { pickRay: () => ({ building }) } };
  const camera = { eye: [0, 0, 1], target: [0, 1, 1], up: [0, 0, 1], fovY: 1 };
  const label = new EventTarget(), canvas = new EventTarget();
  canvas.getBoundingClientRect = () => ({ width: 100, height: 100, x: 0, y: 0 });
  function tap(dx = 0) {
    canvas.dispatchEvent(Object.assign(new Event('pointerdown'), { isPrimary: true, clientX: 50, clientY: 50 }));
    canvas.dispatchEvent(Object.assign(new Event('click'), { clientX: 50 + dx, clientY: 50 }));
  }
  const listen = phone => {
    const control = new AbortController();
    selectBuilding(canvas, district, [plan], () => camera, label, { signal: control.signal, phone, sourceKey: true });
    return control;
  };
  const phone = listen(true);
  tap();
  assert.equal(label.textContent, 'Tenement · 4 floors');
  tap(9);
  assert.equal(label.textContent, 'Tenement · 4 floors');
  tap();
  assert.equal(label.textContent, '');
  plan.levels = 1;
  tap();
  assert.equal(label.textContent, 'Tenement · 1 floor');
  t.mock.timers.tick(3500);
  assert.equal(label.textContent, '');
  tap();
  phone.abort();
  assert.equal(label.textContent, '');
  const desktop = listen(false);
  tap();
  t.mock.timers.tick(4000);
  assert.equal(label.textContent, 'w42 · historic.main · 1 floor · hipped · near');
  desktop.abort();
});

test('phone estate fits the low profile including expanded poses and keeps the foreground galleries', async t => {
  const { estate } = await import('../examples/estate/estate.js');
  const data = JSON.parse(readFileSync(new URL('../examples/estate/estate.json', import.meta.url), 'utf8'));
  const seed = 54, tier = engine.getTier('low');
  const { packs, tiles } = await estate(data, seed, true);
  const scene = { format: 1, generator: 1, seed, packs, materials: {}, models: {}, tiles: [] };
  const meter = await engine.createGeometryMeter(scene, { atlasBudgetBytes: tier.renderer.atlasBudgetBytes });
  let count = 0, corners = 0, bytes = 0, galleries = 0, full = 0, far = 0, ranges = 0;
  try {
    for (const tile of tiles) {
      const cost = meter.measure(tile);
      const { building, ground, model, foliage } = cost.ranges;
      ranges += building + ground + model + foliage;
      assert(tile.meshes.every(m => m.id.startsWith(tile.id + '/')));
      assert(tile.instances.every(p => p.id.startsWith(tile.id + '/poses/' + p.model + ':')));
      corners += cost.logicalCorners;
      bytes += cost.gpuBytes;
      if (tile.meshes.some(m => m.id.includes('/blocks/' + data.waves[0].key + '/') && m.id.endsWith('/galleries'))) galleries++;
      for (const { model } of tile.instances) if (model.startsWith('balcony-')) {
        if (model.endsWith('-far')) far++;
        else full++;
      }
      count++;
    }
    t.diagnostic(JSON.stringify({ corners, bytes, full, far, ranges }));
    assert.equal(count, 9);
    assert.equal(galleries, 1);
    assert(full > 0 && far > full);
    assert(corners <= tier.streaming.vertexLimit);
    assert(bytes <= tier.streaming.memoryBudgetBytes);
  } finally { meter.dispose(); }
});

test('the live worker packs older walls and worn streets with their mapped finishes', async () => {
  const { districtScene } = await import('../examples/osm-live/scene.js');
  const { scene, style } = await districtScene();
  const { finishes, weather } = JSON.parse(scene.packs[0].text);
  for (const [kind, finish] of [['wetland', 'wetland'], ['homeLawn', 'lawn'], ['meadow', 'meadow']]) {
    const material = style.land.cover[kind];
    assert.equal(finishes[material], finish);
    assert(weather.snow.includes(material));
  }
  for (const material of ['gravel', 'dirt']) {
    assert.equal(finishes[material], material);
    assert(weather.wet.includes(material) && weather.snow.includes(material));
  }
  assert.equal(finishes['sign-white'], 'retroreflective');
  assert.equal(finishes[style.roads.streets.lane], 'wornAsphalt');
  assert.equal(style.wear.asphalt, style.streets.road);
  assert(style.wear.paving.includes(style.streets.sidewalk));
  const { createBuilder } = await import('../examples/osm-live/worker.js');
  const { createProjection, tileAt } = await import('../osm/index.js');
  const urls = ['sdk', 'osm', 'city', 'kit', 'buildings-pl'].map(id => new URL('../' + id + '/index.js', import.meta.url).href);
  const build = await createBuilder({ urls, scene, style });
  const origin = { lat: 52.41, lon: 16.91 }, projection = createProjection(origin);
  const tile = { ...tileAt([0, 0]), inside: true, stamp: 1 };
  const box = (x, y, w, h) => [[x, y], [x + w, y], [x + w, y + h], [x, y + h], [x, y]];
  const way = (id, tags, ring) => ['way/' + id, { type: 'way', id, tags, geometry: ring.map(projection.toLatLon) }];
  const elements = new Map([
    way(1, { building: 'house', start_date: '1920' }, box(-40, 15, 15, 10)),
    way(2, { building: 'house', start_date: '2016' }, box(24, 15, 15, 10)),
    way(3, { highway: 'service', width: '3.8', surface: 'asphalt' }, [[-170, 3], [170, 3]]),
    way(4, { landuse: 'meadow' }, box(-180, -10, 360, 20)),
    ['node/5', { type: 'node', id: 5, tags: { 'traffic_sign:forward': 'PL:B-33[30]' }, ...projection.toLatLon([90, 3]) }],
  ]);
  const { value: { changes: [change] }, signatures } = await build({ origin, tiles: [tile], elements });
  const length = new DataView(change.packed).getUint32(4, true);
  const { meshes, instances } = JSON.parse(new TextDecoder().decode(new Uint8Array(change.packed, 8, length)));
  assert(instances.some(p => p.model === 'sign-B-33-30'));
  assert(change.cost.logicalCorners > 0 && change.cost.gpuBytes > 0);
  const walls = meshes.filter(m => m.id.endsWith('/walls'));
  assert(walls.some(m => m.ageing > 0) && walls.some(m => !('ageing' in m)));
  assert(meshes.some(m => m.blend === 'meadow'));
  assert(change.decals.length > 0 && change.decals.length <= 128);
  const kept = await build({ origin, tiles: [{ ...tile, signature: signatures.get(tile.id) }], elements });
  assert.deepEqual(kept.value.changes, []);
  elements.get('node/5').tags['traffic_sign:forward'] = 'PL:B-33[40]';
  const edited = await build({ origin, tiles: [{ ...tile, signature: signatures.get(tile.id) }], elements });
  assert.equal(edited.value.changes.length, 1);
  assert.notEqual(edited.signatures.get(tile.id), change.signature);
});

test('local source refresh matches closed rings in either direction and rejects stale or ambiguous IDs', async () => {
  const { observations } = await import('../examples/city/observations.mjs');
  const { epsg2180ToWgs84, wgs84ToEpsg2180 } = await import('../osm/index.js');
  const outer = [[0, 0], [24, 0], [24, 12], [0, 12]];
  const data = { lon: 16.906, lat: 52.4158, buildings: [{ key: 'w7', outer }] };
  const [x, y] = wgs84ToEpsg2180(data.lon, data.lat);
  const geometry = [1, 0, 3, 2, 1].map(i => {
    const [lon, lat] = epsg2180ToWgs84(x + outer[i][0], y + outer[i][1]);
    return { lon, lat };
  });
  const way = { type: 'way', id: 7, tags: { building: 'garage', 'addr:street': 'Private' }, geometry };
  const collect = (elements, remark) => observations(data, JSON.stringify({
    osm3s: { timestamp_osm_base: '2026-01-10T00:00:00Z' }, elements, remark,
  }));
  const source = collect([way, { ...way, type: 'relation' }]);
  assert.deepEqual(source.facts.w7.attributes, { type: 'garage', address: true });
  assert(!JSON.stringify(source).includes('Private'));
  assert.deepEqual(collect([{ ...way, geometry: geometry.slice(1) }]).facts, {});
  assert.throws(() => collect([way, way]), /Duplicate/);
  assert.throws(() => collect([way], 'timeout'), /Incomplete/);
  data.buildings[0].outer[2][1] += 0.1;
  assert.deepEqual(collect([way]).facts, {});
  assert.notEqual(collect([way]).buildingsSha256, source.buildingsSha256);
});

test('City preserves matched observations and leaves other heights and guessed roofs derived', async () => {
  const { district } = await import('../examples/city/architecture.js');
  const { pack } = await import('../examples/city/pack.js');
  const data = JSON.parse(readFileSync(new URL('../examples/city/city.json', import.meta.url), 'utf8'));
  const overlay = JSON.parse(readFileSync(new URL('../examples/city/observations.json', import.meta.url), 'utf8'));
  const ground = (x, y) => 4 + 0.02 * x - 0.01 * y;
  const site = await district(data, ground);
  assert.equal(site.release, overlay.buildingsSha256 + '/' + overlay.sourceSha256);
  const original = new Map(data.buildings.map(b => [b.key, b]));
  for (const b of site.buildings) {
    const source = original.get(b.sourceKey);
    const observed = overlay.facts[b.sourceKey];
    assert(source);
    if (observed?.heightCm) assert.deepEqual(b.heightCm, observed.heightCm);
    else assert.equal(b.heightCm.origin, 'derived');
    if (observed?.roof.form) assert.deepEqual(b.roof.form, observed.roof.form);
    else if (source.roof?.assumed) assert.equal(b.roof.form, undefined);
  }
  assert.equal(site.buildings.filter(b => b.levels10.origin === 'mapped').length, 315);
  const { scene, release, plans } = await prepare(site, pack, { preset: 'urban', ground });
  const byKey = new Map(plans.map(p => [p.sourceKey, p]));
  assert.equal(byKey.get('w164647369').archetype, 'public.school');
  assert.equal(byKey.get('w534625061').height, 55);
  assert.deepEqual(site.buildings.find(b => b.key === 'w237491724').year, { origin: 'mapped', value: 1908 });
  assert(release.items.find(i => i.pick.sourceKey === 'w237491724').entry.ageing > 0.35);
  const old = release.items.filter(({ pick }) => pick.archetype === 'historic.main' &&
    pick.outer.some(([x, y]) => Math.abs(x) < 100 && Math.abs(y) < 210));
  assert(old.length && old.every(i => i.entry.ageing > 0.35));
  const fronts = new Buildings({ buildings: old.map(i => i.entry) }).meshes('fronts', { detail: 'near' });
  const panes = fronts.filter(m => m.id.endsWith('/window-grid'));
  const walls = fronts.filter(m => m.id.endsWith('/walls'));
  assert(walls.length && walls.every(m => m.ageing > 0.35));
  assert(panes.length && panes.every(m => m.ageing > 0.35));
  assert(panes.some(m => m.vertices.some((_, i, v) => i % 6 === 0 && m.creases[i][0] >= 0.8 &&
    m.creases[i][0] < 40 && v[i + 2][2] === v[i + 4][2])));
  const street = byKey.get('w37059301');
  assert.equal(street.faces.find(f => f.role === 'street').edge, 3);
  assert(street.faces[3].bands[0].pattern.some(b => b.role === 'entrance'));
  assert.equal(street.context, 'core');
  const edited = structuredClone(data);
  edited.buildings[0].outer[0][0] += 0.05;
  const fallback = await district(edited, ground);
  assert.notEqual(fallback.release, site.release);
  for (const b of fallback.buildings) {
    assert.equal(b.heightCm.origin, 'derived');
    assert.equal(b.levels10.origin, 'derived');
    if (original.get(b.sourceKey).roof?.assumed) assert.equal(b.roof.form, undefined);
  }
  assert.equal(release.items.length, original.size);
  assert(release.items.some(i => i.entry.layout.faces.some(f => f.grade)));
  const materials = new Set(scene.packs.flatMap(p => Object.keys(JSON.parse(p.text).materials)));
  const districtMeshes = new Buildings({ buildings: release.items.map(i => i.entry) })
    .meshes('district', { detail: 'far', reduction: 10 });
  for (const role of ['walls', 'roof']) {
    const surfaces = districtMeshes.filter(m => m.id.endsWith('/' + role));
    assert(surfaces.length > 250, role);
    for (const m of surfaces) {
      assert(materials.has(m.material), m.material);
      assert(m.vertices.every(v => v.length === 3 && v.every(Number.isFinite)), m.id);
    }
  }
  const renderer = { replaceTiles() {}, removeTile() {} };
  const stream = await engine.createBuildingStream(renderer, { scene, Buildings });
  try {
    const result = await stream.update(release, { focus: [-83, -204] });
    assert.equal(result.borrowed, 0);
    assert.equal(result.picks.length, original.size);
    for (const p of result.picks) assert.equal(stream.feature(p.path + '/walls').sourceKey, p.sourceKey);
    const reserved = { corners: 5859246 };
    const dense = await stream.update(release, { focus: [3, -27], reserved });
    assert(dense.corners + reserved.corners <= 6000000);
    assert.equal(dense.borrowed, 0);
    assert.deepEqual(dense.picks.map(p => p.sourceKey).sort(), [...original.keys()].sort());
    const camera = { eye: [40, -100, 1500], target: [0, 0, 0], up: [0, 0, 1], near: 2, far: 3000, fovY: 0.9 };
    const drone = await stream.update(release, { overview: { camera, aspect: 16 / 9 } });
    assert.equal(drone.borrowed, 0);
    assert.deepEqual(drone.picks.map(p => p.sourceKey).sort(), [...original.keys()].sort());
    assert(drone.bins.every(b => b.corners <= 3000 && b.contacts === 0 && b.poses === 0));
    assert.equal(drone.owners.length, 4);
    assert.equal(drone.bytes, 28 * drone.corners);
  } finally { await stream.dispose(); }
});

test('moving cameras coalesce requests and finish on the latest street location', async () => {
  const focus = [];
  const move = follow({ async update(view) { focus.push(view.focus); } }, assert.fail);
  const ready = move([0, 0]);
  assert.equal(move([12, 0]), ready);
  assert.equal(move([32, 0]), ready);
  await ready;
  await move([34, 0]);
  assert.deepEqual(focus, [[0, 0], [32, 0]]);
  await move([40, 0]);
  assert.deepEqual(focus.at(-1), [40, 0]);
});

test('worker flights send each entry once and preserve bytes across failed and overlapping requests', async t => {
  const { dispatch } = await import('../examples/buildings/dispatch.js');
  const { place, cameras } = await import('../examples/village/valley.js');
  const app = place();
  const { scene, release } = await prepare(app.site(), app.pack);
  const port = new Worker(new URL('workers/district.mjs', import.meta.url));
  const messages = [];
  let reject = true;
  const worker = {
    terminate: () => port.terminate(),
    postMessage(data) {
      if (reject && data.job) throw new DOMException('Refused message', 'DataCloneError');
      port.postMessage(data);
      if (data.job) messages.push(data);
    },
  };
  port.on('message', data => worker.onmessage({ data }));
  port.on('error', error => worker.onerror(error));
  const remote = dispatch(scene, worker);
  const local = await engine.createBuildingBuilder({ scene, Buildings });
  const stream = await engine.createBuildingStream({ replaceTiles() {}, removeTile() {} }, {
    scene, concurrency: 4, async build(job) {
      const actual = await remote.build(job);
      assert.equal(Buffer.compare(Buffer.from(actual.packed), Buffer.from(local.build(job).packed)), 0, job.id);
      return actual;
    },
  });
  t.after(async () => { remote.close(); local.dispose(); await stream.dispose(); });
  const street = { owners: [[0, 0]], lighting: false };
  await assert.rejects(stream.update(release, street), /Refused message/);
  reject = false;
  await stream.update(release, street);
  await stream.update(release, { ...street, focus: [180, 0] });
  assert.equal(messages.length, 2);
  assert.equal(messages[1].geometry, undefined);
  const flight = app.frame({ camera: cameras.flight }).camera;
  const pan = x => stream.update(release, { overview: {
    camera: { ...flight, eye: [x, -380, 1500], target: [x, 0, 0] }, aspect: 16 / 9,
  } });
  const all = await pan(395);
  assert.equal(all.picks.length, release.items.length);
  const sent = () => messages.flatMap(m => m.geometry?.entries ?? []);
  assert.equal(sent().filter(e => typeof e !== 'number').length, release.items.length);
  assert(sent().includes(0));
  messages.length = 0;
  const edge = await pan(950);
  assert(edge.picks.length < all.picks.length);
  assert(sent().length && sent().every(Number.isInteger));
});

test('two releases share a surveyed valley, through a local drive, night signals and all outlying farms', async () => {
  const { place, cameras } = await import('../examples/village/valley.js');
  const low = place('lowlands'), high = place('foothills');
  const site = low.site();
  assert.deepEqual(high.site(), site);
  const a = await prepare(site, low.pack, { colorLimit: 16 });
  const b = await prepare(site, high.pack, { preset: 'foothills', colorLimit: 16 });
  assert.equal(a.plans.length, 152);
  assert.deepEqual(a.plans.map(p => p.key), b.plans.map(p => p.key));
  assert(a.plans.some((p, i) => p.roofMaterial !== b.plans[i].roofMaterial));
  const get = key => a.plans.find(p => p.key === key);
  assert.equal(get('orchard/home').archetype, 'rural.house');
  assert.match(get('orchard/home').wallMaterial, /^mapped\..*\.e5d7bd$/);
  assert.equal(get('market/2').roof.shape, 'hipped');
  assert(get('market/2').roof.break);
  assert.equal(get('pre-estate').archetype, 'house.cube');
  assert.equal(get('estate/568').archetype, 'panel.low');
  assert.equal(get('market/4').minHeight, 4.2);
  const strength = key => a.release.items.find(item => item.pick.key === key).entry.ageing;
  assert(strength('market/2') > strength('estate/568') && strength('estate/568') > 0);
  assert(strength('orchard/home') > 0);
  assert(get('orchard/home').attachments.some(a => a.op === 'roofLight' && a.at));
  assert.equal(Math.round(strength('orchard/home') * 7), 1);
  assert.equal(strength('renewal'), undefined);
  assert.equal(low.pack.finishes.gravel, 'gravel');
  assert.equal(low.pack.finishes.rock, 'rock');
  assert(low.tiles.some(t => t.meshes.some(m => m.material === 'asphalt' && m.blend?.material === 'shoulder')));
  assert(!low.tiles.some(t => t.meshes.some(m => ['paint', 'kerb'].includes(m.material) && m.blend)));
  assert(Object.values(cameras).some(camera => low.frame({ camera }).dynamics.decals?.length));
  const lights = (hour, weather) => low.frame({ camera: cameras.estate, choice: { hour, weather } });
  for (const [view, signal] of [[lights(12, 'clear'), false], [lights(22, 'clear'), true], [lights(11, 'storm'), true]]) {
    await engine.validateFrame(view);
    assert(view.actors.length >= 4);
    for (const actor of view.actors) assert.equal(view.dynamics.signals[actor.id].headlights, signal);
  }
  const renderer = { replaceTiles() {}, removeTile() {} };
  const stream = await engine.createBuildingStream(renderer, { scene: a.scene, Buildings });
  try {
    let count = 0;
    for (const x of [246, 264, 293, 302, 328]) {
      const current = await stream.update(a.release, { focus: [x, 0] });
      assert.equal(current.borrowed, 0);
      assert.equal(current.picks.length, new Set(current.picks.map(p => p.path)).size);
      assert.equal(current.picks.filter(p => p.key === 'orchard/home').length, 1);
      count = Math.max(count, current.owners.length);
    }
    assert(count <= 9);
    const flight = low.frame({ camera: cameras.flight });
    await engine.validateFrame(flight);
    const all = await stream.update(a.release, { overview: { camera: flight.camera, aspect: 16 / 9 } });
    assert.equal(all.picks.length, a.plans.length);
    assert.equal(all.borrowed, 0);
    assert(all.bins.every(b => b.corners <= 3000 && b.contacts === 0));
    assert(all.bins.some(b => b.corners > b.mandatory));
  } finally { await stream.dispose(); }
});
