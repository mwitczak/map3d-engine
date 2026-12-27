import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Worker } from 'node:worker_threads';
import '../scripts/buildings/examples.mjs';
import * as engine from '../sdk/index.js';
import { Buildings } from '../city/index.js';

await engine.initialize(readFileSync(new URL('../sdk/wasm/map3d_engine_bg.wasm', import.meta.url)));
const { prepare, follow } = await import('../examples/buildings/prepare.js');

test('local source refresh matches closed rings in either direction and rejects stale or ambiguous IDs', async () => {
  const { observations } = await import('../examples/poznan/observations.mjs');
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

test('Jeżyce preserves matched observations and leaves other heights and guessed roofs derived', async () => {
  const { district } = await import('../examples/poznan/architecture.js');
  const { pack } = await import('../examples/poznan/pack.js');
  const data = JSON.parse(readFileSync(new URL('../examples/poznan/poznan.json', import.meta.url), 'utf8'));
  const overlay = JSON.parse(readFileSync(new URL('../examples/poznan/observations.json', import.meta.url), 'utf8'));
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
  const street = byKey.get('w37059301');
  assert.equal(street.faces.find(f => f.role === 'street').edge, 3);
  assert(street.faces[3].bands[0].pattern.some(b => b.role === 'entrance'));
  assert.equal(street.context, 'core');
  // The snapshot is specific to the exported input. Even a single changed
  // footprint disables the join and changes the release.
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
  const renderer = { replaceTiles() {}, removeTile() {} };
  const stream = await engine.createBuildingStream(renderer, { scene, Buildings });
  try {
    const result = await stream.update(release, { focus: [-83, -204] });
    assert.equal(result.borrowed, 0);
    assert.equal(result.picks.length, original.size);
    for (const p of result.picks) assert.equal(stream.feature(p.path + '/walls').sourceKey, p.sourceKey);
    // The full infrastructure and terrain leave only this fraction of the
    // default renderer's six million corners available to the district.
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
  const { place, cameras } = await import('../examples/buildings/place.js');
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
  const { place, cameras } = await import('../examples/buildings/place.js');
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
