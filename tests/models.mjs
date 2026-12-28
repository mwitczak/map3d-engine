import assert from 'node:assert/strict';
import test from 'node:test';
import * as kit from '../kit/index.js';

const TURN = Math.PI * 2;
const SHAPES = ['box', 'taperedBox', 'frustum', 'crown', 'card'];

function corners({ shape, taper }) {
  if (shape === 'crown') return [[0.5, 0, 0], [-0.5, 0, 0], [0, 0.5, 0], [0, -0.5, 0], [0, 0, 0.5], [0, 0, -0.5]];
  const wide = z => 0.5 * (z > 0 && shape !== 'box' ? taper : 1);
  if (shape === 'frustum') return [-0.5, 0.5].flatMap(z => Array.from({ length: 8 }, (_, i) =>
    [Math.cos(i * TURN / 8) * wide(z), Math.sin(i * TURN / 8) * wide(z), z]));
  return [-0.5, 0.5].flatMap(z => [[1, 1], [-1, 1], [-1, -1], [1, -1]].map(([x, y]) => [x * wide(z), y * wide(z), z]));
}
const placed = p => Array.from({ length: p.repeat }, (_, i) => p.yaw + TURN * i / p.repeat).flatMap(yaw => corners(p).map(v => {
  const [x, y, z] = v.map((n, i) => n * p.size[i]), [c, s] = [Math.cos(p.tilt), Math.sin(p.tilt)];
  return kit.frame([0, 0, 0], yaw)(p.center[0] + x * c + z * s, p.center[1] + y, p.center[2] + z * c - x * s);
}));
const bounds = parts => {
  const points = parts.flatMap(placed);
  return [0, 1, 2].map(i => [Math.min(...points.map(p => p[i])), Math.max(...points.map(p => p[i]))]);
};
const near = (a, b, by, what) => assert.ok(Math.abs(a - b) <= by, `${what}: ${a} is not ${b}`);

const road = { body: 'paint', glass: 'glass', tyre: 'tyre', headlight: 'white', taillight: 'red', left: 'amberL', right: 'amberR' };
const rail = { body: 'paint', glass: 'glass', frame: 'steel', headlight: 'white', taillight: 'red' };
const goods = { body: 'paint', frame: 'steel', load: 'cargo', taillight: 'red' };

const onRoads = [
  ...['hatchback', 'sedan', 'estate', 'suv'].map(style => [style, o => kit.car({ ...road, style, ...o }), [4.4, 1.8, 1.55]]),
  ['van', o => kit.van({ ...road, ...o }), [6.2, 2.1, 2.7]],
  ['minibus', o => kit.van({ ...road, windows: true, ...o }), [6, 2, 2.5]],
  ['bus', o => kit.bus({ ...road, door: 'door', sign: 'sign', accent: 'band', ...o }), [18, 2.55, 3.2]],
];
const onRails = [
  ['tram', o => kit.tram({ ...rail, door: 'door', sign: 'sign', accent: 'band', ...o }), [12, 2.4, 3.4]],
  ['locomotive', o => kit.locomotive({ ...rail, accent: 'band', ...o }), [19, 3, 4.2]],
  ['coach', o => kit.wagon({ ...goods, glass: 'glass', accent: 'band', ...o }), [24, 2.8, 4]],
  ...['box', 'flat', 'tank'].map(style => [style, o => kit.wagon({ ...goods, style, ...o }), [14, 2.8, 3.8]]),
];
const styles = ['sailboat', 'motorboat', 'rowboat', 'kayak'];
const boats = styles.map(style => kit.boat({ style, hull: 'paint', deck: 'wood', trim: 'metal', sail: 'sail', glass: 'glass', clothes: 'cloth', skin: 'skin', lamp: 'white' }));
const props = [
  kit.bird({ body: 'grey', tip: 'black' }), kit.mast({ pole: 'steel', lamp: 'white', arm: 3, arms: 2 }),
  kit.tower({ bands: ['red', 'white'], roof: 'red', lamp: 'white' }),
  kit.hut({ wall: 'wall', roof: 'roof', door: 'door', window: 'glass', chimney: 'brick' }),
  kit.lightbar({ base: 'black', left: 'blue', right: 'red' }),
];

