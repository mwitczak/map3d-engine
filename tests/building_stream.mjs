import { test, after } from 'node:test';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { Worker } from 'node:worker_threads';
import { once } from 'node:events';
import * as engine from '../sdk/index.js';
import { Buildings, GeometryLimitError } from '../city/index.js';
import { mapBuildingEvidence as map } from '../osm/index.js';
import { specimen, rectangle } from '../examples/buildings/catalogue.js';
import * as pl from '../buildings-pl/index.js';

await engine.initialize(readFileSync(new URL('../sdk/wasm/map3d_engine_bg.wasm', import.meta.url)));
const scene = { format: 1, generator: 1, seed: 91235, packs: [pl.source()], materials: {}, models: {}, tiles: [] };
const program = await engine.readBuildingProgram(pl.manifest(), scene.packs);
const builder = await engine.createBuildingBuilder({ Buildings, scene });
after(() => { builder.dispose(); program.dispose(); });

const block = (i, x, y = 0, id = i + '/' + x + '/' + y) => specimen(map, i, x, y, id);
async function release(buildings, options = {}, originCm) {
  const site = engine.buildingSite({ buildings, streets: [{ line: [[-1500, -8], [1500, -8]] }] },
    { release: 'r1', frame: 'metric', ...options });
  return engine.buildingRelease(site, await engine.compileBuildings(site, program, scene.seed), { originCm });
}
const seam = [block(11, 243), block(11, 252), block(11, 261), block(11, 270), block(11, 279),
  block(11, 288), block(11, 297), block(11, 306), block(11, 315), block(11, 324)];
const camera = { eye: [0, 0, 1500], target: [0, 0, 0], up: [0, 1, 0], fovY: Math.PI / 3, near: 0.1, far: 5000 };
const highView = { overview: { camera, aspect: 16 / 9 } };
const both = { owners: [[0, 0], [1, 0]], focus: [299, 2], lighting: false };

test('the release infers optional sources from observations and an unavailable layer cannot bias classification', async () => {
  const home = block(7, 0);
  home.evidence = map({ building: 'house' }, { source: 'survey/42', year: 1978 });
  const landCover = () => 'field';
  const ready = await release([home], { landCover });
  assert.deepEqual(ready.revision.evidenceStatus, ['1/ready/ready']);
  const baseline = await release([home]);
  assert.deepEqual(baseline.revision.evidenceStatus, ['1/ready/missing']);
  for (const landStatus of ['missing', 'empty']) {
    const unavailable = await release([home], { landCover, landStatus });
    assert.deepEqual(unavailable.revision.evidenceStatus, ['1/ready/' + landStatus]);
    assert.deepEqual(unavailable.items, baseline.items);
  }
});

class Renderer {
  tiles = new Map();
  transactions = [];
  async replaceTiles(ids, build, { signal, add = [] }) {
    assert.deepEqual(add, ids.filter(id => !this.tiles.has(id)), 'Only previously absent owners are added');
    const next = new Map(this.tiles);
    for (const id of ids) next.set(id, build(id));
    await this.gate?.();
    if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
    if (this.fail) throw this.fail;
    this.tiles = next;
    this.transactions.push(ids);
  }
  removeTile(id) { return this.tiles.delete(id); }
}
async function open(t, options) {
  const renderer = new Renderer();
  const stream = await engine.createBuildingStream(renderer, { scene, Buildings, ...options });
  t.after(() => stream.dispose());
  return { stream, renderer };
}

function header({ packed }) {
  const size = new DataView(packed).getUint32(4, true);
  assert.equal(new TextDecoder().decode(new Uint8Array(packed, 0, 4)), 'M3T1');
  return JSON.parse(new TextDecoder().decode(new Uint8Array(packed, 8, size)).replace(/\0+$/, ''));
}

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

test('screen rays pick the nearest presented walls, projected corners, courtyards and elevated slabs', async t => {
  const { stream } = await open(t);
  const raised = block(3, 10, 30);
  raised.evidence.minHeightCm = { value: 430, origin: 'mapped' };
  const court = block(0, 20, 70);
  court.holes = [rectangle(24, 73, 8, 6)];
  const a = await release([raised, court]);
  const result = await stream.update(a, both);
  const ray = { origin: [28, 0, 5], direction: [0, 7, 0] };
  const close = stream.pickRay(ray, { projections: false });
  assert.deepEqual(close.point, [28, 30, 5]);
  assert.equal(close.distance, 30);
  assert.equal(close.building.key, raised.key);
  const margin = close.building.projection;
  assert.equal(stream.pickRay(ray).distance, 30 - margin);
  assert.equal(stream.pickRay(ray, { far: 20 }), undefined);
  assert.equal(stream.pickRay(ray, { near: 60 }).building.key, court.key);
  assert.equal(stream.pickRay({ ...ray, origin: [28, 0, 4] }).building.key, court.key);
  const graze = stream.pickRay({ ...ray, origin: [10 - margin * 0.6, 0, 8] });
  assert(Math.abs(graze.distance - (30 - margin * 0.8)) < 1e-6);
  assert.equal(stream.pickRay({ origin: [28, 76, 80], direction: [0, 0, -1] }), undefined);
  assert.deepEqual(stream.pickRay({ ...ray, origin: [28, 76, 3] }).point, [28, 79, 3]);
  assert.throws(() => stream.pickRay({ ...ray, direction: [0, 0, 0] }), /ray/);
  await stream.clear();
  assert.equal(stream.pickRay(ray), undefined);
  assert.equal(engine.pickBuildingRay(result.picks, ray).building, close.building);
});

