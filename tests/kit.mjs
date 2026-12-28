import assert from 'node:assert/strict';
import test from 'node:test';
import * as kit from '../kit/index.js';

const oak = { bark: 'bark', leaves: 'oak', width: 12, low: 0.2, sprays: 60, size: 4 };

test('the same seed gives the same tree and another seed another one', () => {
  assert.deepEqual(kit.broadleafTree(1, oak), kit.broadleafTree(1, oak));
  assert.notDeepEqual(kit.broadleafTree(1, oak), kit.broadleafTree(2, oak));
});

test('trees keep to their height', () => {
  for (const height of [6, 20, 30]) for (let seed = 0; seed < 40; seed++) {
    const pine = { bark: 'bark', needles: 'pine', width: 7, low: 0.1, whorls: 9, each: 5, thick: 0.4, height };
    for (const tree of [kit.broadleafTree(seed, { ...oak, width: height * 0.6, size: height * 0.2, height }), kit.coniferTree(seed, pine)]) {
      for (const p of tree.parts) assert.ok(p.center[2] > 0 && p.center[2] <= height, `${p.shape} at ${p.center[2]} of ${height}`);
    }
  }
});

test('branches lead into the crown and twigs grow away from the trunk', () => {
  const place = ({ center: [x, y, z], yaw, tilt }, along, up) => {
    const out = x + Math.cos(tilt) * along + Math.sin(tilt) * up;
    return [out * Math.cos(yaw) - y * Math.sin(yaw), out * Math.sin(yaw) + y * Math.cos(yaw), z - Math.sin(tilt) * along + Math.cos(tilt) * up];
  };
  const off = ([x, y]) => Math.hypot(x, y);
  for (let seed = 0; seed < 20; seed++) for (const branches of [0, 4, 8]) {
    const { parts } = kit.broadleafTree(seed, { ...oak, branches }), [trunk, ...limbs] = parts.filter(p => p.shape === 'stem');
    assert.equal(limbs.length, branches);
    assert.ok(trunk.sides > 8 && trunk.flare > 0 && trunk.center[2] - trunk.size[2] / 2 < -0.7, 'a round trunk that spreads out deep into the ground');
    const top = trunk.center[2] + trunk.size[2] / 2;
    assert.ok(trunk.taper === 0 && parts.some(p => p.shape === 'card' && p.center[2] > top), 'a trunk that ends in a point inside the crown');
    for (const p of limbs) {
      const [foot, tip] = [-0.5, 0.5].map(k => place(p, 0, k * p.size[2]));
      assert.ok(off(foot) < 1e-9 && off(tip) > 1 && off(tip) < 6 && foot[2] > 1 && tip[2] > foot[2] && tip[2] < 20, `${foot} to ${tip}`);
    }
    const sprays = parts.filter(p => p.shape === 'card');
    const lines = [[[0, 0, 0], [0, 0, 0.72 * 20]], ...limbs.map(p => [-0.5, 0.5].map(k => place(p, 0, k * p.size[2])))];
    const gap = ([a, b], at) => {
      const along = b.map((v, i) => v - a[i]), t = along.reduce((s, v, i) => s + v * (at[i] - a[i]), 0) / along.reduce((s, v) => s + v * v, 0);
      return Math.hypot(...a.map((v, i) => v + along[i] * Math.min(1, Math.max(0, t)) - at[i]));
    };
    if (branches) for (const p of sprays) {
      const foot = place(p, -p.size[0] / 2, 0), away = Math.min(...lines.map(l => gap(l, foot)));
      assert.ok(away < 0.05, `a spray starts ${away} m beside the wood`);
    }
    const outward = sprays.filter(p => off(place(p, p.size[0] / 2, 0)) > off(place(p, -p.size[0] / 2, 0)));
    assert.ok(outward.length > 0.85 * sprays.length, `${outward.length} of ${sprays.length}`);
  }
});

test('stand-ins get lighter and link to each other', () => {
  const trees = kit.withDistance({ oak: kit.broadleafTree(1, oak) }, [{ from: 100, every: 2, grow: 1.3, trunk: true }, { from: 400, every: 4, grow: 1.6 }]);
  assert.deepEqual(Object.keys(trees), ['oak', 'oak/1', 'oak/2']);
  assert.deepEqual([trees.oak.distant, trees['oak/1'].distant, trees['oak/2'].distant],
    [{ model: 'oak/1', from: 100 }, { model: 'oak/2', from: 400 }, undefined]);
  assert.deepEqual([trees.oak, trees['oak/1']].map(t => [t.parts[0].shape, t.parts[0].sides]), [['stem', 12], ['stem', 6]]);
  assert.ok(trees.oak.parts.length > trees['oak/1'].parts.length && trees['oak/1'].parts.length > trees['oak/2'].parts.length);
});

