import assert from 'node:assert/strict';
import test from 'node:test';
import { flatGround, panelText, signModels, Streets } from '../city/index.js';
import { manifest } from '../roads-pl/index.js';
import * as kit from '../kit/index.js';
import { roadPlan } from '../examples/city/sites.js';
import { placeSigns } from '../examples/city/signs.js';
import { createGeometryMeter, packSource } from '../sdk/index.js';

const style = {
  road: 'road', sidewalk: 'walk', kerb: 'stone', lane: 'paint', crossing: 'zebra', cycleway: 'red',
  sidewalkWidth: 2, kerbWidth: 0.15, kerbHeight: 0.12, lineWidth: 0.12, dashLength: 3, dashGap: 3.5,
  crossingWidth: 4, stripeWidth: 0.5, stripeGap: 0.5, junctionClearance: 1, markings: manifest().patterns,
};

test('a sign can follow a skewed crossing over a tile edge, with the same vetoes as the paint', () => {
  const crossings = [
    { line: [[-2, 8], [2, -8]], cycle: true, width: 3, combined: true },
    { at: [18,0], marked: false }, { at: [18,0] }, { at: [-12,0], derived: true },
  ];
  const streets = new Streets({ streets: [{ key: 12, width: 8, line: [[-50,0], [50,0]] }], crossings }, style);
  const a = flatGround([-24, -20], [0,20]);
  const b = flatGround([0, -20], [24,20]);
  assert.throws(() => streets.meshes('x', { ground: a, onCrossing: true }), /onCrossing/);
  const from = ground => {
    const seen = [];
    const drawing = streets.meshes('x', { ground, onCrossing: site => seen.push(site) });
    assert.deepEqual(drawing, streets.meshes('x', { ground }));
    return seen;
  };
  const sites = from(a);
  assert.deepEqual(from(b), sites);
  assert.equal(sites.length, 2);
  assert.equal(sites[0].key, 12);
  assert.ok(sites[0].bikes && sites[0].pedestrians && !sites[0].derived);
  assert.ok(sites[1].derived && !sites[1].bikes);
  assert.equal(sites[0].halfWidth, 4);
  assert.equal(sites[0].skew, 0.25);
  assert.ok(sites[0].halfLength > 3);
});

const main = { key: 'main', width: 8, line: [[-60, 0], [60, 0]] };
const area = [[-60, -35], [60, 35]];
const profile = { ...manifest('compact'), streets: style };

function example({ streets = [main], paths = [], crossings = [], ways = {}, signs = [], obstacles = {}, boxes = [area] }) {
  const plan = roadPlan(kit, { streets, paths, crossings }, { ways, signs }, profile);
  const road = new Streets(plan.network, style);
  const tiles = boxes.map((bounds, i) => {
    const id = 'tile-' + i;
    const meshes = road.meshes(id, { ground: flatGround(...bounds), onCrossing: plan.onCrossing });
    return { bounds, tile: { id, meshes, instances: [] } };
  });
  placeSigns(kit, panelText, plan, profile, obstacles, tiles, () => 10);
  const instances = tiles.flatMap(t => t.tile.instances);
  return { tiles, plan, instances, parts: model => instances.filter(i => i.model === 'sign-' + model) };
}

test('the two approaches to a painted crossing have one owner each and face oncoming drivers', () => {
  const crossings = [{ at: [0, 0] }, { at: [25, 0], marked: false }, { at: [-25, 0], derived: true }];
  const boxes = [[area[0], [0, 35]], [[0, -35], area[1]]];
  const { tiles, parts } = example({ crossings, boxes });
  const panels = parts('D-6');
  assert.equal(panels.length, 2);
  assert.deepEqual(tiles.map(t => t.tile.instances.length), [2, 2]);
  for (const { at: [x, y, z], yaw, scale } of panels) {
    assert.ok(x * y > 0 && Math.abs(y) > main.width / 2 + scale[1] / 2 + 0.5);
    assert.ok(Math.cos(yaw) * Math.sign(x) > 0.99 && Math.sin(yaw) * y < 0);
    assert.ok(z - scale[2] / 2 >= 12.2);
  }
  const one = example({ crossings: [{ at: [0, 0], cycle: true, combined: true }], ways: { main: { oneway: '-1' } } });
  assert.equal(one.parts('D-6b').length, 2);
  assert(one.parts('D-6b').every(p => p.at[0] > 0 && Math.cos(p.yaw) > 0.99 && Math.sin(p.yaw) * p.at[1] < 0));
  assert.equal(one.parts('D-6').length, 0);
});