test('the first request and both sides of the detail hysteresis use distance to the expanded parent', async t => {
  for (const [from, distance, expected] of [
    [undefined, 80, 'near'], [undefined, 80.01, 'middle'], [undefined, 300, 'middle'], [undefined, 300.01, 'far'],
    ['middle', 64, 'near'], ['middle', 64.01, 'middle'], ['near', 96, 'near'], ['near', 96.01, 'middle'],
    ['far', 284, 'middle'], ['far', 284.01, 'far'], ['middle', 316, 'middle'], ['middle', 316.01, 'far'],
  ]) assert.equal(engine.buildingDetail(distance, from), expected);

  const { stream, renderer } = await open(t);
  const a = await release([block(4, 250)]);
  const x = a.items[0].pick.bounds[0];
  const present = async d => (await stream.update(a, { ...both, focus: [x - d, 4] })).picks[0];
  const first = await present(79);
  assert.equal(first.detail, 'near');
  assert.equal((await present(91)).detail, 'near');
  assert.equal(renderer.transactions.length, 1);
  assert.equal((await present(96.1)).detail, 'middle');
  assert.equal((await present(320)).detail, 'far');
  assert.equal((await present(70)).detail, 'middle');
  assert.equal((await present(59)).detail, 'near');
  assert.equal(stream.pick([260, 4]).path, first.path);
});

test('half-open grids, negative coordinates, immutable snapshots, source keys and multipart inheritance', async t => {
  const parts = [block(7, 283, 0, 'shell'), block(7, 315, 0, 'shell')];
  for (const [i, p] of parts.entries()) {
    p.part = i;
    p.evidence.sourceKey = 'way/' + (123 + i);
  }
  const whole = [block(17, -303), block(17, -303.01, 40), block(17, -259, 70), block(17, -259.01, 110), ...parts];
  const a = await release(whole);
  const get = x => a.items.find(({ pick }) => pick.key === whole[x].key).pick;
  assert.equal(get(0).owner[0], 0);
  assert.equal(get(1).owner[0], -1);
  assert.equal(get(2).bin[0], -1);
  assert.equal(get(3).bin[0], -2);
  assert(Object.isFrozen(a.items[0].entry.layout.faces[0]));
  assert.throws(() => { a.items[0].entry.outer[0][0] = 4; }, TypeError);
  const { stream } = await open(t);
  const result = await stream.update(a, both);
  const picks = result.picks.filter(p => p.parent === 'shell');
  assert.equal(picks.length, 2);
  assert.equal(picks[0].tile, picks[1].tile);
  assert.deepEqual(picks[0].bin, picks[1].bin);
  assert.equal(stream.pick([286, 6]).sourceKey, 'way/123');
  assert.equal(stream.pick([317, 6]).sourceKey, 'way/124');
});

test('immutable worker snapshots share repeated bands but check each owner and detach the input revision', async () => {
  const site = engine.buildingSite({ buildings: [block(7, 0), block(7, 60)] }, { release: 'r1', frame: 'metric' });
  const compiled = await engine.compileBuildings(site, program, scene.seed);
  const a = engine.buildingRelease(site, compiled);
  assert(Object.isFrozen(a.revision.sources));
  assert(!Object.isFrozen(compiled.revision.sources));
  const buildings = structuredClone(a.items.map(i => i.entry));
  const [first, second] = buildings.map(b => b.layout);
  const shared = first.faces.find(f => f.bands.some(b => b.pattern.some(p => p.attachment))).bands;
  assert(second.faces.some(f => f.bands === shared));
  const key = shared.flatMap(b => b.pattern).find(p => p.attachment).attachment;
  new Buildings({ buildings });
  second.attachments = second.attachments.filter(a => a.key !== key);
  assert.throws(() => new Buildings({ buildings }), /invalid bay attachment/);
  shared[0].nominalBay = 0;
  assert.throws(() => new Buildings({ buildings }), /nominalBay/);
});

test('one charge per bin, unchanged packed geometry in reverse order, removal then reload, ownership across origins', async t => {
  const { stream, renderer } = await open(t);
  const a = await release(seam);
  const first = await stream.update(a, both);
  assert.equal(first.owners.length, 2);
  assert.equal(first.picks.length, seam.length);
  assert.equal(first.bins.length, 2);
  assert.equal(first.bins.find(b => b.id === '1,0').fragments, 2);
  assert.equal(first.bins.reduce((n, b) => n + b.corners, 0), first.corners);
  const tiles = renderer.tiles;
  const features = [...tiles.values()].flatMap(t => header(t).meshes.map(m => m.id));
  assert.equal(new Set(features).size, features.length);
  assert(features.every(id => stream.feature(id)?.archetype === 'house.row'));
  const r = await stream.update(a, { ...both, owners: [[1, 0]] });
  assert.equal(renderer.tiles.size, 1);
  assert.equal(stream.pick([244, 4]), undefined);
  assert.equal(r.picks.length, 4);
  const again = await stream.update(await release([...seam].reverse()), { ...both, owners: [...both.owners].reverse() });
  assert.deepEqual(renderer.tiles, tiles);
  assert.deepEqual(first.picks, again.picks);
  const shift = [60000, -12500];
  const moved = await stream.update(await release(seam, {}, shift), { ...both, focus: [-301, 127] });
  const normalize = s => s.picks.map(p => [p.path, p.tile, p.detail, p.key, p.owner, p.bin]);
  assert.deepEqual(normalize(first), normalize(moved));
  assert.equal(stream.pick([244 - 600, 4 + 125]).sourceKey, first.picks[0].sourceKey);
});

