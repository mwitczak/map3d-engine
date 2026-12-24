import assert from 'node:assert/strict';
import test from 'node:test';
import { GeometryLimitError, Streets, Tracks, flatGround } from '../city/index.js';

const rail = {
  ballast: 'gravel', steel: 'steel', wire: 'copper', mast: 'mast', tram: 'tram', train: 'train', tramWire: true,
  gauge: 1.4, railWidth: 0.1, railHeight: 0.05, bedMargin: 0.6, wireWidth: 0.05, wireHeight: 5.5, mastOffset: 3, mastSpacing: 20,
};
const bridges = { slab: 'concrete', parapet: 'rail', thickness: 0.6, parapetHeight: 1, pierSpacing: 10 };
const field = flatGround([-60, -60], [60, 60]);
const track = (key, line, more = {}) => ({ key, line, ...more });
const straight = more => track('a', [[-70, 0], [70, 0]], more);
const make = (tracks, use = rail) => new Tracks({ tracks }, use);
const draw = (tracks, options) => Object.fromEntries(make(tracks).meshes('t', { ground: field, ...options }).map(m => [m.id.slice(2), m]));
const near = (a, b, message) => assert.ok(Math.abs(a - b) < 1e-6, message ?? `${a} is not ${b}`);
const close = (a, b) => assert.ok(Math.abs(a - b) < 0.01, `${a} is not about ${b}`);
/** Area of a mesh from above, so without its walls. */
function area(mesh) {
  let sum = 0;
  for (let i = 0; i < mesh.indices.length; i += 3) {
    const [a, b, c] = mesh.indices.slice(i, i + 3).map(j => mesh.vertices[j]);
    sum += ((b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1])) / 2;
  }
  return sum;
}
const range = (mesh, axis) => {
  const v = mesh.indices.map(i => mesh.vertices[i][axis]);
  return [Math.min(...v), Math.max(...v)];
};
const square = (x0, y0, x1, y1) => [[[x0, y0], [x1, y0], [x1, y1], [x0, y1]]];

test('a track has a bed, two rails and a wire at their heights', () => {
  const { bed, heads, wires } = draw([straight({ wire: true })]);
  assert.deepEqual([bed.material, heads.material, wires.material], ['gravel', 'steel', 'copper']);
  close(area(bed), 120 * 2.6);
  close(area(heads), 120 * 0.2);
  close(area(wires), 120 * 0.05);
  close(range(bed, 1)[1], 1.3);
  close(range(heads, 1)[1], 0.75);
  assert.deepEqual(range(bed, 0), [-60, 60]);
  near(range(bed, 2)[0], 0);
  near(range(bed, 2)[1], 0.09);
  near(range(heads, 2)[0], 0.09);
  near(range(heads, 2)[1], 0.17);
  near(range(wires, 2)[0], 5.62);
  near(range(wires, 2)[1], 5.67);
  assert.equal(draw([straight()]).wires, undefined);
});

test('gauge and detail', () => {
  close(area(draw([straight({ gauge: 1 })]).bed), 120 * 2.2);
  const near1 = draw([straight({ wire: true })]), far = draw([straight({ wire: true })], { detail: 'far' });
  close(area(far.heads), area(near1.heads));
  assert.ok(far.heads.indices.length < near1.heads.indices.length);
  assert.ok(far.wires.indices.length < near1.wires.indices.length);
  assert.equal(far.bed.indices.length, near1.bed.indices.length);
});

test('a bend is closed, also between two tracks that nearly meet', () => {
  const bend = [[-70, 0], [0, 0], [50, 50], [50, 70]];
  const whole = draw([track('a', bend)]);
  const parts = draw([track('a', bend.slice(0, 2)), track('b', [[0.001, 0], ...bend.slice(2)])]);
  close(area(parts.bed), area(whole.bed));
  close(area(parts.heads), area(whole.heads));
  // The wedges on the outer side at 45 degrees.
  const pieces = 2.6 * (60 + Math.hypot(50, 50) + 10);
  const wedge = 1.3 ** 2 * Math.sin(Math.PI / 4) / 2, inner = 1.3 ** 2 * Math.tan(Math.PI / 8);
  close(area(whole.bed), pieces + 2 * wedge - 2 * inner);
});