test('a sign needs space for its whole face, including beyond a cycle track', () => {
  const signs = [{ at: [0, 0], tags: { highway: 'stop', direction: 'forward' } }];
  const at = [0, -5.7];
  const wall = { outer: [[-2, -4.9], [2, -4.9], [2, -9], [-2, -9]] };
  for (const obstacles of [{ buildings: [wall] }, { trees: [{ at, crown: 3 }] }, { lamps: [{ at }] }, { decks: [[wall.outer]] }])
    assert.equal(example({ signs, obstacles }).instances.length, 0);
  const common = { highway: 'secondary', 'cycleway:right': 'track', 'cycleway:right:width': '2' };
  const { parts, plan } = example({ signs, ways: { main: common } });
  assert.equal(parts('B-20').length, 1);
  assert(parts('post')[0].at[1] < -(4 + style.kerbWidth + 2 + 0.4 + 0.5));
  assert.equal(plan.network.streets[0].paint.rows[0].code, 'P-12');
  const end = { ...main, line: [[-60, 0], [3, 0]], yield: { end: true } };
  const changed = roadPlan(kit, { streets: [end] }, { signs }, profile);
  assert.deepEqual(changed.network.streets[0].paint.rows, [{ at: [0, 0], code: 'P-12', direction: 1, derived: true }]);
  const parallel = { key: 'other', width: 4, line: [[-50, -7], [50, -7]] };
  assert.equal(example({ signs, streets: [main, parallel] }).instances.length, 0);
});

test('a mapped stack is indivisible and its facing must agree with the way and signed limit', () => {
  const tags = { highway: 'residential', maxspeed: '30', oneway: 'yes' };
  const signs = [
    { at: [-30, 0], tags: { 'traffic_sign:forward': 'PL:A-7;T-1[100 m]' } },
    { at: [20, 0], tags: { traffic_sign: 'PL:B-33[30]', direction: '270' } },
    { at: [0, 0], tags: { traffic_sign: 'PL:B-33[50]' } },
    { at: [5, 0], tags: { traffic_sign: 'PL:B-20;X' } },
    { at: [10, 0], tags: { 'traffic_sign:backward': 'PL:D-1' } },
    { at: [40, 0], tags: { traffic_sign: 'PL:D-10' } },
    { at: [50, 0], tags: { highway: 'stop', layer: '1' } },
  ];
  const { parts, instances } = example({ ways: { main: tags }, signs });
  assert.equal(instances.length, 5);
  assert.equal(parts('B-33-30').length, 1);
  assert(parts('A-7')[0].at[2] > parts('T-1-100')[0].at[2]);
  assert(instances.every(i => i.id.includes('/mapped/') && i.at[1] < 0 && Math.cos(i.yaw) < -0.99));
  assert.equal(example({ signs: [{ at: [0, 0], tags: { highway: 'stop' } }] }).instances.length, 0);
});

const junction = [
  { ...main, line: [[-60, 0], [0, 0], [60, 0]] },
  { key: 'side', width: 6, line: [[0, 0], [0, -30]] },
];