test('a field is exact on its points and straight between them', () => {
  const at = kit.field({ half: [1, 1], cell: 2, columns: 2, rows: 2, values: [0, 2, 4, 6] });
  assert.deepEqual([at(-1, -1), at(1, -1), at(-1, 1), at(0, 0)], [0, 2, 4, 3]);
  assert.equal(at(50, 50), 6);
});

test('levelled ground has no gaps between cells of different sizes', () => {
  const at = kit.levelled((x, y) => Math.sin(x) * y, 5);
  assert.ok(Math.abs(at(12.5, 5) - (at(10, 5) + at(15, 5)) / 2) < 1e-9);
});

test('levelled ground caches each pair of grid coordinates separately', () => {
  const reads = [];
  const at = kit.levelled((x, y) => { reads.push([x, y]); return x; }, 1);
  assert.deepEqual([at(0, 100003), at(1, 0), at(0, 100003), at(1, 0)], [0, 1, 0, 1]);
  assert.deepEqual(reads, [[0, 100003], [1, 0]]);
});

test('shore distance is negative in the lake and positive on an island and outside', () => {
  const square = r => [[-r, -r], [r, -r], [r, r], [-r, r]];
  const at = kit.shoreField({ land: [square(10)], lake: [square(50)], half: [80, 80], cell: 2, reach: 30 });
  assert.ok(Math.abs(at(0, 0) - 10) < 0.01 && Math.abs(at(20, 0) + 10) < 0.01 && Math.abs(at(60, 0) - 10) < 0.01);
});

test('the sun stands south at noon and lower in winter', () => {
  const noon = day => kit.sunAt({ latitude: 0.93, tilt: kit.declination(day), hour: 12 });
  assert.ok(Math.abs(noon(172).azimuth - Math.PI) < 1e-6 && Math.abs(noon(355).azimuth - Math.PI) < 1e-6);
  assert.ok(Math.abs(noon(172).elevation - (Math.PI / 2 - 0.93 + 0.409)) < 0.001 && noon(355).elevation < 0.25);
  assert.ok(kit.sunAt({ latitude: 0.93, tilt: 0, hour: 9 }).azimuth < Math.PI);
});

test('tiles split plants by place and give every one its own name', () => {
  const tiles = new kit.Tiles(10);
  tiles.plant('oak', [1, 1, 0], 0, [1, 1, 1]); tiles.plant('oak', [2, 2, 0], 0, [1, 1, 1]); tiles.plant('oak', [11, 1, 0], 0, [1, 1, 1]);
  const list = tiles.list('wood'), ids = list.flatMap(t => t.instances.map(i => i.id));
  assert.equal(list.length, 2);
  assert.equal(new Set(ids).size, 3);
});

test('stand-ins keep the height of any plant, also without a trunk', () => {
  const top = model => Math.max(...model.parts.filter(p => p.shape === 'card').map(p => p.center[2]));
  const tall = kit.broadleafTree(1, { ...oak, height: 30 });
  assert.ok(top(kit.lighter(tall, { every: 2, grow: 1.3 })) > 0.95 * top(tall) - 0.5);
  for (const plant of [kit.shrub(1, 'oak'), kit.clump('oak', 2, 2), kit.grove(1, { leaves: 'oak', count: 3, spread: 5 })])
    assert.ok(kit.lighter(plant, { every: 2, grow: 1.4 }).parts.every(p => p.shape === 'card' && p.center.every(Number.isFinite)));
});

test('water lies in a lake and on no land', () => {
  const square = (x, r) => [[x - r, -r], [x + r, -r], [x + r, r], [x - r, r]];
  const at = kit.shoreField({ land: [square(70, 6), square(30, 8)], lake: [square(0, 30), square(-20, 20)], half: [90, 40], cell: 2, reach: 30 });
  assert.ok(at(70, 0) > 0 && at(34, 0) > 0 && at(26, 0) > 0, 'land outside the lake and across its shore');
  assert.ok(at(-10, 0) < 0 && at(-36, 0) < 0, 'two lakes that overlap');
});

test('doubled points and tilted places give numbers', () => {
  assert.equal(kit.toSegment(3, 4, [0, 0], [0, 0]), 5);
  for (let i = 0; i < 400; i++) assert.ok(Number.isFinite(kit.sunAt({ latitude: i / 1000, tilt: i / 1000, hour: 12 }).elevation));
});

