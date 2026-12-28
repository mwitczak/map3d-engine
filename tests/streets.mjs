import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { barycentric, signedArea as area, triangles } from './support/triangles.mjs';
import { Buildings, GeometryLimitError, Streets, flatGround, streetDecals, streetWear } from '../city/index.js';
import { addStepHandrails } from '../city/details.js';
import { Ground } from '../city/ground.js';
import { addParapets } from '../city/raised.js';
import { createProjection, osmToCity } from '../osm/index.js';

const style = {
  road: 'asphalt', sidewalk: 'paving', kerb: 'stone', lane: 'white', crossing: 'zebra', cycleway: 'red',
  sidewalkWidth: 2, kerbWidth: 0.15, kerbHeight: 0.12, lineWidth: 0.12, dashLength: 3, dashGap: 3.5,
  crossingWidth: 4, stripeWidth: 0.5, stripeGap: 0.5, junctionClearance: 1,
};
const field = flatGround([-60, -60], [60, 60]);
const draw = (city, options, use = style) => new Streets(city, use).meshes('t', { ground: field, ...options });
const street = (key, line, more = {}) => ({ key, line, width: 8, ...more });
const walks = { left: 2, right: 2 };
const east = (more) => street('east', [[-50, 0], [50, 0]], more);
const cross = (more = {}) => ({
  streets: [street('we', [[-50, 0], [0, 0], [50, 0]], { walks, ...more }), street('sn', [[0, -50], [0, 0], [0, 50]], { walks, ...more })],
});
const role = mesh => mesh.id.split('/').at(-1);
const all = (meshes, name) => meshes.filter(m => role(m) === name);

function above(meshes, x, y) {
  const found = [];
  for (const m of meshes) for (const face of triangles(m)) {
    const hit = barycentric(face, x, y);
    if (hit && hit.u > 1e-9 && hit.v > 1e-9 && hit.u + hit.v < 1 - 1e-9)
      found.push({ role: role(m), z: hit.z, up: hit.det > 0 });
  }
  return found;
}
const roleAt = (meshes, x, y) => above(meshes, x, y).map(f => f.role).join('+');
const near = (a, b, message) => assert.ok(Math.abs(a - b) < 1e-6, message ?? `${a} is not ${b}`);
const total = (meshes, name) => all(meshes, name).reduce((n, m) => n + area(m), 0);
const extent = (meshes, axis) => {
  const v = meshes.flatMap(m => m.indices.map(i => m.vertices[i][axis]));
  return [Math.min(...v), Math.max(...v)];
};
const flip = way => ({ ...way, line: [...way.line].reverse(), ...(way.nodes && { nodes: [...way.nodes].reverse() }) });

test('the same data gives the same meshes, also after JSON, and stays as it was', () => {
  const city = { ...cross({ lanes: { forward: 1, backward: 1 } }), crossings: [{ at: [20, 0] }] };
  const text = JSON.stringify(city);
  const first = draw(city);
  assert.deepEqual(draw(JSON.parse(text)), first);
  const made = new Streets(city, style);
  assert.deepEqual(made.meshes('t', { ground: field }), first);
  assert.deepEqual(made.meshes('t', { ground: field }), first);
  assert.deepEqual(draw({ ...city, streets: [...city.streets].reverse() }), first);
  assert.equal(JSON.stringify(city), text);
});

test('street wear splits exposed paving in place, keeping kerbs, paint, crossings and input untouched', () => {
  const meshes = draw({ streets: [east({ walks, lanes: { forward: 1, backward: 1 } })], crossings: [{ at: [20, 0] }] });
  const ground = [{ id: 'grass', material: 'grass', vertices: [[-60, 5, 0], [60, 5, 0], [60, 60, 0], [-60, 60, 0]],
    indices: [0, 1, 2, 0, 2, 3] }];
  const options = { seed: 7, asphalt: 'asphalt', paving: ['paving'], ground };
  const original = structuredClone(meshes);
  const worn = streetWear(meshes, options);
  assert.deepEqual(meshes, original);
  assert.deepEqual(streetWear(structuredClone(meshes), options), worn);
  const bands = worn.meshes.filter(m => m.blend);
  assert(bands.length > 0);
  for (const m of bands) {
    assert.equal(m.material, 'paving');
    assert.equal(m.blend.material, 'grass');
    assert.equal(m.vertices.length, m.blend.weights.length);
    assert(m.blend.weights.some(w => w === 0) && m.blend.weights.some(w => w > 0 && w <= 1));
  }
  const protectedMeshes = list => list.filter(m => ['stone', 'street-edge', 'crossing', 'lane'].includes(role(m)));
  assert.deepEqual(protectedMeshes(worn.meshes), protectedMeshes(meshes));
  const sum = list => list.reduce((n, m) => n + area(m), 0);
  near(sum(worn.meshes), sum(meshes));
  const count = list => list.reduce((n, m) => n + m.indices.length, 0);
  const limit = count(meshes) + 12;
  assert(count(streetWear(meshes, { ...options, limit }).meshes) <= limit);
  assert.deepEqual(streetWear(meshes, { ...options, tier: 'low' }), { meshes, decals: [] });
  for (const tier of ['medium', 'high', 'ultra']) assert.deepEqual(streetWear(meshes, { ...options, tier }), worn);
  assert.deepEqual(streetWear(meshes, { ...options, ground: [] }).meshes, meshes);
  assert.throws(() => streetWear(meshes, { tier: 'other' }), /tier/);
  assert.throws(() => streetWear(meshes, { seed: 0.1 }), /seed/);
});

test('sloping road repairs stay on the surface, outside overlaid paint, and within one tile budget', () => {
  const z = (x, y) => 0.08 * x + 0.02 * y;
  const quad = (id, material, x, y, w, h) => ({ id, material, indices: [0, 1, 2, 0, 2, 3],
    vertices: [[x, y], [x + w, y], [x + w, y + h], [x, y + h]].map(([u, v]) => [u, v, z(u, v)]) });
  const roads = Array.from({ length: 32 }, (_, i) => quad(i + '/asphalt', 'road', i * 100, -3, 100, 6));
  const paint = [quad('t/lane', 'road', 0, -0.08, 3200, 0.16), quad('t/crossing', 'white', 20, -3, 4, 6)];
  const ground = [quad('soil', 'soil', 0, -6, 3200, 12)];
  const make = seed => streetWear([...roads, ...paint], { seed, asphalt: 'road', ground });
  const { meshes, decals } = make(19);
  assert(meshes.some(m => m.blend?.material === 'soil'));
  assert(meshes.filter(m => m.blend).every(m => m.vertices.every(([x, y, h]) => Math.abs(h - z(x, y)) < 1e-8)));
  assert.deepEqual(meshes.slice(-2), paint);
  assert(decals.length > 0 && decals.length <= 128);
  assert.deepEqual(decals, make(19).decals);
  assert.notDeepEqual(decals, make(20).decals);
  assert(decals.some(d => d.shape === 'ellipse') && decals.some(d => d.width < 0.05) && decals.some(d => !d.shape && d.width > 0.1));
  for (const { at: [x, y, h], normal, width, length } of decals) {
    near(h, z(x, y));
    near(normal[0] / normal[2], -0.08);
    near(normal[1] / normal[2], -0.02);
    assert(Math.abs(y) > 0.08 && Math.abs(y) < 3 && (x < 20 || x > 24));
    assert(width > 0 && length > 0);
  }
});

test('a late broad carriageway beats narrow strips for the repair budget', () => {
  const strips = (y, width) => Array.from({ length: 240 }, (_, i) => {
    const x = 18 * i;
    return { id: `${y}/${i}/asphalt`, material: 'road', indices: [0, 1, 2],
      vertices: [[x, y, 0], [x + 6, y, 0], [x, y + width, 0]] };
  });
  const thin = strips(0, 1.4), wide = strips(36, 6);
  const marks = roads => streetWear(roads, { seed: 39, asphalt: 'road' }).decals;
  assert.equal(marks(thin).length, 128);
  const full = marks([...thin, ...wide]);
  assert.equal(full.length, 128);
  assert(full.every(m => m.at[1] > 36));
  assert.deepEqual(full, marks([...wide, ...thin]));
});

test('street wear preserves coverage when a verge is too narrow for packed coordinates', () => {
  const x = 2 ** 24;
  const slab = (id, material, y) => ({ id, material, indices: [0, 1, 2, 0, 2, 3],
    vertices: [[x, y, 0], [x + 8, y, 0], [x + 8, y + 4, 0], [x, y + 4, 0]] });
  const path = slab('t/path', 'paving', 0);
  const worn = streetWear([path], { paving: ['paving'], ground: [slab('park', 'grass', 4)] });
  assert.deepEqual(worn, { meshes: [path], decals: [] });
});

test('thin road repairs fade before patches, snow covers both and the source stays reusable', () => {
  const marks = [0.03, 0.5].map(width => ({ at: [0, 0, 0], width, length: 1, alpha: 0.5 }));
  const view = (z, snowCover = 0) => streetDecals(marks, { camera: { eye: [0, 0, z], fovY: Math.PI / 2 },
    dynamics: { environment: { atmosphere: { snowCover } } } });
  assert.deepEqual(view(2), marks);
  assert(view(12)[0].alpha < 0.5 && view(12)[0].alpha > 0);
  assert.deepEqual(view(40), marks.slice(1));
  assert.deepEqual(view(140), []);
  assert.deepEqual(view(2, 1), []);
  assert.equal(view(2, 0.5)[0].alpha, 0.25);
  const camera = { eye: [0, 0, 2], fovY: Math.PI / 2 };
  assert.equal(streetDecals([{ ...marks[0], alpha: undefined }], { camera })[0].alpha, 1);
  assert.deepEqual(streetDecals(marks, { camera, dynamics: { decals: Array(16383) } }), marks.slice(0, 1));
  const far = { ...marks[1], at: [35, 0, 0] };
  assert.deepEqual(streetDecals([far, marks[1]], { camera, dynamics: { decals: Array(16383) } }), [marks[1]]);
  assert.deepEqual(streetDecals(marks, { camera, dynamics: { environment: { medium: { snowCover: 1 } } } }), []);
  assert.equal(marks[0].alpha, 0.5);
});

test('a street has a carriageway, kerbs and sidewalks at their heights', () => {
  const meshes = draw({ streets: [east({ walks: { left: 3, right: 1 } })] }, { ground: flatGround([60, -60], [-60, 60], 7) });
  for (const [y, name, z] of [[0, 'asphalt', 0.12], [3.9, 'asphalt', 0.12], [4.1, 'stone', 0.24], [4.3, 'sidewalk', 0.24],
    [7, 'sidewalk', 0.24], [-4.1, 'stone', 0.24], [-5, 'sidewalk', 0.24]]) {
    const [found, ...more] = above(meshes, 10.3, y);
    assert.deepEqual([found.role, more.length, found.up], [name, 0, true], `${y}`);
    near(found.z, 7 + z);
  }
  assert.equal(roleAt(meshes, 10.3, 7.2), '');
  assert.equal(roleAt(meshes, 10.3, -5.2), '');
  assert.deepEqual(new Set(meshes.map(m => m.material)), new Set(['asphalt', 'stone', 'paving']));
});