test('the name belongs to the single named branch on the near right corner', () => {
  const name = 'Łąkowa';
  const ways = { main: { highway: 'secondary', name: 'Długa' }, side: { highway: 'residential', name } };
  const { parts, tiles, plan } = example({ streets: junction, ways });
  assert.equal(plan.sites().find(s => s.name)?.name, name);
  const [plate] = parts('street');
  assert(plate.at[0] < -3 && plate.at[1] < -4 && Math.cos(plate.yaw) < -0.99);
  const text = tiles[0].tile.meshes.filter(m => m.id.endsWith('/sign/lettering'));
  assert.equal(text.length, 1);
  assert.equal(text[0].material, 'sign-white');
  assert(text[0].indices.length > 30);
  for (const bad of [undefined, 'Długa', 'Plac Zielony', 'Łąkowa/1']) {
    const side = { ...ways.side, name: bad };
    const result = example({ streets: junction, ways: { ...ways, side } });
    assert(!result.plan.sites().some(s => s.name && s.edge.road.key === 'main'));
  }
});

test('one-way entry plates keep bicycle exceptions and skip other exemptions or inferred priority', () => {
  const draw = extra => example({ streets: junction, ways: {
    main: { highway: 'secondary' }, side: { highway: 'residential', 'oneway:bicycle': 'no', ...extra },
  } });
  for (const [oneway, code] of [['yes', 'D-3'], ['-1', 'B-2']]) {
    const { parts } = draw({ oneway });
    const [main] = parts(code), [except] = parts('except-bike');
    assert(main.at[0] < -3 && main.at[1] < -4 && Math.sin(main.yaw) > 0.99);
    assert(main.at[2] > except.at[2] && main.scale[1] === except.scale[1]);
  }
  assert.equal(draw({ oneway: 'yes', 'oneway:bus': 'no' }).instances.length, 0);
  assert.equal(draw({ oneway: 'yes', bicycle: 'no' }).instances.length, 0);
  assert.equal(draw({}).instances.length, 0);
  const yieldOnly = { ...main, yield: { end: true }, lanes: { forward: 2, backward: 0 } };
  assert.equal(example({ streets: [yieldOnly] }).instances.length, 0);
});

test('only an unambiguous roundabout entry or a signed limit change earns the instruction', () => {
  const ring = kind => example({ streets: junction, ways: {
    main: { highway: 'secondary', junction: kind }, side: { highway: 'residential' },
  } });
  const result = ring('roundabout');
  assert.equal(result.parts('C-12').length, 1);
  assert(result.parts('A-7')[0].at[2] > result.parts('C-12')[0].at[2]);
  assert.equal(ring('circular').instances.length, 0);
  const road = { highway: 'secondary', name: 'Polna' };
  const speed = source => example({
    streets: [{ ...main, line: [[-60, 0], [0, 0]] }, { ...main, key: 'next', line: [[0, 0], [60, 0]] }],
    ways: { main: { ...road, maxspeed: '50' }, next: { ...road, maxspeed: '30', 'source:maxspeed': source } },
  });
  assert.equal(speed('sign').parts('B-33-30').length, 1);
  assert.equal(speed('PL:urban').instances.length, 0);
});

test('a designated path needs an entrance and keeps the bicycle on the mapped side', () => {
  const way = { highway: 'path', bicycle: 'designated', foot: 'designated', segregated: 'yes' };
  const path = { key: 'path', width: 3, kind: 'cycleway', line: [[0, 0], [0, 30]] };
  const ways = { main: { highway: 'secondary' }, path: way };
  const result = example({ paths: [path], ways });
  assert.equal(result.parts('bike-right').length, 1);
  const [plate] = result.parts('bike-right');
  assert(plate.at[0] > 2 && plate.at[1] > 4 && Math.sin(plate.yaw) < -0.99);
  assert.equal(example({ paths: [path], ways: { ...ways, path: { highway: 'cycleway' } } }).instances.length, 0);
  assert.equal(example({ paths: [{ ...path, line: [[0, 8], [0, 30]] }], ways }).instances.length, 0);
});

test('the per-tile post budget counts whole stacks', () => {
  const streets = [{ ...main, line: [[-450, 0], [450, 0]] }];
  const signs = Array.from({ length: 66 }, (_, i) => ({
    at: [12 * i - 390, 0], tags: { 'traffic_sign:forward': 'PL:A-7;PL:T-1[100]' },
  }));
  const { parts } = example({ streets, signs, boxes: [[[-420, -20], [420, 20]]] });
  for (const code of ['post', 'A-7', 'T-1-100']) assert.equal(parts(code).length, 64);
});

