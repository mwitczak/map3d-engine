import { test, after } from 'node:test';
import { Worker } from 'node:worker_threads';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { buildingSite, buildingEntries, initialize, compileBuildings, readBuildingProgram } from '../sdk/index.js';
import { Buildings } from '../city/index.js';
import { mapBuildingEvidence as map, buildingRegister } from '../osm/index.js';
import { source, manifest } from '../buildings-pl/index.js';
import { rectangle, specimen } from '../examples/buildings/catalogue.js';

const wasm = readFileSync(new URL('../sdk/wasm/map3d_engine_bg.wasm', import.meta.url));
await initialize(wasm);
const program = await readBuildingProgram(manifest(), [source()]);
after(() => program.dispose());
const seed = 8723;
const measure = (buildings, streets = [], options) => buildingSite({ buildings, streets },
  { release: 'author/1', frame: 'fixed', ...options });
const resolve = async (...args) => (await compileBuildings(measure(...args), program, seed)).plans;
const named = plans => Object.fromEntries(plans.map(p => [p.key, p]));
const house = (i, x, y, key) => specimen(map, i, x, y, key);
const road = { line: [[-90, -6], [990, -6]] };
const row = () => Array.from({ length: 32 }, (_, i) => house(11, 243 + 9 * i, 0, 'unit' + String(i).padStart(2, '0')));

test('one continuous ridge and picking identity per dwelling across three accounting bins', async () => {
  const blocks = row();
  for (const b of blocks) delete b.evidence.roof.form;
  Object.assign(blocks[5].evidence.roof, map({ 'roof:shape': 'gabled', 'roof:material': 'copper' }).roof);
  blocks[6].evidence.roof.heightCm = { value: 274, origin: 'mapped' };
  const plans = await resolve(blocks, [road]);
  assert.deepEqual(plans, await resolve(blocks.reverse(), [road]));
  assert.equal(new Set(plans.map(p => Math.floor(p.ownerAnchorCm[0] / 25600))).size, 3);
  assert.equal(new Set(plans.map(p => p.sourceKey)).size, 32);
  assert.equal(new Set(plans.map(p => p.groups.row)).size, 1);
  assert.match(plans[0].groups.row, /^12:[0-9a-f]{64}$/);
  assert.equal(plans[0].provenance.mappedRoof, undefined);
  assert.equal(plans[5].provenance.mappedRoof, 'gabled');
  for (const p of plans) {
    assert.equal(p.archetype, 'house.row');
    assert.equal(p.roofMaterial, 'bp.copper');
    assert.equal(p.roof.height, 2.74);
    assert.deepEqual(p.roof.ridge.extent, { along: [243, 531], across: [0, 7] });
    assert.equal(p.wallHeight, plans[0].wallHeight);
  }
  assert.equal(plans[9].faces.filter(f => f.role === 'party').length, 2);
  assert.equal(plans[9].groups.frontage, plans[0].groups.frontage);
  assert(plans[0].provenance.reasons.includes('ribbon'));
  const incomplete = await resolve(blocks, [road], { complete: false });
  assert(incomplete.every(p => !p.groups.row && p.provenance.reasons.includes('context.incomplete')));
});

test('missing roof tags between contradictory members cannot erase either observation', async () => {
  const buildings = row().slice(0, 3);
  delete buildings[1].evidence.roof.form;
  buildings[2].evidence.roof.form.value = 'flat';
  const [a, b, c] = await resolve(buildings);
  assert.equal(a.groups.row, b.groups.row);
  assert.equal(c.groups.row, undefined);
  assert.equal(a.roof.shape, 'gabled');
  assert.equal(c.roof.shape, 'flat');
  buildings[1].evidence.heightCm = { value: 810, origin: 'mapped' };
  buildings[0].evidence.roof.heightCm = { value: 200, origin: 'mapped' };
  const measured = await resolve(buildings);
  assert.equal(measured[1].height, 8.1);
  assert.equal(measured[0].wallHeight, 6.1);
  for (const p of measured.slice(0, 2)) assert(Math.abs(p.plinth + p.storeyHeights.reduce((s, h) => s + h, 0) - 6.1) < 1e-8);
});

