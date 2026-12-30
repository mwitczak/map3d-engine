import assert from 'node:assert/strict';
import test from 'node:test';
import { sceneAt } from '../kit/stage.js';
import { createFilm, seasonalWorld } from '../examples/viewer/film.js';
import { consumeTiles } from '../examples/viewer/tiles.js';
import { localImports } from '../scripts/local-imports.mjs';

localImports('kit', 'engine');
const { qualityChoice, frameRates } = await import('../examples/viewer/quality.js');
const city = await import('../examples/city/film.js');
const lakeIsland = await import('../examples/lake-island/film.js');
const village = await import('../examples/village/film.js');
const player = ({ SCENES: scenes, LENGTH: scene, LOOP: loop }, query = new URLSearchParams()) =>
  createFilm({ scenes, scene, loop }, query);

test('viewer presets respect valid URL overrides, saved choices and desktop defaults', () => {
  assert.equal(qualityChoice(null, null, false), undefined);
  assert.equal(qualityChoice(null, null, true), 'auto');
  assert.equal(qualityChoice('low', 'high', false), 'low');
  assert.equal(qualityChoice('auto', 'medium', true), 'auto');
  assert.equal(qualityChoice('unknown', 'high', true), 'high');
  assert.equal(qualityChoice('ultra', 'bad', false), undefined);
});

test('local readout uses mean frame time and the slowest one percent of draws', () => {
  assert.match(frameRates([]), /Waiting/);
  assert.equal(frameRates([...Array(99).fill(20), 100]), '48.1 fps mean · 10.0 fps 1% low');
});

test('a single-use tile list releases each batch before building the next one', () => {
  const tiles = Array.from({ length: 10 }, (_, id) => ({ id }));
  const batches = consumeTiles(tiles);
  assert.deepEqual(batches.next().value.map(t => t.id), [0, 1, 2, 3]);
  assert(tiles.slice(0, 4).every(t => t === undefined));
  assert.equal(tiles[4].id, 4);
  assert.deepEqual([...batches].map(group => group.length), [4, 2]);
  assert.equal(tiles.length, 0);
});

test('named scenes follow the film clock, including still offsets and the loop boundary', () => {
  for (const [demo, count] of [[city, 9], [lakeIsland, 11], [village, 9]]) {
    const { SCENES, LENGTH, LOOP } = demo;
    assert.equal(SCENES.length, count);
    assert.equal(new Set(SCENES.map(s => s.name)).size, count);
    for (const shot of SCENES) assert(shot.name.trim());
    for (const t of [-1, 0, 0.125, LENGTH - 0.25, LENGTH, LOOP + 3.5]) {
      const query = new URLSearchParams({ scene: 1, t });
      const film = player(demo, query);
      film.advance(90);
      assert.equal(film.time, LENGTH + t);
      const { scene, u } = sceneAt(SCENES, LENGTH, LENGTH + t);
      assert.equal(SCENES[Math.floor(film.position)], scene);
      assert.equal(film.position % 1, u);
    }
  }
});

test('malformed scene links keep a usable position and any valid time or scene', () => {
  for (const [link, time] of [
    ['t=bad', 0], ['scene=bad', 0], ['scene=3&t=bad', 3 * village.LENGTH],
    ['scene=bad&t=2', 2], ['scene=1e308&t=2', 2], ['scene=2&t=Infinity', 2 * village.LENGTH],
  ]) {
    const query = new URLSearchParams(link);
    const film = player(village, query);
    assert.equal(film.time, time, link);
    assert.equal(film.playing, !query.has('t'), link);
    assert.equal(village.SCENES[Math.floor(film.position)], sceneAt(village.SCENES, village.LENGTH, time).scene, link);
  }
});

