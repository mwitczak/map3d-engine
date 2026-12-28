import assert from 'node:assert/strict';
import test from 'node:test';
import { signedArea as area2D, triangles } from './support/triangles.mjs';
import { GeometryLimitError, Land, flatGround } from '../city/index.js';
import { flattenLakes, lakeBank } from '../kit/index.js';

const style = {
  terrain: 'earth',
  cover: {
    water: 'canal',
    pavement: 'paving',
    parking: 'macadam',
    bank: 'creek-bank',
    park: 'lawn',
    meadow: 'pasture',
    urban: 'courtyard',
    'crop.cereal': 'corn',
    'crop.cereal.row': 'corn-row',
    orchard: 'orchard-bed',
    'orchard.row': 'orchard-row',
  },
  rock: 'granite',
  rockGrade: 0.6,
  bankWidth: 2,
};

function makeGround(west, south, east, north, cols, rows, zAt = () => 0) {
  const points = [];
  for (let r = 0; r <= rows; r++) {
    const y = north - ((north - south) * r) / rows;
    for (let c = 0; c <= cols; c++) {
      const x = west + ((east - west) * c) / cols;
      points.push([x, y, zAt(x, y)]);
    }
  }
  return { columns: cols, rows, points };
}

test('landcover drapes non-overlapping polygons with priority and holes over sloped ground', () => {
  const ground = makeGround(-20, -20, 20, 20, 4, 4, (x, y) => 0.1 * x + 0.05 * y);
  const land = new Land({
    areas: [
      { key: 'u', kind: 'urban', outer: [[-20, -20], [20, -20], [20, 20], [-20, 20]] },
      {
        key: 'p',
        kind: 'park',
        outer: [[-10, -10], [10, -10], [10, 10], [-10, 10]],
        holes: [[[-2, -2], [2, -2], [2, 2], [-2, 2]]],
      },
      { key: 's', kind: 'pavement', outer: [[0, -10], [10, -10], [10, 10], [0, 10]] },
    ],
  }, { ...style, rock: undefined });
  const meshes = land.meshes('c', { ground });
  const byMat = Object.fromEntries(meshes.map(m => [m.material, m]));
  assert.ok(Math.abs(area2D(byMat.paving) - 200) < 1e-4, `paving ${area2D(byMat.paving)}`);
  assert.ok(Math.abs(area2D(byMat.lawn) - 192) < 1e-4, `lawn ${area2D(byMat.lawn)}`);
  assert.ok(Math.abs(area2D(byMat.courtyard) - 1208) < 1e-4, `courtyard ${area2D(byMat.courtyard)}`);
  for (const m of meshes) {
    assert.ok(m.vertices.every(([x, y, z]) => Math.abs(z - (0.1 * x + 0.05 * y)) < 1e-5));
  }
});

test('waterways buffer rounded channels with banks clipped against lake polygons', () => {
  const ground = flatGround([-30, -30], [30, 30]);
  const land = new Land({
    areas: [{ key: 'lake', kind: 'water', outer: [[-10, -10], [10, -10], [10, 10], [-10, 10]] }],
    waterways: [{ key: 'brook', line: [[-25, 0], [25, 0]], width: 4 }],
  }, { ...style, rock: undefined });
  const meshes = land.meshes('w', { ground });
  const byMat = Object.fromEntries(meshes.map(m => [m.material, m]));
  const total = meshes.reduce((s, m) => s + area2D(m), 0);
  assert.ok(Math.abs(total - 3600) < 1e-3, `total area ${total}`);
  assert.ok(area2D(byMat.canal) > 400 + 30 * 4 * 0.9, 'lake + river channels present');
  assert.ok(area2D(byMat['creek-bank']) > 20, 'stream banks present outside lake');
});

test('a cover kind cannot duplicate the terrain mesh name', () => {
  const ground = flatGround([0, 0], [20, 20]);
  const areas = [{ kind: 'grass', outer: [[0, 0], [10, 0], [10, 20], [0, 20]] }];
  const meshes = new Land({ areas }, { terrain: 'grass', cover: { grass: 'lawn' } }).meshes('c', { ground });
  assert.deepEqual(meshes.map(m => m.material).sort(), ['grass', 'lawn']);
  assert.equal(new Set(meshes.map(m => m.id)).size, meshes.length);
  assert.ok(meshes.every(m => Math.abs(area2D(m) - 200) < 1e-4));
});

test('unkeyed fields keep their own crop-row directions', () => {
  const ground = flatGround([-20, 0], [20, 20]);
  const areas = [
    { kind: 'farmland', axis: 0, outer: [[-20, 0], [0, 0], [0, 20], [-20, 20]] },
    { kind: 'farmland', axis: Math.PI / 2, outer: [[0, 0], [20, 0], [20, 20], [0, 20]] },
  ];
  const rows = { farmland: { pitch: 5, width: 1 } };
  const meshes = new Land({ areas }, { ...style, rows }).meshes('farm', { ground });
  assert.equal(new Set(meshes.map(m => m.id)).size, meshes.length);
  const fields = new Set();
  for (const mesh of meshes.filter(m => m.material === 'corn-row')) {
    for (const triangle of triangles(mesh)) {
      const axis = triangle.some(p => p[0] < 0) ? 1 : 0;
      const values = triangle.map(p => p[axis]);
      assert.ok(Math.max(...values) - Math.min(...values) <= 1.00001);
      fields.add(axis);
    }
  }
  assert.equal(fields.size, 2);
});

