import { createRenderer, packSource, packTile, validateFrame } from '@map3d/engine';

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
await rejects(() => createRenderer(canvas, { indirectLight: 1 }), /true or false/);
await rejects(() => createRenderer(canvas, { tileBudgetBytes: 2 ** 32 }), /tileBudgetBytes/);
await rejects(() => createRenderer(canvas, { uploadBudgetMs: NaN }), /uploadBudgetMs/);
await rejects(() => createRenderer(canvas, { scheduleUpload: true }), /scheduleUpload/);
await rejects(() => createRenderer(canvas, { onUploadEnd: true }), /onUploadEnd/);
for (const displayPeak of [NaN, 0, 9]) {
  await rejects(() => createRenderer(canvas, { displayPeak }), /displayPeak/);
}
const renderer = await createRenderer(canvas, options);
let single, smooth;
const context = canvas.getContext('webgpu');
const destroy = GPUBuffer.prototype.destroy;
let retired = 0;
GPUBuffer.prototype.destroy = function () {
  if (this.label === 'tile') retired++;
  destroy.call(this);
};
try {
  renderer.load(scene);
  check(renderer.tileMemory().liveBytes === 6 * 28 + 2 * 48, 'Tile stores one floor and two poses');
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
    const copy = new OffscreenCanvas(canvas.width, canvas.height).getContext('2d');
    copy.drawImage(canvas, 0, 0);
    const { data } = copy.getImageData(0, 0, canvas.width, canvas.height);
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
  const autumn = { seasons: { spring: 0, summer: 0, autumn: 1, winter: 0 } };
  await finish('foliage');
  check(weather(autumn) !== weather(), 'Deciduous foliage changes in autumn');
  await finish('evergreen');
  check(weather(autumn) === weather(), 'Conifers keep their needles in autumn');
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
  smooth = canvas.toDataURL();
  check(smooth !== single, 'Four samples change edge coverage');
  const liveBytes = replacement.tileMemory().liveBytes;
  await rejects(() => replacement.setSamples(2), /1 or 4 samples/);
  check(replacement.samples === 4, 'Invalid samples preserve active quality');
  replacement.setSamples(1);
  canvas.width = 0;
  check(!replacement.draw(frame), 'Suspend with multisampling');
  check(replacement.samples === 4, 'Suspend defers quality changes');
  canvas.width = 640;
  check(replacement.draw(frame) && replacement.samples === 1 && canvas.toDataURL() === single,
    'Resume with single sampling without reloading tiles');
  let finish;
  const edit = replacement.replaceTiles([scene.tiles[0].id],
    () => new Promise(resolve => { finish = resolve; }));
  replacement.setSamples(4);
  canvas.width = 803;
  dynamic.dynamics.environment.rain = 1;
  check(replacement.draw(dynamic), 'Resize and draw precipitation with multisampling');
  finish(scene.tiles[0]);
  await edit;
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

const capped = await createRenderer(canvas, { ...options, tileBudgetBytes: 8 });
const capDevice = context.getConfiguration().device;
try {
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
} finally {
  capped.dispose();
}
await capDevice.lost;

let waits = 0;
let charged = 0;
const tails = [];
const stopSlice = new AbortController();
const sliced = await createRenderer(canvas, {
  ...options,
  onUploadEnd: ms => tails.push(ms),
  scheduleUpload: async (spent, signal) => {
    check(spent >= 0, 'Nonnegative CPU time');
    charged += spent;
    if (++waits === 5 && signal === stopSlice.signal) stopSlice.abort();
  },
});
const slicedDevice = context.getConfiguration().device;
try {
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
} finally {
  sliced.dispose();
}
await slicedDevice.lost;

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
  const copy = document.createElement('canvas');
  copy.width = canvas.width;
  copy.height = canvas.height;
  const ctx = copy.getContext('2d');
  ctx.drawImage(canvas, 0, 0);
  const { data } = ctx.getImageData(0, 0, copy.width, copy.height);
  const middle = 4 * (copy.height / 2 * copy.width + copy.width / 2);
  check(data[middle + 2] > data[2] + 8, 'The plane and sky must both be visible');
  for (let channel = 0; channel < 3; channel++) {
    const low = Math.min(data[channel], data[middle + channel]);
    for (let i = channel; i < data.length; i += 4)
      if (data[i] < low - 4) throw new Error('Dark halo at the multisampled silhouette');
  }
}

for (const samples of [1, 4]) {
  const lit = await createRenderer(canvas, { ...options, samples, indirectLight: true });
  const { device } = context.getConfiguration();
  device.pushErrorScope('validation');
  try {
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
    check(lit.displayPeak === 1, 'Return to SDR');
    if (samples === 4) checkSilhouette(lit);
    check(!await device.popErrorScope(), 'Indirect light passes validation');
  } finally {
    lit.dispose();
  }
  await device.lost;
}
check(losses.length === 1 && !context.getConfiguration(), 'Intentional disposal');
console.log('Renderer lifecycle OK');
