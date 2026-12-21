// Run from the isolated example server. Use a separate canvas and device.
import { createRenderer, packSource } from '@map3d/engine';

function check(value, message) {
  if (!value) throw new Error(message);
}

async function rejects(action, expected) {
  try { await action(); } catch (error) {
    check(expected.test(String(error)), String(error));
    return;
  }
  throw new Error('Expected ' + expected);
}

const scene = await (await fetch('./hello.json')).json();
const frame = await (await fetch('./frame.json')).json();
const dynamic = await (await fetch('./dynamic.json')).json();
const canvas = document.createElement('canvas');
canvas.width = 0;
canvas.height = 540;
const losses = [];
const options = { onDeviceLost: error => losses.push(error) };
const renderer = await createRenderer(canvas, options);
const context = canvas.getContext('webgpu');
const destroy = GPUBuffer.prototype.destroy;
let retired = 0;
GPUBuffer.prototype.destroy = function () {
  if (this.label === 'tile') retired++;
  destroy.call(this);
};
try {
  renderer.load(scene);
  check(renderer.draw(frame) === false && canvas.width === 0, 'Initial zero width');
  canvas.width = 961;
  check(renderer.draw(frame), 'First presentation');
  canvas.width = 640;
  check(renderer.draw(frame) && canvas.width === 640, 'Positive resize');
  canvas.height = 0;
  check(renderer.draw(frame) === false, 'Suspend without losing the scene');
  canvas.height = 540;
  check(renderer.draw(frame), 'Resume at the same size');
  await createRenderer(canvas).then(
    () => { throw new Error('Expected exclusive canvas ownership'); },
    error => check(/canvas in use/.test(String(error)), String(error)),
  );
  context.unconfigure();
  check(renderer.draw(frame), 'Recover an unconfigured surface');
  const picture = () => {
    check(renderer.draw(frame), 'Missing presentation');
    return canvas.toDataURL();
  };
  const original = picture();
  const { dynamics, ...plain } = dynamic;
  check(renderer.draw(plain), 'Plain frame with actor');
  const withActor = canvas.toDataURL();
  check(withActor !== original, 'The mobile tower should be visible');
  check(renderer.draw(dynamic), 'Dynamic presentation');
  const lit = canvas.toDataURL();
  check(lit !== withActor, 'The directional light should follow the supplied sun');
  const night = { ...dynamic, dynamics: { ...dynamics, environment: {
    ...dynamics.environment, night: 1, daylight: 0, sunElevation: -0.5,
    moon: { azimuth: 1, elevation: Math.PI / 2, strength: 1 },
  } } };
  check(renderer.draw(night), 'Overhead moon');
  const moonlit = canvas.toDataURL();
  check(moonlit !== lit, 'Night sky and illumination should differ from daylight');
  night.dynamics.environment.moon.strength = 0;
  check(renderer.draw(night) && canvas.toDataURL() !== moonlit, 'Moon strength changes irradiance');
  check(renderer.draw(dynamic) && canvas.toDataURL() === lit, 'Sun lighting replays exactly');
  const sloped = { ...dynamic, dynamics: { ...dynamics, tilts: { 'mobile/7': [0.25, -0.15] } } };
  check(renderer.draw(sloped) && canvas.toDataURL() !== lit, 'Actor should follow the incline');
  check(renderer.draw(plain) && canvas.toDataURL() === withActor, 'No state carries over');
  await rejects(() => renderer.draw({ ...plain, dynamics: { ...dynamics, version: 2 } }),
    /unsupported dynamics version/);
  check(picture() === original, 'Invalid frame leaves renderer usable');
  const tile = structuredClone(scene.tiles[0]);
  const item = tile.instances.pop();
  const stop = new AbortController();
  const stale = renderer.replaceTile(tile, { signal: stop.signal });
  stop.abort();
  await rejects(() => stale, /AbortError/);
  check(retired === 1, 'Release the cancelled candidate immediately');
  check(picture() === original, 'Cancelled replacement retains the original buffer');
  const absent = { id: 'later', meshes: [], instances: [] };
  await rejects(() => renderer.addTile(absent, { signal: stop.signal }), /AbortError/);
  check(!renderer.removeTile(absent.id), 'Already cancelled adds cannot commit');
  await renderer.replaceTile(tile);
  check(retired === 2, 'Release the previous resident after commit');
  const partial = picture();
  check(original !== partial, 'Replacement should remove the small tower');
  const extra = { id: 'east', meshes: [], instances: [item] };
  await renderer.addTile(extra);
  check(picture() === original, 'Split tiles preserve the image');
  const pair = [tile.id, extra.id];
  const combine = id => id === tile.id ? scene.tiles[0] : { ...extra, instances: [] };
  await rejects(() => renderer.replaceTiles(pair, id => {
    if (id === extra.id) throw new Error('Second build failed');
    return { ...tile, instances: [] };
  }), /Second build failed/);
  check(retired === 3, 'Release the staged first member of a rejected group');
  check(picture() === original, 'Second failure preserves the first tile');
  const beforeDuplicate = retired;
  await rejects(() => renderer.replaceTiles(pair, id => id === tile.id ? scene.tiles[0] : extra),
    /invalid feature ID/);
  check(retired === beforeDuplicate + 1, 'Release the first buffer on duplicate feature rejection');
  await rejects(() => renderer.replaceTiles(pair, () => extra), /ID changed/);
  await rejects(() => renderer.replaceTiles([tile.id, tile.id], combine), /duplicate tile ID/);
  const beforeInterrupt = retired;
  const interrupted = renderer.replaceTiles(pair, combine);
  await Promise.all([rejects(() => interrupted, /superseded/), renderer.replaceTile(extra)]);
  check(retired === beforeInterrupt + 2, 'Release both the superseded candidate and replaced resident');
  check(picture() === original, 'Later edit cancels the entire group');
  const encoded = t => ({ id: t.id, json: JSON.stringify(t) });
  const omitTowers = id => ({ ...(id === tile.id ? tile : extra), instances: [] });
  await renderer.replaceTiles(pair, async id => encoded(id === tile.id ? tile : omitTowers(id)));
  check(picture() === partial, 'Asynchronous input removes the small tower');
  await renderer.replaceTiles(pair, async id => encoded(id === tile.id ? tile : extra));
  check(picture() === original, 'Asynchronous JSON input matches object tiles');
  await rejects(() => renderer.replaceTile({ id: tile.id, json: JSON.stringify(extra) }), /ID changed/);
  await rejects(() => renderer.replaceTiles([tile.id], async () => ({
    id: extra.id, json: JSON.stringify(tile),
  })), /ID changed/);
  await rejects(() => renderer.replaceTile({ id: tile.id, json: '{' }), /EOF|key must/);
  await rejects(() => renderer.replaceTile({ id: tile.id, json: '\uD800' }), /JSON text/);
  const cancel = new AbortController();
  const beforeCancel = retired;
  await rejects(() => renderer.replaceTiles(pair, async id => {
    if (id === extra.id) cancel.abort();
    return encoded(omitTowers(id));
  }, { signal: cancel.signal }), /AbortError/);
  check(retired === beforeCancel + 1, 'Retire the staged member on asynchronous cancellation');
  check(picture() === original, 'Cancelled edits leave both towers in place');
  let release;
  const delayed = renderer.replaceTiles(pair, id => new Promise(resolve => {
    release = () => resolve(encoded(omitTowers(id)));
  }));
  await renderer.replaceTile(encoded(extra));
  release();
  await rejects(() => delayed, /superseded/);
  check(picture() === original, 'A cancelled or superseded builder cannot change the image');
  await renderer.replaceTiles(pair, combine);
  check(picture() === original, 'Feature ownership can transfer across a group');
  await rejects(() => renderer.replaceTile(extra), /invalid feature ID/);
  await renderer.replaceTiles([...pair].reverse(), id => id === tile.id ? tile : extra);
  check(picture() === original, 'Reverse transfer preserves the image');
  await rejects(() => renderer.replaceTile(scene.tiles[0]), /invalid feature ID/);
  await rejects(() => renderer.replaceTile({
    ...extra, instances: [{ ...item, model: 'missing' }],
  }), /unknown model/);
  check(picture() === original, 'Rejected edits leave the image intact');
  const late = renderer.replaceTile(extra);
  check(renderer.removeTile(extra.id), 'Remove the second tile');
  await rejects(() => late, /superseded/);
  check(!renderer.removeTile(extra.id) && picture() === partial, 'No resurrection');
  await rejects(() => renderer.addTile({ id: 'alias', toJSON: () => extra }), /ID changed/);
  const badGetter = renderer.addTile({ get id() { throw new Error('Unreadable ID'); } });
  await rejects(() => badGetter, /Unreadable ID/);
  const empty = { id: '\uFFFD', meshes: [], instances: [] };
  await renderer.addTile(empty);
  await rejects(() => renderer.removeTile('\uD800'), /valid tile ID/);
  await rejects(() => renderer.addTile({ ...empty, id: '\uDC00' }), /valid tile ID/);
  check(renderer.removeTile(empty.id), 'Malformed IDs must not alias valid tiles');
  await renderer.addTile({ ...empty, id: '\uD83C\uDF0D' });
  const beforeRemoval = retired;
  check(renderer.removeTile('\uD83C\uDF0D'), 'Valid surrogate pair');
  check(retired === beforeRemoval + 1, 'Release an evicted buffer');
  const cancelled = renderer.addTile(extra);
  check(!renderer.removeTile(extra.id), 'Pending add is not resident');
  await rejects(() => cancelled, /superseded/);
  check(picture() === partial, 'Cancelled add leaves the image intact');
  const abandoned = renderer.addTile(extra);
  check(!renderer.removeTile(extra.id), 'Retire the pending add before re-entry');
  const reentered = renderer.addTile(encoded({ ...extra, instances: [] }));
  await Promise.all([rejects(() => abandoned, /superseded/), reentered]);
  check(picture() === partial, 'The abandoned tower cannot return under the same ID');
  check(renderer.removeTile(extra.id), 'The newer empty tile committed');
  const obsolete = renderer.addTile(extra);
  renderer.load({ ...scene, tiles: [tile] });
  await rejects(() => obsolete, /superseded/);
  check(!renderer.removeTile(extra.id) && picture() === partial, 'Full load cancels pending adds');
  await renderer.addTile(extra);
  check(picture() === original, 'Remove and re-add');

  // Change only emission, then only its reach on the same actor.
  const fixture = structuredClone(scene);
  const materials = { clay: fixture.materials.clay };
  delete fixture.materials.clay;
  async function loadLamp(reach) {
    fixture.packs = [await packSource(JSON.stringify({
      id: 'lamp', version: '1', format: 1, materials, models: {},
      lighting: { fixtures: {}, emitters: {
        clay: { trigger: 'headlights', radiance: [3, 2, 1], reach },
      } },
    }))];
    renderer.load(fixture);
  }
  await loadLamp(0);
  const signal = night.dynamics.signals['mobile/7'];
  signal.headlights = false;
  check(renderer.draw(night), 'Dark lamp');
  const dark = canvas.toDataURL();
  signal.headlights = true;
  check(renderer.draw(night), 'Self-lit lamp');
  const glow = canvas.toDataURL();
  check(dark !== glow, 'Signals switch part emission');
  await loadLamp(12);
  check(renderer.draw(night) && canvas.toDataURL() !== glow, 'Beams light surrounding surfaces');
  signal.headlights = false;
  check(renderer.draw(night) && canvas.toDataURL() === dark, 'No stale beam');
  const { device } = context.getConfiguration();
  device.destroy();
  await device.lost;
  check(losses.length === 1, 'Expected one device loss notification');
  await rejects(() => renderer.draw(frame), /device lost/);
  await rejects(() => renderer.load(scene), /device lost/);
} finally {
  GPUBuffer.prototype.destroy = destroy;
  renderer.dispose();
  renderer.dispose();
}
await rejects(() => renderer.draw(frame), /disposed/);
await rejects(() => renderer.load(scene), /disposed/);
const replacement = await createRenderer(canvas, options);
const { device } = context.getConfiguration();
try {
  replacement.load(scene);
  check(replacement.draw(frame), 'Recreate after loss');
  const pending = replacement.addTile({ id: 'new', meshes: [], instances: [] });
  replacement.dispose();
  await rejects(() => pending, /disposed/);
} finally {
  replacement.dispose();
}
await device.lost;
check(losses.length === 1 && !context.getConfiguration(), 'Intentional disposal');
console.log('Renderer lifecycle OK');
