import assert from 'node:assert/strict';
import test from 'node:test';
import * as kit from '../kit/index.js';

const square = (x, y, r) => [[x - r, y - r], [x + r, y - r], [x + r, y + r], [x - r, y + r]];
const kinds = [{ model: 'oak', weight: 3, scale: [0.8, 1.2], broad: [0.9, 1.1], room: 1 }, { model: 'pine', room: 1 }];
const wood = { area: [square(0, 0, 100)], spacing: 5, kinds, seed: 7 };
const near = (a, b, tolerance = 1e-9) => assert.ok(Math.abs(a - b) <= tolerance, `${a} is not ${b}`);
const closest = plants => plants.reduce((least, p, i) => {
  for (const q of plants.slice(i + 1)) least = Math.min(least, Math.hypot(p.at[0] - q.at[0], p.at[1] - q.at[1]));
  return least;
}, Infinity);
const sorted = plants => plants.map(p => JSON.stringify(p)).sort();

test('the same seed scatters the same plants and another seed other ones', () => {
  const plants = kit.scatter(wood);
  assert.equal(plants.length, 1600);
  assert.deepEqual(kit.scatter(wood), plants);
  assert.notDeepEqual(kit.scatter({ ...wood, seed: 8 }), plants);
  for (const { at, yaw, scale, variation } of plants) {
    assert.ok([...at, yaw, ...scale].every(Number.isFinite) && yaw >= 0 && yaw < 2 * Math.PI && variation >= 0 && variation < 1);
    assert.ok(scale[2] >= 0.8 && scale[2] <= 1.2 && scale[0] === scale[1] && scale[0] >= 0.89 * scale[2] && scale[0] <= 1.11 * scale[2]);
  }
});

test('kinds follow their weights', () => {
  const oaks = kit.scatter(wood).filter(p => p.model === 'oak').length;
  assert.ok(oaks > 1100 && oaks < 1300, `${oaks} of 1600`);
  assert.deepEqual([0, 0.74, 0.76, 0.999999].map(v => kit.pick(kinds, v).model), ['oak', 'oak', 'pine', 'pine']);
  const some = [{ model: 'none', weight: 0 }, { model: 'one' }, { model: 'last', weight: 0 }];
  assert.deepEqual([0, 0.5, 1].map(v => kit.pick(some, v).model), ['one', 'one', 'one']);
  assert.equal(kit.pick([], 0.5), undefined);
  assert.deepEqual(kit.scatter({ ...wood, kinds: [] }), []);
  const split = kit.scatter({ ...wood, kinds: x => [{ model: x < 0 ? 'west' : 'east' }] });
  assert.ok(split.every(p => p.model === (p.at[0] < 0 ? 'west' : 'east')));
});

test('plants keep to the area and off roads, water and buildings', () => {
  const area = [square(0, 0, 100), square(40, 40, 20)], road = [[-120, -30], [0, -10], [120, -50]];
  const lake = [square(-50, 50, 25), square(-50, 50, 8)], home = square(60, -70, 9);
  const taken = new kit.Obstacles().line(road, 8).area(lake).area([home]);
  const plants = kit.scatter({ ...wood, area, free: ([x, y], room) => taken.free(x, y, room) });
  assert.ok(plants.length > 900);
  for (const { at: [x, y] } of plants) {
    assert.ok(kit.insideArea(area, x, y) && !kit.inside(area[1], x, y));
    assert.ok(kit.toLine(x, y, road) > 5 && !kit.insideArea(lake, x, y) && !kit.inside(home, x, y));
    assert.ok(kit.toLine(x, y, [...home, home[0]]) > 1);
  }
  assert.ok(plants.some(({ at: [x, y] }) => kit.inside(lake[1], x, y)), 'trees on the island');
  const all = new Set(sorted(kit.scatter({ ...wood, area })));
  assert.ok(sorted(plants).every(p => all.has(p)), 'an obstacle changes no other plant');
});

test('density, ground and slope thin a wood', () => {
  assert.equal(kit.scatter({ ...wood, density: 0 }).length, 0);
  const half = kit.scatter({ ...wood, density: 0.5 }).length;
  assert.ok(half > 700 && half < 900, `${half} of 1600`);
  assert.ok(kit.scatter({ ...wood, density: x => x > 20 ? 1 : 0 }).every(p => p.at[0] > 20));
  const height = (x, y) => y > 50 ? NaN : x > 0 ? x * 0.8 : 3;
  const plants = kit.scatter({ ...wood, height, steep: 0.5, sink: 0.25 });
  assert.ok(plants.length > 500 && plants.every(({ at: [x, y, z] }) => x < 0.5 && y <= 50 && z === height(x, y) - 0.25));
  assert.ok(kit.scatter({ ...wood, height }).some(p => p.at[0] > 50));
});