test('alternating source IDs stay contiguous per owner in the global draw order', async t => {
  const a = await release(Array.from({ length: 60 }, (_, i) =>
    block(7, i % 2 ? 270 : 310, 12 * Math.floor(i / 2) - 180, 'way/' + (600 + i))));
  const { stream, renderer } = await open(t);
  const s = await stream.update(a, both);
  const order = [...renderer.tiles].flatMap(([owner, tile]) => header(tile).meshes.map(m => [m.id, owner])).sort();
  const runs = order.filter(([, owner], i) => order[i - 1]?.[1] !== owner);
  assert.equal(runs.length, 2);
  const detail = await stream.update(a, highView);
  assert.deepEqual(detail.picks.map(p => p.path).sort(), s.picks.map(p => p.path).sort());
});

test('two actual worker threads and the synchronous fallback transfer the same packed tile bytes', async t => {
  const workers = Array.from({ length: 2 }, () => new Worker(new URL('workers/buildings.mjs', import.meta.url),
    { workerData: scene, execArgv: [] }));
  t.after(() => Promise.all(workers.map(w => w.terminate())));
  const jobs = [];
  const remote = await open(t, { build: async job => {
    const worker = workers[jobs.length % 2];
    jobs.push(job);
    const message = once(worker, 'message');
    worker.postMessage(job);
    return (await message)[0];
  } });
  const local = await open(t);
  const a = await release(seam);
  const [one, two] = await Promise.all([local.stream.update(a, both), remote.stream.update(a, both)]);
  assert.equal(jobs.length, 2);
  assert(jobs.every(j => Object.isFrozen(j.revision) && j.neighbours.every(n => !n.layout.attachments.length)));
  assert.deepEqual(one.picks, two.picks);
  assert.deepEqual(one.bins, two.bins);
  assert.deepEqual(local.renderer.tiles, remote.renderer.tiles);
});

test('removal cancels a late build even with a worker ignoring the signal', async t => {
  const wait = deferred(), started = deferred(), done = deferred();
  let hold = false;
  const { stream, renderer } = await open(t, { build: async job => {
    if (hold) { started.resolve(); await wait.promise; }
    const result = builder.build(job);
    if (hold) done.resolve();
    return result;
  } });
  const a = await release([block(4, 230)]);
  await stream.update(a, both);
  hold = true;
  const stale = stream.update(a, { ...both, focus: [0, 0] });
  await started.promise;
  const cancelled = assert.rejects(stale, { name: 'AbortError' });
  await stream.update(a, { owners: [] });
  await cancelled;
  wait.resolve();
  await done.promise;
  assert.equal(stream.presented.picks.length, 0);
  assert.equal(renderer.tiles.size, 0);
  assert.equal(renderer.transactions.length, 2);
});

test('until a complete replacement commits, contacts, picks and buffers stay on the original release', async t => {
  const { stream, renderer } = await open(t);
  const a = await release(seam);
  const b = await release([block(3, 312)], { release: 'r2', landStatus: 'empty', registerStatus: 'empty' });
  const first = await stream.update(a, both);
  const tiles = renderer.tiles;
  const wait = deferred(), started = deferred();
  renderer.gate = async () => { started.resolve(); await wait.promise; };
  renderer.fail = new RangeError('Injected transfer failure');
  const next = stream.update(b, both);
  await started.promise;
  assert.equal(stream.presented, first);
  assert.equal(stream.pick([245, 4]).key, seam[0].key);
  assert(first.owners.every(o => o.cost.contacts > 0));
  wait.resolve();
  await assert.rejects(next, /Injected transfer failure/);
  assert.equal(stream.presented, first);
  assert.equal(renderer.tiles, tiles);
  renderer.fail = null;
  const final = await stream.update(b, both);
  assert.equal(renderer.transactions.length, 2);
  assert.equal(renderer.transactions.at(-1).length, 2);
  assert.equal(final.revision.sourceRelease, 'r2');
  assert.equal(stream.pick([245, 4]), undefined);
  assert.equal(stream.pick([315, 4]).archetype, 'panel.low');
  assert.equal(final.picks.length, 1);
  assert.equal(renderer.tiles.size, 1);
});

test('a new source revision supersedes a pending detail upload and records missing, empty and ready inputs separately', async t => {
  const { stream, renderer } = await open(t);
  const a = await release(seam);
  const b = await release(seam, { landStatus: 'empty', registerStatus: 'empty', release: 'r2' });
  const c = await release(seam, { landStatus: 'ready', registerStatus: 'ready', release: 'r3' });
  const first = await stream.update(a, both);
  const tiles = renderer.tiles, wait = deferred(), started = deferred();
  renderer.gate = async () => { started.resolve(); await wait.promise; };
  const stale = stream.update(a, { ...both, focus: [-500, 0] });
  await started.promise;
  const cancelled = assert.rejects(stale, { name: 'AbortError' });
  const ready = stream.update(b, both);
  wait.resolve();
  await cancelled;
  const second = await ready;
  assert.deepEqual(renderer.tiles, tiles);
  assert.equal(renderer.transactions.length, 2);
  assert.notDeepEqual(first.revision.evidenceStatus, second.revision.evidenceStatus);
  const third = await stream.update(c, both);
  assert.notDeepEqual(second.revision.evidenceStatus, third.revision.evidenceStatus);
  assert.deepEqual(first.picks, third.picks);
  assert.deepEqual(renderer.tiles, tiles);
});