test('a junction is one surface without gaps or overlaps', () => {
  const city = cross();
  city.paths = [{ key: 'park', line: [[30, 30], [30, 5], [40, 5]], width: 3 }];
  const meshes = draw(city);
  let empty = 0;
  for (let x = -58.37; x < 59; x += 1.93) for (let y = -58.71; y < 59; y += 1.87) {
    const found = above(meshes, x, y);
    assert.ok(found.length < 2, `${x},${y}: ${found.map(f => f.role)}`);
    assert.ok(found.every(f => f.up));
    const [low, high] = [Math.abs(x), Math.abs(y)].sort((a, b) => a - b);
    if (high < 50 && low < 4) assert.equal(found[0]?.role, 'asphalt', `${x},${y}`);
    if (!found.length) empty++;
  }
  assert.ok(empty > 1000);
  assert.equal(roleAt(meshes, 4.05, 0.3), 'asphalt');
  assert.equal(roleAt(meshes, 4.08, 4.09), 'stone');
  assert.equal(roleAt(meshes, 5, 5.3), 'sidewalk');
  assert.equal(all(meshes, 'path').length, 3);
  near(above(meshes, 30.2, 20)[0].z, 0.02);
});

test('lines join where they share a place or a name', () => {
  const kerbBetween = (more, line = [[0, 0], [0, 50]]) =>
    roleAt(draw({ streets: [street('a', [[-50, 0], [0, 0], [50, 0]], { walks }), street('b', line, { walks, ...more })] }), 0.3, 4.07);
  assert.equal(kerbBetween(), 'asphalt');
  const ends = (meshes) => all(meshes, 'asphalt').filter(m => m.id.includes('/node/')).map(m => m.id);
  const two = (nodes, x = 0) => ends(draw({ streets: [street('a', [[-50, 0], [0, 0]]), street('b', [[x, 0], [50, 9]], { nodes })] }));
  assert.deepEqual(two(), ['t/node/0,0/asphalt']);
  assert.deepEqual(two(undefined, 0.004), ['t/node/0,0/asphalt']);
  assert.deepEqual(two(undefined, 0.02), []);
  assert.deepEqual(two(['other', null]), []);
  assert.deepEqual(two(['0,0', 'end'], 0.02), ['t/node/0,0/asphalt']);
});

test('a wide street tapers to a narrow one', () => {
  const meshes = draw({ streets: [street('wide', [[-50, 0], [0, 0]], { width: 12 }), street('thin', [[0, 0], [50, 0]], { width: 8 })] });
  const edge = x => { let y = 0; while (roleAt(meshes, x, y + 0.0137) === 'asphalt') y += 0.05; return y; };
  near(Math.round(edge(-5) * 10), 60);
  near(Math.round(edge(4.013) * 10), 50);
  near(Math.round(edge(9) * 10), 40);
});

test('a split keeps the ground between its branches open', () => {
  const meshes = draw({ streets: [street('main', [[-50, 0], [0, 0]], { width: 14 }),
    street('left', [[0, 0], [48, 14]], { width: 6 }), street('right', [[0, 0], [48, -14]], { width: 6 })] });
  assert.equal(roleAt(meshes, 25, 0.1), '');
  assert.equal(roleAt(meshes, 25, 7.3), 'asphalt');
  assert.equal(roleAt(meshes, 0.6, 6), 'asphalt');
});

test('lanes have dashes, a solid divider and arrows for their drivers', () => {
  const city = { streets: [east({ width: 12, lanes: { forward: 2, backward: 1 }, turns: { forward: ['left', null], backward: ['straight'] } })] };
  const meshes = draw(city);
  const along = y => Array.from({ length: 400 }, (_, i) => roleAt(meshes, -49.9 + i * 0.2487, y) === 'lane');
  assert.ok(along(2.003).every(Boolean), 'one solid line between the directions');
  const dashes = along(-2.003).filter(Boolean).length / 400;
  assert.ok(dashes > 0.4 && dashes < 0.52, `${dashes}`);
  assert.ok(!along(0.5).some(Boolean));
  const arrows = all(meshes, 'turn-arrow');
  assert.equal(arrows.length, 1);
  const places = arrows[0].indices.map(i => arrows[0].vertices[i]);
  const ahead = places.filter(p => p[0] > 0), back = places.filter(p => p[0] < 0);
  assert.ok(ahead.every(p => p[1] < 1.6 && p[1] > -1.2 && p[0] > 42 && p[0] < 47), 'left arrow in the left lane');
  assert.ok(back.every(p => p[1] > 3 && p[1] < 5 && p[0] < -42), 'straight arrow against the line');
  assert.ok(Math.max(...ahead.map(p => p[1])) > 0.8 && Math.min(...ahead.map(p => p[1])) > -0.2);
  assert.deepEqual(draw({ streets: [flip({ ...city.streets[0], lanes: { forward: 1, backward: 2 },
    turns: { forward: ['straight'], backward: ['left', null] } })] }), meshes, 'the direction of the line does not matter');
});

test('paint keeps clear of a junction', () => {
  const meshes = draw(cross({ lanes: { forward: 1, backward: 1 } }));
  const [low] = extent(all(meshes, 'lane').filter(m => m.id.includes('/we/0,0/50,0/')), 0);
  assert.ok(low >= 5 && low < 7, `${low}`);
});

test('British two-way paint keeps the driver’s arrow order, including on reversed pieces', () => {
  const projection = createProjection({ lat: 51.5, lon: -0.1 });
  const { city } = osmToCity([{ type: 'way', id: 11, geometry: [[-50, 0], [50, 0]].map(projection.toLatLon),
    tags: { highway: 'primary', width: '12', 'lanes:forward': '2', 'lanes:backward': '1',
      'turn:lanes:forward': 'left|none', 'turn:lanes:backward': 'through', sidewalk: 'right' },
  }], { projection, drivingSide: 'left' });
  const street = city.streets[0];
  street.stop = { start: true, end: true };
  const meshes = draw(city);
  assert.equal(roleAt(meshes, 13.23, -2.003), 'lane');
  assert.equal(roleAt(meshes, 4.12, 2.003), 'asphalt');
  assert.equal(roleAt(meshes, 4.12, -7.1), 'sidewalk');
  const points = role => all(meshes, role).flatMap(m => m.indices.map(i => m.vertices[i]));
  const arrows = points('turn-arrow'), bars = points('stop');
  assert.ok(arrows.some(([x, y]) => x > 0 && y > 4.8), 'left arrow points north in the northernmost lane');
  assert.ok(arrows.some(([x, y]) => x < 0 && y < -3));
  assert.ok(arrows.every(([x, y]) => x > 0 ? y > 3 : y < -3));
  assert.ok(bars.some(([x, y]) => x > 0 && y > 5) && bars.some(([x, y]) => x < 0 && y < -5));
  assert.ok(bars.every(([x, y]) => x > 0 ? y > -2 : y < -2));
  const reversed = flip({ ...street, lanes: { forward: 1, backward: 2 }, walks: { left: 2.2 },
    turns: { forward: ['straight'], backward: ['left', null] } });
  assert.deepEqual(draw({ streets: [reversed], drivingSide: 'left' }), meshes);
  assert.deepEqual(draw({ streets: [street], drivingSide: 'right' }), draw({ streets: [street] }));
  assert.throws(() => draw({ streets: [street], drivingSide: 'either' }), /drivingSide/);
});

test('unpaved streets have no paint and no kerb of their own', () => {
  const more = { lanes: { forward: 1, backward: 1 }, turns: { forward: ['left'] }, bikes: { left: 1, right: 1 } };
  const roles = more => new Set(draw({ streets: [east(more)], crossings: [{ at: [0, 0] }] }).map(role));
  assert.deepEqual(roles({ ...more, paved: false }), new Set(['asphalt', 'street-edge']));
  assert.deepEqual(roles({ ...more, paved: false, walks }), new Set(['asphalt', 'stone', 'sidewalk', 'street-edge']));
  assert.deepEqual(roles(more), new Set(['asphalt', 'stone', 'lane', 'turn-arrow', 'bike-lane', 'crossing', 'street-edge']));
  assert.deepEqual(roles({ width: 4 }), new Set(['asphalt', 'crossing', 'street-edge']), 'a lane has no kerb');
});

test('a crossing has stripes along the street and stops the lane lines', () => {
  const meshes = draw({ streets: [east({ lanes: { forward: 1, backward: 1 } })], crossings: [{ at: [10, 0] }] });
  const [stripes] = all(meshes, 'crossing');
  assert.deepEqual(extent([stripes], 0), [8, 12]);
  const seen = Array.from({ length: 80 }, (_, i) => roleAt(meshes, 10.1, -3.95 + i * 0.1) === 'crossing');
  assert.equal(seen.filter((on, i) => on && !seen[i - 1]).length, 8);
  near(total(meshes, 'crossing'), 8 * 0.5 * 4);
  assert.equal(roleAt(meshes, 7.5, 0.01), 'asphalt');
  assert.equal(roleAt(meshes, 6.5, 0.01), 'lane');
  assert.equal(stripes.material, 'zebra');
});

test('a crossing given as a line has its own width', () => {
  const crossing = more => draw({ streets: [east()], crossings: [{ line: [[10, -9], [10, 9]], ...more }] });
  assert.deepEqual(extent(all(crossing(), 'crossing'), 0), [8, 12]);
  assert.deepEqual(extent(all(crossing({ width: 2 }), 'crossing'), 0), [9, 11]);
  assert.deepEqual(extent(all(crossing({ width: 9 }), 'crossing'), 0), [8, 12]);
  const cycle = all(crossing({ width: 2, cycle: true }), 'bike-crossing');
  near(area(cycle[0]), 16);
  assert.equal(cycle[0].material, 'red');
  assert.equal(all(crossing({ cycle: true }), 'bike-crossing').length, 1);
  assert.equal(all(crossing({ line: [[10, 1], [10, 9]] }), 'crossing').length, 0, 'the centre line stays uncut');
});

test('a crossing is left out where it is unclear, unmarked or too close to another', () => {
  const count = (crossings, city = { streets: [east()] }) => all(draw({ ...city, crossings }), 'crossing').length;
  assert.equal(count([{ at: [10, 0] }]), 1);
  assert.equal(count([{ at: [10, 4.2] }]), 0, 'not on the street');
  assert.equal(count([{ at: [0, 0] }], cross()), 0, 'in the middle of a junction');
  assert.equal(count([{ at: [10, 0], marked: false }]), 0);
  assert.equal(count([{ at: [10, 0] }, { at: [11.5, 0], marked: false }]), 0);
  assert.equal(count([{ at: [10, 0] }, { at: [12.5, 0], marked: false }]), 1);
  const [low, high] = extent(all(draw({ streets: [east()], crossings: [{ at: [10, 0] }, { at: [12, 0] }] }), 'crossing'), 0);
  assert.equal(high - low, 4);
});

