import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { bake, decision, initialize, packSource, packTile, readPack, readRegion, validateFrame } from '@map3d/engine';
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
}
