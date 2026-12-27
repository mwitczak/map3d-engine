import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as engine from '../sdk/index.js';
import { mapBuildingEvidence as map } from '../osm/index.js';
import { Buildings, GeometryLimitError } from '../city/index.js';
import { catalogueCity, specimen, rectangle } from '../examples/buildings/catalogue.js';
import * as pl from '../buildings-pl/index.js';

await engine.initialize(readFileSync(new URL('../sdk/wasm/map3d_engine_bg.wasm', import.meta.url)));
const source = pl.source(), seed = 20261220;
const program = await engine.readBuildingProgram(pl.manifest(), [source]);
const scene = { format: 1, generator: 1, seed, packs: [source], materials: {}, models: {}, tiles: [] };
const meter = await engine.createGeometryMeter(scene);
const measured = ({ meshes, instances }) => meter.measure({ id: 'check', meshes, instances });
async function entries(buildings, streets = []) {
  const site = engine.buildingSite({ buildings, streets }, { release: 'layout', frame: 'fixed' });
  return engine.buildingEntries(site, await engine.compileBuildings(site, program, seed));
}
const halls = n => Array.from({ length: n }, (_, i) => specimen(map, 24, 5 + i % 2 * 90, 5 + Math.floor(i / 2) * 51, 'h' + i));

const matching = (g, role) => g.meshes.filter(m => m.id.endsWith('/' + role));
const points = (g, role) => matching(g, role).flatMap(m => m.vertices);
const draws = ({ ranges: { building, ground, model } }) => building + ground + model;
const close = (x, y) => assert(Math.abs(x - y) < 1e-5, x + ' should equal ' + y);
const build = (b, opts) => new Buildings({ buildings: [b] }).geometry('check', opts);

test('the renderer accounts for every catalogue corner including roofs, parapets, doors and returns', async () => {
  const { buildings, streets } = catalogueCity(map, 300);
  for (const b of await entries(buildings, streets)) {
    for (const detail of ['near', 'middle', 'far']) {
      const g = build(b, { detail });
      const cost = measured(g);
      assert.equal(cost.logicalCorners, g.corners, b.key);
      assert.equal(cost.meshCorners, g.corners);
      assert.equal(cost.panels, matching(g, 'window-grid').reduce((n, m) => n + m.indices.length / 6, 0));
      assert.equal(cost.gpuBytes, g.corners * 28 + cost.contacts * 36);
      assert(cost.contacts >= 4);
      assert(draws(cost) <= (detail === 'near' ? 4 : 2), b.key);
    }
  }
});