test('a shared cover never flattens a measured slope or raises a measured flat roof across an unknown address', async () => {
  const mapped = value => ({ value, origin: 'mapped' });
  for (const [flat, pitched] of [
    [{ form: mapped('flat') }, { pitchDeg10: mapped(350) }],
    [{ form: mapped('flat') }, { heightCm: mapped(220) }],
    [{ heightCm: mapped(0) }, { form: mapped('gabled') }],
    [{ pitchDeg10: mapped(0) }, { heightCm: mapped(240) }],
  ]) {
    const blocks = row().slice(0, 3);
    [flat, {}, pitched].forEach((roof, i) => { blocks[i].evidence.roof = roof; });
    const result = await resolve(blocks);
    assert.deepEqual(result, await resolve(blocks.reverse()));
    assert.equal(result[0].groups.row, result[1].groups.row);
    assert(result[0].groups.row && !result[2].groups.row);
    assert.equal(result[0].roof.height, 0);
    assert(result[2].roof.height > 0);
  }
  const [a, b] = row();
  a.evidence.roof = { form: mapped('flat'), pitchDeg10: mapped(350) };
  const [own] = await resolve([a]);
  assert.equal(own.roof.shape, 'flat');
  assert(own.provenance.reasons.includes('roof.conflict'));
  a.evidence.roof = { form: { value: 'flat', origin: 'estimated' } };
  const estimates = await resolve([a, b]);
  assert(estimates[0].groups.row && estimates.every(p => p.roof.shape === 'gabled'));
});

test('a joint survey of the eaves and top constrains the rise across an untagged neighbour', async () => {
  const measured = value => ({ value, origin: 'measured' });
  const blocks = row().slice(0, 3);
  blocks[0].evidence.wallHeightCm = measured(630);
  Object.assign(blocks[2].evidence, { wallHeightCm: measured(630), heightCm: measured(865) });
  const resolved = await resolve(blocks);
  assert(resolved.every(p => p.groups.row && p.roof.height === 2.35));
  assert.equal(resolved[0].wallHeight, 6.3);
  assert.equal(resolved[2].height, 8.65);
  assert(resolved.every(p => !p.provenance.reasons.includes('height.conflict')));
  blocks[0].evidence.heightCm = measured(888);
  const conflict = await resolve(blocks);
  assert.equal(conflict[0].roof.height, 2.58);
  assert.equal(conflict[2].roof.height, 2.35);
  assert.notEqual(conflict[0].groups.row, conflict[2].groups.row);
  delete blocks[0].evidence.heightCm;
  blocks[0].evidence.roof.heightCm = measured(246);
  const explicit = await resolve(blocks);
  assert.notEqual(explicit[0].groups.row, explicit[2].groups.row);
  assert.equal(explicit[2].roof.height, 2.35);
});

test('a short bevel nearest the road does not take the entrance from an exposed street elevation', async () => {
  const slab = house(3, 0, 0);
  slab.outer = [[0, 0], [16, 0], [16, -0.41], [56, -0.41], [56, 12], [0, 12]];
  const site = measure([slab], [road]);
  const first = site.buildings[0];
  const bevel = first.faces.find(f => f.lengthCm === 41);
  Object.assign(bevel, { streetDistanceCm: 120, facing1000: 998 });
  const [plan] = (await compileBuildings(site, program, seed)).plans;
  const front = plan.faces.find(f => f.role === 'street');
  assert.equal(first.faces[front.edge].lengthCm, 4000);
  assert(front.bands[0].pattern.some(b => b.role === 'entrance'));
  const extension = plan.faces[first.faces.findIndex(f => f.lengthCm === 1600)];
  assert.equal(extension.role, 'side');
  assert(extension.bands[0].pattern.every(b => b.role === 'window'));
  assert(plan.faces.some(f => f.role === 'end' && f.bands[0].pattern.every(b => b.role === 'blank')));
  first.faces.reverse();
  assert.deepEqual((await compileBuildings(site, program, seed)).plans, [plan]);
});

test('entrance ranking uses one contiguous exposed interval and respects explicit face roles', async () => {
  const site = measure([house(3, 0, 0)]);
  const [front, side, rear] = site.buildings[0].faces;
  assert.equal(front.lengthCm, 5600);
  // Three metres are free overall, but each gap is narrower than one bay.
  front.sharedIntervalsCm = [[3000, 5500], [100, 1600], [1500, 2900]];
  Object.assign(front, { streetDistanceCm: 100, facing1000: 1000 });
  Object.assign(side, { streetDistanceCm: 1400, facing1000: 1000 });
  const street = async () => (await compileBuildings(site, program, seed)).plans[0].faces
    .filter(f => f.role === 'street').map(f => f.edge);
  assert.deepEqual(await street(), [side.edge]);
  front.sharedIntervalsCm = [[0, 2400]];
  assert.deepEqual(await street(), [front.edge]);
  rear.roleHints = ['street'];
  assert.deepEqual(await street(), [rear.edge]);
  rear.roleHints = ['party'];
  front.roleHints = ['side'];
  assert.deepEqual(await street(), [side.edge]);
});

