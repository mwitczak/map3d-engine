import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { Buildings } from '../city/index.js';

const style = {
  wallPalette: ['white'], facades: { red: 'red' }, roofMaterials: {}, flatRoof: 'flat', pitchedRoof: 'flat', glazing: 'glass', trim: 'trim',
  balconyKinds: [], balconyEvery: 2, balconyDepth: 0.9, bayWidth: 3, storeyHeight: 3, windowWidth: 1.3, windowHeight: 1.5,
  sillHeight: 0.85, roofSlope: 0.5, occupied: { glazing: 'glass', fraction: 0 },
};
const materials = { white: { color: [0.8, 0.8, 0.8] }, red: { color: [0.9, 0.15, 0.1] } };
const box = (x0, y0, x1, y1) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
const house = (key, ring, height, more) => ({ key, outer: ring, height, roof: { shape: 'flat' }, ...more });
const buildings = (list, more) => new Buildings({ buildings: list, ...more }, style);
/** Open sky from 0 to 1 and its lean along X and Y, at one of the four heights. */
function at(light, x, y, layer = 0) {
  const [i, j] = [Math.floor(x / 2.5) - light.at[0], Math.floor(y / 2.5) - light.at[1]];
  const [open, u, v] = light.sky.slice(3 * (4 * (j * light.columns + i) + layer));
  return [open / 255, (u - 128) / 127, (v - 128) / 127];
}

/** A courtyard of 10 m between walls of 12 m, a lane between houses of 15 m and one red wall. The images of the engine use it too. */
const yard = [
  house('w', box(-12.5, -12.5, -5, 12.5), 12), house('e', box(5, -12.5, 12.5, 12.5), 12),
  house('s', box(-5, -12.5, 5, -5), 12), house('n', box(-5, 5, 5, 12.5), 12),
];
const lane = [house('a', box(270, -20, 295, 20), 15), house('b', box(305, -20, 330, 20), 15)];
const wall = [house('wall', box(-110, -1.25, -90, 1.25), 12, { facade: 'red' })];
const examples = () => ({
  yard: buildings(yard).light([-20, -20, 20, 20], { materials }),
  lane: buildings(lane).light([270, -20, 330, 20], { materials }),
  wall: buildings(wall).light([-120, -20, -80, 20], { materials }),
});

test('a courtyard sees less of the sky than a field, and more of it further up', () => {
  const { yard: light } = examples();
  assert.deepEqual([light.at, light.columns, light.rows], [[-8, -8], 16, 16]);
  assert.deepEqual([light.ground.length, light.walls.length, light.sky.length], [256, 768, 3072]);
  const levels = [0, 1, 2, 3].map(l => at(light, 1, 1, l)[0]);
  assert.ok(levels[0] < 0.25 && levels[0] < levels[1] && levels[1] < levels[2] && levels[3] > 0.99, `${levels}`);
  assert.ok(at(light, -19, -19)[0] > 0.8);
  assert.ok(light.ground.every(z => z === 0));
  // The middle of the yard has walls on all sides alike.
  for (const lean of [1, 2]) assert.ok(Math.abs(at(light, 1, 1)[lean] + at(light, -1, -1)[lean]) < 0.02);
});

test('the open side of a wall is where the light comes from', () => {
  const { wall: light } = examples();
  const [north, south, across] = [at(light, -99, 4), at(light, -99, -4), at(light, -101, 4)];
  assert.ok(north[2] > 0.3 && south[2] < -0.3, `${north} ${south}`);
  assert.ok(Math.abs(north[1] + across[1]) < 0.02);
  const cell = 3 * ((8 + 1) * light.columns + 8);
  [230, 38, 26].forEach((v, i) => assert.ok(Math.abs(light.walls[cell + i] - v) <= 1));
});

test('two tiles agree on what lies along their border, and neighbours count', () => {
  const whole = buildings(lane).light([250, -40, 350, 40]);
  const left = buildings([lane[0]], { neighbours: [lane[1]] }).light([250, -40, 300, 40]);
  const right = buildings([lane[1]], { neighbours: [lane[0]] }).light([300, -40, 350, 40]);
  assert.equal(left.columns + right.columns, whole.columns);
  for (let j = 0; j < whole.rows; j++) {
    const row = (l, from, count) => l.sky.slice(12 * (j * l.columns + from), 12 * (j * l.columns + from + count));
    assert.deepEqual(row(left, 0, 20), row(whole, 0, 20));
    assert.deepEqual(row(right, 0, 20), row(whole, 20, 20));
  }
  assert.ok(at(left, 299, 0)[0] < at(buildings([lane[0]]).light([250, -40, 300, 40]), 299, 0)[0] - 0.1);
});

