import assert from 'node:assert/strict';
import test from 'node:test';
import { sceneAt } from '../kit/stage.js';
import { createFilm, seasonalWorld } from '../examples/viewer/film.js';
import { consumeTiles } from '../examples/viewer/tiles.js';
import { localImports } from '../scripts/local-imports.mjs';

localImports('kit', 'engine');
const { qualityChoice, frameRates, openingScreen } = await import('../examples/viewer/quality.js');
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

test('queue health and screen presentation are distinct from completion throughput', () => {
  const rates = frameRates({ supported: true, submittedFps: 30, finishedFps: 30, lowFps: 12.5,
    behind: true, inFlight: 9, medianLatencyMs: 280 });
  assert.match(rates, /GPU BEHIND · 9 in flight/);
  assert.match(rates, /Finished 30.0 fps · 1% low 12.5 fps/);
  assert.match(rates, /Submitted 30.0 fps · Screen rate unknown/);
  assert.match(rates, /Median latency 280 ms/);
  assert.match(frameRates({ supported: false }), /GPU completions unavailable/);
});

test('a submitted picture stays behind the loading screen until the renderer releases it', () => {
  const classes = new Set(), body = {
    dataset: {}, classList: { add: name => classes.add(name), remove: name => classes.delete(name) },
  };
  const messages = [], busy = text => messages.push(text);
  const first = new AbortController(), screen = openingScreen(body, busy, first.signal);
  screen.drawn('lake');
  screen.drawn('lake');
  assert(classes.has('starting'));
  assert.equal(body.dataset.drawn, undefined);
  assert.equal(messages.length, 1);
  screen.reveal();
  assert(!classes.has('starting'));
  assert.equal(messages.at(-1), '');
  assert.equal(body.dataset.drawn, 'lake');
  screen.drawn('shore');
  assert.equal(body.dataset.drawn, 'shore');
  first.abort();
  const lost = new AbortController(), stale = openingScreen(body, busy, lost.signal);
  stale.drawn('lost');
  lost.abort();
  stale.reveal();
  assert(!classes.has('starting'));
  assert.equal(body.dataset.drawn, 'shore');
  const immediate = openingScreen(body, busy, new AbortController().signal);
  immediate.reveal();
  immediate.drawn('city');
  assert.equal(body.dataset.drawn, 'city');
  assert.equal(messages.length, 3);
});

test('the film clock includes all elapsed time when the queue drains', () => {
  const film = player(lakeIsland, new URLSearchParams());
  film.advance(350);
  assert.equal(film.time, 0.35);
});

test('phone forests keep full stems up close and use seasonal cards on the horizon', async () => {
  for (const { pack, phonePack } of [await import('../examples/lake-island/pack.js'), await import('../examples/village/pack.js')]) {
    const before = structuredClone(pack.models);
    const { models, materials } = phonePack();
    assert.deepEqual(pack.models, before);
    for (const [id, model] of Object.entries(models)) {
      if (model.distant) {
        const next = models[model.distant.model];
        assert(next && (!next.distant || next.distant.from > model.distant.from), id);
      }
      if (id.startsWith('grove')) assert.equal(model.parts.length, 6);
      if (!/^(beech|oak|alder|birch|linden|maple|willow|fruit|spruce|pine)\d$/.test(id)) continue;
      const solid = p => p.shape !== 'card';
      assert.deepEqual(model.parts.filter(solid), before[id].parts.filter(solid));
      const levels = [model];
      while (levels.at(-1).distant) {
        assert(levels.length < 4, id);
        levels.push(models[levels.at(-1).distant.model]);
      }
      assert.equal(levels.length, 4);
      const far = levels.at(-1).parts;
      assert.equal(far.length, id.startsWith('spruce') ? 5 : 3);
      assert(far.some(p => p.tilt > 0) && far.some(p => p.tilt < 0));
      assert(far.every(p => p.shape === 'card' && p.material === id.slice(0, -1) && materials[p.material]
        && p.center.every(Number.isFinite) && p.size.every(n => n > 0 && Number.isFinite(n))), id);
    }
    assert.equal(models.shrub1Far.parts.length, 3);
  }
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