test('similar adjacent apartment fronts need separate estate evidence on a continuous street', async () => {
  const street = Array.from({ length: 3 }, (_, i) => ({
    key: 'front/' + i, outer: rectangle(22 * i, 0, 22, 12),
    evidence: map({ building: 'apartments', 'building:levels': 4 }),
  }));
  const row = await resolve(street, [road]);
  assert(row.every(p => p.archetype === 'historic.main' && p.context === 'core' && !p.groups.estate));
  const mixed = street.map((b, i) => ({ ...b, evidence: map({ 'building:levels': 4,
    building: ['commercial;apartments', 'apartments;commercial', 'retail;apartments'][i] }) }));
  const stores = await resolve(mixed, [road]);
  assert(stores.every(p => p.archetype === 'historic.main'));
  assert(stores.at(-1).provenance.reasons.includes('shopfront'));
  for (const b of street) b.evidence.roof.form = { origin: 'mapped', value: 'flat' };
  const blocks = await resolve(street, [road]);
  assert(blocks.every(p => p.groups.estate && p.archetype === 'panel.low'));
  assert.equal(new Set(blocks.map(p => p.groups.estate)).size, 1);
});

test('estimated levels and blended heights alone cannot form an estate', async () => {
  const blocks = Array.from({ length: 3 }, (_, i) => ({
    key: 'free/' + i, outer: rectangle(31 * i, 0, 22, 12),
    evidence: { ...map({ building: 'yes' }), levels10: { origin: 'estimated', value: 40 },
      heightCm: { origin: 'derived', value: 1230 } },
  }));
  assert((await resolve(blocks)).every(p => !p.groups.estate));
  for (const b of blocks) b.evidence.heightCm.origin = 'measured';
  assert((await resolve(blocks)).every(p => p.groups.estate));
});

test('mixed heights can share one construction family, bounded by barriers and component span', async () => {
  const blocks = Array.from({ length: 12 }, (_, i) => house(3 + i % 2, 0, 45 * i, 'apt/' + i));
  const school = house(21, 67, 45, 'way/189');
  const gym = house(22, 67, 63, 'relation/189');
  const plans = named(await resolve([...blocks, school, gym]));
  assert.equal(plans['way/189'].archetype, 'public.school');
  assert.equal(plans['way/189'].groups.estate, undefined);
  assert.equal(plans['relation/189'].archetype, 'public.gym');
  assert.equal(plans['relation/189'].groups.campus, plans['way/189'].groups.campus);
  assert(plans['way/189'].groups.campus);
  assert.equal(plans['apt/0'].context, 'estate');
  assert.equal(plans['apt/0'].template.split('.').at(-1), plans['apt/1'].template.split('.').at(-1));
  assert.equal(plans['apt/0'].groups.estate, plans['apt/1'].groups.estate);
  assert.notEqual(plans['apt/0'].groups.estate, plans['apt/11'].groups.estate);
  const split = await resolve(blocks.slice(0, 2), [{ line: [[-50, 25], [70, 25]] }]);
  assert(split.every(p => !p.groups.estate));
});

test('yard membership crosses a rendering owner, never a barrier, and is limited to six auxiliaries', async () => {
  const dwelling = house(10, 271, 0, 'way/80');
  const barn = house(14, 302, 22, 'way/81');
  const [a, b] = await resolve([dwelling, barn], [road]);
  assert.equal(a.archetype, 'house.barn');
  assert.equal(b.archetype, 'farm.barn');
  assert.equal(b.context, 'village');
  assert.notEqual(Math.round(a.ownerAnchorCm[0] / 60000), Math.round(b.ownerAnchorCm[0] / 60000));
  assert(a.groups.yard);
  assert.equal(a.groups.yard, b.groups.yard);
  const parcels = [{ key: 'front', outer: rectangle(269, -2, 30, 55) },
    { key: 'back', outer: rectangle(299, -2, 40, 55) }];
  const split = measure([dwelling, barn], [road], { parcels });
  assert.equal(split.pairs[0].attributes.sameParcel, false);
  const across = await resolve([dwelling, barn], [road], { parcels });
  assert(across.every(p => p.groups.yard === a.groups.yard));
  const separated = await resolve([barn, dwelling], [road], { barriers: [{ kind: 'canal', line: [[295, -30], [295, 60]] }] });
  assert(separated.every(p => !p.groups.yard));
  const sheds = Array.from({ length: 8 }, (_, i) => house(16, 236 + i * 11, 17, 'shed/' + i));
  const plans = await resolve([dwelling, ...sheds], [road]);
  assert.equal(plans.filter(p => p.groups.yard).length, 7);
});

