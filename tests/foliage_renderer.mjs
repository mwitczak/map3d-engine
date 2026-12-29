import { compileFoliage, createTileStreamer, packSource, packTile } from '@map3d/engine';
import * as trees from '@map3d/trees-pl';
import { cameraAt, ground, land, landTiles, plainTiles, plants, siteOf } from './scenes/meadow.js';
import { check, makeCanvas, pixelReader, withRenderer } from './scenes/browser.js';
async function refused(work, reason) {
  try { await work; } catch (error) { check(reason.test(String(error)), `Expected ${reason} and got ${error}`); return; }
  throw new Error('Nothing refused ' + reason);
}
const bytesAt = async url => { const reply = await fetch(url); check(reply.ok, 'Fetch ' + url); return reply.arrayBuffer(); };
const jsonAt = async url => (await fetch(url)).json();

const canvas = makeCanvas(640, 360), pixels = pixelReader(canvas);
const differs = (a, b, least = 0) => { let count = 0; for (let i = 0; i < a.length; i += 4) if (Math.max(Math.abs(a[i] - b[i]), Math.abs(a[i + 1] - b[i + 1]), Math.abs(a[i + 2] - b[i + 2])) > least) count++; return count; };

const outback = await jsonAt('./outback/medium.json'), station = (await jsonAt('./outback/presets.json')).station;
const sets = {
  'trees-pl': { source: trees.source(), manifest: trees.manifest('lakeMargin'), open: role => bytesAt(trees.assetUrl(role)) },
  outback: { source: outback.source, manifest: { ...outback.manifest, preset: 'station', rules: station.rules, rulesHash: station.rulesHash }, open: async role => new Uint8Array(await bytesAt(`./outback/assets/medium-${role.toLowerCase()}.bin`)) },
};
const [ownPack, plainPack] = await Promise.all([land, plants].map(pack => packSource(JSON.stringify(pack))));
const base = landTiles({ middle: [0, 60], reach: 320, blades: false });
const sceneOf = (packs, tiles = []) => ({ format: 1, generator: 1, seed: 3, packs, materials: {}, models: {}, tiles: [...base, ...tiles] });
const summer = { spring: 0, summer: 1, autumn: 0, winter: 0 }, winter = { spring: 0, summer: 0, autumn: 0, winter: 1 };
const frameOf = (view, env = {}, effects = {}, camera = {}, car = [-60, -59]) => ({
  tick: 0, seconds: 3, camera: { ...cameraAt(view), ...camera }, actors: !car ? [] : [{ id: 'car', model: 'car', at: [...car, ground(...car) + 0.07], yaw: -1.5, scale: [1, 1, 1], tint: [1, 1, 1] }],
  dynamics: {
    version: 1, signals: {}, effects: { sky: 1, srgbInput: true, relief: 0.8, crownShading: 0.9, shadowRange: 180, nearShadowRange: 40, groundContact: 0.7, ...effects },
    environment: { sunAzimuth: 2.4, sunElevation: 0.6, night: 0, daylight: 1, rain: 0, snow: 0, wetness: 0, seasons: summer, atmosphere: { fog: 0.08, wind: 0.3, snowCover: 0, sunScale: 1 }, ...env },
  },
});
const corners = [[-256, -256], [0, -256], [-256, 0], [0, 0], [-512, 256], [-256, 256]];
const reference = new Map();

