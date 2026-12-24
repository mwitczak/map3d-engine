import assert from 'node:assert/strict';
import test from 'node:test';
import { MessageChannel } from 'node:worker_threads';
import { DeckSurface, Streets, Tracks, buildDeckSurface, flatGround } from '../city/index.js';

const style = {
  road: 'asphalt', sidewalk: 'paving', kerb: 'stone', lane: 'white', crossing: 'zebra', cycleway: 'red',
  sidewalkWidth: 2, kerbWidth: 0.15, kerbHeight: 0.12, lineWidth: 0.12, dashLength: 3, dashGap: 3.5,
  crossingWidth: 4, stripeWidth: 0.5, stripeGap: 0.5, junctionClearance: 1,
};
const rail = {
  ballast: 'gravel', steel: 'steel', wire: 'copper', mast: 'mast', tram: 'tram', train: 'train', tramWire: true,
  gauge: 1.4, railWidth: 0.1, railHeight: 0.05, bedMargin: 0.6, wireWidth: 0.05, wireHeight: 5.5, mastOffset: 3, mastSpacing: 20,
};
const { railHeight } = rail;
const bridges = { slab: 'concrete', parapet: 'rail', thickness: 0.6, parapetHeight: 1, pierSpacing: 10 };
const field = flatGround([-60, -60], [60, 60]);
const street = (key, line, more = {}) => ({ key, line, width: 8, ...more });
const walks = { left: 2, right: 2 };
const draw = (city, options) => new Streets(city, style).meshes('t', { ground: field, ...options });
const near = (a, b, message) => assert.ok(Math.abs(a - b) < 1e-5, message ?? `${a} is not ${b}`);

/** A street that climbs 6 m over 35 m from both sides and crosses another one. */
const rise = y => 6 * Math.max(0, Math.min(1, (55 - Math.abs(y)) / 35));
const height = (x, y, z) => (Math.abs(x) < 9 ? z + rise(y) : z);
const folds = [-55, -20, 20, 55].map(y => [[0, y], [1, y]]);
const joints = ['s', 'n'];
const ramps = [
  street('south', [[0, -58], [0, -20]], { nodes: [null, 's'], walks }),
  street('north', [[0, 20], [0, 58]], { nodes: ['n', null], walks }),
];
const main = street('main', [[-58, 0], [58, 0]], { onGround: true, walks });
const over = street('over', [[0, -20], [0, 20]], { nodes: joints, walks });
const low = draw({ streets: [...ramps, main] }, { joints, raised: { height, folds, style: bridges } });
const high = new Streets({ streets: [over] }, style).bridge('b', { ground: field, joints, height, folds, style: bridges });
const viaduct = options => buildDeckSurface([{ meshes: low }, { meshes: high, level: 1 }], [], options);

test('a flat street has its surfaces above the ground, and the ground lies around it', () => {
  const deck = buildDeckSurface([{ meshes: draw({ streets: [street('a', [[-50, 0], [50, 0]], { walks })] }, { ground: flatGround([-60, -60], [60, 60], 7) }) }]);
  near(deck.contactHeight(3, 1, 7, 7), 7.12);
  near(deck.contactHeight(3, 5, 7, 7), 7.24, 'the sidewalk is a kerb higher');
  assert.equal(deck.contactHeight(3, 20, 7, 7), 7);
  assert.equal(deck.contactHeight(3, 1000, 7, 7.5), 7.5);
  near(deck.contactHeight(3, 1, 7, () => 7), 7.12);
  const asked = [];
  assert.equal(deck.contactHeight(3, 20, 6.5, (...args) => (asked.push(args), 6)), 6);
  assert.deepEqual(asked, [[3, 20, 6.5]]);
  const probe = {};
  deck.contactHeight(3, 1, 7, 7, probe);
  assert.deepEqual([probe.kind, probe.level], ['street', 0]);
  probe.normal.forEach((v, i) => near(v, [0, 0, 1][i]));
  assert.equal(deck.contactHeight(3, 20, 7, 7, probe), 7);
  assert.deepEqual(probe, { height: 7, kind: 'ground', level: undefined, normal: undefined });
});

