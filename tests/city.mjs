import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { Buildings, GeometryLimitError } from '../city/index.js';
import { earcut } from '../city/earcut.js';
import { Near } from '../city/near.js';
import { hash } from '../city/shape.js';
import { packTile } from '../sdk/index.js';

const style = {
  wallPalette: ['cream', 'ochre', 'grey'], facades: { brick: 'brick', glass: 'curtain', arch: 'arch', occupiedArch: 'arch-lit' },
  roofMaterials: { tile: 'tile', chimney: 'stack' }, flatRoof: 'tar', pitchedRoof: 'clay', glazing: 'glass', trim: 'stone',
  balconyKinds: ['apartments', 'block'], balconyEvery: 2, balconyDepth: 0.9, bayWidth: 3, storeyHeight: 3,
  windowWidth: 1.2, windowHeight: 1.4, sillHeight: 0.9, roofSlope: 0.5,
  inferredRoof: { maxRise: 2, flatFromLevel: 6, palette: ['red', 'blue', 'brown', 'black'] },
  occupied: { glazing: 'lit', fraction: 0.4 },
};

const box = (x, y, w, d) => [[x, y], [x + w, y], [x + w, y + d], [x, y + d]];
const home = (key, outer, more = {}) => ({ key, outer, levels: 2, ...more });
const draw = (city, options, use = style) => new Buildings(city, use).meshes('t', options);
const one = (building, options) => draw({ buildings: [building] }, options);
const part = (meshes, id) => meshes.find(m => m.id === id);
const ends = (meshes, role) => meshes.filter(m => m.id.endsWith('/' + role));
const heights = meshes => meshes.flatMap(m => m.vertices.map(v => v[2]));
const top = meshes => Math.max(...heights(meshes));
const bottom = meshes => Math.min(...heights(meshes));
const close = (a, b, message) => assert.ok(Math.abs(a - b) < 1e-9, message ?? `${a} is not ${b}`);
const byId = meshes => [...meshes].sort((a, b) => a.id.localeCompare(b.id));

/** The flat area of every triangle of a mesh, seen from above. */
function areas(mesh) {
  const out = [];
  for (let i = 0; i < mesh.indices.length; i += 3) {
    const [a, b, c] = mesh.indices.slice(i, i + 3).map(j => mesh.vertices[j]);
    out.push(Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1])) / 2);
  }
  return out;
}
const area = mesh => areas(mesh).reduce((a, b) => a + b, 0);

/** Height of the roof above a place, from the triangle that holds it. */
function roofAt(mesh, x, y) {
  for (let i = 0; i < mesh.indices.length; i += 3) {
    const [a, b, c] = mesh.indices.slice(i, i + 3).map(j => mesh.vertices[j]);
    const det = (b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1]);
    if (Math.abs(det) < 1e-9) continue;
    const u = ((x - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (y - a[1])) / det;
    const v = ((b[0] - a[0]) * (y - a[1]) - (x - a[0]) * (b[1] - a[1])) / det;
    if (u >= -1e-9 && v >= -1e-9 && u + v <= 1 + 1e-9) return a[2] + u * (b[2] - a[2]) + v * (c[2] - a[2]);
  }
}

const quarter = {
  buildings: [
    home('mill', box(0, 0, 24, 9), { levels: 4, kind: 'apartments', facade: 'brick', roof: { shape: 'gabled' } }),
    home('house', box(24, 0, 9, 9), { roof: { shape: 'pitched', assumed: true } }),
    home('shed', box(33, 0, 4, 5), { levels: undefined, wallHeight: 2.6, windows: false }),
    home(17, box(0, 20, 30, 20), { levels: 7, holes: [box(8, 26, 12, 8)], roof: { shape: 'hipped', assumed: true } }),
  ],
  neighbours: [home('tower', box(-12, 0, 12, 9), { levels: 9 })],
  streets: [{ line: [[-20, -6], [50, -6]] }],
};

test('the same data gives the same meshes, also after JSON', () => {
  const first = draw(quarter);
  assert.deepEqual(draw(quarter), first);
  assert.deepEqual(draw(JSON.parse(JSON.stringify(quarter))), first);
  const made = new Buildings(quarter, style);
  assert.deepEqual(made.meshes('t'), first);
  assert.deepEqual(made.meshes('t'), first);
});

test('another seed changes finishes and lights but no wall', () => {
  const first = draw(quarter);
  const seen = new Set();
  for (let seed = 0; seed < 12; seed++) {
    const next = new Buildings(quarter, style, { seed }).meshes('t');
    assert.deepEqual(ends(next, 'walls').map(m => m.vertices), ends(first, 'walls').map(m => m.vertices));
    seen.add(JSON.stringify([ends(next, 'walls').map(m => m.material), ends(next, 'occupied/windows').map(m => m.indices.length)]));
  }
  assert.ok(seen.size > 1);
});

test('the order of the data only orders the meshes', () => {
  const turned = {
    buildings: [...quarter.buildings].reverse(),
    neighbours: [...quarter.neighbours].reverse(),
    streets: [{ line: [...quarter.streets[0].line].reverse() }],
  };
  assert.deepEqual(byId(draw(turned)), byId(draw(quarter)));
});

test('the input stays as it was and the direction of an outline does not matter', () => {
  const copy = structuredClone(quarter);
  draw(quarter);
  assert.deepEqual(quarter, copy);
  const outer = box(0, 0, 14, 9), hole = box(4, 3, 4, 3);
  const roof = { shape: 'hipped' };
  const plain = one(home('a', outer, { holes: [hole], roof }));
  const other = [...outer.slice(2), ...outer.slice(0, 2)].reverse();
  assert.deepEqual(one(home('a', [...other, other[0]], { holes: [[...hole].reverse()], roof })), plain);
});

test('each roof covers its outline around a courtyard and meets the walls', () => {
  const outer = box(0, 0, 20, 12), hole = box(6, 4, 8, 4);
  const rises = { flat: 0, gabled: 3, hipped: 3, pyramidal: 3, dome: 3, skillion: 6, pitched: 3 };
  for (const [shape, rise] of Object.entries(rises)) {
    const meshes = one(home('a', outer, { holes: [hole], roof: { shape } }), { facades: false });
    const [walls, roof] = [part(meshes, 't/a/0/walls'), part(meshes, 't/a/0/roof')];
    close(area(roof), 20 * 12 - 8 * 4, shape + ' area');
    for (const [x, y, z] of roof.vertices)
      assert.ok(x >= -1e-9 && x <= 20 + 1e-9 && y >= -1e-9 && y <= 12 + 1e-9 && z >= 6 - 1e-9 && z <= 6 + rise + 1e-9, shape);
    close(bottom([walls]), -1);
    if (shape === 'pyramidal' || shape === 'dome') assert.ok(top([roof]) < 9 && top([roof]) > 6, 'the tip is over the courtyard');
    else close(top([roof]), 6 + rise, shape + ' top');
    for (const [x, y, z] of walls.vertices) if (z > 0) close(z, roofAt(roof, x, y), shape + ' wall meets roof');
  }
});

