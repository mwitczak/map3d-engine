import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { projectPoint, toLine, viewProjection } from '../kit/index.js';
import { mapSignShape, wayKey } from '../examples/city/streets.mjs';
import { localImports } from '../scripts/local-imports.mjs';

localImports('kit', 'city', 'roads-pl');

const { createCity } = await import('../examples/city/city.js');
const { SCENES, frameAt } = await import('../examples/city/film.js');
const { pack, roadPack } = await import('../examples/city/pack.js');
const { legacyBuildings } = await import('./scenes/city.js');

const data = JSON.parse(readFileSync(new URL('../examples/city/city.json', import.meta.url), 'utf8'));
const city = createCity(data);

test('the frozen City survey uses crossing signs and PL paint without guessing names or priority signs', () => {
  const signs = city.tiles.flatMap(t => t.instances.filter(i => i.id.includes('/sign/')));
  const posts = signs.filter(i => i.model === 'sign-post');
  assert(posts.length > 0);
  assert.equal(new Set(posts.map(p => p.at.join(','))).size, posts.length);
  assert.equal(posts.length, signs.filter(i => i.model === 'sign-D-6').length);
  assert(signs.every(i => ['sign-post', 'sign-D-6'].includes(i.model) && i.id.includes('/derived/')));
  for (const { at: [x, y] } of posts)
    assert(data.streets.every(s => toLine(x, y, s.line) > s.width / 2 + 0.8));
  for (const material of ['pl-lane', 'pl-crossing', 'pl-cycleway'])
    assert(city.tiles.some(t => t.meshes.some(m => m.material === material)), material);
  assert.equal(roadPack('low').roads.signs.segments, roadPack('medium').roads.signs.segments);
  assert(roadPack('high').roads.signs.segments > roadPack('low').roads.signs.segments);
  assert.deepEqual(Object.keys(roadPack('ultra').pack.models), Object.keys(pack.models));
});

test('street signs match the whole code, including in a list', () => {
  assert.equal(mapSignShape({ traffic_sign: 'PL:D-10' }), 'square');
  assert.equal(mapSignShape({ traffic_sign: 'PL:D-1' }), 'diamond');
  assert.equal(mapSignShape({ traffic_sign: 'PL:D-10;PL:D-1' }), 'diamond');
  assert.equal(mapSignShape({ traffic_sign: 'PL:A-7' }), 'yield');
  assert.equal(mapSignShape({ traffic_sign: 'PL:B-20' }), 'octagon');
});

test('street deduplication keeps different curves between the same endpoints', () => {
  const a = [0, 0], b = [12, 0], c = [6, 3], d = [6, -3];
  assert.notEqual(wayKey([a, c, b]), wayKey([a, d, b]));
  assert.equal(wayKey([a, c, b]), wayKey([b, c, a]));
});

