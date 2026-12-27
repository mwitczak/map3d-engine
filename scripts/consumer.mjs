import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { Buildings, Streets, flatGround } from '@map3d/city';
import { bake, compileFoliage, decision, initialize, packSource, packTile, readFoliage, readPack, readRegion, unpackFoliage, validateFrame } from '@map3d/engine';
import { Tiles, broadleafTree, clump, coniferTree, deciduous, evergreen, frame, house, reeds, shrub, withDistance } from '@map3d/kit';
import { PRESETS, PROFILES, assetUrl, manifest, source as trees } from '@map3d/trees-pl';
import { manifest as roads } from '@map3d/roads-pl';
import { desert } from './region.js';

if (isMainThread) {
  const mesh = { id: 'm/雪', material: 'clay', vertices: [[0, 0, 0], [1.1, 0, 0], [0, 2, 0.3]], indices: [0, 1, 2] };
  const encode = item => packTile({ id: 'island', meshes: [item], instances: [] });
  const buffer = encode(mesh);
  const bytes = new DataView(buffer);
  assert.equal(bytes.getUint32(0), 0x4d335431);
  const length = bytes.getUint32(4, true);
  assert.equal(length % 4, 0);
  const header = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 8, length)));
  assert.deepEqual(header.meshes, [{ ...mesh, vertices: 3, indices: 3 }]);
  assert.equal(buffer.byteLength, 8 + length + 48);
  assert.equal(bytes.getFloat32(8 + length + 12, true), Math.fround(1.1));
  assert.equal(bytes.getUint32(buffer.byteLength - 4, true), 2);
  for (const i of [-1, 0.5, 2 ** 32, NaN])
    assert.throws(() => encode({ ...mesh, indices: [0, 1, i] }), /Invalid index/);
  for (const p of [[1], [1, null, 2], [Infinity, 0, 0], [1e55, 0, 0]])
    assert.throws(() => encode({ ...mesh, vertices: [p] }), /position|coordinates/);

  const bad = new Uint8Array([0]);
  const failed = await Promise.allSettled([initialize(bad), initialize(bad)]);
  assert.ok(failed.every(r => r.status === 'rejected' && r.reason instanceof WebAssembly.CompileError));
  assert.equal(failed[0].reason, failed[1].reason);
}
await initialize(readFileSync('node_modules/@map3d/engine/wasm/map3d_engine_bg.wasm'));

if (isMainThread) {
  const plain = color => ({ color, roughness: 0.9, metallic: 0 });
  const pack = {
    format: 1, id: 'kit.woods', version: '1.0.0', minEngine: '0.4.0',
    materials: { bark: plain([0.3, 0.25, 0.2]), maple: plain([0.3, 0.4, 0.15]), larch: plain([0.2, 0.3, 0.2]), rush: plain([0.4, 0.5, 0.2]) },
    cards: { maple: deciduous([[0.7, 0.3, 0.05]]), larch: evergreen(), rush: reeds() },
    models: {
      ...withDistance({
        maple: broadleafTree(1, { bark: 'bark', leaves: 'maple', width: 9, low: 0.2, sprays: 40, size: 4 }),
        larch: coniferTree(2, { bark: 'bark', needles: 'larch', width: 6, low: 0.1, whorls: 8, each: 5, thick: 0.4 }),
      }, [{ from: 100, every: 2, grow: 1.4 }]),
      bush: shrub(3, 'maple'), rushes: clump('rush', 2, 2),
    },
  };
  const read = await readPack(await packSource(JSON.stringify(pack)));
  assert.deepEqual(Object.keys(read.cards), ['larch', 'maple', 'rush']);
  assert.equal(read.models.maple.distant.model, 'maple/1');
  const tiles = new Tiles(50);
  tiles.plant('maple', [3, 4, 0], 0.4, [1, 1, 1]); tiles.plant('rushes', [9, 4, 0], 0, [1, 1, 1]);
  house(tiles.at(20, 20), frame([20, 20, 0], 0.3), { w: 10, d: 8, tall: 3, pitch: 1, wall: 'larch', roof: 'bark' });
  const baked = await bake({ format: 1, generator: 1, seed: 1, packs: [await packSource(JSON.stringify(pack))], materials: {}, models: {}, tiles: tiles.list('kit') });
  assert.ok(baked.byteLength > 0 || baked.length > 0);
}