for (const [name, { source, manifest, open }] of Object.entries(sets)) for (const samples of name === 'outback' ? [1] : [1, 4]) {
  const label = `${name} at ${samples}x: `, ok = (value, what) => check(value, label + what);
  await withRenderer(canvas, { samples }, async renderer => {
    const show = (...args) => {
      ok(renderer.draw(frameOf(...args)), 'Draw ' + args[0]);
      return pixels();
    };
    const steady = (...args) => { const a = show(...args); ok(differs(a, show(...args)) === 0, `The view ${args[0]} is the same twice`); return a; };
    const packs = [ownPack, plainPack, source], old = plainTiles({ middle: [0, 60] });
    renderer.load(sceneOf(packs, old));
    ok(renderer.foliageStats() === null, 'A plain scene has no counters');
    const before = ['drive', 'zenith'].map(view => show(view));
    await renderer.loadWithFoliage(sceneOf(packs, old), manifest, open);
    ['drive', 'zenith'].forEach((view, i) => ok(differs(before[i], show(view)) === 0, `The view ${view} stays the same without plants`));

    await refused(renderer.loadWithFoliage(sceneOf(packs), manifest, async role => { const bytes = new Uint8Array(await open(role)).slice(); if (role === 'C') bytes[99] ^= 1; return bytes; }), /asset C: incorrect hash/);
    await refused(renderer.loadWithFoliage(sceneOf([ownPack, plainPack]), manifest, open), /lacks the pack/);
    await refused(renderer.loadWithFoliage(sceneOf(packs), { ...manifest, requires: ['foliageV9'] }, open), /unsupported capability foliageV9/);
    const late = renderer.loadWithFoliage(sceneOf(packs), manifest, open);
    renderer.load(sceneOf(packs, old));
    await refused(late, /Another scene came first/);
    ok(differs(before[0], show('drive')) === 0, 'A refused scene leaves the current one');
    await refused(renderer.addTile({ id: 'x', base: { id: 'x', meshes: [], instances: [] }, foliageV1: (await compileFoliage({ ...siteOf([0, 0]), id: 'x' }, manifest)).bytes }), /without a foliage manifest/);

    await renderer.loadWithFoliage(sceneOf(packs), manifest, open);
    const bare = ['drive', 'edge', 'zenith'].map(view => show(view)), empty = renderer.tileMemory().liveBytes;
    const tiles = await Promise.all(corners.map(async at => {
      const site = siteOf(at), { bytes, count } = await compileFoliage(site, manifest, 3);
      return { tile: { id: site.id, base: { id: site.id, meshes: [], instances: [] }, foliageV1: bytes }, count };
    }));
    await Promise.all(tiles.map(({ tile }) => renderer.addTile(tile)));
    const all = tiles.reduce((n, t) => n + t.count, 0), full = steady('drive');
    ok(renderer.foliageStats().plants === all, 'Every plant arrived');
    ok(renderer.tileMemory().liveBytes >= empty + 32 * all, 'Plants count towards the memory of tiles');
    ok(differs(bare[0], full) > 8000, 'Plants stand along the road');
    ok(renderer.foliageStats().visible.full > 0, 'Near plants show all their detail');
    const wood = steady('edge');
    ok(differs(bare[1], wood) > 8000, 'The wood shows from its edge');
    const seen = renderer.foliageStats();
    ok(seen.visible.pictures > 100, `Far plants are pictures: ${JSON.stringify(seen)}`);
    ok(seen.draws <= 60 && seen.textureBytes < 48 * 2 ** 20, `Draw calls and textures stay few: ${seen.draws}, ${seen.textureBytes}`);
    ok(differs(bare[2], steady('zenith')) > 8000, 'The wood shows from above');
    if (name === 'trees-pl') {
      steady('drive', {}, {}, { eye: [-330, -420, 160], target: [-330, 40, 0] });
      ok(renderer.foliageStats().visible.canopies > 0, 'From afar one surface stands for the inner trees');
    }
    ok(differs(wood, show('edge', { seasons: winter }), 6) > 3000, 'Leaves fall');
    const mean = pixels => { let sum = 0; for (let i = 0; i < pixels.length; i += 4) sum += pixels[i + 1]; return sum / pixels.length * 4; };
    const lit = [2.4, 2.4 + Math.PI].map(sunAzimuth => show('edge', { sunAzimuth }));
    ok(differs(...lit, 6) > 5000 && Math.abs(mean(lit[0]) - mean(lit[1])) < 40, 'The sun shines from both sides');
    for (const [what, args] of Object.entries({
      fog: [{ atmosphere: { fog: 0.6, wind: 0.3, snowCover: 0, sunScale: 1 } }], snow: [{ atmosphere: { fog: 0.08, wind: 0.3, snowCover: 1, sunScale: 1 }, snow: 1 }],
      rain: [{ rain: 1, wetness: 1 }, { reflections: 0.7, mirror: ground(-96, -60) - 0.1, wetMirror: ground(-60, -59) }],
      cutaway: [{}, {}, { cutaway: { center: [-66, -78, ground(-66, -78) + 0.5], radius: 4 } }], night: [{ night: 1, daylight: 0 }],
    })) ok(differs(full, show('drive', ...args)) > 500, `Plants take part in ${what}`);
    ok(renderer.foliageStats().draws > 0, 'Plants stay at night');

    const old1 = old.find(tile => tile.instances.length > 20), packed = { id: old1.id, packed: packTile(old1) };
    await renderer.addTile(packed);
    const carAt = at => differs(show('hedge', {}, {}, {}, at), show('hedge', {}, {}, {}, null), 6);
    const [front, behind] = [[-2, -56], [2, -44]].map(carAt);
    renderer.removeTile(packed.id);
    tiles.forEach(({ tile }) => renderer.removeTile(tile.id));
    const clear = carAt([2, -44]), alone = carAt([-2, -56]);
    if (name === 'trees-pl') reference.set(samples, { full, wood, clear, alone, tiles, packed });
    await Promise.all(tiles.map(({ tile }) => renderer.addTile(tile)));
    ok(behind < clear * 0.75 && front > alone * 0.9, `The hedge hides a car behind it, not one before it: ${behind} of ${clear}, ${front} of ${alone}`);
    ok(differs(full, show('drive')) === 0, 'The land is as before');

    const [first] = tiles;
    await renderer.replaceTile(first.tile);
    ok(renderer.foliageStats().plants === all, 'The counters belong to the last picture');
    ok(differs(full, show('drive')) === 0 && renderer.foliageStats().plants === all, 'The same tile shows the same plants');
    const stop = new AbortController(), cancelled = renderer.replaceTile(first.tile, { signal: stop.signal });
    stop.abort();
    await refused(cancelled, /cancelled/);
    await refused(renderer.replaceTile({ ...first.tile, foliageV1: tiles[1].tile.foliageV1 }), /belong to another tile/);
    ok(differs(full, show('drive')) === 0, 'A cancelled edit changes nothing');
    for (let i = 0; i < 12; i++) { renderer.removeTile(first.tile.id); await renderer.addTile(first.tile); }
    show('drive');
    ok(renderer.foliageStats().recordBytes <= 32 * 2 ** Math.ceil(Math.log2(Math.max(4096, 2 * all))), 'Records use the places of those that left');
    for (const { tile } of tiles) renderer.removeTile(tile.id);
    ok(differs(bare[0], show('drive')) === 0, 'The land without plants is back');
    ok(renderer.foliageStats().plants === 0 && renderer.tileMemory().liveBytes === empty, 'Nothing stays behind');
  });
}