test('a scene restores the film camera and climate and reloads at the same paused shot', () => {
  const query = new URLSearchParams('t=28&season=winter&hour=3&weather=snow&buildings=urban&sync');
  const film = player(city, query);
  assert.deepEqual(film.choice, { season: 'winter', hour: 3, weather: 'snow' });
  film.free = { yaw: 2 };
  film.select(3);
  assert.equal(film.free, undefined);
  assert.deepEqual(film.choice, {});
  assert.deepEqual(sceneAt(city.SCENES, city.LENGTH, film.time, film.choice).chosen,
    { season: 'summer', hour: 15.8, weather: 'storm' });
  assert.deepEqual(Object.fromEntries(query), { t: '0', scene: '3', buildings: 'urban', sync: '' });
  const reload = player(city, new URLSearchParams(query));
  assert.equal(reload.time, 3 * city.LENGTH);
  assert.equal(reload.playing, false);
  reload.toggle();
  reload.select(1);
  assert(reload.playing);
});

test('pause exposes the exact frame during either fade and when selecting the start of a shot', () => {
  const { SCENES, LENGTH } = lakeIsland;
  for (const t of [0.1, LENGTH - 0.1]) {
    const film = player(lakeIsland, new URLSearchParams({ t }));
    const { fade } = sceneAt(SCENES, LENGTH, t);
    assert(fade > 0 && fade < 1);
    film.toggle();
    assert.equal(film.veil(fade, true), 1 - fade);
    film.toggle();
    assert.equal(film.veil(fade, true), 0);
    assert.equal(film.time, t);
    film.select(8);
    const start = sceneAt(SCENES, LENGTH, film.time);
    assert.equal(start.fade, 0);
    assert.equal(film.veil(start.fade, false), 1);
    assert.equal(film.veil(start.fade, true), 0);
    film.toggle();
    assert.equal(film.veil(start.fade, true), 1);
  }
});

test('stepping wraps in both directions and a playing link drops an old still offset', () => {
  const query = new URLSearchParams('t=2');
  const film = player(lakeIsland, query);
  film.toggle();
  film.select(Math.floor(film.position) - 1);
  assert.equal(film.position, 10);
  assert.equal(query.toString(), 'scene=10');
  film.select(Math.floor(film.position) + 1);
  assert.equal(film.position, 0);
  assert.equal(query.toString(), 'scene=0');
  assert(player(lakeIsland, query).playing);
  const turn = createFilm({ scenes: [], scene: lakeIsland.LENGTH, loop: lakeIsland.TURN_SECONDS }, new URLSearchParams('turn=20&t=12'));
  turn.select(1);
  assert.equal(turn.time, 12);
});

test('a failed season upload can be retried with the same choice', async () => {
  const failure = new Error('upload failed'), errors = [], loads = [];
  const world = seasonalWorld(async season => {
    loads.push(season);
    if (loads.length === 1) throw failure;
  }, error => errors.push(error));
  await world.show('winter');
  assert.deepEqual(errors, [failure]);
  assert.equal(world.pending, undefined);
  assert.equal(world.season, undefined);
  await world.show('winter');
  assert.deepEqual(loads, ['winter', 'winter']);
  assert.equal(world.season, 'winter');
  assert.equal(world.pending, undefined);
});

test('the last Village click wins during a field upload and intermediate seasons are skipped', async () => {
  const film = player(village, new URLSearchParams('t=0'));
  const started = Promise.withResolvers(), resume = Promise.withResolvers(), loads = [];
  const world = seasonalWorld(async season => {
    loads.push(season);
    started.resolve();
    await resume.promise;
  }, assert.fail);
  const visit = i => {
    film.select(i);
    return village.frameAt(world, film.time, 16 / 9, film.choice);
  };
  assert(!visit(0).ready);
  await started.promise;
  const pending = world.pending;
  for (const i of [3, 5, 0, 7, 8]) assert(!visit(i).ready);
  assert.equal(world.pending, pending);
  resume.resolve();
  await pending;
  assert.deepEqual(loads, ['spring', 'winter']);
  assert.equal(film.position, 8);
  assert(village.frameAt(world, film.time, 16 / 9, film.choice).ready);
});
