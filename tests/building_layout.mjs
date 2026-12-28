import test from 'node:test';
import assert from 'node:assert/strict';
import { sdk as engine } from './support/wasm.mjs';
import { mapBuildingEvidence as map } from '../osm/index.js';
import { Buildings, GeometryLimitError } from '../city/index.js';
import { fitBays } from '../city/panels.js';
import { author } from '../examples/buildings/author.js';
import { catalogueCity, specimen, rectangle } from '../examples/buildings/catalogue.js';
import * as pl from '../buildings-pl/index.js';
import harbour from '../fixtures/harbour.json' with { type: 'json' };

const program = await engine.readBuildingProgram(pl.manifest(), [pl.source()]);
const site = engine.buildingSite(catalogueCity(map, 300), { release: 'layout', frame: 'fixed' });
const compiled = await engine.compileBuildings(site, program, 20261220);
const plan = i => structuredClone(engine.buildingEntries(site, compiled, { originCm: site.buildings[i].outline.outer[0] })[i]);
const build = (b, opts, profile) => new Buildings({ buildings: [b] }, undefined, { profile }).meshes('tile', opts);
const find = (meshes, role) => meshes.find(m => m.id.endsWith('/' + role));
const grids = meshes => meshes.filter(m => m.id.endsWith('/window-grid'));
const near = (a, b) => assert(Math.abs(a - b) < 1e-5, a + ' expected ' + b);

function* panels(meshes) {
  for (const mesh of grids(meshes)) {
    assert.match(mesh.id, /\/~grid1-[0-9a-f]{8}\/window-grid$/);
    assert.equal(mesh.vertices.length, mesh.indices.length);
    assert.equal(mesh.creases.length, mesh.indices.length);
    for (let i = 0; i < mesh.vertices.length; i += 6) {
      assert.deepEqual(mesh.indices.slice(i, i + 6), [0, 1, 2, 0, 2, 3].map(n => n + i));
      const [a, b, c, e, pane, next] = mesh.vertices.slice(i, i + 6);
      const delta = p => [Math.hypot(p[0] - a[0], p[1] - a[1]), p[2] - a[2]];
      const size = delta(c), first = delta(pane), step = delta(next);
      const [cols, rows] = size.map((d, k) => {
        assert(first[k] > 0 && step[k] + 1e-8 >= first[k]);
        const n = Math.round((d - first[k]) / step[k]) + 1;
        assert(n > 0 && n <= 16);
        near(first[k] + (n - 1) * step[k], d);
        return n;
      });
      near(a[2], b[2]);
      near(c[2], e[2]);
      yield { a, b, c, e, pane, next, cols, rows, first, step, material: mesh.material };
    }
  }
}

test('per-plan ageing reaches only the masonry and roof batches without changing their geometry', () => {
  const originCm = site.buildings[0].outline.outer[0];
  const ageing = p => p.key === compiled.plans[0].key ? 0.75 : 0;
  const [aged, plain] = engine.buildingEntries(site, compiled, { originCm, ageing });
  assert.equal(aged.ageing, 0.75);
  assert(!('ageing' in plain));
  assert.deepEqual(engine.buildingEntries(site, compiled, { originCm, ageing: () => 0 })[0], plan(0));
  const release = engine.buildingRelease(site, compiled, { originCm, ageing });
  assert.equal(release.items[0].entry.ageing, 0.75);
  for (const detail of ['near', 'middle', 'far']) {
    const meshes = build(aged, { detail });
    assert.equal(find(meshes, 'roof').ageing, 0.75);
    assert.equal(find(meshes, 'walls').ageing, 0.75);
    assert(grids(meshes).every(m => m.ageing === 0.75));
    for (const m of meshes) if (!/\/(walls|roof|eaves|window-grid)$/.test(m.id)) assert(!('ageing' in m));
    assert.deepEqual(meshes.map(({ ageing, ...m }) => m), build(plan(0), { detail }));
  }
  assert.throws(() => engine.buildingEntries(site, compiled, { ageing: 1 }), /ageing function/);
  for (const bad of [null, '1', NaN, -0.01, 1.1]) {
    assert.throws(() => engine.buildingEntries(site, compiled, { ageing: () => bad }), /Invalid ageing/);
    assert.throws(() => build({ ...aged, ageing: bad }), /ageing/);
  }
});