await withRenderer(canvas, { closeView: true }, async (renderer, device) => {
  const { source, manifest, open } = sets['trees-pl'];
  device.pushErrorScope('validation');
  await renderer.loadWithFoliage(sceneOf([ownPack, plainPack, source]), manifest, open);
  const { tiles, packed } = reference.get(1);
  await Promise.all(tiles.map(({ tile }) => renderer.addTile(tile)));
  for (const samples of [1, 4]) {
    const { full, wood, clear, alone } = reference.get(samples);
    const label = ` with closeView at ${samples}×`;
    renderer.setSamples(samples);
    const image = (view, car) => {
      check(renderer.draw(frameOf(view, {}, {}, {}, car)) && renderer.samples === samples, 'Draw ' + view + label);
      return pixels();
    };
    check(differs(full, image('drive'), 6) < 1500, 'Near plants changed' + label);
    check(differs(wood, image('edge'), 6) < 1500, 'Distant plants changed' + label);
    await renderer.addTile(packed);
    const empty = image('hedge', null);
    const front = differs(empty, image('hedge', [-2, -56]), 6);
    const behind = differs(empty, image('hedge', [2, -44]), 6);
    check(behind < clear * 0.75 && front > alone * 0.9, 'Incorrect hedge occlusion' + label);
    renderer.removeTile(packed.id);
  }
  const error = await device.popErrorScope();
  check(!error, error?.message);
});

{
  const { source, manifest, open } = sets['trees-pl'];
  const streamer = createTileStreamer({
    canvas, scene: sceneOf([ownPack, source]), foliage: { manifest, open }, tileSize: 256, radius: 1, tileId: (x, y) => `grove/${x * 256},${y * 256}`,
    buildTile: async ({ id, coords: [x, y] }) => ({ id, base: { id, meshes: [], instances: [] }, foliageV1: (await compileFoliage(siteOf([x * 256, y * 256]), manifest, 3)).bytes }),
  });
  await streamer.open();
  streamer.update([10, 10]);
  await streamer.waitForIdle();
  check(streamer.stats().resident === 9 && streamer.stats().residentBytes > 9 * 64, 'All tiles around the focus arrived');
  check(streamer.draw(frameOf('drive')), 'Draw the streamed plants');
  const near = streamer.renderer.foliageStats().plants;
  check(near > 100, 'The streamed plants are there');
  streamer.update([-700, 700]);
  await streamer.waitForIdle();
  streamer.draw(frameOf('drive'));
  check(streamer.stats().evictions > 0 && streamer.renderer.foliageStats().plants !== near, 'Plants leave with their tiles');
  const { renderer } = streamer;
  const { device } = canvas.getContext('webgpu').getConfiguration();
  streamer.dispose();
  await device.lost;
  check(renderer !== undefined, 'The streamer had a renderer');
}
