import assert from 'node:assert/strict';
import test from 'node:test';
import * as kit from '../kit/index.js';

const NAMES = Object.keys(kit.STROBES);
/** Counts the flashes of one channel within one period. */
function flashes(pattern, channel) {
  const { period } = kit.STROBES[pattern], n = 4000;
  let count = 0;
  for (let i = 0; i < n; i++) {
    const lit = k => kit.strobe(pattern, (k + 0.5) / n * period, { channel }) >= 0.5;
    if (lit(i) && !lit(i - 1)) count++;
  }
  return count;
}

test('patterns stay between 0 and 1, reach both and repeat exactly', () => {
  for (const name of NAMES) {
    const { period, channels } = kit.STROBES[name];
    channels.forEach((_, channel) => {
      const levels = Array.from({ length: 2000 }, (_, i) => kit.strobe(name, i / 2000 * period, { channel }));
      assert.ok(levels.every(v => v >= 0 && v <= 1), name);
      assert.ok(Math.min(...levels) === 0 && Math.max(...levels) > 0.999, name);
      for (const t of [0.05, 0.21, 0.77]) {
        assert.equal(kit.strobe(name, t, { channel }), kit.strobe(name, t, { channel }));
        for (const turns of [1, 50, -3]) assert.ok(Math.abs(kit.strobe(name, t + turns * period, { channel }) - kit.strobe(name, t, { channel })) < 1e-6, name);
      }
    });
  }
});

test('emergency patterns flash two or three times on alternate sides', () => {
  assert.deepEqual([0, 1].map(c => flashes('double', c)), [2, 2]);
  assert.deepEqual([0, 1].map(c => flashes('triple', c)), [3, 3]);
  assert.deepEqual([flashes('warning', 0), flashes('warning', 1), flashes('work', 0), flashes('beacon', 0)], [1, 1, 1, 1]);
  for (const name of ['double', 'triple', 'warning', 'crossing']) for (let t = 0; t < 4; t += 0.003)
    assert.ok(kit.strobe(name, t) === 0 || kit.strobe(name, t, { channel: 1 }) === 0, `${name} lights both sides at ${t}`);
});

test('phase, rate, further channels and patterns of your own', () => {
  assert.equal(kit.strobe('double', 0.2, { phase: 0.3 }), kit.strobe('double', 0.5));
  assert.equal(kit.strobe('double', 0.1, { rate: 2.3 }), kit.strobe('double', 0.1 * 2.3));
  assert.equal(kit.strobe('double', 0.55, { channel: 3 }), kit.strobe('double', 0.55, { channel: 1 }));
  const hard = { period: 1, channels: [[[0.9, 1.1]]] };
  assert.deepEqual([0.05, 0.1, 0.5, 0.95].map(t => kit.strobe(hard, t)), [1, 0, 0, 1], 'a flash across the end of the period');
  assert.throws(() => kit.strobe('disco', 0), /Unknown strobe pattern disco/);
  assert.throws(() => kit.strobe('constructor', 0), /Unknown strobe pattern/);
  assert.throws(() => kit.strobe({ period: 0, channels: [[]] }, 0), /needs a period/);
});

test('strobe lights follow a vehicle and leave out dark lamps', () => {
  const lamps = [-1, 1].map((side, channel) => ({ at: [side * 0.5, 0, 1.5], radiance: [9, 4, 0], reach: 12, channel, kind: 'spot', direction: [0, 1, 0] }));
  const pose = { at: [100, 50, 2], yaw: Math.PI / 2 };
  const [left, ...none] = kit.strobeLights('double', 0.05, lamps, { pose });
  assert.equal(none.length, 0);
  left.at.forEach((v, i) => assert.ok(Math.abs(v - [100, 49.5, 3.5][i]) < 1e-9, `${left.at}`));
  left.direction.forEach((v, i) => assert.ok(Math.abs(v - [-1, 0, 0][i]) < 1e-9));
  assert.deepEqual([left.radiance, left.reach, left.kind], [[8, 4, 0], 12, 'spot'], 'radiance stays in the range of the engine');
  assert.deepEqual(Object.keys(left).sort(), ['at', 'direction', 'kind', 'radiance', 'reach'], 'nothing that the engine would refuse');
  assert.deepEqual(kit.strobeLights('double', 0.45, lamps, { pose }), []);
  assert.ok(!('direction' in kit.strobeLights('double', 0.05, [{ at: [0, 0, 1], radiance: [1, 1, 1], reach: 5 }])[0]));
});

test('signals switch the lenses of a light bar in turn', () => {
  const read = t => { const s = kit.strobeSignals('double', t); return [s.braking, s.reversing]; };
  assert.deepEqual([0.05, 0.14, 0.55, 0.95].map(read), [[true, false], [false, false], [false, true], [false, false]]);
  assert.deepEqual(Object.keys(kit.strobeSignals('double', 0)).sort(), ['braking', 'headlights', 'indicator', 'reversing', 'taillights']);
});

test('beams turn once per period and point where a model with their heading looks', () => {
  assert.deepEqual(kit.sweep(0, { beams: 2 }), [0, Math.PI]);
  assert.ok(Math.abs(kit.sweep(2, { period: 8 })[0] - Math.PI / 2) < 1e-9);
  const lights = kit.sweepLights(2, { at: [0, 0, 20], radiance: [5, 5, 4], reach: 90, period: 8, beams: 3, dip: 0.1 });
  assert.equal(lights.length, 3);
  assert.ok(lights.every(l => l.kind === 'spot' && Math.abs(Math.hypot(...l.direction) - 1) < 1e-9 && l.direction[2] < 0));
  assert.ok(lights[0].direction[0] < -0.9);
});