test('the heights are those of the drawn meshes everywhere, without gaps at seams', () => {
  const bumpy = { columns: 12, rows: 12, points: [] };
  for (let row = 0; row <= 12; row++) for (let column = 0; column <= 12; column++)
    bumpy.points.push([column * 10 - 60, 60 - row * 10, 2 * Math.sin(column) + Math.cos(row * 1.7)]);
  const city = {
    streets: [street('we', [[-50, 0], [0, 0], [50, 7]], { walks, lanes: { forward: 1, backward: 1 } }), street('sn', [[0, -50], [0, 0], [0, 50]], { walks })],
    crossings: [{ at: [20, 2.8] }],
  };
  const meshes = draw(city, { ground: bumpy });
  /** The slow way: every triangle, without an index. */
  const drawn = (x, y) => {
    let top;
    for (const m of meshes) for (let i = 0; i < m.indices.length; i += 3) {
      const [a, b, c] = m.indices.slice(i, i + 3).map(j => m.vertices[j]);
      const det = (b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1]);
      if (Math.abs(det) < 1e-9) continue;
      const u = ((x - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (y - a[1])) / det, v = ((b[0] - a[0]) * (y - a[1]) - (x - a[0]) * (b[1] - a[1])) / det;
      if (u >= 0 && v >= 0 && u + v <= 1) top = Math.max(top ?? -Infinity, a[2] + u * (b[2] - a[2]) + v * (c[2] - a[2]));
    }
    return top;
  };
  for (const cellSize of [undefined, 0.7, 500]) {
    const deck = buildDeckSurface([{ meshes }], [], { cellSize });
    let found = 0;
    for (let x = -57.37; x < 58; x += 2.93) for (let y = -57.71; y < 58; y += 2.87) {
      const expected = drawn(x, y), probe = {};
      const z = deck.contactHeight(x, y, expected ?? 0, -500, probe);
      if (expected === undefined) assert.equal(z, -500, `${x},${y}`);
      else assert.ok(Math.abs(z - expected) < 1e-4, `${x},${y}: ${z} is not ${expected}`), found++;
    }
    assert.ok(found > 200);
    // Along the middle of a street, over all its joints and folds.
    for (let y = -49.9; y < 49.9; y += 0.0371) assert.notEqual(deck.contactHeight(0, y, 0, -500), -500, `${y}`);
  }
});

test('the level nearest to the vehicle counts, on the bridge, below it and on the ground', () => {
  const deck = viaduct();
  for (const [refZ, z, level] of [[0, 0.12, 0], [0.12, 0.12, 0], [2.9, 0.12, 0], [3.4, 6.12, 1], [6.12, 6.12, 1], [1e6, 6.12, 1]]) {
    const probe = {};
    near(deck.contactHeight(0.1, 0.1, refZ, 0, probe), z, `${refZ}`);
    assert.equal(probe.level, level);
  }
  // Beside the lower street there is only the ground below the bridge.
  assert.equal(deck.contactHeight(0.1, 12, 0, 0), 0);
  near(deck.contactHeight(0.1, 12, 6, 0), 6.12);
  // The slab, the piers and the parapets are not surfaces to stand on.
  near(deck.contactHeight(0.1, 12, 5.4, 0), 6.12);
  assert.equal(deck.contactHeight(0.1, 12, -50, -50), -50);
});

test('a drive over the bridge and one below it each stay on their level', () => {
  const deck = viaduct();
  for (const probe of [undefined, {}]) {
    let z = 0.12;
    for (let y = -57; y <= 57; y += 0.25) {
      z = deck.contactHeight(0.1, y, z, 0, probe);
      near(z, 0.12 + rise(y), `${y}: ${z}`);
    }
    z = 0.12;
    for (let x = -57; x <= 57; x += 0.25) near((z = deck.contactHeight(x, 0.1, z, 0, probe)), 0.12, `${x}`);
  }
});

