import assert from 'node:assert/strict';
import test from 'node:test';
import { attach } from '../kit/index.js';
import { localImports } from '../scripts/local-imports.mjs';
import { sdk } from './support/wasm.mjs';

localImports('kit', 'engine');
const { frameAt, moments, scene } = await import('../examples/vehicle-interior/scene.js');
const { makeRepairs } = await import('../examples/vehicle-interior/repairs.js');
const world = scene();
const parts = world.models.front.parts;
const moment = view => frameAt(moments[view].time, view);
const near = (a, b) => assert(Math.abs(a - b) < 1e-9, `${a} != ${b}`);
const samePoint = (a, b) => a.forEach((v, i) => near(v, b[i]));

function rayAtX({ eye, target }, x) {
  const t = (x - eye[0]) / (target[0] - eye[0]);
  assert(t > 0);
  return eye.map((v, i) => v + t * (target[i] - v));
}

test('the street, signs, post and both vehicle models validate at both origins and in the comparison views', async () => {
  for (const [view, options] of [['rail'], ['offset'], ['pane', { panes: false }], ['floor', { shade: false }]]) {
    const source = scene(view, options);
    const meter = await sdk.createGeometryMeter(source);
    try {
      const instances = moment(view).actors.map(({ tint, ...pose }) => ({ ...pose, variation: 0 }));
      assert.deepEqual(meter.validate([...source.tiles, { id: 'poses', instances, meshes: [] }]), []);
    } finally { meter.dispose(); }
  }
});

test('the repair view maps only the road surface and the front of the tunnel wall', async () => {
  const { atlas, source } = await makeRepairs();
  const pack = await sdk.readPack(source);
  const street = scene('repairs', { repairs: source });
  const meter = await sdk.createGeometryMeter(street, sdk.tierRendererOptions('low'));
  try {
    assert.equal(meter.atlasBytes, 2 * 349524);
    assert.deepEqual(meter.validate(street.tiles), []);
    const mapped = street.tiles.flatMap(t => t.meshes).filter(m => m.uv);
    assert.equal(mapped.length, 2);
    for (const m of mapped) {
      const { sha256 } = pack.atlasV1[m.material];
      const bytes = atlas.get(sha256);
      assert.equal(bytes.length, 256 * 256 * 4);
      const hash = await crypto.subtle.digest('SHA-256', bytes);
      assert.equal(Buffer.from(hash).toString('hex'), sha256);
      assert.equal(bytes[3], 0);
      assert(bytes.some((b, i) => i % 4 === 3 && b === 255));
      const used = m.vertices.filter((_, i) => m.uv[i].some(Boolean));
      assert.equal(used.length, 3);
      assert(used.every(([, y, z]) => m.material === 'repair' ? z === 0 : y === 24));
    }
    assert(world.tiles.every(t => t.meshes.every(m => !m.uv)));
    await sdk.validateFrame(moment('repairs'));
  } finally { meter.dispose(); }
});

test('opening the windows removes only the fourteen panes and full sky fill keeps the same colours', async () => {
  const open = scene('ride', { panes: false }), bright = scene('ride', { shade: false });
  const [roof, glazing] = await Promise.all(world.packs.map(source => sdk.readPack(source)));
  assert.deepEqual(glazing.glass, { pane: 0.94 });
  assert.deepEqual(roof.skyVisibility, { cushion: 0.55, floor: 0.25 });
  assert.deepEqual(open.packs, [world.packs[0]]);
  assert.deepEqual(open.tiles, world.tiles);
  assert.deepEqual(open.materials, world.materials);
  assert.deepEqual(bright.packs, [world.packs[1]]);
  assert.deepEqual(bright.materials, { ...world.materials, ...roof.materials });
  assert.deepEqual(bright.models, world.models);
  for (const [name, { parts }] of Object.entries(world.models)) {
    const panes = parts.filter(p => p.material === 'pane');
    assert.equal(panes.length, 7);
    for (const p of panes) {
      assert.equal(p.shape, 'facets');
      assert.equal(p.triangles.length, 2);
      assert(p.triangles.flat().every(v => v[p.center[0] ? 0 : 1] === 0));
    }
    assert.deepEqual(open.models[name].parts, parts.filter(p => p.material !== 'pane'));
  }
});