test('plants stay apart', () => {
  assert.ok(closest(kit.scatter(wood)) < 3);
  for (const apart of [3, 5, 12]) {
    const plants = kit.scatter({ ...wood, apart });
    assert.ok(plants.length > 50 && closest(plants) >= apart, `${plants.length} plants, ${closest(plants)} of ${apart} m`);
  }
  assert.ok(closest(kit.scatter({ ...wood, jitter: 0 })) >= 5 - 1e-9);
});

test('tiles side by side give the plants of the whole', () => {
  for (const apart of [0, 4, 9]) {
    const options = { ...wood, apart, free: ([x, y]) => Math.hypot(x, y) > 12 }, whole = kit.scatter(options);
    const parts = [];
    for (let x = -100; x < 100; x += 40) for (let y = -100; y < 100; y += 50) parts.push(...kit.scatter({ ...options, box: [x, y, x + 40, y + 50] }));
    assert.deepEqual(sorted(parts), sorted(whole));
  }
  const { area, ...open } = wood;
  assert.equal(kit.scatter({ ...open, box: [0, 0, 50, 50] }).length, 100);
});

test('impossible plantings are errors', () => {
  for (const wrong of [{ spacing: 0 }, { spacing: NaN }, { apart: -1 }, { area: undefined }, { area: [[]] }, { area: undefined, box: [0, 0, Infinity, 1] }])
    assert.throws(() => kit.scatter({ ...wood, ...wrong }), RangeError);
  assert.throws(() => kit.alley({ line: [[0, 0], [9, 0]], spacing: 0, kinds }), RangeError);
});

test('an alley has equal gaps and stands off the edge on both sides', () => {
  const plants = kit.alley({ line: [[0, 0], [100, 0]], width: 6, offset: 2, spacing: 10, kinds });
  assert.equal(plants.length, 22);
  for (const side of [5, -5]) {
    const row = plants.filter(p => p.at[1] === side).map(p => p.at[0]);
    assert.equal(row.length, 11);
    row.forEach((x, i) => near(x, i * 10));
  }
  const line = [[0, 0], [0, 47]], one = sides => kit.alley({ line, offset: 3, spacing: 10, sides, kinds });
  assert.ok(one('left').every(p => p.at[0] === -3) && one('right').every(p => p.at[0] === 3));
  assert.deepEqual(one('left').map(p => p.at[1]), [3.5, 13.5, 23.5, 33.5, 43.5]);
  assert.equal(kit.alley({ line, spacing: 10, kinds }).length, 5, 'one row on the line itself');
});

test('an alley measures along bends and keeps out of both arms', () => {
  const line = [[0, 0], [33, 0], [33, 0], [33, 40], [70, 40]];
  const middle = kit.alley({ line, spacing: 5, kinds });
  assert.equal(middle.length, 23);
  assert.ok(middle.every(({ at: [x, y] }) => kit.toLine(x, y, line) < 1e-9));
  const rows = kit.alley({ line, width: 6, offset: 1.5, spacing: 5, kinds });
  assert.ok(rows.length > 36 && rows.length < 46, `${rows.length} plants`);
  assert.ok(rows.every(({ at: [x, y] }) => Math.abs(kit.toLine(x, y, line) - 4.5) < 1e-9));
});

test('an alley varies within its limits and leaves gaps where it may not stand', () => {
  const options = { line: [[0, 0], [400, 0]], width: 4, offset: 1, spread: 2, spacing: 8, jitter: 0.5, kinds, seed: 3 };
  const plants = kit.alley(options);
  assert.deepEqual(kit.alley(options), plants);
  assert.notDeepEqual(kit.alley({ ...options, seed: 4 }), plants);
  assert.ok(plants.every(({ at: [x, y] }) => x >= 0 && x <= 400 && Math.abs(y) >= 3 && Math.abs(y) <= 5));
  assert.ok(new Set(plants.map(p => p.at[1])).size > 90);
  for (const side of [1, -1]) {
    const row = plants.filter(p => p.at[1] * side > 0).map(p => p.at[0]);
    assert.ok(row.slice(1).every((x, i) => x - row[i] >= 4 - 1e-9 && x - row[i] <= 12 + 1e-9));
  }
  const taken = new kit.Obstacles().line([[200, -50], [200, 50]], 20);
  const rest = kit.alley({ ...options, free: ([x, y], room) => taken.free(x, y, room) });
  assert.deepEqual(rest, plants.filter(p => Math.abs(p.at[0] - 200) > 11));
  assert.ok(rest.length < plants.length);
  for (const line of [[], [[1, 1]], [[1, 1], [1, 1]]]) assert.deepEqual(kit.alley({ ...options, line }), []);
});