test('a probe keeps its level until another one is clearly nearer', () => {
  const deck = viaduct();
  // The middle between the levels is at 3.12 m.
  const shaken = [3.4, 2.9, 3.3, 2.8, 3.5];
  const go = (start, heights, use = deck) => {
    const probe = {};
    use.contactHeight(0.1, 0.1, start, 0, probe);
    return heights.map(z => Number(use.contactHeight(0.1, 0.1, z, 0, probe) > 3));
  };
  assert.deepEqual(go(6, shaken), [1, 1, 1, 1, 1]);
  assert.deepEqual(go(0, shaken), [0, 0, 0, 0, 0]);
  assert.deepEqual(go(6, [2.7, 2.5, 3.5, 3.7]), [1, 0, 0, 1]);
  assert.deepEqual(go(6, shaken, viaduct({ hysteresis: 0 })), [1, 0, 1, 0, 1]);
  assert.deepEqual(shaken.map(z => deck.contactHeight(0.1, 0.1, z, 0) > 3), [true, false, true, false, true], 'nothing is kept without a probe');
  // It also works if all meshes are one layer, and for the ground below a bridge.
  assert.deepEqual(go(6, shaken, buildDeckSurface([{ meshes: [...low, ...high] }])), [1, 1, 1, 1, 1]);
  const probe = {};
  deck.contactHeight(0.1, 12, 0, 0, probe);
  assert.equal(deck.contactHeight(0.1, 12, 3.3, 0, probe), 0);
  near(deck.contactHeight(0.1, 12, 3.7, 0, probe), 6.12);
  // A probe from far away does not hold on to anything.
  near(deck.contactHeight(0.1, 0.1, 3.3, 0, { height: 40 }), 6.12);
});

test('a street in a tunnel lies below the ground and the streets on it', () => {
  const meshes = new Streets({ streets: [street('deep', [[0, -50], [0, 50]])] }, style)
    .meshes('u', { ground: field, raised: { height: (x, y, z) => z - 7, style: bridges } });
  const deck = buildDeckSurface([{ meshes, level: -1 }, { meshes: draw({ streets: [main] }) }]);
  near(deck.contactHeight(0.1, 0.1, -6, 0), -6.88);
  near(deck.contactHeight(0.1, 0.1, 0, 0), 0.12);
  near(deck.contactHeight(0.1, 30, -6, 0), -6.88);
  assert.equal(deck.contactHeight(0.1, 30, 0, 0), 0);
});

test('things on a street are no surfaces, but an island and the steps of a path are', () => {
  const meshes = draw({
    streets: [street('a', [[-50, 0], [50, 0]])],
    paths: [{ key: 'stairs', kind: 'steps', line: [[-20, 10], [-20, 30]], width: 3 }],
    tunnels: [{ at: [40, 0], direction: [-1, 0], width: 8 }],
    roundabouts: [{ island: [[-3, -2], [3, -2], [3, 2], [-3, 2]] }],
  });
  assert.ok(['handrail', 'tunnel-portal', 'tunnel-mouth'].every(role => meshes.some(m => m.id.endsWith('/' + role))));
  const deck = buildDeckSurface([{ meshes }]);
  near(deck.contactHeight(0.1, 0.1, 0, 0), 0.24);
  near(deck.contactHeight(38.8, 0.1, 100, 0), 0.12);
  near(deck.contactHeight(-20, 20.1, 100, 0), 0.02);
  for (let x = -21.8; x < -18.2; x += 0.02) assert.ok(deck.contactHeight(x, 20.1, 100, 0) < 0.03, `${x}`);
});

test('a train stands on the rails and a car on the street around them', () => {
  const tracks = new Tracks({ tracks: [{ key: 'tram', line: [[-50, 0], [50, 0]], wire: true }] }, rail).meshes('r', { ground: field });
  const deck = buildDeckSurface([{ meshes: draw({ streets: [street('a', [[-50, 0], [0, 0]])] }) }], [{ meshes: tracks, level: 3 }], { railHeight });
  const top = 0.12 + railHeight;
  for (const x of [-20, 20]) for (const y of [0, 0.7, 1.2]) near(deck.contactHeight(x, y, 0, 0, { on: 'track' }), top, `${x},${y}`);
  assert.equal(deck.contactHeight(20, 0, 0, 0, { on: 'street' }), 0);
  near(deck.contactHeight(-20, 0, top, 0), 0.12);
  near(deck.contactHeight(20, 0, 0, 0), top);
  near(deck.contactHeight(20, 0, 100, 0), top, 'the wire is no surface');
  const probe = { on: 'track' };
  deck.contactHeight(-20, 0, 0, 0, probe);
  assert.deepEqual([probe.on, probe.kind, probe.level], ['track', 'track', 3]);
  const raised = new Tracks({ tracks: [{ key: 'line', line: [[0, -50], [0, 50]] }] }, rail).bridge('r', { ground: field, height: (x, y, z) => z + 6, style: bridges });
  const bridge = buildDeckSurface([], [{ meshes: raised }], { railHeight });
  near(bridge.contactHeight(0, 3, 6, 0), 6 + top);
  assert.equal(bridge.contactHeight(0, 3, 0, 0), 0);
});

