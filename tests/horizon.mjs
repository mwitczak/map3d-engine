import assert from 'node:assert/strict';
import test from 'node:test';
import { cross, triangles } from './support/triangles.mjs';
import { GeometryLimitError, Horizon } from '../city/index.js';
import { joinFields } from '../kit/index.js';

const style = {
  terrain: 'earth',
  cover: { urban: 'paving', forest: 'moss', meadow: 'grass', farmland: 'crop' },
  walls: ['cream', 'brick'],
  roofs: ['tile', 'slate'],
  flatRoof: 'tar',
  canopy: 'leaves',
};
const GROUND = new Set(['earth', 'paving', 'moss', 'grass', 'crop']);
const box = [[-300, 200], [300, -200]];
const relief = (x, y) => 12 + 0.02 * x - 0.03 * y + 3 * Math.sin(x / 90) * Math.cos(y / 70);

const sheets = tiles => tiles.flatMap(t => t.meshes.filter(m => GROUND.has(m.material)).flatMap(m => [...triangles(m)])).filter(t => Math.abs(cross(...t)) > 1e-6);
const bodies = tiles => tiles.flatMap(t => t.meshes.filter(m => !GROUND.has(m.material)));
const indices = tiles => tiles.flatMap(t => t.meshes).reduce((sum, m) => sum + m.indices.length, 0);
const area = ring => ring.reduce((sum, a, i) => {
  const b = ring[(i + 1) % ring.length];
  return sum + (a[0] * b[1] - a[1] * b[0]) / 2;
}, 0);

function borderOf([[west, north], [east, south]], cell, height) {
  const columns = (east - west) / cell, rows = (north - south) / cell, out = [];
  for (let i = 0; i < columns; i++) out.push([west + i * cell, north]);
  for (let j = 0; j < rows; j++) out.push([east, north - j * cell]);
  for (let i = columns; i > 0; i--) out.push([west + i * cell, south]);
  for (let j = rows; j > 0; j--) out.push([west, north - j * cell]);
  return out.map(([x, y]) => [x, y, height(x, y)]);
}

function openEdges(faces) {
  const edges = new Map(), name = p => p.join();
  for (const face of faces) {
    face.forEach((a, i) => {
      const b = face[(i + 1) % 3], back = `${name(b)}|${name(a)}`, own = `${name(a)}|${name(b)}`;
      assert.ok(!edges.has(own), 'two triangles lie on the same side of an edge');
      if (edges.has(back)) edges.delete(back);
      else edges.set(own, [a, b]);
    });
  }
  return [...edges.values()];
}

function grid(half, cell, columns, rows, height) {
  const values = Float32Array.from({ length: columns * rows }, (_, k) =>
    height((k % columns) * cell - half[0], Math.floor(k / columns) * cell - half[1]));
  return { half, cell, columns, rows, values };
}

