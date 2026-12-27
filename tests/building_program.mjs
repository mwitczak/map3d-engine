import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import * as engine from '../sdk/index.js';
import { author } from '../examples/buildings/author.js';
import harbour from '../fixtures/harbour.json' with { type: 'json' };

const { readBuildingProgram, compileBuildings, BuildingProgramError, buildingSite, packSource } = engine;
await engine.initialize(readFileSync(new URL('../sdk/wasm/map3d_engine_bg.wasm', import.meta.url)));
const { manifest, source } = await author(engine, harbour);
const site = buildingSite(harbour.city, { release: 'v1', frame: 'site' });

test('an authored waterfront compiles without a regional package and matches the native decisions', async () => {
  const p = await readBuildingProgram(manifest, [source]);
  const result = await compileBuildings(site, p, 7);
  const [court, shed, raised] = result.plans;
  assert.equal(court.panelSeed, 1805387044);
  assert.equal(court.groups.pier, '4:0,0');
  assert.equal(court.wallMaterial, 'render');
  assert.equal(court.roof.height, 2.86);
  assert.equal(court.roof.break.run, 0.2);
  assert.equal(court.faces.filter(f => f.role === 'court').length, 4);
  assert.equal(shed.archetype, 'shed');
  assert.equal(raised.minHeight, 3);
  assert.equal(raised.roof.break.rise, 0.65);
  if (process.env.BUILDING_DECISIONS) {
    const input = JSON.stringify({ manifest, sources: [source], site, seed: 7 });
    assert.deepEqual(JSON.parse(execFileSync(process.env.BUILDING_DECISIONS, { input })), result);
  }
  assert.deepEqual(await compileBuildings({ ...site, buildings: [...site.buildings].reverse() }, p, 7), result);
  await assert.rejects(compileBuildings(site, p, 2 ** 32), /u32/);
  const invalid = structuredClone(site);
  invalid.buildings[0].year = { value: 1997, origin: 'register' };
  await assert.rejects(compileBuildings(invalid, p), e => e.kind === 'Evidence' && /provenance/.test(e));
  p.dispose();
  p.dispose();
  await assert.rejects(compileBuildings(site, p), /live building/);
});

test('format, hash, registry, dimension, weight, grid and bounds failures remain distinguishable', async () => {
  for (const [field, value] of [['packHash', '0'], ['rulesHash', '0'], ['minEngine', '9.0.0'], ['format', 2], ['profile', 'other']]) {
    await assert.rejects(readBuildingProgram({ ...manifest, [field]: value }, [source]), e =>
      e instanceof BuildingProgramError && e.kind === 'Integrity');
  }
  for (const [edit, reason] of [
    [r => r.classes.push(r.classes[0]), /duplicate identifier/],
    [r => r.contexts[0].oops = true, /unknown field/],
    [r => r.classes[1].randomKey = r.classes[0].randomKey, /random key/],
    [r => r.templates.shed.levelRange = [4, 1], /interval/],
    [r => r.templates.shed.roofs[0].weight = 0, /weight sum/],
    [r => r.templates.shed.walls[0].weight = -1, /invalid value/],
    [r => r.templates.courtyard.roofs[0].value.break.run1000 = 690, /roof break/],
    [r => r.templates.courtyard.bands[0].pattern[0].opening.widthCm = 390, /opening/],
    [r => r.templates.courtyard.bands[0].pattern[0].opening.heightCm = 310, /opening/],
    [r => r.templates.courtyard.bands[0].pattern[0].opening.grid = 'missing', /grid/],
    [r => r.templates.courtyard.attachments[0].material = 'missing', /unresolved building material/],
    [r => r.templates.courtyard.attachments[0].anchor = 'ridge', /incompatible anchor/],
    [r => r.templates.courtyard.attachments.find(a => a.op === 'stack').offsetCm = [0, 0, 30], /support/],
    [r => r.templates.courtyard.attachments[0].id = 'mapped/mock', /reserved attachment/],
    [r => r.templates.courtyard.bands[0].pattern[0].attachment = 'ghost', /bay attachment/],
    [r => r.templates.courtyard.bands[0].pattern[0].role = 'blank', /bay attachment/],
    [r => r.templates.courtyard.attachments[0].maxCount = 512, /512/],
    [r => r.templates.courtyard.bands = Array(25).fill(r.templates.courtyard.bands[0]), /limit/],
    [r => r.classes[0].terms = Array(65).fill(r.classes[0].terms[0]), /score terms/],
    [r => { for (let i = 0; i < 8; ++i) r.classes[0].eligible = { op: 'not', term: r.classes[0].eligible }; }, /nesting/],
    [r => r.palettes.harbour[0].value = 'harbour', /unresolved/],
  ]) {
    const data = structuredClone(harbour);
    edit(data.program);
    const { manifest: bad } = await author(engine, data);
    await assert.rejects(readBuildingProgram(bad, [source]), reason);
  }
  const duplicate = await packSource(manifest.rules.replace('"thresholds":{}', '"thresholds":{"x":2,"x":1}'));
  await assert.rejects(readBuildingProgram({ ...manifest, rules: duplicate.text, rulesHash: duplicate.sha256 }, [source]), /duplicate registry/);
});

