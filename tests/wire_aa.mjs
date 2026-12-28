import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { localImports } from '../scripts/local-imports.mjs';

localImports('kit', 'city', 'roads-pl');

const sdk = await import('../sdk/index.js');
const { createCity } = await import('../examples/city/city.js');
const { pack } = await import('../examples/city/pack.js');

await import('./support/wasm.mjs');

test('validateFrame accepts wireAa true, false or omitted and rejects non-boolean values', async () => {
  const base = JSON.parse(readFileSync(new URL('../fixtures/dynamic.json', import.meta.url), 'utf8'));
  await sdk.validateFrame(base);
  await sdk.validateFrame({ ...base, dynamics: { ...base.dynamics, effects: { ...base.dynamics.effects, wireAa: true } } });
  await sdk.validateFrame({ ...base, dynamics: { ...base.dynamics, effects: { ...base.dynamics.effects, wireAa: false } } });
  await assert.rejects(
    sdk.validateFrame({ ...base, dynamics: { ...base.dynamics, effects: { ...base.dynamics.effects, wireAa: 'yes' } } }),
    /expected a boolean/,
  );
});

test('readPack accepts Finish::Wire and City tracks generate overhead wire geometry', async () => {
  const custom = structuredClone(pack);
  custom.finishes.wire = 'wire';
  const parsed = await sdk.readPack(await sdk.packSource(JSON.stringify(custom)));
  assert.equal(parsed.finishes.wire, 'wire');
  assert.equal(parsed.rail.wire, 'wire');

  const data = JSON.parse(readFileSync(new URL('../examples/city/city.json', import.meta.url), 'utf8'));
  const built = createCity(data);
  const wires = built.tiles.flatMap(t => t.meshes).filter(m => m.material === pack.rail.wire && m.indices.length > 0);
  assert.ok(wires.length > 0, 'expected wired rail and tram overhead meshes');
});