test('a crossing at a bend turns with it and one at a split stays on the wide side', () => {
  const bend = line => draw({ streets: [street('b', line)], crossings: [{ at: [0, 0] }] });
  const [stripes] = all(bend([[-50, 0], [0, 0], [49, 8]]), 'crossing');
  assert.equal(stripes.id, 't/node/0,0/crossing');
  const [a, b, c] = stripes.vertices;
  const [long] = [[a, b], [b, c]].map(([p, q]) => [q[0] - p[0], q[1] - p[1]]).sort((p, q) => Math.hypot(...q) - Math.hypot(...p));
  assert.ok(Math.abs(Math.atan(long[1] / long[0]) - Math.atan2(8, 49) / 2) < 1e-4);
  assert.equal(all(bend([[-50, 0], [0, 0], [48, 20]]), 'crossing').length, 0, 'too sharp');
  const split = draw({ streets: [street('main', [[-50, 0], [0, 0]], { width: 12 }), street('on', [[0, 0], [50, 0]], { width: 8 })],
    crossings: [{ at: [0, 0] }] });
  const [low, high] = extent(all(split, 'crossing'), 0);
  assert.deepEqual([low, high], [-4, 0]);
});

test('a slip lane in short pieces does not take the crossing before it away', () => {
  const wide = line => street('main', line, { width: 12 });
  const on = street('on', [[0, 0], [50, 0]], { width: 6 });
  const slip = street('slip', [[0, 0], [0.6, 0.1], [1.2, 0.25], [50, 16]], { width: 5 });
  const back = way => ({ ...way, line: [...way.line].reverse() });
  const count = streets => all(draw({ streets, crossings: [{ at: [0, 0] }] }), 'crossing').length;
  for (const main of [wide([[-50, 0], [0, 0]]), wide([[0, 0], [-50, 0]])])
    for (const lane of [slip, back(slip)]) assert.equal(count([main, on, lane]), 1);
  assert.equal(count([wide([[-50, 0], [0, 0]]), on, slip, street('side', [[0.6, 0.1], [2, 40]], { width: 5 })]), 0);
  assert.equal(count([wide([[-50, 0], [0, 0]]), on, street('side', [[0, 0], [0, 40]], { width: 5 })]), 0);
});

test('of crossings in one place the one for walking stays', () => {
  const over = (x, more) => ({ line: [[x, -9], [x, 9]], width: 3, ...more });
  const kinds = crossings => draw({ streets: [east()], crossings }).filter(m => /crossing$/.test(m.id)).map(role);
  for (const list of [[over(0, { cycle: true }), over(1)], [over(1), over(0, { cycle: true })]]) assert.deepEqual(kinds(list), ['crossing']);
  const place = crossings => extent(all(draw({ streets: [east()], crossings }), 'crossing'), 0);
  for (const list of [[over(0), { at: [2, 0] }], [{ at: [2, 0] }, over(0)]]) assert.deepEqual(place(list), [0, 4], 'a place before a line');
  assert.deepEqual(kinds([over(-10), over(10, { cycle: true })]).sort(), ['bike-crossing', 'crossing']);
});

test('a crossing needs a paved street under all of it', () => {
  const count = (crossing, more) => all(draw({ streets: [east(more)], crossings: [crossing] }), 'crossing').length;
  const across = x => ({ line: [[x, -9], [x, 9]] });
  assert.equal(count(across(0)), 1);
  assert.equal(count(across(0), { paved: false }), 0);
  assert.equal(count(across(51)), 0, 'past the end');
  assert.equal(count({ at: [51, 0] }), 0, 'past the end');
  assert.equal(count({ line: [[0, 1], [0, 9]] }), 0, 'only over a half');
  assert.equal(count({ line: [[0, 5], [0, 9]] }), 0, 'beside');
});

test('cycle paths are painted across a street but not along it', () => {
  const path = line => draw({ streets: [east()], paths: [{ key: 'c', kind: 'cycleway', line, width: 2 }] });
  const over = path([[10, -20], [10, 20]]);
  assert.equal(all(over, 'bike-crossing').length, 1);
  assert.equal(roleAt(over, 10.2, 0.1), 'bike-crossing');
  assert.equal(roleAt(over, 10.2, 12), 'cycleway');
  assert.equal(all(path([[-20, -3], [20, 3]]), 'bike-crossing').length, 0);
  const { cycleway, ...plain } = style;
  const without = draw({ streets: [east({ bikes: { left: 1, right: 1 } })], paths: [{ key: 'c', kind: 'cycleway', line: [[10, -20], [10, 20]], width: 2 }],
    crossings: [{ line: [[0, -9], [0, 9]], cycle: true }] }, {}, plain);
  assert.deepEqual(new Set(without.map(role)), new Set(['asphalt', 'stone', 'street-edge']));
});

test('cycle lanes lie inside the street and go on through a junction', () => {
  const meshes = draw(cross({ bikes: { left: 0, right: 1.5 } }));
  assert.equal(roleAt(meshes, 20, -3.2), 'bike-lane');
  assert.equal(roleAt(meshes, 20, -2.4), 'asphalt');
  assert.equal(roleAt(meshes, 20, 3.2), 'asphalt');
  assert.equal(roleAt(meshes, 0.2, -3.2), 'bike-lane');
});

test('paths have their height and sidewalks that of the street', () => {
  const at = kind => above(draw({ paths: [{ key: 'p', line: [[0, 0], [20, 0]], width: 2, kind }] }), 10, 0.4);
  assert.deepEqual([at()[0].role, at('cycleway')[0].role, at('sidewalk')[0].role], ['path', 'cycleway', 'sidewalk']);
  near(at()[0].z, 0.02);
  near(at('cycleway')[0].z, 0.02);
  near(at('sidewalk')[0].z, 0.24);
});

function hills([x0, y0], columns, rows) {
  const points = [];
  for (let j = 0; j <= rows; j++) for (let i = 0; i <= columns; i++) {
    const x = x0 + i * 5, y = y0 - j * 6;
    points.push([x, y, 3 * Math.sin(x / 9) + 2 * Math.cos(y / 7)]);
  }
  return { columns, rows, points };
}
function groundAt({ columns, points }, x, y) {
  const [x0, y0] = points[0];
  const u = (x - x0) / 5, v = (y0 - y) / 6, i = Math.floor(u), j = Math.floor(v);
  const z = (a, b) => points[(j + b) * (columns + 1) + i + a][2];
  const p = u - i, q = v - j;
  return p >= q ? z(0, 0) + p * (z(1, 0) - z(0, 0)) + q * (z(1, 1) - z(1, 0)) : z(0, 0) + q * (z(0, 1) - z(0, 0)) + p * (z(1, 1) - z(0, 1));
}

test('streets follow every fold of the ground', () => {
  const ground = hills([-60, 60], 24, 20);
  const meshes = draw({ ...cross({ lanes: { forward: 1, backward: 1 } }), crossings: [{ at: [20, 0] }] }, { ground });
  let checked = 0;
  for (const m of meshes) {
    if (role(m) === 'street-edge') continue;
    const lift = ['stone', 'sidewalk'].includes(role(m)) ? 0.24 : 0.12;
    for (const [a, b, c] of triangles(m)) {
      const mid = k => (a[k] + b[k] + c[k]) / 3;
      near(mid(2), groundAt(ground, mid(0), mid(1)) + lift);
      checked++;
    }
  }
  assert.ok(checked > 500);
  const edge = all(meshes, 'street-edge')[0];
  for (const [x, y, z] of edge.vertices) {
    const lift = z - groundAt(ground, Math.min(59.999, Math.max(-59.999, x)), Math.min(59.999, Math.max(-59.999, y)));
    assert.ok([0, 0.12, 0.24].some(h => Math.abs(lift - h) < 2e-3), `${lift}`);
  }
});

test('two tiles meet at their border', () => {
  const city = { ...cross({ lanes: { forward: 1, backward: 1 } }), crossings: [{ at: [1, 0] }, { at: [11, 0] }] };
  const whole = draw(city, { ground: hills([-60, 60], 24, 20) });
  const west = draw(city, { ground: hills([-60, 60], 14, 20), margin: 60 });
  const east = draw(city, { ground: hills([10, 60], 10, 20), margin: 60 });
  for (const name of ['asphalt', 'stone', 'sidewalk', 'lane', 'crossing'])
    assert.ok(Math.abs(total(west, name) + total(east, name) - total(whole, name)) < 1e-3, name);
  const border = meshes => new Set(meshes.filter(m => role(m) !== 'street-edge').flatMap(m => m.vertices.filter(v => v[0] === 10).map(v => role(m) + v.join())));
  assert.ok(border(west).size > 10);
  assert.deepEqual(border(west), border(east));
  assert.deepEqual(extent(west, 0)[1], 10);
  assert.throws(() => draw(city, { margin: 4 }), /Street "we": reaches 13\.\d m, further than the margin/);
  assert.throws(() => draw(city, { margin: 25 }), /Streets: markings need a margin of more than \d+\.\d m/);
});

test('coarser detail keeps the surfaces and saves walls', () => {
  const [close, middle, far] = ['near', 'middle', 'far'].map(detail => draw(cross(), { detail }));
  const top = meshes => meshes.filter(m => role(m) !== 'street-edge');
  assert.deepEqual(top(far), top(close));
  assert.deepEqual(middle, far);
  const [a, b] = [close, far].map(meshes => all(meshes, 'street-edge')[0]);
  assert.ok(b.indices.length < a.indices.length);
  assert.deepEqual([extent([a], 2), extent([b], 2)], [[0, 0.24], [0, 0.24]]);
});

test('kerb walls face away from what they hold', () => {
  const [edge] = all(draw({ streets: [east()] }), 'street-edge');
  for (const [a, b, c] of triangles(edge)) {
    const normal = (b[2] - a[2]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[2] - a[2]);
    if (Math.abs(a[1]) > 4.1 && Math.abs(normal) > 1e-9) assert.equal(Math.sign(normal), Math.sign(a[1]));
  }
});

test('the limit counts indices', () => {
  const count = draw(cross()).reduce((n, m) => n + m.indices.length, 0);
  let limit = count;
  while (true) try { draw(cross(), { limit }); break; } catch (error) { assert.ok(error instanceof GeometryLimitError); limit += 3; }
  assert.ok(limit < 1.2 * count, `${limit} for ${count}`);
  assert.throws(() => draw({ streets: [east({ width: 300, lanes: { forward: 5000, backward: 0 } })] }, {}, { ...style, lineWidth: 0.01 }), GeometryLimitError);
});