test('the index finds what a search of every box finds', () => {
  const next = kit.random(5), index = new kit.SpatialIndex(10), boxes = [];
  for (let i = 0; i < 600; i++) {
    const x = (next() - 0.5) * 400, y = (next() - 0.5) * 400, size = i % 100 ? 15 : 900;
    boxes.push([x, y, x + next() * size, y + next() * size]);
    index.add(i, boxes[i]);
  }
  assert.equal(index.size, 600);
  const touching = q => boxes.flatMap((b, i) => b[0] <= q[2] && b[2] >= q[0] && b[1] <= q[3] && b[3] >= q[1] ? [i] : []);
  for (let n = 0; n < 400; n++) {
    const x = (next() - 0.5) * 500, y = (next() - 0.5) * 500, reach = n % 4 ? next() * 30 : 0;
    assert.deepEqual(index.near(x, y, reach), touching([x - reach, y - reach, x + reach, y + reach]));
  }
  assert.deepEqual(index.query([-Infinity, -Infinity, Infinity, Infinity]), boxes.map((_, i) => i));
  assert.deepEqual(index.query([-300, 5, 300, 6]), touching([-300, 5, 300, 6]));
  assert.throws(() => index.add(0, [0, 0, NaN, 1]), RangeError);
  assert.throws(() => index.add(0, [2, 0, 1, 1]), RangeError);
  assert.throws(() => new kit.SpatialIndex(0), RangeError);
});

test('obstacles measure like a search of every shape', () => {
  const next = kit.random(9), place = () => [(next() - 0.5) * 300, (next() - 0.5) * 300];
  const taken = new kit.Obstacles(12), lines = [], circles = [], areas = [];
  for (let i = 0; i < 40; i++) {
    const a = place(), line = [a, [a[0] + next() * 60, a[1] + next() * 60], place()], width = next() * 6;
    lines.push({ line, width }); taken.line(line, width);
    const at = place(), radius = next() * 5;
    circles.push({ at, radius }); taken.circle(at, radius);
    const [x, y] = place(), rings = [square(x, y, 12), square(x, y, 5)];
    areas.push(rings); taken.area(rings);
  }
  const closed = ring => [...ring, ring[0]];
  const exact = (x, y) => areas.some(rings => kit.insideArea(rings, x, y)) ? 0 : Math.max(0, Math.min(
    ...lines.map(({ line, width }) => kit.toLine(x, y, line) - width / 2),
    ...circles.map(({ at, radius }) => Math.hypot(x - at[0], y - at[1]) - radius),
    ...areas.flat().map(ring => kit.toLine(x, y, closed(ring)))));
  let open = 0;
  for (let n = 0; n < 1500; n++) {
    const [x, y] = place(), d = exact(x, y), reach = next() * 10;
    near(taken.distance(x, y), d);
    if (d <= reach) near(taken.distance(x, y, reach), d);
    else assert.equal(taken.distance(x, y, reach), Infinity);
    assert.equal(taken.free(x, y, reach), d > reach);
    if (d > 0) open++;
  }
  assert.ok(open > 100 && open < 1400);
  assert.ok(new kit.Obstacles().free(0, 0, 1e9));
  assert.equal(new kit.Obstacles().area([]).line([[0, 0]], 2).distance(4, 0), 3);
});

test('boxes, lines and rings on the ground', () => {
  assert.deepEqual(kit.bounds([[3, -1], [-2, 5], [0, 0]]), [-2, -1, 3, 5]);
  assert.equal(kit.toLine(3, 4, [[0, 0]]), 5);
  assert.equal(kit.toLine(3, 4, []), Infinity);
  assert.equal(kit.toLine(5, 2, [[0, 0], [10, 0], [10, 10]]), 2);
  const box = { at: [12, -7], size: [20, 8], yaw: 0.6 }, found = kit.orientedBox(kit.boxRing(box));
  near(found.yaw, 0.6);
  [...found.at, ...found.size].forEach((v, i) => near(v, [12, -7, 20, 8][i]));
});

