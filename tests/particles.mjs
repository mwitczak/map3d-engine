import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { OVERLAY_LIMITS, initialize, validateFrame } from '../sdk/index.js';

await initialize(readFileSync(new URL('../sdk/wasm/map3d_engine_bg.wasm', import.meta.url)));
const base = JSON.parse(readFileSync(new URL('../fixtures/dynamic.json', import.meta.url), 'utf8'));
const check = (particles, more) => validateFrame({ ...base, dynamics: { ...base.dynamics, ...more, particles } });
const smoke = { at: [1, 2, 3], size: 1.5, color: [0.7, 0.7, 0.7] };
const spark = { at: [0, 0, 1], size: 0.1, color: [8, 3, 1], blend: 'additive' };

test('particles are optional and need only a place, a size and a colour', async () => {
  await check(undefined);
  await check([]);
  await check([smoke, spark]);
  await check([{ ...smoke, alpha: 0.3, softness: 2, blend: 'alpha' }, { ...spark, softness: 0 }]);
  await check([smoke], { decals: [{ at: [0, 0, 0], width: 1, length: 1 }] });
});

test('a particle with a wrong value is rejected', async () => {
  for (const wrong of [
    { size: 0 }, { size: -1 }, { size: 10_001 }, { alpha: 1.01 }, { softness: -1 }, { color: [-0.1, 0, 0] },
  ]) {
    await assert.rejects(check([smoke, { ...smoke, ...wrong }]), /invalid particle/, JSON.stringify(wrong));
    await assert.rejects(check([{ ...spark, ...wrong }]), /invalid particle/, JSON.stringify(wrong));
  }
  await assert.rejects(check([{ ...smoke, size: NaN }]), /expected f32/);
  await assert.rejects(check([{ ...smoke, blend: 'multiply' }]), /unknown variant/);
  await assert.rejects(check([{ ...smoke, softness: null }]), /null/);
  await assert.rejects(check([{ ...smoke, velocity: [0, 0, 1] }]), /unknown field/);
  await assert.rejects(check([{ at: [0, 0, 0], size: 1 }]), /missing field `color`/);
  await assert.rejects(check(null), /null/);
});

test('only light can be brighter than a surface', async () => {
  await assert.rejects(check([{ ...smoke, color: spark.color }]), /invalid particle/);
  await assert.rejects(check([{ ...spark, color: [8.1, 0, 0] }]), /invalid particle/);
});

test('the exported limit is the limit of the engine', async () => {
  const full = Array(OVERLAY_LIMITS.particles).fill(smoke);
  await check(full);
  await assert.rejects(check([...full, smoke]), /too many particles/);
});
