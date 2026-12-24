// The Poznan example: complete ground, city meshes, bridge, tracks and seasonal frames.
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
  for (let y = -330; y <= 330; y += 30) {
    for (let x = -330; x <= 330; x += 30) {
      const z = city.ground(x, y);
      assert.ok(Number.isFinite(z), `non-finite ground at ${x},${y}`);
    }
  }
});

test('all city roles, bridge, tracks and masts are built with valid materials and models', () => {
  const roles = new Set();
  const materials = new Set();
  const models = new Set();
  let buildingMeshes = 0, streetMeshes = 0, bridgeMeshes = 0, trackMeshes = 0;

  for (const tile of city.tiles) {
    for (const mesh of tile.meshes) {
      assert.ok(validMaterial(mesh.material), `invalid material ${mesh.material}`);
      assert.ok(mesh.vertices.every(v => v.length === 3 && v.every(Number.isFinite)), `non-finite vertices in ${mesh.id}`);
      materials.add(mesh.material);
      const role = mesh.id.split('/').at(-1);
      roles.add(role);
      if (role === 'walls' || role === 'roof') buildingMeshes++;
      if (role === 'asphalt' || role === 'crossing') streetMeshes++;
      if (role === 'soffit' || role === 'parapet' || role === 'piers') bridgeMeshes++;
      if (role === 'bed' || role === 'heads' || role === 'wires') trackMeshes++;
    }
    for (const inst of tile.instances) {
      assert.ok(inst.model in pack.models, `unknown model ${inst.model}`);
      assert.ok(inst.at.every(Number.isFinite) && inst.scale.every(Number.isFinite), `non-finite instance ${inst.id}`);
      models.add(inst.model);
    }
  }

  assert.ok(buildingMeshes > 100, 'buildings present');
  assert.ok(streetMeshes >= 8, 'streets and crossings present');
  assert.ok(bridgeMeshes >= 4, 'both bridges present');
  assert.ok(trackMeshes >= 9, 'tram and rail tracks present');
  assert.ok(materials.has('water'), 'reflecting basin present');
  assert.ok(materials.has('park'), 'park surface present');
  assert.ok(materials.has('ballast'), 'railway ballast present');
  assert.ok(materials.has('embankment'), 'cutting embankment grass present');
  assert.ok(materials.has('urban') && materials.has('meadow'), 'varied surround terrain present');
  assert.notEqual(pack.finishes.ground, 'paving', 'ground does not use paving finish');
  assert.ok(models.has('mast'), 'catenary masts present');
  assert.ok([...models].some(m => m.startsWith('linden') || m.startsWith('maple')), 'trees present');
  assert.ok(data.rails.every(r => !r.hidden), 'no hidden rail workarounds needed');
});

test('all film scenes produce valid frames across seasons and weather', () => {
  for (let i = 0; i < SCENES.length; i++) {
    const out = frameAt(city, i * 12 + 3, 16 / 9);
    assert.ok(out.frame.camera.eye.every(Number.isFinite));
    assert.ok(out.frame.camera.target.every(Number.isFinite));
    assert.ok(out.frame.actors.some(a => a.model === 'tram'));
  }
});