test('a garage cluster cannot turn a low shed into its dwelling or an urban anchor into a barn', async () => {
  const garages = Array.from({ length: 3 }, (_, i) => ({
    key: 'unit/' + i, outer: rectangle(i * 5, 18, 4, 7), evidence: map({ building: 'garage' }),
  }));
  async function anchor(building, height, levels, open = false) {
    const home = { key: 'anchor', outer: rectangle(0, 0, 14, 9),
      evidence: map({ building, height, 'building:levels': levels }) };
    const site = measure([home, ...garages], [road]);
    Object.assign(site.buildings[0].context, open ? { coverage1000: 70, neighbourCount: 5 }
      : { coverage1000: 260, neighbourCount: 25 });
    const [plan] = (await compileBuildings(site, program, seed)).plans;
    assert.equal(plan.key, 'anchor');
    return plan;
  }
  assert.equal((await anchor('yes', 3, 1)).groups.yard, undefined);
  assert.equal((await anchor('residential', 16, 5)).groups.yard, undefined);
  const urban = await anchor('yes', 6, 1), rural = await anchor('yes', 6, 1, true);
  const mapped = await anchor('house', 6, 1);
  assert.equal(mapped.groups.yard, urban.groups.yard);
  assert.notEqual(mapped.context, 'village');
  assert(urban.groups.yard);
  assert.equal(urban.groups.yard, rural.groups.yard);
  assert.notEqual(urban.context, 'village');
  assert.equal(rural.context, 'village');
  for (const p of [urban, rural]) assert.notEqual(p.archetype, 'farm.barn');
});

test('verified parcel outlines resolve ambiguous auxiliaries on a separate authored rural transect', async t => {
  // The homes are offset toward the eastern boundary of each lot. Alternate lots have
  // sheds close to the upstream home. No parcel key is supplied on a feature.
  const buildings = [], parcels = [], expected = [];
  for (let i = 0; i < 12; ++i) {
    const x = 33 * i, anchor = 'home/' + i;
    parcels.push({ key: 'lot/' + i, outer: rectangle(x, -2, 33, 75) });
    buildings.push(house(12, x + 17, 0, anchor));
    for (let j = 0; j < 2; ++j) {
      const shed = 'annex/' + i + '/' + j;
      buildings.push(house(16, x + (j ? 20 : 2), 17 + 10 * j, shed));
      expected.push([anchor, shed]);
    }
  }
  const tally = async parcels => {
    const results = named(await resolve(buildings, [road], { parcels }));
    return expected.filter(([home, shed]) => results[home].groups.yard && results[home].groups.yard === results[shed].groups.yard).length;
  };
  const without = await tally(), withLots = await tally(parcels);
  t.diagnostic('Matched auxiliaries ' + without + ' → ' + withLots + ' of ' + expected.length);
  assert(without < withLots);
  assert.equal(withLots, 24);
  const lot = { key: 'hole', outer: rectangle(0, 0, 16, 16), holes: [rectangle(4, 4, 1, 1)] };
  const building = house(7, 1, 1);
  const parcel = p => measure([building], [], { parcels: [p] }).buildings[0].context.parcel;
  assert.equal(parcel(lot), undefined);
  assert.equal(parcel({ key: 'cut', outer: [[0, 0], [4, 0], [4, 5], [5, 5], [5, 0], [16, 0], [16, 16], [0, 16]] }), undefined);
});

test('known parcel precision admits rounded boundaries but never picks between overlapping lots', () => {
  const b = { ...house(7, 0, 0), outer: rectangle(0, 0, 9.02, 12) };
  const lot = { key: 'survey', outer: rectangle(-2, -2, 10.95, 18) };
  const match = (parcelToleranceCm, parcels = [lot]) =>
    measure([b], [], { parcels, parcelToleranceCm }).buildings[0].context.parcel;
  assert.equal(match(), undefined);
  assert.equal(match(6), undefined);
  assert.equal(match(7), lot.key);
  assert.equal(match(15, [lot, { ...lot, key: 'duplicate' }]), undefined);
  assert.equal(match(15, [{ ...lot, holes: [rectangle(2, 2, 3, 3)] }]), undefined);
  for (const n of [-1, 51, 7.5]) assert.throws(() => match(n), /parcel coordinate tolerance/);
});