test('the direction and the order of the data do not matter', () => {
  const tracks = [track('a', [[-70, 0], [0, 0], [70, 30]], { wire: true }), track('b', [[-70, 20], [0, 0]], { wire: true })];
  const turned = tracks.map(t => ({ ...t, line: [...t.line].reverse() })).reverse();
  assert.deepEqual(draw(turned), draw(tracks));
  assert.deepEqual(make(turned).masts('t', { ground: field }), make(tracks).masts('t', { ground: field }));
});

/** Whether a mesh covers a place, seen from above. */
const covers = (mesh, x, y) => {
  for (let i = 0; i < mesh.indices.length; i += 3) {
    const [a, b, c] = mesh.indices.slice(i, i + 3).map(j => mesh.vertices[j]);
    const side = (p, q) => (q[0] - p[0]) * (y - p[1]) - (q[1] - p[1]) * (x - p[0]);
    const det = (b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1]);
    if (det > 1e-9 && side(a, b) >= -1e-9 && side(b, c) >= -1e-9 && side(c, a) >= -1e-9) return true;
  }
  return false;
};
const toward = (degrees, r = 40) => [r * Math.cos((degrees * Math.PI) / 180), r * Math.sin((degrees * Math.PI) / 180)];
/** Whether rails and bed go on around the origin from the west to a direction. */
function goesOn({ heads, bed }, degrees) {
  const turn = (degrees * Math.PI) / 180;
  for (const side of [-1, 1])
    for (const [mesh, off] of [[heads, 0.7], [bed, 1.29]])
      for (let i = 0; i <= 20; i++) {
        // Along the arc on the outer side of the bend. The inner sides cross.
        if (Math.sign(degrees) === side) continue;
        const a = (turn * i) / 20, r = off * (mesh === bed && i % 20 ? Math.cos(turn / 2) : 1) - (mesh === heads ? 0.02 : 0);
        if (!covers(mesh, -side * Math.sin(a) * r * 1, side * Math.cos(a) * r)) return false;
      }
  return true;
}

test('rails have no gap where tracks split, cross or have a short piece', () => {
  const west = [-40, 0], o = [0, 0];
  for (const [tracks, turns] of [
    [[track('a', [west, o, toward(12)])], [12]],
    [[track('a', [west, o, toward(12)]), track('b', [o, toward(6)])], [12, 6]],
    [[track('a', [west, o, toward(12)]), track('b', [o, toward(-12)])], [12, -12]],
    [[track('a', [west, o]), track('b', [o, toward(12)]), track('c', [toward(-10), o])], [12, -10]],
    [[track('a', [west, o, toward(10)]), track('b', [toward(150), o, toward(-45)])], [10]],
    [[track('a', [west, o, [0.004, 0.001], toward(12)])], [12]],
  ]) for (const turn of turns) assert.ok(goesOn(draw(tracks), turn), `${JSON.stringify(tracks)} to ${turn}`);
});

test('two tracks that only start at one place are not joined', () => {
  const { heads } = draw([track('a', [[0, 0], [40, 0]]), track('b', [[0, 0], toward(10)])]);
  assert.ok(!covers(heads, 0.01, 0) && !covers(heads, 0.01, 0.3));
});

test('only the tracks near a tile cost time', () => {
  const line = Array.from({ length: 20000 }, (_, i) => [i * 12 - 6000, Math.sin(i) * 0.5]);
  const long = make([track('a', line, { wire: true })]), short = make([track('a', line.slice(480, 520), { wire: true })]);
  const start = performance.now();
  assert.deepEqual(long.meshes('t', { ground: field }), short.meshes('t', { ground: field }));
  assert.deepEqual(long.masts('t', { ground: field }), short.masts('t', { ground: field }));
  assert.ok(performance.now() - start < 1000);
});