test('nested grids share every edge, including steep seams and the outer horizon', () => {
  const grids = [
    grid([4, 3], 1, 9, 7, (x, y) => 70 * x - 40 * y + x * y),
    grid([11, 9], 2.5, 10, 9, (x, y) => 200 + x * y),
    grid([20, 15], 5, 9, 7, (x, y) => 10 - 2 * x + y),
  ];
  const { triangles, edge, height } = joinFields(grids);
  const levels = grids.map(() => []);
  triangles((face, level) => levels[level].push(face));
  const faces = levels.flat();
  let total = 0;
  for (const face of faces) {
    assert.ok(cross(...face) > 0);
    total += cross(...face) / 2;
    const [x, y, z] = [0, 1, 2].map(i => (face[0][i] + face[1][i] + face[2][i]) / 3);
    assert.ok(Math.abs(height(x, y) - z) < 1e-8);
  }
  assert.equal(total, 40 * 30);
  assert.equal(height(4, 3), 172);
  assert.equal(height(100, 100), height(20, 15));
  for (let i = 1; i < grids.length; i++) {
    const border = openEdges(levels.slice(0, i).flat());
    const reverse = new Set(openEdges(levels[i]).map(([a, b]) => `${b}|${a}`));
    assert.equal(border.length, 2 * (grids[i - 1].columns + grids[i - 1].rows - 2));
    for (const [a, b] of border) {
      assert.ok(reverse.has(`${a}|${b}`));
      const [x, y, z] = a.map((v, k) => (v + b[k]) / 2);
      for (const d of [-1e-7, 0, 1e-7]) {
        const h = a[0] === b[0] ? height(x + d, y) : height(x, y + d);
        assert.ok(Math.abs(h - z) < 0.001, `step at ${x},${y}`);
      }
    }
  }
  assert.equal(openEdges(faces).length, edge.length);
  const horizon = new Horizon({ edge, exactEdge: true, height: relief, cell: 2, skirt: 0, outer: 140 }, { terrain: 'earth' });
  for (const [x, y, z] of edge) assert.ok(Math.abs(horizon.height(x, y) - z) < 1e-8);
  const outside = openEdges([...faces, ...sheets(horizon.tiles('far'))]);
  assert.equal(outside.length, edge.length);
  for (const [x, y] of outside.flat()) assert.ok(Math.abs(Math.hypot(x, y) - 140) < 1e-8);
});

test('aligned grids keep the fine heights even if the coarse grid has no data under them', () => {
  const fine = grid([2, 2], 1, 5, 5, (x, y) => x * x + 2 * y * y);
  const coarse = grid([4, 4], 2, 5, 5, (x, y) => Math.max(Math.abs(x), Math.abs(y)) <= 2 ? NaN : 20);
  const { triangles, edge, height } = joinFields([fine, coarse]);
  const faces = [];
  triangles(face => faces.push(face));
  assert.equal(openEdges(faces).length, edge.length);
  assert.equal(height(-2, 1), 6);
  assert.equal(height(2.5, 0), 8);
  const wide = grid([16, 16], 2, 17, 17, (x, y) => Math.max(Math.abs(x), Math.abs(y)) <= 2 ? NaN : 20);
  const joined = joinFields([fine, wide]);
  for (const x of [-4 - 1e-15, 4 + 1e-15]) assert.ok(Math.abs(joined.height(x, 0) - 20) < 1e-10);
});

test('nested grids reject invalid dimensions, collapsed coordinates and overlapping boundaries', () => {
  const fine = grid([2, 2], 1, 5, 5, relief);
  assert.throws(() => joinFields([]), /nonempty/);
  assert.throws(() => joinFields([fine]).height(NaN, 0), /finite place/);
  assert.throws(() => joinFields([{ ...fine, columns: 6 }]), /invalid grid/);
  assert.throws(() => joinFields([{ ...fine, half: [1e9, 2] }]), /distinct/);
  assert.throws(() => joinFields([fine, grid([2, 4], 2, 5, 5, relief)]), /strictly enclose/);
  assert.throws(() => joinFields([fine, grid([4, 4], 1, 9, 9, relief)]), /coarser/);
  assert.throws(() => joinFields([grid([2, 2], 1, 5, 5, () => NaN)]), /invalid height/);
});

test('crest samples preserve a narrow summit without adding triangles or raising the inner edge', () => {
  const edge = borderOf([[-80, 80], [80, -80]], 40, () => 5);
  const summit = [733.175, -205.75, 271], [x, y, z] = summit;
  const height = (a, b) => Math.max(5, z - 10000 * Math.hypot(a - x, b - y));
  const shape = { edge, exactEdge: true, cell: 40, height, skirt: 0, outer: 1600 };
  const build = crests => new Horizon({ ...shape, crests }, { terrain: 'earth' });
  const crests = [summit, [x + 0.05, y, 80], [81, 0, 90], [-80, 0, 900], [0, 0, 900], [2000, 0, 900]];
  const before = build().tiles('far'), raised = build(crests), tiles = raised.tiles('far');
  assert.ok(sheets(before).flat().every(p => p[2] === 5));
  assert.equal(indices(tiles), indices(before));
  assert.deepEqual(tiles, build([...crests].reverse()).tiles('far'));
  const points = sheets(tiles).flat();
  assert.deepEqual(new Set(points.map(p => p[2])), new Set([5, 90, z]));
  const [a, b] = points.find(p => p[2] === z);
  assert.ok(Math.abs(raised.height(a, b) - z) < 1e-8);
  for (const [x, y, z] of edge) assert.ok(Math.abs(raised.height(x, y) - z) < 1e-8);
  assert.deepEqual(openEdges(sheets(tiles)), openEdges(sheets(before)));
});

