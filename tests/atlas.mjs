import assert from 'node:assert/strict';
import test from 'node:test';
import {
  bake, CAPABILITIES, createBuildingBuilder, createBuildingStream, createGeometryMeter, estimateTileBytes,
  loadScene, packSource, packTile, readPack, resolveTier, tierRendererOptions,
} from './support/wasm.mjs';

const pageBytes = 349524;
const digest = '2'.repeat(64), other = 'a'.repeat(64);
const white = { color: [1, 1, 1], roughness: 0.6, metallic: 0 };
const pack = { format: 1, version: '1', id: 'repairs', models: {},
  materials: { patch: white, wall: white, stripe: white }, finishes: { patch: 'asphalt', stripe: 'wornAsphalt' },
  atlasV1: { patch: { sha256: digest }, stripe: { sha256: digest }, wall: { sha256: other } },
  skyVisibility: { wall: 0.4 } };
const source = await packSource(JSON.stringify(pack));
const mesh = { id: 'road', material: 'patch', vertices: [[0, 0, 0], [1, 0, 0], [0, 1, 0]],
  indices: [0, 1, 2], uv: [[0, 1], [1, 1], [0.125, 0.25]] };
const tile = { id: 'block', meshes: [mesh], instances: [] };
const scene = { format: 1, generator: 1, seed: 1, materials: {}, models: {}, packs: [source], tiles: [tile] };

test('only winning materials reserve layers, once per digest and before any streamed tiles', async () => {
  assert(CAPABILITIES.includes('atlasV1'));
  assert.deepEqual((await readPack(source)).atlasV1, pack.atlasV1);
  const meter = await createGeometryMeter(scene, { atlasBudgetBytes: pageBytes * 2 - 1 });
  try {
    assert.equal(meter.atlasPages, 2);
    assert.equal(meter.atlasBytes, 2 * pageBytes);
    const [error] = meter.validate();
    assert.deepEqual([error.code, error.severity, error.packId, error.material, error.sha256],
      ['atlasBudget', 'error', 'repairs', 'wall', other]);
    assert.deepEqual([error.usedBytes, error.neededBytes, error.totalBytes], [pageBytes, pageBytes, 2 * pageBytes - 1]);
    assert.throws(() => meter.measure(tile), e => String(e) === error.message);
  } finally { meter.dispose(); }
  const override = await packSource(JSON.stringify({ format: 1, version: '1', id: 'plain', models: {}, materials: { wall: white } }), 5);
  const resolved = await createGeometryMeter({ ...scene, packs: [override, source] }, { atlasBudgetBytes: pageBytes });
  try {
    assert.equal(resolved.atlasBytes, pageBytes);
    assert.deepEqual(resolved.validate([tile]), []);
  } finally { resolved.dispose(); }
  const plain = await createGeometryMeter(scene, { atlas: false });
  try {
    assert.equal(plain.atlasBytes, 0);
    assert.deepEqual(plain.validate([tile]), []);
  } finally { plain.dispose(); }
});

test('tier caps count mip bytes independently of the tile cache', async () => {
  for (const [tier, mib] of Object.entries({ low: 1, medium: 4, high: 8, ultra: 16 })) {
    assert.equal(tierRendererOptions(tier).atlasBudgetBytes, mib * 1024 ** 2);
  }
  const custom = resolveTier('low', { renderer: { atlasBudgetBytes: pageBytes } });
  assert.equal(tierRendererOptions(custom).atlasBudgetBytes, pageBytes);
  assert.throws(() => resolveTier('high', { renderer: { atlasBudgetBytes: -1 } }), /atlasBudgetBytes/);
  await assert.rejects(createGeometryMeter(scene, { atlasBudgetBytes: 2 ** 32 }), /atlasBudgetBytes/);
  const materials = {}, atlasV1 = {};
  for (let i = 0; i < 33; i++) {
    materials[i] = white;
    atlasV1[i] = { sha256: i.toString(16).padStart(64, '0') };
  }
  const large = await packSource(JSON.stringify({ format: 1, id: 'layers', version: '1', materials, atlasV1, models: {} }));
  const meter = await createGeometryMeter({ ...scene, packs: [large] }, tierRendererOptions('ultra'));
  try {
    const [limit] = meter.validate();
    assert.deepEqual([limit.code, limit.material, limit.pages, limit.limit], ['atlasPageLimit', '32', 33, 32]);
  } finally { meter.dispose(); }
});

test('building meters use the scene budget and allow the same base finishes', async () => {
  const renderer = { replaceTiles() {}, removeTile() {} };
  const Buildings = class {};
  await assert.rejects(createBuildingBuilder({ scene, Buildings, atlasBudgetBytes: -1 }), /atlasBudgetBytes/);
  const options = { scene, Buildings, atlasBudgetBytes: pageBytes };
  await assert.rejects(createBuildingStream(renderer, options), /repairs\/wall needs/);
  const stream = await createBuildingStream(renderer, { ...options, atlas: false });
  await stream.dispose();
});