test('a pitched roof is hipped when compact and gabled when long', () => {
  const walls = outer => part(one(home('a', outer, { roof: { shape: 'pitched' } }), { facades: false }), 't/a/0/walls');
  close(top([walls(box(0, 0, 10, 9))]), 6);
  close(top([walls(box(0, 0, 20, 8))]), 8);
});

test('direction and orientation turn the ridge', () => {
  const roof = more => part(one(home('a', box(0, 0, 20, 8), { roof: { shape: 'skillion', ...more } }), { facades: false }), 't/a/0/roof');
  const east = roof({ direction: Math.PI / 2 });
  for (const [x, , z] of east.vertices) if (x > 19.9) close(z, 6);
  assert.ok(east.vertices.some(([x, , z]) => x < 0.1 && z > 13.9));
  close(top([roof({})]), 10);
  close(top([roof({ orientation: 'across' })]), 14);
});

test('a total height keeps the top and a wall height the eaves', () => {
  const shape = { shape: 'gabled' };
  const total = one(home('a', box(0, 0, 12, 8), { levels: undefined, height: 9, roof: shape }));
  close(top(ends(total, 'roof')), 9);
  close(bottom(ends(total, 'roof')), 7);
  const eaves = one(home('a', box(0, 0, 12, 8), { levels: undefined, wallHeight: 9, roof: shape }));
  close(bottom(ends(eaves, 'roof')), 9);
  close(top(ends(eaves, 'roof')), 11);
  close(top(ends(one(home('a', box(0, 0, 12, 8), { levels: 3 })), 'roof')), 9);
  close(top(ends(one(home('a', box(0, 0, 12, 8), { levels: undefined, wallHeight: 0.5 })), 'roof')), 2);
});

test('walls stand on sloping ground', () => {
  const meshes = one(home('a', box(0, 0, 12, 8), { base: 41.5, foot: 37.25 }));
  close(bottom(ends(meshes, 'walls')), 37.25);
  close(top(ends(meshes, 'walls')), 47.5);
  assert.ok(bottom(ends(meshes, 'windows')) > 41.5);
  close(bottom(ends(one(home('a', box(0, 0, 12, 8), { base: 10 })), 'walls')), 9);
});

test('a guessed roof is limited, flat on tall buildings and finished from the palette', () => {
  const roof = (more, levels = 2) =>
    part(one(home('a', box(0, 0, 30, 16), { levels, roof: { shape: 'gabled', assumed: true, ...more } }), { facades: false }), 't/a/0/roof');
  close(top([roof({})]), 8);
  assert.ok(style.inferredRoof.palette.includes(roof({}).material));
  close(top([roof({}, 6)]), 18);
  assert.equal(roof({}, 6).material, 'tar');
  for (const measured of [{ height: 4 }, { slope: 0.5 }, { direction: 0 }, { orientation: 'along' }]) {
    assert.equal(roof(measured).material, 'clay');
    assert.ok(top([roof(measured)]) > 8);
    assert.ok(top([roof(measured, 6)]) > 18);
  }
  assert.equal(roof({ material: 'tile' }).material, 'tile');
});

test('chimneys stand on guessed pitched houses', () => {
  const house = home('a', box(0, 0, 24, 12), { roof: { shape: 'gabled', assumed: true } });
  const stacks = ends(one(house), 'chimneys');
  assert.equal(stacks.length, 1);
  assert.equal(stacks[0].material, 'stack');
  assert.ok(bottom(stacks) > 6 && top(stacks) > 8);
  assert.equal(ends(one(house), 'caps').length, 1);
  assert.equal(ends(one(house, { facades: false }), 'chimneys').length, 0);
  assert.equal(ends(one({ ...house, levels: 1 }), 'chimneys').length, 0);
});

test('houses with one ridge meet at one height and share a finish', () => {
  const ridge = { axis: [1, 0], extent: { along: [0, 14], across: [0, 10] } };
  const roof = { shape: 'pitched', assumed: true, ridge, group: 5 };
  const meshes = draw({ buildings: [home('a', box(0, 0, 7, 10), { roof }), home('b', box(7, 2, 7, 6), { roof })] }, { facades: false });
  const [a, b] = ends(meshes, 'roof');
  assert.equal(a.material, b.material);
  close(roofAt(a, 7, 5), roofAt(b, 7, 5));
  close(roofAt(a, 7, 5), 8);
  // Alone, the narrow house has its own ridge along its longest edge.
  const alone = part(one(home('a', box(0, 0, 7, 10), { roof: { shape: 'pitched' } }), { facades: false }), 't/a/0/roof');
  close(roofAt(alone, 3.5, 5), 7.75);
});

/** Lower edge of every window of a mesh list, with the middle of the window. */
const windows = meshes => meshes.filter(m => m.id.endsWith('windows')).flatMap(m => {
  const out = [];
  for (let i = 0; i < m.vertices.length; i += 4) {
    const [a, b, c] = m.vertices.slice(i, i + 3);
    out.push({ x: (a[0] + b[0]) / 2, y: (a[1] + b[1]) / 2, low: a[2], high: c[2] });
  }
  return out;
});

test('a neighbour hides the windows that it covers', () => {
  const tall = home('a', box(0, 0, 12, 9), { levels: 4 });
  const low = home('b', box(12, 0, 8, 9));
  const side = meshes => windows(meshes.filter(m => m.id.startsWith('t/a/'))).filter(w => w.x > 12);
  assert.equal(side(draw({ buildings: [tall] })).length, 12);
  for (const city of [{ buildings: [tall], neighbours: [low] }, { buildings: [tall, low] }]) {
    const seen = side(draw(city));
    assert.equal(seen.length, 6);
    assert.ok(seen.every(w => w.high > 6));
  }
  // Parts of one building do not hide each other.
  assert.equal(side(draw({ buildings: [tall, { ...low, key: 'a', part: 1 }] })).filter(w => w.x < 12.1).length, 12);
});

test('the entrance faces the street', () => {
  const house = home('a', box(0, 0, 12, 9));
  const door = line => {
    const doors = windows(draw({ buildings: [house], streets: line ? [{ line }] : [] })).filter(w => w.low < 0.1);
    assert.equal(doors.length, 1);
    return doors[0];
  };
  assert.ok(door([[-10, -5], [30, -5]]).y < 0);
  assert.ok(door([[-10, 14], [30, 14]]).y > 9);
  assert.ok(door([[18, -10], [18, 30]]).x > 12);
  // Without a street it is on the longest edge.
  assert.ok(door().y < 0);
  // Too far to face.
  assert.ok(door([[-10, 60], [30, 60]]).y < 0);
});