test('a forest uses at most one 18-triangle crown per cell and no instances', () => {
  const shape = { inner: 300, cell: 20, outer: 1000, skirt: 0, cover: () => 'forest' };
  const bare = new Horizon(shape, { terrain: 'earth' }).tiles('far');
  const wood = new Horizon(shape, { terrain: 'earth', canopy: 'leaves' }).tiles('far');
  const cells = sheets(bare).length / 2, extra = (indices(wood) - indices(bare)) / 3;
  assert.ok(extra > 0 && extra <= 18 * cells);
  assert.equal(extra % 18, 0);
  assert.ok(wood.every(tile => !tile.instances.length));
  assert.ok(bodies(wood).every(mesh => mesh.material === 'leaves'));
});

test('disabled crest and edge options keep the default tiles byte for byte', () => {
  const edge = borderOf(box, 100, relief);
  const data = options => JSON.stringify(new Horizon({ edge, outer: 1000, ...options }, style).tiles('far'));
  assert.equal(data({ exactEdge: false, crests: [] }), data({}));
});

test('the sheet starts at exactly the points of the detailed ground and has no gap', () => {
  const border = borderOf(box, 10, relief);
  const cases = {
    edge: { edge: border, outer: 3000 },
    'edge and height': { edge: border.map(([x, y, z]) => [x, y, z + 4]), height: relief, outer: 3000 },
    step: { inner: box, step: 10, height: relief, outer: 3000 },
  };
  for (const [name, shape] of Object.entries(cases)) {
    const expected = new Set((shape.edge ?? border).map(p => p.join()));
    const open = openEdges(sheets(new Horizon(shape, style).tiles('far')));
    const inside = open.filter(([a, b]) => Math.max(Math.hypot(...a.slice(0, 2)), Math.hypot(...b.slice(0, 2))) < 2999);
    assert.equal(inside.length, border.length, name);
    for (const p of inside.flat()) assert.ok(expected.has(p.join()), `${name}: ${p} is not a point of the edge`);
    for (const p of open.filter(e => !inside.includes(e)).flat()) assert.ok(Math.abs(Math.hypot(p[0], p[1]) - 3000) < 1e-6);
  }
});

test('a wall below the edge closes small gaps', () => {
  const shape = { edge: borderOf(box, 20, relief), outer: 2000 };
  const walls = tiles => tiles.flatMap(t => t.meshes.filter(m => m.material === 'earth').flatMap(m => [...triangles(m)])).filter(t => Math.abs(cross(...t)) < 1e-6);
  const wall = walls(new Horizon({ ...shape, skirt: 3 }, style).tiles('far'));
  assert.equal(wall.length, 2 * shape.edge.length);
  for (const [x, y, z] of wall.flat()) assert.ok([0, 3].some(d => Math.abs(relief(x, y) - d - z) < 1e-9));
  assert.equal(walls(new Horizon({ ...shape, skirt: 0 }, style).tiles('far')).length, 0);
});