/** Queries all over the viaduct, to compare two surfaces. */
const survey = deck => {
  const result = [];
  for (let x = -12; x < 12; x += 1.7) for (let y = -58; y < 58; y += 3.1) for (const refZ of [0, 6]) {
    const probe = {};
    result.push(deck.contactHeight(x, y, refZ, 0, probe), probe, deck.wheelTilt(x, y, 0.4, 2.7, 1.6, refZ, 0));
  }
  return result;
};

test('pack and fromTransfer share the buffers', () => {
  const deck = viaduct({ hysteresis: 0.5 });
  const packed = deck.pack();
  assert.equal(packed.transfer.length, 5);
  assert.ok(packed.transfer.every(b => b instanceof ArrayBuffer));
  const views = Object.entries(packed).filter(([, v]) => ArrayBuffer.isView(v));
  assert.deepEqual(new Set(views.map(([, v]) => v.buffer)), new Set(packed.transfer));
  const back = DeckSurface.fromTransfer(packed);
  const again = back.pack();
  for (const [name, view] of views) assert.equal(again[name], view, name);
  assert.deepEqual(again.transfer, packed.transfer);
  assert.deepEqual(survey(back), survey(deck));
});

test('a surface works after a transfer, and the one that it came from says that it does not', async () => {
  const deck = viaduct({ hysteresis: 0.5 });
  const expected = survey(deck);
  const packed = deck.pack();
  const bytes = packed.transfer.reduce((n, b) => n + b.byteLength, 0);
  const clone = structuredClone(packed, { transfer: packed.transfer });
  assert.ok(packed.transfer.every(b => b.byteLength === 0), 'moved and not copied');
  assert.equal(clone.transfer.reduce((n, b) => n + b.byteLength, 0), bytes);
  assert.throws(() => deck.contactHeight(0, 0, 0, 0), /were transferred/);
  assert.throws(() => deck.pack(), /were transferred/);
  assert.throws(() => DeckSurface.fromTransfer(packed), /were transferred/);
  const there = DeckSurface.fromTransfer(clone);
  assert.equal(there.pack().vertices, clone.vertices);
  assert.deepEqual(survey(there), expected);

  const { port1, port2 } = new MessageChannel();
  const arrived = new Promise(resolve => port2.once('message', resolve));
  const next = there.pack();
  port1.postMessage(next, next.transfer);
  assert.deepEqual(survey(DeckSurface.fromTransfer(await arrived)), expected);
  port1.close();
});

test('a car on a ramp is as steep as the ramp, whichever way it looks', () => {
  const deck = viaduct();
  const slope = Math.atan(6 / 35), z = 0.12 + rise(-37.5);
  // Turned as the engine turns an actor, the plane of the wheels must be that of the ramp.
  for (const yaw of [0, Math.PI / 2, Math.PI, -Math.PI / 2, 0.3, 2.5]) {
    const { height, pitch, roll } = deck.wheelTilt(0.1, -37.5, yaw, 2.7, 1.6, z, 0);
    near(height, z);
    const [cx, sx, cy, sy] = [Math.cos(pitch), Math.sin(pitch), Math.cos(roll), Math.sin(roll)];
    for (const [x, y] of [[0.8, 1.35], [-0.8, 1.35], [0.8, -1.35]]) {
      // About X, then about Y, then the heading.
      const [u, v, w] = [x * cy + y * sx * sy, y * cx, -x * sy + y * sx * cy];
      const north = Math.sin(yaw) * u + Math.cos(yaw) * v;
      near(w, (north * 6) / 35, `${yaw}`);
    }
  }
  near(deck.wheelTilt(0.1, -37.5, 0, 2.7, 1.6, z, 0).pitch, slope);
  near(deck.wheelTilt(0.1, -37.5, 0, 2.7, 1.6, z, 0).roll, 0);
  near(deck.wheelTilt(0.1, -37.5, Math.PI, 2.7, 1.6, z, 0).pitch, -slope);
  // Looking west, uphill to the north is on the right.
  near(deck.wheelTilt(0.1, -37.5, Math.PI / 2, 2.7, 1.6, z, 0).roll, -slope);
  near(deck.wheelTilt(0.1, 37.5, Math.PI / 2, 2.7, 1.6, z, 0).roll, slope);
});

