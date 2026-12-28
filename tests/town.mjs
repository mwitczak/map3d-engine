import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cross, triangles } from './support/triangles.mjs';
import { ways } from '../examples/sea/map.js';
import '../scripts/buildings/examples.mjs';

const { canopy, survey } = await import('../examples/sea/survey.js');
const { town } = await import('../examples/sea/town.js');
const { ground } = await import('../examples/sea/peninsula.js');
const { tiles, models, materials, finishes, windowGrids } = town();
const meshes = tiles.flatMap(tile => tile.meshes);
const instances = tiles.flatMap(tile => tile.instances);

test('street lamps keep the daytime paint and reserve the bulb material for the fitting', () => {
  assert.ok(instances.some(item => item.model === 'townLamp'));
  assert.deepEqual(materials.townBulb, materials.townWhite);
  const users = Object.entries(models).filter(([, model]) => model.parts.some(part => part.material === 'townBulb'));
  assert.deepEqual(users.map(([name]) => name), ['townLamp']);
});

test('street gaps get isolated night heads over land, clear of the modelled bulbs', () => {
  const lamps = tiles.flatMap(tile => tile.lamps ?? []);
  assert.ok(lamps.length > 0);
  const heads = instances.filter(item => item.model === 'townLamp').map(({ at, yaw }) =>
    [at[0] + 1.45 * Math.cos(yaw), at[1] + 1.45 * Math.sin(yaw)]);
  for (const { material, at: [x, y, z] } of lamps) {
    assert.equal(material, 'townBulb');
    assert.ok(ground(x, y) > 0.22 && Math.abs(z - ground(x, y) - 6.23) < 1e-6);
    assert.ok(heads.every(([u, v]) => Math.hypot(u - x, v - y) > 23));
    heads.push([x, y]);
  }
});

test('Sea covers surveyed walls and roofs, leaving the lighthouse to the shore', () => {
  const buildings = ways.filter(({ id, tags }) => tags.building && id !== 955951548);
  const walls = new Map(), roofs = new Map();
  for (const mesh of meshes) {
    const [, layer, , , way, , part, side] = mesh.id.split('/');
    if (layer !== 'houses') continue;
    if (part === 'walls' || part === 'platform') walls.set(way, mesh);
    if (part === 'roof' || (part === 'canopy' && side === 'roof')) roofs.set(way, mesh);
  }
  assert.ok(buildings.some(({ holes }) => holes.length), 'courtyard survey');
  assert.equal(walls.size, buildings.length);
  assert.equal(roofs.size, buildings.length);
  for (const { id, line, tags } of buildings) {
    const heights = line.map(([x, y]) => ground(x, y));
    const bottom = Math.min(...walls.get(String(id)).vertices.map(p => p[2]));
    const top = Math.max(...roofs.get(String(id)).vertices.map(p => p[2]));
    assert.ok(bottom < Math.min(...heights) && top > Math.max(...heights), 'ground alignment at ' + id);
    if (tags.building === 'roof') assert.ok(walls.get(String(id)).id.endsWith('/platform'));
  }
  const roof = roofs.get('73203034');
  const flat = roof.vertices[0][2] - ground(-482, -249);
  if (survey) assert.ok(Math.abs(flat - canopy(-482, -249)) < 1, 'two-storey flat roof follows the surface survey');
  const spire = meshes.find(m => m.material === 'townCopper');
  const tower = ground(-567.5, 335.6) + (survey ? canopy(-567.5, 335.6) : 0);
  assert.ok(spire.vertices.some(([x, y, z]) => Math.hypot(x + 567.5, y - 335.6) < 1 && z > tower));
});

test('town geometry resolves local materials, grid panels and distant models', () => {
  for (const list of [tiles, meshes, instances]) {
    assert.equal(new Set(list.map(item => item.id)).size, list.length);
    assert.ok(list.every(item => item.id.startsWith('town/')));
  }
  for (const { id, material, indices, vertices } of meshes) {
    const [paint, wall] = material.split('/');
    if (wall) {
      assert.equal(finishes[windowGrids[paint].glazing], 'window');
      assert.ok(materials[wall]);
    } else assert.ok(materials[paint], material);
    assert.ok(vertices.every(p => p.every(Number.isFinite)), id);
    assert.ok(indices.length && indices.length % 3 === 0 && indices.every(i => i >= 0 && i < vertices.length), id);
  }
  for (const { parts, distant } of Object.values(models)) {
    assert.ok(parts.every(p => materials[p.material]));
    if (distant) assert.ok(models[distant.model]);
  }
  for (const { model, at } of instances) {
    assert.ok(models[model] || ['localBirch', 'localPine', 'localShrub', 'localCrown'].includes(model), model);
    assert.ok(at.every(Number.isFinite));
  }
});

test('garden walls, hedges and survey-based tree cover reach the harbour neighbourhood', () => {
  const nearPort = ([x, y]) => Math.hypot(x + 230, y + 370) < 280;
  for (const material of ['townFence', 'townHedge', 'townLawn', 'townYard'])
    assert.ok(meshes.some(m => m.material === material && m.vertices.some(nearPort)), material);
  assert.ok(instances.some(p => p.model === 'localCrown' && nearPort(p.at) && (!survey || canopy(...p.at) > 4)));
  assert.ok(meshes.some(m => m.material === 'townBalustrade' && m.vertices.some(p => p[2] > 16)));
  const grid = windowGrids.townGrid;
  assert.equal(grid.occupied.glazing, 'townGlass');
  assert.notEqual(grid.glazing, grid.occupied.glazing);
});

test('the railway, streets, vehicles and gardens occupy land in the town', () => {
  for (const material of ['townTies', 'townBallast', 'townPaint', 'townAsphalt', 'townPavers'])
    assert.ok(meshes.some(m => m.material === material && m.vertices.some(p => Math.hypot(...p) < 500)), material);
  for (const name of ['townCab', 'townRear', 'townLamp', 'townEstate', 'localBirch', 'localShrub']) {
    const item = instances.find(p => p.model === name);
    assert.ok(item, name);
    const [x, y, z] = item.at;
    assert.ok(ground(x, y) > 0 && Math.abs(z - ground(x, y)) < 0.25, name);
  }
});

test('the rails follow the mapped gauge and the road follows the surveyed centreline', () => {
  function edges(way, width, material) {
    const [[a, b], [c, d]] = way.line;
    const half = width / (2 * Math.hypot(c - a, d - b));
    for (const sign of [-1, 1]) {
      const east = a + sign * half * (b - d), north = b + sign * half * (c - a);
      const z = ground(east, north);
      assert.ok(meshes.some(m => m.material === material && m.vertices.some(([x, y, h]) =>
        Math.hypot(x - east, y - north) < 0.001 && h > z && h < z + 0.25)), material);
    }
  }
  const rail = ways.find(w => w.id === 418445754);
  edges(rail, Number(rail.tags.gauge) / 1000, 'townSteel');
  edges(ways.find(w => w.id === 5048243), 6.8, 'townAsphalt');
});

test('the main road remains visible over the uneven terrain between its vertices', () => {
  let visible = 0, area = 0;
  for (const { material, vertices, indices } of meshes) {
    if (material !== 'townAsphalt') continue;
    for (const [a, b, c] of triangles({ vertices, indices })) {
      const [x, y, z] = a.map((v, j) => (v + b[j] + c[j]) / 3);
      const size = Math.abs(cross(a, b, c));
      if (z > ground(x, y)) visible += size;
      area += size;
    }
  }
  assert.ok(visible / area > 0.99, 'exposed asphalt fraction ' + visible / area);
});