test('the sheet covers the ring once, faces up and stays within the radii', () => {
  for (const inner of [250, box]) {
    const outer = 4000, tiles = new Horizon({ inner, outer }, style).tiles('far');
    const faces = sheets(tiles);
    let covered = 0;
    for (const face of faces) {
      assert.ok(cross(...face) > 0, 'a triangle faces down');
      covered += cross(...face) / 2;
    }
    const hole = inner === 250 ? Math.PI * 250 ** 2 : 600 * 400;
    const full = Math.PI * outer ** 2 - hole;
    assert.ok(Math.abs(covered / full - 1) < 0.003, `${covered} of ${full}`);
    for (const m of tiles.flatMap(t => t.meshes)) {
      for (const [x, y] of m.vertices) {
        assert.ok(Math.hypot(x, y) <= outer + 1e-6);
        if (inner === 250) assert.ok(Math.hypot(x, y) >= 249, `${m.id} reaches into the hole`);
        else assert.ok(Math.max(Math.abs(x) / 300, Math.abs(y) / 200) >= 1 - 1e-9, `${m.id} reaches into the hole`);
      }
    }
  }
});

test('an uneven edge around a chosen centre works', () => {
  const edge = [[500, 0, 3], [560, 180, 9], [420, 150, 5], [300, 320, 2], [250, 40, 7], [330, -90, 4]];
  const horizon = new Horizon({ edge, center: [400, 60], outer: 1500, hills: { height: 0 } }, style);
  const faces = sheets(horizon.tiles('far'));
  assert.ok(faces.every(face => cross(...face) > 0));
  const covered = faces.reduce((sum, face) => sum + cross(...face) / 2, 0);
  assert.ok(Math.abs(covered / (Math.PI * 1500 ** 2 - area(edge)) - 1) < 0.003);
  for (const [x, y, z] of edge) assert.ok(Math.abs(horizon.height(x, y) - z) < 0.01);
  assert.ok(Math.abs(horizon.height(400, 1500) - 5) < 1e-9);
});

test('heights follow the edge, blend into the terrain and rise into hills', () => {
  const raised = { edge: borderOf(box, 20, (x, y) => relief(x, y) + 10), height: relief, outer: 5000, cell: 20, blend: 600 };
  const plain = new Horizon(raised, style);
  const above = x => plain.height(x, 0) - relief(x, 0);
  assert.ok(Math.abs(above(300) - 10) < 1e-6);
  let before = plain.height(300, 0);
  for (let x = 301; x < 1200; x++) {
    const z = plain.height(x, 0);
    assert.ok(Math.abs(z - before) < 0.2, `a step of ${z - before} at ${x}`);
    before = z;
  }
  assert.ok(Math.abs(above(1000)) < 1);

  const level = shape => new Horizon({ inner: 300, outer: 5000, ...shape }, style);
  const hilly = level({ hills: { height: 100, size: 800 } }), flat = level({ hills: { height: 0 } });
  const places = Array.from({ length: 400 }, (_, i) => [i * 2.4, 300.5 + i * 11.6]).map(([a, r]) => [r * Math.cos(a), r * Math.sin(a)]);
  const heights = places.map(p => hilly.height(...p));
  assert.ok(Math.abs(heights[0]) < 0.1 && Math.max(...heights) > 60);
  assert.ok(heights.every(z => z >= 0 && z <= 100));
  assert.ok(places.every(p => flat.height(...p) === 0));
});

test('height gives the drawn ground and null beside the ring', () => {
  const horizon = new Horizon({ inner: box, height: relief, outer: 3000, hills: { height: 40 } }, style);
  for (const face of sheets(horizon.tiles('far'))) {
    const [x, y, z] = [0, 1, 2].map(axis => (face[0][axis] + face[1][axis] + face[2][axis]) / 3);
    assert.ok(Math.abs(horizon.height(x, y) - z) < 1e-6);
  }
  for (const p of [[0, 0], [299, 199], [3001, 0], [-2500, 2500]]) assert.equal(horizon.height(...p), null);
});