test('exact picks reject holes and overhead passages, broad picks and cutaway include balcony reach', async t => {
  const { stream } = await open(t);
  const court = block(0, 140);
  court.holes = [rectangle(143, 4, 7, 5)];
  const raised = block(6, 40);
  raised.evidence.minHeightCm = { value: 430, origin: 'mapped' };
  const slab = block(3, 0, 50, 'a/b~services/0');
  const a = await release([court, raised, slab]);
  const s = await stream.update(a, both);
  assert.equal(stream.pick([145, 5]), undefined);
  assert.equal(stream.pick([142, 5]).key, court.key);
  assert.equal(stream.pick([45, 5, 3.9]), undefined);
  assert.equal(stream.pick([45, 5, 4.4]).key, raised.key);
  const p = s.picks.find(p => p.key === slab.key);
  assert(p.projection > 1);
  const outside = [24, 50 - p.projection + 0.02];
  assert.equal(stream.pick(outside).key, slab.key);
  assert.equal(stream.pick(outside, { projections: false }), undefined);
  assert.equal(stream.feature(p.path + '/0/rails'), p);
  assert(stream.cutaway({ eye: [52, outside[1], 9], cutaway: { center: [4, outside[1], 2], radius: 0.05 } }).includes(p));
  assert.equal(stream.cutaway({ eye: [52, 45, 9], cutaway: { center: [4, 45, 2], radius: 0.05 } }).length, 0);
  const far = await stream.update(a, { ...both, focus: [800, 0] });
  assert.equal(stream.pick(outside).key, slab.key);
  assert.equal(far.picks.find(r => r.key === slab.key).detail, 'far');
});

test('bad worker identity, corrupted accounting and unknown material references cannot trigger detail fallback', async t => {
  const a = await release([block(4, 12)]);
  const { stream, renderer } = await open(t, { build: job => ({ ...builder.build(job), generation: -1 }) });
  await assert.rejects(stream.update(a, both), /Stale building worker/);
  assert.equal(renderer.transactions.length, 0);
  const { stream: invalid } = await open(t, { build: job => {
    const result = builder.build(job);
    result.cost.gpuBytes = 1;
    return result;
  } });
  await assert.rejects(invalid.update(a, both), /cost mismatch/);
  const { stream: wrong } = await open(t, { build: job => {
    const task = structuredClone(job);
    task.entries[0].layout.wallMaterial = 'missing';
    return builder.build(task);
  } });
  await assert.rejects(wrong.update(a, both), e => !(e instanceof engine.BuildingBudgetError) && /material/i.test(String(e)));
  const changed = structuredClone(a);
  changed.revision.packHash = 'unloaded';
  await assert.rejects(invalid.update(changed, both), /matching scene/);
});

test('a split bin charges its mandatory shells once and needs explicit bounded overflow', async t => {
  const a = await release([block(3, 260), block(4, 330)]);
  const limits = { binCorners: 59 };
  const { stream, renderer } = await open(t, { limits });
  await assert.rejects(stream.update(a, both), e => e instanceof engine.BuildingBudgetError &&
    e.id === '1,0' && e.required === 60 && e.limit === 59);
  assert.equal(renderer.tiles.size, 0);
  const { stream: pooled } = await open(t, { limits, overflow: { corners: 1, bytes: 28 } });
  const s = await pooled.update(a, both);
  assert.equal(s.corners, 60);
  assert.equal(s.borrowed, 1);
  assert.equal(s.bins[0].fragments, 2);
  assert(s.picks.every(p => p.reduction === 10));
  const { stream: bounded } = await open(t, { limits: { binCorners: 52 }, overflow: { corners: 2000, bytes: 90000 } });
  await assert.rejects(bounded.update(a, both), engine.BuildingBudgetError);
});

test('budget reconciliation charges both worker attempts but never charges an older generation', async t => {
  const a = await release([block(0, 20)]);
  const { stream: wide } = await open(t);
  const full = await wide.update(a, both);
  const calls = [];
  const { stream } = await open(t, { limits: { corners: full.corners - 1 }, build(job) {
    calls.push(job.generation);
    return { ...builder.build(job), timings: { geometry: 3, lighting: 4, packing: 5 }, lightCached: calls.length > 1 };
  } });
  assert.equal(stream.preparationMs, 0);
  const fitted = await stream.update(a, both);
  assert.deepEqual(calls, [1, 1]);
  assert.deepEqual(fitted.owners[0].timings, { geometry: 6, lighting: 8, packing: 10 });
  assert.equal(fitted.owners[0].lightCached, false);
  const before = stream.preparationMs;
  assert(before > 0);
  const same = await stream.update(a, both);
  assert(!same.owners[0].changed);
  assert.deepEqual(calls, [1, 1]);
  assert(stream.preparationMs > before);
  const less = await stream.update(a, { ...both, reserved: { corners: 6000000 - fitted.corners + 1 } });
  assert.deepEqual(calls, [1, 1, 3]);
  assert.deepEqual(less.owners[0].timings, { geometry: 3, lighting: 4, packing: 5 });
  assert.equal(less.owners[0].lightCached, true);
});

