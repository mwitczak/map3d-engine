import assert from 'node:assert/strict';
import test from 'node:test';
import * as kit from '../kit/index.js';
import { latLonToMeters } from '../osm/index.js';
import { origin, ways } from '../examples/jastarnia/map.js';
import { mainland, seaTowers } from '../examples/jastarnia/mainland.js';
import { coast, place, seam } from '../examples/jastarnia/peninsula.js';

const { tiles, models, materials } = mainland(kit);
const meshes = tiles.flatMap(t => t.meshes), instances = tiles.flatMap(t => t.instances);
const radius = 6_371_000;
const height = ([x, y, z]) => z + (x * x + y * y) / (2 * radius);
const bearing = ([x, y]) => (Math.atan2(x, y) * 180 / Math.PI + 360) % 360;
const cross = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);

function aboveSeaAt(p) {
  for (const { vertices, indices } of meshes) {
    for (let i = 0; i < indices.length; i += 3) {
      const a = vertices[indices[i]], b = vertices[indices[i + 1]], c = vertices[indices[i + 2]];
      const u = cross(b, c, p), v = cross(c, a, p), w = cross(a, b, p);
      if (u >= 0 && v >= 0 && w >= 0)
        return height([p[0], p[1], (u * a[2] + v * b[2] + w * c[2]) / (u + v + w)]);
    }
  }
}

test('the far shoreline follows mapped coastline segments on both sides of the bay', () => {
  const edges = ways.filter(w => w.tags.natural === 'coastline')
    .flatMap(({ line }) => line.slice(1).map((b, i) => [line[i], b]));
  const waterline = meshes.filter(m => m.material === 'farSand').flatMap(m => m.vertices)
    .filter(p => Math.abs(height(p)) < 0.001);
  for (const degrees of [150, 178, 191, 197, 203, 210, 232, 257, 276, 298]) {
    const p = waterline.find(p => Math.abs(bearing(p) - degrees) < 0.001);
    assert.ok(p, 'no shore at ' + degrees);
    assert.ok(edges.some(([a, b]) => kit.toSegment(p[0], p[1], a, b) < 0.01), 'off the map at ' + degrees);
  }
  assert.ok(waterline.every(([x, y]) => Math.hypot(x, y) > 11_500));
  const { bay, baltic } = coast(seam);
  for (const t of [bay, (bay + baltic) / 2, baltic])
    assert.ok(aboveSeaAt(place(seam, t)) > 0, 'gap at the end of the peninsula');
});

test('the three sandbars cover their mapped area and leave both channels open', () => {
  const { vertices, indices } = meshes.find(m => m.material === 'farShoal');
  let area = 0;
  for (let i = 0; i < indices.length; i += 3) {
    const a = vertices[indices[i]], b = vertices[indices[i + 1]], c = vertices[indices[i + 2]];
    area += cross(a, b, c) / 2;
    for (const gap of [-2650, -300])
      assert.ok(Math.max(a[1], b[1], c[1]) < gap || Math.min(a[1], b[1], c[1]) > gap);
  }
  // Signed boundary integral of the six OpenStreetMap ways around the islands.
  const boundary = ways.filter(w => [1015692566, 1268029367, 1268029368, 1268029371, 1268029373, 1268029375].includes(w.id));
  let mapped = 0;
  for (const { line } of boundary)
    for (let i = 1; i < line.length; i++) mapped += cross([0, 0], line[i - 1], line[i]) / 2;
  assert.ok(mapped > 88000 && Math.abs(area - mapped) < 0.01);
  assert.ok(vertices.some(p => height(p) < 0) && vertices.some(p => height(p) > 0.15));
  assert.ok(vertices.every(p => height(p) < 0.32));
});

test('Sea Towers use real scale and the same mean sea level as the anchorage', () => {
  const tower = instances.find(s => s.model === 'farSeaTowers');
  const [x, y] = latLonToMeters(54.5217, 18.5489, origin);
  assert.ok(Math.hypot(tower.at[0] - x, tower.at[1] - y) < 1);
  assert.deepEqual(tower.at.slice(0, 2), seaTowers.slice(0, 2));
  assert.ok(Math.abs(bearing(seaTowers) - 203.16) < 0.1);
  const distance = Math.hypot(x, y);
  assert.ok(Math.abs(distance - 21_580) < 3);
  assert.ok(Math.abs(height(tower.at) - 2) < 0.001);
  assert.ok(Math.abs(aboveSeaAt(tower.at) - height(tower.at)) <= 2);
  const mast = Math.max(...models[tower.model].parts.map(p => p.center[2] + p.size[2] / 2));
  assert.ok(Math.abs(mast - 141.6) < 0.001);
  assert.ok(seaTowers[2] > tower.at[2] && seaTowers[2] < tower.at[2] + mast);

  // The straight sight line from a low camera to the quay passes through
  // the sea at mid-distance. The line from 200 m clears the water.
  const middle = -((distance / 2) ** 2) / (2 * radius);
  assert.ok((1 + tower.at[2]) / 2 < middle && (200 + tower.at[2]) / 2 > middle);
  const ships = instances.filter(s => s.model === 'farFreighter');
  assert.ok(ships.length > 0 && ships.every(s => Math.abs(height(s.at)) < 0.001 && aboveSeaAt(s.at) === undefined));
});

test('the city has separated floors, navigation lights and working quays on land', () => {
  const { parts } = models.farSeaTowers;
  for (const id of ['farPane', 'farGlass', 'farCool', 'farBeacon']) assert.ok(parts.some(p => p.material === id));
  for (const x of [-23, 23]) {
    const panes = parts.filter(p => p.material === 'farPane' && p.center[0] === x);
    assert.ok(panes.length > 6);
    for (let i = 1; i < panes.length; i++) {
      const prev = panes[i - 1], next = panes[i];
      assert.ok(prev.center[2] + prev.size[2] / 2 < next.center[2] - next.size[2] / 2);
    }
  }
  const quays = instances.filter(p => p.model.endsWith('Crane') || p.model === 'farSilos');
  const gaps = quays.filter(({ at }) => !(Math.abs(aboveSeaAt(at) - height(at)) <= 2));
  assert.deepEqual(gaps.map(p => [p.model, p.at.slice(0, 2), aboveSeaAt(p.at)]), []);
});

test('distant ground faces up in single precision and the skyline uses a compact set of models', () => {
  const ids = [...meshes, ...instances].map(f => f.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const { material, vertices, indices, blend } of meshes) {
    assert.ok(materials[material]);
    if (blend) {
      assert.ok(materials[blend.material]);
      assert.equal(blend.weights.length, vertices.length);
      assert.ok(blend.weights.every(w => w >= 0 && w <= 1));
    }
    assert.ok(vertices.every(p => p.length === 3 && p.every(Number.isFinite)));
    const points = vertices.map(p => p.map(Math.fround));
    for (let i = 0; i < indices.length; i += 3) {
      const a = points[indices[i]], b = points[indices[i + 1]], c = points[indices[i + 2]];
      assert.ok(cross(a, b, c) > 0);
    }
  }
  for (const pose of instances) {
    assert.ok(models[pose.model] && pose.at.every(Number.isFinite) && pose.scale.every(n => n > 0));
    assert.ok(models[pose.model].parts.every(p => materials[p.material] &&
      p.center.every(Number.isFinite) && p.size.every(n => n > 0)));
  }
  assert.ok(meshes.reduce((sum, m) => sum + m.indices.length, 0) < 50_000);
  assert.ok(Object.keys(models).length < 20);
});