test('all families have bounded panels, exact accounting and stable material batches', () => {
  for (const b of engine.buildingEntries(site, compiled)) {
    const meshes = build(b);
    const middle = build(b, { detail: 'middle' });
    const far = build(b, { detail: 'far' });
    assert.equal(new Set(meshes.map(m => m.id)).size, meshes.length);
    assert.equal(find(meshes, 'walls').material, find(far, 'walls').material);
    assert.deepEqual(find(meshes, 'roof'), find(far, 'roof'));
    const upper = grids(middle);
    assert.equal(grids(meshes).length, upper.length);
    for (const [j, { vertices, ...grid }] of grids(meshes).entries()) {
      const { vertices: shifted, ...other } = upper[j];
      assert.deepEqual(grid, other);
      assert.equal(vertices.length, shifted.length);
      for (const [k, [x, y, z]] of vertices.entries()) {
        near(Math.hypot(x - shifted[k][0], y - shifted[k][1]), 0.045);
        near(z, shifted[k][2]);
      }
    }
    for (const p of panels(meshes)) {
      assert(p.a[2] >= b.base + b.minHeight);
      assert(p.c[2] < b.base + (b.wallHeight ?? b.height - b.roof.height));
    }
    const corners = meshes.reduce((s, m) => s + m.indices.length, 0);
    assert.throws(() => build(b, { limit: corners - 1 }), GeometryLimitError);
    assert.deepEqual(build(b, { limit: corners }), meshes);
    assert.equal(meshes.some(m => !m.indices.length || !m.vertices.flat().every(Number.isFinite)), false);
    assert(engine.packTile({ id: 'check', meshes, instances: [] }).byteLength > 0);
  }
});

test('only a complete geometry selection replaces reusable detail, and a shell releases its old meshes', () => {
  const city = new Buildings({ buildings: [plan(4), plan(0)] });
  const request = (detail, limit, reduction) => city.geometry('cache', { detail, limit, reduction, reuse: true });
  const first = request('middle');
  const other = request('near');
  assert.throws(() => request('middle', first.corners - 1), GeometryLimitError);
  assert.strictEqual(request('near').meshes[0], other.meshes[0]);
  request('far', undefined, 10);
  const after = request('near');
  assert.notStrictEqual(after.meshes[0], other.meshes[0]);
  assert.deepEqual(after, other);
});

test('a reusable selection always charges its corners, even after an unlimited request', () => {
  for (const initial of [Infinity, Number.MAX_VALUE]) {
    const city = new Buildings({ buildings: [plan(0)] });
    const request = limit => city.geometry('cache', { limit, reuse: true });
    const first = request(initial);
    const count = first.meshes.reduce((sum, mesh) => sum + mesh.indices.length, 0);
    assert(count > 0);
    assert.equal(first.corners, count);
    assert.throws(() => request(0), GeometryLimitError);
    assert.throws(() => request(count - 1), GeometryLimitError);
    assert.equal(request(count).corners, count);
  }
});

test('facades false retains the same planned panels as far detail', () => {
  const b = plan(4);
  const far = build(b, { detail: 'far' });
  assert(grids(far).length > 0);
  assert.deepEqual(build(b, { facades: false }), far);
});

test('a read-only map can select a planned building and its detail', () => {
  const b = plan(0), city = new Buildings({ buildings: [b, plan(4)] });
  const entries = new Map([[String(b.key), { detail: 'far' }]]);
  const members = { get: key => entries.get(key), [Symbol.iterator]: () => entries.entries() };
  assert.deepEqual(city.geometry('tile', { members }), city.geometry('tile', { only: b.key, detail: 'far' }));
  assert.throws(() => city.geometry('tile', { members: [] }), /Expected one building selection/);
});