test('admission follows static edits, reuses the fitted set, and releases a temporary reservation', async t => {
  const a = await release([block(0, 20)]);
  let builds = 0;
  const { stream, renderer } = await open(t, { limits: { sceneCorners: 6000 },
    build(job) { builds++; return builder.build(job); } });
  const first = await stream.update(a, both);
  let background = 6000 - first.corners + 1;
  renderer.tileCorners = () => background + stream.presented.corners;
  renderer.tileMemory = () => ({ liveBytes: 12345 + stream.presented.bytes });
  const fitted = await stream.update(a, both);
  assert(fitted.corners < first.corners && fitted.corners >= first.bins[0].mandatory);
  assert.equal(fitted.other.corners, background);
  assert.equal(fitted.picks[0].key, first.picks[0].key);
  const before = builds;
  const same = await stream.update(a, both);
  assert.equal(builds, before);
  assert.equal(same.corners, fitted.corners);
  assert.equal(same.staged, 0);
  background = 6001 - first.bins[0].mandatory;
  await assert.rejects(stream.update(a, { ...both, reserved: { corners: 0 } }),
    e => e instanceof engine.BuildingBudgetError && e.resource === 'scene corners');
  assert.equal(stream.presented, same);
  background = 6000 - first.corners;
  const next = await stream.update(a, both);
  assert.equal(next.corners + next.other.corners, 6000);
  assert.equal(next.other.bytes, 12345);
  assert.deepEqual(next.picks, first.picks);
  assert.equal(renderer.transactions.length, 3);
});

test('all owners share the global corner ceiling in canonical order, including split bins', async t => {
  const a = await release([block(3, -120), block(1, 268), block(4, 346), block(6, 740)]);
  const wide = await open(t);
  const view = { ...both, focus: [0, 0] };
  const costs = await wide.stream.update(a, view);
  const minimum = costs.bins.reduce((sum, b) => sum + b.mandatory, 0);
  assert(costs.bins.some(b => b.fragments === 2));
  assert(costs.corners > minimum);
  for (const ceiling of [costs.corners - 1, Math.floor((costs.corners + minimum) / 2), minimum]) {
    const narrow = await open(t, { limits: { corners: ceiling } });
    const fitted = await narrow.stream.update(a, { ...view, owners: [...view.owners].reverse() });
    assert(fitted.corners <= ceiling && fitted.corners >= minimum);
    assert.equal(fitted.picks.length, 4);
    const same = await wide.stream.update(a, { ...view, reserved: { corners: 6000000 - ceiling } });
    assert.deepEqual(same.picks, fitted.picks);
    assert.equal(same.corners, fitted.corners);
    for (const [id, tile] of narrow.renderer.tiles) assert.deepEqual(tile.packed, wide.renderer.tiles.get(id).packed);
  }
});

test('a dense owner reduces detail without losing one occupied footprint or spending the reserved static budget', async t => {
  const a = await release(Array.from({ length: 28 }, (_, i) => block(3, 4 + 61 * (i % 4), 8 + Math.floor(i / 4) * 32)));
  const { stream } = await open(t, { limits: { binCorners: 3600, sceneCorners: 6000 } });
  const s = await stream.update(a, both);
  assert(s.corners >= 28 * 30 && s.corners <= 3600);
  assert.equal(s.picks.length, 28);
  assert(s.picks.some(p => p.reduction > 0));
  await assert.rejects(stream.update(a, { ...both, reserved: { corners: 5999 } }),
    e => e instanceof engine.BuildingBudgetError && e.resource === 'scene corners');
  assert.equal(stream.presented, s);
  const { stream: small } = await open(t, { limits: { peakBytes: s.bytes + 1, binCorners: 3600 } });
  const before = await small.update(a, both);
  await assert.rejects(small.update(a, { ...both, focus: [750, 0] }),
    e => e instanceof engine.BuildingBudgetError && e.resource === 'replacement bytes');
  assert.equal(small.presented, before);
});


test('downward, oblique and horizon-clipped views use the ground intersection at the geographic origin', () => {
  const view = engine.buildingOverview(camera, 16 / 9);
  const [a, b, c, d] = view.bounds;
  assert(Math.abs(c - a - 3079.2014) < 0.001 && Math.abs(d - b - 1732.0508) < 0.001);
  assert.equal(view.bins.length, 112);
  const shifted = engine.buildingOverview(camera, 16 / 9, { originCm: [25600, -51200] });
  assert.deepEqual(shifted.bins, view.bins.map(([x, y]) => [x + 1, y - 2]));
  const tilted = { ...camera, target: [0, 1500, 0] };
  const full = engine.buildingOverview(tilted, 16 / 9);
  const clipped = engine.buildingOverview(tilted, 16 / 9, { maxDistance: 2300 });
  assert(full.bounds[1] > 0 && full.bounds[3] > 3000 && clipped.bounds[3] < 2000);
  assert(full.bins.length > clipped.bins.length && clipped.bins.length > 0);
  assert.equal(engine.buildingOverview({ ...camera, target: [0, 0, 2500] }, 1).bins.length, 0);
  assert.equal(engine.buildingOverview({ ...camera, far: 1400 }, 1).bins.length, 0);
  assert.throws(() => engine.buildingOverview({ ...camera, up: [0, 0, 1] }, 1), /Degenerate/);
  assert.throws(() => engine.buildingOverview({ ...camera, fovY: 3.13 }, 1), /4096/);
});

