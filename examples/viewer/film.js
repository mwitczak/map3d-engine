// Scene indices start at zero. Still offsets are in seconds and can span scenes.
export function createFilm({ scenes = [], scene, loop }, query) {
  const choice = {};
  for (const key of ['season', 'weather']) if (query.has(key)) choice[key] = query.get(key);
  if (query.has('hour')) choice.hour = Number(query.get('hour'));
  let time = Number(query.get('t') ?? 0);
  if (!Number.isFinite(time)) time = 0;
  if (query.has('scene')) {
    const start = time + Number(query.get('scene')) * scene;
    if (Number.isFinite(start)) time = start;
  }
  let running = !query.has('t');

  function reset() {
    film.free = undefined;
    for (const key of ['season', 'weather', 'hour']) {
      delete choice[key];
      query.delete(key);
    }
  }

  const film = {
    choice, free: undefined,
    get time() { return time; },
    get position() { return ((time % loop + loop) % loop) / scene; },
    get playing() { return running && !film.free && !Object.keys(choice).length; },
    toggle() {
      if (film.free || Object.keys(choice).length) {
        reset();
        running = true;
      } else running = !running;
    },
    select(index) {
      if (!scenes.length) return;
      reset();
      const i = (index % scenes.length + scenes.length) % scenes.length;
      time = i * scene;
      query.set('scene', i);
      if (running) query.delete('t');
      else query.set('t', 0);
    },
    advance(interval) {
      if (running) time = (time + Math.min(0.1, interval / 1000)) % loop;
    },
    veil(fade, ready) { return ready ? (running ? 1 - fade : 0) : 1; },
  };
  return film;
}

// A later request replaces the destination while the current upload finishes.
export function seasonalWorld(load, fail) {
  let requested;
  const world = {
    show(season) {
      requested = season;
      if (!world.pending && season !== world.season) world.pending = change().catch(fail);
      return world.pending;
    },
  };
  async function change() {
    try {
      while (requested !== world.season) {
        await new Promise(done => setTimeout(done, 50));
        if (requested === world.season) break;
        const next = requested;
        world.season = undefined;
        await load(next);
        world.season = next;
      }
    } finally {
      world.pending = undefined;
    }
  }
  return world;
}
