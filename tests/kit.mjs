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

test('stand-ins get lighter and link to each other', () => {
  const trees = kit.withDistance({ oak: kit.broadleafTree(1, oak) }, [{ from: 100, every: 2, grow: 1.3, trunk: true }, { from: 400, every: 4, grow: 1.6 }]);
  assert.deepEqual(Object.keys(trees), ['oak', 'oak/1', 'oak/2']);
  assert.deepEqual([trees.oak.distant, trees['oak/1'].distant, trees['oak/2'].distant],
    [{ model: 'oak/1', from: 100 }, { model: 'oak/2', from: 400 }, undefined]);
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