test('only an identified geometry limit permits a retry with less detail', async t => {
  const limit = new GeometryLimitError('full');
  assert.equal(limit.name, 'RangeError');
  assert.equal(limit.code, 'MAP3D_GEOMETRY_LIMIT');
  const malformed = new RangeError('Bad geometry');
  let failure = limit;
  class Provider extends Buildings {
    geometry(name, options) {
      if ([...options.members.values()].some(p => p.reduction === 0)) throw failure;
      return super.geometry(name, options);
    }
  }
  const { stream } = await open(t, { Buildings: Provider });
  const view = { owners: [[0, 0]], lighting: false };
  const ok = await stream.update(await release([block(12, 0)]), view);
  assert.equal(ok.picks[0].reduction, 1);
  failure = malformed;
  await assert.rejects(stream.update(await release([block(12, 1)]), view), error => error === malformed);
  assert.strictEqual(stream.presented, ok);
});

test('a custom geometry provider receives explicit shell limits and aerial controls', async t => {
  const seen = [];
  class Provider extends Buildings {
    geometry(name, options) {
      assert(Number.isSafeInteger(options.limit) && Number.isSafeInteger(options.poseLimit));
      if (options.overview) {
        assert.equal(options.limit, 6000000);
        assert.equal(options.poseLimit, 0);
        assert.equal(options.landmarks, options.overviewTolerance === 0);
        seen.push(options.overviewTolerance);
      }
      return super.geometry(name, options);
    }
  }
  const { stream } = await open(t, { Buildings: Provider });
  const a = await release([block(12, 0)]);
  await stream.update(a, { owners: [[0, 0]], lighting: false });
  await stream.update(a, highView);
  assert.deepEqual(seen, [0]);
});

test('panning reuses the same aerial picks but updates the frustum and replaces an equal-size selection', async t => {
  const a = await release([block(12, -1480, 0, 'west'), block(12, 100, 0, 'middle'), block(12, 1610, 0, 'east')]);
  const { stream, renderer } = await open(t);
  const pan = x => ({ overview: { ...highView.overview, camera: { ...camera, eye: [x, 0, 1500], target: [x, 0, 0] } } });
  const first = await stream.update(a, pan(0));
  const drift = await stream.update(a, pan(10));
  assert.notDeepEqual(drift.cover.polygon, first.cover.polygon);
  assert.strictEqual(drift.picks[0], first.picks[0]);
  assert.equal(drift.staged, 0);
  assert.equal(renderer.transactions.length, 1);
  const east = await stream.update(a, pan(250));
  assert.deepEqual(east.picks.map(p => p.key).sort(), ['east', 'middle']);
  assert.deepEqual(first.picks.map(p => p.key).sort(), ['middle', 'west']);
  assert.equal(renderer.transactions.length, 2);
  const local = a.items.find(it => it.pick.key === 'west').pick.owner;
  const mixed = await stream.update(a, { ...pan(250), owners: [local] });
  assert.equal(mixed.picks.length, 3);
  assert.deepEqual(mixed.picks.filter(p => !p.overview).map(p => p.key), ['west']);
});

test('aerial rendering covers every mapped settlement, retains a crossing footprint and coalesces four by four', async t => {
  const sites = [];
  for (const x of [-1535, -1310, -510, -82, 6, 290, 752, 1150, 1532])
    for (const y of [-860, -695, -10, 658, 858]) sites.push(block(12, x, y));
  // The anchor of this whole hall is outside the frustum, but one end is in it.
  sites.push(block(24, 1536, 40, 'edge'));
  sites.push(block(3, 2020, 20, 'offscreen'));
  const a = await release(sites);
  const { stream, renderer } = await open(t);
  const s = await stream.update(a, highView);
  assert.deepEqual(s.picks.map(p => p.key).sort(), sites.filter(b => b.key !== 'offscreen').map(b => b.key).sort());
  assert.equal(s.picks.length, new Set(s.picks.map(p => p.key)).size);
  assert(s.picks.every(p => p.overview && p.tile.endsWith('/' + p.bin.map(n => Math.floor(n / 4)).join('/'))));
  assert(s.owners.length < s.bins.length && s.owners.length <= 8);
  assert(s.bins.every(b => b.corners <= 3000 && b.contacts === 0 && b.poses === 0));
  for (const tile of renderer.tiles.values()) {
    const data = header(tile);
    assert.equal(data.light, undefined);
    assert(data.meshes.every(m => /\/(roof|walls)$/.test(m.id)));
    assert(data.meshes.every(m => stream.feature(m.id)));
  }
  const combined = await stream.update(a, { ...highView, owners: [[0, 0]], lighting: false });
  assert.equal(s.picks.length, combined.picks.length);
  assert(combined.picks.some(p => !p.overview && p.detail === 'near'));
  assert(combined.picks.some(p => p.overview));
  assert.deepEqual(combined.picks.map(p => p.path).sort(), s.picks.map(p => p.path).sort());
  assert.equal(combined.owners.length, renderer.tiles.size);
});