test('plants keep the place they were given and the names of their neighbours', () => {
  const tiles = new kit.Tiles(10), at = [1, 1, 0];
  tiles.plant('oak', at, 0, [1, 1, 1]); at[0] = 5; tiles.plant('ash', at, 0, [1, 1, 1]);
  assert.deepEqual(tiles.list('w')[0].instances.map(i => [i.id, i.at[0]]), [['w/0:0/ash/00000', 5], ['w/0:0/oak/00000', 1]]);
});

test('a house stands on the ground under a closed roof', () => {
  const out = new kit.Shapes();
  kit.house(out, kit.frame([10, 20, 5], 0.4), { w: 10, d: 8, tall: 3, pitch: 1, wall: 'wall', roof: 'roof', window: 'glass' });
  const meshes = out.meshes('house');
  assert.deepEqual(meshes.map(m => m.material).sort(), ['glass', 'roof', 'wall']);
  assert.ok(Math.min(...meshes.find(m => m.material === 'wall').vertices.map(v => v[2])) <= 5, 'the walls reach the ground');
  assert.ok(Math.abs(Math.max(...meshes.flatMap(m => m.vertices.map(v => v[2]))) - (5 + 0.4 + 3 + 4)) < 1e-9);
});

test('lakeLevel, lakeBank and flattenLakes level standing water and blend shores', () => {
  assert.equal(kit.lakeLevel(12, 14, undefined, 5), 12);
  assert.equal(kit.lakeLevel(40, 14, undefined, 5), 14);
  assert.equal(kit.lakeLevel(undefined, undefined, 10), undefined);
  const lake = { outline: [[[[-20, -20], [20, -20], [20, 20], [-20, 20]]]] };
  const raw = (x, y) => 5 + Math.hypot(x, y) * 0.2;
  const bank = kit.lakeBank(lake, raw, 30);
  assert.ok(bank && Math.abs(bank.level - 6.3) < 1.5);
  const flat = kit.flattenLakes(raw, [{ ...lake, level: 5 }], { cell: 5, blend: 15 });
  assert.equal(flat(0, 0), 5);
  assert.equal(flat(21, 0), 5);
  assert.ok(flat(31, 0) > 5 && flat(31, 0) < raw(31, 0));
  assert.equal(flat(80, 0), raw(80, 0));
});

test('slopeMeshes splits only steep triangles into rock with unchanged winding', () => {
  const mesh = {
    id: 'm/ground',
    material: 'ground',
    vertices: [[0, 0, 0], [10, 0, 0], [10, 10, 0], [0, 10, 0], [10, 10, 12], [20, 0, 0], [20, 10, 12]],
    indices: [0, 1, 2, 0, 2, 3, 1, 5, 6, 1, 6, 4],
  };
  const split = kit.slopeMeshes(mesh, 'rock', 0.65);
  assert.deepEqual(split.map(m => [m.id, m.material]), [['m/ground', 'ground'], ['m/ground/rock', 'rock']]);
  assert.equal(split[0].indices.length, 6);
  assert.equal(split[1].indices.length, 6);
  assert.equal(kit.slopeMeshes(split[0], 'rock', 0.65).length, 1);
  assert.equal(kit.slopeMeshes(split[1], 'rock', 0.65)[0].material, 'rock');
});

test('mixed slopes keep the creases of each remapped vertex on both sides', () => {
  const vertices = [[0, 0, 0], [1, 0, 0], [0, 1, 0], [1, 0, 5]];
  const creases = vertices.map((_, i) => [i, 5 - i, 99, 99]);
  const [flat, steep] = kit.slopeMeshes({ id: 'm', material: 'soil', vertices, creases, indices: [1, 2, 0, 0, 1, 3] }, 'rock');
  assert.deepEqual(flat.creases, [creases[1], creases[2], creases[0]]);
  assert.deepEqual(steep.creases, [creases[0], creases[1], creases[3]]);
});

test('refine subdivides boundary cells and cutLayers cuts convex polygons in order', () => {
  const sizes = new Set();
  kit.refine({ minX: 0, minY: 0, maxX: 20, maxY: 20, step: 10 },
    (x, y, s) => s > 2.5 && x < 10 && y < 10,
    (_x, _y, s) => sizes.add(s));
  assert.deepEqual([...sizes].sort((a, b) => a - b), [2.5, 10]);

  const out = new kit.Shapes();
  const rest = kit.cutLayers(out, [[-1, -10, 0], [6, -10, 0], [6, 10, 0], [-1, 10, 0]], [
    ['road', p => 2 - Math.abs(p[0])],
    ['verge', p => 4 - Math.abs(p[0])],
  ]);
  const mats = out.meshes('test').map(m => m.material).sort();
  assert.deepEqual(mats, ['road', 'verge']);
  assert.ok(rest.length >= 3);
});

