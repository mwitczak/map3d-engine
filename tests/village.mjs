// The village example: complete ground, visible roads and the same tiles in every season.
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

const kit = new URL('../kit/index.js', import.meta.url).href;
registerHooks({ resolve: (name, context, next) => name === '@map3d/kit' ? { url: kit, shortCircuit: true } : next(name, context) });
const { across, avenue, createLand, road, street, track } = await import('../examples/village/land.js');
const { pack } = await import('../examples/village/pack.js');

const lands = Object.fromEntries(['spring', 'summer', 'autumn', 'winter'].map(s => [s, createLand(s)]));

/** Finds the highest material above a place. */
function surface(tiles) {
  const size = 20, cells = new Map();
  for (const { meshes } of tiles) for (const { material, vertices, indices } of meshes) for (let i = 0; i < indices.length; i += 3) {
    const t = [vertices[indices[i]], vertices[indices[i + 1]], vertices[indices[i + 2]]], xs = t.map(p => p[0]), ys = t.map(p => p[1]);
    for (let x = Math.floor(Math.min(...xs) / size); x <= Math.max(...xs) / size; x++) for (let y = Math.floor(Math.min(...ys) / size); y <= Math.max(...ys) / size; y++) {
      const key = x * 10007 + y;
      if (!cells.has(key)) cells.set(key, []);
      cells.get(key).push([t, material]);
    }
  }
  return (x, y) => {
    let best;
    for (const [[a, b, c], material] of cells.get(Math.floor(x / size) * 10007 + Math.floor(y / size)) ?? []) {
      const area = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
      if (Math.abs(area) < 1e-9) continue;
      const v = ((x - a[0]) * (c[1] - a[1]) - (y - a[1]) * (c[0] - a[0])) / area, w = ((b[0] - a[0]) * (y - a[1]) - (b[1] - a[1]) * (x - a[0])) / area;
      if (v < -1e-6 || w < -1e-6 || v + w > 1 + 1e-6) continue;
      const z = a[2] + v * (b[2] - a[2]) + w * (c[2] - a[2]);
      if (!best || z > best.z) best = { z, material };
    }
    return best;
  };
}
const top = surface(lands.summer.tiles);

test('the ground has no holes', () => {
  const holes = [];
  for (let u = -1500; u <= 1500; u += 7.3) for (let v = -1300; v <= 1500; v += 9.1) { const [x, y] = across(u, v); if (!top(x, y)) holes.push([u, v]); }
  assert.deepEqual(holes.slice(0, 5), []);
});

test('roads lie on top all along', () => {
  const share = points => points.filter(([x, y]) => ['road', 'worn', 'timber'].includes(top(x, y)?.material)).length / points.length;
  const line = (from, to, at) => Array.from({ length: 400 }, (_, i) => at(from + (to - from) * i / 399));
  assert.ok(share(line(-1700, 1700, x => [x, street(x)])) > 0.98, 'street');
  assert.ok(share(line(80, 1700, y => [avenue(y), y])) > 0.98, 'avenue');
  assert.ok(share(line(50, -1300, y => [track(y), y]).filter(([x, y]) => y < street(x) - 4)) > 0.98, 'track');
});

test('furrows differ in width and height, and crops meet the grass without a gap', () => {
  const field = lands.autumn.fields.find(f => f.plan.ridge && f.to - f.from > 30), ground = surface(lands.autumn.tiles), v = (field.v0 + field.v1) / 2;
  const line = Array.from({ length: 280 }, (_, i) => { const [x, y] = across(field.from + 2 + i / 10, v); return ground(x, y).z; });
  const smooth = line.map((_, i) => { const part = line.slice(Math.max(0, i - 15), i + 16); return part.reduce((a, b) => a + b) / part.length; });
  const tops = line.map((z, i) => [i, z - smooth[i]]).filter(([i, z]) => i > 0 && i < 279 && line[i - 1] < line[i] && line[i + 1] <= line[i] && z > 0.02);
  const gaps = tops.slice(1).map(([i], n) => i - tops[n][0]);
  assert.ok(gaps.length > 8 && Math.max(...gaps) > 1.4 * Math.min(...gaps), 'widths ' + gaps);
  assert.ok(Math.max(...tops.map(t => t[1])) > 1.3 * Math.min(...tops.map(t => t[1])), 'heights');

  for (const { meshes } of lands.autumn.tiles) {
    const key = p => p[0].toFixed(3) + ' ' + p[1].toFixed(3), verge = new Map();
    for (const m of meshes) if (m.material === 'verge') for (const p of m.vertices) verge.set(key(p), p[2]);
    for (const m of meshes) if (/^(ploughed|sprouting|stubble)/.test(m.material)) for (const p of m.vertices) {
      assert.ok(Math.abs((verge.get(key(p)) ?? p[2]) - p[2]) < 0.005, `gap at ${p}`);
    }
  }
});

test('the ground fades across every edge between two natural materials', () => {
  const plain = m => m.replace(/(Side|[12])$/, '');
  for (const [season, { tiles }] of Object.entries(lands)) {
    // What each corner shows, as a share per material. A corner may lie on both sides of a blend.
    const shown = new Map(), pairs = new Set();
    for (const { meshes } of tiles) for (const m of meshes) {
      if (m.blend) {
        pairs.add(plain(m.material) + '>' + plain(m.blend.material));
        assert.equal(m.blend.weights.length, m.vertices.length);
        assert.ok(m.blend.weights.every(w => w >= 0 && w <= 1), m.id);
        assert.ok(pack.materials[m.blend.material], m.blend.material);
      }
      if (!/^(road|worn|shoulder|verge)/.test(m.material)) continue;
      m.vertices.forEach((p, i) => {
        const key = p.map(v => v.toFixed(2)).join(' '), w = m.blend?.weights[i] ?? 0;
        if (!shown.has(key)) shown.set(key, []);
        shown.get(key).push(w > 0.999 ? m.blend.material : w < 0.001 ? m.material : 'mix');
      });
    }
    for (const pair of ['road>worn', 'worn>road', 'road>shoulder', 'shoulder>verge']) assert.ok(pairs.has(pair), `${season} ${pair}`);
    assert.ok([...pairs].some(p => /^verge>(ploughed|sprouting|stubble|rape|wheat|beet)/.test(p)), season);
    const steps = [...shown.values()].filter(v => new Set(v.map(plain)).size > 1).length;
    assert.ok(steps < 0.12 * shown.size, `${season}: ${steps} of ${shown.size} corners step`);
  }
});

test('the film passes through rapeseed and wheat', () => {
  const crop = (u, v) => lands.spring.fields.find(f => u > f.from && u < f.to && v > f.v0 && v < f.v1).crop;
  assert.deepEqual([crop(60, 315), crop(64, 345), crop(145, 340), crop(149, 372)], ['rape', 'rape', 'wheat', 'wheat']);
});

test('no tree or bale stands on a road', () => {
  for (const tile of lands.summer.tiles) for (const { at, model } of tile.instances) assert.ok(road(at[0], at[1]) > 0, model + ' at ' + at);
});

test('seasons replace the same tiles with materials and models of the pack', () => {
  const ids = land => land.tiles.map(t => t.id).sort();
  for (const land of Object.values(lands)) {
    assert.deepEqual(ids(land), ids(lands.spring));
    for (const tile of land.tiles) {
      for (const mesh of tile.meshes) assert.ok(mesh.material in pack.materials && mesh.vertices.flat().every(Number.isFinite), mesh.material);
      for (const { model } of tile.instances) assert.ok(model in pack.models, model);
    }
  }
});