test('typed arrays survive Base64', () => {
  const next = kit.random(2), values = Array.from({ length: 70001 }, () => (next() - 0.5) * 65535);
  for (const Type of [Int8Array, Uint8Array, Uint8ClampedArray, Int16Array, Uint16Array, Int32Array, Uint32Array, Float32Array, Float64Array]) {
    const data = Type.from(values), text = kit.toBase64(data);
    assert.equal(text, Buffer.from(data.buffer).toString('base64'));
    assert.deepEqual(kit.fromBase64(text, Type), data);
  }
  for (let n = 0; n < 5; n++) assert.deepEqual(kit.fromBase64(kit.toBase64(new Uint8Array(n).fill(255))), new Uint8Array(n).fill(255));
  const large = BigInt64Array.of(-5n, 2n ** 60n);
  assert.deepEqual(kit.fromBase64(kit.toBase64(large), BigInt64Array), large);
});

test('Base64 holds only the bytes of a view', () => {
  const all = Int16Array.of(-32768, -1, 0, 1, 32767), view = all.subarray(1, 4);
  assert.deepEqual(kit.fromBase64(kit.toBase64(view), Int16Array), Int16Array.of(-1, 0, 1));
  assert.equal(kit.toBase64(new DataView(all.buffer, 2, 6)), kit.toBase64(view));
  assert.equal(kit.toBase64(all.buffer), kit.toBase64(all));
  assert.equal(kit.toBase64(new TextEncoder().encode('forest')), 'Zm9yZXN0');
  assert.throws(() => kit.fromBase64('AAAA', Int16Array), RangeError);
  assert.throws(() => kit.fromBase64('*'));
});

test('tiles keep the variation of a plant', () => {
  const tiles = new kit.Tiles(50), [plant] = kit.scatter(wood);
  tiles.plant(plant.model, plant.at, plant.yaw, plant.scale, plant.variation);
  tiles.plant('oak', [0, 0, 0], 0, [1, 1, 1]);
  const { id, ...instance } = tiles.list('wood')[0].instances[0];
  assert.deepEqual(instance, plant);
  assert.equal(tiles.list('wood')[1].instances[0].variation, 0);
});

test('undergrowth is made of blades that rise from the ground and end at a reach', () => {
  for (const [name, make] of Object.entries({ turf: kit.turf, meadow: kit.meadow, tallGrass: kit.tallGrass, weeds: kit.weeds, fern: kit.fern, bramble: kit.bramble })) {
    const plant = make(3, 'green');
    assert.deepEqual(make(3, 'green'), plant, name);
    assert.notDeepEqual(make(4, 'green'), plant, name);
    assert.deepEqual([plant.reach, make(3, 'green', { reach: 12 }).reach], [35, 12], name);
    assert.ok(plant.parts.length > 20 && plant.parts.length < 500, `${name} has ${plant.parts.length} blades`);
    for (const { shape, material, center, size, taper } of plant.parts) {
      assert.deepEqual([shape, material], ['blade', 'green'], name);
      assert.ok([...center, ...size, taper].every(Number.isFinite) && size.every(v => v > 0) && taper >= 0, name);
      assert.ok(center[2] >= -0.05 && center[2] + size[2] < 1.2, `${name} from ${center[2]} by ${size[2]}`);
    }
    assert.ok(Math.min(...plant.parts.map(p => p.center[2])) < 0.1, `${name} touches the ground`);
  }
  const mixed = kit.meadow(2, 'green', { straw: 'straw', leaves: 'herb', flowers: 'white', seeds: 'dock', heads: 3, spikes: 2 });
  assert.deepEqual([...new Set(mixed.parts.map(p => p.material))].sort(), ['dock', 'green', 'herb', 'straw', 'white']);
  assert.equal(mixed.parts.filter(p => p.material === 'white').length, 18);
  assert.equal(kit.tallGrass(1, 'green', { ears: 'straw' }).parts.filter(p => p.material === 'straw').length, 9);
});

test('leaning lays a plant on the slope for every yaw', () => {
  for (const [a, b] of [[0, 0], [0.5, 0], [0, -0.7], [0.3, 0.6]]) for (let yaw = 0; yaw < 6; yaw += 0.7) {
    const [x, y] = kit.leaning((px, py) => a * px + b * py + 4, 3, 5, yaw);
    // The upright of the plant after the turns about X, Y and Z.
    const up = [Math.sin(y) * Math.cos(x), -Math.sin(x), Math.cos(y) * Math.cos(x)], long = Math.hypot(a, b, 1);
    const turned = [up[0] * Math.cos(yaw) - up[1] * Math.sin(yaw), up[0] * Math.sin(yaw) + up[1] * Math.cos(yaw), up[2]];
    [-a / long, -b / long, 1 / long].forEach((v, k) => near(turned[k], v));
  }
  const tiles = new kit.Tiles(50);
  tiles.plant('turf', [1, 2, 3], 0, [1, 1, 1], 0, [0.1, 0.2]);
  assert.deepEqual(tiles.list('wood')[0].instances[0].tilt, [0.1, 0.2]);
});