test('a hidden strip may bend', () => {
  const { bed } = draw([straight({ hidden: [{ line: [[-10, -20], [0, 0], [-10, 20]], width: 4 }] })]);
  for (const x of [-1.5, 0.5, 1.7]) assert.ok(!covers(bed, x, 0.01));
  assert.ok(covers(bed, 2.1, 0.01) && covers(bed, -3, 0.01));
});

test('hidden strips, areas without the track and bridges above', () => {
  const all = draw([straight({ wire: true })]);
  const hidden = draw([straight({ wire: true, hidden: [{ line: [[0, -20], [0, 20]], width: 10 }] })]);
  close(area(hidden.bed), 110 * 2.6);
  close(area(hidden.wires), 110 * 0.05);
  const other = draw([straight({ hidden: [{ line: [[0, -20], [0, 20]], width: 10 }] }), track('b', [[-70, 10], [70, 10]])]);
  close(area(other.bed), 230 * 2.6);
  const off = draw([straight({ wire: true })], { off: [square(-10, -5, 10, 5)] });
  close(area(off.heads), 100 * 0.2);
  close(area(off.wires), 100 * 0.05);
  const below = draw([straight({ wire: true })], { bridgesAbove: [square(-10, -5, 10, 5)] });
  assert.deepEqual(below.bed, all.bed);
  close(area(below.wires), 100 * 0.05);
});

test('tracks lie in a bridge of a street', () => {
  const style = {
    road: 'asphalt', sidewalk: 'paving', kerb: 'stone', lane: 'white', crossing: 'zebra', kerbWidth: 0.15, kerbHeight: 0.12,
    lineWidth: 0.12, dashLength: 3, dashGap: 3.5, crossingWidth: 4, stripeWidth: 0.5, stripeGap: 0.5, junctionClearance: 1,
  };
  const over = new Streets({ streets: [{ key: 's', line: [[-20, 0], [20, 0]], width: 8 }] }, style);
  const on = over.outline({ ground: field });
  assert.equal(on.length, 1);
  assert.equal(on[0].length, 1);
  assert.notDeepEqual(on[0][0][0], on[0][0].at(-1));
  const xs = on[0][0].map(p => p[0]), ys = on[0][0].map(p => p[1]);
  close(Math.max(...xs), 20.9);
  close(Math.max(...ys), 4.15);
  const raised = { height: (x, y, z) => z + 6 };
  const laid = draw([straight()], { on, raised });
  close(area(laid.bed), 41.8 * 2.6);
  near(range(laid.bed, 2)[0], 6.09, 'no sides');
  near(range(laid.heads, 2)[1], 6.17);
  close(area(draw([straight()], { off: on }).bed) + area(laid.bed), 120 * 2.6);
});

test('a bank has walls to the ground and a bridge a slab on piers', () => {
  const height = (x, y, z) => z + 5;
  const bank = draw([straight()], { raised: { height } });
  assert.deepEqual(range(bank.bed, 2), [0, 5.09]);
  const meshes = make([straight({ wire: true })]).bridge('b', { ground: field, height, style: bridges });
  assert.deepEqual(meshes.map(m => m.id), ['b/bed', 'b/heads', 'b/wires', 'b/slab', 'b/piers']);
  const [bed, , wires, slab, piers] = meshes;
  assert.deepEqual([slab.material, piers.material], ['concrete', 'concrete']);
  near(range(bed, 2)[0], 5.09);
  near(range(slab, 2)[0], 4.49);
  near(range(slab, 2)[1], 5.09);
  near(range(wires, 2)[1], 10.67);
  close(area(slab), -120 * 2.6);
  assert.equal(piers.vertices.length, 12 * 32);
  assert.ok(range(piers, 1)[1] < 1.3);
  const no = options => make([straight()]).bridge('b', { ground: field, height, style: bridges, ...options }).some(m => m.id === 'b/piers');
  assert.ok(!no({ piers: false }));
  assert.ok(!no({ piers: { free: () => false } }));
  assert.ok(!no({ style: { ...bridges, pierSpacing: undefined } }));
});