test('one building alone has the meshes it has among the others', () => {
  const made = new Buildings(quarter, style);
  const all = made.meshes('t');
  for (const { key } of quarter.buildings)
    assert.deepEqual(made.meshes('t', { only: key }), all.filter(m => m.id.startsWith(`t/${key}/`)));
  assert.throws(() => made.meshes('t', { only: 'tower' }), /no building has the key "tower"/);
});

test('far detail keeps only walls and roofs', () => {
  const near = draw(quarter);
  assert.ok(near.length > 2 * quarter.buildings.length);
  assert.deepEqual(draw(quarter, { facades: false }), near.filter(m => /\/(walls|roof)$/.test(m.id)));
});

test('plain walls have no windows', () => {
  assert.deepEqual(one(home('shed', box(0, 0, 12, 9), { windows: false })).map(m => m.id), ['t/shed/0/walls', 't/shed/0/roof']);
});

test('meshes have their names in a fixed order', () => {
  const meshes = one(home('a', box(0, 0, 24, 12), { levels: 4, part: 3, roof: { shape: 'gabled', assumed: true } }));
  assert.deepEqual(meshes.map(m => m.id.slice('t/a/3/'.length)), [
    'walls', 'roof', 'windows', 'occupied/windows', 'arched/windows', 'arched/occupied/windows', 'trim', 'chimneys', 'caps',
  ]);
  for (const m of meshes) {
    assert.ok(m.indices.length % 3 === 0 && m.indices.every(i => i >= 0 && i < m.vertices.length), m.id);
    assert.ok(m.vertices.every(v => v.length === 3 && v.every(Number.isFinite)), m.id);
  }
});

test('the limit counts indices', () => {
  const made = new Buildings(quarter, style);
  const total = made.meshes('t').reduce((n, m) => n + m.indices.length, 0);
  assert.ok(made.meshes('t', { limit: total }).length);
  assert.ok(made.meshes('t', { limit: Infinity }).length);
  assert.throws(() => made.meshes('t', { limit: total - 1 }), GeometryLimitError);
  for (const limit of [-1, NaN, '7']) assert.throws(() => made.meshes('t', { limit }), /limit must be/);
  const narrow = new Buildings({ buildings: [home('a', box(0, 0, 12, 9))] }, { ...style, bayWidth: 1e-7 });
  assert.throws(() => narrow.meshes('t', { limit: Infinity }), GeometryLimitError);
});

test('bad data fails with the key of the building', () => {
  const outer = box(0, 0, 5, 5);
  const bad = (building, message) => assert.throws(() => new Buildings({ buildings: [building] }, style), message);
  const good = { key: 'way/7', outer, levels: 1 };
  bad({ ...good, levels: 0 }, /Building "way\/7": levels must be a positive number/);
  bad({ ...good, levels: null }, /levels must be/);
  bad({ ...good, levels: undefined }, /levels, height or wallHeight is missing/);
  bad({ ...good, height: 4, wallHeight: 3 }, /height or wallHeight, not both/);
  bad({ ...good, height: Infinity }, /height must be/);
  bad({ ...good, name: 'Mill' }, /unknown field name/);
  bad({ ...good, key: '' }, /key must be/);
  bad({ outer, levels: 1 }, /key is missing/);
  bad({ ...good, part: 1.5 }, /part must be/);
  bad({ ...good, outer: undefined }, /outer must be a list/);
  bad({ ...good, outer: [[0, 0], [1, NaN]] }, /outer\[1\] must be a place/);
  bad({ ...good, holes: [[[0]]] }, /holes\[0\]\[0\] must be a place/);
  bad({ ...good, base: '1' }, /base must be/);
  bad({ ...good, foot: NaN }, /foot must be/);
  bad({ ...good, windows: 1 }, /windows must be/);
  bad({ ...good, facade: 2 }, /facade must be text/);
  bad({ ...good, roof: {} }, /roof.shape is missing/);
  bad({ ...good, roof: { shape: 'mansard' } }, /roof.shape must be one of/);
  bad({ ...good, roof: { shape: 'flat', pitch: 1 } }, /unknown field roof.pitch/);
  bad({ ...good, roof: { shape: 'gabled', slope: -1 } }, /roof.slope must be/);
  bad({ ...good, roof: { shape: 'gabled', height: -1 } }, /roof.height must be/);
  bad({ ...good, roof: { shape: 'gabled', direction: Infinity } }, /roof.direction must be/);
  bad({ ...good, roof: { shape: 'gabled', orientation: 'up' } }, /roof.orientation must be one of/);
  bad({ ...good, roof: { shape: 'gabled', ridge: { axis: [1, 1] } } }, /roof.ridge.axis must be a unit vector/);
  bad({ ...good, roof: { shape: 'gabled', ridge: { axis: [1, 0] }, direction: 1 } }, /not both/);
  bad({ ...good, roof: { shape: 'gabled', ridge: { axis: [1, 0], extent: { along: [2, 1], across: [0, 1] } } } }, /roof.ridge.extent.along/);
  assert.throws(() => new Buildings({ buildings: [good, { ...good }] }, style), /"way\/7": part 0 is there twice/);
  assert.throws(() => new Buildings({ buildings: [{ ...good, key: 7 }], neighbours: [{ ...good, key: '7' }] }, style), /twice/);
  assert.throws(() => new Buildings({}, style), /buildings is missing/);
  assert.throws(() => new Buildings({ buildings: [], fountains: [] }, style), /unknown field fountains/);
  assert.throws(() => new Buildings({ buildings: [], streets: [{ line: [[0, 0]] }] }, style), /two or more places/);
  assert.throws(() => new Buildings({ buildings: [] }, style, { seed: 0.5 }), /seed must be/);
  for (const [field, value] of [['wallPalette', []], ['bayWidth', 0], ['balconyEvery', 0.5], ['inferredRoof', { maxRise: 2, flatFromLevel: 6, palette: [] }]])
    assert.throws(() => new Buildings({ buildings: [] }, { ...style, [field]: value }), new RegExp('Style: ' + field));
});

test('an outline without area draws nothing and a foot above the base is allowed', () => {
  assert.deepEqual(one(home('a', [[0, 0], [5, 0], [9, 0]])), []);
  assert.deepEqual(one(home('a', [[0, 0], [5, 0]])), []);
  assert.ok(one(home('a', box(0, 0, 9, 9), { base: 1, foot: 3 })).length);
});

test('hashes and triangles are the published ones', () => {
  assert.equal(hash('a'), 0xe40c292c);
  assert.equal(hash('foobar'), 0xbf9cf968);
  const points = [...box(0, 0, 10, 10), ...box(3, 3, 4, 4).reverse()];
  const triangles = earcut(points.flat(), [4]);
  assert.equal(triangles.length, 8 * 3);
  close(area({ vertices: points, indices: triangles }), 84);
});