test('meadow, track ballast and soft street edges keep their own materials', () => {
  assert.equal(pack.finishes.meadow, 'meadow');
  assert.equal(pack.finishes.forest, 'forestFloor');
  assert.equal(pack.finishes.ballast, 'gravel');
  const dirt = new Set(data.streets.filter(s => s.paved === false).map(s => s.key));
  const unpaved = city.tiles.flatMap(t => t.meshes.filter(m => m.id.endsWith('/asphalt') && dirt.has(/\/road\/([^/]+)\//.exec(m.id)?.[1])));
  assert(unpaved.length && unpaved.every(m => m.material === 'ground'));
  const edges = city.tiles.flatMap(t => t.meshes.filter(m => m.id.includes('/verge/') && m.blend));
  assert(edges.length);
  for (const mesh of edges) {
    assert(['asphalt', 'sidewalk'].includes(mesh.material));
    assert(mesh.blend.material in pack.materials);
    assert.equal(mesh.vertices.length, mesh.blend.weights.length);
  }
});

function validMaterial(material) {
  if (material in pack.materials) return true;
  const slash = material.indexOf('/');
  if (slash <= 0) return false;
  const grid = material.slice(0, slash), wall = material.slice(slash + 1);
  return Boolean(pack.windowGrids?.[grid]) && wall in pack.materials;
}

test('the ground covers the core city without holes', () => {
  for (let y = -340; y <= 340; y += 34) {
    for (let x = -340; x <= 340; x += 34) {
      const z = city.ground(x, y);
      assert.ok(Number.isFinite(z), `non-finite ground at ${x},${y}`);
    }
  }
});

test('the comparison district retains detailed façades and both roof styles', () => {
  const control = legacyBuildings(data, city.ground);
  for (const id of control.keys()) assert.ok(city.tiles.some(tile => tile.id === id), `missing survey tile ${id}`);
  const meshes = [...control.values()].flat();
  for (const mesh of meshes) {
    assert.ok(validMaterial(mesh.material), `invalid material ${mesh.material}`);
    assert.ok(mesh.vertices.every(v => v.length === 3 && v.every(Number.isFinite)), `non-finite vertices in ${mesh.id}`);
  }
  const materials = new Set(meshes.map(m => m.material));
  assert.ok(meshes.filter(m => /\/(walls|roof)$/.test(m.id)).length > 250, 'buildings present');
  assert.ok(materials.has('cornice') && materials.has('railing'), 'architectural cornices and railings present');
  assert.ok(materials.has('awningGreen') || materials.has('awningRed'), 'shopfront awnings present');
  assert.ok(meshes.some(m => /\/(chimneys|dormers)$/.test(m.id)), 'pitched roof details present');
  assert.ok(meshes.some(m => m.id.endsWith('/penthouses')), 'flat roof penthouses present');
});

test('all city roles, tracks, masts and surround are built with valid materials and models', () => {
  const materials = new Set();
  const models = new Set();
  let streetMeshes = 0, trackMeshes = 0;

  for (const tile of city.tiles) {
    for (const mesh of tile.meshes) {
      assert.ok(validMaterial(mesh.material), `invalid material ${mesh.material}`);
      assert.ok(mesh.vertices.every(v => v.length === 3 && v.every(Number.isFinite)), `non-finite vertices in ${mesh.id}`);
      materials.add(mesh.material);
      const role = mesh.id.split('/').at(-1);
      assert.doesNotMatch(mesh.id, /^[^/]+\/[we][ns]\/[wr]\d+(_\d+)?\/0\/(walls|roof)$/, 'duplicate core buildings');
      if (role === 'asphalt' || role === 'crossing') streetMeshes++;
      if (role === 'bed' || role === 'heads' || role === 'wires') trackMeshes++;
    }
    for (const inst of tile.instances) {
      assert.ok(inst.model in pack.models, `unknown model ${inst.model}`);
      assert.ok(inst.at.every(Number.isFinite) && inst.scale.every(Number.isFinite), `non-finite instance ${inst.id}`);
      models.add(inst.model);
    }
  }

  assert.ok(streetMeshes >= 8, 'streets and crossings present');
  assert.ok(trackMeshes >= 6, 'tram and rail tracks present');
  assert.ok(materials.has('manhole') && materials.has('drain'), 'manholes and kerb drains present');
  assert.ok(materials.has('tunnel') && materials.has('slab'), 'tunnel portal meshes present');
  assert.ok(city.tiles.some(t => t.meshes.some(m => m.id.endsWith('/stop'))), 'crossing stop bars present');
  assert.ok(city.tiles.some(t => t.meshes.some(m => m.id.endsWith('/yield'))), 'minor-to-major yield markings present');
  assert.ok(city.tiles.some(t => t.meshes.some(m => m.id.endsWith('/tread') || m.id.endsWith('/handrail'))), 'steps treads and handrails present');
  assert.ok(materials.has('park'), 'park surface present');
  assert.ok(materials.has('parking'), 'parking surface present');
  assert.ok(materials.has('courtyard'), 'urban courtyard surface present');
  assert.ok(materials.has('ballast'), 'railway ballast present');
  assert.ok(materials.has('embankment'), 'cutting embankment grass present');
  assert.ok(materials.has('urban') && materials.has('meadow'), 'varied surround terrain present');
  assert.ok(data.farBuildings.length > 0, 'far surrounding buildings present');
  assert.notEqual(pack.finishes.ground, 'paving', 'ground does not use paving finish');
  assert.ok(models.has('mast'), 'catenary masts present');
  assert.ok([...models].some(m => m.startsWith('linden') || m.startsWith('maple')), 'trees present');
  assert.ok(models.has('lampRoad') && models.has('lampMajor'), 'road and major street lamps present');
  assert.ok(materials.has('fenceMetal') && materials.has('planterStone') && materials.has('soil'), 'barriers and planters present');
  assert.ok(city.tiles.some(t => t.instances.some(i => i.id.includes('/furniture/shrub/planter/'))), 'planter shrubs present');
  const distSeg = (x, y, a, b) => {
    const dx = b[0] - a[0], dy = b[1] - a[1], l2 = dx * dx + dy * dy || 1;
    const t = Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / l2));
    return Math.hypot(x - a[0] - t * dx, y - a[1] - t * dy);
  };
  for (const tile of city.tiles) {
    for (const inst of tile.instances) {
      if (inst.model !== 'lampRoad' && inst.model !== 'lampMajor') continue;
      for (const s of data.streets) {
        if (s.paved === false) continue;
        for (let i = 1; i < s.line.length; i++) {
          assert.ok(distSeg(inst.at[0], inst.at[1], s.line[i - 1], s.line[i]) >= s.width / 2 + 0.3, `lamp in carriageway at ${inst.at}`);
        }
      }
    }
  }
  const rawBytes = readFileSync(new URL('../examples/city/city.json', import.meta.url)).length;
  assert.ok(rawBytes < 450_000, `city.json ${rawBytes} bytes exceeds 450 KB`);
});

test('all film scenes produce valid frames across seasons and weather', () => {
  for (let i = 0; i < SCENES.length; i++) {
    const out = frameAt(city, i * 12 + 3, 16 / 9);
    const { eye, target } = out.frame.camera;
    assert.ok(eye.every(Number.isFinite));
    assert.ok(target.every(Number.isFinite));
    const height = eye[2] - city.ground(eye[0], eye[1]);
    assert.ok(height >= 4 && height <= 20, `scene ${i} camera height ${height.toFixed(1)} m outside TPP range`);
    const dist = Math.hypot(target[0] - eye[0], target[1] - eye[1]);
    assert.ok(dist <= 180, `scene ${i} look distance ${dist.toFixed(1)} m too far`);
    assert.ok(out.frame.actors.some(a => a.model === 'tram'));
  }
});

test('repairs reach the foreground of the Kościelna street cameras', () => {
  const viewport = { width: 1280, height: 720 };
  for (const index of [0, 2, 3, 5]) {
    const seen = [2, 6, 10].some(s => {
      const { frame } = frameAt(city, index * 12 + s, 16 / 9);
      const matrix = viewProjection(frame.camera, 16 / 9);
      return frame.dynamics.decals.some(mark => {
        const point = projectPoint(matrix, mark.at, viewport, -12);
        return point && point.w < 75 && mark.width > 0.35 && mark.alpha > 0.2;
      });
    });
    assert(seen, SCENES[index].name);
  }
});

test('grass grows in the parks and on no street, path or building', () => {
  const away = (x, y, [ax, ay], [bx, by]) => {
    const dx = bx - ax, dy = by - ay, t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1)));
    return Math.hypot(x - ax - t * dx, y - ay - t * dy);
  };
  const within = (ring, x, y) => ring.reduce((odd, a, i) => {
    const b = ring[(i + 1) % ring.length];
    return a[1] > y !== b[1] > y && x < a[0] + (y - a[1]) / (b[1] - a[1]) * (b[0] - a[0]) ? !odd : odd;
  }, false);
  const turf = city.tiles.flatMap(t => t.instances).filter(i => i.model.startsWith('turf'));
  assert.ok(turf.length > 1000, `${turf.length} patches`);
  for (const { id, at: [x, y], tilt } of turf) {
    for (const { line, width } of [...data.streets, ...data.paths]) for (let i = 1; i < line.length; i++) assert.ok(away(x, y, line[i - 1], line[i]) > width / 2, id);
    assert.ok(!data.buildings.some(b => within(b.outer, x, y)), id);
    assert.ok(data.areas.some(a => ['park', 'meadow', 'forest'].includes(a.kind) && within(a.outer, x, y)), id);
    assert.ok(tilt.every(a => Math.abs(a) < 0.35), id);
  }
});

test('the tram keeps its phase, ground offset and direction through the return trip', async () => {
  const { polyline } = await import('../kit/index.js');
  const route = polyline([[0, 0], [0, 80], [40, 80]], { incoming: true });
  const sample = time => frameAt({ ground: () => 3, tramRoutes: [route] }, time, 16 / 9)
    .frame.actors.find(a => a.model === 'tram');
  for (const [time, x, y, yaw] of [
    [0, 0, 60, 0], [20 / 7.5, 0, 80, 0], [4, 10, 80, -Math.PI / 2], [8, 40, 80, -Math.PI / 2],
    [12, 10, 80, Math.PI / 2], [16, 0, 60, Math.PI], [24, 0, 0, 0],
  ]) {
    const actor = sample(time);
    assert.deepEqual(actor.at, [x, y, 3.17]);
    assert.ok(Math.abs(actor.yaw - yaw) < 1e-9);
  }
});
