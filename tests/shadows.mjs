import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import * as sdk from '../sdk/index.js';

await sdk.initialize(readFileSync(new URL('../sdk/wasm/map3d_engine_bg.wasm', import.meta.url)));
const base = JSON.parse(readFileSync(new URL('../fixtures/dynamic.json', import.meta.url), 'utf8'));
const withEffects = effects => ({ ...base, dynamics: { ...base.dynamics, effects } });
const withLights = lights => ({ ...base, dynamics: { ...base.dynamics, lights } });
const spot = { at: [0, 0, 1], radiance: [6, 5, 4], reach: 40, kind: 'spot', direction: [0, 1, -0.1] };

test('frames without a near cascade stay valid, and the near range is a checked option', async () => {
  for (const effects of [{}, { shadowRange: 180 }, { shadowRange: 180, softShadows: 1 }, { nearShadowRange: 40 },
    { shadowRange: 180, nearShadowRange: 40 }, { shadowRange: 50, nearShadowRange: 400 }])
    await sdk.validateFrame(withEffects(effects));
  for (const nearShadowRange of [0, -5, 10_001, null, '40', NaN])
    await assert.rejects(sdk.validateFrame(withEffects({ nearShadowRange })), /invalid render effects|invalid type/, String(nearShadowRange));
});

test('a spot light can ask for a shadow and other lights cannot', async () => {
  await sdk.validateFrame(withLights([spot]));
  await sdk.validateFrame(withLights([{ ...spot, castShadow: false }, { ...spot, castShadow: true }, { ...spot, castShadow: true }]));
  const { direction, ...plain } = spot;
  for (const kind of ['point', 'downlight']) {
    await sdk.validateFrame(withLights([{ ...plain, kind, castShadow: false }]));
    await assert.rejects(sdk.validateFrame(withLights([{ ...plain, kind, castShadow: true }])), /invalid local light/);
  }
  await assert.rejects(sdk.validateFrame(withLights([{ ...spot, castShadow: 1 }])), /expected a boolean/);
  await assert.rejects(sdk.validateFrame(withLights([{ ...spot, castShadow: null }])), /expected a boolean/);
});

test('the renderer checks the size of every shadow map before it touches the canvas', async () => {
  const canvas = { getContext() { throw new Error('canvas reached'); } };
  for (const [name, bad] of [['shadowSize', [0, 511, 8193, 1024.5]], ['nearShadowSize', [0, 511, 8193, 1024.5, '1024']],
    ['spotShadowSize', [0, 255, 4097, 300.5, null]]]) {
    for (const size of bad)
      await assert.rejects(sdk.createRenderer(canvas, { [name]: size }), new RegExp(`Expected ${name} in`), `${name} ${size}`);
  }
  for (const options of [{}, { shadowSize: 4096 }, { nearShadowSize: 2048 }, { shadowSize: 512, nearShadowSize: 8192, spotShadowSize: 256 }])
    await assert.rejects(sdk.createRenderer(canvas, options), /canvas reached/);
});
