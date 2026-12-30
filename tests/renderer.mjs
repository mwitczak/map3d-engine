import { AtlasBudgetError, createGeometryMeter, createLut, createRenderer, packSource, packTile, validateFrame } from '@map3d/engine';
import { validTimings } from './scenes/timers.js';
import { check, makeCanvas, pixelReader, readPixels, withRenderer } from './scenes/browser.js';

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
const cells = 16 * 16;
const sheltered = {
  at: [-8, -8], columns: 16, rows: 16, ground: Array(cells).fill(0),
  walls: Array(cells).fill([200, 120, 90]).flat(), sky: Array(4 * cells).fill([60, 128, 128]).flat(),
};
const canvas = makeCanvas(0, 540);
const losses = [];
const options = { onDeviceLost: error => losses.push(error) };
await rejects(() => createRenderer(canvas, { samples: 2 }), /1 or 4 samples/);
await rejects(() => createRenderer(canvas, { indirectLight: 1 }), /true or false/);
await rejects(() => createRenderer(canvas, { closeView: 1 }), /true or false/);
await rejects(() => createRenderer(canvas, { tileBudgetBytes: 2 ** 32 }), /tileBudgetBytes/);
await rejects(() => createRenderer(canvas, { atlasBudgetBytes: -1 }), /atlasBudgetBytes/);
await rejects(() => createRenderer(canvas, { vertexLimit: 0 }), /vertexLimit/);
await rejects(() => createRenderer(canvas, { drawTilePrefix: 1 }), /drawTilePrefix/);
await rejects(() => createRenderer(canvas, { uploadBudgetMs: NaN }), /uploadBudgetMs/);
await rejects(() => createRenderer(canvas, { scheduleUpload: true }), /scheduleUpload/);
await rejects(() => createRenderer(canvas, { onUploadEnd: true }), /onUploadEnd/);
for (const displayPeak of [NaN, 0, 9]) {
  await rejects(() => createRenderer(canvas, { displayPeak }), /displayPeak/);
}
const renderer = await createRenderer(canvas, options);
let single, smooth;
const context = canvas.getContext('webgpu');
export const result = { devices: [] };
function rendererDevice(device = context.getConfiguration().device) {
  const { vendor, architecture, description, device: id, isFallbackAdapter } = device.adapterInfo ?? {};
  result.devices.push({ vendor, architecture, description, device: id, isFallbackAdapter });
  return device;
}
const destroy = GPUBuffer.prototype.destroy;
let retired = 0;
GPUBuffer.prototype.destroy = function () {
  if (this.label === 'tile') retired++;
  destroy.call(this);
};
try {
  renderer.load(scene);
  check(renderer.tileMemory().liveBytes === 6 * 28 + 2 * 48 + 2 * 36, 'Tile stores one floor, two poses and their feet: ' + renderer.tileMemory().liveBytes);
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
  dynamic.dynamics.environment.rain = 0;
  const { dynamics, ...plain } = dynamic;
  check(renderer.draw(plain), 'Plain frame with actor');
  const withActor = canvas.toDataURL();
  check(withActor !== original, 'The mobile tower should be visible');
  check(renderer.draw(dynamic), 'Dynamic presentation');
  const lit = canvas.toDataURL();
  check(lit !== withActor, 'The directional light should follow the supplied sun');
  check(renderer.draw({ toJSON: () => dynamic }) && canvas.toDataURL() === lit,
    'Packed poses and JSON use the same camera, actor and lighting');
  const [actor] = plain.actors;
  const named = { ...plain, actors: [{ ...actor, id: 'flèche/🚲' }] };
  check(renderer.draw(named) && canvas.toDataURL() === withActor, 'UTF-8 actor ID');
  let reads = 0;
  const accessor = { ...actor, get yaw() { reads++; return reads === 1 ? actor.yaw : 9; } };
  check(renderer.draw({ ...plain, actors: [accessor] }) && reads === 1 && canvas.toDataURL() === withActor,
    'An accessor is serialized exactly once');
  const hidden = Object.defineProperty({ ...plain }, 'actors', { enumerable: false });
  for (const [invalid, reason] of [
    [hidden, /missing field.*actors/],
    [{ ...plain, camera: { ...plain.camera, typo: true } }, /unknown field/],
    [{ ...plain, actors: [{ ...actor, obsolete: 1 }] }, /unknown field/],
    [{ ...plain, actors: [actor, actor] }, /duplicate|invalid actor/i],
    [{ ...plain, dynamics: null }, /null|invalid type/],
    [{ ...plain, actors: [{ ...actor, scale: [1, 1] }] }, /length|element/],
  ]) {
    await rejects(() => validateFrame(invalid), reason);
    await rejects(() => renderer.draw(invalid), reason);
  }
  check(renderer.draw(dynamic) && canvas.toDataURL() === lit, 'Invalid poses leave no stale state');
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
  for (const effects of [{ srgbInput: true }, { exposure: -1 }, { saturation: 0 }, { vignette: 0.6 }]) {
    check(renderer.draw({ ...dynamic, dynamics: { ...dynamics, effects } }) &&
      canvas.toDataURL() !== lit, 'Effect changes the image ' + JSON.stringify(effects));
  }
  check(renderer.draw({ ...dynamic, dynamics: { ...dynamics, effects: {} } }) &&
    canvas.toDataURL() === lit, 'Empty effects preserve the grade');
  check(renderer.draw({ ...dynamic, dynamics: { ...dynamics, effects: { nearShadowRange: 6 } } }) &&
    canvas.toDataURL() !== lit, 'A near cascade sharpens the shadows');
  check(renderer.draw(dynamic) && canvas.toDataURL() === lit, 'Without a near cascade the shadows are as before');
  const beam = changes => {
    const lights = [{ at: [-6, -0.5, 1], radiance: [8, 8, 8], reach: 30, kind: 'spot', direction: [1, 0.05, -0.05], ...changes }];
    check(renderer.draw({ ...night, dynamics: { ...night.dynamics, lights } }), 'Night with a spot light');
    return canvas.toDataURL();
  };
  const through = beam();
  check(beam({ castShadow: false }) === through, 'A spot light casts no shadow by default');
  check(beam({ castShadow: true }) !== through, 'A tower stops the light of a spot that casts shadows');
  check(beam() === through && renderer.draw(dynamic) && canvas.toDataURL() === lit, 'The spot shadow leaves no state');
  checkOverlays(renderer, lit);
  checkProbes(renderer, lit);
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
  const observed = structuredClone(tile);
  const positions = observed.meshes[0].vertices;
  const firstPosition = positions[0];
  let positionReads = 0;
  Object.defineProperty(positions, 0, {
    get() { return ++positionReads === 1 ? firstPosition : [0, 0, 0]; },
  });
  await renderer.replaceTile(observed);
  check(positionReads === 1 && picture() === original, 'Read each mesh position once');
  positionReads = 0;
  let instanceReads = 0;
  const second = positions[1], instance = observed.instances[0];
  positions[1] = { toJSON(key) { check(key === '1', 'Position index'); return second; } };
  observed.instances[0] = { toJSON() { instanceReads++; return instance; } };
  await renderer.replaceTile(observed);
  check(positionReads === 1 && instanceReads === 1 && picture() === original,
    'A custom position must not cause another visit to earlier positions or instances');
  await rejects(() => renderer.replaceTile({ ...tile, legacy: 1 }), /unknown field/);
  const beforeDuplicate = retired;
  await rejects(() => renderer.replaceTiles(pair, id => id === tile.id ? scene.tiles[0] : extra),
    /invalid feature ID/);
  check(retired === beforeDuplicate + 1, 'Release the first buffer on duplicate feature rejection');
  await rejects(() => renderer.replaceTiles(pair, () => extra), /ID changed/);
  await rejects(() => renderer.replaceTiles([tile.id, tile.id], combine), /duplicate tile ID/);
  for (const sliceMs of [0, -1, NaN, Infinity])
    await rejects(() => renderer.replaceTiles(pair, combine, { sliceMs }), /positive tile sliceMs/);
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
  await checkGround(renderer, tile, dynamic);
  check(picture() === original, 'Plain ground returns');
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
  check(renderer.removeTile(extra.id), 'Retire the empty tile');
  const split = id => id === tile.id ? tile : extra;
  await rejects(() => renderer.replaceTiles(pair, split), /unknown tile ID/);
  await rejects(() => renderer.replaceTiles(pair, split, { add: [absent.id] }), /unexpected tile ID/);
  await rejects(() => renderer.replaceTiles(pair, split, { add: [extra.id, extra.id] }), /duplicate tile ID/);
  await rejects(() => renderer.replaceTiles(pair, split, { add: pair }), /duplicate tile ID/);
  check(picture() === original, 'Invalid additions preserve existing ownership');
  await renderer.replaceTiles([...pair].reverse(), split, { add: [extra.id] });
  check(picture() === original, 'Ownership can transfer to a new tile in one publication');
  await renderer.replaceTiles(pair, combine);
  await renderer.replaceTiles([...pair].reverse(), split);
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
  const soft = { ...night, dynamics: { ...night.dynamics, effects: { bloom: 0.8 } } };
  check(renderer.draw(soft) && canvas.toDataURL() !== glow, 'Bloom spreads lamp radiance');
  const halo = canvas.toDataURL();
  check(renderer.draw(night) && canvas.toDataURL() === glow, 'Bloom disables cleanly');
  check(renderer.draw(soft) && canvas.toDataURL() === halo, 'Bloom has no previous-frame input');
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
  function weather(changes = {}, seconds = 1, camera = plain.camera, effects = {}) {
    const environment = { ...dynamics.environment, wetness: 0, atmosphere: air, ...changes };
    check(renderer.draw({ ...plain, camera, seconds, dynamics: { ...dynamics, environment, effects } }),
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
  check(weather({ wetness: 1 }, 1, plain.camera, { reflections: 1 }) !== wet, 'Wet sky reflection');
  const glare = changes => {
    weather({ wetness: 1, ...changes });
    const data = readPixels(canvas);
    let bright = 0;
    for (let i = 0; i < data.length; i += 4) if (Math.min(data[i], data[i + 1], data[i + 2]) > 235) bright++;
    return bright;
  };
  let mirror = 0, facing = 0;
  for (let azimuth = 0; azimuth < 6.28; azimuth += 0.2) {
    const bright = glare({ sunAzimuth: azimuth });
    if (bright > mirror) { mirror = bright; facing = azimuth; }
  }
  const veiled = glare({ sunAzimuth: facing, rain: 1 });
  check(mirror > 500 && veiled < mirror / 4, `Rain cloud softens the sun on wet ground: ${mirror} to ${veiled}`);
  check(weather({}, 1, plain.camera, { reflections: 1 }) === control, 'Dry surfaces stay dry');
  check(weather({}, 1, plain.camera, { sky: 1 }) !== control, 'Directional sky');
  const mist = { atmosphere: { ...air, fog: 0.8 } };
  check(weather(mist) !== weather({ ...mist, heightFog: { base: 0, scale: 3 } }),
    'Extinction decreases at altitude');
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
  const flat = { reflections: 1 };
  const soaked = weather({ wetness: 1 }, 1, plain.camera, flat);
  const puddles = (changes, seconds, effects) => weather({ wetness: 1, puddles: 1, ...changes }, seconds, plain.camera, { ...flat, ...effects });
  check(weather({ puddles: 1 }, 1, plain.camera, flat) === control, 'Puddles need wet ground');
  check(puddles() !== soaked && puddles() === puddles({}, 1.5), 'Puddles lie still without rain');
  check(weather({ iceCover: 1 }, 1, plain.camera, flat) !== control, 'Ice without wet ground');
  check(puddles({ iceCover: 1 }) !== puddles(), 'Puddles freeze');
  check(puddles({}, 1, { wetMirror: 0 }) !== puddles(), 'Wet ground reflects the scene');
  check(weather({}, 1, plain.camera, { ...flat, wetMirror: 0 }) === control, 'Dry ground reflects nothing');
  const roofed = structuredClone(outside);
  const ceiling = 60;
  roofed.tiles[0].meshes.push({
    id: `${roofed.tiles[0].id}/roof`, material: 'path', indices: [0, 1, 2, 0, 2, 3],
    vertices: [[-200, -200, ceiling], [200, -200, ceiling], [200, 200, ceiling], [-200, 200, ceiling]],
  });
  const storm = { wetness: 1, rain: 1, snow: 1, puddles: 1, iceCover: 0.3, atmosphere: { ...air, snowCover: 0.5 } };
  const under = (changes, weatherShelter) => weather(changes, 1, plain.camera, { ...flat, ...weatherShelter && { weatherShelter } });
  check(under(storm, 80) !== weather(), 'Open ground stays in the weather');
  renderer.load(roofed);
  const calm = under({ atmosphere: air });
  check(under(storm) !== calm, 'Without the option a roof lets the weather through');
  check(under(storm, 80) === calm, 'A roof keeps rain, snow, puddles and ice off the ground');
  renderer.load(outside);
  check(under(storm, 80) === under(storm, 90), 'The shelter follows the loaded scene');
  check(weather({ wetness: 1 }) === wet && weather() === control, 'No weather carries over');
  async function finish(finish) {
    const ground = structuredClone(outside);
    ground.packs = [await packSource(JSON.stringify({
      id: 'shore', version: '1', format: 1, models: {}, materials: { path: scene.materials.felt },
      finishes: { path: finish },
    }))];
    renderer.load(ground);
  }
  await finish('water');
  const waves = t => weather({}, t, plain.camera, { reflections: 1 });
  const crest = waves(1);
  check(waves(2) !== crest && waves(1) === crest, 'Water follows supplied time without history');
  check(weather({}, 1) === weather({}, 2), 'Reflections disabled freeze the surface');
  await finish('sea');
  const still = waves(1);
  check(still !== crest && waves(2) !== still && waves(5) === still, 'Sea follows supplied time and repeats after four seconds');
  await finish('rock');
  check(waves(1) === waves(2), 'Rock stays still');
  const autumn = { seasons: { spring: 0, summer: 0, autumn: 1, winter: 0 } };
  await finish('foliage');
  check(weather(autumn) !== weather(), 'Deciduous foliage changes in autumn');
  await finish('evergreen');
  check(weather(autumn) === weather(), 'Conifers keep their needles in autumn');
  const cards = [0, 1, 2, 3].map(i => ({ shape: 'card', center: [0.6, 0, 2.5], size: [4, 4, 1], yaw: i * 0.8, tilt: 1.3, repeat: 1, taper: 1 }));
  const bush = material => ({ parts: cards.map(p => ({ ...p, material })) });
  const planted = async (style, other, target = renderer) => {
    const leaf = { color: [0.3, 0.45, 0.2], roughness: 0.9, metallic: 0 };
    const source = await packSource(JSON.stringify({
      id: 'plant', version: '1', format: 1, finishes: { lake: 'sea' },
      ...(style && { cards: { leaf: style, ...(other && { other }) } }),
      materials: { lake: { color: [0.1, 0.2, 0.2], roughness: 0.2, metallic: 0 }, leaf, other: leaf },
      models: { bush: bush('leaf'), second: bush('other') },
    }));
    const stand = (model, x) => ({ id: model, model, at: [x, 0, 0], yaw: 0, scale: [1, 1, 1], variation: 0 });
    const plantedScene = { ...outside, packs: [...outside.packs, source], tiles: [{
      id: 'lake', instances: other ? [stand('bush', -3), stand('second', 3)] : [stand('bush', 0)],
      meshes: [{ id: 'water', material: 'lake', vertices: [[-40, -40, 0], [40, -40, 0], [40, 40, 0], [-40, 40, 0]], indices: [0, 1, 2, 0, 2, 3] }],
    }] };
    target.load(plantedScene);
    return plantedScene;
  };
  const plant = (style, other) => planted(style, other);
  const low = { ...plain.camera, eye: [0, -14, 2.5], target: [0, 0, 1.5], focus: 14, blur: 0 };
  const lake = (effects = {}, environment = {}) => weather(environment, 1, low, { sky: 1, reflections: 1, ...effects });
  const winter = { seasons: { spring: 0, summer: 0, autumn: 0, winter: 1 } };
  const season = (spring, summer, autumn, winter) => ({ spring, summer, autumn, winter });
  const leafy = { shape: 'spray', staggered: 1, turned: [[0.7, 0.4, 0.1]], turning: season(0, 0, 1, 0), bare: season(0, 0, 0.2, 1) };
  const leafScene = await plant(leafy);
  const preflight = await createGeometryMeter(leafScene);
  try {
    const distant = { id: 'distant', meshes: [], instances: [
      { ...leafScene.tiles[0].instances[0], id: 'remote', at: [1e7, 0, 0] },
    ] };
    const fault = preflight.validate([distant]).find(p => p.tileId === distant.id);
    const error = await renderer.addTile({ id: distant.id, packed: packTile(distant) }).then(() => null, e => String(e));
    check(fault?.code === 'trianglePrecision' && fault.message === error, 'Preflight and tile upload report the same cause');
    check(!renderer.removeTile(distant.id), 'A rejected model leaves no tile behind');
  } finally { preflight.dispose(); }
  const summer = lake(), golden = lake({}, autumn);
  check(lake({}, autumn) !== summer && lake({}, winter) !== lake({}, autumn), 'Leaves turn and fall');
  check(lake({ mirror: 0 }) !== summer && lake() === summer, 'Level water reflects the scene on request');
  check(lake({ mirror: -5 }) === summer, 'Water away from the mirror height reflects the sky');
  const bank = { id: 'bank', material: 'path', vertices: [[-40, -40, 0.02], [0, -40, 0.02], [0, 40, 0.02], [-40, 40, 0.02]], indices: [0, 1, 2, 0, 2, 3] };
  await planted(leafy, undefined, { load: shore => {
    shore.tiles[0].meshes.push(bank);
    renderer.load(shore);
  } });
  const mirrors = { water: () => lake({ mirror: 0 }), 'wet ground': () => lake({ wetMirror: 0 }, { wetness: 1, puddles: 1 }) };
  const reflected = { water: mirrors.water(), 'wet ground': mirrors['wet ground']() };
  check(reflected.water !== lake() && reflected['wet ground'] !== lake({}, { wetness: 1, puddles: 1 }), 'The lake and its wet bank reflect the scene');
  const { width } = canvas;
  for (const [used, idle] of [['wet ground', 'water'], ['water', 'wet ground']]) {
    for (const name of [used, idle]) check(mirrors[name]() === reflected[name], `The ${name} mirror works before a resize`);
    for (const size of [517, width]) {
      canvas.width = size;
      mirrors[used]();
    }
    check(mirrors[used]() === reflected[used], `The ${used} mirror survives a resize and back`);
    check(mirrors[idle]() === reflected[idle], `The ${idle} mirror survives a resize and back while only ${used} is in use`);
  }
  await plant(leafy);
  check(lake({ waves: 0 }) !== summer && lake({ waves: 1 }) === summer, 'Waves calm down on request');
  check(lake({ crownShading: 1 }) !== summer && lake({ crownShading: 0 }) === summer, 'Crowns are shaded on request');
  const haze = { atmosphere: { ...air, fog: 0.6 } };
  check(lake({ fogGlow: 1 }, haze) !== lake({}, haze) && lake({ fogGlow: 1 }) === summer, 'Only fog glows');
  const layer = haze => lake({}, { atmosphere: { ...air, fog: 0.6 }, heightFog: { base: 0, scale: 2, ...haze } });
  check(layer({}) === layer({ haze: 0.25 }) && layer({}) !== layer({ haze: 0 }), 'The air above a fog layer clears on request');
  check(lake({ clouds: 0.6 }) !== summer && lake({ clouds: 0 }) === summer, 'Clouds are optional');
  check(lake({ clouds: 0.6, cloudDepth: 1 }) !== lake({ clouds: 0.6 }) && lake({ cloudDepth: 1 }) === summer, 'Clouds get a body on request');
  check(lake({ clouds: 0.6, cloudDepth: 0.1 }) !== lake({ clouds: 0.6, cloudDepth: 0.2 }), 'Flat clouds grow into heaps');
  check(lake({ shadowRange: 60 }) !== '', 'Shadow range is accepted');
  check(lake({ agx: true }) !== summer && lake({ agx: false }) === summer, 'The AgX curve is optional');
  const snowfall = { snow: 1 };
  check(lake({ precipitation: 8 }, snowfall) !== lake({}, snowfall) && lake({ precipitation: 8 }) === summer, 'Precipitation gets denser on request');
  await plant({ ...leafy, turned: [[0.1, 0.2, 0.7]] });
  check(lake() === summer && lake({}, autumn) !== golden, 'A pack chooses the colours of autumn');
  await plant({ ...leafy, tint: season([2, 1, 1], [1, 1, 1], [1, 1, 1], [1, 1, 1]) });
  check(lake() === summer && lake({}, { seasons: season(1, 0, 0, 0) }) !== summer, 'A tint changes one season');
  const always = { shape: 'spray', turned: [[0.1, 0.2, 0.7]], turning: season(1, 1, 1, 1), bare: season(0.6, 0.6, 0.6, 0.6), tint: season([2, 1, 1], [2, 1, 1], [2, 1, 1], [2, 1, 1]) };
  await plant(always);
  const steady = lake({}, winter);
  check(lake({}, { seasons: season(0, 0, 0.5, 0.5) }) === steady && lake({}, { seasons: season(0.25, 0.25, 0.25, 0.25) }) === steady,
    'A style that is equal in all seasons does not change between them');
  const red = { shape: 'spray', turned: [[0.8, 0.1, 0.1]], turning: season(1, 1, 1, 1) };
  const blue = { ...red, turned: [[0.1, 0.1, 0.8]], shape: 'branch' };
  await plant(red, blue);
  const two = lake({}, winter);
  await plant(red, red);
  const same = lake({}, winter);
  await plant(blue, red);
  check(two !== same && lake({}, winter) !== two && lake({}, winter) !== same, 'Two styles in one scene keep their own look');
  await plant({ shape: 'branch' });
  const needles = lake();
  check(needles !== summer && lake({}, autumn) === needles, 'Leaf cards without seasons keep their look');
  await plant({ shape: 'branch', bare: season(0, 0, 0, 1) });
  check(lake() === needles && lake({}, winter) !== needles, 'A branch can shed its needles');
  const lawn = async (reach, tilt, target = renderer) => {
    const blade = { shape: 'blade', material: 'turf', center: [0.3, 0, 0], size: [0.3, 0.1, 1.2], yaw: 0, tilt: 0, repeat: 24, taper: 0.7 };
    const source = await packSource(JSON.stringify({
      id: 'lawn', version: '1', format: 1, finishes: { turf: 'grass' }, weather: { wet: [], snow: ['turf'] },
      materials: { turf: { color: [0.3, 0.45, 0.2], roughness: 0.9, metallic: 0 } }, models: { tuft: { parts: [blade, { ...blade, center: [0.9, 0, 0], taper: 0 }], reach } },
    }));
    target.load({ ...outside, packs: [...outside.packs, source], tiles: [{
      id: 'lawn', instances: [-2, 0, 2].map(x => ({ id: 'tuft' + x, model: 'tuft', at: [x, 0, 0], yaw: 0, scale: [1, 1, 1], variation: 0, ...(tilt && { tilt }) })),
      meshes: [{ id: 'ground', material: 'turf', vertices: [[-40, -40, 0], [40, -40, 0], [40, 40, 0], [-40, 40, 0]], indices: [0, 1, 2, 0, 2, 3] }],
    }] });
  };
  await lawn(40);
  const grown = lake(), mown = lake({ groundCover: 0 });
  check(grown !== mown && lake({ groundCover: 1 }) === grown, 'Grass is cut on request');
  check(lake({}, autumn) !== grown && lake({}, { atmosphere: { ...air, snowCover: 1 } }) !== grown, 'Grass follows season and snow');
  check(lake({ mirror: 0 }) !== '' && lake({ giProbes: true }) !== lake({ giProbes: true, groundCover: 0 }), 'Grass is drawn with indirect light');
  await lawn(40, [0.3, 0.2]);
  check(lake() !== grown && lake({ groundCover: 0 }) === mown, 'Grass leans with its ground');
  await lawn(8);
  check(lake() === mown, 'Grass beyond its reach is not drawn');
  await plant({ shape: 'blades', turned: [[0.6, 0.5, 0.3]], turning: season(0, 0, 0, 1) });
  check(lake() !== needles && lake({}, winter) !== lake(), 'Blades dry out');
  const reedy = lake(), windy = (wind, seconds) => weather({ atmosphere: { ...air, wind } }, seconds, low, { sky: 1, reflections: 1 });
  check(windy(0, 1) === windy(0, 9) && windy(0.8, 1) !== windy(0.8, 9) && windy(0.8, 9) === windy(0.8, 9), 'Gusts bend blades with the time of the frame');
  await plant({ shape: 'blades', even: 1, turned: [[0.6, 0.5, 0.3]], turning: season(0, 0, 0, 1) });
  check(lake() !== reedy, 'Blades can grow to one height');
  await plant();
  const rectangle = lake();
  await plant(leafy);
  check(rectangle !== summer && lake() === summer, 'Styles are replaced with the scene');
  check(windy(0, 1) === windy(0, 9) && windy(0.8, 1) !== windy(0.8, 9) && windy(0.8, 9) === windy(0.8, 9), 'Wind swings sprays with the time of the frame');
  const device = rendererDevice();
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
const device = rendererDevice();
try {
  replacement.load(scene);
  check(replacement.draw(frame), 'Recreate after loss');
  smooth = canvas.toDataURL();
  check(smooth !== single, 'Four samples change edge coverage');
  const liveBytes = replacement.tileMemory().liveBytes;
  const gpu = replacement.gpuInfo();
  check(gpu.knownBytes > liveBytes && gpu.maxTextureDimension2D > 0 &&
    gpu.maxBufferSize >= gpu.maxStorageBufferBindingSize && gpu.maxStorageBufferBindingSize > 0,
    'Known payload includes render targets and reports usable device limits');
  await rejects(() => replacement.setSamples(2), /1 or 4 samples/);
  check(replacement.samples === 4, 'Invalid samples preserve active quality');
  replacement.setSamples(1);
  canvas.width = 0;
  check(!replacement.draw(frame), 'Suspend with multisampling');
  check(replacement.samples === 4, 'Suspend defers quality changes');
  canvas.width = 640;
  check(replacement.draw(frame) && replacement.samples === 1 && canvas.toDataURL() === single,
    'Resume with single sampling without reloading tiles');
  check(replacement.gpuInfo().knownBytes < gpu.knownBytes, 'Single sampling releases the multisampled targets');
  let finish;
  const edit = replacement.replaceTiles([scene.tiles[0].id],
    () => new Promise(resolve => { finish = resolve; }));
  check(replacement.uploading, 'Pending edits suspend quality sampling');
  replacement.setSamples(4);
  canvas.width = 803;
  dynamic.dynamics.environment.rain = 1;
  check(replacement.draw(dynamic), 'Resize and draw precipitation with multisampling');
  finish(scene.tiles[0]);
  await edit;
  check(!replacement.uploading, 'Completed edits resume quality sampling');
  check(replacement.samples === 4 && context.getConfiguration().device === device &&
    replacement.tileMemory().liveBytes === liveBytes, 'Quality switch preserves device and tile edits');
  canvas.width = 640;
  check(replacement.draw(frame) && canvas.toDataURL() === smooth, 'Restore multisampled targets');
  const pending = replacement.addTile({ id: 'new', meshes: [], instances: [] });
  replacement.dispose();
  await rejects(() => pending, /disposed/);
} finally {
  replacement.dispose();
}
await device.lost;

function exercise(settings, run) {
  return withRenderer(canvas, { ...options, ...settings }, (target, device) => run(target, rendererDevice(device)));
}

await exercise({ tileBudgetBytes: 8 }, async capped => {
  const empty = { id: 'a', meshes: [], instances: [] };
  capped.load({ ...scene, tiles: [empty] });
  await capped.addTile({ ...empty, id: 'b' });
  await rejects(() => capped.replaceTile(empty), /tile buffer budget/);
  check(capped.removeTile('b'), 'Budget rejection retains the old buffers');
  await capped.replaceTile(empty);
  await capped.replaceTile(empty);
  check(capped.removeTile('a'), 'Each successful swap releases the old allocation');
  const memory = capped.tileMemory();
  check(memory.liveBytes === 0 && memory.peakBytes === 8 && memory.budgetRejections === 1,
    'Byte budget includes staged buffers and releases every candidate');
});

await exercise({ vertexLimit: 3 }, async small => {
  small.load({ ...scene, tiles: [] });
  const error = await small.addTile(scene.tiles[0]).then(() => null, e => e);
  check(error?.name === 'TileVertexLimitError', 'The host sets the vertex limit');
});

await exercise({ timings: true, drawTilePrefix: 'excluded/' }, async (timed, timedDevice) => {
  timed.load(scene);
  const meter = await createGeometryMeter(scene);
  try {
    const tile = scene.tiles[0], packed = packTile(tile), cost = meter.measure(packed);
    const before = timed.tileMemory().liveBytes;
    check(timed.tileCorners() === cost.logicalCorners, 'Committed corners include expanded models');
    for (const field of ['gpuBytes', 'panels', 'packedBytes']) {
      const expectedCost = { ...cost, [field]: cost[field] + 1 };
      await rejects(() => timed.replaceTile({ id: tile.id, packed, expectedCost }), /cost mismatch/);
      check(timed.tileMemory().liveBytes === before, 'A cost mismatch never enters the resident set');
      check(timed.tileCorners() === cost.logicalCorners, 'Rejected edits preserve the committed count');
    }
    await timed.replaceTile({ id: tile.id, packed, expectedCost: cost });
    timed.removeTile(tile.id);
    check(timed.tileCorners() === 0, 'Removing a tile releases all committed corners');
    await timed.addTile(tile);
    check(timed.tileCorners() === cost.logicalCorners, 'Adding a tile updates the committed count');
  } finally { meter.dispose(); }
  check(timed.timings() === null, 'No timings before the first result');
  const timestamps = timedDevice.features.has('timestamp-query');
  for (let i = 0; i < (timestamps ? 60 : 1) && !timed.timings(); i++) {
    check(timed.draw(frame), 'The timed frame draws');
    await new Promise(requestAnimationFrame);
  }
  const times = timed.timings();
  check(Object.values(timed.drawRanges().main).every(n => n === 0), 'The prefix affects counters only');
  check(timestamps ? times && validTimings(times) : times === null, 'Timings match timestamp support');
  check(!timestamps || (times.scene >= 0 && times.photo >= 0 && times.mirror === 0),
    'Timings arrive for the parts that were drawn');
  const { dynamics } = dynamic;
  const environment = { ...dynamics.environment, sunElevation: -0.5, daylight: 0, night: 1, moon: { azimuth: 1, elevation: 1, strength: 1 } };
  const lights = [{ at: [-6, 0, 1], radiance: [8, 8, 8], reach: 30, kind: 'spot', direction: [1, 0, 0], castShadow: true }];
  timedDevice.pushErrorScope('validation');
  for (let i = 0; i < 4; i++) {
    timed.draw({ ...dynamic, dynamics: { ...dynamics, environment, lights, effects: { nearShadowRange: 6, weatherShelter: 40 + i, mirror: -1, wetMirror: 0, reflections: 1 } } });
    await new Promise(requestAnimationFrame);
  }
  check(!await timedDevice.popErrorScope(), 'Timings work with every shadow map and both mirrors');
  check(!timestamps || times.probes === 0, 'Light probes take no time by default');
  const probed = { ...dynamic, dynamics: { ...dynamic.dynamics, effects: { giProbes: true } } };
  timedDevice.pushErrorScope('validation');
  for (let i = 0; i < (timestamps ? 60 : 1) && !timed.timings()?.probes; i++) {
    check(timed.draw(probed), 'Light probes draw');
    await new Promise(requestAnimationFrame);
  }
  check(!await timedDevice.popErrorScope(), 'Light probes pass validation');
  check(!timestamps || timed.timings()?.probes > 0, 'Light probes are timed');
  check(!timestamps || times.rootMap === 0, 'A map that no frame asks for takes no time');
  const seen = timed.frameLog().at(-1).frame;
  const enclosed = { ...dynamic, dynamics: { ...dynamic.dynamics, effects: { wallShelter: 1, wallBounce: 1, groundContact: 1 } } };
  timedDevice.pushErrorScope('validation');
  const extra = { ...scene.tiles[0], id: 'timed-extra', meshes: [], instances: [], light: sheltered };
  for (let i = 0; i < 40; i++) {
    if (i === 20) await timed.addTile(extra);
    timed.draw(enclosed);
    await new Promise(requestAnimationFrame);
  }
  check(!await timedDevice.popErrorScope(), 'Timings work with the light of tiles and the map of roots');
  timed.removeTile(extra.id);
  timed.draw(enclosed);
  const records = timed.frameLog().filter(r => r.frame > seen);
  check(records.length === 41 && records.every((r, i) => r.frame === seen + 1 + i && r.cpu.draw >= r.cpu.engine), 'Every frame has a record');
  check(records[20].tiles[0]?.type === 'commit' && records[20].tiles[0].ids[0] === extra.id && records[20].cpu.upload >= records[20].tiles[0].ms,
    'A commit belongs to the frame after it');
  check(records[40].tiles[0]?.type === 'remove', 'So does a removal');
  check(!timestamps || (records[0].gpu?.rootMap > 0
    && records[10].gpu?.rootMap === 0 && records[20].gpu?.rootMap > 0), `The map is timed in the frames that draw it: ${JSON.stringify(records[0].gpu)}`);
});

let waits = 0;
let charged = 0;
const tails = [];
const stopSlice = new AbortController();
await exercise({
  onUploadEnd: ms => tails.push(ms),
  scheduleUpload: async (spent, signal) => {
    check(spent >= 0, 'Nonnegative CPU time');
    charged += spent;
    if (++waits === 5 && signal === stopSlice.signal) stopSlice.abort();
  },
}, async sliced => {
  sliced.load(scene);
  const large = structuredClone(scene.tiles[0]);
  large.instances = [];
  large.meshes[0].indices = Array(12000).fill([0, 1, 2, 0, 2, 3]).flat();
  const next = { id: large.id, packed: packTile(large) };
  await rejects(() => sliced.replaceTile(next, { signal: stopSlice.signal }), /AbortError/);
  check(tails.length === 1 && tails[0] >= 0, 'Cancellation closes the current slice once');
  check(sliced.draw(frame) && canvas.toDataURL() === single, 'Partial transfer does not publish');
  waits = 0;
  await sliced.replaceTile(next);
  check(waits >= 6 && sliced.draw(frame) && canvas.toDataURL() !== single, 'Mesh and GPU slices finish');
  const clock = Object.getOwnPropertyDescriptor(performance, 'now');
  let time = 0;
  const firstSlice = 10000;
  Object.defineProperty(performance, 'now', {
    configurable: true,
    value: () => time++ === 0 ? 0 : firstSlice + time,
  });
  try {
    tails.length = 0;
    charged = 0;
    await sliced.replaceTile(scene.tiles[0]);
    check(charged >= firstSlice && tails.length === 1 && tails[0] > 0 && tails[0] < firstSlice,
      'Charge only the commit after the last wait');
    const invalid = { ...large, meshes: [{ ...large.meshes[0], indices: [0, 1, 999999] }] };
    time = charged = 0;
    await rejects(() => sliced.replaceTile(invalid), /invalid triangle indices/);
    check(charged >= firstSlice && tails.length === 2 && tails[1] > 0 && tails[1] < firstSlice,
      'Charge rejected work and cleanup once');
  } finally {
    if (clock) Object.defineProperty(performance, 'now', clock);
    else delete performance.now;
  }
  check(sliced.draw(frame) && canvas.toDataURL() === single, 'Sliced upload preserves the image');
});

function checkProbes(target, plain) {
  const show = giProbes => {
    check(target.draw({ ...dynamic, dynamics: { ...dynamic.dynamics, effects: { ...dynamic.dynamics.effects, giProbes } } }), 'Draw light probes');
    return canvas.toDataURL();
  };
  check(show(false) === plain && show({ intensity: 0 }) === plain, 'Without intensity the probes change nothing');
  const first = show(true);
  check(first !== plain, 'Light probes change the image');
  for (let i = 0; i < 8; i++) show({ radius: 16 + 8 * i, nightBoost: 2 });
  check(target.draw(dynamic) && canvas.toDataURL() === plain, 'Light probes switch off without a trace');
  check(show(true) === first, 'Light probes start afresh');
  check(target.draw(dynamic) && canvas.toDataURL() === plain, 'The plain image returns');
}

async function checkGround(target, tile, frame) {
  const [floor] = tile.meshes;
  const show = async (mesh, effects = {}) => {
    await target.replaceTile({ id: tile.id, packed: packTile({ ...tile, meshes: [mesh] }) });
    check(target.draw({ ...frame, dynamics: { ...frame.dynamics, effects } }), 'Draw ground');
    return canvas.toDataURL();
  };
  const pixels = () => readPixels(canvas);
  const blend = (...weights) => ({ ...floor, blend: { material: 'clay', weights } });
  const felt = await show(floor), feltPixels = pixels(), clay = await show({ ...floor, material: 'clay' }), alone = pixels();
  check(await show(blend(0, 0, 0, 0)) === felt, 'A blend without weight is its first material');
  await show(blend(1, 1, 1, 1));
  check(pixels().every((v, i) => Math.abs(v - alone[i]) <= 1), 'A blend of full weight is its second material');
  const fading = await show(blend(0, 1, 1, 0));
  check(![felt, clay].includes(fading), 'A blend shows both materials');
  const detailed = await show(blend(0, 1, 1, 0), { surfaceDetail: true, groundVariation: 1 });
  const shaded = await show(blend(0, 1, 1, 0), { surfaceDetail: true, groundVariation: 1, groundContact: 1 });
  check(shaded !== detailed, 'Feet darken blended ground');
  check(await show(floor, { groundContact: 1 }) !== felt, 'Feet darken plain ground');
  check(await show(floor, { groundContact: 0 }) === felt, 'The shade at the feet leaves no trace');
  const all = { wallShelter: 1, wallBounce: 1 };
  check(await show(floor, all) === felt, 'A tile without light lies in the open');
  const [open, light] = [tile, { ...tile, light: sheltered }];
  tile = light;
  const dark = await show(floor, all);
  check(dark !== felt && dark !== await show(floor, { wallShelter: 1 }), 'Buildings hide the sky and send light on');
  check(await show(floor) === felt, 'Light that no frame asks for changes nothing');
  tile = open;
  check(await show(floor, all) === felt, 'The light goes with its tile');
  check(await show(floor, { wallShelter: 0, wallBounce: 0 }) === felt, 'The light between buildings leaves no trace');
  const creased = distance => ({ ...floor, creases: floor.vertices.map(() => [distance, 99, 99, 99]) });
  await show(creased(99));
  check(pixels().every((v, i) => Math.abs(v - feltPixels[i]) <= 1), 'Creases far away change nothing');
  check(await show(creased(0.2)) !== felt, 'A surface darkens close to a crease');
  await rejects(() => target.replaceTile({ ...tile, meshes: [{ ...floor, creases: [[0, 0, 0, 0]] }] }), /one crease per vertex/);
  await rejects(() => target.replaceTile({ ...tile, meshes: [{ ...floor, blend: { material: 'none', weights: [0, 1, 1, 0] } }] }), /invalid blend/);
  await target.replaceTile(tile);
}

function checkOverlays(target, plain) {
  const show = overlays => {
    check(target.draw({ ...dynamic, dynamics: { ...dynamic.dynamics, ...overlays } }), 'Draw overlays');
    return canvas.toDataURL();
  };
  const decal = { at: [-2, -3, 0], width: 2, length: 3, color: [0.9, 0.9, 0.9] };
  const particle = { at: [0, -3, 1], size: 2, color: [0.6, 0.6, 0.6] };
  check(show({ decals: [], particles: [] }) === plain, 'Empty lists preserve the image');
  const images = [plain, ...['rectangle', 'ellipse', 'track'].map(shape => show({ decals: [{ ...decal, shape }] })),
    ...['alpha', 'additive'].map(blend => show({ particles: [{ ...particle, blend }] })),
    show({ decals: [decal], particles: [particle] })];
  check(new Set(images).size === images.length, 'Each overlay changes the image');
  check(show({ decals: Array(200).fill(decal), particles: [particle] }) !== plain, 'More decals than the first buffer holds');
  check(show({}) === plain, 'Overlays leave no state');
}

function checkSilhouette(lit) {
  const floor = {
    id: 'floor', material: 'white', indices: [0, 1, 2, 0, 2, 3],
    vertices: [[-3, -1, 0], [1, -3, 0], [3, 1, 0], [-1, 3, 0]],
  };
  lit.load({
    format: 1, generator: 1, seed: 1, packs: [], models: {},
    materials: { white: { color: [1, 1, 1], roughness: 1, metallic: 0 } },
    tiles: [{ id: 'tile', meshes: [floor], instances: [] }],
  });
  const camera = { ...frame.camera, eye: [0, 0, 10], target: [0, 0, 0], up: [0, 1, 0], blur: 0 };
  const environment = {
    sunAzimuth: 2, sunElevation: 0.8, daylight: 1, night: 0, wetness: 0, rain: 0, snow: 0,
    atmosphere: { fog: 0, wind: 0, sunScale: 0, snowCover: 0 },
  };
  check(lit.draw({ ...frame, camera, actors: [], dynamics: { version: 1, signals: {}, environment } }),
    'Draw the silhouette');
  const copy = makeCanvas(canvas.width, canvas.height);
  const data = readPixels(canvas, copy.getContext('2d'));
  const middle = 4 * (copy.height / 2 * copy.width + copy.width / 2);
  check(data[middle + 2] > data[2] + 8, 'The plane and sky must both be visible');
  for (let channel = 0; channel < 3; channel++) {
    const low = Math.min(data[channel], data[middle + channel]);
    for (let i = channel; i < data.length; i += 4)
      if (data[i] < low - 4) throw new Error('Dark halo at the multisampled silhouette');
  }
}

for (const samples of [1, 4]) {
  await exercise({ samples, indirectLight: true, timings: true }, async (lit, device) => {
    device.pushErrorScope('validation');
    lit.load(scene);
    check(lit.draw(frame), 'Draw indirect light');
    const image = canvas.toDataURL();
    const reference = samples === 1 ? single : smooth;
    check(image !== reference, 'Indirect light changes the image at ' + samples + 'x');
    lit.setSamples(samples === 1 ? 4 : 1);
    canvas.width = 803;
    const effects = { bloom: 0.4, tilt: -0.5, focusBand: 0.03 };
    check(lit.draw({ ...dynamic, dynamics: { ...dynamic.dynamics, effects } }),
      'Resize and draw precipitation and bloom with indirect light');
    lit.setDisplayPeak(4);
    check(lit.draw(frame), 'Request a floating point surface');
    const config = context.getConfiguration();
    check(lit.displayPeak === 1 || (lit.displayPeak === 4 &&
      config.format === 'rgba16float' && config.toneMapping?.mode === 'extended'),
      'Extended output requires browser support');
    context.unconfigure();
    check(lit.draw(frame), 'Restore selected display mode');
    lit.setDisplayPeak(1);
    lit.setSamples(samples);
    await rejects(() => lit.setDisplayPeak(0), /displayPeak/);
    canvas.width = 640;
    check(lit.draw(frame) && canvas.toDataURL() === image, 'Indirect light keeps no history');
    check(lit.draw(dynamic), 'Dynamic frame with indirect light');
    checkOverlays(lit, canvas.toDataURL());
    check(lit.draw(dynamic), 'Return to the dynamic frame');
    checkProbes(lit, canvas.toDataURL());
    check(lit.displayPeak === 1, 'Return to SDR');
    if (samples === 4) checkSilhouette(lit);
    check(!await device.popErrorScope(), 'Indirect light passes validation');
  });
}
function boards(color) {
  const wall = [];
  for (let i = 0; i < 12; i++) for (let j = 0; j < 8; j++) {
    const x = -30 + 5 * i, z = -10 + 5 * j;
    wall.push({ id: `wall/${i}/${j}`, material: (i + j) % 2 ? 'light' : 'dark', indices: [0, 1, 2, 0, 2, 3],
      vertices: [[x, 40, z], [x + 5, 40, z], [x + 5, 40, z + 5], [x, 40, z + 5]] });
  }
  const plain = value => ({ color: value, roughness: 1, metallic: 0 });
  return {
    format: 1, generator: 1, seed: 1, packs: [], models: {},
    materials: { light: plain([0.8, 0.8, 0.8]), dark: plain([0.1, 0.12, 0.2]), board: plain(color) },
    tiles: [{ id: 'boards', instances: [], meshes: [...wall, { id: 'board', material: 'board', indices: [0, 1, 2, 0, 2, 3],
      vertices: [[-1, 0, 0], [1, 0, 0], [1, 0, 3], [-1, 0, 3]] }] }],
  };
}

function changed(a, b, by = 3) {
  let count = 0;
  for (let i = 0; i < a.length; i += 4) if ([0, 1, 2].some(k => Math.abs(a[i + k] - b[i + k]) > by)) count++;
  return count;
}

for (const [samples, indirectLight] of [[1, false], [4, false], [1, true], [4, true]]) {
  const name = `${samples}x${indirectLight ? ' with indirect light' : ''}`;
  await exercise({ samples, indirectLight, timings: true }, async (finished, device) => {
    device.pushErrorScope('validation');
    const camera = { eye: [0, -10, 1.5], target: [0, 0, 1.5], up: [0, 0, 1], fovY: 0.7, near: 0.1, far: 100, focus: 10, blur: 0 };
    let seconds = 0;
    const pixels = (effects, more, view = camera) => {
      const effect = { tilt: 0, ...effects };
      check(finished.draw({ tick: 0, seconds, camera: view, actors: [], dynamics: { version: 1, signals: {}, effects: effect, ...more } }), 'Draw a finish');
      return readPixels(canvas);
    };
    const furthest = (a, b) => a.reduce((most, v, i) => Math.max(most, Math.abs(v - b[i])), 0);
    const mean = data => data.reduce((sum, v, i) => sum + (i % 4 < 3 ? v : 0), 0) / (0.75 * data.length);
    const screen = boards([0.1, 0.3, 0.1]);
    screen.tiles[0].meshes = screen.tiles[0].meshes.slice(-1);
    finished.load(screen);
    for (const quality of [null, 'fast', 'volume']) {
      const sky = (sunElevation, sunAzimuth = 0) => {
        const common = { sunAzimuth, sunElevation, daylight: 1, night: 0, wetness: 0 };
        return quality ? { version: 2, environment: { ...common, medium: { quality } } }
          : { environment: { ...common, rain: 0, snow: 0 } };
      };
      const open = sky(0.21);
      const before = pixels({ sky: 1 }, open);
      const veil = { sky: 1, sunVeil: 1 };
      const after = pixels(veil, open);
      const which = (quality ?? 'painted') + ' at ' + name;
      check(changed(before, after) > 100 && mean(after) > mean(before), 'Visible solar veil on ' + which);
      check(furthest(after, pixels(veil, open)) === 0, 'Repeated solar veil on ' + which);
      check(furthest(before, pixels({ sky: 1, sunVeil: 0 }, open)) === 0, 'No residual veil on ' + which);
      for (const hidden of [sky(0.087), sky(0.21, Math.PI), sky(0.6)]) {
        check(furthest(pixels({ sky: 1 }, hidden), pixels(veil, hidden)) === 0, 'Hidden sun on ' + which);
      }
    }

    finished.load(boards([0.9, 0.05, 0.05]));
    const plain = pixels();

    check(furthest(pixels({ lut: 1 }), plain) === 0, 'Without a table its strength changes nothing at ' + name);
    finished.setLut(createLut(16));
    check(furthest(pixels({ lut: 1 }), plain) <= 2, 'A neutral table keeps the picture at ' + name);
    check(furthest(pixels(), plain) === 0, 'A table without strength changes nothing at ' + name);
    finished.setLut(createLut(33, ([r, g, b]) => [1 - r, 1 - g, 1 - b]));
    const negative = pixels({ lut: 1 });
    check(furthest(negative.map((v, i) => i % 4 < 3 ? 255 - v : v), plain) <= 2, 'A table maps every colour at ' + name);
    const half = pixels({ lut: 0.5 });
    check(half.every((v, i) => i % 4 === 3 || Math.abs(v - 127.5) <= 2.5), 'Half the strength lies half way at ' + name);
    const swapped = new Uint8Array(4 * 2 ** 3);
    for (let i = 0; i < 8; i++) swapped.set([i & 4 ? 255 : 0, i & 2 ? 255 : 0, i & 1 ? 255 : 0, 255], 4 * i);
    finished.setLut({ size: 2, data: swapped });
    const traded = pixels({ lut: 1 });
    check(traded.every((v, i) => i % 4 === 3 || Math.abs(v - plain[i % 4 === 1 ? i : i + 2 - 2 * (i % 4)]) <= 2),
      'Bytes run from red to blue at ' + name);
    for (const [bad, expected] of [[{ size: 2, data: new Uint8Array(31) }, /32 colour table values/], [{ size: 1, data: new Uint8Array(4) }, /2..64/],
      [{ size: 2, data: Array(32).fill(0) }, /Uint8Array or Float32Array/], [{ size: 2, data: new Float32Array(32).fill(2) }, /from 0 to 1/], [undefined, /table or null/]])
      await rejects(() => finished.setLut(bad), expected);
    check(furthest(pixels({ lut: 1 }), traded) === 0, 'A rejected table leaves the last one at ' + name);
    finished.setLut(null);
    check(furthest(pixels({ lut: 1 }), plain) === 0, 'Remove a table at ' + name);

    check(furthest(pixels({ autoExposure: { minEv: 0, maxEv: 0 } }), plain) === 0, 'A correction of zero stops keeps the picture at ' + name);
    pixels();
    const dim = { exposure: 0, autoExposure: { minEv: -8, maxEv: 8, compensation: -3 } };
    const dark = pixels(dim);
    check(mean(dark) < 0.6 * mean(plain), 'Compensation darkens the first picture at once at ' + name);
    const brighter = { autoExposure: { ...dim.autoExposure, compensation: 0 } };
    check(furthest(pixels(brighter), dark) === 0, 'The same time keeps the correction at ' + name);
    seconds = 0.2;
    const early = pixels(brighter);
    for (let i = 0; i < 60; i++) { seconds += 0.1; pixels(brighter); }
    const late = pixels(brighter);
    check(mean(dark) < mean(early) && mean(early) < 0.8 * mean(late), `The picture follows over time at ${name}: ${mean(dark)} ${mean(early)} ${mean(late)}`);
    seconds = 0;
    check(furthest(pixels(brighter), late) <= 2, 'A step back in time starts afresh at ' + name);

    check(furthest(pixels({ depthOfField: { radius: 0 } }), plain) === 0, 'No radius keeps the picture sharp at ' + name);
    const board = { depthOfField: { focus: 10, radius: 16, farFalloff: 0.3 } };
    const wall = { depthOfField: { focus: 50, radius: 16, nearFalloff: 0.3 } };
    const red = [pixels(), pixels(board), pixels(wall)];
    finished.load(boards([0, 0, 0]));
    const [size, onBoard, onWall] = [pixels(), pixels(board), pixels(wall)].map((data, i) => changed(data, red[i]));
    check(changed(red[0], red[1]) > 20_000, 'The wall gets blurred at ' + name);
    check(size > 10_000 && Math.abs(onBoard - size) < 0.03 * size, `A sharp board does not colour the blurred wall at ${name}: ${size} to ${onBoard}`);
    check(onWall > 1.15 * size, `A blurred board spreads over the sharp wall at ${name}: ${size} to ${onWall}`);
    let moved = 0;
    for (let y = 0; y < canvas.height; y++) for (let x = 0; x < 100; x++) {
      const i = 4 * (y * canvas.width + x);
      moved = Math.max(moved, Math.abs(red[2][i] - red[0][i]));
    }
    check(moved <= 1, `The wall in focus stays sharp at ${name}: ${moved}`);

    check(furthest(pixels({ volumetrics: { density: 0 } }), pixels()) === 0, 'Air without haze scatters nothing at ' + name);
    check(furthest(pixels({ volumetrics: { sun: 0, density: 0.05 } }), pixels()) === 0, 'Without light the air stays dark at ' + name);
    const low = { environment: { ...dynamic.dynamics.environment, sunAzimuth: 0, sunElevation: 0.3, rain: 0, wetness: 0 } };
    const haze = { volumetrics: { density: 0.005 } };
    const hidden = mean(pixels({ shadowRange: 200, ...haze }, low)), shining = mean(pixels({ shadowRange: 1, ...haze }, low));
    check(hidden < 0.8 * shining, `Shadows reach through the air at ${name}: ${hidden} ${shining}`);
    const lamp = { environment: { ...low.environment, sunElevation: -0.5, daylight: 0, night: 1 },
      lights: [{ at: [0, 15, 3], radiance: [8, 6, 4], reach: 12, kind: 'downlight' }] };
    const [unlit, halo] = [pixels({}, lamp), pixels(haze, lamp)];
    check(changed(halo, unlit) > 2000, 'A lamp lights the air around it at ' + name);
    check(furthest(pixels({ volumetrics: { lights: 0, density: 0.05 } }, lamp), unlit) === 0, 'Lamps can stay out of the air at ' + name);

    const up = { ...camera, target: [0, 0, 12] };
    const under = (clouds, effects = { sky: 1 }) => pixels(effects, { environment: { ...low.environment, ...clouds && { clouds } } }, up);
    const [clear, fair, storm] = [under(), under({}), under({ cover: 1, storm: 1 })];
    check(changed(fair, clear) > 5000, 'Clouds cover a part of the sky at ' + name);
    check(mean(storm) < 0.9 * mean(clear), `A storm darkens the sky at ${name}: ${mean(storm)} ${mean(clear)}`);
    check(mean(under({ cover: 1, storm: 1, flash: 1 })) > 1.1 * mean(storm), 'Lightning brightens the clouds at ' + name);
    check(changed(under({ drift: 400 }), under({ drift: 0 })) > 2000, 'The wind carries the clouds at ' + name);
    check(furthest(under(), clear) === 0, 'A clear sky returns at ' + name);

    const all = { bloom: 0.4, lut: 0.7, autoExposure: {}, ...board };
    finished.setLut(createLut(16, ([r, g, b]) => [r, g ** 1.2, b]));
    Object.assign(all, { sky: 1, volumetrics: { density: 0.004 } });
    const everything = () => pixels(all, { environment: { ...low.environment, clouds: { storm: 0.6, flash: 0.4 } } }, up);
    everything();
    finished.setSamples(samples === 1 ? 4 : 1);
    canvas.width = 517;
    everything();
    finished.setSamples(samples);
    canvas.width = 640;
    const timestamps = device.features.has('timestamp-query');
    for (let i = 0; i < (timestamps ? 40 : 1) && !finished.timings()?.focus; i++) {
      seconds += 0.02;
      everything();
      await new Promise(requestAnimationFrame);
    }
    const times = finished.timings();
    check(!timestamps || (times && times.focus > 0 && times.clouds > 0 && times.volumetrics > 0 && times.exposure >= 0 && times.light > 0 === indirectLight),
      `Timings of every part at ${name}: ${JSON.stringify(times)}`);
    seconds = 0;
    finished.load(boards([0.9, 0.05, 0.05]));
    check(furthest(pixels(), plain) === 0, 'The plain picture returns at ' + name);
    const error = await device.popErrorScope();
    check(!error, `The finish passes validation at ${name}: ${error?.message}`);
  });
}
const strips = ['plaster', 'brick', 'tiles', 'standingSeam', 'paving', 'grain', 'soil', 'grass', 'asphalt', 'concrete', 'bare'];
const paving = await packSource(JSON.stringify({
  format: 1, id: 'strips', version: '1', models: {},
  materials: Object.fromEntries(strips.map(id => [id, { color: [0.5, 0.45, 0.4], roughness: 0.9, metallic: 0 }])),
  finishes: Object.fromEntries(strips.slice(0, -1).map(id => [id, id])), weather: { wet: strips, snow: strips },
}));
const grove = await packSource(JSON.stringify({
  format: 1, id: 'grove', version: '1', models: {},
  materials: { log: { color: [0.31, 0.27, 0.23], roughness: 0.9, metallic: 0 } }, finishes: { log: 'bark' },
}));
const street = {
  format: 1, generator: 1, seed: 1, packs: [paving], materials: {}, models: {},
  tiles: [{ id: 'street', instances: [], meshes: strips.map((id, i) => ({
    id, material: id, indices: [0, 1, 2, 0, 2, 3],
    vertices: [[i - 5, -5, 0], [i - 4, -5, 0], [i - 4, 5, 0], [i - 5, 5, 0]],
  })) }],
};
for (const [samples, indirectLight] of [[1, false], [4, false], [1, true], [4, true]]) {
  const name = `${samples}x${indirectLight ? ' with indirect light' : ''}`;
  await exercise({ samples, indirectLight }, async (floor, device) => {
    const { createTexture } = device;
    let made = 0;
    device.createTexture = function (descriptor) {
      if (descriptor.size.width === 256 && descriptor.size.depthOrArrayLayers >= 27) made++;
      return createTexture.call(this, descriptor);
    };
    device.pushErrorScope('validation');
    floor.load(street);
    const camera = { ...frame.camera, eye: [0, -7, 5], target: [0, 0, 0], up: [0, 0, 1], blur: 0 };
    const environment = { ...dynamic.dynamics.environment, rain: 0, snow: 0, wetness: 0 };
    const show = (effects, more = {}) => {
      check(floor.draw({ ...frame, actors: [], camera, dynamics: {
        version: 1, signals: {}, environment, ...more, effects: { relief: 1, reflections: 1, ...effects },
      } }), 'Draw surface detail at ' + name);
      return canvas.toDataURL();
    };
    const decals = [{ at: [0, 0, 0], width: 4, length: 2, color: [0.9, 0.9, 0.9], alpha: 0.5 }];
    const wet = { environment: { ...environment, wetness: 0.8, puddles: 0.6, iceCover: 0.3 } };
    const [plain, marked, damp] = [show({}), show({}, { decals }), show({}, wet)];
    check(show({ surfaceDetail: false }) === plain && made === 0, 'Without surface detail nothing is made at ' + name);
    const markedDetail = show({ surfaceDetail: true }, { decals });
    const detail = show({ surfaceDetail: true });
    check(detail !== plain && markedDetail !== marked && markedDetail !== detail, 'Surface detail changes the image at ' + name);
    check(show({ surfaceDetail: true }, { decals }) === markedDetail, 'The first frame with surface detail is complete at ' + name);
    check(show({ surfaceDetail: true }, wet) !== damp, 'Surface detail changes wet ground at ' + name);
    check(show({}) === plain && show({}, { decals }) === marked && show({}, wet) === damp,
      'Surface detail switches off without a trace at ' + name);
    floor.setSamples(samples === 1 ? 4 : 1);
    check(show({ surfaceDetail: true }) !== show({}), 'Surface detail survives another sample count at ' + name);
    floor.setSamples(samples);
    show({ surfaceDetail: true, wetMirror: 0, mirror: -1, giProbes: true, volumetrics: {}, weatherShelter: 20, nearShadowRange: 8 }, { ...wet, decals });
    floor.load(street);
    check(show({ surfaceDetail: true }) === detail && made === 2, 'The textures are made once at ' + name);
    const logs = { id: 'logs', instances: [], meshes: [{ id: 'log', material: 'log', indices: [0, 1, 2, 0, 2, 3],
      vertices: [[-2, -2, 0.5], [2, -2, 0.5], [2, 2, 0.5], [-2, 2, 0.5]] }] };
    const wooded = { ...street, packs: [paving, grove] };
    floor.load(wooded);
    await floor.addTile(logs);
    const streamed = show({});
    floor.load({ ...wooded, tiles: [...street.tiles, logs] });
    check(streamed !== plain && show({}) === streamed, 'Bark arrives with a later tile at ' + name);
    const error = await device.popErrorScope();
    check(!error, `Surface detail passes validation at ${name}: ${error?.message}`);
  });
}
const panel = material => ({ parts: [{
  shape: 'facets', material, center: [0, 0, 0], size: [1, 1, 1], yaw: 0, tilt: 0, repeat: 1, taper: 1,
  triangles: [[[-0.5, 0, -0.5], [0.5, 0, -0.5], [0.5, 0, 0.5]], [[-0.5, 0, -0.5], [0.5, 0, 0.5], [-0.5, 0, 0.5]]],
}] });
const white = { color: [0.8, 0.8, 0.8], roughness: 1, metallic: 0 };
const glazing = await packSource(JSON.stringify({
  format: 1, id: 'glazing', version: '1', models: { sheet: panel('pane'), board: panel('white'), filter: panel('filter') },
  materials: { white, sheltered: white, filter: white, pane: { ...white, color: [0.6, 0.85, 1] } },
  glass: { pane: 0.7, filter: 0 }, skyVisibility: { sheltered: 0 },
}));
const place = (id, model, x, y, width, height) => ({ id, model, at: [x, y, 1.5], yaw: 0, scale: [width, 1, height] });
const patches = ['white', 'sheltered'].map((material, i) => {
  const x = i ? 4.5 : -4.5;
  return { id: material, material, indices: [0, 1, 2, 0, 2, 3],
    vertices: [[x - 1, 0, 0], [x + 1, 0, 0], [x + 1, 0, 3], [x - 1, 0, 3]] };
});
const panes = { format: 1, generator: 1, seed: 1, packs: [glazing], materials: {}, models: {}, tiles: [
  { id: 'wall', meshes: patches, instances: [{ ...place('rail', 'board', 0, -4, 0.8, 4), variation: 0 }] },
  { id: 'left', meshes: [], instances: [{ ...place('fixed', 'sheet', -1.4, -2, 2.8, 4), yaw: Math.PI, variation: 0 }] },
] };
const atlas = new Map();
async function colourPage(red) {
  const bytes = new Uint8Array(256 * 256 * 4);
  for (let i = 0; i < bytes.length; i += 4) {
    const x = (i / 4) % 256;
    bytes[i + (red ? 0 : 1)] = 255;
    bytes[i + 3] = !red || x >= 170 ? 255 : x < 85 ? 0 : 128;
  }
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  const sha256 = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
  atlas.set(sha256, bytes);
  return { sha256 };
}
const redPage = await colourPage(true), greenPage = await colourPage(false);
const paintPack = {
  format: 1, id: 'repairs', version: '1', models: {}, materials: { stripe: white, dim: white, grass: white },
  atlasV1: { stripe: redPage, dim: redPage, grass: greenPage }, skyVisibility: { dim: 0.1 },
};
const paintedTile = { id: 'paint', instances: [], meshes: ['stripe', 'dim', 'grass'].map((material, i) => {
  const x = 3 * (i - 1);
  return { id: material, material, indices: [0, 1, 2, 0, 2, 3], uv: [[0, 1], [1, 1], [1, 0], [0, 0]],
    vertices: [[x - 1.5, 0, 0], [x + 1.5, 0, 0], [x + 1.5, 0, 3], [x - 1.5, 0, 3]] };
}) };
const paintedScene = { ...panes, packs: [await packSource(JSON.stringify(paintPack))], tiles: [paintedTile] };
const overLimit = { ...paintedScene, packs: [await packSource(JSON.stringify({
  ...paintPack, atlasV1: { ...paintPack.atlasV1, dim: { sha256: 'f'.repeat(64) } },
}))] };
const atlasBudgetBytes = 2 * 349524;
canvas.width = 320;
canvas.height = 180;
const forward = new Map();
for (const closeView of [false, true]) {
  await exercise({ closeView, indirectLight: true, shadowSize: 512, atlasBudgetBytes }, async (target, device) => {
    device.pushErrorScope('validation');
    const camera = { eye: [0, -10, 1.5], target: [0, 0, 1.5], up: [0, 0, 1], fovY: 0.7, near: 0.03, far: 6000, focus: 10, blur: 0 };
    const environment = { sunAzimuth: 0, sunElevation: 0.21, daylight: 1, night: 0, wetness: 0, rain: 0, snow: 0 };
    const pixels = pixelReader(canvas), middle = 4 * (canvas.width * canvas.height / 2 + canvas.width / 2);
    for (const samples of [1, 4]) {
      target.setSamples(samples);
      const name = `${samples}× with closeView=${closeView}`;
      const image = (effects = {}, more = {}, actors = []) => {
        const dynamics = { version: 1, signals: {}, environment, effects: { sky: 1, tilt: 0, ...effects }, ...more };
        check(target.draw({ tick: 0, seconds: 0, camera, actors, dynamics }) && target.samples === samples, 'Draw at ' + name);
        return pixels();
      };
      const compare = (effect, plain, data, minimum) => {
        const key = effect + ' at ' + samples + '×';
        const area = changed(plain, data);
        check(area > minimum, `Missing ${effect} at ${name}, changed ${area} pixels`);
        if (!closeView) forward.set(key, data);
        else {
          const delta = changed(forward.get(key), data, 6);
          check(delta < Math.max(20, area / 20), `${key} differs from forward depth at ${delta} pixels`);
        }
      };
      const lamp = { environment: { ...environment, sunElevation: -0.5, daylight: 0, night: 1 },
        lights: [{ at: [0, 15, 3], radiance: [8, 6, 4], reach: 12, kind: 'downlight' }] };
      function glassPictures() {
        target.load(panes);
        const right = { ...place('right', 'sheet', 1.4, -2, 2.8, 4), tint: [1, 1, 1] };
        const sign = { ...place('sign', 'board', 0, 1, 5, 2), tint: [1, 0, 0] };
        const glazed = actor => image({}, { tilts: { right: [0.1, 0] } }, [actor, right]);
        const red = glazed(sign), green = glazed({ ...sign, tint: [0, 1, 0] });
        check(target.removeTile('left'), 'Missing glass tile at ' + name);
        const open = image({}, {}, [sign]);
        compare('glass', open, red, 4000);
        const change = i => Math.max(...[0, 1, 2].map(c => Math.abs(red[i + c] - open[i + c])));
        for (const side of [-1, 1]) {
          const i = middle + 4 * side * 40;
          check(change(i) > 4, 'Pane missing over the sign at ' + name);
          check(red[i] > green[i] + 8 && green[i + 1] > red[i + 1] + 8, 'Sign hidden by the pane at ' + name);
          check(change(i - 4 * canvas.width * 40) > 4, 'Pane missing over the sky at ' + name);
          check(change(middle + 4 * side * 8) <= 1, 'Pane visible through the rail at ' + name);
        }
        const shade = middle + 4 * 110;
        check(open[middle - 4 * 110] > open[shade] + 20, 'Missing sky attenuation at ' + name);
        const spot = { at: [4.5, -1, 1.5], kind: 'spot', direction: [0, 1, 0], radiance: [4, 4, 4], reach: 3 };
        check(image({}, { environment: lamp.environment, lights: [spot] })[shade] > open[shade] + 40,
          'Spotlight lost under shelter at ' + name);
        if (samples === 1) {
          const sun = { environment: { ...environment, sunAzimuth: 0.16 } };
          const air = closeView ? { volumetrics: { density: 0.005 } } : {};
          const veil = actors => changed(image(air, sun, actors), image({ ...air, sunVeil: 1 }, sun, actors), 1);
          const filter = { ...place('screen', 'filter', 1.5, -2, 3, 5), tint: [1, 1, 1] };
          check(veil([]) > 100 && veil([filter]) === 0, 'Solar signal behind a closed filter at ' + name);
        }
      }
      async function atlasPictures() {
        if (samples === 1) target.load(paintedScene, { atlas });
        const paint = image();
        const pixel = x => middle + 4 * x;
        const zero = pixel(-98), half = pixel(-74), full = pixel(-50), dim = pixel(24), green = pixel(74);
        check(paint[full] > paint[full + 1] + 20 && paint[green + 1] > paint[green] + 20, 'Separate atlas layers at ' + name);
        check(paint[zero + 1] > paint[half + 1] + 5 && paint[half + 1] > paint[full + 1] + 5, 'Atlas mask steps at ' + name);
        check(paint[full] > paint[dim] + 10, 'Atlas sky visibility at ' + name);
        const plain = { ...paintedTile, meshes: paintedTile.meshes.map(({ uv, ...mesh }) => mesh) };
        await target.replaceTile(plain);
        const base = image();
        compare('masked colour', base, paint, 4000);
        check([0, 1, 2].every(k => Math.abs(paint[zero + k] - base[zero + k]) <= 2), 'Zero mask at ' + name);
        if (samples === 1) {
          await target.replaceTile({ ...paintedTile, meshes: paintedTile.meshes.map(mesh => ({
            ...mesh, uv: mesh.uv.map(([u, v]) => [1 - u, v]),
          })) });
          const flipped = image();
          check(flipped[zero + 1] + 20 < flipped[full + 1], 'Mirrored UVs at ' + name);
          await target.replaceTile({ id: paintedTile.id, packed: packTile(paintedTile) });
          await rejects(() => target.load(paintedScene), /missing bytes/);
          await rejects(() => target.load(paintedScene, { atlas: { ...Object.fromEntries(atlas),
            [redPage.sha256]: new Uint8Array(4) } }), /262144 bytes/);
          await rejects(() => target.load(paintedScene, { atlas: { ...Object.fromEntries(atlas),
            [redPage.sha256]: atlas.get(greenPage.sha256) } }), /incorrect hash/);
          let issue;
          try { target.load(overLimit, { atlas }); } catch (error) { issue = error; }
          check(issue instanceof AtlasBudgetError && issue.code === 'atlasBudget' && issue.severity === 'error'
            && issue.totalBytes === atlasBudgetBytes && issue.usedBytes === atlasBudgetBytes && issue.neededBytes === 349524
            && issue.packId === 'repairs' && issue.material === 'dim', 'Atlas must reject before upload at ' + name);
          check(changed(image(), paint) === 0, 'Packed atlas and rejected reloads at ' + name);
        } else {
          target.load(paintedScene, { atlas: false });
          check(changed(image(), base) === 0, 'Base finishes after disabling the atlas at ' + name);
        }
      }
      if (samples === 4) { await atlasPictures(); glassPictures(); }
      const scene = boards([0.9, 0.05, 0.05]);
      target.load(scene);
      const sharp = image();
      compare('near focus', sharp, image({ depthOfField: { focus: 10, radius: 8, farFalloff: 0.3 } }), 1000);
      compare('far focus', sharp, image({ depthOfField: { focus: 50, radius: 8, nearFalloff: 0.3 } }), 200);
      const decal = y => image({}, { decals: [{ at: [0, y, 1.5], normal: [0, -1, 0], width: 1, length: 1 }] });
      compare('decal', sharp, decal(0), 200);
      check(changed(sharp, decal(1)) === 0, 'Decal visible through the board at ' + name);
      const spark = y => image({}, { particles: [{ at: [0, y, 1.5], size: 1.4, softness: 1, color: [0, 1, 0], blend: 'additive' }] });
      const soft = spark(-0.25);
      compare('soft particle', sharp, soft, 100);
      check(changed(sharp, spark(1)) === 0 && spark(-1)[middle + 1] > soft[middle + 1] + 4,
        'The particle should fade against the board at ' + name);
      compare('volumetric light', image({}, lamp), image({ volumetrics: { density: 0.005 } }, lamp), 200);
      const points = { cityLights: {} };
      check(changed(image({}, lamp), image(points, lamp)) === 0, 'Lamp visible through the board at ' + name);
      const beside = { ...lamp, lights: [{ ...lamp.lights[0], at: [4, 15, 3] }] };
      compare('city lamp', image({}, beside), image(points, beside), 4);
      scene.tiles[0].meshes = scene.tiles[0].meshes.slice(-1);
      target.load(scene);
      const sky = image();
      compare('solar veil', sky, image({ sunVeil: 1 }), 100);
      const hidden = { environment: { ...environment, sunElevation: 0.087 } };
      check(changed(image({}, hidden), image({ sunVeil: 1 }, hidden)) === 0, 'Sun visible through the board at ' + name);
      compare('clouds', sky, image({}, { environment: { ...environment, clouds: { cover: 1, storm: 1 } } }), 1000);
      const ocean = { open: { windEN: [28, 0], significantHeight: 0.5, peakPeriod: 2 } };
      compare('ocean', sky, image({ ocean, mirror: 0 }), 5000);
      if (samples === 1) { glassPictures(); await atlasPictures(); }
    }
    const error = await device.popErrorScope();
    check(!error, error?.message);
  });
}
check(losses.length === 1 && !context.getConfiguration(), 'Intentional disposal');
console.log('Renderer lifecycle OK');