test('a small quarter keeps its result', () => {
  const summary = draw(quarter).map(m => `${m.id.slice(2)} ${m.material} ${m.vertices.length}/${m.indices.length}`);
  assert.deepEqual(summary, [
    'mill/0/walls brick 24/36',
    'mill/0/roof clay 14/18',
    'mill/0/windows glass 168/252',
    'mill/0/occupied/windows lit 112/168',
    'mill/0/trim stone 32/48',
    'mill/0/balconies stone 192/288',
    'house/0/walls cream 16/24',
    'house/0/roof red 12/12',
    'house/0/windows glass 32/48',
    'house/0/occupied/windows lit 36/54',
    'house/0/chimneys stack 16/24',
    'house/0/caps tar 4/6',
    'shed/0/walls cream 16/24',
    'shed/0/roof tar 4/6',
    '17/0/walls grey 32/48',
    '17/0/roof tar 8/24',
    '17/0/windows glass 708/1062',
    '17/0/occupied/windows lit 524/786',
    '17/0/trim stone 288/432',
    '17/0/balconies stone 1920/2880',
    '17/0/chimneys stack 32/48',
    '17/0/caps tar 8/12',
  ]);
});

/** Normal and middle of every triangle. */
const faces = mesh => Array.from({ length: mesh.indices.length / 3 }, (_, i) => {
  const [a, b, c] = mesh.indices.slice(3 * i, 3 * i + 3).map(j => mesh.vertices[j]);
  const [u, v] = [b, c].map(p => p.map((n, k) => n - a[k]));
  return {
    normal: [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]],
    middle: a.map((n, k) => (n + b[k] + c[k]) / 3),
  };
});

test('walls and windows face away from the building and roofs face up', () => {
  const outer = box(0, 0, 30, 24), hole = box(8, 7, 14, 10);
  for (const shape of ['flat', 'gabled', 'hipped', 'pyramidal', 'dome', 'skillion']) {
    const meshes = one(home('a', outer, { levels: 4, kind: 'apartments', holes: [hole], roof: { shape, assumed: true } }));
    for (const { normal } of ends(meshes, 'roof').flatMap(faces)) assert.ok(normal[2] > -1e-9, shape + ' roof');
    const upright = [...ends(meshes, 'walls'), ...meshes.filter(m => m.id.endsWith('windows'))].flatMap(faces);
    assert.ok(upright.length > 100);
    for (const { normal: [nx, ny, nz], middle: [x, y] } of upright) {
      close(nz, 0);
      // The courtyard is the inner third, so its walls face the centre.
      const inner = x > 7 && x < 23 && y > 6 && y < 18;
      assert.ok((nx * (x - 15) + ny * (y - 12)) * (inner ? -1 : 1) > 0, `${shape} wall at ${x}, ${y}`);
    }
    for (const { normal } of ends(meshes, 'caps').flatMap(faces)) assert.ok(normal[2] > 0);
  }
});

test('a dome bulges over its slopes', () => {
  const dome = part(one(home('a', box(0, 0, 12, 12), { roof: { shape: 'dome' } }), { facades: false }), 't/a/0/roof');
  close(roofAt(dome, 1, 6), 6 + 0.5 * 1.65);
  close(roofAt(dome, 4, 6), 6 + 1.5 + 0.5 * 2);
  close(roofAt(dome, 6, 6), 9);
});

test('a low total height keeps two metres of wall', () => {
  const meshes = one(home('a', box(0, 0, 20, 16), { levels: 1, height: 5, roof: { shape: 'gabled' } }), { facades: false });
  close(bottom(ends(meshes, 'roof')), 2);
  close(top(ends(meshes, 'roof')), 5);
});

test('a total height leaves out chimneys', () => {
  const house = { key: 'a', outer: box(0, 0, 24, 12), levels: 2, roof: { shape: 'gabled', assumed: true } };
  assert.equal(ends(one({ ...house, wallHeight: 6 }), 'chimneys').length, 1);
  assert.equal(ends(one({ ...house, height: 8 }), 'chimneys').length, 0);
});

test('a ridge without extent keeps its direction and a gable', () => {
  const roof = { shape: 'pitched', ridge: { axis: [0, 1] } };
  const made = part(one(home('a', box(0, 0, 10, 9), { roof }), { facades: false }), 't/a/0/roof');
  for (const y of [0, 4, 9]) close(roofAt(made, 5, y), 8.5);
  close(roofAt(made, 0, 4), 6);
});

/** Widths of the windows of a building. */
const widths = more => ends(one(home('a', box(0, 0, 12, 9), more)), 'windows')
  .flatMap(m => m.vertices.flatMap((v, i, all) => (i % 4 ? [] : [Math.hypot(all[i + 1][0] - v[0], all[i + 1][1] - v[1])])));

test('shops, glass walls and high blocks have wide windows', () => {
  const guess = { roof: { shape: 'flat', assumed: true } };
  for (const plain of [{}, { kind: 'office' }, { levels: 10, ...guess }, { levels: 11 }]) for (const w of widths(plain)) close(w, 1.2);
  for (const wide of [{ kind: 'retail' }, { facade: 'glass' }, { levels: 11, ...guess }]) for (const w of widths(wide)) close(w, 0.96 * 3);
});

test('a wall has at most twelve rows of windows', () => {
  const rows = levels => windows(one(home('a', box(0, 0, 4, 4), { levels }))).length / 4;
  assert.deepEqual([1, 5, 12, 13, 40].map(rows), [1, 5, 12, 12, 12]);
});

test('town houses of three to five storeys have arches', () => {
  const arches = more => one(home('a', box(0, 0, 14, 11), { roof: { shape: 'gabled', assumed: true }, ...more })).some(m => m.id.includes('/arched/'));
  for (const kind of ['generic', 'apartments', 'house'])
    assert.deepEqual([2, 3, 4, 5, 6].map(levels => arches({ kind, levels })), [false, true, true, true, false], kind);
  assert.ok(!arches({ kind: 'office', levels: 4 }));
  assert.ok(!arches({ levels: 4, roof: { shape: 'gabled' } }));
});

test('an entrance avoids walls that a neighbour covers and streets that it cannot face', () => {
  const house = home('a', box(0, 0, 12, 9));
  const door = (line, neighbours) => {
    const doors = windows(draw({ buildings: [house], neighbours, streets: [{ line }] })).filter(w => w.low < 0.1);
    assert.equal(doors.length, 1);
    return doors[0];
  };
  const south = [[-10, -12], [30, -12]];
  assert.ok(door(south).y < 0);
  assert.ok(door(south, [home('b', box(0, -9, 12, 9))]).y > 9);
  // A deep neighbour below the ground floor covers nothing.
  assert.ok(door(south, [home('b', box(0, -9, 12, 9), { base: -20 })]).y < 0);
  assert.ok(door(south, [home('b', box(0, -9, 12, 9), { base: 20 })]).y < 0);
  // 20 m away is near enough, but not at the end of a street or far to the side.
  assert.ok(door([[-10, 29], [30, 29]]).y > 9);
  assert.ok(door([[6, 30], [6, 60]]).y < 0);
  assert.ok(door([[6, 15], [6, 60]]).y > 9);
  assert.ok(door([[30, 11], [60, 11]]).y < 0);
});

