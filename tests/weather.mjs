import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import test from 'node:test';
import * as kit from '../kit/index.js';

const kitUrl = new URL('../kit/index.js', import.meta.url).href;
registerHooks({ resolve: (name, context, next) => (name === '@map3d/kit' ? { url: kitUrl, shortCircuit: true } : next(name, context)) });

const DEG = Math.PI / 180;
const POZNAN_LAT = 52.4158 * DEG;

test('ephemerisDays and sunPosition compute UTC solar angles across dates and latitudes', () => {
  assert.equal(kit.ephemerisDays('2000-01-01T12:00:00Z'), 0);
  const summerNoon = kit.sunPosition({ latitude: POZNAN_LAT, longitude: 16.906 * DEG, time: '2026-06-21T10:52:00Z' });
  const winterNoon = kit.sunPosition({ latitude: POZNAN_LAT, longitude: 16.906 * DEG, time: '2026-12-21T10:52:00Z' });
  assert.ok(summerNoon.elevation > 60 * DEG && winterNoon.elevation < 16 * DEG);
  assert.ok(Math.abs(summerNoon.azimuth - Math.PI) < 0.08, `summer noon azimuth near south: ${summerNoon.azimuth}`);
  const midnight = kit.sunPosition({ latitude: POZNAN_LAT, longitude: 0, time: '2026-03-21T00:00:00Z' });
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
  assert.ok(kit.lifted('winter', 12, POZNAN_LAT).elevation > kit.sunAt({ latitude: POZNAN_LAT, tilt: kit.SEASONS.winter.tilt, hour: 12 }).elevation);
  for (const season of Object.keys(kit.SEASONS)) {
    for (const weather of Object.keys(kit.WEATHER)) {
      const c = kit.conditions({ season, hour: 12, weather }, { latitude: POZNAN_LAT, mist: { height: 10, fog: 0.4, haze: 0.2 }, clear: 1.5 });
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

  const now = kit.conditions({ season: 'summer', hour: 14, weather: 'clear' }, { latitude: POZNAN_LAT });
  const f1 = kit.stageFrame({ time: 3, aspect: 16 / 9, eye: [0, -15, 7], target: [0, 20, 2], near: 0.4, high: false, now, actors: [] });
  assert.equal(f1.camera.near, 0.4);
  assert.equal(f1.dynamics.effects.shadowRange, 300);

  const fHigh = kit.stageFrame({ time: 3, aspect: 1, eye: [0, -400, 300], target: [0, 0, 0], near: 0.5, high: true, now, actors: [] });
  assert.equal(fHigh.camera.near, 8);
  assert.ok(fHigh.dynamics.effects.shadowRange >= 200 && fHigh.dynamics.effects.fovY === undefined);
  assert.ok(fHigh.camera.fovY > f1.camera.fovY, 'narrower aspect widens vertical FOV');
});

test('migrated bielawa film and island cycle build valid frames', async () => {
  const bielawaData = JSON.parse(readFileSync(new URL('../examples/bielawa/bielawa.json', import.meta.url), 'utf8'));
  const { createLandscape } = await import('../examples/bielawa/landscape.js');
  const { SCENES: bScenes, LENGTH: bLen, frameAt: bFrameAt, turnAt, TURN_SECONDS } = await import('../examples/bielawa/film.js');
  const land = createLandscape(bielawaData);
  for (let i = 0; i < bScenes.length; i++) {
    const out = bFrameAt(land, i * bLen + 4, 16 / 9);
    assert.ok(out.frame.camera.eye.every(Number.isFinite));
    assert.ok(out.frame.dynamics.environment.sunElevation !== undefined);
    assert.equal(out.frame.dynamics.effects.sunVeil, undefined);
  }
  for (const height of [5, 20, 60]) {
    const time = TURN_SECONDS / 2;
    const { choice, free } = turnAt(height, time);
    const { frame, fade } = bFrameAt(land, time, 16 / 9, choice, free);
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
});