test('service models reject invalid tapers and missing materials before tile assembly', async () => {
  for (const change of [{ taper: -1 }, { material: 'unresolved' }]) {
    const data = structuredClone(harbour);
    data.pack.models.fan = { parts: [{ shape: 'box', material: 'render', center: [0, 0, 1.5], size: [1, 1, 1],
      yaw: 0, tilt: 0, repeat: 1, taper: 1, ...change }] };
    const op = Object.values(data.program.templates).flatMap(t => t.attachments).find(a => a.op === 'roofBox');
    op.model = 'fan';
    const custom = await author(engine, data);
    await assert.rejects(readBuildingProgram(custom.manifest, [custom.source]), /attachment model/);
  }
});

test('renaming public classes, templates and materials leaves selections and independent slots stable', async () => {
  const changes = [['courtyard', 'inland'], ['render', 'paper'], ['quay', 'inlet'], ['loft', 'living'], ['pier', 'block']];
  const rename = data => JSON.parse(changes.reduce((s, [a, b]) => s.replaceAll('"' + a + '"', '"' + b + '"'), JSON.stringify(data)));
  const compile = async data => {
    const { manifest, source } = await author(engine, data);
    const p = await readBuildingProgram(manifest, [source]);
    const plans = (await compileBuildings(site, p, 9876543)).plans;
    p.dispose();
    return plans.map(({ provenance: { programDigest, ...provenance }, ...plan }) => ({ ...plan, provenance }));
  };
  assert.deepEqual(await compile(rename(harbour)), rename(await compile(harbour)));
});

test('preloaded exact colours retain their finish and streaming quantization reports its approximation', async () => {
  const s = structuredClone(site);
  s.buildings[0].wall.color = { value: '#12ae34', origin: 'mapped' };
  s.buildings[0].roof.color = { value: '#a34', origin: 'mapped' };
  const p = await readBuildingProgram(manifest, [source]);
  const bank = await compileBuildings(s, p, 7, { colorLimit: 2 });
  const pack = await engine.readPack(bank.colorSource);
  const [plan] = bank.plans;
  assert.deepEqual(pack.materials[plan.wallMaterial].color.map(n => Math.round(n * 255)), [18, 174, 52]);
  assert.equal(pack.finishes[plan.wallMaterial], 'plaster');
  assert.equal(pack.finishes[plan.roofMaterial], 'tiles');
  assert.deepEqual(pack.materials[plan.roofMaterial].color.map(n => Math.round(n * 255)), [170, 51, 68]);
  const streamed = await compileBuildings(s, p, 7);
  assert(!streamed.colorSource);
  assert(streamed.plans[0].provenance.reasons.includes('color.quantized:#a34'));
  assert.equal(streamed.plans[0].roofMaterial, 'tile');
  p.dispose();
});

test('a bounded anchor counts auxiliary members, with a span over all of their corners', async () => {
  const data = structuredClone(harbour);
  data.program.groups = [{
    id: 'pier', randomKey: 4, mode: 'anchorAssignment', maxSpanCm: 2000, maxMembers: 1,
    anchor: { op: 'eq', field: 'type', value: 'warehouse' }, member: { op: 'eq', field: 'type', value: 'shed' },
  }];
  const { manifest: custom } = await author(engine, data);
  const p = await readBuildingProgram(custom, [source]);
  const volume = (x, type) => ({
    key: 'lot/' + x, outer: [[x, 0], [x + 5, 0], [x + 5, 6], [x, 6]], evidence: { attributes: { type } },
  });
  const result = async locations => {
    const buildings = [volume(0, 'warehouse'), ...locations.map(x => volume(x, 'shed'))];
    const site = buildingSite({ buildings }, { release: 'r', frame: 'metric' });
    return (await compileBuildings(site, p)).plans.filter(q => q.groups.pier).map(q => q.key);
  };
  assert.deepEqual(await result([25]), []);
  assert.deepEqual(await result([25, 12, 6]), ['lot/0', 'lot/6']);
  p.dispose();
});

test('quantization excludes matching colours from unrelated sources, and the bank preserves oriented finishes', async () => {
  const other = await packSource(JSON.stringify({
    id: 'vehicles', version: '1', format: 1, models: {},
    materials: { livery: { color: [0, 0, 1], roughness: 0.9, metallic: 0 } }, finishes: { livery: 'plaster' },
  }), 1);
  const c = structuredClone(site);
  c.buildings[0].wall.color = { value: '#0000ff', origin: 'mapped' };
  const without = await readBuildingProgram(manifest, [source]);
  const withOther = await readBuildingProgram(manifest, [other, source]);
  const a = await compileBuildings(c, without, 7), b = await compileBuildings(c, withOther, 7);
  assert.deepEqual(a.plans, b.plans);
  assert.notDeepEqual(a.revision.sources, b.revision.sources);
  assert.equal((await compileBuildings(c, withOther, 7, { colorLimit: 1 })).plans[0].wallMaterial, 'mapped.render.0000ff');
  without.dispose();
  withOther.dispose();

  const data = structuredClone(harbour);
  data.pack.finishes.tile = 'planks';
  data.pack.rows = { tile: 90 };
  data.pack.weather = { wet: ['tile'], snow: [] };
  const custom = await author(engine, data);
  c.buildings[0].roof.color = { value: '#124', origin: 'mapped' };
  const p = await readBuildingProgram(custom.manifest, [custom.source]);
  const result = await compileBuildings(c, p, 7, { colorLimit: 2 });
  const pack = await engine.readPack(result.colorSource);
  assert.equal(pack.rows[result.plans[0].roofMaterial], 90);
  assert.deepEqual(pack.weather.wet, [result.plans[0].roofMaterial]);
  p.dispose();
});