test('a pane error identifies the model part and groups the affected tile placements', async () => {
  const cab = structuredClone(world.models.front);
  const index = cab.parts.findIndex(p => p.material === 'pane' && p.center[0] > 0);
  cab.parts[index].triangles[1][2][0] += 0.1;
  const meter = await sdk.createGeometryMeter({ ...world, models: { cab } });
  try {
    const instances = ['b', 'a', 'd', 'c'].map((id, i) => ({
      id, model: 'cab', at: [0, 10 * i, 0], yaw: 0, scale: [1, 1, 1], variation: 0,
    }));
    const packed = sdk.packTile({ id: 'depot', meshes: [], instances });
    const problems = meter.validate([packed]);
    assert.equal(problems.length, 2);
    for (const p of problems) {
      assert.deepEqual([p.code, p.severity, p.modelId, p.material, p.part], ['nonPlanarGlass', 'error', 'cab', 'pane', index]);
      assert(p.deviation > p.tolerance && p.tolerance > 0);
    }
    const [model, tile] = problems;
    assert.equal(model.tileId, undefined);
    assert.deepEqual([tile.tileIndex, tile.tileId, tile.count, tile.instanceIds], [0, 'depot', 4, ['a', 'b', 'c']]);
    assert.throws(() => meter.measure(packed), e => String(e) === tile.message);
  } finally { meter.dispose(); }
});

test('the material maps preserve the CPU geometry of placed cabins', async () => {
  const instances = moment('rail').actors.map(({ tint, ...pose }) => ({ ...pose, variation: 0 }));
  const cab = { ...world, tiles: [{ id: 'poses', instances, meshes: [] }] };
  const packs = await Promise.all(world.packs.map(({ text }) => {
    const { glass, skyVisibility, ...plain } = JSON.parse(text);
    return sdk.packSource(JSON.stringify(plain));
  }));
  const before = await sdk.bake({ ...cab, packs });
  assert(before.length > 0);
  assert.deepEqual(await sdk.bake(cab), before);
});

test('each moment replays from seconds, with identical cameras and light when the cabin is hidden', async () => {
  for (const [view, { time }] of Object.entries(moments)) {
    const first = moment(view);
    await sdk.validateFrame(first);
    const bare = frameAt(time, view, { cabin: false });
    assert.deepEqual(bare, { ...first, actors: [] });
    frameAt(time + 0.25, view);
    assert.deepEqual(moment(view), first);
    assert.equal(first.seconds, time);
    const { near, far, fovY, blur } = first.camera;
    assert.deepEqual([near, far, fovY, blur], [0.03, 6000, Math.PI / 3, 0]);
    assert.deepEqual(first.dynamics.effects.autoExposure, {});
  }
  assert.deepEqual(scene(), world);
});

test('the sections meet at a common pivot while the rear straightens and the eye travels at 8 m/s', () => {
  assert.notEqual(frameAt(0).actors[1].yaw, 0);
  assert.equal(frameAt(1).actors[1].yaw, 0);
  for (const t of [0, 0.13, 0.4, 0.65, 1, 1.5, 2, 3, 4]) {
    const { actors: [front, rear], camera } = frameAt(t);
    samePoint(attach(front, [0, -3.2, 0]), attach(rear, [0, 3.2, 0]));
    samePoint(camera.eye, [-0.52, t * 8, 1.64]);
    if (t <= 1) samePoint(camera.target, [0.48, t * 8, 1.64]);
    if (t === 1.5) samePoint(camera.target, [-0.52 + Math.SQRT1_2, t * 8 + Math.SQRT1_2, 1.64]);
    if (t >= 2) samePoint(camera.target, [-0.52, t * 8 + 1, 1.64]);
  }
});

test('the post is 5 cm beyond the window and lies on the rail, jamb and outside sight lines', () => {
  const post = world.tiles.find(t => t.id === 'post').meshes[0];
  const xs = post.vertices.map(p => p[0]), ys = post.vertices.map(p => p[1]);
  const x = (Math.min(...xs) + Math.max(...xs)) / 2, y = (Math.min(...ys) + Math.max(...ys)) / 2;
  near(Math.max(...xs) - Math.min(...xs), 0.1);
  near(Math.max(...ys) - Math.min(...ys), 0.1);
  const { camera, actors: [front] } = moment('rail');
  const rail = parts.find(p => p.material === 'rail');
  const center = attach(front, rail.center);
  near(center[0] - camera.eye[0], 0.35);
  near(center[1], camera.eye[1]);
  const jamb = parts.find(p => p.material === 'enamel' && p.center[0] > 1.2 && p.center[1] > 0);
  const outside = jamb.center[0] + jamb.size[0] / 2;
  near(outside - camera.eye[0], 1.8);
  near(Math.min(...xs) - outside, 0.05);
  const body = parts.find(p => p.material === 'body' && p.center[0] < -1.2);
  for (const [view, obstacle] of [['rail', rail], ['frame', jamb], ['outside', body]]) {
    const { camera, actors: [pose] } = moment(view);
    const at = attach(pose, obstacle.center);
    assert(camera.eye[0] < at[0] && at[0] < x);
    const hit = rayAtX(camera, at[0]);
    assert(hit.every((v, i) => Math.abs(v - at[i]) < obstacle.size[i] / 2));
    near(rayAtX(camera, x)[1], y);
    assert(Math.max(...post.vertices.map(p => p[2])) > hit[2]);
  }
});