test('every model is made of solids that the engine accepts', () => {
  const all = [...onRoads, ...onRails].map(([, build]) => build()).concat(boats, props);
  for (const { parts } of all) {
    assert.ok(parts.length >= 3 && parts.length <= 60, `${parts.length} parts`);
    for (const p of parts) {
      assert.ok(SHAPES.includes(p.shape) && typeof p.material === 'string' && p.material, JSON.stringify(p));
      assert.ok(p.center.length === 3 && p.center.every(Number.isFinite) && p.size.length === 3 && p.size.every(n => Number.isFinite(n) && n > 0), JSON.stringify(p));
      assert.ok(Number.isInteger(p.repeat) && p.repeat >= 1 && p.repeat <= 64 && p.taper >= 0 && Number.isFinite(p.yaw + p.tilt + p.taper));
    }
  }
});

test('vehicles keep to their size, stand on the ground and are centred', () => {
  for (const [name, build, [length, width, height]] of [...onRoads, ...onRails]) {
    const [x, y, z] = bounds(build({ length, width, height }).parts);
    near(x[1] - x[0], width, 0.12, name + ' width');
    near(y[1] - y[0], length, 0.12, name + ' length');
    near(z[1], height, 0.13, name + ' height');
    near(z[0], 0, 1e-9, name + ' ground');
    near(x[0] + x[1], 0, 0.05, name + ' middle');
    near(y[0] + y[1], 0, 0.05, name + ' middle along');
  }
});

test('only the bodywork takes the tint of an actor', () => {
  for (const [name, build] of [...onRoads, ...onRails]) for (const p of build().parts)
    assert.equal(p.fixedColor === true, p.material !== 'paint', `${name} ${p.material}`);
});

test('lamps are at the right ends and sides, and only where they have a material', () => {
  for (const [name, build] of onRoads) {
    const at = material => build().parts.filter(p => p.material === material).map(p => p.center);
    assert.ok(at('white').length === 2 && at('white').every(c => c[1] > 1), name);
    assert.ok(at('red').length === 2 && at('red').every(c => c[1] < -1), name);
    assert.ok(at('amberL').length === 2 && at('amberL').every(c => c[0] < 0), name + ' left is -X when heading +Y');
    assert.ok(at('amberR').length === 2 && at('amberR').every(c => c[0] > 0), name);
    const dark = build({ headlight: undefined, taillight: undefined, left: undefined, right: undefined });
    assert.deepEqual(dark.parts, build().parts.filter(p => !['white', 'red', 'amberL', 'amberR'].includes(p.material)));
  }
});

test('lamps are not buried in the bodywork', () => {
  for (const [name, build] of [...onRoads, ...onRails.slice(0, 2)]) {
    const { parts } = build(), lamp = parts.find(p => p.material === 'white');
    const front = Math.max(...placed(lamp).map(v => v[1])), z = lamp.center[2];
    for (const p of parts.filter(p => p !== lamp && ['box', 'taperedBox'].includes(p.shape) && Math.abs(p.center[2] - z) < p.size[2] / 2)) {
      const up = (z - p.center[2]) / p.size[2] + 0.5, reach = p.center[1] + p.size[1] / 2 * (p.shape === 'box' ? 1 : 1 + (p.taper - 1) * up);
      assert.ok(front > reach - 1e-9 || p.material === lamp.material, `${name}: ${p.material} covers a lamp`);
    }
  }
});

test('transit doors face the kerb unless a platform side is explicit', () => {
  for (const make of [o => kit.bus({ ...road, ...o }), o => kit.tram({ ...rail, ...o }),
    o => kit.tramSections(3, { ...rail, ...o })[1]]) {
    const right = make({ door: 'door' });
    assert.deepEqual(make({ door: 'door', drivingSide: 'right' }), right);
    assert.deepEqual(make({ door: 'door', drivingSide: 'left', side: 1 }), right);
    const doors = make({ door: 'door', drivingSide: 'left' }).parts.filter(p => p.material === 'door');
    assert.ok(doors.length && doors.every(p => p.center[0] < 0));
  }
});

test('tram sections have cabs at the ends of the tram and one pantograph', () => {
  const sections = kit.tramSections(4, { ...rail, length: 9, wire: 5.5 });
  const lamps = s => ['white', 'red'].map(m => s.parts.filter(p => p.material === m).length);
  assert.deepEqual(sections.map(lamps), [[2, 0], [0, 0], [0, 0], [0, 2]]);
  assert.deepEqual(sections.map(s => bounds(s.parts)[2][1] > 5), [false, true, false, false]);
  near(bounds(sections[1].parts)[2][1], 5.5, 1e-9, 'contact wire');
  assert.deepEqual(kit.tramSections(1, rail), [kit.tram(rail)]);
  assert.deepEqual(lamps(kit.tram(rail)), [2, 2]);
  for (const count of [0, 1.5, -1]) assert.throws(() => kit.tramSections(count, rail), RangeError);
});