test('bad data fails with the key of the street', () => {
  const bad = (more, message) => assert.throws(() => draw({ streets: [east(more)] }), error => {
    assert.ok(error instanceof TypeError || error instanceof RangeError);
    assert.equal(error.message, 'Street "east": ' + message);
    return true;
  });
  bad({ width: 0 }, 'width must be a positive number');
  bad({ width: undefined }, 'width is missing');
  bad({ line: [[0, 0]] }, 'line must have two or more places');
  bad({ line: [[0, 0], [1, NaN]] }, 'line[1] must be a place of two finite numbers');
  bad({ line: [[0, 0], [9, 0], [0, 0]] }, 'the piece from 9,0 to 0,0 is there twice');
  bad({ nodes: ['a'] }, 'nodes must have a name without a slash, or null, for each place of the line');
  bad({ nodes: ['a', ''] }, 'nodes must have a name without a slash, or null, for each place of the line');
  bad({ walks: { left: -1 } }, 'walks.left must be a number that is not negative');
  bad({ lanes: { forward: 1.5 } }, 'lanes.forward must be a whole number from 0');
  bad({ lanes: { forward: 80 } }, 'lanes are not wider than lineWidth');
  bad({ bikes: { left: 4, right: 4 } }, 'bikes must be narrower than the street');
  bad({ turns: { forward: ['left'] } }, 'turns.forward must have one entry for each of the lanes.forward');
  bad({ lanes: { forward: 1 }, turns: { forward: ['up'] } },
    'turns.forward must hold null or one of straight, left, right, straight-left, straight-right, merge-left, merge-right');
  bad({ colour: 'red' }, 'unknown field colour');
  const city = (value, message) => assert.throws(() => new Streets(value, style), { name: 'TypeError', message });
  city({ streets: [{ line: [[0, 0], [1, 0]], width: 3 }] }, 'City streets[0]: key is missing');
  city({ paths: [{ key: 'p', line: [[0, 0], [1, 0]] }] }, 'Path "p": width is missing');
  city({ paths: [{ key: 'p', line: [[0, 0], [1, 0]], width: 1, kind: 'road' }] }, 'Path "p": kind must be one of path, cycleway, sidewalk, steps');
  city({ crossings: [{}] }, 'City crossings[0]: give at or line');
  city({ crossings: [{ at: [0, 0], line: [[0, 0], [1, 0]] }] }, 'City crossings[0]: give at or line');
  city({ crossings: [{ at: [0, 0], width: 3 }] }, 'City crossings[0]: width and cycle need a line');
  city({ crossings: [{ at: [0] }] }, 'City crossings[0]: at must be a place of two finite numbers');
  city({ roads: [] }, 'City: unknown field roads');
});

test('bad options and styles fail by name', () => {
  const made = new Streets(cross(), style);
  for (const [options, message] of [
    [undefined, 'Streets: ground must be an object'],
    [{ ground: { ...field, rows: 2 } }, 'Streets: ground.points must have a point for each corner of the cells'],
    [{ ground: { ...field, columns: 0 } }, 'Streets: ground needs one or more columns and rows'],
    [{ ground: { ...field, points: [...field.points].reverse() } }, 'Streets: ground.points must run from the north-west to the south-east'],
    [{ ground: { ...field, points: [[0, 0], ...field.points.slice(1)] } }, 'Streets: ground.points[0] must be three finite numbers'],
    [{ ground: field, margin: 0 }, 'Streets: margin must be a positive number'],
    [{ ground: field, detail: 'low' }, 'Streets: detail must be one of near, middle, far'],
    [{ ground: field, limit: -1 }, 'Streets: limit must be a number that is not negative'],
  ]) assert.throws(() => made.meshes('t', options), { name: 'TypeError', message });
  assert.throws(() => made.meshes('', { ground: field }), { message: 'Streets: name must be text that is not empty' });
  for (const [more, message] of [[{ road: undefined }, 'road must be text'], [{ cycleway: 3 }, 'cycleway must be text'],
    [{ dashGap: 0 }, 'dashGap must be a positive number'], [{ junctionClearance: -1 }, 'junctionClearance must be a number that is not negative']])
    assert.throws(() => new Streets(cross(), { ...style, ...more }), { name: 'TypeError', message: 'Style: ' + message });
});

test('ground that is not a sheet of equal cells fails', () => {
  const sheet = hills([-5, 6], 2, 2);
  const by = points => () => draw({ streets: [east()] }, { ground: { ...sheet, points } });
  const { points } = sheet;
  const columnsFirst = [0, 3, 6, 1, 4, 7, 2, 5, 8].map(i => points[i]);
  assert.throws(by(columnsFirst), /ground\.points\[1\] is not at its place in a sheet of equal cells/);
  assert.throws(by(points.map(([x, y, z], i) => (i > 2 && i < 6 ? [x, y + 5, z] : [x, y, z]))), /ground\.points\[3\]/);
  assert.ok(by(points.map(([x, y, z], i) => (i === 4 ? [x + 0.04, y, z] : [x, y, z])))().length);
});

test('ground samples must include a height even in a sparse array', () => {
  const ground = flatGround([-6, -6], [6, 6]);
  delete ground.points[1][2];
  assert.throws(() => draw({ streets: [east()] }, { ground }), /ground\.points\[1\] must be three finite numbers/);
});

test('streets far from the scene centre fail instead of closing', () => {
  const at = x => () => draw({ streets: [street('s', [[x - 50, 0], [x + 50, 0]], { lanes: { forward: 1, backward: 1 } })] },
    { ground: flatGround([x - 60, -60], [x + 60, 60]) });
  at(1e5)();
  assert.throws(at(4e6), { name: 'RangeError', message: 'Street "s": a width or gap of 0.15 m is too small to draw this far from the scene centre' });
});

test('buildings and streets read the same city', () => {
  const city = { ...cross(), buildings: [{ key: 'b', outer: [[10, 10], [20, 10], [20, 20], [10, 20]], levels: 2 }],
    paths: [{ key: 'p', line: [[10, 30], [20, 30]], width: 2 }], crossings: [{ at: [20, 0] }] };
  const walls = { wallPalette: ['w'], facades: {}, roofMaterials: {}, flatRoof: 'r', pitchedRoof: 'r', glazing: 'g', trim: 't',
    balconyKinds: [], balconyEvery: 2, balconyDepth: 1, bayWidth: 3, storeyHeight: 3, windowWidth: 1, windowHeight: 1, sillHeight: 1, roofSlope: 1 };
  const bare = { ...city, paths: [], crossings: [], streets: city.streets.map(({ line }) => ({ line })) };
  assert.deepEqual(new Buildings(city, walls).meshes('t'), new Buildings(bare, walls).meshes('t'));
  assert.ok(draw(city).length > 10);
  assert.throws(() => new Buildings({ ...city, crossings: [{}] }, walls), /City crossings\[0\]: give at or line/);
});

test('nearly coinciding edges are cut without an error', () => {
  const random = seed => () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  for (let seed = 1; seed < 9; seed++) {
    const r = random(seed);
    const streets = Array.from({ length: 14 }, (_, i) => street(i, [[r() * 80 - 40, r() * 1e-5], [r() * 80 - 40, r() * 1e-5]], { walks, width: 6 + Math.floor(r() * 3) }));
    const meshes = draw({ streets });
    for (let x = -39.3; x < 40; x += 3.1) for (const y of [0.31, 2.9, 5]) assert.ok(above(meshes, x, y).length < 2);
  }
});

test('the end of a street has no kerb across it', () => {
  const raised = meshes => all(meshes, 'street-edge').flatMap(m => m.vertices.flatMap((b, i) => (i % 4 || b[2] < 0.1 ? [] : [[b, m.vertices[i + 2]]])));
  for (let i = 0; i < 60; i++) {
    const c = Math.cos(i * 0.1047 + 0.003), s = Math.sin(i * 0.1047 + 0.003);
    const line = [[-30, 0], [0, 0], [30, 5]].map(([x, y]) => [x * c - y * s, x * s + y * c]);
    const [x, y] = line[2], l = Math.hypot(30, 5), ux = (x - line[1][0]) / l, uy = (y - line[1][1]) / l;
    for (const [a, b] of raised(draw({ streets: [street('a', line, { walks })] }))) {
      const [p, q] = [a, b].map(v => [(v[0] - x) * ux + (v[1] - y) * uy, (v[1] - y) * ux - (v[0] - x) * uy]);
      assert.ok(!(p[0] > 0.1 && q[0] > 0.1 && Math.min(Math.abs(p[1]), Math.abs(q[1])) < 3.9), `${i}: ${p} ${q}`);
    }
  }
});

test('streets that the clipping library fails on at first are drawn', () => {
  const lines = [
    [[3.0905873529103527, 85.74211233562889], [57.50455314177301, 2.284706524705843]],
    [[46.29818161311475, 59.52464666195431], [14.219019196098214, 66.27561485687067]],
    [[80.64568367816773, 47.79682883424537], [0.7246578581280344, 79.95946969835063]],
  ];
  const use = { ...style, kerbWidth: 0.2, lineWidth: 0.16, dashGap: 4.5, junctionClearance: 0.6 };
  const meshes = draw({ streets: lines.map((line, i) => street(i, line, { walks })) }, { ground: flatGround([0, 0], [100, 100]) }, use);
  assert.equal(all(meshes, 'asphalt').length, 3);
});

test('places that round to one name are one place', () => {
  const dense = draw({ streets: [street('a', [[-30, 0], [0, 0], [0.002, 0], [0.004, 0], [30, 0]])] });
  assert.equal(all(dense, 'asphalt').filter(m => m.id.includes('/road/')).length, 2);
});

test('the names of streets do not choose the shape of a split', () => {
  const at = (a, b) => draw({ streets: [street(a, [[-40, 0], [0, 0]], { width: 12 }), street(b, [[0, 0], [40, 0]], { width: 12 }),
    street('x', [[0, 0], [40, 14]], { width: 5 }), street('y', [[0, 0], [40, -14]], { width: 5 })] });
  const covers = meshes => [[12, 6.7], [14, -7], [9, 5.5]].map(([x, y]) => roleAt(meshes, x, y));
  assert.deepEqual(covers(at('a', 'b')), covers(at('b', 'a')));
  assert.deepEqual(all(at('a', 'b'), 'asphalt').filter(m => m.id.includes('/node/')).length, all(at('b', 'a'), 'asphalt').filter(m => m.id.includes('/node/')).length);
});

test('markings away from the ground do not count', () => {
  const lanes = { forward: 1, backward: 1 };
  const far = Array.from({ length: 40 }, (_, i) => street('f' + i, [[1000, i * 30], [31000, i * 30]], { lanes: { forward: 2 } }));
  const alone = draw({ streets: [east({ lanes })] });
  assert.deepEqual(draw({ streets: [east({ lanes }), ...far] }), alone);
  const long = draw({ streets: [street('l', [[-40000, 0], [40000, 0]], { lanes: { forward: 2 } })] });
  const [low, high] = extent(all(long, 'lane'), 0);
  assert.ok(low < -55 && high > 55);
});

test('a small quarter keeps its result', () => {
  const city = {
    streets: [
      street('main', [[-55, 3], [-5, 0], [50, -8]], { width: 12, walks, lanes: { forward: 2, backward: 2 }, turns: { forward: ['left', 'straight-right'] } }),
      street('side', [[-5, 0], [4, 50]], { walks: { left: 2.5 }, lanes: { forward: 1, backward: 1 }, bikes: { left: 1.2, right: 1.2 } }),
      street('yard', [[20, -3.6363636], [24, -40]], { width: 4, paved: false }),
    ],
    paths: [{ key: 'cycle', kind: 'cycleway', line: [[30, -40], [34, 40]], width: 2 }, { key: 'walk', kind: 'sidewalk', line: [[4, 50], [40, 45]], width: 1.5 }],
    crossings: [{ at: [-30, 1.5] }, { line: [[-3, 20], [6, 18]], width: 3 }],
  };
  const hash = createHash('sha256');
  for (const m of draw(city, { ground: hills([-60, 60], 24, 20) })) hash.update(JSON.stringify([m.id, m.material, m.vertices.map(v => v.map(n => Math.round(n * 1e4) + 0)), m.indices]));
  assert.equal(hash.digest('hex').slice(0, 16), 'b2fcf662e62166e5');
});