test('crop bands reject unsafe or excessive cuts in a scaled frame', () => {
  const ground = flatGround([1, 0], [21, 20]);
  const areas = [{ kind: 'farmland', axis: Math.PI / 2, outer: [[1, 0], [21, 0], [21, 20], [1, 20]] }];
  const land = new Land({ areas }, style);
  for (const eastScale of [1e20, 1e7])
    assert.throws(() => land.meshes('farm', { ground, frame: { east: 0, north: 0, eastScale } }), GeometryLimitError);
});

test('farmland and orchard slice alternating crop row bands deterministically', () => {
  const ground = flatGround([-20, -20], [20, 20]);
  const city = {
    areas: [
      { key: 'f1', kind: 'farmland', axis: 0, outer: [[-18, -18], [0, -18], [0, 18], [-18, 18]] },
      { key: 'o1', kind: 'orchard', axis: Math.PI / 4, outer: [[2, -18], [18, -18], [18, 18], [2, 18]] },
    ],
  };
  const a = new Land(city, { ...style, rock: undefined }, { seed: 3 }).meshes('farm', {
    ground,
    frame: { east: 10, north: 5, eastScale: 1 },
  });
  const b = new Land(city, { ...style, rock: undefined }, { seed: 3 }).meshes('farm', {
    ground,
    frame: { east: 10, north: 5, eastScale: 1 },
  });
  assert.deepEqual(a, b);
  const mats = new Set(a.map(m => m.material));
  assert.ok(mats.has('corn') && mats.has('corn-row') && mats.has('orchard-bed') && mats.has('orchard-row'));
});

test('steep natural terrain separates into rock while artificial surfaces stay intact', () => {
  const ground = makeGround(-10, -10, 10, 10, 2, 2, x => (x > 0 ? x * 1.2 : 0));
  const meshes = new Land({
    areas: [{ key: 'walk', kind: 'pavement', outer: [[0, 0], [10, 0], [10, 10], [0, 10]] }],
  }, style).meshes('slope', { ground });
  const mats = Object.fromEntries(meshes.map(m => [m.material, m]));
  assert.ok(mats.granite && area2D(mats.granite) > 90, 'steep earth slope became rock');
  assert.ok(mats.paving && Math.abs(area2D(mats.paving) - 100) < 1e-4, 'sloped pavement stays paving');
});

test('validation rejects invalid areas, waterways, styles and limits', () => {
  assert.throws(() => new Land({ areas: [{ outer: [[0, 0], [1, 0], [1, 1]] }] }, style), /kind is missing/);
  assert.throws(() => new Land({ waterways: [{ line: [[0, 0], [5, 0]] }] }, style), /width is missing/);
  assert.throws(() => new Land({}, { ...style, terrain: '' }), /terrain is missing/);
  assert.throws(() => new Land({}, { ...style, rows: { orchard: { pitch: 0.2, width: 0.15 } } }), /at least 0\.1 metres/);
  assert.throws(() => new Land({}, style).meshes('lim', { ground: flatGround([0, 0], [20, 20]), limit: 1 }), GeometryLimitError);
});

const turned = (points, angle, at = [0, 0]) => points.map(([x, y]) => [
  at[0] + x * Math.cos(angle) - y * Math.sin(angle),
  at[1] + x * Math.sin(angle) + y * Math.cos(angle),
]);
const box = (w, h) => [[-w, -h], [w, -h], [w, h], [-w, h]];

test('lake banks tell water from land along slanted shores', () => {
  const at = [30, -20];
  for (const degrees of [0, 20, 45, 70, 90, 135, 200, 315]) for (const reverse of [false, true]) {
    const angle = degrees * Math.PI / 180;
    const rings = [turned(box(60, 40), angle, at), turned(box(15, 10), angle, at)];
    if (reverse) for (const ring of rings) ring.reverse();
    const bank = lakeBank({ outline: [rings], level: 3 }, () => 0, 200);
    for (let u = -88; u <= 88; u += 6) for (let v = -67; v <= 67; v += 6) {
      const [[x, y]] = turned([[u, v]], angle, at);
      const outer = Math.max(Math.abs(u) - 60, Math.abs(v) - 40), island = Math.max(Math.abs(u) - 15, Math.abs(v) - 10);
      const wet = outer < 0 && island > 0, d = bank.distance(x, y);
      assert.equal(d < 0, wet, `${degrees} degrees, reversed ${reverse}: ${d} at ${u}, ${v}`);
      if (outer < 0 && island < 0) assert.ok(Math.abs(d + island) < 1e-9, `island shore ${d} at ${u}, ${v}`);
    }
  }
});

test('a lake turned by 45 degrees is level inside and leaves the land outside alone', () => {
  const height = (x, y) => 100 + 0.1 * x, outline = [[turned(box(50, 50), Math.PI / 4)]];
  assert.ok(Math.abs(lakeBank({ outline }, height, 10).level - 100) < 1e-9, 'level comes from water samples only');
  const flat = flattenLakes(height, [{ outline, level: 90 }], { cell: 2 });
  for (const [x, y] of [[0, 0], [60, 0], [-60, 0], [0, 60], [0, -60], [30, 30], [-30, 30]]) assert.equal(flat(x, y), 90, `water at ${x}, ${y}`);
  for (const [x, y] of [[50, 50], [-50, 50], [50, -50], [-50, -50], [60, 30], [-60, -30]]) assert.equal(flat(x, y), height(x, y), `land at ${x}, ${y}`);
});