test('masts stand beside the wire at whole steps', () => {
  const masts = (tracks, options) => make(tracks).masts('t', { ground: field, ...options });
  const row = masts([straight({ wire: true })]);
  assert.deepEqual(row.map(m => m.at[0]), [-50, -30, -10, 10, 30, 50]);
  const [first] = row;
  near(Math.abs(first.at[1]), 3);
  near(first.at[2], 0);
  assert.deepEqual([first.model, first.variation, first.id], ['mast', 0, 't/mast/-50,0']);
  assert.deepEqual(first.scale.map(v => Math.round(v * 1000) / 1000), [3, 1, 5.67]);
  // The arm points from the mast to the wire.
  near(first.at[0] + 3 * Math.cos(first.yaw), -50);
  near(first.at[1] + 3 * Math.sin(first.yaw), 0);
  assert.deepEqual(masts([straight()]), []);
  assert.deepEqual(masts([straight({ wire: true })], { bridgesAbove: [square(-20, -5, 20, 5)] }).map(m => m.at[0]), [-50, -30, 30, 50]);
  assert.deepEqual(masts([straight({ wire: true })], { map: [[995, 60], [1115, -60]] }).map(m => m.at[0]), [-45, -25, -5, 15, 35, 55]);
  const side = Math.sign(first.at[1]);
  const seen = [];
  const other = masts([straight({ wire: true })], { free: (foot, wire) => { seen.push([foot, wire]); return Math.sign(foot[1]) !== side; } });
  assert.deepEqual(other.map(m => Math.sign(m.at[1])), row.map(() => -side));
  near(seen[0][1][1], 0);
  assert.equal(masts([straight({ wire: true })], { free: () => false }).length, 0);
  // Not on the track beside it.
  assert.deepEqual(masts([straight({ wire: true }), track('b', [[-70, 3 * side], [70, 3 * side]])]).map(m => Math.sign(m.at[1])), row.map(() => -side));
  const up = masts([straight({ wire: true })], { raised: { height: (x, y, z) => z + 5 } });
  near(up[0].at[2], 0);
  near(up[0].scale[2], 10.67);
  const halves = [flatGround([-60, -60], [0, 60]), flatGround([0, -60], [60, 60])].flatMap(ground => masts([straight({ wire: true })], { ground }));
  assert.deepEqual(halves, row);
});

test('masts of a line that runs askew, on two tiles', () => {
  const [c, s] = [Math.cos(1.2), Math.sin(1.2)];
  const place = (u, v) => [23 + u * c - v * s, 11 + u * s + v * c];
  const local = ([x, y]) => [(x - 23) * c + (y - 11) * s, (y - 11) * c - (x - 23) * s];
  // The second track is on one side, so all masts of the first stand on the other. The third has no wire.
  const tracks = [track('a', [place(-80, 0), place(60, 0)], { wire: true }), track('b', [place(-80, 3.5), place(60, 3.5)], { wire: true }), track('c', [place(-80, 7), place(60, 7)])];
  const masts = ground => make(tracks).masts('t', { ground });
  const all = masts(field);
  const of = v => all.filter(m => Math.abs(local(m.at)[1] - v) < 1e-6);
  assert.deepEqual([of(-3).length, all.length], [6, 6], 'the track in the middle has room on no side');
  for (const { at, scale, yaw } of all) {
    const wire = [at[0] + scale[0] * Math.cos(yaw), at[1] + scale[0] * Math.sin(yaw)];
    near(local(wire)[1], 0);
    near(Math.abs(wire[1] % 20), 10);
  }
  const x = all[2].at[0];
  for (const edge of [x - 0.5, x + 0.5, x + 2.5, x + 3.5]) {
    const parts = [flatGround([-60, -60], [edge, 60]), flatGround([edge, -60], [60, 60])].flatMap(masts);
    assert.deepEqual(parts.map(m => m.id).sort(), all.map(m => m.id).sort());
  }
});