test('packed coordinates follow creases without changing the base header or vertex cost', async () => {
  const meter = await createGeometryMeter(scene);
  const { uv, ...base } = mesh;
  const plain = { ...tile, meshes: [base] };
  const header = packed => {
    const length = new DataView(packed).getUint32(4, true);
    return JSON.parse(new TextDecoder().decode(new Uint8Array(packed, 8, length)));
  };
  try {
    assert.equal(meter.atlasBudgetBytes, 4 * 1024 ** 2);
    const packed = packTile(tile);
    const text = '{"id":"block","meshes":[{"id":"road","material":"patch","vertices":3,"indices":3}],"instances":[]}';
    const length = Math.ceil(text.length / 4) * 4;
    const original = new ArrayBuffer(8 + length + 48);
    const words = new DataView(original);
    new Uint8Array(original).set(new TextEncoder().encode('M3T1'));
    words.setUint32(4, length, true);
    new Uint8Array(original, 8).set(new TextEncoder().encode(text.padEnd(length, ' ')));
    base.vertices.flat().forEach((value, i) => words.setFloat32(8 + length + i * 4, value, true));
    base.indices.forEach((value, i) => words.setUint32(8 + length + 36 + i * 4, value, true));
    assert.deepEqual(packTile(plain), original);
    assert.equal(header(packed).meshes[0].uv, true);
    const view = new DataView(packed, packed.byteLength - 8 * uv.length);
    assert.deepEqual(uv.flat().map((_, i) => view.getFloat32(i * 4, true)), uv.flat());
    assert.equal(estimateTileBytes(tile) - estimateTileBytes(plain), 8 * uv.length);
    assert.equal(meter.measure(plain).gpuBytes, 3 * 28);
    assert.equal(meter.measure(packed).gpuBytes, 3 * 28);
    assert.deepEqual(meter.measureParts(packed, [[1, 0]]).cost, meter.measure(tile));
    assert.deepEqual(await bake(scene), await bake({ ...scene, tiles: [plain] }));
    const together = packTile({ ...tile, meshes: [mesh, { ...base, id: 'edge', creases: Array(3).fill([1, 2, 3, 4]) }] });
    assert.deepEqual(new Uint8Array(together.slice(-24)), new Uint8Array(packed.slice(-24)));
    assert.deepEqual(meter.validate([tile, packed, together]), []);
    const bad = packed.slice(0);
    new DataView(bad).setFloat32(bad.byteLength - 4, Infinity, true);
    const reports = meter.validate([bad, packed.slice(0, -1), tile]);
    assert.deepEqual(reports.map(p => [p.tileIndex, p.code]), [[0, 'invalidUv'], [1, 'invalidTile']]);
    assert.equal(reports[0].vertex, 2);
    assert.match(reports[1].message, /truncated/);
  } finally { meter.dispose(); }
});

test('the meter groups conflicting UV uses and reports the same reason as measurement', async () => {
  const meter = await createGeometryMeter(scene);
  try {
    const blend = { material: 'stripe', weights: [1, 0, 0.5] };
    const clash = { ...tile, meshes: ['b', 'a', 'c'].map(id => ({
      ...mesh, id, blend, ageing: 0.4, creases: Array(3).fill([0, 0, 0, 0]),
    })) };
    const reports = meter.validate([packTile(clash)]).filter(p => p.code === 'unsupportedAtlas');
    assert.deepEqual(reports.map(p => [p.material, p.reason]), [
      ['patch', 'blend'], ['stripe', 'blend'], ['patch', 'creases'], ['patch', 'ageing'],
    ]);
    for (const p of reports) assert.deepEqual([p.tileId, p.meshId, p.count, p.packId], ['block', 'a', 3, 'repairs']);
    const first = { ...tile, meshes: [{ ...mesh, blend }] };
    assert.throws(() => meter.measure(first), e => String(e) === meter.validate([first])[0].message);
    const mixed = { ...tile, meshes: [
      { ...mesh, id: 'a', uv: [], blend }, { ...mesh, id: 'b', uv: [] },
      { ...mesh, id: 'c', uv: [[0, 0], [1, NaN], [1, 0]] }, { ...mesh, id: 'd', ageing: 1 },
    ] };
    assert.deepEqual(meter.validate([mixed]).map(p => [p.meshId, p.code, p.reason, p.count]), [
      ['a', 'invalidUv', undefined, 2], ['c', 'invalidUv', undefined, 1],
      ['a', 'unsupportedAtlas', 'blend', 1], ['a', 'unsupportedAtlas', 'blend', 1],
      ['d', 'unsupportedAtlas', 'ageing', 1],
    ]);
    for (const uv of [null, [], [[1, 0]], [[0, 0], [0, 1], [1]], [[0, 0], [1, NaN], [1, 0]], [[0, 0], [1, 2], [1, 0]]]) {
      const bad = { ...tile, meshes: [{ ...mesh, uv }] };
      assert.throws(() => packTile(bad), /uv pair/);
      const [issue] = meter.validate([bad]);
      assert.deepEqual([issue.code, issue.tileId, issue.meshId, issue.vertices], ['invalidUv', 'block', 'road', 3]);
    }
  } finally { meter.dispose(); }
});

test('manifest errors identify unsupported channels, non-local IDs and malformed digests', async () => {
  for (const [atlasV1, why] of [
    [{ patch: { sha256: digest, shape: true } }, /masked colour.*shape/],
    [{ missing: { sha256: digest } }, /unknown material missing/],
    [{ patch: { sha256: other.toUpperCase() } }, /lowercase/],
  ]) {
    const bad = await packSource(JSON.stringify({ ...pack, atlasV1 }));
    await assert.rejects(readPack(bad), why);
  }
});

test('the scene helper forwards assets separately and retains coordinates in edits', async () => {
  for (const atlas of [false, new Map([[digest, new Uint8Array(256 * 256 * 4)]])]) {
    const calls = [];
    await loadScene({ load: (...args) => calls.push(args), addTile: part => calls.push(part) },
      { packs: [source], atlas, tiles: [tile] });
    assert.deepEqual(calls[0][0].tiles, []);
    assert(!Object.hasOwn(calls[0][0], 'atlas'));
    assert.equal(calls[0][1].atlas, atlas);
    assert.deepEqual(calls[1].packed, packTile(tile));
  }
});
