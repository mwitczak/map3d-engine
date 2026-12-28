import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cross, triangles } from './support/triangles.mjs';
import { localImports } from '../scripts/local-imports.mjs';

localImports('kit');
const site = await import('./scenes/meadow.js');
const { inside, toLine } = await import('../kit/index.js');
const { HALF, HOUSES, PLANTING, ROUTES, TILE, VIEWS, WATER } = site;

const tiles = site.landTiles();

test('the land is three kilometres wide, whole and the same every time', () => {
  assert.equal(tiles.length, (2 * HALF / TILE) ** 2);
  assert.deepEqual(site.landTiles({ reach: 100 }), site.landTiles({ reach: 100 }));
  let area = 0;
  for (const { meshes } of tiles) for (const { id, vertices, indices } of meshes) {
    if (!/\/(?:grass|litter|grass>litter)$/.test(id)) continue;
    for (const face of triangles({ vertices, indices })) {
      const size = cross(...face) / 2;
      assert.ok(size > 0, 'the ground faces up');
      area += size;
    }
  }
  assert.equal(area, (2 * HALF) ** 2);
});

test('a part of the land is the same as in the whole', () => {
  const whole = new Map(tiles.map(t => [t.id, t]));
  const some = site.landTiles({ middle: [300, -300], reach: 200 });
  assert.ok(some.length > 3 && some.length < 20);
  for (const tile of some) assert.ok(whole.has(tile.id) && tile.meshes.length > 0, tile.id);
  for (const tile of some) assert.equal(JSON.stringify(tile) === JSON.stringify(whole.get(tile.id)), true, tile.id);
});

test('grass grows by the road in one part of the land and stays off the asphalt', () => {
  const blades = tiles.flatMap(t => t.instances).filter(p => /^(?:verge|meadow)/.test(p.model));
  assert.ok(blades.length > 2000 && blades.length < 6000, String(blades.length));
  for (const { at: [x, y] } of blades) assert.ok(ROUTES.every(r => toLine(x, y, r.line) > r.width / 2 + 0.8), 'grass on a road');
  assert.equal(site.landTiles({ blades: false }).reduce((sum, t) => sum + t.instances.filter(p => /^(?:verge|meadow)/.test(p.model)).length, 0), 0);
});

test('the planting covers what a wood, a road and a lake ask for', () => {
  const hedges = PLANTING.rows.filter(r => /hedge$/i.test(r.role));
  assert.deepEqual(hedges.map(h => h.role).sort(), ['clippedHedge', 'hedge']);
  assert.ok( hedges.every(({ line }) => line[0][0] < 0 && line.at(-1)[0] > 0), 'hedges cross x = 0');
  assert.ok(PLANTING.stands.some(s => s.role === 'dryWood') && PLANTING.stands.some(s => s.role === 'wetMargin'));
  const wood = PLANTING.stands[0].rings[0];
  assert.ok(ROUTES.some(r => r.line.some(([x, y]) => inside(wood, x, y))), 'a road leads through the wood');
  assert.equal(PLANTING.openings.length, 3);
  const [x, y] = PLANTING.plants.find(p => p.key === 'lone').at;
  assert.ok(PLANTING.stands.every(({ rings }) => rings.every(r => r.every(p => Math.hypot(p[0] - x, p[1] - y) > 60))), 'one tree stands alone');
  assert.ok(site.ground(640, -420) < WATER - 1 && site.ground(96, 34) > WATER + 1);
  assert.equal(new Set([...PLANTING.stands, ...PLANTING.rows, ...PLANTING.plants].map(p => p.key)).size, PLANTING.stands.length + PLANTING.rows.length + PLANTING.plants.length);
});

test('plain plants keep out of the way and a moved one is the only change', () => {
  const at = tiles => new Map(tiles.flatMap(t => t.instances.map(p => [p.at.join(), p])));
  const before = at(site.plainTiles()), after = at(site.plainTiles({ moved: { lone: [99, 34] } }));
  assert.ok(before.size > 400, String(before.size));
  for (const { at: [x, y] } of before.values()) {
    assert.ok(ROUTES.every(r => toLine(x, y, r.line) >= r.width / 2 + 1), 'a plant on a road');
    assert.ok(HOUSES.every(h => Math.hypot(x - h.at[0], y - h.at[1]) > 5), 'a plant in a house');
  }
  assert.equal([...before.keys()].filter(k => !after.has(k)).length, 1);
  assert.equal([...after.keys()].filter(k => !before.has(k)).length, 1);
});

test('every view looks at something from above the ground', () => {
  assert.deepEqual(VIEWS.filter(v => !['drive', 'hedge', 'lone', 'edge', 'glade', 'village', 'shore', 'pines', 'zenith', 'far'].includes(v)), []);
  for (const name of VIEWS) {
    const { eye, target } = site.cameraAt(name);
    assert.ok([...eye, ...target].every(Number.isFinite) && eye[2] > site.ground(eye[0], eye[1]) + 1, name);
  }
});