if (isMainThread) {
  const materials = Object.fromEntries(['plaster', 'brick', 'tile', 'slate', 'glass', 'stone'].map(id => [id, { color: [0.5, 0.45, 0.4], roughness: 0.9, metallic: 0 }]));
  const architecture = {
    wallPalette: ['plaster'], facades: { brick: 'brick' }, roofMaterials: { chimney: 'brick' },
    flatRoof: 'slate', pitchedRoof: 'tile', glazing: 'glass', trim: 'stone',
    balconyKinds: ['apartments'], balconyEvery: 2, balconyDepth: 0.9, bayWidth: 3.6, storeyHeight: 3.2,
    windowWidth: 1.9, windowHeight: 2, sillHeight: 0.7, roofSlope: 0.5,
  };
  const streets = {
    sidewalk: 'stone', road: 'slate', kerb: 'stone', lane: 'plaster', crossing: 'plaster', cycleway: 'tile',
    sidewalkWidth: 2, kerbWidth: 0.2, kerbHeight: 0.12, lineWidth: 0.16, dashLength: 3, dashGap: 4.5,
    crossingWidth: 4, stripeWidth: 0.5, stripeGap: 0.5, junctionClearance: 0.6,
  };
  const pack = { format: 1, id: 'city.quarter', version: '1.0.0', minEngine: '0.4.0', materials, models: {}, architecture, streets };
  const source = await packSource(JSON.stringify(pack));
  const city = {
    buildings: [{ key: 'mill', outer: [[0, 0], [12, 0], [12, 9], [0, 9]], levels: 3, kind: 'apartments', facade: 'brick', roof: { shape: 'gabled' } }],
    streets: [{ key: 'main', line: [[-20, -8], [30, -8]], width: 7, walks: { left: 2, right: 2 }, lanes: { forward: 1, backward: 1 } }],
    crossings: [{ at: [10, -8] }],
  };
  const read = await readPack(source);
  const meshes = new Buildings(city, read.architecture).meshes('quarter');
  assert.deepEqual(meshes.map(m => m.id.split('/').slice(3).join('/')), ['walls', 'roof', 'windows', 'trim', 'balconies']);
  const ways = new Streets(city, read.streets).meshes('quarter', { ground: flatGround([-50, -50], [50, 50]), margin: 60 });
  assert.deepEqual([...new Set(ways.map(m => m.id.split('/').at(-1)))].sort(), ['asphalt', 'crossing', 'lane', 'sidewalk', 'stone', 'street-edge']);
  const { rules, patterns: markings } = roads('compact');
  const paint = { symbols: [{ code: rules.bus, direction: 1, derived: false, kind: 'legend', offset: 1.75, at: [0, -8] }] };
  const marked = new Streets({ streets: [{ ...city.streets[0], paint }] }, { ...read.streets, markings });
  assert.ok(marked.meshes('lane', { ground: flatGround([-50, -50], [50, 50]) }).some(m => m.id.endsWith('/symbol')));
  meshes.push(...ways);
  const baked = await bake({ format: 1, generator: 1, seed: 1, packs: [source], materials: {}, models: {}, tiles: [{ id: 'quarter', meshes, instances: [] }] });
  assert.ok(baked.byteLength > 0 || baked.length > 0);
}

function work(scene) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL(import.meta.url), { workerData: scene });
    worker.once('message', resolve);
    worker.once('error', reject);
    worker.once('exit', code => { if (code) reject(new Error('worker exit ' + code)); });
  });
}

function sameChoices(actual, expected) {
  assert.deepEqual(actual, expected, 'generator decision changed');
}

async function portable(scene) {
  const [expected, geometry] = JSON.parse(execFileSync(process.argv[2], {
    input: JSON.stringify(scene), encoding: 'utf8', maxBuffer: 32 * 1024 * 1024,
  }));
  const choices = [];
  for (const tile of scene.tiles) {
    for (const i of tile.instances) {
      for (const d of ['scale', 'yaw']) choices.push(await decision(scene.seed, i.id, d));
    }
  }
  sameChoices(choices, expected);
  if (choices.length) {
    choices[0] ^= 1;
    assert.throws(() => sameChoices(choices, expected), /generator decision changed/);
  }
  const vertices = await bake(scene);
  assert.equal(geometry.length, vertices.length);
  for (let i = 0; i < vertices.length; i++)
    assert.ok(Math.abs(geometry[i] - vertices[i]) <= 0.0005, 'geometry drift at ' + i);
  return vertices;
}