function district(seed) {
  let s = seed;
  const r = () => (s = (s * 48271) % 2147483647) / 2147483647;
  const pick = list => list[Math.floor(r() * list.length)];
  const place = (x, y) => [Math.round(x * 1000) / 1000, Math.round(y * 1000) / 1000];
  const streets = [], paths = [], crossings = [];
  const add = (line, width) => {
    const lanes = { forward: Math.floor(r() * 3), backward: Math.floor(r() * 3) };
    while (width / (lanes.forward + lanes.backward) < 2.4) lanes[lanes.forward ? 'forward' : 'backward']--;
    const row = n => Array.from({ length: n }, () => pick(['straight', 'left', 'right', 'straight-left', 'straight-right', 'merge-left', 'merge-right', null]));
    streets.push({ key: streets.length, line, width, paved: r() > 0.1,
      ...(r() < 0.6 && { walks: { left: pick([0, 1.5, 3]), right: pick([0, 2]) } }),
      ...(r() < 0.7 && { lanes, ...(r() < 0.6 && { turns: { forward: row(lanes.forward), backward: row(lanes.backward) } }) }),
      ...(width > 7 && r() < 0.5 && { bikes: { left: pick([0, 1.25]), right: pick([1.25, 1.5]) } }) });
    const at = pick(line), i = 1 + Math.floor(r() * (line.length - 1)), f = r();
    const between = place(line[i - 1][0] * (1 - f) + line[i][0] * f, line[i - 1][1] * (1 - f) + line[i][1] * f);
    for (const p of [at, between]) if (r() < 0.6) crossings.push({ at: p, marked: r() > 0.15 });
  };
  const nodes = Array.from({ length: 4 }, (_, j) => Array.from({ length: 4 }, (_, i) => place(i * 36 - 54 + r() * 14, j * 36 - 54 + r() * 14)));
  const width = () => pick([3.5, 5, 6, 7, 7, 9, 12]);
  for (let j = 0; j < 4; j++) for (let i = 0; i < 4; i++) for (const to of [nodes[j][i + 1], nodes[j + 1]?.[i]]) {
    if (!to || r() < 0.2) continue;
    const from = nodes[j][i], f = 0.3 + r() * 0.4;
    const middle = place(from[0] * (1 - f) + to[0] * f + r() * 3, from[1] * (1 - f) + to[1] * f + r() * 3);
    const line = r() < 0.5 ? [from, middle, to] : [from, to];
    add(r() < 0.5 ? line : line.reverse(), width());
  }
  for (const [x, y, dx, dy] of [[-70, -78, 1, 0], [75, -70, 0.28, 0.96]]) {
    const go = (t, off) => place(x + dx * t - dy * off, y + dy * t + dx * off);
    const wide = pick([10, 14]);
    add([go(0, 0), go(40, 0)], wide);
    add([go(40, 0), go(44, 0.6), go(50, 2), go(90, 13)], 5);
    add([go(40, 0), go(47, -1), go(90, -12)], pick([5, 7]));
    if (r() < 0.6) add([go(0, 0), go(-30, 1)], wide - pick([0, 3]));
    if (r() < 0.4) add([go(90, 3), go(40, 0)], 4);
    if (r() < 0.6) add([go(50, 2), go(52, 30)], 5);
    crossings.push({ at: go(pick([0, 40, 40]), 0) }, { line: [go(58, -20), go(58, 20)] }, { line: [go(37, -9), go(38, 9)], cycle: true, width: 2 });
  }
  for (let i = 0; i < 9; i++) {
    const a = place(r() * 130 - 65, r() * 130 - 65), b = place(a[0] + r() * 60 - 30, a[1] + r() * 60 - 30);
    const c = place(b[0] + r() * 30 - 15, b[1] + r() * 30 - 15);
    paths.push({ key: 'p' + i, line: [a, b, c], width: 1 + r() * 2, kind: pick(['path', 'cycleway', 'sidewalk']) });
    crossings.push({ line: [b, a], marked: r() > 0.2, ...(r() < 0.5 && { width: 1 + r() * 4 }), ...(r() < 0.3 && { cycle: true }) });
  }
  const [c, d] = [[1, 0], [0, 1], [-1, 0], [0, -1]][seed % 4];
  const turn = ([x, y]) => [x * c - y * d + 0, x * d + y * c + 0];
  streets.forEach((way, i) => {
    way.line = way.line.map(turn);
    if (i % 2) way.line.reverse();
  });
  for (const way of paths) way.line = way.line.map(turn);
  for (const way of crossings) if (way.at) way.at = turn(way.at); else way.line = way.line.map(turn);
  return { streets, paths, crossings };
}

test('mixed districts keep their shape', () => {
  const found = [], roles = new Set();
  for (let seed = 1; seed <= 16; seed++) {
    const city = district(seed), hash = createHash('sha256');
    const ground = hills([-60, 60], 24, 20);
    for (const m of draw(city, { ground, detail: seed % 3 ? 'near' : 'far' })) {
      roles.add(role(m));
      hash.update(JSON.stringify([m.id, m.material, m.vertices.map(v => v.map(n => Math.round(n * 1e3) + 0)), m.indices]));
    }
    found.push(hash.digest('hex').slice(0, 8));
    if (seed > 3) continue;
    const meshes = draw(city);
    for (let x = -58.37; x < 59; x += 5.93) for (let y = -58.71; y < 59; y += 5.87) assert.ok(above(meshes, x, y).length < 2, `${seed}: ${x},${y}`);
  }
  assert.equal(roles.size, 11);
  assert.deepEqual(found, [
    '08989797', 'b1341e3e', 'ad6fcd72', '20bcb0ad', 'f0017653', '1e72f2d9', '5c4d3829', '8e55a0e6',
    '6a6adf29', '9c0e3abe', '0daf0675', '36f65890', 'ba6c347a', 'bf848ed4', '6e09a3f6', '561a1939',
  ]);
});

const bridges = { slab: 'concrete', parapet: 'rail', thickness: 0.6, parapetHeight: 1, pierSpacing: 10 };
const viaduct = (turn = p => p) => {
  const height = (x, y, z) => { const [u, v] = turn([x, y]); return Math.abs(u) < 9 ? z + 6 * Math.max(0, Math.min(1, (55 - Math.abs(v)) / 35)) : z; };
  const folds = [-55, -20, 20, 55].map(y => [[0, y], [1, y]].map(turn));
  const ends = ['s', 'n'];
  return {
    height, folds, joints: ends,
    ramps: [street('south', [[0, -58], [0, -20]].map(turn), { nodes: [null, 's'] }), street('north', [[0, 20], [0, 58]].map(turn), { nodes: ['n', null] })],
    main: street('main', [[-58, 0], [58, 0]].map(turn), { onGround: true }),
    over: street('over', [[0, -20], [0, 20]].map(turn), { nodes: ends }),
  };
};
const zAt = (meshes, x, y) => Math.max(...above(meshes.filter(m => role(m) !== 'soffit'), x, y).map(f => f.z));
const faces = mesh => mesh.vertices.flatMap((p, i) => (i % 4 ? [] : [mesh.vertices.slice(i, i + 4)]));

test('a ramp climbs, has walls to the ground and parapets where it is high', () => {
  const { height, folds, joints, ramps, main } = viaduct();
  const meshes = draw({ streets: [...ramps, main] }, { joints, raised: { height, folds, style: bridges } });
  near(zAt(meshes, 0.1, -56), 0.12);
  near(zAt(meshes, 0.1, -37.5), 3.12);
  near(zAt(meshes, 0.1, -20.5), 0.12 + 6 * 34.5 / 35);
  near(zAt(meshes, 0.1, 0.1), 0.12, 'the street below stays on the ground');
  const [wall] = all(meshes, 'retaining-wall'), [parapet] = all(meshes, 'approach-parapet');
  assert.equal(wall.material, 'concrete');
  assert.equal(parapet.material, 'rail');
  for (const [low, high, next, foot] of faces(wall)) {
    assert.deepEqual([low[2], foot[2]], [0, 0]);
    near(high[2], height(high[0], high[1], 0));
    near(next[2], height(next[0], next[1], 0));
  }
  for (const [low, high] of faces(parapet)) {
    assert.ok(Math.abs(Math.abs(low[0]) - 4 - style.kerbWidth) < 1e-5);
    const lift = height(0, low[1], 0);
    assert.ok(high[2] - low[2] <= 1 + 1e-9);
    if (lift > 1.8) near(high[2] - low[2], 1);
    if (lift < 0.8) near(high[2] - low[2], 0);
  }
});

test('a ramp may lie askew on a slope and leave the tile', () => {
  const [c, s] = [Math.cos(0.5), Math.sin(0.5)];
  const place = (u, v) => [17 + u * c - v * s, -9 + u * s + v * c];
  const local = ([x, y]) => [(x - 17) * c + (y + 9) * s, (y + 9) * c - (x - 17) * s];
  const slope = (x, y) => 0.05 * x - 0.03 * y;
  const rise = u => 5 * Math.max(0, Math.min(1, (u + 30) / 40));
  const sheet = (x0, x1, y0, y1) => ({ columns: 1, rows: 1, points: [[x0, y1], [x1, y1], [x0, y0], [x1, y0]].map(p => [...p, slope(...p)]) });
  const raised = {
    height: (x, y, z) => { const [u, v] = local([x, y]); return Math.abs(v) < 9 ? z + rise(u) : z; },
    folds: [-30, 10].map(u => [place(u, 0), place(u, 1)]), style: bridges,
  };
  const ramp = street('ramp', [place(-40, 0), place(25, 0)], { nodes: [null, 'top'] });
  const path = { key: 'p', line: [place(0, 4), place(0, 30)], width: 2 };
  const meshes = (ground, more = {}) => draw({ streets: [ramp], ...more }, { ground, raised, joints: ['top'] });
  const whole = meshes(sheet(-60, 60, -60, 60), { paths: [path] });
  for (const [u, v] of [[-35, 1], [-12, -3], [5, 2], [20, -1]]) {
    const [x, y] = place(u, v);
    near(zAt(all(whole, 'asphalt'), x, y), slope(x, y) + rise(u) + 0.12);
  }
  const panels = list => all(list, 'approach-parapet').flatMap(faces).filter(([low, high]) => high[2] - low[2] > 0.01);
  const beside = panels(whole).filter(([low, , , next]) => [low, next].every(p => Math.abs(local(p)[1]) < 4.151));
  assert.ok(beside.length < panels(whole).length, 'the path has parapets of its own');
  const sides = beside.map(([low, high, , next]) => {
    const [a, b] = [local(low), local(next)];
    assert.ok(Math.abs(Math.abs(a[1]) - 4.15) < 1e-4 && Math.abs(a[1] - b[1]) < 1e-4);
    near(low[2], slope(...low) + rise(a[0]) + 0.24);
    return { from: Math.min(a[0], b[0]), to: Math.max(a[0], b[0]), left: a[1] > 0, high: high[2] - low[2], lift: rise(a[0]) };
  });
  for (const { high, lift } of sides) {
    const t = Math.max(0, Math.min(1, lift - 0.8));
    near(high, t * t * (3 - 2 * t));
  }
  const length = left => sides.filter(p => p.left === left).reduce((n, p) => n + p.to - p.from, 0);
  const covers = u => sides.some(p => p.left && p.from < u && p.to > u);
  const from = 25.9 + 30 - 0.8 * 8;
  assert.ok(length(false) >= from && length(false) < from + 5, `from 0.8 m above the ground to the end, not ${length(false)}`);
  assert.ok(!covers(0.5) && !covers(-0.5) && covers(3) && covers(-3), 'open for the path only');
  for (const [low, high, next, foot] of all(whole, 'retaining-wall').flatMap(faces)) {
    near(low[2], slope(...low));
    near(foot[2], slope(...foot));
    for (const p of [high, next]) near(p[2], slope(...p) + rise(local(p)[0]));
  }
  const ends = list => list.flatMap(faces).filter(([low, , , foot]) => local(low)[0] > 25 && local(foot)[0] > 25).length;
  assert.ok(ends(all(whole, 'retaining-wall')) > 0, 'the bridge rests on a wall');
  assert.equal(ends(all(whole, 'street-edge')), 0);
  const joined = [meshes(sheet(-60, 11, -60, 60)), meshes(sheet(11, 60, -60, 60))], one = meshes(sheet(-60, 60, -60, 60));
  const size = list => panels(list).reduce((n, [a, b, c, d]) => n + Math.hypot(d[0] - a[0], d[1] - a[1]) * (b[2] - a[2] + c[2] - d[2]) / 2, 0);
  assert.ok(Math.abs(size(joined.flat()) - size(one)) < 0.05);
  for (const [i, side] of [-1, 1].entries()) for (const [a, , , d] of panels(joined[i])) assert.ok(((a[0] + d[0]) / 2 - 11) * side > -1e-6);
});

