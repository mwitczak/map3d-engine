import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import { bake, CAPABILITIES, initialize, validateFrame } from '../sdk/index.js';
import { seaState, shelf } from '../examples/jastarnia/sea.js';
import { coast, ground, place } from '../examples/jastarnia/peninsula.js';

const sources = new Map(['city', 'kit'].map(pkg => ['@map3d/' + pkg, new URL('../' + pkg + '/index.js', import.meta.url).href]));
registerHooks({
  resolve: (name, context, next) => sources.has(name) ? { url: sources.get(name), shortCircuit: true } : next(name, context),
});
const { views, frameAt } = await import('../examples/jastarnia/scene.js');
const { compare, readView, point, link, aim, zoom, scenes } = await import('../examples/jastarnia/controls.js');
const view = params => readView(new URLSearchParams(params));

await initialize(readFileSync(new URL('../sdk/wasm/map3d_engine_bg.wasm', import.meta.url)));

test('four-corner shelf accepts signed depths and enforces a valid grid and exposure', async () => {
  const scene = { format: 1, generator: 1, seed: 1, materials: {}, models: {}, tiles: [], packs: [] };
  const floor = { origin: [0, 0], columnStep: [3, -2], columns: 2, rows: 2, depth: [-2, 0, 3.25, 4] };
  const empty = await bake(scene);
  for (const exposure of [undefined, [0, 0.1, 0.8, 1]]) {
    assert.deepEqual(await bake({ ...scene, seaFloor: { ...floor, exposure } }), empty);
  }
  for (const patch of [{ origin: [0, Infinity] }, { columnStep: [0, 0] }, { columns: 1 }, { rows: 2.5 },
    { rows: 2049 }, { depth: [0, 1] }, { depth: [0, 1, 2, 1e5] }, { exposure: [1, 0] }, { exposure: [0, 0, 1, 2] },
    { exposure: null }, { step: 4 }]) {
    await assert.rejects(bake({ ...scene, seaFloor: { ...floor, ...patch } }));
  }
  await assert.rejects(bake({ ...scene, seaFloor: null }));
});

test('ocean settings validate in both frame formats and preserve the original material path', async () => {
  assert.ok(CAPABILITIES.includes('oceanV1'));
  const input = frameAt(view(), 16 / 9);
  const open = seaState(5).open;
  const legacy = { ...input, dynamics: { version: 1, signals: {}, tilts: {}, effects: { waves: 1 } } };
  await validateFrame(legacy);
  for (const frame of [input, legacy]) {
    const effects = frame.dynamics.effects;
    effects.ocean = { open };
    await validateFrame(frame);
    for (const bad of [null, {}, [], { open: null }, { open: { ...open, windEN: [200, 1] } },
      { open: { ...open, significantHeight: -1 } }, { open: { ...open, peakPeriod: 0.1 } },
      { open: { ...open, significantHeight: 8, peakPeriod: 1 } }, { open, planetRadius: 42 },
      { open, sheltered: null }, { open, sheltered: { ...open, windEN: [0] } }, { open, fine: 1 },
      { open, color: [0.2, 0.3, 5] }, { open, attenuation: [0, 0, 0] }, { open, unexpected: 123 }]) {
      effects.ocean = bad;
      await assert.rejects(validateFrame(frame));
    }
  }
});

test('each Beaufort preset has a valid spectrum and a quieter lee', async () => {
  const state = view('t=2.3');
  let last = -1;
  for (let bft = 0; bft <= 12; bft++) {
    const frame = frameAt({ ...state, bft }, 16 / 9);
    const { open, sheltered } = frame.dynamics.effects.ocean;
    assert.ok(open.significantHeight > last);
    assert.ok(bft ? open.significantHeight > sheltered.significantHeight : open.significantHeight === 0);
    if (bft === 5) {
      assert.ok(Math.abs(Math.hypot(...open.windEN) - 9.8) < 1e-6);
      assert.ok(sheltered.significantHeight < 0.11 && open.significantHeight > 1.6);
    }
    await validateFrame(frame);
    last = open.significantHeight;
  }
});