test('a rear wing shares a court, and register releases are verified before using dates or era codes', async () => {
  const court = await resolve([house(0, 0, 0), house(1, 0, 15)], [road]);
  assert(court[0].groups.court);
  assert.equal(court[0].groups.court, court[1].groups.court);
  assert.equal(court[1].archetype, 'historic.rear');
  const source = 'survey/2026-03';
  const blocks = [{ source, way: { deltas: [2, 7], h: [0, 142], u: [1, 2], e: [21, 31] }, relation: { deltas: [2], f: [3] } }];
  const records = buildingRegister(blocks, { source, eras: { 31: 'postwar' } });
  assert.deepEqual(records['way/2'], { source, use: 1 });
  assert.deepEqual(records['relation/2'], { source, floors: 3 });
  assert.equal(records['way/9'].era, 'postwar');
  assert.throws(() => buildingRegister(blocks, { source: 'other' }), /release/);
  assert.throws(() => buildingRegister([{ source, way: { deltas: [1], f: [] } }], { source }), /columns/);
  assert.equal(map({ start_date: '1984-02-31' }).year, undefined);
  assert.equal(map({ start_date: 'before 1940', construction_date: '1908' }).year.value, 1908);
  const b = { ...house(3, 0, 0), evidence: map({ building: 'yes', start_date: '2019' }, records['way/9']) };
  const [p] = await resolve([b]);
  assert.equal(p.provenance.registerSource, source);
  assert.equal(p.provenance.registerEra, 'postwar');
  assert.equal(p.provenance.year.value, 2019);
  assert(!p.provenance.reasons.includes('postwar'));
  await assert.rejects(resolve([b], [], { registerStatus: 'empty' }), /register provenance/);
});

test('one worker, multiple workers and the synchronous host share canonical decisions and materials', async () => {
  const input = row().slice(0, 4).concat(house(22, 290, 22), house(21, 290, 50));
  const site = measure(input, [road]);
  const expected = await compileBuildings(site, program, seed);
  const sdk = new URL('../sdk/index.js', import.meta.url).href;
  const code = [
    "import { parentPort, workerData as d } from 'node:worker_threads';",
    'import * as sdk from ' + JSON.stringify(sdk) + ';',
    'await sdk.initialize(d.wasm);',
    'const p = await sdk.readBuildingProgram(d.manifest, d.sources);',
    'parentPort.postMessage(await sdk.compileBuildings(d.site, p, d.seed));',
    'p.dispose();',
  ].join('\n');
  const run = site => new Promise((ok, fail) => {
    const workerData = { site, wasm, seed, manifest: manifest(), sources: [source()] };
    new Worker(new URL('data:text/javascript,' + encodeURIComponent(code)), { workerData }).once('message', ok).once('error', fail);
  });
  const results = await Promise.all([run(site), run(measure(input.reverse(), [road]))]);
  for (const plans of results) assert.deepEqual(plans, expected);
});

test('measured slopes and bearings win over irregular and flat defaults, while a derived rise never propagates', async () => {
  const block = house(3, 0, 0);
  block.evidence.roof = { directionDeg10: { value: 0, origin: 'mapped' } };
  const [directed] = await resolve([block]);
  assert(directed.roof.height > 0);
  assert.equal(directed.roof.direction, 0);
  const x = house(12, 0, 0);
  x.outer = [[0, 0], [24, 0], [24, 4], [4, 4], [4, 15], [0, 15]];
  x.evidence.roof = { pitchDeg10: { value: 370, origin: 'mapped' } };
  const [measured] = await resolve([x]);
  assert(!measured.provenance.reasons.includes('roof.irregular'));
  assert(Math.abs(measured.roof.height - 2 * Math.tan(37 * Math.PI / 180)) < 1e-6);
  const group = row().slice(0, 3);
  const clean = await resolve(group, [road]);
  group[0].evidence.roof.heightCm = { value: 955, origin: 'derived' };
  const estimated = await resolve(group, [road]);
  assert.deepEqual(estimated.map(p => p.roof), clean.map(p => p.roof));
});

