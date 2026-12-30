import assert from 'node:assert/strict';
import { test } from 'node:test';
import { barycentric, triangles } from './support/triangles.mjs';
import { localImports } from '../scripts/local-imports.mjs';

localImports('kit');
const { across, avenue, createLand, phoneLand, road, street, track } = await import('../examples/village/land.js');
const { pack } = await import('../examples/village/pack.js');

const lands = Object.fromEntries(['spring', 'summer', 'autumn', 'winter'].map(s => [s, createLand(s)]));

test('phone season changes leave the forest and village resident and stream only changed layers', () => {
  function collect(season, options) {
    const ids = new Set();
    for (const batch of phoneLand(season, options)) {
      assert.ok(batch.length > 0 && batch.length <= 4);
      for (const { id } of batch) {
        assert.ok(!ids.has(id), id);
        ids.add(id);
      }
    }
    return [...ids];
  }
  const summer = collect('summer');
  for (const prefix of ['near/fields/', 'near/crops/', 'fixed/village/', 'fixed/forest/', 'far/'])
    assert.ok(summer.some(id => id.startsWith(prefix)), prefix);
  const autumn = collect('autumn', { initial: false });
  assert.ok(autumn.some(id => id.startsWith('near/fields/')));
  assert.ok(!autumn.some(id => id.startsWith('fixed/')));
  const winter = collect('winter', { initial: false, farOnly: true });
  assert.deepEqual(winter, autumn.filter(id => id.startsWith('far/')));
});

test('the village distinguishes worn tar, woodland litter, growing rows and harvest', () => {
  assert.equal(pack.finishes.road, 'asphalt');
  assert.equal(pack.finishes.worn, 'wornAsphalt');
  assert.equal(pack.finishes.shoulder, 'dirt');
  assert.equal(pack.finishes.forestFloor, 'forestFloor');
  for (const suffix of ['1', '2', 'Side']) {
    for (const name of ['sprouting', 'wheatGreen', 'barleyGreen', 'beet', 'corn']) assert.equal(pack.finishes[name + suffix], 'crops');
    for (const name of ['meadowFresh', 'meadowCut', 'meadowLate']) assert.equal(pack.finishes[name + suffix], 'meadow');
    assert.equal(pack.finishes['stubble' + suffix], 'stubble');
    assert.equal(pack.finishes['wheatGold' + suffix], 'grain');
  }
});

function surface(tiles) {
  const size = 20, cells = new Map();
  for (const { meshes } of tiles) for (const mesh of meshes) for (const t of triangles(mesh)) {
    const xs = t.map(p => p[0]), ys = t.map(p => p[1]);
    for (let x = Math.floor(Math.min(...xs) / size); x <= Math.max(...xs) / size; x++) for (let y = Math.floor(Math.min(...ys) / size); y <= Math.max(...ys) / size; y++) {
      const key = x * 10007 + y;
      if (!cells.has(key)) cells.set(key, []);
      cells.get(key).push([t, mesh.material]);
    }
  }
  return (x, y) => {
    let best;
    for (const [face, material] of cells.get(Math.floor(x / size) * 10007 + Math.floor(y / size)) ?? []) {
      const hit = barycentric(face, x, y);
      if (!hit || hit.u < -1e-6 || hit.v < -1e-6 || hit.u + hit.v > 1 + 1e-6) continue;
      const { z } = hit;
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

const herb = ({ model }) => pack.models[model].reach > 0;

test('grass grows on verges beside the roads and follows the slope', () => {
  const plants = lands.summer.tiles.flatMap(t => t.instances).filter(herb), turf = plants.filter(p => p.model.startsWith('turf'));
  assert.ok(turf.length > 1500, `${turf.length} patches`);
  assert.deepEqual(new Set(plants.map(p => p.model.replace(/\d+$/, ''))), new Set(['turf', 'rough', 'tallGrass', 'weeds', 'fern', 'bramble']));
  for (const { at: [x, y, z], tilt, model } of plants) {
    assert.ok(road(x, y) > 0.5, `${model} ${road(x, y)} m from a road`);
    assert.ok(tilt.every(a => Math.abs(a) < 0.9), `${model} leans ${tilt}`);
    if (!model.startsWith('turf')) continue;
    const below = top(x, y);
    assert.ok(below && z > below.z - 0.35 && z < below.z + 0.35, `${model} at ${z} over ${below?.material} at ${below?.z}`);
  }
});

test('every season stays within the vertices of the page', () => {
  const corners = p => ({ box: 48, taperedBox: 48, frustum: 96, crown: 192, card: 6, blade: p.taper ? 9 : 3 })[p.shape] ?? 6 * (p.sides ?? 8) * (p.flare ? 2 : 1);
  const size = Object.fromEntries(Object.entries(pack.models).map(([id, m]) => [id, m.parts.reduce((sum, p) => sum + corners(p) * p.repeat, 0)]));
  for (const [season, { tiles }] of Object.entries(lands)) {
    const all = tiles.reduce((sum, t) => sum + t.meshes.reduce((n, m) => n + m.indices.length, 0) + t.instances.reduce((n, i) => n + size[i.model], 0), 0);
    assert.ok(all < 30_000_000, `${all} vertices in ${season}`);
  }
});