test('tiles are valid for the engine', () => {
  const tiles = new Horizon({ inner: box, height: relief, outer: 3000 }, style, { seed: 5 }).tiles('far', { sectors: 6 });
  assert.deepEqual(tiles.map(t => t.id), [0, 1, 2, 3, 4, 5].map(i => `far/${i}`));
  const ids = tiles.flatMap(t => t.meshes.map(m => m.id));
  assert.equal(new Set(ids).size, ids.length);
  const materials = new Set([style.terrain, style.flatRoof, style.canopy, ...Object.values(style.cover), ...style.walls, ...style.roofs]);
  for (const tile of tiles) {
    assert.deepEqual(tile.instances, []);
    for (const m of tile.meshes) {
      assert.ok(m.id.startsWith(tile.id + '/') && materials.has(m.material));
      assert.ok(m.indices.length > 0 && m.indices.length % 3 === 0);
      assert.ok(m.vertices.every(p => p.length === 3 && p.every(Number.isFinite)));
      assert.ok(m.indices.every(i => Number.isInteger(i) && i >= 0 && i < m.vertices.length));
      assert.equal(new Set(m.indices).size, m.vertices.length, 'a vertex without a triangle');
      for (const [a, b, c] of triangles(m)) {
        const u = b.map((v, i) => v - a[i]), v = c.map((w, i) => w - a[i]);
        assert.ok(Math.hypot(u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]) > 1e-3, `${m.id} has a triangle without area`);
      }
    }
  }
  for (const material of materials) assert.ok(ids.some(id => id.endsWith('/' + material)), `nothing uses ${material}`);
});

test('buildings and trees stand in the ground and face outwards', () => {
  const horizon = new Horizon({ inner: box, height: relief, outer: 3000, hills: { height: 60 }, town: { height: [5, 30] } }, style);
  const found = bodies(horizon.tiles('far'));
  assert.ok(found.length > 0);
  for (const m of found) {
    for (const [x, y, z] of m.vertices) {
      const ground = horizon.height(x, y);
      assert.ok(ground !== null && z < ground + 60 && z > ground - 40);
    }
  }
  const solid = new Horizon({ inner: 100, outer: 400, cover: () => 'urban', hills: { height: 0 } }, { terrain: 'earth', walls: ['cream'] });
  const meshes = bodies(solid.tiles('far'));
  const volume = meshes.flatMap(m => [...triangles(m)]).reduce((sum, [a, b, c]) => {
    const [p, q, r] = [a, b, c].map(([x, y, z]) => [x, y, z + 0.5]);
    return sum + (p[0] * (q[1] * r[2] - q[2] * r[1]) + p[1] * (q[2] * r[0] - q[0] * r[2]) + p[2] * (q[0] * r[1] - q[1] * r[0])) / 6;
  }, 0);
  assert.ok(volume > 0);
});

test('the seed decides, and the same seed gives the same tiles', () => {
  const build = seed => new Horizon({ inner: box, outer: 3000 }, style, { seed }).tiles('far');
  const horizon = new Horizon({ inner: box, outer: 3000 }, style, { seed: 4 });
  assert.deepEqual(build(4), build(4));
  assert.deepEqual(horizon.tiles('far'), horizon.tiles('far'));
  assert.deepEqual(horizon.tiles('far'), build(4));
  assert.notDeepEqual(build(4), build(5));
  const joined = tiles => sheets(tiles).map(face => face.map(p => p.join()).join('|')).sort();
  assert.deepEqual(joined(horizon.tiles('far', { sectors: 1 })), joined(horizon.tiles('far', { sectors: 12 })));
});

test('the application can name the cover', () => {
  const tiles = new Horizon({ inner: box, outer: 2000, cover: (x, y) => (y > 0 ? 'water' : x > 0 ? 'forest' : undefined) }, {
    ...style, cover: { water: 'sea', forest: 'moss' },
  }).tiles('far');
  const meshes = tiles.flatMap(t => t.meshes);
  assert.deepEqual([...new Set(meshes.map(m => m.material))].sort(), ['earth', 'leaves', 'moss', 'sea']);
  for (const m of meshes.filter(m => m.material === 'leaves')) assert.ok(m.vertices.every(([x, y]) => x > -80 && y < 80));
  const bare = new Horizon({ inner: box, outer: 2000 }, { terrain: 'earth' }).tiles('far');
  assert.ok(bare.every(t => t.meshes.length === 1 && t.meshes[0].material === 'earth'));
});

