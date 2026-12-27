import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { buildingCutaway, initialize, limitFrame, validateFrame } from '../sdk/index.js';

await initialize(readFileSync(new URL('../sdk/wasm/map3d_engine_bg.wasm', import.meta.url)));
const base = JSON.parse(readFileSync(new URL('../fixtures/frame.json', import.meta.url)));
const single = { center: [0, 0, 5], radius: 2 };
const frame = cutaway => ({ ...base, camera: { ...base.camera, eye: [0, -40, 25], cutaway } });

test('all tiers preserve single subjects and paths without modifying the input', async () => {
  for (const cut of [single, { ...single, path: [[12, 3, 5]], pathRadius: 3 },
    { ...single, path: Array.from({ length: 8 }, (_, i) => [i * 3, 3, 5 - i / 2]) }]) {
    const before = structuredClone(cut);
    for (const tier of ['low', 'medium', 'high', 'ultra']) {
      const current = limitFrame(tier, frame(cut));
      assert.deepEqual(current.camera.cutaway, before);
      await validateFrame(current);
    }
    assert.deepEqual(cut, before);
  }
});

test('paths must contain one to eight finite points', async () => {
  for (const path of [null, [], [[1, 2]], [[1, NaN, 2]], Array(9).fill([0, 0, 1])]) {
    const input = frame({ ...single, path });
    await assert.rejects(validateFrame(input));
    assert.throws(() => buildingCutaway([], input.camera), /Invalid cutaway/);
  }
});

test('a separate path radius must be positive and requires a path', async () => {
  for (const cut of [{ ...single, pathRadius: 2 },
    ...[null, -1, 0, Infinity].map(pathRadius => ({ ...single, path: [[0, 1, 5]], pathRadius }))]) {
    const input = frame(cut);
    await assert.rejects(validateFrame(input));
    assert.throws(() => buildingCutaway([], input.camera), /Invalid cutaway/);
  }
});

test('broad picks include a descending bend and exclude low or remote buildings', () => {
  const bend = { bounds: [18, 3, 21, 5], bottom: 0, top: 4 };
  const records = [bend, { ...bend, top: 0.9 }, { ...bend, bounds: [28, 0, 30, 2] }];
  assert.deepEqual(buildingCutaway(records, frame(single).camera), []);
  const path = [[20, 0, 1], [20, 8, 3]];
  assert.deepEqual(buildingCutaway(records, frame({ ...single, path }).camera), [bend]);
  const outer = { ...bend, bounds: [23, 3, 24, 5] };
  assert.deepEqual(buildingCutaway([outer], frame({ ...single, path }).camera), []);
  assert.deepEqual(buildingCutaway([outer], frame({ ...single, path, pathRadius: 4 }).camera), [outer]);
});