test('a car tilts over folds, kerbs and the ground, but not over the edge of a bridge', () => {
  const deck = viaduct();
  assert.deepEqual(deck.wheelTilt(30, 40, 1, 2.7, 1.6, 0, 0), { height: 0, pitch: 0, roll: -0 });
  // Half of the car is already on the flat bridge.
  const fold = deck.wheelTilt(0.1, -20, 0, 2.7, 1.6, 6.12, 0);
  near(fold.pitch, Math.atan(6 / 35 / 2));
  near(fold.height, 6.12 - (6 / 35) * 1.35 / 2);
  // The right wheels stand on the kerb of the street below.
  const kerb = deck.wheelTilt(30, -3.8, -Math.PI / 2, 2.7, 1.6, 0.12, 0);
  near(kerb.roll, -Math.atan(0.12 / 1.6));
  near(kerb.pitch, 0);
  // The right wheels are past the edge, 6 m above the ground.
  const edge = deck.wheelTilt(6, 10, 0, 2.7, 1.6, 6.24, 0);
  near(edge.height, 6.24);
  near(edge.roll, 0);
  // Each wheel asks for the ground at its own place.
  const hill = deck.wheelTilt(30, 40, 0, 2, 2, 3, x => x / 10);
  near(hill.height, 3);
  near(hill.roll, -Math.atan(0.1));
  // Below the bridge and on it, with a probe that keeps the level.
  const probe = {};
  near(deck.wheelTilt(0.1, 0.1, 0, 2.7, 1.6, 6, 0, probe).height, 6.12);
  near(deck.wheelTilt(0.1, 0.1, 0, 2.7, 1.6, 2.9, 0, probe).height, 6.12);
  assert.equal(probe.level, 1);
  near(deck.wheelTilt(0.1, 0.1, 0, 2.7, 1.6, 2.9, 0).height, 0.12);
});

test('two tiles make one surface if one asks the other for its ground', () => {
  const tile = (from, to) => {
    const ground = flatGround(from, to);
    return buildDeckSurface([{ meshes: new Streets({ streets: [over] }, style).bridge('b', { ground, joints, height, folds, style: bridges }) }]);
  };
  const west = tile([-60, -60], [0, 60]), east = tile([0, -60], [60, 60]);
  assert.equal(west.contactHeight(0.5, 0, 6, 0), 0);
  const { height: z, roll } = west.wheelTilt(-0.2, 0, 0, 2.7, 1.6, 6, (x, y, refZ) => east.contactHeight(x, y, refZ, 0));
  near(z, 6.12);
  near(roll, 0);
});

test('nothing to index is all ground, and bad data fails', () => {
  for (const deck of [buildDeckSurface(), buildDeckSurface([{ meshes: [] }])]) {
    assert.equal(deck.contactHeight(1, 2, 0, 3), 3);
    const { transfer, ...packed } = deck.pack();
    assert.equal(DeckSurface.fromTransfer(structuredClone(packed, { transfer })).contactHeight(1, 2, 0, 3), 3);
  }
  assert.throws(() => buildDeckSurface({}), /streets must be a list/);
  assert.throws(() => buildDeckSurface([{ level: 1 }]), /streets\[0\] needs meshes/);
  assert.throws(() => buildDeckSurface([{ meshes: [], level: 0.5 }]), /level must be a whole number/);
  assert.throws(() => buildDeckSurface([{ meshes: [{}] }]), /streets\[0\]\.meshes\[0\] must be a mesh/);
  assert.throws(() => buildDeckSurface([], [{ meshes: [] }]), /railHeight/);
  assert.throws(() => buildDeckSurface([], [], { cellSize: 0 }), /cellSize must be a positive number/);
  assert.throws(() => buildDeckSurface([], [], { size: 1 }), /unknown field size/);
  const deck = viaduct();
  assert.throws(() => deck.contactHeight(0, 0, NaN, 0), /finite/);
  assert.throws(() => deck.contactHeight(0, 0, 0, undefined), /groundHeight/);
  assert.throws(() => deck.contactHeight(0, 0, 0, 0, { on: 'rail' }), /on must be/);
  assert.throws(() => deck.wheelTilt(0, 0, 0, 0, 1, 0, 0), /wheelbase/);
  assert.throws(() => deck.wheelTilt(0, 0, NaN, 2, 1, 0, 0), /yaw/);
  assert.throws(() => DeckSurface.fromTransfer({ ...deck.pack(), format: 2 }), /format 1/);
  assert.throws(() => DeckSurface.fromTransfer({ ...deck.pack(), items: [] }), /items must be a Uint32Array/);
});
