import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { promisify } from 'node:util';
import { CAPABILITIES, compileFoliage, initialize, packTile, readFoliage, readPack, unpackFoliage } from '../sdk/index.js';
import { bake, recipesIn, settle, sha } from '../scripts/foliage/bake.mjs';
import * as trees from '../trees-pl/index.js';

const kit = new URL('../kit/index.js', import.meta.url).href;
registerHooks({ resolve: (name, context, next) => name === '@map3d/kit' ? { url: kit, shortCircuit: true } : next(name, context) });
const { HALF, siteOf } = await import('../examples/meadow/site.js');
const root = fileURLToPath(new URL('..', import.meta.url)), run = promisify(execFile);
await initialize(readFileSync(new URL('../sdk/wasm/map3d_engine_bg.wasm', import.meta.url)));
const recipes = recipesIn(root + 'tests/outback'), outback = bake(recipes, 'medium'), station = { ...outback.manifest, preset: 'station', ...settle(recipes.presets).station };

test('an application can ask for the feature first', () => {
  assert(CAPABILITIES.includes('foliageV1'));
  assert(Object.isFrozen(CAPABILITIES));
});

for (const profile of trees.PROFILES) test(`the ${profile} data follow from their recipes`, { concurrency: true }, async () => {
  await run('node', ['scripts/foliage/bake.mjs', 'trees-pl', '--check', profile], { cwd: root });
  for (const preset of trees.PRESETS) {
    const { forms, rules } = await readFoliage(trees.manifest(preset, profile)), pack = await readPack(trees.source(profile));
    assert.equal(rules.habitats.length, 11);
    assert.deepEqual(forms.map(f => f.layer ?? null), [0, 1, 2, 3, 4, 5, 6, 7, null, null]);
    // Every form grows somewhere, and every alias leads to one.
    const used = new Set(rules.habitats.flatMap(h => h.forms.map(f => f.key)));
    assert(forms.every(f => used.has(f.key) && rules.growth[f.key]));
    assert(Object.values(rules.aliases).every(key => used.has(key)));
    for (const f of forms) {
      for (const [i, name] of [...f.models, ...(f.far ? [f.far] : [])].entries()) {
        const corners = pack.models[name].parts.reduce((n, p) => n + (p.shape === 'card' ? 6 : p.sides * 6 * (p.flare ? 2 : 1)), 0);
        assert(corners <= { medium: [960, 384, 144, 48], high: [1440, 576, 192, 72] }[profile][i], `${name} has ${corners} corners`);
      }
      // Without this feature the same models serve as ordinary instances that get lighter with distance.
      assert.deepEqual(pack.models[f.models[0]].distant, { model: f.models[1], from: 28 });
      assert(pack.cards[f.leaves]);
    }
  }
});

test('a manifest that somebody changed is refused', async () => {
  for (const [edit, reason] of [
    [m => { m.rules += ' '; }, /incorrect rules hash/], [m => { m.registry += ' '; }, /incorrect registry hash/], [m => { m.atlas.assets[1].hash = m.atlas.assets[0].hash; }, /incorrect bake hash/],
    [m => { m.requires = ['foliageV1', 'foliageV7']; }, /unsupported capability foliageV7/], [m => { m.schema = 2; }, /unsupported foliage schema/], [m => { m.minEngine = '9.0.0'; }, /requires engine 9.0.0/],
  ]) {
    const m = trees.manifest();
    edit(m);
    await assert.rejects(readFoliage(m), error => reason.test(String(error)));
  }
  assert.throws(() => trees.manifest('jungle'), /Unknown preset/);
});

test('both sets of plants grow on the same land without a change of the engine', async () => {
  for (const [name, manifest, known] of [['trees-pl', trees.manifest(), 10], ['outback', station, 2]]) {
    const wood = siteOf([-512, 256]), { bytes, count, dropped } = await compileFoliage(wood, manifest, 3), tile = await unpackFoliage(bytes);
    assert(count > 200, `${name}: ${count}`);
    assert.deepEqual(dropped, []);
    assert.equal(tile.registryHash, manifest.registryHash);
    assert(tile.plants.every(p => p.form < known) && new Set(tile.plants.map(p => p.form)).size > 1);
    const again = await compileFoliage(wood, manifest, 3);
    assert.deepEqual(new Uint8Array(again.bytes), new Uint8Array(bytes));
  }
});

test('the whole meadow is planted once, whatever its tiles', async () => {
  const manifest = trees.manifest(), plants = new Map();
  const add = async (at, size, into) => { for (const { id, ...p } of (await unpackFoliage((await compileFoliage(siteOf(at, { size }), manifest, 3)).bytes)).plants) { assert(!into.has(id), id); into.set(id, p); } };
  await add([-256, -256], 512, plants);
  const parts = new Map();
  for (const at of [[0, 0], [-256, 0], [0, -256], [-256, -256]]) await add(at, 256, parts);
  assert.deepEqual([...parts].sort(([a], [b]) => (a < b ? -1 : 1)), [...plants].sort(([a], [b]) => (a < b ? -1 : 1)));
  // The hedge crosses x = 0 without a gap or a double.
  const hedge = [...plants].filter(([id]) => id.startsWith('row/hedge/south/')).map(([, p]) => p.at[0]).sort((a, b) => a - b);
  assert(hedge.some(x => x < 0) && hedge.some(x => x > 0));
  assert(hedge.slice(1).filter((x, i) => x - hedge[i] > 3.6).length < 3);
  assert(plants.has('plant/lone'));
  assert(HALF % 256 === 0);
});

test('ordinary tiles keep their bytes', () => {
  const tile = { id: 'plain', instances: [], meshes: [{ id: 'm', material: 'grass', vertices: [[0, 0, 0], [1, 0, 0], [0, 1, 0]], indices: [0, 1, 2] }] };
  assert.equal(sha(new Uint8Array(packTile(tile))), '2fb4b302a64b47b856589cdd42f5bf5dc866a8777f46598dfff3371d1fe1442c');
});
