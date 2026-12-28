import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { packTile, validateFrame } from './support/wasm.mjs';
import { limitFrame, listTiers } from '../sdk/tiers.js';

const mesh = blend => ({ id: 'a/edge', material: 'grass', vertices: [[0, 0, 0], [1, 0, 0], [0, 1, 0]], indices: [0, 1, 2], ...blend && { blend } });
const tile = blend => ({ id: 'a', meshes: [mesh(blend), { ...mesh(), id: 'a/plain' }], instances: [] });

test('packTile puts the weights of a blend at the end', () => {
  const packed = packTile(tile({ material: 'soil', weights: [0, 0.25, 1] })), view = new DataView(packed);
  assert.deepEqual([0, 1, 2].map(i => view.getFloat32(packed.byteLength - 12 + 4 * i, true)), [0, 0.25, 1]);
  const header = JSON.parse(new TextDecoder().decode(new Uint8Array(packed, 8, view.getUint32(4, true))));
  assert.equal(header.meshes[0].blend, 'soil');
  assert.ok(!('blend' in header.meshes[1]));
  const plain = packTile(tile()), length = new DataView(plain).getUint32(4, true);
  assert.equal(plain.byteLength, 8 + length + 2 * (3 * 12 + 3 * 4));
});

test('ageing is a bounded mesh header field with a byte-identical neutral default', () => {
  const withAge = ageing => packTile({ ...tile(), meshes: [{ ...mesh(), ageing }, tile().meshes[1]] });
  assert.deepEqual(withAge(0), packTile(tile()));
  const packed = withAge(0.625), length = new DataView(packed).getUint32(4, true);
  const header = JSON.parse(new TextDecoder().decode(new Uint8Array(packed, 8, length)));
  assert.equal(header.meshes[0].ageing, 0.625);
  assert.ok(!('ageing' in header.meshes[1]));
  assert.equal(packed.byteLength, 8 + length + 2 * (3 * 12 + 3 * 4));
  for (const bad of [null, true, '1', NaN, Infinity, -0.1, 1.1])
    assert.throws(() => withAge(bad), /Invalid ageing in a\/edge/);
});

test('packTile puts light at the end and checks its cells', () => {
  const light = { at: [-3, 7], columns: 3, rows: 1, ground: [1.5, null, -2], walls: Array.from({ length: 9 }, (_, i) => i), sky: Array(36).fill(128) };
  const plain = packTile(tile()), packed = packTile({ ...tile(), light }), view = new DataView(packed);
  const start = 8 + view.getUint32(4, true) + plain.byteLength - 8 - new DataView(plain).getUint32(4, true);
  assert.equal(packed.byteLength, start + 12 + 48);
  assert.deepEqual([0, 4, 8].map(i => view.getFloat32(start + i, true)), [1.5, NaN, -2]);
  assert.deepEqual([...new Uint8Array(packed, start + 12)], [...light.walls, ...light.sky, 0, 0, 0]);
  const header = JSON.parse(new TextDecoder().decode(new Uint8Array(packed, 8, view.getUint32(4, true))));
  assert.deepEqual(header.light, { at: [-3, 7], columns: 3, rows: 1 });
  for (const [bad, message] of [[{ columns: 4 }, /every cell/], [{ sky: Array(35).fill(1) }, /every cell/], [{ ground: [1, 2, NaN] }, /Invalid ground/],
    [{ walls: Array(9).fill(256) }, /Invalid light/], [{ walls: Array(9).fill(0.5) }, /Invalid light/]])
    assert.throws(() => packTile({ ...tile(), light: { ...light, ...bad } }), message);
});

test('packTile puts creases after the weights', () => {
  const creases = [[-1, 5, 99, Infinity], [0, 4, 99, 1], [3, 1, 99, 0]];
  const wall = { ...tile().meshes[0], id: 'a/wall', creases };
  const both = { ...tile({ material: 'soil', weights: [0, 0.25, 1] }), id: 'a' };
  both.meshes.unshift(wall);
  const packed = packTile(both), view = new DataView(packed);
  const read = (from, count) => Array.from({ length: count }, (_, i) => view.getFloat32(from + 4 * i, true));
  assert.deepEqual(read(packed.byteLength - 48, 12), creases.flat());
  assert.deepEqual(read(packed.byteLength - 60, 3), [0, 0.25, 1]);
  const pack = wrong => () => packTile({ id: 'a', instances: [], meshes: [{ ...wall, creases: wrong }] });
  assert.throws(pack(creases.slice(1)), /one crease per vertex in a\/wall/);
  assert.throws(pack([[0, 0, 0], creases[1], creases[2]]), /four distances in a\/wall/);
  for (const wrong of [NaN, null, '1']) assert.throws(pack([[0, wrong, 0, 0], creases[1], creases[2]]), /Invalid crease in a\/wall/, String(wrong));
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
