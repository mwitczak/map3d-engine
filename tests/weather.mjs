import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import * as kit from '../kit/index.js';
import { createFilm } from '../examples/viewer/film.js';
import { trees } from '../examples/lake-island/trees.mjs';
import { localImports } from '../scripts/local-imports.mjs';

localImports('kit');

const DEG = Math.PI / 180;
const CITY_LAT = 52.4158 * DEG;

test('ephemerisDays and sunPosition compute UTC solar angles across dates and latitudes', () => {
  assert.equal(kit.ephemerisDays('2000-01-01T12:00:00Z'), 0);
  const summerNoon = kit.sunPosition({ latitude: CITY_LAT, longitude: 16.906 * DEG, time: '2026-06-21T10:52:00Z' });
  const winterNoon = kit.sunPosition({ latitude: CITY_LAT, longitude: 16.906 * DEG, time: '2026-12-21T10:52:00Z' });
  assert.ok(summerNoon.elevation > 60 * DEG && winterNoon.elevation < 16 * DEG);
  assert.ok(Math.abs(summerNoon.azimuth - Math.PI) < 0.08, `summer noon azimuth near south: ${summerNoon.azimuth}`);
  const midnight = kit.sunPosition({ latitude: CITY_LAT, longitude: 0, time: '2026-03-21T00:00:00Z' });
  assert.ok(midnight.elevation < -0.5);
  assert.throws(() => kit.ephemerisDays('not-a-date'), /Invalid ephemeris time/);
});

test('moonAt supports both opposite-sun shorthand and astronomical ephemeris', () => {
  const simple = kit.moonAt({ azimuth: 0.4, elevation: -0.3 });
  assert.ok(Math.abs(simple.azimuth - (0.4 + Math.PI)) < 1e-9);
  assert.ok(simple.elevation >= 0.12 && simple.elevation <= 0.24 && simple.strength === 0.28);

  const dayMoon = kit.moonAt({ latitude: 52 * DEG, longitude: 17 * DEG, time: '2026-06-21T12:00:00Z' });
  assert.equal(dayMoon.strength, 0, 'moonlight is suppressed during daylight');

  const fullNight = kit.moonAt({ latitude: 52 * DEG, longitude: 0, time: '2026-12-24T00:00:00Z' });
  assert.ok(fullNight.elevation > 0.2, 'full moon stands high on winter midnight');
  assert.ok(fullNight.illumination > 0.95 && fullNight.strength > 0.4);
  assert.ok(fullNight.age >= 0 && fullNight.age <= 1);
});

test('twilight classifies solar phases smoothly', () => {
  assert.equal(kit.twilight(-0.3).phase, 'night');
  assert.equal(kit.twilight(-0.05).phase, 'blue');
  assert.equal(kit.twilight(0.1).phase, 'golden');
  assert.equal(kit.twilight(0.5).phase, 'day');
  assert.equal(kit.twilight(-0.3).daylight, 0);
  assert.equal(kit.twilight(0.5).night, 0);
  assert.ok(kit.twilight(-0.05).daylight > 0 && kit.twilight(-0.05).daylight < 1);
});

test('SEASONS, WEATHER, lifted and conditions cover all seasonal/weather combinations', () => {
  assert.ok(kit.lifted('winter', 12, CITY_LAT).elevation > kit.sunAt({ latitude: CITY_LAT, tilt: kit.SEASONS.winter.tilt, hour: 12 }).elevation);
  for (const season of Object.keys(kit.SEASONS)) {
    for (const weather of Object.keys(kit.WEATHER)) {
      const c = kit.conditions({ season, hour: 12, weather }, { latitude: CITY_LAT, mist: { height: 10, fog: 0.4, haze: 0.2 }, clear: 1.5 });
      assert.ok(Number.isFinite(c.exposure) && Number.isFinite(c.warmth) && Number.isFinite(c.glow));
      assert.ok(c.environment.daylight >= 0 && c.environment.daylight <= 1);
      assert.equal(c.environment.atmosphere.snowCover, weather === 'snow' ? 1 : season === 'winter' ? 0.85 : 0);
      if (weather === 'fog') {
        assert.deepEqual(c.environment.heightFog, { base: 0, scale: 10, haze: 0.2 });
        assert.equal(c.environment.atmosphere.fog, 0.4);
      }
    }
  }
});