test('commercial glazing stays at ground level, and mapped mansards keep upper arched grids', () => {
  const b = plan(0);
  const meshes = build(b);
  const windows = [...panels(meshes)];
  const shop = windows.filter(p => p.material.startsWith('bp.shop/'));
  const arch = windows.filter(p => p.material.startsWith('bp.arch/'));
  const above = b.layout.storeyHeights[0] + b.layout.plinth;
  assert.equal(b.roof.break.run, 0.2);
  assert(shop.length && arch.length);
  assert(shop.every(p => p.rows === 1 && p.c[2] < above && p.a[1] < 0));
  assert(arch.every(p => p.a[2] > above));
  assert.deepEqual(arch.map(p => [p.cols, p.rows]), [[2, 3], [1, 1], [2, 3], [1, 1], [1, 1]]);
  assert.equal(find(meshes, 'roof').material, b.layout.roofMaterial);
  assert(find(meshes, 'canopies') && find(meshes, 'mullions'));
  const garage = build(plan(18));
  assert(find(garage, 'doors').indices.length >= 6 * 6);
  assert(!find(garage, 'window-grid'));
});

test('balcony doors meet the slab, retaining the window sill on floors without a balcony', () => {
  const b = plan(0);
  for (const detail of ['near', 'middle']) {
    const meshes = build(b, { detail });
    const panes = [...panels(meshes)].filter(p => p.material.startsWith('bp.arch/') && p.cols === 1);
    const slabs = find(meshes, 'slabs').vertices.filter(v => v[1] < -0.5);
    let floor = b.layout.plinth;
    for (const [i, p] of panes.entries()) {
      floor += b.layout.storeyHeights[i];
      near(p.c[2], floor + 2.82);
      if (i === 1) {
        near(p.a[2], floor + 0.74);
        assert(!slabs.some(v => v[2] >= floor && v[2] < p.a[2]));
      } else {
        near(p.a[2], floor + 0.15);
        assert(slabs.some(v => Math.abs(p.a[2] - v[2] - 0.02) < 1e-5));
      }
    }
    assert.equal(panes.length, 3);
  }
});

test('a shared floor datum leaves the street entrances supported at their individual terrain elevations', () => {
  const originCm = site.buildings[4].outline.outer[0];
  const ground = x => Math.min(0, Math.max(-0.88, 0.016 * x - 0.88));
  const b = engine.buildingEntries(site, compiled, { originCm, ground })[4];
  const elevations = b.layout.faces[0].grade;
  assert(elevations.length > 3 && elevations[0] < elevations.at(-1));
  const meshes = build(b), stair = [...panels(meshes)].filter(p => p.material.startsWith('bp.stair/'));
  const doors = stair.filter(p => p.rows === 1);
  assert(doors.length >= 2 && doors[0].a[2] < doors.at(-1).a[2]);
  const steps = find(meshes, 'steps').vertices;
  for (const { a, b: right } of doors) {
    const z = a[2] - ground(right[0]);
    assert(z >= 0.024 && z < 0.07);
    assert(steps.some(p => p[0] === a[0] && p[2] === a[2]));
    assert(steps.some(p => p[0] === a[0] && p[2] === b.foot));
  }
  assert.deepEqual(find(meshes, 'roof'), find(build(plan(4)), 'roof'));
  assert.throws(() => engine.buildingEntries(site, compiled, { ground: () => NaN }), /ground sample/);
  b.layout.faces[0].grade = [0];
  assert.throws(() => build(b), /grade/);
});

test('a panel staircase, its canopy and vertical joints stay on the ground-floor section axes', () => {
  const b = plan(4);
  const meshes = build(b), stair = [...panels(meshes)].filter(p => p.material.startsWith('bp.stair/'));
  const first = stair.filter(p => p.rows === 1), upper = stair.filter(p => p.rows > 1);
  assert(first.length >= 2 && upper.length === first.length);
  const canopy = find(meshes, 'canopies').vertices;
  const joints = find(meshes, 'seams').vertices.filter(p => p[1] < 0);
  const band = b.layout.faces[0].bands[1], bays = fitBays(band, b.outer[1][0], b.levels);
  for (const [i, p] of first.entries()) {
    const x = (p.a[0] + p.b[0]) / 2;
    near(x, (upper[i].a[0] + upper[i].b[0]) / 2);
    const { left, right } = bays.find(bay => Math.abs(bay.u - x) < 0.001);
    for (const edge of [left, right]) assert(joints.some(([x]) => Math.abs(x - edge) <= 0.051));
    const points = canopy.slice(24 * i, 24 * i + 24).map(p => p[0]);
    near(x, (Math.min(...points) + Math.max(...points)) / 2);
  }
  let floor = b.layout.plinth;
  for (const h of b.layout.storeyHeights.slice(0, -1)) {
    floor += h;
    assert(joints.some(([, , z]) => Math.abs(z - floor) < 0.04));
  }
  assert(!find(build(b, { detail: 'middle' }), 'seams'));
});