test('a building in the courtyard of another keeps its windows', () => {
  const inner = home('a', box(10, 10, 8, 8));
  const ring = home('b', box(0, 0, 28, 28), { levels: 6, holes: [box(8, 8, 12, 12)] });
  const own = city => windows(draw(city).filter(m => m.id.startsWith('t/a/'))).length;
  assert.equal(own({ buildings: [inner], neighbours: [ring] }), own({ buildings: [inner] }));
  assert.equal(own({ buildings: [inner], neighbours: [{ ...ring, holes: [] }] }), 0);
});

test('balconies hang on every other bay above the ground floor', () => {
  const count = (levels, more) => ends(one(home('a', box(0, 0, 12, 9), { levels, ...more })), 'balconies')
    .reduce((n, m) => n + m.vertices.length / 16, 0);
  assert.equal(count(3, { kind: 'apartments' }), 4);
  assert.equal(count(3), 0);
  // A large block has them on every wall of three or more bays.
  assert.equal(count(7, { roof: { shape: 'flat', assumed: true } }), 4 * 2 * 6);
  const [mesh] = ends(one(home('a', box(0, 0, 12, 9), { levels: 3, kind: 'apartments' })), 'balconies');
  close(Math.min(...mesh.vertices.map(v => v[1])), -0.9);
});

test('names that the style does not have fall back', () => {
  const finish = more => one(home('a', box(0, 0, 12, 9), more), { facades: false }).map(m => m.material);
  assert.deepEqual(finish({ facade: 'brik' }), finish({}));
  assert.deepEqual(finish({ facade: 'constructor' }), finish({}));
  assert.deepEqual(finish({ roof: { shape: 'gabled', material: 'tyle' } }), finish({ roof: { shape: 'gabled' } }));
});

test('errors while drawing name the building', () => {
  const far = new Buildings({ buildings: [home('way/9', box(1e9, 1e9, 640, 640))] }, style);
  assert.throws(() => far.meshes('t'), /Building "way\/9": too far from the scene centre/);
  assert.ok(far.meshes('t', { facades: false }).length);
  assert.throws(() => one(home('way/9', box(0, 0, 9, 9)), { facades: false, limit: 5 }), /Building "way\/9": more indices than the limit/);
  assert.throws(() => new Buildings({ buildings: [] }, style).meshes(), /name must be text/);
  const parts = [home(1, box(0, 0, 9, 9)), home('1', box(9, 0, 9, 9), { part: 1 })];
  assert.throws(() => new Buildings({ buildings: parts }, style), /as text and as a number/);
  for (const [field, value] of [['inferredRoof', null], ['glazing', undefined], ['occupied', { fraction: 1 }]])
    assert.throws(() => new Buildings({ buildings: [] }, { ...style, [field]: value }), new RegExp('Style: ' + field));
});

test('an outline can have very many places', () => {
  const round = Array.from({ length: 200000 }, (_, i) => [500 * Math.cos(i * Math.PI / 1e5), 500 * Math.sin(i * Math.PI / 1e5)]);
  assert.equal(new Buildings({ buildings: [home('a', round)] }, style).meshes('t', { only: 'a', facades: false }).length, 2);
});

test('the search finds what a plain look through the list finds', () => {
  let state = 7;
  const next = n => (state = (state * 48271) % 2147483647) % n;
  const boxed = (x, y, w, d) => ({ box: [x, y, x + w, y + d] });
  const items = Array.from({ length: 400 }, (_, i) => boxed(next(900) - 450, next(900) - 450, next(i % 40 ? 40 : 2000), next(40)));
  const near = new Near(items);
  for (const { box: b } of [...items, boxed(-5000, -5000, 1e4, 1e4), boxed(9000, 0, 1, 1)])
    for (const reach of [1, 27])
      assert.deepEqual(near.around(b, reach), items.filter(({ box: o }) =>
        o[0] <= b[2] + reach && o[2] >= b[0] - reach && o[1] <= b[3] + reach && o[3] >= b[1] - reach));
});

test('a mixed district keeps its shape', () => {
  const shapes = ['gabled', 'hipped', 'pyramidal', 'dome', 'skillion', 'pitched', 'flat'];
  const buildings = Array.from({ length: 42 }, (_, i) => {
    const w = 9 + (i * 5) % 17, d = 8 + (i * 7) % 11;
    return home(i % 3 ? 'b' + i : i, box((i % 7) * 26, Math.floor(i / 7) * 19, w, d), {
      levels: 1 + (i * 5) % 14,
      kind: ['generic', 'apartments', 'house', 'retail', 'office'][i % 5],
      base: (i % 4) * 0.7,
      ...(i % 6 === 5 && { facade: 'glass' }),
      ...(i % 9 === 4 && { holes: [box((i % 7) * 26 + 3, Math.floor(i / 7) * 19 + 3, 3, 2)] }),
      roof: { shape: shapes[i % 7], ...(i % 2 && { assumed: true }), ...(i % 8 === 6 && { direction: i }) },
    });
  });
  const meshes = draw({ buildings, streets: [{ line: [[-10, -8], [190, -8]] }, { line: [[-10, 60], [190, 75]] }] });
  const digest = createHash('sha256');
  // Rounded, since the last digits of sines may differ between JavaScript engines.
  const near = v => (Math.round(v * 1e4) / 1e4 || 0).toFixed(4);
  for (const m of meshes) digest.update(JSON.stringify([m.id, m.material, m.vertices.map(v => v.map(near)), m.indices]));
  assert.equal(digest.digest('hex').slice(0, 16), 'a6ccd525be053fc4');
});

test('rows of windows follow the storeys, else the height', () => {
  const rows = more => windows(one(home('a', box(0, 0, 4, 4), { levels: undefined, ...more }))).length / 4;
  assert.equal(rows({ wallHeight: 10 }), 3);
  assert.equal(rows({ wallHeight: 10, levels: 2 }), 2);
});

test('a sloping roof hides only the windows that it covers to both sides', () => {
  const tall = home('a', box(0, 0, 12, 9), { levels: 3 });
  const gable = home('b', box(12, 0, 20, 9), { levels: 1, roof: { shape: 'gabled', slope: 1.2 } });
  const seen = windows(draw({ buildings: [tall], neighbours: [gable] })).filter(w => w.x > 12 && w.low > 3 && w.low < 6);
  assert.deepEqual(seen.map(w => Math.round(w.y * 10) / 10).sort(), [1.5, 7.5]);
});

test('a wall below a shared ridge is there once', () => {
  const roof = { shape: 'gabled', ridge: { axis: [1, 0], extent: { along: [0, 7], across: [0, 10] } } };
  const walls = part(one(home('a', box(0, 0, 7, 5), { roof }), { facades: false }), 't/a/0/walls');
  assert.equal(walls.vertices.length, 4 * 4);
  close(top([walls]), 8.5);
});