test('a street that is not below lies on the raised surface', () => {
  const { height, folds, joints, ramps, main } = viaduct();
  const { onGround, ...up } = main;
  const meshes = draw({ streets: [...ramps, up] }, { joints, raised: { height, folds, style: bridges } });
  assert.ok(zAt(meshes, 0.1, 0.1) > 6);
});

test('paths beside a ramp climb with it and open its parapet where they cross the edge', () => {
  const { height, folds, joints, ramps } = viaduct();
  const parapets = paths => all(draw({ streets: ramps, paths }, { joints, raised: { height, folds, style: bridges } }), 'approach-parapet')
    .flatMap(faces).filter(([p]) => p[0] > 0);
  const gap = list => !list.some(([p, , q]) => Math.min(p[1], q[1]) < -29.9 && Math.max(p[1], q[1]) > -30.1);
  assert.ok(!gap(parapets([])));
  assert.ok(gap(parapets([{ key: 'p', line: [[4, -30], [30, -30]], width: 2 }])));
  assert.ok(!gap(parapets([{ key: 'p', line: [[7, -50], [7, -22]], width: 2 }])));
  const beside = draw({ streets: ramps, paths: [{ key: 'p', line: [[7, -50], [7, -22]], width: 2 }] }, { joints, raised: { height, folds, style: bridges } });
  near(zAt(all(beside, 'path'), 7.1, -30.1), height(7, -30.1, 0) + 0.02);
  assert.equal(all(beside, 'path-wall').length, 1);
});

test('a bridge has a slab, parapets along its edges and no wall at its joints', () => {
  const { height, folds, joints, over } = viaduct();
  const bridge = options => new Streets({ streets: [{ ...over, walks }] }, style).bridge('b', { ground: field, height, folds, style: bridges, ...options });
  const meshes = bridge({ joints });
  near(zAt(meshes, 0.1, 5.1), 6.12);
  near(zAt(meshes, 5.1, 5.1), 6.24);
  const [slab] = all(meshes, 'soffit');
  const lowest = Math.min(...slab.vertices.map(v => v[2]));
  assert.ok(Math.abs(lowest - (0.12 - 0.6 + 6)) < 0.2 && lowest < 5.53);
  for (let i = 0; i < 6; i += 3) {
    const [a, b, c] = slab.indices.slice(i, i + 3).map(j => slab.vertices[j]);
    assert.ok((b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1]) < 0);
  }
  for (const [low, high, next] of all(meshes, 'parapet').flatMap(faces)) {
    near(high[2] - low[2], 1);
    near(low[0], next[0]);
  }
  const ends = list => Math.max(...all(list, 'soffit').flatMap(m => m.indices.flatMap((_, i) => {
    if (i % 3) return [];
    const [a, b, c] = m.indices.slice(i, i + 3).map(j => m.vertices[j]);
    return a[1] > 20.5 && a[1] === b[1] && b[1] === c[1] && [a, b, c].some(v => v[2] !== a[2]) ? [a, b, c].map(v => v[2] - height(...v.slice(0, 2), 0)) : [];
  })));
  near(ends(meshes), 0.08);
  near(ends(bridge()), 0.12);
});

test('unsafe map stations stop pier placement even on a short bridge', () => {
  const map = [[1e18, 60], [1e18 + 1024, -60]];
  const made = new Streets({ streets: [east()] }, style);
  assert.throws(() => made.bridge('b', { ground: field, height: () => 6, style: bridges, piers: { map } }), GeometryLimitError);
});

test('parapets reject unrepresentable intermediate panel positions', () => {
  const x = 1e18, end = x + 1024;
  const grid = new Ground(flatGround([x, -2], [end, 2]), { where: 'Streets', left: Infinity });
  const outline = [[[[x, 0], [end, 0], [end, 1], [x, 0]]]];
  const options = { height: 1, ends: [], floors: [], wanted: () => true };
  assert.throws(() => addParapets({}, grid, outline, options), GeometryLimitError);
});

test('piers stand under the bridge at the same places for every tile', () => {
  const { height, folds, over } = viaduct();
  const long = { ...over, line: [[0, -51], [0, 51]], nodes: undefined };
  const up = (x, y, z) => z + 6;
  const piers = (options, more = {}) => new Streets({ streets: [{ ...long, ...more }] }, style)
    .bridge('b', { ground: field, height: up, style: bridges, ...options }).filter(m => role(m) === 'piers')
    .flatMap(m => m.vertices.flatMap((v, i) => (i % 32 ? [] : [m.vertices.slice(i, i + 32)])))
    .map(p => { const y = p.map(v => v[1]); return Math.round((Math.min(...y) + Math.max(...y)) * 500) / 1000; }).sort((a, b) => a - b);
  assert.deepEqual(piers(), [-45, -35, -25, -15, -5, 5, 15, 25, 35, 45]);
  assert.deepEqual(piers({ ground: flatGround([-60, -60], [60, 0]) }), [-45, -35, -25, -15, -5]);
  assert.deepEqual(piers({ ground: flatGround([-60, 0], [60, 60]) }), [5, 15, 25, 35, 45]);
  const seen = [];
  assert.deepEqual(piers({ piers: { free: ([x, y], radius) => { seen.push([x, radius]); return Math.abs(y - 5) > 1; } } }), [-45, -35, -25, -15, -5, 6.5, 15, 25, 35, 45]);
  assert.ok(seen.every(([x, radius]) => Math.abs(x) < 1e-9 && radius > 2 && radius < 3));
  assert.deepEqual(piers({ piers: { map: [[1000, 63], [1120, -57]] } }), [-48, -38, -28, -18, -8, 2, 12, 22, 32, 42, 50.5], 'one more where the end leaves room');
  assert.deepEqual(piers({ piers: false }), []);
  assert.deepEqual(piers({ piers: { free: () => false } }), []);
  assert.deepEqual(piers({ height: (x, y, z) => z + 1.5 }), [], 'too low');
  assert.deepEqual(piers({ style: { ...bridges, pierSpacing: undefined } }), []);
});

test('two tiles of a ramp and a bridge meet at their border', () => {
  const { height, folds, joints, ramps, main, over } = viaduct();
  const parts = ground => [
    ...draw({ streets: [...ramps, main] }, { ground, joints, raised: { height, folds, style: bridges } }),
    ...new Streets({ streets: [over] }, style).bridge('b', { ground, joints, height, folds, style: bridges }),
  ];
  const sheet = (x, columns) => ({ columns, rows: 20, points: hills([x, 60], columns, 20).points });
  const border = meshes => new Set(meshes.filter(m => !/edge|wall|parapet|piers/.test(role(m))).flatMap(m => m.indices.map(i => m.vertices[i]).filter(v => v[0] === 0).map(v => role(m) + v.map(Math.fround).join())));
  const west = border(parts(sheet(-60, 12))), east = border(parts(sheet(0, 12)));
  assert.ok(west.size > 40);
  assert.deepEqual([...west].sort(), [...east].sort());
});

const railing = (meshes, where = () => true) => meshes.filter(m => /parapet$/.test(role(m))).flatMap(faces)
  .filter(([a, b, , d]) => b[2] - a[2] > 0.01 && where((a[0] + d[0]) / 2, (a[1] + d[1]) / 2)).reduce((n, [a, , , d]) => n + Math.hypot(d[0] - a[0], d[1] - a[1]), 0);
const rim = (made, widths) => made.outline({ ground: field }).flat().reduce((n, ring) => n + ring.reduce((m, p, i) => m + Math.hypot(p[0] - ring.at(i - 1)[0], p[1] - ring.at(i - 1)[1]), 0), 0) - widths.reduce((a, b) => a + b);

test('all edges of a raised junction have a parapet, and only its ends have none', () => {
  const up = (x, y, z) => z + 6;
  const kerb = 2 * style.kerbWidth;
  const arm = (key, x, y, width) => street(key, [[0, 0], [x, y]], { width });
  for (const [streets, ends] of [
    [[street('main', [[-40, 0], [0, 0], [40, 0]], { width: 6 }), arm('side', 0, 40, 12)], [6, 6, 12]],
    [[street('bend', [[-40, 0], [0, 0], [0, -40]])], [8, 8]],
    [[street('bend', [[-40, 0], [0, 0], [-20, 34]])], [8, 8]],
    [[arm('a', 40, 0, 12), arm('b', 0, 40, 12), arm('c', -40, 0, 6), arm('d', 0, -40, 6)], [12, 12, 6, 6]],
  ]) {
    const made = new Streets({ streets }, style);
    const expected = rim(made, ends.map(w => w + kerb));
    const bridge = railing(made.bridge('b', { ground: field, height: up, style: bridges }));
    const ramp = railing(made.meshes('b', { ground: field, raised: { height: up, style: bridges } }));
    assert.ok(Math.abs(bridge - expected) < 0.01 && Math.abs(ramp - expected) < 0.01, `${bridge} and ${ramp} are not ${expected}`);
  }
});

