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
const tools = await import('../kit/index.js');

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

test('the engine reads a pack of kit models and frames with strobes, beams and coupled vehicles', async () => {
  const road = { body: 'paint', glass: 'glass', tyre: 'dark', headlight: 'white', taillight: 'red', left: 'amberL', right: 'amberR' };
  const rail = { body: 'paint', glass: 'glass', frame: 'dark', headlight: 'white', taillight: 'red' };
  const sections = tools.tramSections(3, { ...rail, length: 9, wire: 5.5 });
  const models = {
    ...Object.fromEntries(['hatchback', 'sedan', 'estate', 'suv'].map(style => [style, tools.car({ ...road, style })])),
    van: tools.van(road), bus: tools.bus({ ...road, door: 'dark' }), engine: tools.locomotive(rail),
    ...Object.fromEntries(['passenger', 'box', 'flat', 'tank'].map(style => [style, tools.wagon({ ...rail, style })])),
    ...Object.fromEntries(['sailboat', 'motorboat', 'rowboat', 'kayak'].map(style => [style, tools.boat({ style, hull: 'paint', deck: 'white', clothes: 'dark' })])),
    ...Object.fromEntries(sections.map((section, i) => ['tram' + i, section])),
    bird: tools.bird({ body: 'dark' }), mast: tools.mast({ pole: 'dark', lamp: 'white' }), hut: tools.hut({ wall: 'paint', roof: 'red' }),
    tower: tools.tower({ bands: ['red', 'white'], roof: 'dark', lamp: 'white' }), bar: tools.lightbar({ base: 'dark', left: 'lensL', right: 'lensR' }),
  };
  const used = new Set(Object.values(models).flatMap(m => m.parts.map(p => p.material)));
  const emitters = Object.fromEntries([['white', 'headlights'], ['red', 'taillights'], ['amberL', 'left'], ['amberR', 'right'], ['lensL', 'brake'], ['lensR', 'reverse']]
    .map(([id, trigger]) => [id, { trigger, radiance: [4, 4, 4], reach: 0 }]));
  const source = await sdk.packSource(JSON.stringify({
    format: 1, id: 'kit.fleet', version: '1.0.0', models, lighting: { fixtures: {}, emitters },
    materials: Object.fromEntries([...used].map(id => [id, { color: [0.5, 0.5, 0.5], roughness: 0.8, metallic: 0 }])),
  }));
  assert.deepEqual(Object.keys((await sdk.readPack(source)).models).sort(), Object.keys(models).sort());
  const instances = Object.keys(models).map((model, i) => ({ id: model, model, at: [i * 20, 0, 0], yaw: 0, scale: [1, 1, 1], variation: 0 }));
  const baked = await sdk.bake({ format: 1, generator: 1, seed: 1, packs: [source], materials: {}, models: {}, tiles: [{ id: 'park', meshes: [], instances }] });
  assert.ok(baked.length > 0 && baked.every(Number.isFinite));

  const base = JSON.parse(readFileSync(new URL('../fixtures/dynamic.json', import.meta.url), 'utf8'));
  const line = tools.polyline([[0, 0, 0], [60, 0, 2], [60, 80, 5], [0, 80, 1]], { closed: true });
  const lamps = [0, 1].map(channel => ({ at: [channel - 0.5, 0, 1.6], radiance: [1, 2, 8], reach: 14, channel }));
  const actor = (id, model, { at, yaw }) => ({ id, model, at, yaw, scale: [1, 1, 1], tint: [1, 1, 1] });
  let lit = 0;
  for (let time = 0; time < 3; time += 0.11) {
    const [car] = tools.fleet(line, time, { count: 1, speed: 14, base: 2.7 }), train = tools.convoy(line, 90 + time * 9, [9, 9, 9]);
    const lights = [
      ...tools.strobeLights('double', time, lamps, { pose: car }),
      ...tools.sweepLights(time, { at: [0, 0, 20], radiance: [5, 5, 4], reach: 90, beams: 2, dip: 0.1 }),
    ];
    lit += lights.length - 2;
    await sdk.validateFrame({
      ...base, seconds: time,
      actors: [
        actor('car', 'sedan', car), actor('car/bar', 'bar', { at: tools.attach(car, [0, 0, 1.44]), yaw: car.yaw }),
        ...train.map((place, i) => actor('tram/' + i, 'tram' + i, place)), ...tools.flock(time),
      ],
      dynamics: {
        version: 1, lights, signals: { 'car/bar': tools.strobeSignals('double', time) },
        tilts: { car: [car.pitch, 0], 'car/bar': [car.pitch, 0], 'tram/0': tools.sway(time).tilt },
      },
    });
  }
  assert.ok(lit > 0, 'the strobe was lit in some frames');
});
