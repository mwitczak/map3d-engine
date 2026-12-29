import { loadScene, runPage } from '@map3d/engine';
import { attachOrbit } from '@map3d/kit';
import { viewer } from '../viewer/ui.js';
import { LOOP, frameAt } from './cycle.js';
import { createIsland } from './island.js';
import { pack } from './pack.js';

const canvas = document.querySelector('canvas');
const ui = viewer('Living island', {
  dock: `<button id="play"></button><label data-icon="time"><input type="range" id="time" min="0" max="${LOOP}" step="0.05" aria-label="Time in the loop"></label>
    <button id="fresh" data-icon="layers">New island</button>`,
  help: 'Drag to orbit. Scroll or pinch to zoom. R resets the view. Space pauses the loop.',
  filename: () => 'island-' + island.seed + '.png',
});
const slider = document.querySelector('#time');
const query = new URLSearchParams(location.search);
const FIRST = 7;

function parameter(name, fallback = 0) {
  const value = Number(query.get(name) ?? fallback);
  return Number.isFinite(value) ? value : fallback;
}

let island, lastSlider;
let running = !query.has('t');
let time = parameter('t', 8);
const zoom = parameter('zoom', 1);
const view = { turn: parameter('turn'), pitch: parameter('pitch'), zoom: zoom > 0 ? zoom : 1 };
ui.playing(running);

const seedInLink = () => (Number.parseInt(location.hash.slice(1), 10) || FIRST) >>> 0;

async function build({ renderer, signal, request }) {
  if (ui.capture) await ui.capture;
  const seed = seedInLink();
  ui.busy('Building the island…');
  await new Promise(done => setTimeout(done, 30));
  signal.throwIfAborted();
  const next = createIsland(seed);
  await loadScene(renderer, { seed, pack, tiles: next.tiles, signal });
  island = next;
  ui.busy('');
  request?.();
}

function control(page) {
  const detach = attachOrbit(canvas, {
    read: () => ({ target: [0, 0, 0], yaw: view.turn, pitch: view.pitch, distance: view.zoom }),
    write: ({ yaw, pitch, distance }) => { Object.assign(view, { turn: yaw, pitch, zoom: distance }); page.request(); },
    limits: { minPitch: -0.4, maxPitch: 1, minDistance: 0.3, maxDistance: 1.6 },
    pan: false, wheelDelta: e => e.deltaY,
  });
  document.querySelector('#reset').onclick = () => { Object.assign(view, { turn: 0, pitch: 0, zoom: 1 }); page.request(); };
  document.querySelector('#play').onclick = () => { running = !running; ui.playing(running); page.request(); };
  slider.oninput = () => { time = Number(slider.value) % LOOP; page.request(); };
  document.querySelector('#fresh').onclick = () => { location.hash = String(1 + Math.floor(Math.random() * 99999)); };
  let work = Promise.resolve();
  addEventListener('hashchange', () => { work = work.then(() => build(page)).catch(page.fail); }, { signal: page.signal });
  return detach;
}

runPage(canvas, {
  pixelRatio: Number(query.get('ratio') ?? 1.5),
  continuous: () => running,
  rendererOptions: { samples: Number(query.get('samples') ?? 4), indirectLight: query.get('light') !== '0' },
  async setup(page) {
    await build(page);
    return control(page);
  },
  frame({ interval, aspect }) {
    if (running) time = (time + Math.min(0.1, interval / 1000)) % LOOP;
    const snapped = Math.round(time * 20) / 20;
    if (snapped !== lastSlider) {
      lastSlider = snapped;
      slider.value = String(snapped);
    }
    return frameAt(island, time, aspect, view);
  },
  onDraw(info, frame) {
    document.body.dataset.drawn = String(island.seed);
    return ui.presented(info, frame);
  },
  onError: ui.fail,
});