test('a ramp has its walls beside a street that stays on the ground', () => {
  const wall = list => all(list, 'retaining-wall').flatMap(faces).filter(([a, b, c, d]) => Math.max(b[2] - a[2], c[2] - d[2]) > 1).reduce((n, [a, , , d]) => n + Math.hypot(d[0] - a[0], d[1] - a[1]), 0);
  const height = (x, y, z) => z + 5 * Math.max(0, Math.min(1, -x / 20));
  const folds = [-20, 0].map(x => [[x, 0], [x, 1]]);
  for (const length of [30, 50]) {
    const line = draw({ streets: [street('ramp', [[-50, 0], [0, 0]]), street('on', [[0, 0], [length, 0]], { onGround: true })] }, { raised: { height, folds, style: bridges } });
    assert.ok(Math.abs(railing(line) - 2 * (50.9 - 3.2)) < 2 * 5 && Math.abs(wall(line) - 2 * 50.9 - 8.3) < 0.1, `${railing(line)} ${wall(line)}`);
  }
  for (const y of [7, 8, 8.31, 9]) {
    const meshes = draw({ streets: [street('up', [[-50, 0], [50, 0]]), street('low', [[-50, y], [50, y]], { onGround: true })] },
      { raised: { height: (x, v, z) => (v < 4.5 ? z + 5 : z), style: bridges } });
    assert.ok(Math.abs(railing(meshes) - 2 * 101.8) < 0.1, `${y}: ${railing(meshes)}`);
    assert.ok(Math.abs(wall(meshes) - 2 * (101.8 + 8.3)) < 0.1, `${y}: ${wall(meshes)}`);
  }
});

test('a raised street lies on one that crosses it on the ground, whatever their names', () => {
  for (const key of ['a', 'z']) {
    const meshes = draw({ streets: [street('m', [[-50, 0], [50, 0]]), street(key, [[0, -50], [0, 50]], { onGround: true })] },
      { raised: { height: (x, y, z) => (Math.abs(y) < 4.5 ? z + 4 : z), style: bridges } });
    assert.equal(roleAt(all(meshes, 'asphalt'), 0.1, 0.2), 'asphalt');
    near(zAt(all(meshes, 'asphalt'), 0.1, 0.2), 4.12);
    near(zAt(all(meshes, 'asphalt'), 0.1, 20), 0.12);
  }
});

test('a hump and a path over it are found however the line is cut', () => {
  const height = (x, y, z) => z + Math.max(0, Math.min(6, 18 - Math.abs(x + 25)));
  const folds = [-43, -37, -13, -7].map(x => [[x, 0], [x, 1]]);
  const both = [[[-50, 0], [50, 0]], [[-50, 0], [-25, 0], [50, 0]]].map(line => railing(draw({ streets: [street('s', line)] }, { raised: { height, folds, style: bridges } })));
  assert.ok(both.every(n => n >= 48) && Math.abs(both[0] - both[1]) < 0.1, both.join());
  for (const x of [-30, -50]) {
    const meshes = draw({ paths: [{ key: 'p', line: [[x, 0], [30, 0]], width: 3 }] }, { raised: { height, folds, style: bridges } });
    near(zAt(all(meshes, 'path'), -25.1, 0.2), 6.02);
  }
});

test('raised paths have parapets and a bridge of paths piers', () => {
  const up = (x, y, z) => z + 6;
  const city = { streets: [street('s', [[-40, 0], [0, 0], [40, 0]])], paths: [{ key: 'p', line: [[0, 0], [0, 40]], width: 3 }] };
  const made = new Streets(city, style);
  const arm = (x, y) => y > 4.2;
  for (const meshes of [made.bridge('b', { ground: field, height: up, style: bridges }), made.meshes('b', { ground: field, raised: { height: up, style: bridges } })]) {
    assert.ok(Math.abs(railing(meshes, arm) - 2 * (40 - 4.15)) < 0.1);
    assert.ok(Math.abs(railing(meshes) - 2 * (40 - 4.15) - 2 * 81.8 + 3) < 0.1, 'open where the path leaves the street');
  }
  const piers = made.bridge('b', { ground: field, height: up, style: bridges }).filter(m => role(m) === 'piers').flatMap(m => m.vertices);
  assert.ok(piers.some(v => v[1] > 30));
  const count = paths => new Streets({ streets: city.streets, paths }, style).bridge('b', { ground: field, height: up, style: bridges }).filter(m => role(m) === 'piers').flatMap(m => m.vertices).length;
  assert.equal(count([{ key: 'p', line: [[-40, 5.5], [40, 5.5]], width: 2.6 }]), count([]));
});

test('a path goes on without a step where one piece is raised and the next is not', () => {
  const height = (x, y, z) => z + Math.max(0, x) * 0.5;
  const line = [[-40, 10], [0.4, 10], [0.4, 40]];
  for (const turn of [line, [...line].reverse()]) {
    const meshes = draw({ paths: [{ key: 'p', line: turn, width: 2 }] }, { raised: { height, folds: [[[0, 0], [0, 1]]], style: bridges } });
    near(zAt(all(meshes, 'path'), 0.3, 10.1), 0.17);
    near(zAt(all(meshes, 'path'), 1.1, 30.1), 0.57);
  }
});

test('a path whose side lies on a ramp climbs with it', () => {
  const height = (x, y, z) => z + Math.max(0, x) * 5;
  const line = [[-0.5, -30], [-0.5, 0], [-0.5, 30]];
  const meshes = draw({ paths: [{ key: 'p', line, width: 2 }] }, { raised: { height, folds: [[[0, 0], [0, 1]]], style: bridges } });
  near(zAt(all(meshes, 'path'), 0.4, 0.1), 2.02);
  near(zAt(all(meshes, 'path'), -0.8, 0.1), 0.02);
  const next = draw({ paths: [{ key: 'p', line: [[-0.5, -30], [-0.5, 0], [-10, 0]], width: 2 }] }, { raised: { height, folds: [[[0, 0], [0, 1]]], style: bridges } });
  near(zAt(all(next, 'path'), 0.4, -15.1), 2.02);
  near(zAt(all(next, 'path'), -0.2, 0.1), 0.02);
  near(zAt(all(next, 'path'), 0.4, -1.1), 2.02);
});

test('piers of a bridge that runs askew stand under its middle on sloping ground', () => {
  const [c, s] = [Math.cos(2), Math.sin(2)];
  const place = u => [9 + u * c, -7 + u * s];
  const slope = (x, y) => 0.04 * x + 0.02 * y;
  const ground = { columns: 1, rows: 1, points: [[-60, 60], [60, 60], [-60, -60], [60, -60]].map(p => [...p, slope(...p)]) };
  const made = new Streets({ streets: [street('s', [place(-40), place(40)])] }, style);
  const deck = (x, y) => 8 + 0.03 * x;
  const [mesh] = made.bridge('b', { ground, height: deck, style: bridges }).filter(m => role(m) === 'piers');
  const piers = mesh.vertices.flatMap((_, i) => (i % 32 ? [] : [mesh.vertices.slice(i, i + 32)]));
  assert.ok(piers.length >= 6);
  for (const pier of piers) {
    const local = pier.map(([x, y]) => [(x - 9) * c + (y + 7) * s, (y + 7) * c - (x - 9) * s]);
    const middle = k => (Math.min(...local.map(p => p[k])) + Math.max(...local.map(p => p[k]))) / 2;
    const size = k => Math.max(...local.map(p => p[k])) - Math.min(...local.map(p => p[k]));
    near(middle(1), 0);
    near(size(0), 1.44);
    near(size(1), 4.8);
    const [x, y] = place(middle(0));
    assert.ok([5, 6.5, 3.5, 8, 2].some(v => Math.abs(Math.abs(y % 10) - v) < 1e-6));
    if (Math.abs(middle(0)) < 30) near(Math.abs(y % 10), 5);
    const foot = Math.min(...pier.map(v => v[2])), cap = pier.filter(v => v[2] > deck(...v) - 0.5);
    assert.ok(foot < slope(x, y) - 0.2 && foot > slope(x, y) - 0.4);
    for (const v of cap) near(v[2], deck(...v) + 0.12 - 0.6 + 0.05);
    assert.equal(cap.length, 8);
  }
  assert.ok(new Set(piers.map(p => Math.round(p[0][1]))).size === piers.length);
});

test('a bridge that is too low or too narrow has no piers, and forks share theirs', () => {
  const piers = (streets, height, use = bridges) => new Streets({ streets }, style).bridge('b', { ground: field, height: (x, y, z) => z + height, style: use })
    .filter(m => role(m) === 'piers').reduce((n, m) => n + m.vertices.length / 32, 0);
  assert.equal(piers([east()], 1.9), 0);
  assert.equal(piers([east()], 1.95), 10);
  assert.equal(piers([east({ width: 1.3 })], 6), 0);
  assert.equal(piers([east({ width: 1.4 })], 6), 10);
  assert.equal(piers([east(), street('w', [[-50, 2], [50, 2]])], 6), 10);
});

test('two streets that end side by side have no parapet or kerb across their ends', () => {
  const up = (x, y, z) => z + 6;
  for (const [y, sides] of [[8, {}], [8.15, {}], [8.3, {}], [9, {}], [12.3, { walks: { left: 2, right: 2 } }]]) {
    const made = new Streets({ streets: ['a', 'b'].map((key, i) => street(key, [[-20, i * y], [20, i * y]], { nodes: [key + 0, key + 1], ...sides })) }, style);
    const joints = ['a0', 'b0'];
    const across = list => list.flatMap(faces).filter(([a, , , d]) => Math.abs(a[0] + 20.9) < 0.01 && Math.abs(d[0] + 20.9) < 0.01).length;
    const bridge = made.bridge('b', { ground: field, height: up, style: bridges, joints });
    const ramp = made.meshes('b', { ground: field, joints, raised: { height: up, style: bridges } });
    for (const meshes of [bridge, ramp]) assert.equal(across(meshes.filter(m => /parapet$|street-edge$/.test(m.id))), 0, `${y}`);
    const open = made.bridge('b', { ground: field, height: up, style: bridges });
    assert.equal(across(all(open, 'parapet')), 0);
  }
});

test('a cycle lane goes on over a joint in both surfaces', () => {
  const lane = (line, nodes) => new Streets({ streets: [street('s', line, { nodes, bikes: { left: 1.5, right: 1.5 } })] }, style);
  const height = (x, y, z) => z + 6, joints = ['j'];
  const bridge = lane([[-30, 0], [0, 0]], [null, 'j']).bridge('b', { ground: field, joints, height, style: bridges });
  const ramp = lane([[0, 0], [30, 0]], ['j', null]).meshes('r', { ground: field, joints, raised: { height, style: bridges } });
  for (const x of [-0.7, 0.7]) for (const y of [-3.3, 0.1, 3.3])
    assert.equal(roleAt(bridge.filter(m => role(m) !== 'soffit'), x, y), roleAt(ramp, x, y));
  assert.equal(roleAt(ramp, 0.7, 3.3), 'bike-lane');
});

test('the application can leave parapets away for each metre', () => {
  const up = (x, y, z) => z + 6;
  const made = new Streets({ streets: [east()] }, style);
  const parapet = ([x, y]) => !(x > 30 && y > 0);
  for (const meshes of [made.bridge('b', { ground: field, height: up, style: bridges, parapet }), made.meshes('b', { ground: field, raised: { height: up, style: bridges, parapet } })]) {
    near(Math.round(railing(meshes, (x, y) => y < 0) * 1e3), 101800);
    near(Math.round(railing(meshes, (x, y) => y > 0) * 1e3), 80900);
  }
});