function onWall(mesh, x, z, y = 0) {
  for (let i = 0; i < mesh.vertices.length; i += 4) {
    const [a, b, c] = mesh.vertices.slice(i, i + 3);
    if (a[1] === y && b[1] === y && x > a[0] && x < b[0] && z > a[2] && z < c[2]) return true;
  }
  return false;
}

test('facade layers stay ordered within the picking allowance at each distance', () => {
  for (const [i, detail] of ['near', 'middle', 'far'].entries()) {
    const b = plan(4);
    const meshes = build(b, { detail });
    const depth = role => -find(meshes, role).vertices[0][1];
    const stairs = [...panels(meshes)].filter(p => p.material.startsWith('bp.stair/'));
    const glass = -stairs.find(p => p.rows > 1).a[1];
    near(glass - depth('accents'), 0.021 * (i + 1));
    assert(glass < 0.15);
    if (detail === 'far') {
      assert(depth('accents') < depth('recesses') && depth('recesses') < glass);
      assert(!find(meshes, 'mullions'));
      continue;
    }
    const entrance = b.layout.faces[0].bands[0].pattern.find(b => b.role === 'entrance');
    const pane = -stairs.find(p => p.rows === 1).a[1];
    assert(depth('mullions') > pane && depth('mullions') < 0.15);
    delete entrance.opening.grid;
    entrance.opening.glass = 'bp.iron';
    const single = build(b, { detail });
    const front = -find(single, 'windows').vertices[0][1];
    for (const [, y] of find(single, 'mullions').vertices.slice(0, i ? 4 : 8))
      assert(-y > front && -y < 0.15);
  }
});

test('a true loggia cuts the front wall and puts the glass on the rear surface at both distances', () => {
  const b = plan(4);
  for (const detail of ['near', 'middle']) {
    const meshes = build(b, { detail });
    const exterior = find(meshes, 'walls');
    const [a, c, e] = find(meshes, 'recesses').vertices;
    near(a[1], 1.15);
    const x = (a[0] + c[0]) / 2, z = (a[2] + e[2]) / 2;
    assert(!onWall(exterior, x, z));
    assert(onWall(exterior, x, a[2] - 0.1));
    for (const name of ['soffits', 'returns', 'balconies', 'slabs']) assert(find(meshes, name));
    const distance = detail === 'near' ? 0.045 : 0.09;
    assert([...panels(meshes)].some(p => Math.abs(a[1] - p.a[1] - distance) < 1e-5 && p.a[0] < x && p.b[0] > x));
  }
});

test('a painted floor and an accent bay leave the loggia open, even across a stack of floors', () => {
  const b = plan(4);
  for (const band of b.layout.faces[0].bands) {
    band.material = 'bp.concrete';
    for (const bay of band.pattern) if (bay.role === 'recess') bay.wallRole = 'bp.iron';
  }
  for (const detail of ['near', 'middle']) {
    const meshes = build(b, { detail });
    const [a, c, e] = find(meshes, 'recesses').vertices;
    const x = (a[0] + c[0]) / 2, z = (a[2] + e[2]) / 2;
    for (const [role, depth] of [['bands', -0.015], ['accents', -0.024]]) {
      const y = detail === 'near' ? depth : depth * 2;
      const mesh = meshes.find(m => m.id.endsWith('/' + role) && m.vertices.some(p => p[1] === y));
      assert(mesh);
      assert(!onWall(mesh, x, z, y));
      assert(onWall(mesh, x, a[2] - 0.015, y));
    }
  }
});

