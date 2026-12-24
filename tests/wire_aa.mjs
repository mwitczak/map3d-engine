import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import test from 'node:test';

const kit = new URL('../kit/index.js', import.meta.url).href;
const city = new URL('../city/index.js', import.meta.url).href;
registerHooks({
  resolve: (name, context, next) =>
    name === '@map3d/kit' ? { url: kit, shortCircuit: true }
      : name === '@map3d/city' ? { url: city, shortCircuit: true }
        : next(name, context),
});

const sdk = await import('../sdk/index.js');
const { createCity } = await import('../examples/poznan/city.js');
const { pack } = await import('../examples/poznan/pack.js');

const wasmBytes = readFileSync(new URL('../sdk/wasm/map3d_engine_bg.wasm', import.meta.url));
await sdk.initialize(wasmBytes);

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

test('readPack accepts Finish::Wire and Poznan tracks generate overhead wire geometry', async () => {
  const custom = structuredClone(pack);
  custom.finishes.wire = 'wire';
  const parsed = await sdk.readPack(await sdk.packSource(JSON.stringify(custom)));
  assert.equal(parsed.finishes.wire, 'wire');
  assert.equal(parsed.rail.wire, 'wire');

  const data = JSON.parse(readFileSync(new URL('../examples/poznan/poznan.json', import.meta.url), 'utf8'));
  const built = createCity(data);
  const wires = built.tiles.flatMap(t => t.meshes).filter(m => m.material === pack.rail.wire && m.indices.length > 0);
  assert.ok(wires.length > 0, 'expected wired rail and tram overhead meshes');
});