test('a 64 m halo supplies primary shells and material lighting across a 256 m edge, independent of detail', async t => {
  const homes = [block(7, 235), block(4, 257), block(12, 316), block(12, 321)];
  const a = await release(homes);
  const seen = [];
  const { renderer, stream } = await open(t, { grid: 256, build(job) { seen.push(job); return builder.build(job); } });
  const first = await stream.update(a, { owners: [[0, 0]], focus: [250, 5] });
  assert.equal(first.picks.length, 1);
  assert.equal(seen[0].neighbours.length, 2);
  assert(seen[0].neighbours.every(p => !p.layout.attachments.length));
  const tile = [...renderer.tiles.values()][0];
  const { light } = header(tile);
  assert.deepEqual(light.at, [0, 0]);
  const cells = light.columns * light.rows, size = 4 * cells + Math.ceil(15 * cells / 4) * 4;
  const full = new Buildings({ buildings: a.items.map(item => item.entry) }).light([0, 0, 256, 256], { materials: program.materials });
  const bytes = engine.packTile({ id: 'plain', meshes: [], instances: [], light: full });
  assert.deepEqual(tile.packed.slice(-size), bytes.slice(-size));
  const middle = await stream.update(a, { owners: [[0, 0]], focus: [98, 3] });
  assert.equal(middle.picks[0].detail, 'middle');
  assert.equal(first.owners[0].lightCached, false);
  assert.equal(middle.owners[0].lightCached, true);
  assert.deepEqual([...renderer.tiles.values()][0].packed.slice(-size), bytes.slice(-size));
  assert(builder.lightCacheBytes >= 19 * cells && builder.lightCacheBytes <= 12 * 1024 ** 2);
  for (const change of [
    job => { job.entries[0].layout.wallMaterial = 'bp.brick'; },
    job => { job.neighbours.pop(); },
    job => { job.neighbours[0].roof.height += 0.25; },
  ]) {
    const job = structuredClone(seen[0]);
    change(job);
    assert.equal(builder.build(job).lightCached, false);
  }
});

test('tier caps, error paths, stable model picks, no-op updates and clean shutdown', async t => {
  const { bins: { near, middle, far, overview } } = engine.buildingBudget('medium');
  assert.deepEqual(near, { corners: 90000, contacts: 2048, poses: 128, bytes: 2593728 });
  assert.deepEqual([middle.corners, far.corners, overview.corners], [24000, 9000, 3000]);
  const ultra = engine.buildingBudget('ultra');
  assert.deepEqual(Object.values(ultra.bins).map(b => b.corners), [144000, 42000, 12000, 6000]);
  assert.throws(() => engine.buildingBudget('unknown'), /tier/);
  const { stream, renderer } = await open(t);
  const a = await release(Array.from({ length: 5 }, (_, i) => block(24, 5 + i % 2 * 90, 5 + Math.floor(i / 2) * 51)));
  const opts = { focus: [85, 60], owners: [[0, 0]], lighting: false };
  await stream.update(a, opts);
  const tile = header([...renderer.tiles.values()][0]);
  assert.equal(tile.instances.length, 35);
  for (const item of tile.instances) assert(stream.feature(item.id));
  const again = await stream.update(a, opts);
  assert.equal(again.staged, 0);
  assert.equal(renderer.transactions.length, 1);
  const cancelled = new AbortController();
  cancelled.abort();
  await assert.rejects(stream.update(a, { ...opts, signal: cancelled.signal }), { name: 'AbortError' });
  assert.equal(stream.presented, again);
  await stream.clear();
  assert.equal(renderer.tiles.size, 0);
  await stream.dispose();
  await assert.rejects(stream.update(a, opts), /disposed/);
});

test('a worker retaining the last detail still reproduces a cold build after transfer, budget and plan changes', async t => {
  const local = await engine.createBuildingBuilder({ Buildings, scene });
  t.after(() => local.dispose());
  const jobs = [];
  const { stream } = await open(t, { grid: 600, build(job) { jobs.push(job); return local.build(job); } });
  const a = await release([block(4, 20), block(12, 118), block(10, -70)]);
  for (const focus of [[23, 3], [150, 2], [30, 70]])
    await stream.update(a, { owners: [[0, 0]], focus, lighting: false });
  assert(jobs.length >= 2);
  const cold = async job => {
    const other = await engine.createBuildingBuilder({ Buildings, scene });
    try { return other.build(job); } finally { other.dispose(); }
  };
  const last = structuredClone(jobs.at(-1));
  last.entries[0].layout.wallMaterial = 'bp.brick';
  const low = structuredClone(last);
  for (const bin of low.bins) bin.limit = 200;
  for (const job of [...jobs, low, last, last, ...jobs.reverse()]) {
    const answer = local.build(structuredClone(job));
    assert(local.cachedCorners >= answer.cost.logicalCorners && local.cachedCorners <= 240000);
    const received = structuredClone(answer, { transfer: [answer.packed] });
    const check = await cold(job);
    assert.deepEqual(received.cost, check.cost);
    assert.deepEqual(received.packed, check.packed);
    assert.deepEqual(received.accounting, check.accounting);
  }
  local.dispose();
  assert.equal(local.lightCacheBytes, 0);
  assert.equal(local.cachedCorners, 0);
});

test('warm ownership honours changed focus, lighting, release and explicit cell membership', async t => {
  const jobs = [];
  const { stream } = await open(t, { grid: 256, build(job) { jobs.push(job); return builder.build(job); } });
  const source = [block(7, 235), block(12, 275)];
  const a = await release(source);
  const initial = { owners: [[0, 0]], focus: [248, 0] };
  const close = await stream.update(a, initial);
  const same = await stream.update(a, { ...initial, focus: [247, 0] });
  assert.strictEqual(close.picks[0], same.picks[0]);
  const far = await stream.update(a, { ...initial, focus: [0, 0] });
  assert.equal(close.picks[0].requested, 'near');
  assert.equal(far.picks[0].requested, 'middle');
  assert(Object.isFrozen(far.picks[0]) && Object.isFrozen(close.picks[0]));
  const [first, second] = jobs;
  assert.strictEqual(second.neighbours, first.neighbours);
  assert.strictEqual(second.entries, first.entries);
  assert.equal(first.neighbours.length, 1);
  assert.equal(first.bins[0].members[0].detail, 'near');
  assert.equal(second.bins[0].members[0].detail, 'middle');
  assert.notEqual(first.revision.detailPlanRevision, second.revision.detailPlanRevision);
  await stream.update(a, { ...initial, lighting: false });
  assert.equal(jobs.at(-1).neighbours.length, 0);
  assert(!jobs.at(-1).lightBounds);
  await stream.update(a, { ...initial, owners: [[1, 0]] });
  assert.equal(stream.presented.picks[0].key, source[1].key);
  const b = await release([block(10, 178)]);
  await stream.update(b, initial);
  assert.equal(jobs.at(-1).neighbours.length, 0);
  assert.equal(stream.presented.picks[0].key, b.items[0].pick.key);
});