const grids = { ...style, windowGrid: 'windows', archedWindowGrid: 'arches' };
const guessed = { roof: { shape: 'flat', assumed: true } };
const isPanelMesh = m => m.id.endsWith('/window-grid');

/** Unit vector along the lower edge of a wall quad, and the one out of its wall. */
function directions(a, b) {
  const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const along = [(b[0] - a[0]) / length, (b[1] - a[1]) / length];
  return { along, out: [along[1], -along[0]] };
}

/** The six vertices of every panel of a mesh, read as the engine reads them. */
function panels(mesh) {
  assert.equal(mesh.vertices.length % 6, 0, mesh.id);
  return Array.from({ length: mesh.vertices.length / 6 }, (_, n) => {
    const six = mesh.vertices.slice(6 * n, 6 * n + 6);
    const [origin, right, , upper, pane, step] = six;
    const i = 6 * n;
    assert.deepEqual(mesh.indices.slice(i, i + 6), [i, i + 1, i + 2, i, i + 2, i + 3], mesh.id);
    const { along } = directions(origin, right);
    const flat = p => (p[0] - origin[0]) * along[0] + (p[1] - origin[1]) * along[1];
    const width = flat(right), height = upper[2] - origin[2];
    const size = [flat(pane), pane[2] - origin[2]], next = [flat(step), step[2] - origin[2]];
    const count = (length, k) => Math.round((length - size[k]) / next[k]) + 1;
    const columns = count(width, 0), rows = count(height, 1);
    // The panel is tight around its outer windows.
    close((columns - 1) * next[0] + size[0], width);
    close((rows - 1) * next[1] + size[1], height);
    const at = (u, h) => [origin[0] + u * along[0], origin[1] + u * along[1], origin[2] + h];
    const windows = [];
    for (let row = 0; row < rows; row++)
      for (let column = 0; column < columns; column++) {
        const u = column * next[0], h = row * next[1];
        windows.push([at(u, h), at(u + size[0], h), at(u + size[0], h + size[1]), at(u, h + size[1])]);
      }
    return { columns, rows, windows };
  });
}

/** Every single window quad of the meshes, with its material. */
const quads = meshes => meshes.filter(m => m.id.endsWith('/windows')).flatMap(m =>
  Array.from({ length: m.vertices.length / 4 }, (_, i) => ({ material: m.material, corners: m.vertices.slice(4 * i, 4 * i + 4) })));
const written = corners => corners.map(p => p.map(n => (Math.round(n * 1e6) / 1e6 || 0).toFixed(6)).join()).join(' ');
/** A door reaches below the sill. Its window starts at the sill. */
const isDoor = ({ corners }) => corners[2][2] - corners[0][2] > style.windowHeight + 1e-6;
const atSill = ({ corners }) => corners.map((p, i) => (i < 2 ? [p[0], p[1], corners[2][2] - style.windowHeight] : p));
const moved = ({ corners }, by) => {
  const { out } = directions(corners[0], corners[1]);
  return corners.map(p => [p[0] + by * out[0], p[1] + by * out[1], p[2]]);
};

const gridCases = {
  plain: { buildings: [home('a', box(0, 0, 12, 9), { levels: 4 })] },
  town: { buildings: [home('a', box(0, 0, 14, 11), { levels: 4, roof: { shape: 'gabled', assumed: true } })] },
  block: { buildings: [home('a', box(0, 0, 33, 12), { levels: 14, ...guessed })] },
  shop: { buildings: [home('a', box(0, 0, 20, 9), { kind: 'retail' })] },
  balconies: { buildings: [home('a', box(0, 0, 18, 9), { levels: 5, kind: 'apartments' })] },
  hidden: {
    buildings: [home('a', box(0, 0, 12, 9), { levels: 4 })],
    neighbours: [home('b', box(12, 0, 8, 4)), home('c', box(2, 9, 5, 6))],
  },
  turned: { buildings: [home('a', [[0, 0], [13, 5], [9, 16], [-4, 11]], { levels: 3, base: 7.3 })] },
};

test('panels hold the windows of the single quads and doors stay in front of them', () => {
  for (const [name, city] of Object.entries(gridCases)) {
    const single = quads(draw(city)), meshes = draw(city, {}, grids);
    const held = meshes.filter(isPanelMesh).flatMap(panels).flatMap(p => p.windows).map(written);
    assert.deepEqual(held.sort(), single.map(q => written(atSill(q))).sort(), name);
    const doors = single.filter(isDoor).map(q => q.material + ' ' + written(moved(q, 0.04)));
    assert.ok(doors.length, name);
    // Only doors are left as single quads, with the glass and light they had.
    assert.deepEqual(quads(meshes).map(q => q.material + ' ' + written(q.corners)).sort(), doors.sort(), name);
  }
});

test('a panel is a wall of equal windows', () => {
  const use = { ...grids, wallPalette: ['cream'], bayWidth: 4, windowWidth: 2, windowHeight: 1.5, sillHeight: 1 };
  const check = (building, vertices) => {
    const mesh = part(draw({ buildings: [building] }, {}, use), 't/a/0/window-grid');
    assert.equal(mesh.material, 'windows/cream');
    mesh.vertices.slice(0, 6).forEach((v, i) => v.forEach((n, k) => close(n, vertices[i][k])));
    assert.deepEqual(mesh.indices.slice(0, 6), [0, 1, 2, 0, 2, 3]);
  };
  const front = list => list.map(([x, z]) => [x, -0.045, z]);
  const low = wallHeight => ({ levels: undefined, wallHeight });
  check(home('a', box(0, 0, 12, 3), low(6)), front([[1, 1], [11, 1], [11, 5.5], [1, 5.5], [3, 2.5], [5, 4]]));
  check(home('a', box(0, 0, 4, 3), low(3)), front([[1, 1], [3, 1], [3, 2.5], [1, 2.5], [3, 2.5], [3, 2.5]]));
});

/** Columns and rows of the panels on the first wall, which faces -Y. */
const front = (building, use = grids, more = {}) =>
  draw({ buildings: [building], ...more }, {}, use).filter(isPanelMesh).flatMap(panels)
    .filter(p => p.windows[0].every(v => Math.abs(v[1] + 0.045) < 1e-9))
    .map(p => `${p.columns}x${p.rows}`);

test('panels end at hidden windows and after sixteen windows', () => {
  const wall = (w, levels) => home('a', box(0, 0, w, 9), { levels });
  assert.deepEqual(front(wall(12, 3)), ['4x3']);
  assert.deepEqual(front(wall(60, 2)), ['16x2', '4x2']);
  assert.deepEqual(front(wall(6, 20), { ...grids, maxWindowRows: 20 }), ['2x16', '2x4']);
  // A neighbour covers the two bays on the right of the lower two storeys.
  assert.deepEqual(front(wall(12, 3), grids, { neighbours: [home('b', box(6, -3, 6, 3))] }), ['2x2', '4x1']);
  // One in the middle leaves a panel on both sides.
  assert.deepEqual(front(wall(12, 2), grids, { neighbours: [home('b', box(3, -3, 3, 3))] }), ['1x2', '2x2']);
  // Windows wider than their bay stay one in a panel.
  assert.deepEqual(front(wall(12, 2), { ...grids, windowWidth: 3.4 }), ['1x2', '1x2', '1x2', '1x2']);
});

