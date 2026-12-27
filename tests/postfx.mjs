import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import * as sdk from '../sdk/index.js';

await sdk.initialize(readFileSync(new URL('../sdk/wasm/map3d_engine_bg.wasm', import.meta.url)));
const base = JSON.parse(readFileSync(new URL('../fixtures/dynamic.json', import.meta.url), 'utf8'));
const withEffects = effects => ({ ...base, dynamics: { ...base.dynamics, effects } });
const invalid = /invalid render effects|invalid type|unknown field|RenderEffects|DepthOfField|AutoExposure/;

async function options(name, good, bad) {
  for (const value of good) await sdk.validateFrame(withEffects({ [name]: value }));
  for (const value of bad)
    await assert.rejects(sdk.validateFrame(withEffects({ [name]: value })), invalid, `${name} ${JSON.stringify(value)}`);
}

test('depth of field takes a focus, a radius and two falloffs', () => options('depthOfField',
  [{}, { focus: 40 }, { radius: 0 }, { focus: 0.5, radius: 32, nearFalloff: 0.05, farFalloff: 20 }],
  [null, 8, { focus: 0 }, { focus: -3 }, { focus: NaN }, { radius: 32.5 }, { radius: -1 }, { nearFalloff: 0 }, { farFalloff: 30 }, { blur: 2 }]));

test('automatic exposure takes a speed, limits, a compensation and two shares', () => options('autoExposure',
  [{}, { speed: 0 }, { speed: 20, minEv: -8, maxEv: 8 }, { minEv: 0, maxEv: 0 }, { compensation: -1.5 }, { low: 0, high: 1 }],
  [null, true, { speed: -1 }, { speed: Infinity }, { minEv: 3 }, { maxEv: 9 }, { compensation: 5.5 }, { low: 0.9 }, { high: 0 }, { ev: 1 }]));

test('the colour table strength is a fraction', () => options('lut', [0, 0.4, 1], [-0.1, 1.1, null, '1', 'warm']));

test('sun veil is an optional fraction on either sky', async () => {
  await options('sunVeil', [0, 0.25, 0.5, 1], [-0.1, 1.1, null, '1', true, Infinity]);
  const frame = withEffects({ sunVeil: 0.5, sky: 1 });
  const { sunAzimuth, sunElevation, daylight, night } = frame.dynamics.environment;
  frame.dynamics.version = 2;
  frame.dynamics.environment = { sunAzimuth, sunElevation, daylight, night, wetness: 0, medium: { quality: 'volume' } };
  await sdk.validateFrame(frame);
});

test('createLut builds a neutral table with red running fastest', () => {
  const { size, data } = sdk.createLut();
  assert.equal(size, 16);
  assert.equal(data.length, 4 * 16 ** 3);
  const entry = (r, g, b) => [...data.subarray(4 * (r + 16 * (g + 16 * b)), 4 * (r + 16 * (g + 16 * b)) + 4)];
  assert.deepEqual(entry(15, 0, 0), [1, 0, 0, 1]);
  assert.deepEqual(entry(0, 15, 0), [0, 1, 0, 1]);
  assert.deepEqual(entry(0, 0, 15), [0, 0, 1, 1]);
  assert.deepEqual(entry(3, 6, 9), [3 / 15, 6 / 15, 9 / 15, 1].map(Math.fround));
});

test('createLut applies a colour function, limits its result and rejects anything else', () => {
  const { data } = sdk.createLut(2, ([r, g, b]) => [2 * r, g - 1, 0.5 + 0 * b]);
  assert.deepEqual([...data.subarray(0, 8)], [0, 0, 0.5, 1, 1, 0, 0.5, 1]);
  for (const size of [0, 1, 65, 16.5, '16', NaN]) assert.throws(() => sdk.createLut(size), /size in 2\.\.64/, String(size));
  assert.throws(() => sdk.createLut(4, 'warm'), /colour function/);
  for (const bad of [() => 1, () => [0, 0], () => [0, 0, NaN], () => undefined]) assert.throws(() => sdk.createLut(4, bad), /three colour values/);
});