test('keyframes, sceneAt and frame build valid engine frames in both now and environment modes', () => {
  const fields = ['a', 'b'];
  const table = [[0, 0, 10], [10, 100, 20], [20, 0, 10]];
  assert.deepEqual(kit.keyframes(table, fields, 0), { a: 0, b: 10 });
  assert.deepEqual(kit.keyframes(table, fields, 10), { a: 100, b: 20 });
  assert.deepEqual(kit.keyframes(table, fields, 25), kit.keyframes(table, fields, 5));

  const scenes = [{ season: 'summer', hour: 10, weather: 'clear' }, { season: 'winter', hour: 21, weather: 'snow' }];
  const s = kit.sceneAt(scenes, 12, 18, { season: 'autumn' });
  assert.equal(s.chosen.season, 'autumn');
  assert.equal(s.chosen.weather, 'snow');
  assert.equal(kit.sceneAt(scenes, 12, 0.1, {}, true).fade, 1);

  const now = kit.conditions({ season: 'summer', hour: 14, weather: 'clear' }, { latitude: CITY_LAT });
  const f1 = kit.stageFrame({ time: 3, aspect: 16 / 9, eye: [0, -15, 7], target: [0, 20, 2], near: 0.4, high: false, now, actors: [] });
  assert.equal(f1.camera.near, 0.4);
  assert.equal(f1.dynamics.effects.shadowRange, 300);

  const fHigh = kit.stageFrame({ time: 3, aspect: 1, eye: [0, -400, 300], target: [0, 0, 0], near: 0.5, high: true, now, actors: [] });
  assert.equal(fHigh.camera.near, 8);
  assert.ok(fHigh.dynamics.effects.shadowRange >= 200 && fHigh.dynamics.effects.fovY === undefined);
  assert.ok(fHigh.camera.fovY > f1.camera.fovY, 'narrower aspect widens vertical FOV');
});

test('Lake island canopy blur and peak search stop at the edge of each row', () => {
  const heights = new Float32Array(9 * 6);
  const top = { columns: 9, rows: 6, half: [4, 2.5], get: k => heights[k] };
  for (const [x, y, edge, across] of [[1, 3, 8, 2], [7, 2, 0, 3]]) {
    heights.fill(0);
    heights[y * 9 + x] = 12;
    heights[across * 9 + edge] = 36;
    for (const radius of [1, 2])
      assert.deepEqual(trees(top, () => 0, 1, () => radius), [[x - 4, y - 2.5, 12]]);
  }
});

