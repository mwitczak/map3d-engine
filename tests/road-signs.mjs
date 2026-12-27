import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { flatGround, panelText, signModels, Streets } from '../city/index.js';
import { manifest } from '../roads-pl/index.js';
import { initialize, createGeometryMeter, packSource } from '../sdk/index.js';

const style = {
  road: 'road', sidewalk: 'walk', kerb: 'stone', lane: 'paint', crossing: 'zebra', cycleway: 'red',
  sidewalkWidth: 2, kerbWidth: 0.15, kerbHeight: 0.12, lineWidth: 0.12, dashLength: 3, dashGap: 3.5,
  crossingWidth: 4, stripeWidth: 0.5, stripeGap: 0.5, junctionClearance: 1, markings: manifest().patterns,
};

test('a sign can follow a skewed crossing over a tile edge, with the same vetoes as the paint', () => {
  const crossings = [
    { line: [[-2, 8], [2, -8]], cycle: true, width: 3, combined: true },
    { at: [18,0], marked: false }, { at: [18,0] }, { at: [-12,0], derived: true },
  ];
  const streets = new Streets({ streets: [{ key: 12, width: 8, line: [[-50,0], [50,0]] }], crossings }, style);
  const a = flatGround([-24, -20], [0,20]);
  const b = flatGround([0, -20], [24,20]);
  assert.throws(() => streets.meshes('x', { ground: a, onCrossing: true }), /onCrossing/);
  const from = ground => {
    const seen = [];
    const drawing = streets.meshes('x', { ground, onCrossing: site => seen.push(site) });
    assert.deepEqual(drawing, streets.meshes('x', { ground }));
    return seen;
  };
  const sites = from(a);
  assert.deepEqual(from(b), sites);
  assert.equal(sites.length, 2);
  assert.equal(sites[0].key, 12);
  assert.ok(sites[0].bikes && sites[0].pedestrians && !sites[0].derived);
  assert.ok(sites[1].derived && !sites[1].bikes);
  assert.equal(sites[0].halfWidth, 4);
  assert.equal(sites[0].skew, 0.25);
  assert.ok(sites[0].halfLength > 3);
});

const panel = { model: 'sign-street', at: [44, 13, 2.4], yaw: Math.PI / 2, scale: [1,1.48,0.45], id: 'name', variation: 0 };
test('an original mixed-case alphabet faces the reader and batches in scene space', () => {
  const { alphabet } = manifest().signs;
  const mesh = { vertices: [], indices: [] };
  for (const word of ['Łąkowa', 'Zażółć', 'Święty Marcin', 'Źrebięca', 'Gołębia', 'Ło\u0301dź'])
    panelText(mesh, alphabet, panel, word, [7,32,86,30,1.7,3.2]);
  assert.throws(() => panelText(mesh, alphabet, panel, '/', [7,32,86,30,1.7,3]), /lettering/);
  assert.ok(mesh.indices.length > 200);
  assert.ok(mesh.vertices.every(([x,y,z]) => x > 43.26 && x < 44.74 && y > 13 && y < 13.02 && z > 2.17 && z < 2.63));
  for (let i = 0; i < mesh.indices.length; i += 3) {
    const [a,b,c] = mesh.indices.slice(i, i+3).map(n => mesh.vertices[n]);
    assert.ok((b[2]-a[2])*(c[0]-a[0]) - (c[2]-a[2])*(b[0]-a[0]) > 0);
  }
});

test('both resolutions expose the same instructions and reject unbounded tessellation', () => {
  const { signs } = manifest();
  assert.throws(() => signModels({ ...signs, segments: Infinity }), RangeError);
  const { signs: compact } = manifest('compact');
  assert.deepEqual({ ...signs, segments: compact.segments }, compact);
  assert.deepEqual(Object.keys(signModels(signs).models), Object.keys(signModels(compact).models));
  assert.deepEqual(signs.widths.yield.slice(2,4), [0.9,0.9]);
  assert.equal(signs.widths.children[0], 0.45);
});

for (const detail of ['full', 'compact']) test(detail + ' mounted panels share real geometry and face +X', async () => {
  const art = manifest(detail).signs;
  const pack = signModels(art);
  assert.equal(pack.finishes['sign-white'], 'retroreflective');
  assert.equal(pack.finishes['sign-steel'], undefined);
  assert.equal(pack.finishes['sign-black'], undefined);
  for (const [id, model] of Object.entries(pack.models)) {
    if (id === 'sign-post') continue;
    assert.ok(model.parts.some(p => p.material === 'sign-steel'));
    let count = 0;
    for (const { material, triangles } of model.parts) {
      assert.ok(triangles.length > 0);
      count += triangles.length;
      for (const [a,b,c] of triangles) {
        for (const v of [a,b,c]) {
          assert.ok(v.every(Number.isFinite));
          assert.ok(Math.abs(v[1]) <= 0.50001 && Math.abs(v[2]) <= 0.50001 && Math.abs(v[0]) <= 0.021, id);
        }
        const normal = (b[1]-a[1])*(c[2]-a[2]) - (b[2]-a[2])*(c[1]-a[1]);
        assert.ok(material === 'sign-steel' ? normal <= 0 : normal > 0, id);
      }
    }
    assert.ok(count <= 300);
  }
  await initialize(readFileSync(new URL('../sdk/wasm/map3d_engine_bg.wasm', import.meta.url)));
  const source = await packSource(JSON.stringify({ format: 1, id: 'panels', version: '1.0.0', ...pack }));
  const meter = await createGeometryMeter({ format: 1, generator: 1, seed: 8, packs: [source], materials: {}, models: {} });
  try {
    assert.ok(meter.sharedModelBytes > 0 && meter.sharedModelBytes < 700000);
    const instances = Object.keys(pack.models).flatMap(model => [0,1].map(n => ({
      ...panel, model, at: [n,0,2.4], id: model + '/' + n, scale: [1,0.6,0.6],
    })));
    const cost = meter.measure({ id: 'signs', meshes: [], instances });
    assert.equal(cost.poses, instances.length);
    assert.equal(cost.meshCorners, 0);
    assert.ok(cost.modelCorners > 0);
  } finally { meter.dispose(); }
});