test('arched storeys have panels of their own grid or single arches', () => {
  const town = home('a', box(0, 0, 12, 9), { levels: 4, roof: { shape: 'gabled', assumed: true } });
  const both = draw({ buildings: [town] }, {}, grids);
  assert.equal(part(both, 't/a/0/window-grid').material.split('/')[0], 'windows');
  assert.equal(part(both, 't/a/0/arched/window-grid').material.split('/')[0], 'arches');
  // The two middle storeys are one panel, the first and the last are arched.
  assert.deepEqual(front(town), ['4x2', '4x1', '4x1']);
  const { archedWindowGrid, ...plain } = grids;
  const mixed = draw({ buildings: [town] }, {}, plain);
  assert.equal(part(mixed, 't/a/0/arched/window-grid'), undefined);
  assert.deepEqual(front(town, plain), ['4x2']);
  // The arched windows are those of a style without grids, in front of the trim like the doors.
  const arches = (meshes, out) => quads(meshes.filter(m => m.id.includes('/arched/')))
    .map(q => q.material + ' ' + written(moved(q, out))).sort();
  assert.deepEqual(arches(mixed, 0), arches(draw({ buildings: [town] }), 0.04));
});

test('grids move the trim out, keep the order of the meshes and count their indices', () => {
  const town = home('a', box(0, 0, 24, 12), { levels: 4, roof: { shape: 'gabled', assumed: true } });
  const meshes = draw({ buildings: [town] }, {}, grids);
  assert.deepEqual(meshes.map(m => m.id.slice('t/a/0/'.length)), [
    'walls', 'roof', 'windows', 'occupied/windows', 'arched/windows', 'arched/occupied/windows',
    'window-grid', 'arched/window-grid', 'trim', 'chimneys', 'caps',
  ].filter(role => meshes.some(m => m.id === 't/a/0/' + role)));
  assert.ok(meshes.findIndex(isPanelMesh) < meshes.findIndex(m => m.id.endsWith('/trim')));
  const walls = part(meshes, 't/a/0/walls').material;
  for (const m of meshes.filter(isPanelMesh)) assert.ok(m.material.endsWith('/' + walls), m.material);
  const trimAt = (use, depth) => part(draw({ buildings: [town] }, {}, use), 't/a/0/trim').vertices
    .some(v => Math.abs(v[1] + depth) < 1e-9);
  assert.ok(trimAt(style, 0.025) && !trimAt(style, 0.065));
  assert.ok(trimAt(grids, 0.065) && !trimAt(grids, 0.025));
  const made = new Buildings(gridCases.balconies, grids);
  const total = made.meshes('t').reduce((n, m) => n + m.indices.length, 0);
  assert.ok(made.meshes('t', { limit: total }).length);
  assert.throws(() => made.meshes('t', { limit: total - 1 }), GeometryLimitError);
});