test('the parts of a track count from the first place to the last, however its line is cut', () => {
  const cut = draw([track('a', [[-70, 0], [-20, 0], [-20, 0], [31, 0], [70, 0]], { wire: true })]);
  const whole = draw([straight({ wire: true })]);
  for (const name of ['bed', 'heads', 'wires']) close(area(cut[name]), area(whole[name]));
});

test('two tiles meet at their border', () => {
  const tracks = [track('a', [[-70, -8], [-3, 0], [4, 1], [70, 20]], { wire: true }), track('b', [[-70, 20], [-3, 0]])];
  const sheet = x => ({ columns: 6, rows: 12, points: Array.from({ length: 91 }, (_, i) => {
    const px = x + (i % 7) * 10, py = 60 - Math.floor(i / 7) * 10;
    return [px, py, Math.sin(px / 9) + Math.cos(py / 7)];
  }) });
  const border = ground => new Set(make(tracks).meshes('t', { ground, detail: 'far' }).flatMap(m => m.indices.map(i => m.vertices[i]).filter(v => v[0] === 0).map(v => m.id + v.map(Math.fround).join())));
  const west = border(sheet(-60)), east = border(sheet(0));
  assert.ok(west.size > 8);

  assert.deepEqual([...west].sort(), [...east].sort());
});

test('bad tracks fail by name', () => {
  for (const [tracks, message] of [
    [[{ line: [[0, 0], [1, 0]] }], 'City tracks[0]: key is missing'],
    [[track('a', [[0, 0]])], 'Track "a": line must have two or more places'],
    [[straight(), straight()], 'Track "a": is there twice'],
    [[straight({ gauge: 0 })], 'Track "a": gauge must be a positive number'],
    [[straight({ hidden: [{ line: [[0, 0], [1, 1]] }] })], 'Track "a": hidden[0].width is missing'],
    [[straight({ hidden: [{ line: [[0, 0]], width: 1 }] })], 'Track "a": hidden[0].line must have two or more places'],
    [[straight({ width: 3 })], 'Track "a": unknown field width'],
  ]) assert.throws(() => make(tracks), { name: 'TypeError', message });
  assert.throws(() => make([straight({ gauge: 0.05 })]), { name: 'RangeError', message: 'Track "a": gauge must be wider than a rail' });
  assert.throws(() => make([], { ...rail, mast: undefined }), { message: 'Style: mast must be text' });
  const t = make([straight({ wire: true })]);
  assert.throws(() => t.meshes('t', { ground: field, onto: [] }), { message: 'Tracks: unknown option onto' });
  assert.throws(() => t.meshes('t', { ground: field, on: [[[0, 0]]] }), { name: 'TypeError', message: /^Tracks: on\[0\]\[0\]/ });
  assert.throws(() => t.meshes('t', { ground: field, off: [[]] }), { message: 'Tracks: off[0] must be a list of one or more rings' });
  assert.throws(() => t.meshes('t', { ground: field, off: [[[[0, 0], [1, 1]]]] }), { message: 'Tracks: off[0][0] must have three or more places' });
  assert.throws(() => t.masts('t', { ground: field, limit: 5 }), { message: 'Tracks: unknown option limit' });
  assert.throws(() => t.meshes('t', { ground: field, raised: {} }), { message: 'Tracks: raised.height must be a function' });
  assert.throws(() => t.bridge('t', { ground: field, height: () => 5 }), { message: 'Tracks: style must be an object' });
  assert.throws(() => t.masts('t', { ground: field, free: 1 }), { message: 'Tracks: free must be a function' });
  assert.throws(() => t.meshes('t', { ground: field, limit: 10 }), GeometryLimitError);
  assert.throws(() => make([straight({ wire: true })], { ...rail, mastSpacing: 1e-5 }).masts('t', { ground: field }), GeometryLimitError);
  assert.deepEqual(make([]).meshes('t', { ground: field }), []);
});
