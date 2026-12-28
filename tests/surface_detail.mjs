import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { validateFrame } from './support/wasm.mjs';
import { applyLook, limitFrame, listTiers } from '../sdk/tiers.js';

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

test('outdoor ageing follows the existing finish switch and its explicit opt-outs', () => {
  for (const { name: tier } of listTiers()) {
    const detail = (effects, disable = [], finishes = true) =>
      applyLook('outdoor-v1', frame(effects), { tier, facts: { finishes }, disable }).dynamics.effects.surfaceDetail;
    assert.equal(detail({}), tier === 'low' ? undefined : true);
    assert(!detail({ surfaceDetail: false }));
    assert(!detail({}, ['surfaceDetail']));
    assert(!detail({}, [], false));
  }
});
