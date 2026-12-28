import assert from 'node:assert/strict';
import test from 'node:test';
import { Furniture, GeometryLimitError, flatGround } from '../city/index.js';

const style = {
  fence: 'fence',
  fencePost: 'post',
  hedge: 'hedge',
  hedgeTop: 'hedgeTop',
  wall: 'wall',
  retainingWall: 'retainingWall',
  cityWall: 'cityWall',
  wallCap: 'cap',
  guardRail: 'rail',
  guardRailPost: 'railPost',
  planterRim: 'stone',
  planterSoil: 'soil',
  platform: 'platform',
  platformEdge: 'edge',
  lampSpacing: 30,
  lampOffset: 0.8,
  lampDedupe: 14,
  majorStreetWidth: 10,
  models: {
    lampRoad: 'lampRoad',
    lampMajor: 'lampMajor',
    lampPark: 'lampPark',
    signal: 'signal',
    shelter: 'shelter',
    stopPole: 'stopPole',
    bench: 'bench',
    benchSimple: 'benchSimple',
    bollard: 'bollard',
    rack: 'rack',
    rackCovered: 'rackCovered',
    signCircle: 'signCircle',
    signYield: 'signYield',
    signOctagon: 'signOctagon',
    shrub: 'shrub1',
  },
};

const distToSeg = (x, y, a, b) => {
  const dx = b[0] - a[0], dy = b[1] - a[1], l2 = dx * dx + dy * dy || 1;
  const t = Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / l2));
  return Math.hypot(x - a[0] - t * dx, y - a[1] - t * dy);
};

test('barriers build meshes across all six barrier kinds', () => {
  const g = flatGround([-40, 40], [40, -40], 2);
  const f = new Furniture({
    barriers: [
      { key: 'b1', kind: 'fence', line: [[-20, 20], [-5, 20]] },
      { key: 'b2', kind: 'hedge', line: [[-20, 12], [-5, 12]] },
      { key: 'b3', kind: 'wall', line: [[-20, 4], [-5, 4]] },
      { key: 'b4', kind: 'retaining_wall', line: [[-20, -4], [-5, -4]] },
      { key: 'b5', kind: 'city_wall', line: [[-20, -12], [-5, -12]] },
      { key: 'b6', kind: 'guard_rail', line: [[-20, -20], [-5, -20]] },
    ],
  }, style);
  const meshes = f.meshes('barriers', { ground: g });
  const mats = new Set(meshes.map(m => m.material));
  for (const m of ['fence', 'post', 'hedge', 'hedgeTop', 'wall', 'retainingWall', 'cityWall', 'cap', 'rail', 'railPost']) {
    assert.ok(mats.has(m), `missing material ${m}`);
  }
  for (const mesh of meshes) {
    assert.ok(mesh.vertices.every(v => v.length === 3 && v.every(Number.isFinite)));
    assert.ok(mesh.indices.length > 0 && mesh.indices.every(i => i >= 0 && i < mesh.vertices.length));
  }
});

test('fences and guard rails charge shared posts once, including at a tile seam and a closed end', () => {
  const ground = flatGround([-1, -1], [11, 6]);
  for (const [kind, material, rails] of [['fence', 'post', 2], ['guard_rail', 'railPost', 1]]) {
    const make = line => new Furniture({ barriers: [{ kind, line }] }, style);
    const f = make([[0, 0], [10, 0]]);
    const count = meshes => meshes.find(m => m.material === material).indices.length / 36;
    const limit = 36 * (5 + 2 * rails);
    assert.equal(count(f.meshes('b', { ground, limit })), 5);
    assert.throws(() => f.meshes('b', { ground, limit: limit - 1 }), GeometryLimitError);
    assert.equal(count(f.meshes('b', { ground: flatGround([-1, -1], [5, 6]) })), 2);
    assert.equal(count(f.meshes('b', { ground: flatGround([5, -1], [11, 6]) })), 3);
    const loop = make([[0, 0], [5, 0], [5, 5], [0, 5], [0, 0]]);
    assert.equal(count(loop.meshes('b', { ground })), 8);
  }
});

test('an excessive barrier length fails before subdivision', () => {
  const ground = flatGround([-1, -1], [11, 6]);
  const f = new Furniture({ barriers: [{ kind: 'fence', line: [[0, 0], [1e18, 0]] }] }, style);
  assert.throws(() => f.meshes('b', { ground, limit: Infinity }), GeometryLimitError);
});

test('planters build stone rims, soil slabs and shrub placements on top', () => {
  const g = flatGround([-20, 20], [20, -20], 5);
  const f = new Furniture({
    planters: [
      { key: 'p1', outer: [[0, 0], [3, 0], [3, 2], [0, 2]] },
      { key: 'p2', outer: [[-5, -5], [-3, -5], [-3, -3], [-5, -3]], shrub: false },
    ],
  }, style);
  const meshes = f.meshes('planters', { ground: g });
  const mats = meshes.map(m => m.material).sort();
  assert.deepEqual(mats, ['soil', 'stone']);
  const stone = meshes.find(m => m.material === 'stone');
  assert.ok(Math.max(...stone.vertices.map(v => v[2])) > 5.4);
  const inst = f.instances('planters', { ground: g });
  assert.equal(inst.length, 1);
  assert.equal(inst[0].model, 'shrub1');
  assert.ok(inst[0].at[2] > 5.3);
});

