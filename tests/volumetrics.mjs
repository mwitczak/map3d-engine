import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import * as sdk from '../sdk/index.js';

await sdk.initialize(readFileSync(new URL('../sdk/wasm/map3d_engine_bg.wasm', import.meta.url)));
const base = JSON.parse(readFileSync(new URL('../fixtures/dynamic.json', import.meta.url), 'utf8'));
const withFrame = (effects, environment = {}) => ({
  ...base, dynamics: { ...base.dynamics, environment: { ...base.dynamics.environment, ...environment }, effects },
});
const invalid = /invalid render effects|invalid frame environment|invalid type|invalid length|trailing characters|unknown field|Volumetrics|CloudDeck/;

test('light in the air takes two strengths, a density, a direction and a range', async () => {
  for (const volumetrics of [{}, { sun: 0, lights: 4 }, { density: 0 }, { density: 0.1, anisotropy: 0.9 }, { anisotropy: 0, range: 1 }, { range: 2000 }])
    await sdk.validateFrame(withFrame({ volumetrics }));
  for (const volumetrics of [null, true, 1, [], { sun: -0.1 }, { sun: 4.1 }, { lights: 5 }, { lights: null }, { density: 0.2 }, { density: NaN },
    { anisotropy: 1 }, { anisotropy: -0.5 }, { range: 0 }, { range: Infinity }, { steps: 8 }])
    await assert.rejects(sdk.validateFrame(withFrame({ volumetrics })), invalid, JSON.stringify(volumetrics));
});

test('a deck of clouds takes three fractions, a drift and a place for its lightning', async () => {
  for (const clouds of [{}, { cover: 0 }, { cover: 1, storm: 1, flash: 1 }, { drift: -2500.5 }, { flash: 0.3, flashAt: [-900, 1200] }])
    await sdk.validateFrame(withFrame({ sky: 1 }, { clouds }));
  for (const clouds of [null, 0.6, [], { cover: 1.1 }, { storm: -0.1 }, { flash: 2 }, { flash: '1' }, { drift: NaN }, { drift: 1e8 },
    { flashAt: [1] }, { flashAt: [1, 2, 3] }, { flashAt: [0, Infinity] }, { base: 900 }])
    await assert.rejects(sdk.validateFrame(withFrame({ sky: 1 }, { clouds })), invalid, JSON.stringify(clouds));
});

test('both work with the other effects and the plain cloud fraction stays a number', async () => {
  await sdk.validateFrame(withFrame({ sky: 1, clouds: 0.5, cloudDepth: 1, volumetrics: { sun: 2 }, depthOfField: {}, autoExposure: {}, lut: 1 },
    { clouds: { cover: 0.8, storm: 0.7 }, rain: 1 }));
  await assert.rejects(sdk.validateFrame(withFrame({ clouds: { cover: 1 } })), invalid);
});
