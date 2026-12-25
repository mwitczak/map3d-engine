// The Poznan example (Owalnica na ul. Koscielnej, Jezyce): ground, city meshes, tracks and seasonal frames.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

const kit = new URL('../kit/index.js', import.meta.url).href;
const cityPkg = new URL('../city/index.js', import.meta.url).href;
registerHooks({
  resolve: (name, context, next) =>
    name === '@map3d/kit'
      ? { url: kit, shortCircuit: true }
      : name === '@map3d/city'
        ? { url: cityPkg, shortCircuit: true }
        : next(name, context),
});

const { createCity } = await import('../examples/poznan/city.js');
const { SCENES, frameAt } = await import('../examples/poznan/film.js');
const { pack } = await import('../examples/poznan/pack.js');

const data = JSON.parse(readFileSync(new URL('../examples/poznan/poznan.json', import.meta.url), 'utf8'));
const city = createCity(data);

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

test('all Jezyce city roles, tracks, masts and surround are built with valid materials and models', () => {
  const materials = new Set();
  const models = new Set();
  let buildingMeshes = 0, streetMeshes = 0, trackMeshes = 0;

  for (const tile of city.tiles) {
    for (const mesh of tile.meshes) {
      assert.ok(validMaterial(mesh.material), `invalid material ${mesh.material}`);
      assert.ok(mesh.vertices.every(v => v.length === 3 && v.every(Number.isFinite)), `non-finite vertices in ${mesh.id}`);
      materials.add(mesh.material);
      const role = mesh.id.split('/').at(-1);
      if (role === 'walls' || role === 'roof') buildingMeshes++;
      if (role === 'asphalt' || role === 'crossing') streetMeshes++;
      if (role === 'bed' || role === 'heads' || role === 'wires') trackMeshes++;
    }
    for (const inst of tile.instances) {
      assert.ok(inst.model in pack.models, `unknown model ${inst.model}`);
      assert.ok(inst.at.every(Number.isFinite) && inst.scale.every(Number.isFinite), `non-finite instance ${inst.id}`);
      models.add(inst.model);
    }
  }

  assert.ok(buildingMeshes > 250, 'buildings present');
  assert.ok(materials.has('cornice') && materials.has('railing'), 'architectural cornices and railings present');
  assert.ok(materials.has('awningGreen') || materials.has('awningRed'), 'shopfront awnings present');
  assert.ok(city.tiles.some(t => t.meshes.some(m => m.id.endsWith('/chimneys') || m.id.endsWith('/dormers'))), 'pitched roof details present');
  assert.ok(city.tiles.some(t => t.meshes.some(m => m.id.endsWith('/penthouses'))), 'flat roof penthouses present');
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
  const rawBytes = readFileSync(new URL('../examples/poznan/poznan.json', import.meta.url)).length;
  assert.ok(rawBytes < 450_000, `poznan.json ${rawBytes} bytes exceeds 450 KB`);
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