test('boats float across their waterline and carry a lamp on top', () => {
  boats.forEach(({ parts }, i) => {
    const [x, y, z] = bounds(parts.filter(p => p.material === 'paint'));
    assert.ok(z[0] < -0.02 && z[1] > 0.2, styles[i] + ' floats');
    assert.ok(y[1] - y[0] > 2 * (x[1] - x[0]), styles[i] + ' heads along Y');
  });
  const [sail] = boats, lamp = sail.parts.find(p => p.material === 'white');
  assert.ok(lamp.center[2] > Math.max(...sail.parts.filter(p => p !== lamp).map(p => p.center[2])));
  assert.ok(!kit.boat({ hull: 'paint' }).parts.some(p => p.material !== 'paint'), 'one material is enough');
});

test('props stand on the ground and reach their height', () => {
  const height = 15;
  for (const m of [kit.tower({ bands: ['a', 'b'], roof: 'r', lamp: 'l', height }), kit.tower({ bands: ['a'], roof: 'r', height }), kit.hut({ wall: 'w', roof: 'r', chimney: 'c', height }), kit.mast({ pole: 'p', height })]) {
    const [, , z] = bounds(m.parts);
    near(z[0], 0, 1e-9, 'ground');
    near(z[1], height, 1e-9, 'top');
  }
});

test('finish makes entries and model drops what is left out', () => {
  assert.deepEqual(Object.fromEntries([...kit.finish('plaster', ['a', 'b']), ...kit.finish('tiles', ['c'])]), { a: 'plaster', b: 'plaster', c: 'tiles' });
  const box = kit.part('box', 'a', [0, 0, 0], [1, 1, 1]);
  assert.deepEqual(kit.model([box, null, [undefined && box, [box], false]]), { parts: [box, box] });
  assert.deepEqual(kit.model(box, { distant: { model: 'far', from: 90 } }), { parts: [box], distant: { model: 'far', from: 90 } });
  assert.throws(() => kit.model([null]), RangeError);
});

test('moved parts keep their shape, also when they are turned or repeated', () => {
  const parts = [
    kit.part('taperedBox', 'a', [1, 0.5, 2], [1, 2, 3], { yaw: 0.7, tilt: 0.3, taper: 0.5 }),
    kit.part('frustum', 'b', [2, 0, 1], [0.4, 0.4, 1], { repeat: 5, yaw: 0.2 }),
    kit.barrel('c', [0.5, 1, 2], [1, 4, 2]), kit.axle('d', [1, 0, 0.5], 1, 0.2),
  ];
  const by = [3, -2, 1], before = parts.flatMap(placed), after = kit.moved(parts, by).flatMap(placed);
  assert.equal(after.length, before.length);
  after.forEach((v, i) => v.forEach((n, k) => near(n, before[i][k] + by[k], 1e-9, 'corner')));
  assert.equal(kit.moved(parts, [0, 0, 5]).length, parts.length, 'a ring stays one part when it only rises');
});

test('axles lie along X and barrels along Y with the given size', () => {
  const size = parts => bounds(parts).map(([a, b]) => b - a);
  size([kit.axle('a', [0, 0, 0], 2, 0.5)]).forEach((n, i) => near(n, [0.5, 2, 2][i], 1e-9, 'axle'));
  const barrel = bounds([kit.barrel('a', [1, 2, 3], [2, 6, 4])]);
  barrel.forEach(([a, b], i) => { near(b - a, [2, 6, 4][i], 1e-9, 'barrel'); near((a + b) / 2, [1, 2, 3][i], 1e-9, 'barrel centre'); });
});

test('unknown styles are refused', () => {
  assert.throws(() => kit.car({ ...road, style: 'rocket' }), /Unknown car style rocket/);
  assert.throws(() => kit.wagon({ ...goods, style: 'toString' }), /Unknown wagon style/);
  assert.throws(() => kit.wagon(goods), /needs glass/);
  assert.throws(() => kit.boat({ hull: 'a', style: 'raft' }), /Unknown boat style raft/);
  assert.throws(() => kit.tram({ ...rail, ends: 'middle' }), /Unknown ends middle/);
});