test('the post is visible through a side pane beside the rail', () => {
  const { camera, actors: [front] } = moment('pane');
  samePoint(camera.target, [1.38, 8, camera.eye[2]]);
  const rail = parts.find(p => p.material === 'rail'), center = attach(front, rail.center);
  assert(rayAtX(camera, center[0])[1] - center[1] > rail.size[1]);
  const pane = parts.find(p => p.material === 'pane' && p.center[0] > 0 && p.center[1] > 0);
  const at = attach(front, pane.center);
  near(at[0] - camera.eye[0], 1.8);
  near(camera.target[0] - 0.05 - at[0], 0.05);
  const hit = rayAtX(camera, at[0]);
  for (const axis of [1, 2]) assert(Math.abs(hit[axis] - at[axis]) < pane.size[axis] / 2);
});

test('the sun ray from the seat crosses the window and the post', () => {
  const { camera, dynamics: { environment }, actors: [front] } = moment('shadow');
  const cushion = parts.find(p => p.material === 'cushion' && p.center[1] > 0 && p.size[2] < 0.2);
  const top = attach(front, cushion.center);
  top[2] += cushion.size[2] / 2;
  samePoint(camera.target, top);
  near(top[1], 8);
  near(environment.sunAzimuth, Math.PI / 2);
  near(environment.sunElevation, 32 * Math.PI / 180);
  const height = x => top[2] + (x - top[0]) * Math.tan(environment.sunElevation);
  assert(height(1.16) > 1.11 && height(1.28) < 2.22);
  assert(height(1.38) < 2.8);
});

test('the body shades the floor between the seats', () => {
  const { camera, dynamics: { environment }, actors: [front] } = moment('floor');
  const floor = parts.find(p => p.material === 'floor');
  const wall = parts.find(p => p.material === 'body' && p.center[0] > 1.2);
  const [x, y, z] = camera.target;
  near(z, attach(front, floor.center)[2] + floor.size[2] / 2);
  const at = attach(front, wall.center);
  assert(Math.abs(y - at[1]) < wall.size[1] / 2);
  const height = z + (at[0] - x) * Math.tan(environment.sunElevation);
  assert(Math.abs(height - at[2]) < wall.size[2] / 2);
});

test('the eye reaches the tunnel portal at three seconds on the 6 km road', () => {
  const { meshes } = world.tiles.find(t => t.id === 'street');
  const ys = material => meshes.find(m => m.material === material).vertices.map(p => p[1]);
  const road = ys('road');
  near(Math.max(...road) - Math.min(...road), 6000);
  near(moments.tunnel.time, 3);
  near(Math.min(...ys('rubber')), moment('tunnel').camera.eye[1]);
});

test('the signs overlap at 1 km and the offset moves the cabin, camera and street together', () => {
  const signs = world.tiles.find(t => t.id === 'signs').meshes;
  const { eye } = moment('signs').camera;
  assert.equal(signs.length, 2);
  signs.forEach(({ vertices }, i) => {
    for (const [, y] of vertices) near(y - eye[1], 1000 + i * 0.2);
    for (const axis of [0, 2]) {
      const coordinates = vertices.map(p => p[axis]);
      near((Math.max(...coordinates) + Math.min(...coordinates)) / 2, eye[axis]);
    }
  });
  const shifted = ([x, y, z]) => [x, y + 8192, z];
  const a = moment('rail'), b = moment('offset');
  for (const key of ['eye', 'target']) samePoint(b.camera[key], shifted(a.camera[key]));
  b.actors.forEach((actor, i) => samePoint(actor.at, shifted(a.actors[i].at)));
  scene('offset').tiles.forEach((tile, i) => tile.meshes.forEach((mesh, j) =>
    mesh.vertices.forEach((point, k) => samePoint(point, shifted(world.tiles[i].meshes[j].vertices[k])))));
});