test('middle detail is walls, roofs, windows and chimneys', () => {
  const roles = meshes => [...new Set(meshes.map(m => m.id.replace(/^t\/[^/]+\/0\//, '')))].sort();
  const city = {
    buildings: [
      home('a', box(0, 0, 14, 11), { levels: 4, kind: 'apartments', roof: { shape: 'gabled', assumed: true } }),
      home('b', box(30, 0, 18, 9), { levels: 7, ...guessed }),
    ],
  };
  for (const use of [style, grids]) {
    const near = draw(city, {}, use), middle = draw(city, { detail: 'middle' }, use);
    const gone = m => /\/(trim|balconies)$/.test(m.id);
    assert.ok(near.some(gone) && !middle.some(gone));
    assert.deepEqual(middle.filter(m => !m.id.includes('window')), near.filter(m => !m.id.includes('window') && !gone(m)));
    assert.ok(roles(middle).includes('chimneys') && roles(middle).includes('caps'));
    assert.ok(roles(middle).some(r => r.startsWith('arched/')));
  }
  // Without grids the windows are those of near, with doors as windows, in the same light.
  const lights = meshes => quads(meshes).map(q => q.material + ' ' + written(atSill(q))).sort();
  assert.deepEqual(lights(draw(city, { detail: 'middle' })), lights(draw(city)));
  assert.ok(!quads(draw(city, { detail: 'middle' })).some(isDoor));
  // With grids there is no single quad left.
  const middle = draw(city, { detail: 'middle' }, grids);
  assert.equal(quads(middle).length, 0);
  assert.equal(middle.filter(isPanelMesh).flatMap(panels).flatMap(p => p.windows).length, quads(draw(city)).length);
});

test('detail and facades say the same things', () => {
  const near = draw(quarter);
  assert.deepEqual(draw(quarter, { detail: 'near' }), near);
  assert.deepEqual(draw(quarter, { facades: true }), near);
  assert.deepEqual(draw(quarter, { detail: 'far' }), draw(quarter, { facades: false }));
  assert.deepEqual(draw(quarter, { detail: 'far' }, grids), draw(quarter, { facades: false }));
  for (const facades of [true, false])
    assert.throws(() => draw(quarter, { detail: 'near', facades }), /give detail or facades, not both/);
  assert.throws(() => draw(quarter, { detail: 'close' }), /detail must be one of near, middle, far/);
});

test('the defaults written out change nothing', () => {
  const full = { ...style, townHouseLevels: [3, 5], wideWindowsAbove: 10, maxWindowRows: 12 };
  const unset = { ...style, townHouseLevels: undefined, windowGrid: undefined, archedWindowGrid: undefined };
  const city = { buildings: Object.values(gridCases).map((c, i) => ({ ...c.buildings[0], key: i, outer: c.buildings[0].outer.map(([x, y]) => [x + 50 * i, y]) })) };
  for (const detail of ['near', 'middle', 'far']) {
    const plain = draw(city, { detail });
    assert.deepEqual(draw(city, { detail }, full), plain);
    assert.deepEqual(draw(city, { detail }, unset), plain);
    assert.ok(!plain.some(isPanelMesh));
  }
});

test('the style says which houses have arches', () => {
  const arches = (townHouseLevels, levels) => draw({ buildings: [home('a', box(0, 0, 14, 11), { levels, roof: { shape: 'gabled', assumed: true } })] },
    {}, { ...style, townHouseLevels }).some(m => m.id.includes('/arched/'));
  const levels = [1, 2, 3, 4, 5];
  assert.deepEqual(levels.map(n => arches([0, 0], n)), [false, false, false, false, false]);
  assert.deepEqual(levels.map(n => arches([2, 2], n)), [false, true, false, false, false]);
  assert.deepEqual(levels.map(n => arches([4, 5], n)), [false, false, false, true, true]);
});

test('the style says which blocks have wide windows', () => {
  const block = (levels, wideWindowsAbove) => {
    const meshes = draw({ buildings: [home('a', box(0, 0, 12, 9), { levels, ...guessed })] }, {}, { ...style, wideWindowsAbove });
    const [a, b] = quads(meshes)[0].corners;
    return [Math.round(Math.hypot(b[0] - a[0], b[1] - a[1]) * 100) / 100, ends(meshes, 'balconies').length];
  };
  assert.deepEqual(block(11, 11), [1.2, 1]);
  assert.deepEqual(block(11, 10), [2.88, 0]);
  assert.deepEqual(block(7, 6), [2.88, 0]);
  assert.deepEqual(block(6.5, 6), [2.88, 0]);
  assert.deepEqual(block(6, 6), [1.2, 1]);
});

test('the style limits the rows of windows', () => {
  const rows = maxWindowRows => windows(draw({ buildings: [home('a', box(0, 0, 4, 4), { levels: 15 })] }, {}, { ...style, maxWindowRows })).length / 4;
  assert.deepEqual([1, 3, 15, 20].map(rows), [1, 3, 15, 15]);
});

test('bad style settings fail by name', () => {
  const bad = (more, message) => assert.throws(() => new Buildings({ buildings: [] }, { ...style, ...more }), message);
  for (const townHouseLevels of [null, [3], [5, 3], [1.5, 3], [-1, 3], [1, 2, 3], '35'])
    bad({ townHouseLevels }, /Style: townHouseLevels must be two whole numbers, the least first/);
  for (const wideWindowsAbove of [null, -1, 1.5]) bad({ wideWindowsAbove }, /Style: wideWindowsAbove must be a whole number from 0/);
  for (const maxWindowRows of [null, 0, 2.5]) bad({ maxWindowRows }, /Style: maxWindowRows must be a whole number from 1/);
  for (const windowGrid of [null, '', 'a/b', 3]) bad({ windowGrid }, /Style: windowGrid must be text without a slash/);
  bad({ windowGrid: 'w', archedWindowGrid: 'a/b' }, /Style: archedWindowGrid must be text without a slash/);
  bad({ archedWindowGrid: 'a' }, /Style: archedWindowGrid needs windowGrid/);
});

test('walls know the ground, eaves, cornices and inner corners around them', () => {
  const bend = [[0, 0], [12, 0], [12, 5], [6, 5], [6, 10], [0, 10]];
  const crease = (meshes, id, want) => {
    const mesh = part(meshes, id), i = mesh.vertices.findIndex(v => v.every((x, k) => Math.abs(x - want[k]) < 1e-6));
    assert.equal(mesh.creases.length, mesh.vertices.length, id);
    assert.ok(i >= 0, 'no vertex at ' + want);
    return mesh.creases[i];
  };
  const flat = one(home('a', bend, { roof: { shape: 'flat' }, wallHeight: 6, base: 2, cornice: { depth: 0.35, height: 0.3 } }));
  for (const mesh of flat) assert.ok(!mesh.creases || mesh.creases.length === mesh.vertices.length, mesh.id);
  const walls = part(flat, 't/a/0/walls');
  for (const [i, [x, y, z]] of walls.vertices.entries()) {
    const [ground, overhang, left, right] = walls.creases[i];
    close(ground, z - 2);
    close(overhang, 8 - 0.3 - z);
    // Only the walls that meet at [6, 5] face each other.
    if (left < 90 || right < 90) assert.ok((y === 5 && x >= 6) || (x === 6 && y >= 5), [x, y].join());
    if (x === 6 && y === 5) assert.equal(Math.min(left, right), 0);
  }
  assert.ok(walls.creases.some(c => c[2] === 0) && walls.creases.some(c => c[3] === 0));

  // Eaves shade the long walls. Gables rise past them.
  const gabled = one(home('a', box(0, 0, 16, 8), { roof: { shape: 'gabled', height: 3 }, wallHeight: 6, eaves: 0.5 }));
  assert.ok(crease(gabled, 't/a/0/walls', [0, 0, -1])[1] < 10, 'the long wall has eaves');
  const ends = part(gabled, 't/a/0/walls');
  const ridge = Math.max(...ends.vertices.map(v => v[2]));
  assert.ok(ends.creases[ends.vertices.findIndex(v => v[2] === ridge)][1] > 90);

  // On a slope the ground lies between the floor and the foot.
  const slope = one(home('a', box(0, 0, 8, 8), { base: 5, foot: 1, wallHeight: 6 }));
  const low = part(slope, 't/a/0/walls');
  close(low.creases[low.vertices.findIndex(v => v[2] === 1)][0], 1 - 3.5);
});

test('long walls keep a crease at both ends of a triangle', () => {
  const tower = [[0, 0], [70, 0], [70, 30], [30, 30], [30, 80], [0, 80]];
  const meshes = one(home('a', tower, { roof: { shape: 'flat' }, wallHeight: 120, cornice: true }));
  const { creases, vertices } = part(meshes, 't/a/0/walls');
  for (const [i, [x, y, z]] of vertices.entries()) {
    const [ground, overhang, left, right] = creases[i];
    assert.ok(ground < 40 && overhang < 40, 'the ground and a cornice are there at any height');
    if (z > 45) assert.equal(ground, 39.9);
    for (const side of [left, right]) assert.ok(side === 99 || side < 40, `${[x, y]}: ${side}`);
  }
  // Two walls meet at [30, 30], and each knows it at both ends.
  assert.equal(creases.filter(c => c[2] < 40).length, 4);
  assert.equal(creases.filter(c => c[3] < 40).length, 4);
  const raised = part(one(home('a', box(0, 0, 8, 8), { base: 5, minHeight: 3, wallHeight: 9 })), 't/a/0/walls');
  assert.ok(raised.creases.every(c => c[0] === 99), 'a raised part stands on no ground');
});

test('shop signs and bays without a cornice leave the creases of the trim whole', () => {
  const plain = home('a', box(0, 0, 18, 10), { levels: 4, kind: 'apartments', roof: { shape: 'gabled' } });
  const bays = { style: 'bay', every: 2, depth: 0.8 };
  const trim = part(one({ ...plain, balconies: false }), 't/a/0/trim');
  for (const [more, signs] of [[{ shopfront: true, balconies: false }, 1], [{ balconies: bays }, 0], [{ shopfront: { awnings: true, lit: true }, balconies: bays }, 1]]) {
    const meshes = one({ ...plain, ...more });
    for (const mesh of meshes) if (mesh.creases) assert.equal(mesh.creases.length, mesh.vertices.length, mesh.id);
    assert.ok(packTile({ id: 't', meshes, instances: [] }).byteLength > 0);
    assert.deepEqual(part(meshes, 't/a/0/trim'), trim);
    assert.equal(ends(meshes, 'signs').length, signs);
    assert.equal(ends(meshes, 'bays').length, more.balconies ? 1 : 0);
  }
});