const panel = { model: 'sign-street', at: [44, 13, 2.4], yaw: Math.PI / 2, scale: [1,1.48,0.45], id: 'name', variation: 0 };
test('an original mixed-case alphabet faces the reader and batches in scene space', () => {
  const { alphabet } = manifest().signs;
  const mesh = { vertices: [], indices: [] };
  for (const word of ['Łąkowa', 'Zażółć', 'Święty Marcin', 'Źrebięca', 'Gołębia', 'Ło\u0301dź'])
    panelText(mesh, alphabet, panel, word, [7,32,86,30,1.7,3.2]);
  assert.throws(() => panelText(mesh, alphabet, panel, '/', [7,32,86,30,1.7,3]), /lettering/);
  assert.ok(mesh.indices.length > 200);
  assert.ok(mesh.vertices.every(([x,y,z]) => x > 43.26 && x < 44.74 && y > 13 && y < 13.02 && z > 2.17 && z < 2.63));
  for (let i = 0; i < mesh.indices.length; i += 3) {
    const [a,b,c] = mesh.indices.slice(i, i+3).map(n => mesh.vertices[n]);
    assert.ok((b[2]-a[2])*(c[0]-a[0]) - (c[2]-a[2])*(b[0]-a[0]) > 0);
  }
});

test('both resolutions expose the same instructions and reject unbounded tessellation', () => {
  const { signs } = manifest();
  assert.throws(() => signModels({ ...signs, segments: Infinity }), RangeError);
  const { signs: compact } = manifest('compact');
  assert.deepEqual({ ...signs, segments: compact.segments }, compact);
  assert.deepEqual(Object.keys(signModels(signs).models), Object.keys(signModels(compact).models));
  assert.deepEqual(signs.widths.yield.slice(2,4), [0.9,0.9]);
  assert.equal(signs.widths.children[0], 0.45);
});

for (const detail of ['full', 'compact']) test(detail + ' mounted panels share real geometry and face +X', async () => {
  const art = manifest(detail).signs;
  const pack = signModels(art);
  assert.equal(pack.finishes['sign-white'], 'retroreflective');
  assert.equal(pack.finishes['sign-steel'], undefined);
  assert.equal(pack.finishes['sign-black'], undefined);
  for (const [id, model] of Object.entries(pack.models)) {
    if (id === 'sign-post') continue;
    assert.ok(model.parts.some(p => p.material === 'sign-steel'));
    let count = 0;
    for (const { material, triangles } of model.parts) {
      assert.ok(triangles.length > 0);
      count += triangles.length;
      for (const [a,b,c] of triangles) {
        for (const v of [a,b,c]) {
          assert.ok(v.every(Number.isFinite));
          assert.ok(Math.abs(v[1]) <= 0.50001 && Math.abs(v[2]) <= 0.50001 && Math.abs(v[0]) <= 0.021, id);
        }
        const normal = (b[1]-a[1])*(c[2]-a[2]) - (b[2]-a[2])*(c[1]-a[1]);
        assert.ok(material === 'sign-steel' ? normal <= 0 : normal > 0, id);
      }
    }
    assert.ok(count <= 300);
  }
  await import('./support/wasm.mjs');
  const source = await packSource(JSON.stringify({ format: 1, id: 'panels', version: '1.0.0', ...pack }));
  const meter = await createGeometryMeter({ format: 1, generator: 1, seed: 8, packs: [source], materials: {}, models: {} });
  try {
    assert.ok(meter.sharedModelBytes > 0 && meter.sharedModelBytes < 700000);
    const instances = Object.keys(pack.models).flatMap(model => [0,1].map(n => ({
      ...panel, model, at: [n,0,2.4], id: model + '/' + n, scale: [1,0.6,0.6],
    })));
    const cost = meter.measure({ id: 'signs', meshes: [], instances });
    assert.equal(cost.poses, instances.length);
    assert.equal(cost.meshCorners, 0);
    assert.ok(cost.modelCorners > 0);
  } finally { meter.dispose(); }
});