test('layers and cells fade into their neighbours and rock does not', () => {
  const out = new kit.Shapes();
  kit.cutLayers(out, [[0, -10, 0], [6, -10, 0], [6, 10, 0], [0, 10, 0]], [
    ['road', p => 3 - p[0], undefined, ['verge', 0.5]],
    ['verge', () => 1],
  ]);
  const [plain, edge, verge] = out.meshes('t');
  assert.deepEqual([plain, edge, verge].map(m => [m.id, m.material, m.blend?.material]),
    [['t/road', 'road', undefined], ['t/road>verge', 'road', 'verge'], ['t/verge', 'verge', undefined]]);
  assert.equal(edge.blend.weights.length, edge.vertices.length);
  edge.vertices.forEach((p, i) => assert.ok(Math.abs(edge.blend.weights[i] - (p[0] - 2.5) / 0.5) < 1e-9, `${p}`));

  const cells = new kit.Shapes(), kind = x => x < 0 ? 'grass' : x < 20 ? 'soil' : 'water';
  for (const x of [-10, 0, 10, 20]) kit.layCell(cells, [[x, 0, 0], [x + 10, 0, 0], [x + 10, 10, 0], [x, 10, 0]], kind, ['water']);
  const share = new Map();
  for (const m of cells.meshes('c')) m.vertices.forEach((p, i) => {
    const soil = m.material === 'water' ? undefined : m.material === 'soil' ? 1 - (m.blend?.weights[i] ?? 0) : m.blend?.weights[i] ?? 0;
    if (soil === undefined) return;
    assert.equal(share.get(p[0]) ?? soil, soil, `${p}`);
    share.set(p[0], soil);
  });
  assert.deepEqual([...share].sort((a, b) => a[0] - b[0]), [[-10, 0], [0, 1], [10, 1], [20, 1]]);

  const three = new kit.Shapes();
  kit.layCell(three, [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]], (x, y) => x === 0.5 ? 'grass' : x === 0 && y === 0 ? 'sand' : 'soil');
  assert.deepEqual(three.meshes('c').map(m => [m.material, m.blend.material]), [['grass', 'soil']]);

  const [flat, rock] = kit.slopeMeshes({ id: 'm', material: 'grass', vertices: [[0, 0, 0], [1, 0, 0], [0, 1, 0], [1, 0, 5]], indices: [0, 1, 2, 0, 1, 3],
    blend: { material: 'soil', weights: [0, 0.5, 1, 0.25] } }, 'rock');
  assert.deepEqual(flat.blend, { material: 'soil', weights: [0, 0.5, 1] });
  assert.ok(!('blend' in rock));
});

test('parametric furniture builders produce finite grounded parts with caller materials', () => {
  const models = [
    kit.streetLamp({ style: 'road', pole: 'pole', housing: 'head', bulb: 'bulb' }),
    kit.streetLamp({ style: 'park', pole: 'pole', bulb: 'bulb' }),
    kit.streetLamp({ style: 'wall', pole: 'pole', housing: 'head', bulb: 'bulb' }),
    kit.trafficSignal({ pole: 'pole', housing: 'head', active: 'green' }),
    kit.transitShelter({ frame: 'frame', glass: 'glass', roof: 'roof', bench: 'wood' }),
    kit.transitShelter({ frame: 'frame', glass: 'glass', roof: 'roof', open: true }),
    kit.trafficSign({ shape: 'yield', pole: 'pole', border: 'red', face: 'yellow' }),
    kit.trafficSign({ shape: 'circle', pole: 'pole', border: 'red', face: 'white' }),
    kit.trafficSign({ shape: 'octagon', pole: 'pole', border: 'red', face: 'white' }),
    kit.trafficSign({ shape: 'diamond', pole: 'pole', border: 'white', face: 'yellow' }),
    kit.bench({ wood: 'wood', frame: 'frame' }),
    kit.bollard({ body: 'post', band: 'band' }),
    kit.bicycleRack({ metal: 'steel', roof: 'roof', hoops: 5, covered: true }),
  ];
  for (const model of models) {
    assert.ok(model.parts.length >= 2);
    for (const p of model.parts) {
      assert.ok(['box', 'frustum', 'crown', 'taperedBox', 'card', 'stem'].includes(p.shape), p.shape);
      assert.ok(p.center.every(Number.isFinite) && p.size.every(n => Number.isFinite(n) && n > 0));
      assert.ok(p.center[2] - p.size[2] / 2 >= -0.05, 'part sits grounded at z=0');
    }
  }
});