test('shelf follows both mapped banks, with deeper water in the basin', () => {
  const { columns, depth, exposure } = shelf();
  const index = (s, t) => Math.round((s + 3000) / 6) + columns * Math.round((t + 1440) / 6);
  for (const s of [-1020, -630, 780, 1302]) {
    const { bay, baltic } = coast(s);
    for (const [t, direction, expected] of [[bay, -1, 0], [baltic, 1, 1]]) {
      assert.ok(Math.abs(depth[index(s, t)]) < 0.15);
      assert.ok(depth[index(s, t - direction * 24)] < 0);
      assert.ok(depth[index(s, t + direction * 24)] > 0);
      assert.equal(exposure[index(s, t)], expected);
      assert.ok(ground(...place(s, t + direction * 24)) < 0);
    }
  }
  assert.ok(depth[index(70, -565)] >= 3);
  assert.equal(exposure[index(70, -565)], 0);
});

test('cameras stay over water, including sea level, straight down and at 200 metres', async () => {
  const state = view('quality=ultra&t=14.75');
  for (const id of Object.keys(views)) {
    point(state, id);
    assert.ok(ground(...views[id].xy) < 0, id);
    for (const [height, hour, tilt] of [[0, 4.5, state.tilt], [200, 23, 90]]) {
      const frame = frameAt({ ...state, height, hour, tilt }, 1.5);
      const { eye, target, up } = frame.camera;
      const altitude = eye[2] + (eye[0] ** 2 + eye[1] ** 2) / (2 * 6371000);
      assert.equal(altitude, height);
      assert.ok(Math.abs(up.reduce((sum, u, i) => sum + u * (target[i] - eye[i]), 0)) < 1e-6);
      assert.ok(frame.dynamics.effects.ocean.fine);
      await validateFrame(frame);
    }
  }
});

test('a still link reproduces camera, wind, sunlight and wave phase after crossing the spit', () => {
  const state = view('view=baltic&t=1.625&bft=5&hour=17.25&height=90');
  const snapshot = frameAt(state, 1.3);
  compare(state);
  assert.equal(state.view, 'bay');
  assert.deepEqual(frameAt(state, 1.3).dynamics, snapshot.dynamics);
  compare(state);
  assert.deepEqual(frameAt(view(link(state)), 1.3), snapshot);
  aim(state, 0, -999, 300);
  zoom(state, 50);
  assert.equal(state.tilt, 90);
  assert.equal(state.fov, 88);
  assert.equal(view('view=constructor&hour=bad&t=-4&height=-1&bft=99').view, 'beach');
});

test('named scenes preserve the renderer and open as editable, repeatable views', async () => {
  const state = view('quality=ultra&rate=60&t=1');
  for (const id of Object.keys(scenes)) {
    point(state, id);
    assert.deepEqual(state, { ...view('scene=' + id + '&quality=ultra&rate=60'), running: false });
    const snapshot = frameAt(state, 1.65);
    assert.deepEqual(snapshot, frameAt(view(link(state, true)), 1.65));
    await validateFrame(snapshot);
  }
  const custom = view('scene=storm&sky=fair&hour=12&bft=5&height=18&t=13&play=1');
  assert.equal(custom.height, 18);
  assert.equal(custom.bft, 5);
  assert.equal(custom.running, true);
  assert.equal(view(link(custom, true)).running, false);
  assert.deepEqual(view('scene=constructor'), view(''));
});

test('a fixed sky keeps the same sun and cloud field when ranking sea states', async () => {
  const state = view('view=baltic&sky=fair&hour=12&height=18&t=13');
  const { environment: reference } = frameAt(state, 1.6).dynamics;
  for (const bft of [5, 10, 12]) {
    const frame = frameAt({ ...state, bft }, 1.6);
    const { environment } = frame.dynamics;
    assert.equal(environment.sunElevation, reference.sunElevation);
    assert.equal(environment.sunAzimuth, reference.sunAzimuth);
    assert.deepEqual(environment.medium.layers, reference.medium.layers);
    assert.equal(environment.medium.cloudDetail, true);
    await validateFrame(frame);
  }
  const clear = frameAt({ ...state, sky: 'clear' }, 1.6);
  assert.deepEqual(clear.dynamics.environment.medium.layers, []);
  await validateFrame(clear);
  clear.dynamics.environment.medium.cloudDetail = 1;
  await assert.rejects(validateFrame(clear));
});