test('a generated ring retains a neighbouring owner for a long hall across its edge', async t => {
  const { stream } = await open(t);
  const a = await release([{ key: 'works', outer: rectangle(236, 10, 324, 42),
    evidence: map({ building: 'industrial', height: '8', 'roof:shape': 'flat' }) }, block(7, 905)]);
  const automatic = await stream.update(a, { focus: [285, 20], radius: 0, lighting: false });
  assert.equal(automatic.picks.length, 1);
  assert.deepEqual(stream.pick([255, 18]).owner, [1, 0]);
  assert.equal(stream.pick([550, 18]).tile, 'buildings/600/1/0');
  assert.equal(automatic.bins.length, 1);
  assert.equal(automatic.bins[0].id, '1,0');
  assert.equal(automatic.bins[0].corners, automatic.corners);
  const explicit = await stream.update(a, { focus: [285, 20], owners: [[0, 0]], lighting: false });
  assert.equal(explicit.picks.length, 0);
});

test('a dense 600 m owner commits its buffers together and preserves every occupied light cell', async t => {
  const { stream, renderer } = await open(t);
  const homes = Array.from({ length: 128 }, (_, i) => ({
    key: 'cabin/' + i, outer: rectangle((i % 16 - 8) * 9 + 1, (Math.floor(i / 16) - 4) * 11 + 2, 6, 6),
    evidence: map({ building: 'house', height: '6.5', 'roof:shape': 'gabled' }),
  }));
  const a = await release(homes);
  const shown = await stream.update(a, { focus: [0, 0], radius: 0 });
  assert.deepEqual([...new Set(shown.owners.map(o => o.owner))], ['buildings/600/0/0']);
  assert.equal(shown.picks.length, 128);
  assert(shown.bins.every(b => b.fragments === 1));
  assert.equal(renderer.transactions.length, 1);
  assert.equal(renderer.transactions[0].length, 4);
  const full = new Buildings({ buildings: a.items.map(item => item.entry) }).light([-300, -300, 300, 300],
    { materials: program.materials });
  const observed = new Set();
  for (const tile of renderer.tiles.values()) {
    const { light: { at, columns, rows } } = header(tile), n = columns * rows;
    const bytes = new Uint8Array(tile.packed.slice(-Math.ceil(n * 19 / 4) * 4));
    const z = new DataView(bytes.buffer);
    for (let j = 0; j < n; ++j) {
      const row = at[1] + Math.floor(j / columns) - full.at[1];
      const index = row * full.columns + j % columns + at[0] - full.at[0];
      if (Number.isNaN(z.getFloat32(j * 4, true))) continue;
      assert(!observed.has(index));
      observed.add(index);
      assert.equal(z.getFloat32(j * 4, true), Math.fround(full.ground[index]));
      for (let k = 0; k < 3; ++k) assert.equal(bytes[4 * n + 3 * j + k], full.walls[3 * index + k]);
      for (let k = 0; k < 12; ++k) assert.equal(bytes[7 * n + 12 * j + k], full.sky[12 * index + k]);
    }
  }
  assert.equal(observed.size, full.ground.filter(z => z !== null).length);
  assert(observed.size < full.ground.length / 4);
  const moved = await stream.update(a, { focus: [58, 0], radius: 0 });
  assert.equal(moved.owners.filter(o => o.changed).length, 2);
  assert.deepEqual(moved.picks.map(p => p.path), shown.picks.map(p => p.path));
  assert.equal(renderer.transactions.length, 2);
  assert.equal(renderer.transactions.at(-1).length, 2);
});

test('the scene pins companion hashes and priorities in both builder and stream, regardless of input order', async t => {
  const companion = await engine.packSource(JSON.stringify({ format: 1, id: 'second', version: '2', materials: {}, models: {} }), 1);
  const packs = [pl.source(), companion];
  const site = engine.buildingSite({ buildings: [block(7, 18)] }, { frame: 'survey', release: 'author' });
  const compile = async sources => {
    const p = await engine.readBuildingProgram(pl.manifest(), sources);
    try { return engine.buildingRelease(site, await engine.compileBuildings(site, p, scene.seed)); }
    finally { p.dispose(); }
  };
  const active = await compile(packs);
  packs.reverse();
  assert.deepEqual(await compile(packs), active);
  const wrong = await compile([{ ...companion, priority: 3 }, pl.source()]);
  const { stream } = await open(t, { scene: { ...scene, packs } });
  await stream.update(active, both);
  await assert.rejects(stream.update(wrong, both), /matching scene/);
  const { stream: remote } = await open(t, { scene: { ...scene, packs }, build: builder.build });
  await assert.rejects(remote.update(active, both), /matching scene/);
  const { stream: regular } = await open(t);
  await assert.rejects(regular.update(active, both), /matching scene/);
});
