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

test('validateFrame accepts hundreds of dynamic local lights and rejects invalid ones', async () => {
  const base = JSON.parse(readFileSync(new URL('../fixtures/dynamic.json', import.meta.url), 'utf8'));
  const many = Array.from({ length: 120 }, (_, i) => ({
    at: [(i % 12) * 20, Math.floor(i / 12) * 20, 6],
    radiance: [3.2, 2.1, 0.9],
    reach: 20,
    kind: i % 3 === 0 ? 'spot' : i % 2 === 0 ? 'downlight' : 'point',
    ...(i % 3 === 0 ? { direction: [0, 1, -0.3] } : {}),
  }));
  await sdk.validateFrame({ ...base, dynamics: { ...base.dynamics, lights: many } });

  await assert.rejects(
    sdk.validateFrame({ ...base, dynamics: { ...base.dynamics, lights: [{ at: [0, 0, 1], radiance: [1, 1, 1], reach: 0 }] } }),
    /invalid local light/,
  );
  await assert.rejects(
    sdk.validateFrame({ ...base, dynamics: { ...base.dynamics, lights: [{ at: [0, 0, 1], radiance: [1, 1, 1], reach: 10, kind: 'spot' }] } }),
    /invalid local light/,
  );
});

test('poznan night pack and scene exceed 16 local street lamps with emissive downlights', async () => {
  const parsed = await sdk.readPack(await sdk.packSource(JSON.stringify(pack)));
  assert.ok(parsed.lighting.emitters.lampSodium.reach >= 18);
  assert.equal(parsed.lighting.emitters.lampSodium.trigger, 'downlight');
  assert.ok(parsed.lighting.emitters.lampLed.reach >= 18);

  const data = JSON.parse(readFileSync(new URL('../examples/poznan/poznan.json', import.meta.url), 'utf8'));
  const built = createCity(data);
  const lamps = built.tiles.flatMap(t => t.instances).filter(i => i.model === 'lampRoad' || i.model === 'lampMajor');
  assert.ok(lamps.length > 64, `expected > 64 lamps for scalable grid, got ${lamps.length}`);
});
