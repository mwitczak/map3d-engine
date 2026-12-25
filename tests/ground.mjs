import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { initialize, packTile, validateFrame } from '../sdk/index.js';
import { limitFrame, listTiers } from '../sdk/tiers.js';

await initialize(readFileSync(new URL('../sdk/wasm/map3d_engine_bg.wasm', import.meta.url)));
const mesh = blend => ({ id: 'a/edge', material: 'grass', vertices: [[0, 0, 0], [1, 0, 0], [0, 1, 0]], indices: [0, 1, 2], ...blend && { blend } });
const tile = blend => ({ id: 'a', meshes: [mesh(blend), { ...mesh(), id: 'a/plain' }], instances: [] });

test('packTile puts the weights of a blend at the end', () => {
  const packed = packTile(tile({ material: 'soil', weights: [0, 0.25, 1] })), view = new DataView(packed);
  assert.deepEqual([0, 1, 2].map(i => view.getFloat32(packed.byteLength - 12 + 4 * i, true)), [0, 0.25, 1]);
  const header = JSON.parse(new TextDecoder().decode(new Uint8Array(packed, 8, view.getUint32(4, true))));
  assert.equal(header.meshes[0].blend, 'soil');
  assert.ok(!('blend' in header.meshes[1]));
  // A tile without a blend is as long as the header, its positions and its indices.
  const plain = packTile(tile()), length = new DataView(plain).getUint32(4, true);
  assert.equal(plain.byteLength, 8 + length + 2 * (3 * 12 + 3 * 4));
});

test('packTile rejects weights that do not fit', () => {
  for (const weights of [[0, 1], [0, 1, 1, 1]]) assert.throws(() => packTile(tile({ material: 'soil', weights })), /one weight per vertex in a\/edge/);
  for (const wrong of [-0.1, 1.1, NaN, null, '1']) assert.throws(() => packTile(tile({ material: 'soil', weights: [0, wrong, 1] })), /weight/, String(wrong));
});

test('contact shade is a strength from 0 to 1 that every tier keeps valid', async () => {
  const base = JSON.parse(readFileSync(new URL('../fixtures/dynamic.json', import.meta.url), 'utf8'));
  const frame = groundContact => ({ ...base, dynamics: { ...base.dynamics, effects: { groundContact } } });
  for (const value of [0, 0.5, 1]) await validateFrame(frame(value));
  for (const wrong of [-0.1, 1.1, null, '1']) await assert.rejects(validateFrame(frame(wrong)), undefined, String(wrong));
  for (const { name } of listTiers()) await validateFrame(limitFrame(name, frame(1)));
});
