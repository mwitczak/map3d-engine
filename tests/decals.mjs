import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { OVERLAY_LIMITS, initialize, validateFrame } from '../sdk/index.js';

await initialize(readFileSync(new URL('../sdk/wasm/map3d_engine_bg.wasm', import.meta.url)));
const base = JSON.parse(readFileSync(new URL('../fixtures/dynamic.json', import.meta.url), 'utf8'));
const check = decals => validateFrame({ ...base, dynamics: { ...base.dynamics, decals } });
const mark = { at: [1, 2, 0], width: 2, length: 4 };

test('decals are optional and need only a place and a size', async () => {
  await validateFrame(base);
  await check(undefined);
  await check([]);
  await check([mark]);
  await check([
    { ...mark, shape: 'rectangle', color: [0.9, 0.9, 0.8], softness: 0.1 },
    { ...mark, shape: 'ellipse', softness: 1, alpha: 0.6, bias: 0 },
    { ...mark, shape: 'track', width: 0.2, yaw: -2.5, normal: [0.1, 0, 3], bias: 0.05 },
  ]);
});

test('a decal with a wrong value is rejected', async () => {
  for (const wrong of [
    { width: 0 }, { length: -1 }, { length: 10_001 }, { alpha: 1.01 }, { softness: 2 }, { bias: -0.1 },
    { color: [0, 0, 1.5] }, { normal: [0, 0, 0] },
  ]) await assert.rejects(check([mark, { ...mark, ...wrong }]), /invalid decal/, JSON.stringify(wrong));
  await assert.rejects(check([{ ...mark, yaw: NaN }]), /expected f32/);
  await assert.rejects(check([{ ...mark, at: [Infinity, 0, 0] }]), /expected f32/);
  await assert.rejects(check([{ ...mark, at: [1, 2] }]), /length|array/);
  await assert.rejects(check([{ ...mark, shape: 'star' }]), /unknown variant/);
  await assert.rejects(check([{ ...mark, size: 1 }]), /unknown field/);
  await assert.rejects(check([{ at: [0, 0, 0], width: 1 }]), /missing field `length`/);
  await assert.rejects(check(null), /null/);
});

test('the exported limit is the limit of the engine', async () => {
  const full = Array(OVERLAY_LIMITS.decals).fill(mark);
  await check(full);
  await assert.rejects(check([...full, mark]), /too many decals/);
});
