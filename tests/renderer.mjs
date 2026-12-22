// Run from the isolated example server. Use a separate canvas and device.
import { createRenderer, packSource, packTile } from '@map3d/engine';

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
await rejects(() => createRenderer(canvas, { samples: 2 }), /1 or 4 samples/);
const renderer = await createRenderer(canvas, options);
let single;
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
  single = original;
  // Isolate lighting from precipitation during these comparisons.
  dynamic.dynamics.environment.rain = 0;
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
  const packed = t => ({ id: t.id, packed: packTile(t) });
  await renderer.replaceTiles(pair, async id => packed(omitTowers(id)));
  check(picture() !== original, 'Packed tiles remove the towers');
  await renderer.replaceTiles(pair, async id => packed(id === tile.id ? tile : extra));
  check(picture() === original, 'Packed input matches object tiles');
  await rejects(() => renderer.replaceTile({ ...packed(tile), json: '{}' }), /one tile/);
  await rejects(() => renderer.replaceTile({ ...packed(tile), ...tile }), /one tile/);
  await rejects(() => renderer.replaceTile({ id: tile.id, packed: new Uint8Array() }), /tile bytes/);
  await rejects(() => renderer.replaceTile({ id: tile.id, packed: packTile(extra) }), /ID changed/);
  await rejects(() => renderer.replaceTiles(pair, id =>
    id === tile.id ? packed(omitTowers(id)) : { id, packed: new ArrayBuffer(3) }), /truncated/);
  check(picture() === original, 'Malformed packed input leaves the pair in place');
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
  async function loadLamp(reach, trigger = 'headlights') {
    fixture.packs = [await packSource(JSON.stringify({
      id: 'lamp', version: '1', format: 1, materials, models: {},
      lighting: { fixtures: {}, emitters: {
        clay: { trigger, radiance: [3, 2, 1], reach },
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

  await loadLamp(0, 'downlight');
  check(renderer.draw(night), 'Self-lit downlight');
  const bulb = canvas.toDataURL();
  await loadLamp(12, 'downlight');
  check(renderer.draw(night) && canvas.toDataURL() !== bulb, 'Downlight illuminates the floor');
  const cone = canvas.toDataURL();
  await loadLamp(12, 'night');
  check(renderer.draw(night) && canvas.toDataURL() !== cone, 'Downlight limits lateral spill');
  // Coincident copies leave the visible geometry unchanged. The 17th
  // source displaces the most distant of the first 16.
  const posts = fixture.tiles[0].instances;
  for (let i = 0; i < 13; ++i) posts.push({ ...posts[0], id: 'copy/' + i });
  await loadLamp(12, 'downlight');
  check(renderer.draw(night), 'Sixteen local lights including the actor');
  const full = canvas.toDataURL();
  posts.push({ ...posts[0], id: 'last' });
  renderer.load(fixture);
  check(renderer.draw(night) && canvas.toDataURL() !== full, 'The last light slot affects shading');
  check(renderer.draw(dynamic) && canvas.toDataURL() === lit, 'No local light in daylight');

  const outside = structuredClone(scene);
  outside.tiles[0].meshes[0].material = 'path';
  outside.packs = [await packSource(JSON.stringify({
    id: 'walk', version: '1', format: 1, models: {}, materials: { path: scene.materials.felt },
    weather: { wet: ['path'], snow: ['path'] },
  }))];
  const air = { fog: 0, wind: 0.6, sunScale: 1, snowCover: 0 };
  function weather(changes = {}, seconds = 1, camera = plain.camera) {
    const environment = { ...dynamics.environment, wetness: 0, atmosphere: air, ...changes };
    check(renderer.draw({ ...plain, camera, seconds, dynamics: { ...dynamics, environment } }),
      'Weather presentation');
    return canvas.toDataURL();
  }
  renderer.load(scene);
  const control = weather();
  check(weather({ wetness: 1 }) === control, 'Unlisted materials stay dry');
  renderer.load(outside);
  check(weather() === control, 'Declaring a dry path preserves the scene');
  const wet = weather({ wetness: 1 });
  check(wet !== control, 'Wet path without active rain');
  check(weather({ atmosphere: { ...air, fog: 1 } }) !== control, 'Fog reduces visibility');
  check(weather({ atmosphere: { ...air, sunScale: 0 } }) !== control, 'Clouds attenuate sunlight');
  check(weather({ atmosphere: { ...air, snowCover: 1 } }) !== control, 'Deposited snow without flakes');
  const rain = weather({ rain: 1 });
  const snow = weather({ snow: 1 });
  check(rain !== snow && rain !== control && snow !== control, 'Distinct precipitation');
  check(weather({ rain: 1 }, 1.125) !== rain, 'Rain falls over time');
  check(weather({ snow: 1 }, 1.75) !== snow, 'Flakes fall over time');
  check(weather({ snow: 1, atmosphere: { ...air, wind: 0 } }) !== snow, 'Wind moves flakes');
  const overhead = {
    ...plain.camera, eye: [0, -24, 87], near: 32, far: 180, focus: 89, blur: 0,
  };
  const high = weather({}, 1, overhead);
  check(weather({ rain: 1 }, 1, overhead) !== high, 'Rain beyond a distant near plane');
  check(weather({ snow: 1 }, 1, overhead) !== high, 'Snow beyond a distant near plane');
  const mixed = weather({ rain: 0.6, snow: 0.6 }, 2.25);
  renderer.load({ ...outside, seed: outside.seed + 1 });
  check(weather() === control, 'No geometry variation in the control fixture');
  check(weather({ rain: 0.6, snow: 0.6 }, 2.25) !== mixed, 'World seed controls the field');
  renderer.load(outside);
  check(weather({ rain: 0.6, snow: 0.6 }, 2.25) === mixed, 'Replay mixed precipitation');
  check(weather({ wetness: 1 }) === wet && weather() === control, 'No weather carries over');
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
const replacement = await createRenderer(canvas, { ...options, samples: 4 });
const { device } = context.getConfiguration();
try {
  replacement.load(scene);
  check(replacement.draw(frame), 'Recreate after loss');
  const smooth = canvas.toDataURL();
  check(smooth !== single, 'Four samples change edge coverage');
  canvas.width = 0;
  check(!replacement.draw(frame), 'Suspend with multisampling');
  canvas.width = 803;
  dynamic.dynamics.environment.rain = 1;
  check(replacement.draw(dynamic), 'Resize and draw precipitation with multisampling');
  canvas.width = 640;
  check(replacement.draw(frame) && canvas.toDataURL() === smooth, 'Restore multisampled targets');
  const pending = replacement.addTile({ id: 'new', meshes: [], instances: [] });
  replacement.dispose();
  await rejects(() => pending, /disposed/);
} finally {
  replacement.dispose();
}
await device.lost;
check(losses.length === 1 && !context.getConfiguration(), 'Intentional disposal');
console.log('Renderer lifecycle OK');
