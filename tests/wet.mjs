import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import * as sdk from '../sdk/index.js';

await sdk.initialize(readFileSync(new URL('../sdk/wasm/map3d_engine_bg.wasm', import.meta.url)));
const base = JSON.parse(readFileSync(new URL('../fixtures/dynamic.json', import.meta.url), 'utf8'));
const withWeather = (environment, effects = {}) => ({
  ...base, dynamics: { ...base.dynamics, environment: { ...base.dynamics.environment, ...environment }, effects },
});

test('puddles and ice are optional fractions', async () => {
  for (const environment of [{}, { puddles: 0 }, { puddles: 1, wetness: 1, rain: 1 }, { iceCover: 0.4 }, { puddles: 0.5, iceCover: 1 }])
    await sdk.validateFrame(withWeather(environment));
  for (const field of ['puddles', 'iceCover'])
    for (const bad of [-0.1, 1.01, null, '1', NaN])
      await assert.rejects(sdk.validateFrame(withWeather({ [field]: bad })), /invalid frame environment|invalid type/, `${field} ${bad}`);
});

test('the wet mirror takes any height and the shelter a checked range', async () => {
  for (const effects of [{ wetMirror: 0 }, { wetMirror: -12.5, mirror: 3 }, { weatherShelter: 1 }, { weatherShelter: 80, wetMirror: 61.2, reflections: 1 }])
    await sdk.validateFrame(withWeather({ wetness: 1, puddles: 0.6 }, effects));
  for (const weatherShelter of [0, -5, 10_001, null, '80', true, NaN])
    await assert.rejects(sdk.validateFrame(withWeather({}, { weatherShelter })), /invalid render effects|invalid type/, String(weatherShelter));
  for (const wetMirror of [null, '0', Infinity])
    await assert.rejects(sdk.validateFrame(withWeather({}, { wetMirror })), /invalid render effects|invalid type/, String(wetMirror));
});