test('stops build platforms for shelters and skip platforms for bare stop poles', () => {
  const g = flatGround([-30, 30], [30, -30], 0);
  const f = new Furniture({
    streets: [{ key: 's1', line: [[-20, 0], [20, 0]], width: 7, lit: false }],
    stops: [
      { key: 'sh', at: [0, 5], shelter: true },
      { key: 'po', at: [10, -5], shelter: false },
    ],
  }, style);
  const meshes = f.meshes('stops', { ground: g });
  assert.deepEqual(meshes.map(m => m.material).sort(), ['edge', 'platform']);
  assert.equal(meshes.find(m => m.material === 'platform').indices.length, 36);
  const inst = f.instances('stops', { ground: g });
  assert.deepEqual(inst.map(i => i.model).sort(), ['shelter', 'stopPole']);
  assert.ok(inst.find(i => i.model === 'shelter').at[2] > 0.2);
  assert.equal(inst.find(i => i.model === 'stopPole').at[2], 0);
});

test('procedural lamps reject excessive counts and unsafe station indices', () => {
  const ground = flatGround([0, -10], [40, 10]);
  const streets = [{ key: 's', width: 4, line: [[1, 0], [33, 0]] }];
  const lamps = (lampSpacing, map) => new Furniture({ streets }, { ...style, lampSpacing }).placements('p', { ground, map });
  assert.throws(() => lamps(1e-18), GeometryLimitError);
  assert.throws(() => lamps(1e-5), GeometryLimitError);
  assert.throws(() => lamps(30, [[1e18, 10], [1e18 + 1024, -10]]), GeometryLimitError);
});

test('procedural road lamps respect lit, carriageways, bridges, free() and cross-tile consistency', () => {
  const streets = [
    { key: 'main', line: [[-60, 0], [60, 0]], width: 7, walks: { left: 2.2, right: 2.2 }, lit: true },
    { key: 'cross', line: [[0, -40], [0, 40]], width: 6, walks: { left: 2.2, right: 2.2 }, lit: true },
    { key: 'dark', line: [[-60, -25], [60, -25]], width: 6, lit: false },
    { key: 'major', line: [[-60, 28], [60, 28]], width: 11, lamp: 'major', lit: true },
  ];
  const f = new Furniture({
    streets,
    lamps: [{ key: 'm1', at: [-15, 4.3], style: 'road' }],
  }, style);

  const wholeG = flatGround([-65, 50], [65, -50], 0);
  const leftG = flatGround([-65, 50], [0, -50], 0);
  const rightG = flatGround([0, 50], [65, -50], 0);
  const free = ([x, y]) => Math.hypot(x - 15, y - 4.3) > 2;
  const bridgesAbove = [[[[12, -10], [40, -10], [40, 10], [12, 10]]]];

  const whole = f.instances('t', { ground: wholeG, map: [[935, 50], [1065, -50]], free, bridgesAbove });
  const split = [
    ...f.instances('t', { ground: leftG, map: [[935, 50], [1000, -50]], free, bridgesAbove }),
    ...f.instances('t', { ground: rightG, map: [[1000, 50], [1065, -50]], free, bridgesAbove }),
  ];
  assert.equal(split.length, whole.length, 'tile split preserves exact lamp count across borders');
  assert.equal(new Set(whole.map(i => i.id)).size, whole.length);
  const noMap = [
    ...f.instances('t', { ground: leftG, free, bridgesAbove }),
    ...f.instances('t', { ground: rightG, free, bridgesAbove }),
  ];
  assert.equal(noMap.length, f.instances('t', { ground: wholeG, free, bridgesAbove }).length, 'default scene-coord split matches whole');

  for (const inst of whole) {
    const [x, y] = inst.at;
    assert.ok(y > -20, `unlit street at ${x},${y} got lamp`);
    assert.ok(!(x > 12 && x < 40 && y > -10 && y < 10), `bridge-covered lamp at ${x},${y}`);
    assert.ok(free([x, y]), `blocked lamp at ${x},${y}`);
    for (const s of streets) {
      assert.ok(distToSeg(x, y, s.line[0], s.line[1]) >= s.width / 2 + 0.34, `lamp inside carriageway at ${x},${y}`);
    }
    if (Math.abs(y - 4.3) < 6 && Math.hypot(x + 15, y - 4.3) > 0.5) {
      assert.ok(Math.hypot(x + 15, y - 4.3) >= 13.9, `lamp not deduped against mapped lamp at ${x},${y}`);
    }
  }
  assert.ok(whole.some(i => i.model === 'lampMajor'), 'major lamps generated');
  assert.ok(whole.some(i => i.model === 'lampRoad'), 'road lamps generated');
});

test('placements return neutral roles and validate bad inputs', () => {
  const g = flatGround([-20, 20], [20, -20], 0);
  const f = new Furniture({
    streets: [{ key: 's', line: [[-10, 0], [10, 0]], width: 6, lit: false }],
    signals: [{ key: 'sig', at: [5, 4], cantilever: true }],
    benches: [{ key: 'ben', at: [-4, 4] }],
    bollards: [{ key: 'bol', at: [-2, 4] }],
    racks: [{ key: 'rk', at: [2, 4], covered: true }],
    signs: [{ key: 'sg', at: [8, 4], shape: 'yield' }],
  }, style);
  const items = f.placements('p', { ground: g });
  assert.deepEqual(items.map(i => i.kind).sort(), ['bench', 'bollard', 'rack', 'sign', 'signal']);
  assert.equal(items.find(i => i.kind === 'sign').model, 'signYield');
  assert.equal(items.find(i => i.kind === 'rack').model, 'rackCovered');

  assert.throws(() => new Furniture({ barriers: [{ kind: 'hedge', line: [[0, 0]] }] }), /two or more places/);
  assert.throws(() => new Furniture({ barriers: [{ kind: 'moat', line: [[0, 0], [1, 0]] }] }), /kind must be/);
  assert.throws(() => new Furniture({ benches: [{ at: [0] }] }), /two finite numbers/);
  assert.throws(() => new Furniture({}, { unknown: 'x' }), /unknown field unknown/);
});