test('Lake island film and Living island cycle build valid frames', async t => {
  const lakeData = JSON.parse(readFileSync(new URL('../examples/lake-island/lake-island.json', import.meta.url), 'utf8'));
  const { createLandscape } = await import('../examples/lake-island/landscape.js');
  const { pack } = await import('../examples/lake-island/pack.js');
  const { SCENES: lakeScenes, LENGTH: lakeLength, frameAt: lakeFrameAt, turnAt, TURN_SECONDS } = await import('../examples/lake-island/film.js');
  const land = createLandscape(lakeData);
  await t.test('one depth grid follows the island and distant shores, with sheltered shallows', () => {
    const { origin, columnStep, columns, rows, depth, exposure } = land.seaFloor;
    assert.equal(land.seaFloor.bounded, true, 'the lake ends at the survey edge');
    assert.deepEqual([origin, columnStep, columns, rows], [[-3000, -3000], [5, 0], 1201, 1201]);
    assert.equal(depth.length, columns * rows);
    assert.equal(exposure.length, depth.length);
    assert.ok(depth.every(d => d >= -7 && d <= 7) && exposure.every(e => e >= 0 && e <= 1));
    const index = (x, y) => (x - origin[0]) / 5 + columns * (y - origin[1]) / 5;
    assert.equal(depth[index(0, 0)], -7);
    assert.ok(depth[index(-720, -500)] < 0, 'southwest islet');
    for (const [x, y] of [[245, 0], [265, 0], [320, 0], [880, 240]]) {
      const i = index(x, y);
      assert.ok(depth[i] > 0 && Math.abs(depth[i] + land.ground(x, y)) <= 0.0051);
    }
    assert.equal(exposure[index(245, 0)], 0);
    assert.ok(exposure[index(265, 0)] > 0 && exposure[index(265, 0)] < 1);
    assert.equal(exposure[index(320, 0)], 1);
  });
  await t.test('ground finishes, piers and reeds meet the lake without a second water surface', () => {
    assert.deepEqual([pack.finishes.marsh, pack.finishes.meadow, pack.finishes.grass], ['wetland', 'meadow', 'grass']);
    assert.ok(!Object.values(pack.finishes).some(f => f === 'water' || f === 'sea'));
    assert.ok(land.tiles.every(tile => tile.meshes.every(m => !m.material.startsWith('water'))));
    const decks = land.tiles.flatMap(tile => tile.meshes.filter(m => m.material === 'plank'));
    assert.ok(decks.length && decks.every(m => m.vertices.every(p => p[2] > 0.14)));
    const piles = land.tiles.flatMap(tile => tile.instances.filter(p => p.model === 'pile'));
    assert.ok(piles.length && piles.every(p => Math.abs(p.at[2]) < pack.models.pile.parts[0].size[2] / 2));
    assert.ok(land.tiles.some(tile => tile.instances.some(p => p.model === 'reeds' && p.at[2] < 0)));
  });
  for (let i = 0; i < lakeScenes.length; i++) {
    const out = lakeFrameAt(land, i * lakeLength + 4, 16 / 9);
    assert.equal(out.frame.seconds, i * lakeLength + 4);
    assert.ok(out.frame.camera.eye.every(Number.isFinite));
    assert.ok(out.frame.dynamics.environment.sunElevation !== undefined);
    assert.equal(out.frame.dynamics.effects.sunVeil, undefined);
    const { environment, effects, tilts } = out.frame.dynamics;
    const { open, sheltered, level } = effects.ocean;
    const wind = environment.atmosphere.wind;
    assert.deepEqual([level, effects.mirror, effects.surfaceDetail], [0, 0, true]);
    assert.deepEqual([open.peakPeriod, sheltered.peakPeriod], [1.25, 0.8]);
    assert.ok(Math.abs(Math.hypot(...open.windEN) - wind * 12) < 1e-12);
    assert.ok(open.windEN[0] > 0 && Math.abs(open.windEN[1] - open.windEN[0] * 0.3) < 1e-12);
    assert.ok(Math.abs(open.significantHeight - 0.14 * wind ** 2) < 1e-12);
    assert.ok(sheltered.significantHeight < 0.05);
    if (out.chosen.weather === 'clear') assert.ok(open.significantHeight < 0.003);
    const floating = out.frame.actors.filter(a => ['yacht', 'kayak', 'swan'].includes(a.model));
    if (out.chosen.weather === 'storm') assert.equal(floating.length, 0);
    else assert.ok(floating.some(a => a.model === 'swan'));
    if (i === 0) assert.ok(floating.some(a => a.model === 'yacht') && floating.some(a => a.model === 'kayak'));
    if (out.chosen.season === 'winter') assert.ok(floating.every(a => a.model === 'swan'));
    for (const actor of floating) {
      const [x, y, z] = actor.at, pose = { ...actor, tilt: tilts[actor.id] };
      assert.ok(land.shore(x, y) < 0 && Math.abs(z - level) <= open.significantHeight / 4, actor.id);
      const parts = pack.models[actor.model].parts;
      const bottom = p => kit.attach(pose, [p.center[0], p.center[1], p.center[2] - p.size[2] / 2])[2];
      assert.ok(bottom(parts[0]) < level - open.significantHeight);
      if (actor.model !== 'swan') assert.ok(bottom(parts.find(p => p.material === 'person')) > level + open.significantHeight);
    }
  }
  await t.test('the wave clock survives a pause, a weather override and a still reload', () => {
    const demo = { scenes: lakeScenes, scene: lakeLength, loop: lakeScenes.length * lakeLength };
    const query = new URLSearchParams('scene=1&t=4.125');
    const film = createFilm(demo, query);
    const draw = player => lakeFrameAt(land, player.time, 16 / 9, player.choice).frame;
    const still = draw(film);
    assert.equal(still.seconds, lakeLength + 4.125);
    assert.ok(still.dynamics.effects.ocean.open.significantHeight < 0.001);
    film.advance(90);
    assert.deepEqual(draw(film), still);
    film.choice.weather = 'storm';
    const storm = draw(film);
    assert.equal(storm.seconds, still.seconds);
    assert.equal(storm.dynamics.effects.ocean.open.significantHeight, 0.14);
    assert.deepEqual(draw(createFilm(demo, query)), still);
    film.toggle();
    film.advance(50);
    const next = draw(film);
    assert.equal(next.seconds, still.seconds + 0.05);
    assert.deepEqual(next.dynamics.effects.ocean, still.dynamics.effects.ocean);
  });
  for (const height of [5, 20, 60]) {
    const time = TURN_SECONDS / 2;
    const { choice, free } = turnAt(height, time);
    const { frame, fade } = lakeFrameAt(land, time, 16 / 9, choice, free);
    const { sunAzimuth, sunElevation } = frame.dynamics.environment;
    const { eye, target, fovY } = frame.camera;
    const [x, y, z] = target.map((v, i) => v - eye[i]);
    assert.equal(fade, 1);
    assert.ok(Math.abs(sunElevation / DEG - height) < 1);
    assert.ok(Math.cos(Math.atan2(x, y) - sunAzimuth) > 0.99999);
    assert.ok(Math.abs(Math.atan2(z, Math.hypot(x, y)) - sunElevation) < fovY / 2);
    assert.deepEqual(turnAt(height, 0).free.eye, eye);
    assert.deepEqual(turnAt(height, TURN_SECONDS).free.eye, eye);
  }
  assert.notDeepEqual(turnAt(20, 12, true).free.eye, turnAt(20, 12).free.eye);

  const { createIsland } = await import('../examples/island/island.js');
  const { LOOP: iLoop, frameAt: iFrameAt } = await import('../examples/island/cycle.js');
  const island = createIsland(7);
  for (const t of [0, 18, 40, 65, 86, iLoop]) {
    const f = iFrameAt(island, t, 16 / 9);
    assert.ok(f.camera.eye.every(Number.isFinite) && f.actors.length > 0);
    assert.equal(f.dynamics.version, 1);
  }
  await t.test('the first gull keeps a positive wing scale at the bottom of its stroke', () => {
    const frame = iFrameAt(island, 7 * Math.PI / 18, 16 / 9);
    assert.ok(frame.actors.find(a => a.id === 'gull/0').scale[2] > 0);
  });
  await t.test('island boats and their wakes meet at the loop boundary', () => {
    const first = iFrameAt(island, 0, 16 / 9), last = iFrameAt(island, iLoop, 16 / 9);
    const boats = first.actors.filter(a => a.id.startsWith('boat/'));
    assert.equal(boats.length, 5);
    for (const { id } of boats) {
      for (const name of [id, id.replace('boat/', 'wake/')]) {
        const a = first.actors.find(actor => actor.id === name), b = last.actors.find(actor => actor.id === name);
        assert.ok(a.at.every((v, i) => Math.abs(v - b.at[i]) < 1e-8), name);
        assert.ok(Math.cos(a.yaw - b.yaw) > 1 - 1e-10, name);
      }
      assert.ok(first.dynamics.tilts[id].every((v, i) => Math.abs(v - last.dynamics.tilts[id][i]) < 1e-8), id);
    }
  });
  await t.test('invalid island zoom leaves the camera and cloud scales finite', () => {
    const { camera } = iFrameAt(island, 8, 16 / 9);
    assert.ok(camera.focus > 0);
    for (const view of [{ zoom: 0 }, { zoom: -1 }, { zoom: NaN }, { zoom: Infinity }, { turn: NaN, pitch: Infinity }]) {
      const frame = iFrameAt(island, 8, 16 / 9, view);
      assert.deepEqual(frame.camera, camera);
      assert.ok(frame.actors.every(a => a.scale.every(v => Number.isFinite(v) && v > 0)));
    }
    assert.equal(iFrameAt(island, 8, 16 / 9, { zoom: 2 }).camera.focus, 2 * camera.focus);
  });
});
