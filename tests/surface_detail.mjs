import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { initialize, validateFrame } from '../sdk/index.js';
import { limitFrame, listTiers } from '../sdk/tiers.js';

await initialize(readFileSync(new URL('../sdk/wasm/map3d_engine_bg.wasm', import.meta.url)));
const base = JSON.parse(readFileSync(new URL('../fixtures/dynamic.json', import.meta.url), 'utf8'));
const frame = effects => ({ ...base, dynamics: { ...base.dynamics, effects } });

test('surface detail is an optional switch', async () => {
  for (const effects of [{}, { surfaceDetail: false }, { surfaceDetail: true }]) await validateFrame(frame(effects));
  for (const wrong of [1, 0.5, 'on', null, {}])
    await assert.rejects(validateFrame(frame({ surfaceDetail: wrong })), /expected a boolean/, JSON.stringify(wrong));
});

test('a tier only ever takes surface detail away, and the result stays valid', async () => {
  for (const { name, effects } of listTiers()) {
    const limited = on => limitFrame(name, frame(on)).dynamics.effects;
    assert.equal(limited({ surfaceDetail: true }).surfaceDetail, effects.surfaceDetail || undefined, name);
    assert.ok(!('surfaceDetail' in limited({})), name);
    await validateFrame(limitFrame(name, frame({ surfaceDetail: true })));
  }
});