test('a measured pitch survives wing decomposition and the final shared ridge direction', async () => {
  const slope = Math.tan(37 * Math.PI / 180);
  const verify = async (buildings, run, tolerance = 1e-6) => {
    const site = measure(buildings);
    const compiled = await compileBuildings(site, program, seed);
    if (tolerance > 1e-6 && process.env.BUILDING_DECISIONS) {
      const input = JSON.stringify({ manifest: manifest(), sources: [source()], site, seed });
      const native = JSON.parse(execFileSync(process.env.BUILDING_DECISIONS, { input }));
      assert(Math.abs(native.plans[0].roof.height - compiled.plans[0].roof.height) < 1e-8);
      assert.deepEqual(native.revision, compiled.revision);
    }
    const entries = buildingEntries(site, compiled);
    const roofs = new Buildings({ buildings: entries }).meshes('trial').filter(m => m.id.endsWith('/roof'));
    assert.equal(roofs.length, buildings.length);
    for (const { roof } of entries) assert(Math.abs(roof.height - run * slope) < tolerance);
    for (const mesh of roofs) for (let i = 0; i < mesh.indices.length; i += 3) {
      const [[x, y, z], [a, b, c], [d, e, f]] = mesh.indices.slice(i, i + 3).map(n => mesh.vertices[n]);
      const det = (a - x) * (e - y) - (b - y) * (d - x);
      assert(det > 0);
      const u = ((c - z) * (e - y) - (b - y) * (f - z)) / det;
      const v = ((a - x) * (f - z) - (c - z) * (d - x)) / det;
      assert(Math.abs(Math.hypot(u, v) - slope) < tolerance);
    }
    return compiled.plans;
  };
  const angle = { value: 370, origin: 'measured' };
  // The long side of the bounding rectangle is horizontal, but both
  // 16 m outside walls facing east and west are longer than any other edge.
  const outline = [[0, 0], [13, 1], [24, 0], [24, 16], [13, 15], [0, 16]];
  for (const [value, run] of [['along', 12], ['across', 8]]) {
    const b = { ...house(12, 0, 0), outer: outline };
    b.evidence.roof = { form: { value: 'gabled', origin: 'mapped' }, pitchDeg10: angle, orientation: { value, origin: 'mapped' } };
    await verify([b], run);
  }
  for (const [outer, holes, run] of [
    [[[0, 0], [24, 0], [24, 4], [4, 4], [4, 15], [0, 15]], [], 2],
    [[[0, 0], [24, 0], [24, 8], [16, 8], [16, 22], [8, 22], [8, 8], [0, 8]], [], 4],
    [rectangle(0, 0, 24, 24), [rectangle(8, 8, 8, 8)], 4],
  ]) {
    const b = { ...house(12, 0, 0), outer, holes };
    b.evidence.roof = { form: { value: 'hipped', origin: 'mapped' }, pitchDeg10: angle };
    await verify([b], run);
    const rotate = ring => ring.map(([x, y]) => [x * 0.8 - y * 0.6, x * 0.6 + y * 0.8]);
    await verify([{ ...b, outer: rotate(outer), holes: holes.map(rotate) }], run, 0.001);
    b.evidence.roof.heightCm = { value: 249, origin: 'mapped' };
    assert.equal((await resolve([b]))[0].roof.height, 2.49);
  }
  const homes = row().slice(0, 4);
  for (const [i, home] of homes.entries()) home.outer = rectangle(i * 6, 0, 6, 11);
  homes[2].evidence.roof.pitchDeg10 = angle;
  const plans = await verify(homes, 5.5);
  assert(plans.every(p => p.groups.row === plans[0].groups.row && p.roof.ridge.extent));
});

test('the register source covers every height, angle, colour and material observation', async () => {
  const b = house(3, 0, 0);
  const record = value => ({ value, origin: 'register', source: 'survey/3' });
  for (const [prefix, key, value] of [['roof', 'heightCm', 100], ['roof', 'pitchDeg10', 100], ['roof', 'directionDeg10', 0],
    ['roof', 'orientation', 'along'], ['roof', 'form', 'flat'], ['roof', 'color', '#103'], ['wall', 'material', 'brick'],
    ['wall', 'color', '#237'], ['', 'minHeightCm', 100], ['', 'roofLevels10', 10], ['', 'minLevel10', 10]]) {
    const input = structuredClone(b);
    (prefix ? input.evidence[prefix] : input.evidence)[key] = record(value);
    const [plan] = await resolve([input]);
    assert.equal(plan.provenance.registerSource, 'survey/3');
    await assert.rejects(resolve([input], [], { registerStatus: 'missing' }), /register provenance/);
    input.evidence.year = { ...record(1980), source: 'survey/2' };
    await assert.rejects(resolve([input]), /register provenance/);
  }
});
