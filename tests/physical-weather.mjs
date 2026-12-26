import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { CAPABILITIES, initialize, limitFrame, validateFrame } from '../sdk/index.js';
import {
  windVelocity, advanceOffset, extinctionPerM, precipitationRate,
  physicalEnvironment, stageFrame, conditions,
} from '../kit/index.js';

const make = () => {
  const now = conditions({ season: 'summer', hour: 12, weather: 'rain' }, { latitude: 0.6 });
  const environment = physicalEnvironment(now.environment, {
    seed: 42, windEN: [5, 0], mistOffsetEN: [600, 0], rainRate: precipitationRate(0.0006, 1800),
    mist: [{ baseZ: 22, scaleM: 60, sigmaPerM: extinctionPerM(500, 0.05) }],
    layers: [{ kind: 'cumulus', baseZ: 650, topZ: 1600, cover: 0.6, tau: 6, offsetEN: [600, 0] }],
  });
  return stageFrame({ now, environment, time: 120, aspect: 1.5, eye: [0, -50, 20], target: [0, 0, 1] });
};

test('SI conversion, wind wrap and replay from a saved displacement', () => {
  const rad = Math.PI / 180;
  const before = windVelocity(5, 359 * rad), after = windVelocity(5, rad);
  const [x, y] = advanceOffset([0, 0], before, after, 120);
  assert.ok(Math.abs(x) < 1e-10 && Math.abs(y + 600 * Math.cos(rad)) < 1e-10);
  assert.deepEqual(windVelocity(0, 2), [0, 0]);
  const checkpoint = advanceOffset([30, 2], [5, 0], [5, 0], 60);
  const final = advanceOffset(checkpoint, [5, 0], [9, -1], 60);
  assert.deepEqual(final, [750, -28]);
  assert.deepEqual(advanceOffset(JSON.parse(JSON.stringify(checkpoint)), [5, 0], [9, -1], 60), final);
  assert.ok(Math.abs(extinctionPerM(500, 0.05) - 0.00599146) < 1e-8);
  assert.ok(Math.abs(precipitationRate(0.0006, 1800) * 3_600_000 - 1.2) < 1e-10);
  for (const bad of [() => windVelocity(-1, 0), () => windVelocity(0, NaN),
      () => advanceOffset([0, 1], [1, 2], [0, Infinity], 1), () => advanceOffset([0, 0], [1, 2], [0, 0], -1),
      () => extinctionPerM(100), () => extinctionPerM(0, 0.05), () => precipitationRate(1, 0)])
    assert.throws(bad, RangeError);
});

test('V2 tier selection preserves physical state and strips no invalid weather silently', () => {
  assert.ok(CAPABILITIES.includes('weatherV2'));
  assert.throws(() => stageFrame({ eye: [0,0,1], target: [0,0,0], environment: { medium: null } }), /medium/);
  const frame = make();
  assert.equal(frame.dynamics.version, 2);
  const { medium, wetness, ...retained } = frame.dynamics.environment;
  assert.equal(medium.timeS, 120);
  assert.deepEqual(medium.mistOffsetEN, [600, 0]);
  assert.equal(medium.sampleIndex, 7200);
  assert.equal(wetness, 0.9);
  for (const key of ['rain', 'snow', 'heightFog', 'clouds', 'atmosphere']) assert.ok(!(key in retained));
  for (const [name, quality] of [['low', 'fast'], ['medium', 'fast'], ['high', 'volume'], ['ultra', 'volume']]) {
    const { dynamics } = limitFrame(name, frame);
    assert.deepEqual(dynamics.environment.medium, { ...medium, quality });
    assert.equal(dynamics.effects.precipitation, quality === 'fast' ? 1 : 2);
    assert.equal(dynamics.effects.sky, 1);
  }
  assert.equal(medium.quality, undefined);
  medium.quality = 'fast';
  assert.equal(limitFrame('ultra', frame).dynamics.environment.medium.quality, 'fast');
  frame.dynamics.effects.cloudDepth = 0;
  assert.throws(() => limitFrame('medium', frame), /Legacy/);
});

test('physical weather snapshots round trip through WASM validation', async () => {
  await initialize(readFileSync(new URL('../sdk/wasm/map3d_engine_bg.wasm', import.meta.url)));
  const frame = make();
  for (const name of ['low', 'medium', 'high', 'ultra'])
    await validateFrame(JSON.parse(JSON.stringify(limitFrame(name, frame))));
  const m = frame.dynamics.environment.medium;
  for (const pair of [[0], [1e13, 0], [0, Infinity], null]) {
    const invalid = structuredClone(frame);
    invalid.dynamics.environment.medium.mistOffsetEN = pair;
    await assert.rejects(validateFrame(invalid));
  }
  for (const bad of [NaN, Infinity, -1, 1.1]) {
    m.layers[0].cover = bad;
    await assert.rejects(validateFrame(frame));
  }
});

test('V2 validates cloud thickness and bounds both layer lists during decoding', async () => {
  await initialize(readFileSync(new URL('../sdk/wasm/map3d_engine_bg.wasm', import.meta.url)));
  const frame = make();
  const medium = frame.dynamics.environment.medium;
  const low = medium.layers[0];
  low.topZ = 650.05;
  await assert.rejects(validateFrame(frame));
  low.topZ = 650.1;
  const sheet = baseZ => ({ kind: 'sheet', baseZ, topZ: baseZ + 100, cover: 0.3, tau: 1 });
  medium.layers.push(sheet(1500), sheet(2500));
  medium.mist.push({ ...medium.mist[0] });
  await validateFrame(frame);
  medium.layers.push(sheet(3500));
  await assert.rejects(validateFrame(frame));
  medium.layers.pop();
  medium.mist.push({ ...medium.mist[0] });
  await assert.rejects(validateFrame(frame));
});
