import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { initialize, validateFrame } from '../sdk/index.js';

await initialize(readFileSync(new URL('../sdk/wasm/map3d_engine_bg.wasm', import.meta.url)));
const base = JSON.parse(readFileSync(new URL('../fixtures/dynamic.json', import.meta.url), 'utf8'));
const check = giProbes => validateFrame({
  ...base, dynamics: { ...base.dynamics, effects: { ...base.dynamics.effects, giProbes } },
});

test('light probes take a switch or settings, which are all optional', async () => {
  for (const value of [undefined, false, true, {}, { intensity: 0 }, { intensity: 1, nightBoost: 4, radius: 256 },
    { nightBoost: 0, radius: 16 }]) await check(value);
});

test('light probes with a wrong value are rejected', async () => {
  for (const wrong of [
    { intensity: -0.1 }, { intensity: 1.1 }, { nightBoost: -1 }, { nightBoost: 4.1 }, { radius: 15 }, { radius: 257 },
  ]) await assert.rejects(check(wrong), /invalid render effects/, JSON.stringify(wrong));
  await assert.rejects(check({ intensity: NaN }), /expected f32/);
  await assert.rejects(check({ strength: 1 }), /unknown field/);
  for (const wrong of [1, 'on', [1]]) await assert.rejects(check(wrong), /a boolean or GiProbes object/, JSON.stringify(wrong));
});
