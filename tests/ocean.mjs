import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bake, CAPABILITIES, validateFrame } from '../sdk/index.js';
import { oceanState, windVelocity } from '../kit/index.js';
import '../scripts/buildings/examples.mjs';

const { seaState, shelf } = await import('../examples/sea/sea.js');
const { coast, ground, place } = await import('../examples/sea/peninsula.js');
const { views, frameAt } = await import('../examples/sea/scene.js');
const { compare, readView, point, link, lookAround, scenes } = await import('../examples/sea/controls.js');
const view = params => readView(new URLSearchParams(params));

await import('./support/wasm.mjs');

test('four-corner shelf accepts signed depths and enforces a valid grid and exposure', async () => {
  const scene = { format: 1, generator: 1, seed: 1, materials: {}, models: {}, tiles: [], packs: [] };
  const floor = { origin: [0, 0], columnStep: [3, -2], columns: 2, rows: 2, depth: [-2, 0, 3.25, 4] };
  const empty = await bake(scene);
  for (const exposure of [undefined, [0, 0.1, 0.8, 1]]) {
    assert.deepEqual(await bake({ ...scene, seaFloor: { ...floor, exposure } }), empty);
  }
  for (const bounded of [false, true]) {
    assert.deepEqual(await bake({ ...scene, seaFloor: { ...floor, bounded } }), empty);
  }
  for (const patch of [{ origin: [0, Infinity] }, { columnStep: [0, 0] }, { columns: 1 }, { rows: 2.5 },
    { rows: 2049 }, { depth: [0, 1] }, { depth: [0, 1, 2, 1e5] }, { exposure: [1, 0] }, { exposure: [0, 0, 1, 2] },
    { exposure: null }, { bounded: 1 }, { bounded: null }, { step: 4 }]) {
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

test('wind drives both wave fields between presets and saturates at the limits', async () => {
  const fromRadians = 1.2;
  const waves = (kind, speedMps) => oceanState({ kind, speedMps, fromRadians });
  const sea = waves('sea', 3.4);
  assert.ok(Math.abs(sea.open.significantHeight - 0.26) < 1e-12);
  assert.ok(Math.abs(sea.open.peakPeriod - 2.295) < 1e-12);
  assert.deepEqual(sea.open.windEN, windVelocity(3.4, fromRadians));
  assert.deepEqual(waves('sea', 50), waves('sea', 35));
  const lake = waves('lake', 6);
  assert.deepEqual(lake, {
    open: { windEN: windVelocity(6, fromRadians), significantHeight: 0.035, peakPeriod: 1.25 },
    sheltered: { windEN: windVelocity(1.5, fromRadians), significantHeight: 0.01, peakPeriod: 0.8 },
  });
  assert.deepEqual(waves('lake', 20), waves('lake', 12));
  const frame = frameAt(view(), 16 / 9);
  for (const ocean of [sea, waves('lake', 0), lake, waves('lake', 12)]) {
    frame.dynamics.effects.ocean = ocean;
    await validateFrame(frame);
  }
  for (const speed of [-1, NaN, Infinity]) assert.throws(() => waves('lake', speed), RangeError);
  assert.throws(() => waves('river', 1), RangeError);
  assert.throws(() => oceanState({ kind: 'sea', speedMps: 1, fromRadians: NaN }), RangeError);
});

test('each Beaufort preset has a valid spectrum and a quieter lee', async () => {
  const state = view('t=2.3');
  const presets = [
    [0, 0, 1], [0.9, 0.034, 1.07], [2.4, 0.14, 1.75], [4.4, 0.38, 2.84], [6.7, 0.91, 4.06],
    [9.8, 1.72, 5.24], [12.3, 2.55, 6.15], [15.5, 3.55, 7.06], [18.9, 4.48, 7.86],
    [22.6, 5.67, 8.67], [26.4, 6.75, 9.42], [30.5, 7.84, 10.1], [35, 9.1, 10.8],
  ];
  const wind = (speed, from) => [-speed * Math.sin(from), -speed * Math.cos(from)];
  let last = -1;
  for (let bft = 0; bft <= 12; bft++) {
    const frame = frameAt({ ...state, bft }, 16 / 9);
    const { open, sheltered } = frame.dynamics.effects.ocean;
    const [speed, height, period] = presets[bft], strong = Math.max(0, bft - 5);
    assert.deepEqual(frame.dynamics.effects.ocean, {
      planetRadius: 6371000, fine: false, color: [0.009, 0.036, 0.047], attenuation: [0.57, 0.31, 0.39],
      open: { windEN: wind(speed, Math.PI / 4), significantHeight: height, peakPeriod: period },
      sheltered: { windEN: wind(speed * (0.22 + 0.15 * strong / 7), Math.PI / 6),
        significantHeight: height * (0.056 + strong * 0.008), peakPeriod: Math.max(0.65, 0.31 * period) },
    });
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

test('shelf follows both banks along the peninsula, with deeper water in the basin', () => {
  const { origin, columnStep: [u, v], columns, rows, depth, exposure, bounded } = shelf();
  const phone = shelf(true);
  assert.deepEqual(phone.origin, origin);
  assert.deepEqual(phone.columnStep, [2 * u, 2 * v]);
  assert.equal(phone.columns, Math.ceil((columns - 1) / 2) + 1);
  assert.equal(phone.rows, Math.ceil((rows - 1) / 2) + 1);
  for (let y = 0; y < phone.rows; y += 7) for (let x = 0; x * 2 < columns; x += 11) {
    const coarse = y * phone.columns + x, fine = 2 * (y * columns + x);
    assert.equal(phone.depth[coarse], depth[fine]);
    assert.equal(phone.exposure[coarse], exposure[fine]);
  }
  assert.equal(bounded, undefined, 'the Baltic extends beyond the shelf');
  assert.ok(columns <= 2048 && rows <= 2048);
  assert.ok(depth.every(Number.isFinite) && exposure.every(Number.isFinite));
  const sample = (data, s, t) => {
    const [x, y] = place(s, t).map((value, i) => value - origin[i]);
    const a = (x * u + y * v) / (u * u + v * v);
    const b = (y * u - x * v) / (u * u + v * v);
    assert.ok(a >= 0 && b >= 0 && a < columns - 1 && b < rows - 1);
    const i = Math.floor(a) + columns * Math.floor(b);
    const line = j => data[j] + (data[j + 1] - data[j]) * (a % 1);
    return line(i) + (line(i + columns) - line(i)) * (b % 1);
  };
  for (const s of [-16000, -9008, -1020, -630, 780, 1302, 5008, 10000]) {
    const { bay, baltic } = coast(s);
    for (const [t, direction, expected] of [[bay, -1, 0], [baltic, 1, 1]]) {
      assert.ok(Math.abs(sample(depth, s, t)) < 0.15);
      assert.ok(sample(depth, s, t - direction * 24) < 0);
      assert.ok(sample(depth, s, t + direction * 24) > 0);
      assert.equal(sample(exposure, s, t), expected);
      assert.ok(ground(...place(s, t + direction * 24)) < 0);
    }
  }
  assert.ok(sample(depth, 70, -565) >= 3);
  assert.equal(sample(exposure, 70, -565), 0);
});

test('cameras stay over water from sea level to 300 metres', async () => {
  const state = view('quality=ultra&t=14.75&height=300');
  assert.equal(view(link(state)).height, 300);
  for (const id of Object.keys(views)) {
    point(state, id);
    assert.ok(ground(...views[id].xy) < 0, id);
    for (const [height, hour, tilt] of [[0, 4.5, state.tilt], [2, 12, 4], [134, 5.95, 18], [300, 23, 90]]) {
      const frame = frameAt({ ...state, height, hour, tilt }, 1.5);
      const { eye, target, up, near, fovY } = frame.camera;
      if (height >= 134) {
        assert.ok(near > 0.4 * height);
        assert.ok(near / Math.cos(fovY / 2) <= height - 44.99);
      }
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
  const canvas = Object.assign(new EventTarget(), { clientHeight: 300 });
  const detach = lookAround(canvas, state, () => {});
  const send = (type, fields) => canvas.dispatchEvent(Object.assign(new Event(type), fields));
  send('pointerdown', { pointerId: 1, clientX: 0, clientY: 0 });
  send('pointermove', { pointerId: 1, clientX: 0, clientY: -999 });
  send('wheel', { deltaY: 3000, deltaMode: 0 });
  detach();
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