test('the size of the geometry stays small and has a limit', () => {
  const horizon = new Horizon({ inner: [[-500, 500], [500, -500]], outer: 8000 }, style);
  const total = indices(horizon.tiles('far'));
  assert.ok(total < 300_000, `${total} indices`);
  assert.equal(indices(horizon.tiles('far', { limit: total })), total);
  assert.throws(() => horizon.tiles('far', { limit: total - 1 }), GeometryLimitError);
  const fine = new Horizon({ inner: [[-500, 500], [500, -500]], step: 5, outer: 8000 }, { terrain: 'earth' });
  const coarse = new Horizon({ inner: [[-500, 500], [500, -500]], outer: 8000 }, { terrain: 'earth' });
  assert.ok(indices(fine.tiles('far')) - indices(coarse.tiles('far')) <= 9 * 800);
  assert.throws(() => new Horizon({ inner: 5000, outer: 9000, cell: 0.001 }, style), GeometryLimitError);
  assert.throws(() => new Horizon({ inner: 5000, outer: 90000, cell: 5 }, style), GeometryLimitError);
});

test('bad data fails with a reason', () => {
  const fails = (shape, message, used = style, options) => assert.throws(() => new Horizon(shape, used, options), { name: 'TypeError', message });
  const edge = borderOf(box, 100, () => 0);
  fails(undefined, /shape must be an object/);
  fails({ outer: 900 }, /inner or edge/);
  fails({ inner: 100, edge, outer: 900 }, /inner or edge/);
  fails({ inner: 100 }, /outer is missing/);
  fails({ inner: 100, outer: 100.5 }, /beyond the inner edge/);
  fails({ inner: box, outer: 350 }, /beyond the inner edge/);
  fails({ inner: [[0, 0], [10, 10]], outer: 900 }, /north-western/);
  fails({ inner: box, center: [400, 0], outer: 900 }, /visible from center/);
  fails({ edge: edge.slice(0, 2), outer: 900 }, /three or more/);
  fails({ edge: [[0, 0, 0], [1, 1, 0], [2, 2, 0]], outer: 900 }, /enclose an area/);
  fails({ edge: [[0, 0, 0], [100, 0, 0], [100, 100, NaN]], outer: 900 }, /edge\[2\]/);
  fails({ edge, step: 10, outer: 900 }, /step is only for inner/);
  fails({ inner: 100, exactEdge: true, outer: 900 }, /exactEdge needs an edge/);
  fails({ edge, crests: [[5, 6, NaN]], outer: 900 }, /crests\[0\]/);
  fails({ edge, crests: new Array(65_537), outer: 900 }, /65536/);
  fails({ inner: 100, outer: 900, height: () => NaN }, /finite number/);
  fails({ inner: 100, outer: 900, woods: 2 }, /woods must be a number from 0 to 1/);
  fails({ inner: 100, outer: 900, town: { height: [9, 3] } }, /town\.height/);
  fails({ inner: 100, outer: 900, hills: { tall: 3 } }, /unknown field hills\.tall/);
  fails({ inner: 100, outer: 900 }, /terrain is missing/, {});
  fails({ inner: 100, outer: 900 }, /walls must be a list of names/, { terrain: 'earth', walls: [3] });
  fails({ inner: 100, outer: 900 }, /Horizon: seed/, style, { seed: 0.5 });
  const horizon = new Horizon({ inner: 100, outer: 900 }, style);
  assert.throws(() => horizon.tiles(''), /name must be text/);
  assert.throws(() => horizon.tiles('far', { sectors: 0 }), /sectors/);
  assert.throws(() => horizon.tiles('far', { detail: 'far' }), /unknown option detail/);
  assert.throws(() => new Horizon({ inner: 100, outer: 900, cover: () => 3 }, style).tiles('far'), /cover\(/);
});