if (!isMainThread) {
  parentPort.postMessage(await bake(workerData));
} else {
  const hello = JSON.parse(readFileSync('hello.json', 'utf8'));
  const frame = JSON.parse(readFileSync('frame.json', 'utf8'));
  assert.equal(frame.camera.fovY, 0.8);
  const dynamic = JSON.parse(readFileSync('dynamic.json', 'utf8'));
  await validateFrame(frame);
  await validateFrame(dynamic);
  const { dynamics } = dynamic;
  await validateFrame({ ...dynamic, dynamics: { ...dynamics, tilts: { 'mobile/7': [0.2, -0.1] } } });
  await assert.rejects(validateFrame({ ...dynamic, dynamics: { ...dynamics, version: 2 } }),
    e => String(e).includes('unsupported dynamics version'));
  await assert.rejects(validateFrame({ ...dynamic, actors: [] }),
    e => String(e).includes('unknown signal actor'));
  await assert.rejects(validateFrame({ ...dynamic, tick: 2 ** 32 }),
    e => String(e).includes('u32'));
  for (const [invalid, reason] of [
    [[1, dynamics.environment, {}], 'FrameDynamics object'],
    [{ ...dynamics, tilts: { missing: [0, 0] } }, 'unknown tilt actor'],
    [{ ...dynamics, tilts: { 'mobile/7': [null, 0] } }, 'expected f32'],
    [{ ...dynamics, tilts: null }, 'registry with unique IDs'],
    [{ ...dynamics, environment: [1.5, 0.25, 0.8, 0, 0.4, 0.2, 0] }, 'Environment object'],
    [{ ...dynamics, signals: { 'mobile/7': [true, true, true, false, -1] } }, 'Signals object'],
  ]) {
    await assert.rejects(validateFrame({ ...dynamic, dynamics: invalid }),
      e => String(e).includes(reason));
  }
  dynamics.environment.rain = Infinity;
  await assert.rejects(validateFrame(dynamic), e => String(e).includes('expected f32'));
  assert.ok((await portable(hello)).length > 0);
  const source = await packSource(readFileSync('dunes.json', 'utf8'));
  const plain = await readPack(source);
  assert.equal(plain.minEngine, '0.3.0');
  const future = await packSource(JSON.stringify({ ...plain, minEngine: '999.0.0' }));
  await assert.rejects(readPack(future), error => String(error).includes('requires engine 999.0.0'));
  assert.equal(plain.streets, undefined);
  assert.deepEqual(plain.finishes, { sand: 'grain', leaf: 'foliage' });
  const streets = {
    road: 'sand', kerb: 'wood', sidewalk: 'sand', lane: 'flower', crossing: 'wood',
    sidewalkWidth: 1.5, kerbWidth: 0.1, kerbHeight: 0.08,
    lineWidth: 0.2, dashLength: 2, dashGap: 2, crossingWidth: 3,
    stripeWidth: 0.4, stripeGap: 0.6, junctionClearance: 0,
  };
  const styled = await packSource(JSON.stringify({ ...plain, streets }));
  assert.deepEqual((await readPack(styled)).streets, streets);
  const overflow = await packSource(source.text.replace('0.95', '1e39'));
  await assert.rejects(readPack(overflow), e => String(e).includes('nonfinite pack number'));
  const invalid = await packSource(JSON.stringify({ ...plain, streets: { ...streets, stripeWidth: 0 } }));
  await assert.rejects(readPack(invalid), e => String(e).includes('invalid street dimension'));
  await assert.rejects(readPack({ ...styled, sha256: 'wrong' }), e => String(e).includes('incorrect pack hash'));
  const oasis = await readRegion(source, 'oasis');
  const arid = await readRegion(source, 'plain');
  assert.equal(oasis.biome, arid.biome);
  assert.equal(oasis.terrain, arid.terrain);
  assert.equal(oasis.placements.open, arid.placements.open);
  assert.equal(oasis.placements.bank, 'palm');
  assert.equal(arid.placements.bank, 'cactus');
  assert.equal(arid.placements.pool, undefined);
  assert.equal(oasis.placements.pool, 'spring');
  await assert.rejects(readRegion(source, 'missing'), e => String(e).includes('unknown regional preset'));
  await assert.rejects(readRegion(source, ''), /region name/);
  const scene = desert(source, oasis);
  const baseline = await portable(scene);
  assert.deepEqual(await bake(desert(styled, await readRegion(styled, 'oasis'))), baseline);
  const reversed = structuredClone(scene);
  reversed.tiles.reverse();
  reversed.tiles[0].id = 'alias';
  const single = await work(scene);
  const parallel = await Promise.all([work(reversed), work(scene)]);
  for (const output of [single, ...parallel])
    assert.deepEqual(new Uint8Array(output.buffer), new Uint8Array(baseline.buffer));
  const dry = await bake(desert(source, arid));
  assert.notDeepEqual(dry, baseline);
  assert.deepEqual(await bake(scene), baseline);
  await assert.rejects(bake({ ...scene, packs: [{ ...source, sha256: 'wrong' }] }),
    e => String(e).includes('incorrect pack hash'));
  await assert.rejects(decision(-1, 'a', 'b'), /expected u32/);

  for (const profile of PROFILES) for (const preset of PRESETS) {
    const plants = manifest(preset, profile);
    const { rules } = await readFoliage(plants);
    assert.deepEqual(plants.sources, [{ sha256: trees(profile).sha256, priority: 0 }]);
    for (const { role, bytes } of plants.atlas.assets) assert.equal(readFileSync(assetUrl(role, profile)).length, bytes);
    const site = { id: 'wood', revision: '1', terrainRevision: '1', originId: 'guest', bounds: [0, 0, 128, 128], stands: [{ key: 'w', role: rules.habitats[0].role, rings: [[[0, 0], [128, 0], [128, 128], [0, 128]]] }] };
    const { bytes, count } = await compileFoliage(site, plants, 5);
    assert.ok(count > 50);
    assert.equal((await unpackFoliage(bytes)).plants.length, count);
  }
}