test('a long wall never repeats a section more than 128 times or stretches bays to fill an oversized gap', () => {
  const band = plan(3).layout.faces[0].bands[0];
  const bays = fitBays(band, 100000, 6);
  assert.equal(new Set(bays.map(b => b.section)).size, 128);
  assert(bays.every(({ bay, width }) => width >= 0.82 * bay.width && width <= 1.18 * bay.width));
  assert(bays.at(-1).right < 100000 - band.margin);
});

test('service doors have lintels and storefront supports stop at the underside of each canopy', () => {
  const b = plan(19);
  const near = build(b), front = find(near, 'canopies'), posts = find(near, 'columns');
  assert(posts && front);
  assert.equal(posts.vertices.length / 16, 2 * front.vertices.length / 24);
  assert.equal(Math.max(...posts.vertices.map(v => v[2])), Math.min(...front.vertices.map(v => v[2])));
  assert.equal(Math.min(...posts.vertices.map(v => v[2])), b.base);
  assert(!find(build(b, { detail: 'middle' }), 'columns'));
  assert(find(build(plan(18)), 'lintels'));
});

test('a passage between two low neighbours receives a real entrance beneath its stair windows', () => {
  const b = plan(3);
  const face = b.layout.faces[0];
  const ceiling = b.layout.plinth + b.layout.storeyHeights[0];
  const stairs = meshes => [...panels(meshes)].filter(p => p.material.startsWith('bp.stair/') && p.a[1] < 0);
  const original = stairs(build(b)).filter(p => p.rows === 1);
  assert(original.length > 1 && original.every(p => p.b[0] < 25 || p.a[0] > 31));
  face.obstructions = [[31, 56], [0, 25]].map((interval, i) =>
    ({ interval, key: 'shop' + i, bottom: 0, top: ceiling - 0.01 }));
  for (const detail of ['near', 'middle']) {
    const meshes = build(b, { detail });
    const windows = stairs(meshes), doors = windows.filter(p => p.rows === 1);
    assert.equal(doors.length, 1);
    const [door] = doors, x = (door.a[0] + door.b[0]) / 2;
    assert(door.a[0] > 25 && door.b[0] < 31);
    assert(windows.some(p => p.rows > 1 && Math.abs((p.a[0] + p.b[0]) / 2 - x) < 1e-5));
    assert(windows.some(p => p.rows > 1 && p.b[0] < 25));
    for (const p of windows) assert(p.a[0] >= 0 && p.b[0] <= 56);
    if (detail === 'near') {
      const porch = find(meshes, 'canopies');
      assert(porch.vertices.every(([u]) => u >= 25 && u <= 31));
    }
  }
});

test('a short neighbour masks only the covered intervals and levels of a long wall', async () => {
  const a = specimen(map, 21, 0, 0, 'school');
  const c = { key: 'front', outer: rectangle(3, -7, 23, 7), height: 3.2, roof: { shape: 'flat' } };
  const measure = engine.buildingSite({ buildings: [a, c], streets: [{ line: [[-200, -9], [200, -9]] }] },
    { release: 'partial', frame: 'fixed' });
  const result = await engine.compileBuildings(measure, program);
  const school = engine.buildingEntries(measure, result).find(b => b.key === 'school');
  const windows = [...panels(build(school))].filter(p => p.a[1] < 0);
  const ground = windows.filter(p => p.a[2] < 3.2);
  assert(ground.length && ground.every(p => p.b[0] <= 3 || p.a[0] >= 26));
  assert(windows.some(p => p.a[0] >= 3 && p.b[0] < 26 && p.a[2] > 3.2));
  assert.deepEqual(school.layout.faces[0].obstructions[0].interval, [3, 26]);
});