test('pitched roofs, slopes, courtyards and other solids take part', () => {
  const ring = box(0, 0, 20, 20);
  const roof = shape => buildings([house('a', ring, 14, { roof: { shape, height: 6 } })]).light([-20, -20, 40, 40]);
  assert.ok(at(roof('pyramidal'), -9, 10, 2)[0] > at(roof('flat'), -9, 10, 2)[0]);
  const hill = buildings([house('a', ring, 8, { base: 50 })]).light([-20, -20, 40, 40]);
  assert.ok(hill.ground.every(z => z === 50));
  assert.deepEqual(hill.sky, buildings([house('a', ring, 8)]).light([-20, -20, 40, 40]).sky);
  const hollow = buildings([house('a', ring, 12, { holes: [box(5, 5, 15, 15)] })]).light([-20, -20, 40, 40]);
  assert.ok(at(hollow, 11, 11)[0] < 0.3);
  const solid = buildings([]).light([-20, -20, 40, 40], { solids: [{ outer: ring, base: 0, top: 14 }] });
  assert.deepEqual(solid.sky, roof('flat').sky);
});

test('the light below a wide bridge comes in from its sides and fades towards the middle', () => {
  const top = 8, color = [0.2, 0.4, 0.6];
  const light = (width, bounds, more = []) => buildings([]).light(bounds,
    { solids: [{ outer: box(-width / 2, -80, width / 2, 80), base: 0, top, color }, ...more] });
  const middles = [8, 12, 16, 24, 40].map(width => {
    const whole = light(width, [-40, -20, 40, 20]);
    const half = width / 2, places = [];
    for (let x = 1.25 - 40; x < 40; x += 2.5) places.push(x);
    for (const layer of [0, 1]) {
      const row = places.map(x => at(whole, x, 1, layer));
      places.forEach((x, i) => {
        const [open, lean] = row[i], name = `${width} m wide, layer ${layer}, x ${x}: ${row.map(v => v[0].toFixed(2))}`;
        // Both sides are alike, up to the places where the rays meet the edge.
        assert.ok(Math.abs(open - row.at(-1 - i)[0]) < 0.12, name);
        if (Math.abs(x) < half) assert.ok(open > 0.1 && open < 0.7, name);
        // No step inwards makes it lighter by more than the edge of a cell can, and the ground has no hard edge.
        if (i && x < 0) assert.ok(open - row[i - 1][0] < 0.06 && (layer || row[i - 1][0] - open < 0.25), name);
        // Light comes from the nearer side.
        if (Math.abs(x) < half && Math.abs(x) > 2.5) assert.ok(lean * x > 0, `${name}, lean ${lean}`);
      });
    }
    // Walls below the bridge have its colour everywhere.
    const cell = 3 * (8 * whole.columns + 16);
    assert.deepEqual(whole.walls.slice(cell, cell + 3), color.map(v => Math.round(255 * v)), `${width}`);
    // A border along the middle of the bridge or across it changes nothing.
    const west = light(width, [-40, -20, 0, 20]), south = light(width, [-40, -20, 40, 0]);
    for (const x of places) {
      if (x < 0) assert.deepEqual(at(west, x, 1), at(whole, x, 1));
      assert.deepEqual(at(south, x, -1), at(whole, x, -1));
    }
    return at(whole, 1, 1)[0];
  });
  assert.ok(middles.every((v, i) => !i || v <= middles[i - 1] + 0.01), `${middles}`);
  assert.ok(middles[2] < 0.55 && middles[3] < 0.4, `${middles}`);
  // Houses along the bridge hide part of what comes in.
  const houses = [-1, 1].map(side => ({ outer: box(...[side * 18, side * 30].sort((a, b) => a - b).flatMap((x, i) => [x, i ? 80 : -80])), base: 0, top: 12 }));
  assert.ok(at(light(24, [-40, -20, 40, 20], houses), 1, 1)[0] < middles[3] - 0.1);
});

test('a tile without buildings near it needs no light', () => {
  assert.equal(buildings(yard).light([100, 100, 200, 200]), undefined);
  const far = buildings(yard).light([20, -40, 220, 40]);
  const last = far.columns - 1;
  assert.equal(far.ground[last], null);
  assert.deepEqual(far.sky.slice(12 * last, 12 * last + 3), [255, 128, 128]);
});

test('wrong bounds, materials and solids are rejected', () => {
  const light = (bounds, options) => () => buildings(yard).light(bounds, options);
  for (const bounds of [undefined, [0, 0, 1], [0, 0, 0, 1], [0, 0, NaN, 1]]) assert.throws(light(bounds), /bounds must be/);
  assert.throws(light([0, 0, 2600, 10]), RangeError);
  assert.throws(light([0, 0, 10, 10], { materials: { white: {} } }), /materials.white must have a color/);
  assert.throws(light([0, 0, 10, 10], { solids: [{ outer: [], base: 1 }] }), /top is missing/);
  assert.throws(light([0, 0, 10, 10], { solids: [{ outer: [], base: 1, top: 0 }] }), /top lies below base/);
});

test('the example that the engine draws is up to date', () => {
  const url = new URL('../fixtures/light.json', import.meta.url);
  assert.deepEqual(JSON.parse(readFileSync(url, 'utf8')), examples());
});

