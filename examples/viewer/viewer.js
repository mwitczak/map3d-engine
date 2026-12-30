import { SEASONS, WEATHER, attachOrbit, clamp, orbitFrom, orbitPose } from '@map3d/kit';
import { createFilm } from './film.js';
import { sceneControls, sceneLine } from './scenes.js';
import { climate, viewer } from './ui.js';

const canvas = document.querySelector('canvas'), status = document.querySelector('output'), veil = document.querySelector('#veil');
let demo, world, film, ui, line, ready;
const url = new URL(location.href), query = url.searchParams;
document.body.classList.toggle('timed', query.get('timings') === '1' && query.get('stats') !== '1');

const say = async text => { status.textContent = text; await new Promise(done => setTimeout(done, 20)); };

const minPitch = 0.004, maxPitch = 1.5;

function take() {
  if (!film.free) {
    film.free = orbitFrom(demo.frameAt(world, film.time, 1.6, film.choice).frame.camera);
    show();
  }
  return film.free;
}

function show(chosen) {
  ui.playing(film.playing, 'Film');
  line?.(film.position);
  if (!chosen) return;
  ui.set('season', chosen.season);
  ui.set('weather', chosen.weather);
  ui.hour(chosen.hour);
}

const mean = {};
function report(renderer, interval) {
  const times = renderer.timings();
  for (const [part, ms] of Object.entries({ interval, ...times })) mean[part] = 0.97 * (mean[part] ?? ms) + 0.03 * ms;
  status.textContent = `${canvas.width} × ${canvas.height} · ` + (times ? '' : 'no GPU timings here · ')
    + Object.entries(mean).map(([part, ms]) => `${part} ${ms.toFixed(1)}`).join(' · ') + ' ms';
}

function picture({ interval, aspect }) {
  if (ready) film.advance(interval);
  const { free, time, choice } = film;
  const pose = free && orbitPose({ ...free, pitch: clamp(free.pitch, minPitch, maxPitch) });
  const { frame, chosen, fade, ready: done = true } = demo.frameAt(world, time, aspect, choice, pose);
  if (ready !== done) ui.busy(done ? '' : demo.waiting, { changing: !done });
  ready = done;
  veil.style.opacity = film.veil(fade, ready);
  show(chosen);
  if (!ready) return;
  if (query.get('agx') === '1') frame.dynamics.effects.agx = true;
  return frame;
}

function control(signal) {
  const { area } = demo;
  const detach = attachOrbit(canvas, {
    read: take, write: orbit => { film.free = orbit; }, turnSpeed: 0.005, panSpeed: 0.0012, wheelDelta: e => e.deltaY,
    limits: { minPitch, maxPitch, minDistance: 12, maxDistance: demo.reach,
      area: { minX: -area, maxX: area, minY: -area, maxY: area } },
  });
  document.querySelector('#reset').onclick = () => { film.free = undefined; show(); };
  document.querySelector('#film').onclick = () => { film.toggle(); show(); };
  document.querySelector('#hour').oninput = e => { film.choice.hour = e.target.valueAsNumber; };
  for (const key of ['season', 'weather']) document.getElementById(key).onchange = e => { take(); film.choice[key] = e.target.value; };
  if (demo.scenes?.length) line = sceneLine(demo.scenes, i => {
    film.select(i);
    if (query.has('tier') && ui.graphics.choice) query.set('tier', ui.graphics.choice);
    history.replaceState(history.state, '', url);
    show();
  }, signal);
  show();
  return detach;
}

/**
 * Scene and loop durations are in seconds. The viewer shows `waiting` until `ready`.
 * The loader can report errors after opening.
 */
export function run(options) {
  demo = options;
  film = createFilm(demo, query);
  const hasScenes = demo.scenes?.length;
  ui = viewer(demo.title, {
    dock: '<button id="film"></button>' + (hasScenes ? sceneControls : '') + climate(SEASONS, WEATHER),
    keys: hasScenes ? { arrowleft: 'previous-scene', arrowright: 'next-scene' } : {},
    filename: () => demo.title + '.png',
    help: 'Drag to orbit. Scroll or pinch to zoom. R resets the view. Space pauses or returns to the film.' +
      (hasScenes ? ' Choose a scene on the line or use the left and right arrow keys.' : '') +
      (demo.help ? ' ' + demo.help : ''),
  });
  const rendererOptions = demo.tier ? {} : { samples: 4, shadowSize: 4096, indirectLight: false };
  if (query.has('samples')) rendererOptions.samples = Number(query.get('samples'));
  if (query.has('shadow')) rendererOptions.shadowSize = Number(query.get('shadow'));
  if (query.has('light')) rendererOptions.indirectLight = query.get('light') === '1';
  const timings = document.body.classList.contains('timed');
  return ui.run({
    desktop: { tier: demo.tier, rendererOptions },
    look: demo.look, pixelRatio: Number(query.get('ratio') ?? 1.5),
    rendererOptions: { ...(demo.vertexLimit && { vertexLimit: demo.vertexLimit }), timings },
    loading: () => !!world?.pending,
    sceneKey: () => [Math.floor(film.position), film.choice.season, film.choice.weather].join('/'),
    async setup({ renderer, signal, fail, compact }) {
      ready = undefined;
      const next = await demo.open(renderer, say, fail, { time: film.time, choice: film.choice, signal, compact, phone: ui.graphics.phone });
      signal.throwIfAborted();
      const weather = demo.scenes?.some(scene => scene.season === 'winter' || WEATHER[scene.weather]?.wet > 0 || scene.weather === 'snow');
      if (demo.cityLights || weather) {
        await say('Preparing lighting and weather…');
        signal.throwIfAborted();
        renderer.preparePipelines({ cityLights: demo.cityLights, weather });
      }
      world = next;
      const detach = control(signal);
      return () => {
        detach();
        world = line = undefined;
        document.querySelector('#film-line')?.replaceChildren();
        document.querySelector('#scene-card')?.replaceChildren();
      };
    },
    frame: picture,
    onDraw(info, frame) {
      if (!ready) return;
      if (timings && !document.body.classList.contains('starting')) report(info.renderer, info.interval);
      return ui.presented(info, frame, world.pending);
    },
    onError(error) { veil.style.opacity = '1'; ui.fail(error); },
  });
}