test('panels split at both four-bit limits, with stable batches after a geographic rebase', () => {
  const b = structuredClone(plan(27));
  b.outer = rectangle(0, 0, 121, 10);
  b.levels = 41;
  b.layout.maxRows = 41;
  b.layout.storeyHeights = Array(41).fill(3.2);
  b.wallHeight = 41 * 3.2 + b.layout.plinth;
  const fields = [...panels(build(b))];
  assert(fields.some(p => p.cols === 16 && p.rows === 16));
  const shifted = engine.buildingEntries(site, compiled, { originCm: [16500, 12712] });
  const local = engine.buildingEntries(site, compiled);
  const marker = entry => grids(build(entry)).map(m => [m.id, m.material, m.indices]);
  assert.deepEqual(marker(local[4]), marker(shifted[4]));
  assert.throws(() => engine.buildingEntries({ ...site, release: 'wrong' }, compiled), /same revision/);
});

test('independent harbour plans preserve raised clearance, real soffits, contact edges, holes and light colours', async () => {
  const { manifest, source } = await author(engine, harbour);
  const program = await engine.readBuildingProgram(manifest, [source]);
  const coordinates = engine.buildingSite(harbour.city, { release: 'r1', frame: 'local' });
  const entries = engine.buildingEntries(coordinates, await engine.compileBuildings(coordinates, program, 7));
  const [court, shed, raised] = entries;
  const meshes = build(raised);
  assert(find(meshes, 'soffit').vertices.every(p => p[2] === raised.base + 3));
  assert(find(meshes, 'walls').creases.every(c => c[0] > 0));
  assert(find(build(court), 'walls').creases.some(c => c[0] <= 0));
  assert.equal(court.layout.faces.filter(f => f.role === 'court').length, 4);
  const light = (buildings, materials) => new Buildings({ buildings }).light([-10, -10, 50, 50], { materials });
  assert.deepEqual(light(entries, program.materials), light([raised, shed, court], program.materials));
  assert.notDeepEqual(light(entries, program.materials).walls, light(entries, {}).walls);
  program.dispose();
});

test('edge, corner and section attachments dispatch in a second independently authored programme', async () => {
  const data = structuredClone(harbour);
  const { shed, courtyard } = data.program.templates;
  const operation = (op, anchor, sizeCm, randomKey, offsetCm) => ({
    ...shed.attachments[0], id: op, op, anchor, sizeCm, randomKey, offsetCm, faces: ['street'],
  });
  shed.attachments.push(operation('column', 'section', [14, 14, 450], 8, [0, 110, 0]),
    operation('box', 'corner', [37, 17, 15], 9, [0, 0, -42]),
    operation('parapet', 'edge', [100, 19, 28], 10, [0, 0, 0]));
  courtyard.attachments.push(operation('soffit', 'edge', [100, 30, 18], 11, [0, 0, 0]));
  const a = await author(engine, data);
  const p = await engine.readBuildingProgram(a.manifest, [a.source]);
  const coordinates = engine.buildingSite(data.city, { release: 'r1', frame: 'local' });
  const [, store, raised] = engine.buildingEntries(coordinates, await engine.compileBuildings(coordinates, p, 7));
  const meshes = build(store);
  for (const role of ['columns', 'fixtures', 'parapets']) assert(find(meshes, role), role);
  const ends = build(raised).filter(m => m.id.endsWith('/soffits') && m.vertices.some(v => v[1] < 0));
  assert(ends.length && ends.every(m => m.vertices.every(v => v[2] >= raised.base + 3)));
  p.dispose();
});

test('malformed public layouts fail by name before geometry generation', () => {
  for (const [edit, reason] of [
    [l => l.storeyHeights[0] += 1, /storeys/],
    [l => l.faces[0].role = 'other', /role/],
    [l => l.faces[0].coveredIntervals.push([2, 99]), /interval/],
    [l => l.faces[0].bands[0].pattern[0].opening.width = 100, /opening/],
    [l => l.faces.push(l.faces[0]), /duplicate/],
    [l => l.attachments[0].every = 0, /every/],
    [l => l.attachments[0].anchor = 'floor', /anchor|bay attachment/],
    [l => l.faces[0].bands[0].pattern[0].attachment = 'ghost', /bay attachment/],
    [l => l.undocumented = true, /unknown field/],
  ]) {
    const b = structuredClone(plan(7));
    edit(b.layout);
    assert.throws(() => build(b), reason);
  }
});