test('parapets follow the ground and stand on the lower edge of a narrow street', () => {
  const ground = hills([-60, 60], 12, 12);
  const meshes = draw({ streets: [east()] }, { ground, raised: { height: (x, y, z) => z + 5, style: bridges } });
  const kerb = new Set(all(meshes, 'street-edge').flatMap(m => m.vertices).map(v => v.map(n => Math.round(n * 1e4)).join()));
  const feet = all(meshes, 'approach-parapet').flatMap(faces).flatMap(([a, , , d]) => [a, d]);
  const on = feet.filter(v => kerb.has(v.map(n => Math.round(n * 1e4)).join()));
  assert.ok(on.length > feet.length / 2 && feet.length > 40);
  const mixed = new Streets({ streets: [street('wide', [[-50, 0], [0, 0]]), street('thin', [[0, 0], [50, 0]], { width: 3.5 })] }, style)
    .bridge('b', { ground: field, height: (x, y, z) => z + 6, style: bridges });
  for (const [a] of all(mixed, 'parapet').flatMap(faces)) near(a[2], a[0] < -0.1 ? 6.24 : a[0] > 10 ? 6.12 : a[2]);
});

test('bad heights, folds and piers fail by name', () => {
  const raised = { height: (x, y, z) => z, style: bridges };
  const ramp = more => () => draw({ streets: [east()] }, { raised: { ...raised, ...more } });
  const bridge = more => () => new Streets({ streets: [east()] }, style).bridge('b', { ground: field, ...raised, ...more });
  for (const [f, message] of [
    [ramp({ height: 5 }), 'raised.height must be a function'],
    [ramp({ folds: [[[0, 0], [0, 0]]] }), 'raised.folds[0] must be two different places'],
    [ramp({ style: { ...bridges, slab: undefined } }), 'raised.style.slab must be text'],
    [ramp({ fold: [] }), 'unknown option raised.fold'],
    [bridge({ height: undefined }), 'height must be a function'],
    [bridge({ parapet: true }), 'parapet must be a function'],
    [bridge({ style: { ...bridges, thickness: 0 } }), 'style.thickness must be a positive number'],
    [bridge({ style: { ...bridges, pierSpacing: 1 } }), 'style.pierSpacing must be a number from 2'],
    [bridge({ detail: 'far' }), 'unknown option detail'],
    [bridge({ joints: 'a' }), 'joints must be a list of names'],
    [bridge({ piers: true }), 'piers must be an object or false'],
    [bridge({ piers: { map: [[0, 0], [1, 1]] } }), 'piers.map must be the north-western and the south-eastern corner of the ground'],
  ]) assert.throws(f, { name: 'TypeError', message: 'Streets: ' + message });
  assert.throws(bridge({ height: () => NaN }), /height gives no finite number at/);
  assert.throws(bridge({ limit: 100 }), GeometryLimitError);
  assert.throws(() => new Streets({ streets: [street('long', [[-1e6, 0], [1e6, 0]])] }, style).bridge('b', { ground: field, ...raised }), { name: 'RangeError', message: 'Street "long": too many places for piers' });
});

test('stop bars and yield rows sit inside approaching lanes outside junctions', () => {
  const s = { ...cross({ lanes: { forward: 1, backward: 1 } }), crossings: [{ at: [25, 0], stop: true }] };
  const meshes = draw(s);
  const stops = all(meshes, 'stop');
  assert.ok(stops.length > 0, 'crossing stop bars drawn');
  assert.equal(roleAt(meshes, 22.1, -2), 'stop');
  assert.equal(roleAt(meshes, 22.1, 2), 'asphalt', 'opposite lane has no stop bar at entry side');

  const minor = street('side', [[0, -30], [0, 0]], { lanes: { forward: 1, backward: 1 }, yield: { end: true } });
  const major = east();
  const yMeshes = draw({ streets: [major, minor] });
  assert.ok(all(yMeshes, 'yield').length > 0, 'yield triangles drawn');
  assert.ok(extent(all(yMeshes, 'yield'), 1)[1] < -4, 'yield stays clear of major road');

  const stopped = draw({ streets: [street('main', [[-30, 0], [30, 0]], { lanes: { forward: 1, backward: 1 }, stop: { start: true, end: true } })] });
  assert.ok(all(stopped, 'stop').length > 0, 'explicit end stop bars drawn');
});

test('unsafe manhole and drain station indices fail before enumeration', () => {
  const x = 1e18;
  const streets = [street('s', [[x, 0], [x + 1024, 0]], { width: 3e18 })];
  for (const kind of ['manhole', 'drain'])
    assert.throws(() => draw({ streets }, {}, { ...style, [kind]: 'iron' }), { message: 'Street "s": too many markings' });
});

test('parking ticks keep their positions across a tile border', () => {
  const streets = [street('s', [[0, 0], [200, 0]], { parking: { right: 'parallel' } })];
  const ticks = (west, east) => all(draw({ streets }, { ground: flatGround([west, -10], [east, 10]) }), 'parking');
  const whole = ticks(0, 200);
  const tiled = [...ticks(0, 100), ...ticks(100, 200)];
  for (let i = 0; i < 37; i++) {
    const x = 0.81 + i * 5.5;
    assert.equal(roleAt(whole, x, -2.37), 'parking');
    assert.equal(roleAt(tiled, x, -2.37), 'parking');
  }
});

test('parking bays, traffic calming and manholes stay clear of crossings and junctions', () => {
  const city = {
    streets: [
      street('east', [[-70, 0], [70, 0]], {
        parking: { left: 'diagonal', right: 'parallel' },
        lanes: { forward: 1, backward: 1 },
      }),
    ],
    crossings: [{ at: [0, 0] }],
    calming: [
      { key: 'h', at: [-25, 0], kind: 'hump' },
      { key: 't', at: [25, 0], kind: 'table' },
    ],
  };
  const detailStyle = { ...style, manhole: 'iron', drain: 'grate', calming: 'cobble' };
  const meshes = draw(city, {}, detailStyle);
  const roles = new Set(meshes.map(role));
  assert.ok(roles.has('parking'), 'parking ticks present');
  assert.ok(roles.has('calming') && roles.has('calming-mark'), 'calming humps/tables and markings present');
  assert.ok(roles.has('manhole') && roles.has('drain'), 'manholes and kerb drains present');
  assert.equal(roleAt(meshes, 0, 0.5), 'crossing', 'crossing dominates center');
  assert.equal(roleAt(meshes, -25, 2), 'calming', 'speed hump drawn cleanly');
  const farMeshes = draw(city, { detail: 'far' }, detailStyle);
  assert.ok(!farMeshes.some(m => role(m) === 'manhole' || role(m) === 'drain'), 'far detail omits manholes and drains');
});

test('roundabouts build raised kerbs, aprons and central islands', () => {
  const ring = Array.from({ length: 12 }, (_, i) => {
    const a = (i / 12) * Math.PI * 2;
    return [Math.cos(a) * 10, Math.sin(a) * 10];
  });
  const detailStyle = { ...style, island: 'park', apron: 'cobble' };
  const meshes = draw({ streets: [east()], roundabouts: [{ key: 'rb', island: ring, apron: 2 }] }, {}, detailStyle);
  const apron = meshes.filter(m => role(m) === 'roundabout-apron');
  const center = meshes.filter(m => role(m) === 'roundabout-island');
  assert.ok(apron.length > 0 && center.length > 0);
  near(zAt(center, 0.1, 0.1), 0.12 + style.kerbHeight);
  near(zAt(apron, 8.9, 0.1), 0.12 + style.kerbHeight);
  const hollow = draw({ streets: [east()], roundabouts: [{ key: 'rb', island: ring, fill: false }] }, {}, detailStyle);
  assert.equal(hollow.filter(m => role(m) === 'roundabout-island').length, 0);
});

test('a long flight of steps rejects an unsafe handrail post count', () => {
  const grid = new Ground(field, { left: Infinity, where: 'Streets' });
  const strips = [{ path: 'steps', a: [-5e17, 0], ux: 1, uy: 0, length: 1e18, left: 1, right: 1 }];
  assert.throws(() => addStepHandrails(new Map(), strips, grid, style, 'st'), GeometryLimitError);
});

test('handrails follow terrain that climbs to the north', () => {
  const ground = flatGround([-10, 0], [10, 10]);
  for (const point of ground.points) point[2] = point[1];
  const paths = [{ key: 'st', line: [[0, 2], [0, 8]], width: 2, kind: 'steps', handrail: 'left' }];
  const [low, high] = extent(all(draw({ paths }, { ground }), 'handrail'), 2);
  near(low, 2.02);
  near(high, 8.96);
});

test('the outside of a bend in raised steps stays on the raised surface', () => {
  const paths = [{ key: 'st', line: [[-10, 0], [0, 0], [0, 10]], width: 2, kind: 'steps', handrail: false }];
  const meshes = draw({ paths }, { raised: { height: () => 4, style: bridges } });
  near(zAt(all(meshes, 'steps'), 0.2, -0.3), 4.02);
});

test('steps draw treads and handrails, and tunnel portals extrude headwalls and wings', () => {
  const detailStyle = { ...style, handrail: 'steel', portal: 'concrete', tunnel: 'dark' };
  const meshes = draw({
    streets: [east()],
    paths: [{ key: 'st', line: [[0, 10], [0, 22]], width: 2.4, kind: 'steps', handrail: 'both', tread: 0.4 }],
    tunnels: [{ key: 'tun', at: [-20, 0], direction: [1, 0], width: 6, height: 4.5 }],
  }, {}, detailStyle);
  const roles = new Set(meshes.map(role));
  assert.ok(roles.has('steps') && roles.has('tread') && roles.has('handrail'), 'steps treads and handrails drawn');
  assert.ok(roles.has('tunnel-portal') && roles.has('tunnel-mouth'), 'tunnel portal meshes drawn');
  assert.equal(roleAt(meshes, 0.1, 16.2), 'tread');
  assert.equal(roleAt(meshes, 0.1, 16.0), 'steps');
});

test('bad street detail inputs fail validation cleanly', () => {
  const bad = (city, msg) => assert.throws(() => new Streets(city, style), { name: 'TypeError', message: msg });
  bad({ streets: [east({ parking: { left: 'angled' } })] }, 'Street "east": parking.left must be one of parallel, diagonal, perpendicular');
  bad({ streets: [east({ yield: { end: 'yes' } })] }, 'Street "east": yield.end must be true or false');
  bad({ roundabouts: [{ island: [[0, 0], [1, 0]] }] }, 'City roundabouts[0]: island must have three or more places');
  bad({ calming: [{ at: [0, 0], kind: 'bump' }] }, 'City calming[0]: kind must be one of hump, table, cushion, rumble');
  bad({ tunnels: [{ at: [0, 0], direction: [0, 0], width: 4 }] }, 'City tunnels[0]: direction must be a non-zero vector');
});