test('a dense keyed facade batch shares one mesh pipeline without changing legacy specialization', async () => {
  const city = new Buildings({ buildings: await entries(halls(8)) });
  const tile = city.geometry('dense');
  const legacy = measured({ ...tile, meshes: tile.meshes.map(m => ({
    ...m, id: m.id.replace(/\/~grid1-[a-f0-9]{8}\//, '/'),
  })) });
  const current = measured(tile);
  assert(current.meshCorners > 4 * 1536 && current.panels > 0);
  assert.equal(current.ranges.building, 1);
  assert.equal(current.ranges.ground, 0);
  assert(legacy.ranges.ground > 0);
  assert.deepEqual({ ...legacy, ranges: undefined, packedBytes: undefined },
    { ...current, ranges: undefined, packedBytes: undefined });
});

test('one shared equipment draw displaces one mesh draw with less memory and no spurious feet', async () => {
  const b = new Buildings({ buildings: await entries(halls(5)) });
  const a = b.geometry('check'), c = b.geometry('check', { poseLimit: 35 });
  const plain = measured(a), shared = measured(c);
  assert.equal(plain.poses, 0);
  assert.equal(shared.poses, 35);
  assert.equal(shared.modelCorners, 35 * 96);
  assert.equal(shared.logicalCorners, c.corners);
  assert.equal(plain.logicalCorners, a.corners);
  assert.equal(shared.contacts, plain.contacts);
  assert.equal(plain.contacts, 20);
  assert.equal(shared.ranges.model, 1);
  assert.equal(draws(shared), draws(plain));
  assert.equal(shared.gpuBytes, shared.meshCorners * 28 + 35 * 48 + shared.contacts * 36);
  assert(shared.gpuBytes + meter.sharedModelBytes < plain.gpuBytes * 0.65);
  assert(shared.packedBytes < plain.packedBytes);
  assert.deepEqual(b.geometry('check', { poseLimit: 34 }), a);
  assert.deepEqual(b.geometry('check', { poseLimit: 35, limit: a.corners }), a);
  assert.throws(() => b.geometry('check', { poseLimit: 35, limit: a.corners - 1 }), GeometryLimitError);
  const small = new Buildings({ buildings: await entries(halls(1)) });
  assert.equal(small.geometry('check', { poseLimit: 128 }).instances.length, 0);
  assert.equal(new Set(c.instances.map(i => i.id)).size, 35);
  for (const { id, at: [x, y, z], scale: [w, depth, h] } of c.instances) {
    const owner = id.split('/').slice(0, -2).join('/') + '/';
    const body = a.meshes.find(m => m.id.startsWith(owner) && m.material === 'bp.service');
    assert(body.vertices.some(([u, v, s]) => Math.abs(u - x + w / 2) < 1e-6 &&
      Math.abs(v - y + depth / 2) < 1e-6 && Math.abs(s - z - h) < 1e-6));
  }
});

test('one sorted expansion charges the original contiguous parts exactly, including poses and empty light owners', async () => {
  const district = new Buildings({ buildings: await entries(halls(5)) });
  const { meshes, instances } = district.geometry('combined', { poseLimit: 35 });
  const segments = [
    { meshes: meshes.filter((_, i) => i % 2).reverse(), instances: instances.slice(5) },
    { meshes: [], instances: [] },
    { meshes: meshes.filter((_, i) => !(i % 2)), instances: [] },
    { meshes: [], instances: instances.slice(0, 5) },
  ];
  const tile = { id: 'check', meshes: segments.flatMap(s => s.meshes), instances: segments.flatMap(s => s.instances) };
  const counts = segments.map(s => [s.meshes.length, s.instances.length]);
  const result = meter.measureParts(tile, counts);
  assert.deepEqual(result, meter.measureParts(engine.packTile(tile), counts));
  assert.deepEqual(result.cost, meter.measure(tile));
  for (const [i, part] of segments.entries()) {
    const { logicalCorners, gpuBytes, contacts, poses } = measured(part);
    assert.deepEqual(result.parts[i], { logicalCorners, gpuBytes, contacts, poses });
  }
  assert.throws(() => meter.measureParts(tile, counts.slice(0, -1)), /incomplete tile partition/);
  assert.throws(() => meter.measureParts(tile, [...counts, [1, 0]]), /part exceeds tile/);
  assert.throws(() => meter.measureParts(tile, [[-1, 35]]));
  assert.throws(() => meter.measureParts({ ...tile, meshes: [{ ...meshes[0], indices: [] }] }, [[1, 35]]));
});

test('service volume and metering fail explicitly on invalid resources, corrupt bytes and disposed handles', async () => {
  const [b] = await entries(halls(1));
  b.layout.attachments.find(a => a.model).modelParts[0].center[2] = 0;
  assert.throws(() => build(b), /outside normalized volume/);
  const m = await engine.createGeometryMeter(scene);
  assert.throws(() => m.measure(new ArrayBuffer(7)));
  m.dispose();
  assert.throws(() => m.measure(new ArrayBuffer(0)), /disposed/);
  assert.throws(() => m.measureParts(new ArrayBuffer(0), []), /disposed/);
});

const item = (kind, key, x, y, sizeCm, columns = 1, rows = 1) =>
  ({ kind, key, atCm: [x * 100, y * 100], sizeCm, columns, rows });
async function mapped(equipment, shape = 'gabled', footprint = {}) {
  const evidence = map({ building: 'house', 'building:levels': 2, 'roof:shape': shape,
    ...(shape === 'flat' ? {} : { 'roof:height': 3 }) });
  evidence.equipment = equipment;
  const [b] = await entries([{ key: 'roof', outer: rectangle(0, 0, 24, 12), ...footprint, evidence }]);
  b.layout.attachments = b.layout.attachments.filter(o => o.at);
  for (const f of b.layout.faces) for (const band of f.bands) for (const bay of band.pattern) delete bay.attachment;
  return b;
}

test('mapped rows and columns follow both roof slopes, including the support frame, with stable rebasing', async () => {
  const b = await mapped([item('solar', 's', 6, 3, [440, 240, 14], 4, 2), item('window', 'w', 15, 9, [310, 140, 11], 3)]);
  const near = build(b), middle = build(b, { detail: 'middle' });
  assert.equal(points(near, 'roof-lights').length, 11 * 4);
  assert.equal(points(middle, 'roof-lights').length, 2 * 4);
  assert.equal(points(near, 'roof-frames').length, 2 * 5 * 4);
  assert.equal(points(middle, 'roof-frames').length, 0);
  for (const role of ['roof-lights', 'roof-frames']) for (const [i, [x, y, z]] of points(near, role).entries()) {
    const height = x < 10 ? 0.14 : 0.11;
    const seat = i % 20 < 16 && i % 4 < 2;
    const dz = role === 'roof-lights' ? height : seat ? 0 : height - 0.018;
    close(z, b.base + b.wallHeight + Math.min(y, 12 - y) / 2 + dz);
  }
  const rebased = structuredClone(b);
  const move = ([x, y]) => [x - 250, y + 145];
  rebased.outer = rebased.outer.map(move);
  for (const op of rebased.layout.attachments) op.at = move(op.at);
  const again = points(build(rebased), 'roof-lights');
  points(near, 'roof-lights').forEach(([x, y, z], i) => {
    close(again[i][0], x - 250); close(again[i][1], y + 145); close(again[i][2], z);
  });
});

test('a mapped dormer reserves its complete footprint before an overlapping array and before lower priorities', async () => {
  const array = item('solar', 'a', 8, 3, [500, 220, 12], 4, 2);
  const dormer = item('dormer', 'd', 9, 3, [180, 125, 160]);
  const ridge = item('window', 'b', 14, 5.9, [160, 170, 8]);
  const edge = item('stack', 'c', 0.11, 3, [65, 60, 110]);
  const b = await mapped([array, ridge, edge, dormer]);
  const g = build(b);
  assert(points(g, 'dormers').length);
  assert(points(g, 'dormer-roofs').length);
  assert.equal(matching(g, 'dormer-windows')[0].material, 'bp.glass');
  assert.equal(matching(g, 'dormer-roofs')[0].material, b.layout.roofMaterial);
  assert.equal(points(g, 'roof-lights').length + points(g, 'chimneys').length, 0);
  assert.deepEqual(build(await mapped([dormer, edge, ridge, array])), g);
  assert(points(build(await mapped([array])), 'roof-lights').length);
  delete b.layout.attachments.find(a => a.op === 'dormer').secondaryMaterial;
  assert.equal(points(build(b), 'dormer-windows').length, 0);
});

test('support checks reject a hidden hole, a notched edge and a box on a sloping plane', async () => {
  const svc = item('service', 'air', 8, 3, [600, 400, 130]);
  const coveredHole = { holes: [rectangle(6, 2, 0.55, 0.55)] };
  const notch = { outer: [[0, 0], [6, 0], [6, 2], [7, 2], [7, 0], [24, 0], [24, 12], [0, 12]] };
  for (const b of [await mapped([svc]), await mapped([svc], 'flat', coveredHole), await mapped([svc], 'flat', notch)])
    assert.equal(points(build(b), 'equipment').length, 0);
  const g = build(await mapped([svc], 'flat'));
  assert(points(g, 'equipment').length && points(g, 'caps').length);
});

test('raised walls have no ground foot, finish with a downward soffit and retain mapped top and passage', async () => {
  const evidence = map({ building: 'apartments', 'roof:shape': 'flat', height: '16', min_height: '4.3', 'building:levels': 4 });
  evidence.baseCm = 215;
  const [b] = await entries([{ key: 'bridge', outer: rectangle(0, 0, 24, 12), evidence }]);
  for (const detail of ['near', 'middle', 'far']) {
    const g = build(b, { detail });
    assert.equal(measured(g).contacts, 0);
    const under = points(g, 'soffit');
    assert(under.length);
    for (const p of under) close(p[2], 6.45);
    const heights = g.meshes.flatMap(m => m.vertices.map(p => p[2]));
    close(Math.max(...heights), 18.15);
    close(Math.min(...heights), 6.45);
  }
});

test('reductions preserve mandatory profiles, resolved colour, passage and expanded picking bounds', async () => {
  const { buildings, streets } = catalogueCity(map, 300);
  const city = await entries(buildings, streets);
  for (const i of [0, 3, 4, 7, 10, 12, 17, 21, 24]) {
    const b = city[i], full = build(b), shell = build(b, { detail: 'far', reduction: 10 });
    const [x0, y0] = b.outer[0], [x1, y1] = b.outer[2], pad = b.layout.maximumProjection + 1e-5;
    for (let reduction = 0; reduction <= 10; ++reduction) {
      const g = build(b, { reduction });
      assert.equal(measured(g).logicalCorners, g.corners);
      assert(g.corners >= shell.corners);
      assert.deepEqual(matching(g, 'roof'), matching(full, 'roof'));
      assert.equal(matching(g, 'walls')[0].material, b.layout.wallMaterial);
      for (const m of g.meshes) for (const [x, y] of m.vertices)
        assert(x0 - pad <= x && x <= x1 + pad && y0 - pad <= y && y <= y1 + pad, m.id);
    }
    const overview = build(b, { detail: 'far', overview: true });
    assert.equal(measured(overview).contacts, 0);
    assert.deepEqual(points(overview, 'roof'), points(full, 'roof'));
    assert.equal(shell.corners, overview.corners);
    assert.deepEqual(shell.meshes.map(m => m.id.split('/').at(-1)), ['walls', 'roof']);
  }
  assert.throws(() => build(city[0], { detail: 'near', overview: true }), /overview/);
  assert.throws(() => build(city[0], { reduction: 11 }), /reduction/);
  for (const role of ['accents', 'balconies', 'window-grid'])
    assert(points(build(city[3], { detail: 'far' }), role).length);
});

test('regular catalogue cases meet their triangle ceilings in all four render variants', async () => {
  const { buildings, streets } = catalogueCity(map, 300);
  const city = await entries(buildings, streets);
  for (const [i, caps] of [
    [0, [650, 1100, 230, 90]], [2, [650, 1100, 230, 90]], [3, [1300, 2200, 380, 110]],
    [4, [1900, 3200, 500, 140]], [5, [1900, 3200, 500, 140]], [7, [240, 360, 80, 28]],
    [9, [260, 450, 100, 45]], [12, [330, 580, 130, 60]], [17, [38, 60, 24, 20]],
    [19, [230, 360, 100, 35]], [21, [450, 750, 180, 70]], [24, [320, 500, 120, 55]],
  ]) {
    const b = city[i];
    const high = new Buildings({ buildings: [b] }, undefined, { profile: 'high' }).geometry('check');
    const builds = [build(b), high, build(b, { detail: 'middle' }), build(b, { detail: 'far' })];
    for (const [j, g] of builds.entries()) {
      const cost = measured(g);
      assert(cost.triangles <= caps[j], [b.key, j, cost.triangles, caps[j]].join('/'));
      assert(draws(cost) <= [4, 6, 2, 2][j]);
    }
  }
});

test('overview keeps large stacks and lift housings on the same roof axes without small fittings', async () => {
  const b = await mapped([item('stack', 'h', 6, 3, [120, 115, 296]), item('stack', 's', 12, 3, [60, 55, 80])]);
  const options = { overview: true, landmarks: true };
  const skyline = build(b, options);
  assert.equal(points(skyline, 'chimneys').length, 20);
  assert(points(skyline, 'chimneys').every(([x]) => x > 5 && x < 7));
  const [tower] = await entries([specimen(map, 4, 0, 0)], [{ key: 'way', line: [[0, -6], [60, -6]], width: 5 }]);
  const lift = build(tower, options);
  assert(points(lift, 'equipment').length > 0);
  assert.deepEqual(points(lift, 'equipment'), points(build(tower, { detail: 'far' }), 'equipment'));
  assert.equal(measured(lift).contacts, 0);
  assert.equal(points(lift, 'window-grid').length, 0);
  assert.throws(() => build(b, { ...options, overviewTolerance: 2 }), /exact overview/);
  assert.throws(() => build(b, { overviewTolerance: 1 }), /tolerance/);
});

test('overview removes shallow returns while keeping true openings through the roof and the source geometry intact', async () => {
  const outer = [[0, 0], [8, 0], [8, 0.6], [13, 0.6], [13, 0], [30, 0], [30, 21], [0, 21]];
  const holes = [rectangle(5, 5, 16, 11)];
  const b = await mapped([], 'flat', { outer, holes });
  const city = new Buildings({ buildings: [b] });
  const full = city.geometry('test', { overview: true });
  const coarse = city.geometry('test', { overview: true, overviewTolerance: 1 });
  const [roof] = matching(coarse, 'roof');
  assert(coarse.corners < full.corners);
  assert.equal(measured(coarse).logicalCorners, coarse.corners);
  assert.equal(roof.vertices.length, 8);
  let area = 0;
  for (let i = 0; i < roof.indices.length; i += 3) {
    const [[x, y], [u, v], [s, t]] = roof.indices.slice(i, i + 3).map(j => roof.vertices[j]);
    area += ((u - x) * (t - y) - (v - y) * (s - x)) / 2;
  }
  close(area, 30 * 21 - 16 * 11);
  assert.deepEqual(city.geometry('test', { overview: true }), full);
});
