// Copy beside harbour.json and author.js in the external package trial.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Buildings } from '@map3d/city';
import { PRESETS, PROFILES, manifest, source } from '@map3d/buildings-pl';
import { createProjection, osmToCity } from '@map3d/osm';
import * as engine from '@map3d/engine';
import { author } from './author.js';

await engine.initialize(readFileSync(new URL('./wasm/map3d_engine_bg.wasm', import.meta.resolve('@map3d/engine'))));
const harbour = JSON.parse(readFileSync('harbour.json', 'utf8'));
const custom = await author(engine, harbour);
const scene = { format: 1, generator: 1, seed: 7, packs: [custom.source], materials: {}, models: {}, tiles: [] };
const program = await engine.readBuildingProgram(custom.manifest, scene.packs);
const site = engine.buildingSite(harbour.city, { release: 'r1', frame: 'port' });
const compiled = await engine.compileBuildings(site, program, scene.seed);
program.dispose();
assert.equal(compiled.plans[0].panelSeed, 1805387044);
const city = new Buildings({ buildings: engine.buildingEntries(site, compiled) });
const { meshes, instances } = city.geometry('port');
const meter = await engine.createGeometryMeter(scene);
const measured = meter.measure(engine.packTile({ id: 'one', meshes, instances }));
assert(measured.logicalCorners > 0 && measured.panels > 0);
meter.dispose();

const projection = createProjection({ lat: 52.4, lon: 16.9 });
const points = [[292, 0], [308, 0], [308, 11], [292, 11]].map(projection.toLatLon);
const district = osmToCity([{ type: 'way', id: 8, polygons: [[points]],
  tags: { building: 'house', 'building:colour': '#14a797', height: '8' } }], { projection, evidence: true });
const survey = engine.buildingSite(district.city, { frame: 'district', release: 'r2', landStatus: 'empty' });
for (const profile of PROFILES) {
  const sources = [custom.source, source(profile)];
  for (const preset of PRESETS) {
    const declaration = manifest(preset, profile);
    const rules = await engine.readBuildingProgram(declaration, sources);
    const plans = await engine.compileBuildings(survey, rules, 7, { colorLimit: 1 });
    rules.dispose();
    assert.equal(plans.plans[0].height, 8);
    const colors = await engine.readPack(plans.colorSource);
    assert.deepEqual(colors.materials[plans.plans[0].wallMaterial].color.map(n => Math.round(n * 255)), [20, 167, 151]);
    const shown = new Map();
    const renderer = {
      async replaceTiles(ids, build) { for (const id of ids) shown.set(id, build(id)); },
      removeTile(id) { shown.delete(id); },
    };
    const stream = await engine.createBuildingStream(renderer, {
      scene: { ...scene, packs: [...sources, plans.colorSource] }, Buildings,
    });
    const release = engine.buildingRelease(survey, plans);
    const first = await stream.update(release, { focus: [299, 2] });
    const picked = stream.pickRay({ origin: [300, -10, 4], direction: [0, 1, 0] });
    assert.equal(picked.building.key, 'way/8');
    assert.equal(first.picks.length, 1);
    assert.equal(shown.get(picked.building.tile).expectedCost.logicalCorners, first.corners);
    await stream.update(release, { focus: [301, 2] });
    assert.equal(stream.pick([300, 5]).key, picked.building.key);
    await stream.dispose();
    assert.equal(shown.size, 0);
  }
  await assert.rejects(engine.readBuildingProgram({ ...manifest('rural', profile), rulesHash: '0' }, sources),
    e => e instanceof engine.BuildingProgramError && e.kind === 'Integrity');
}
console.log('Verified independent authored geometry and', PROFILES.length * PRESETS.length, 'regional streams');
