import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { initialize, readBuildingProgram, compileBuildings, buildingSite, packSource, readPack } from '../sdk/index.js';
import { mapBuildingEvidence } from '../osm/index.js';
import * as pl from '../buildings-pl/index.js';
import { catalogueCity, catalogue } from '../examples/buildings/catalogue.js';
import { bake } from '../scripts/buildings/bake.mjs';

await initialize(readFileSync(new URL('../sdk/wasm/map3d_engine_bg.wasm', import.meta.url)));
const site = buildingSite(catalogueCity(mapBuildingEvidence, 300), { release: 'sample-1', frame: 'metres' });

test('published files are reproducible, self-contained and use six of the eight available styles', async () => {
  const data = bake('buildings-pl');
  for (const [file, value] of Object.entries(data)) {
    assert.equal(JSON.stringify(value) + '\n', readFileSync('buildings-pl/' + file + '.json', 'utf8'));
  }
  const src = pl.source();
  assert.equal(src.priority, 2);
  const pack = await readPack(src);
  assert.equal(Object.keys(pack.windowGrids).length, 6);
  assert(Object.keys(pack.materials).every(k => k.startsWith('bp.')));
  assert.equal(Object.keys(pack.materials).length, Object.keys(pack.finishes).length);
  src.text = '';
  assert(pl.source().text.length);
  const look = pl.look();
  look.paletteStrength = 0;
  assert(pl.look().paletteStrength > 0);
  assert.throws(() => pl.source('constructor'), RangeError);
  assert.throws(() => pl.manifest('__proto__'), RangeError);
  const extra = n => packSource(JSON.stringify({
    format: 1, id: 'guest', version: '1', models: {},
    materials: { glass: pack.materials['bp.glass'], flatRoof: pack.materials['bp.linen'] }, finishes: { glass: 'window' },
    windowGrids: Object.fromEntries(Array.from({ length: n }, (_, i) => ['guest' + i, { glazing: 'glass' }])),
  }), 1);
  (await readBuildingProgram(pl.manifest(), [await extra(2), pl.source()])).dispose();
  await assert.rejects(readBuildingProgram(pl.manifest(), [await extra(3), pl.source()]), /eight window grids/);
  const shadow = await packSource(JSON.stringify({ format: 1, id: 'collision', version: '1', models: {},
    materials: { 'bp.home/bp.linen': pack.materials['bp.linen'] } }));
  await assert.rejects(readBuildingProgram(pl.manifest(), [shadow, pl.source()]), /shadows a window grid/);
});

test('the 28 families are reachable from ordinary evidence, with the same decisions on both profiles', async () => {
  const seed = 20261220;
  const sample = structuredClone(site);
  const [x, y] = sample.buildings[9].outline.outer[0];
  sample.buildings[9].equipment = [
    { key: 'front', kind: 'dormer', atCm: [x + 720, y + 230], sizeCm: [178, 126, 172] },
    { key: 'array', kind: 'solar', atCm: [x + 880, y + 760], sizeCm: [425, 228, 15], rows: 2, columns: 4 },
  ];
  for (const preset of pl.PRESETS) {
    const results = [];
    for (const profile of pl.PROFILES) {
      const manifest = pl.manifest(preset, profile);
      const sources = [pl.source(profile)];
      const program = await readBuildingProgram(manifest, sources);
      const result = await compileBuildings(sample, program, seed);
      assert.equal(result.revision.profile, profile);
      assert.equal(result.plans[9].attachments.find(a => a.key === 'mapped/front').secondaryMaterial, 'bp.glass');
      results.push(result.plans);
      if (preset === 'lowlands') {
        assert.deepEqual(result.plans.map(p => p.archetype), catalogue.map(c => c[0]));
        if (profile === 'medium' && process.env.BUILDING_DECISIONS) {
          const input = JSON.stringify({ manifest, sources, site: sample, seed });
          const native = JSON.parse(execFileSync(process.env.BUILDING_DECISIONS, { input }));
          // Geometry tolerates 2 mm. Choices, including every integer, must be exact.
          const rounded = value => JSON.stringify(value, (_, n) => typeof n === 'number' ? Math.round(n * 1e6) / 1e6 : n);
          assert.deepEqual(JSON.parse(rounded(native)), JSON.parse(rounded(result)));
        }
      }
      program.dispose();
    }
    assert.deepEqual(results[0], results[1]);
  }
});

test('verified register values, mapped use and a neutral missing era survive to the plan', async () => {
  const program = await readBuildingProgram(pl.manifest(), [pl.source()]);
  const source = 'survey-buildings/2026-03';
  const register = { use: 1, year: 1975, medianDm: 62, floors: 2, source };
  const entry = site.buildings[7];
  const run = async (tags, record) => {
    const { version, ...facts } = mapBuildingEvidence(tags, record);
    const { key, outline } = entry;
    const buildings = [{ key, outer: outline.outer.map(p => p.map(n => n / 100)), evidence: facts }];
    return (await compileBuildings(buildingSite({ buildings }, { release: 'survey', frame: 'fixed' }), program, 91)).plans[0];
  };
  const cube = await run({ building: 'yes', 'roof:shape': 'flat' }, register);
  assert.equal(cube.archetype, 'house.cube');
  assert.equal(cube.wallHeight, 6.2);
  assert.deepEqual(cube.provenance.year, { value: 1975, origin: 'register', source });
  const sparse = await run({ building: 'yes' });
  assert.equal(sparse.archetype, 'neutral');
  assert.equal(sparse.provenance.year, undefined);
  const mapped = await run({ building: 'school', height: '9', start_date: '1983', 'roof:shape': 'gambrel', 'roof:height': '2' }, register);
  assert.equal(mapped.archetype, 'public.school');
  assert.equal(mapped.height, 9);
  assert.equal(mapped.provenance.year.value, 1983);
  assert.equal(mapped.roof.shape, 'gabled');
  assert.deepEqual(mapped.roof.break, { run: 0.2, rise: 0.68 });
  assert.equal(mapped.storeyHeights.reduce((s, h) => s + h, 0), 7);
  const median = await run({ building: 'house', 'roof:shape': 'gabled', 'roof:height': '2' }, register);
  assert.equal(median.wallHeight, 5.2);
  program.dispose();
});
