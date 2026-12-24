import { createRenderer, packSource, packTile } from '@map3d/engine';
import { LOOP, frameAt } from './cycle.js';
import { createIsland } from './island.js';
import { pack } from './pack.js';

const canvas = document.querySelector('canvas');
const status = document.querySelector('output');
const [play, fresh] = document.querySelectorAll('button');
const slider = document.querySelector('input');
const query = new URLSearchParams(location.search);
const FIRST = 7;

let renderer, island, source;
let running = !query.has('t');
let time = Number(query.get('t') ?? 8);
let last = 0;
const view = { turn: Number(query.get('turn') ?? 0), pitch: Number(query.get('pitch') ?? 0), zoom: Number(query.get('zoom') ?? 1) };
document.body.classList.toggle('bare', query.has('bare'));

const seedInLink = () => (Number.parseInt(location.hash.slice(1), 10) || FIRST) >>> 0;

function resize() {
  const ratio = Math.min(devicePixelRatio, Number(query.get('ratio') ?? 1.5));
  const width = Math.round(innerWidth * ratio), height = Math.round(innerHeight * ratio);
  if (canvas.width !== width || canvas.height !== height) Object.assign(canvas, { width, height });
}

async function build(seed) {
  status.textContent = 'Building the island…';
  await new Promise(done => setTimeout(done, 30));
  const next = createIsland(seed);
  renderer.load({ format: 1, generator: 1, seed, packs: [source], materials: {}, models: {}, tiles: [] });
  for (const tile of next.tiles) await renderer.addTile({ id: tile.id, packed: packTile(tile) });
  island = next;
  status.textContent = '';
}

function draw(now) {
  const passed = Math.min(0.1, (now - last) / 1000);
  last = now;
  if (running) time = (time + passed) % LOOP;
  if (island && !document.hidden) {
    resize();
    slider.value = String(time);
    const shown = renderer.draw(frameAt(island, time, canvas.width / canvas.height, view));
    if (shown) document.body.dataset.drawn = String(island.seed);
  }
  requestAnimationFrame(draw);
}

function fail(error) {
  island = undefined;
  status.textContent = error?.message ?? String(error);
}

function control() {
  const pointers = new Map();
  const spread = () => {
    const [a, b] = [...pointers.values()];
    return Math.hypot(a.x - b.x, a.y - b.y);
  };
  canvas.onpointerdown = event => {
    canvas.setPointerCapture(event.pointerId);
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
  };
  canvas.onpointermove = event => {
    const from = pointers.get(event.pointerId);
    if (!from) return;
    const before = pointers.size === 2 ? spread() : 0;
    if (pointers.size === 1) {
      view.turn -= (event.clientX - from.x) * 0.006;
      view.pitch = Math.min(1, Math.max(-0.4, view.pitch + (event.clientY - from.y) * 0.004));
    }
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (before) zoom(before / spread());
  };
  canvas.onpointerup = canvas.onpointercancel = event => pointers.delete(event.pointerId);
  canvas.addEventListener('wheel', event => { event.preventDefault(); zoom(Math.exp(event.deltaY * 0.001)); }, { passive: false });
  const zoom = by => { view.zoom = Math.min(1.6, Math.max(0.3, view.zoom * by)); };
  play.onclick = () => { running = !running; play.textContent = running ? 'Pause' : 'Play'; };
  slider.oninput = () => { time = Number(slider.value) % LOOP; };
  fresh.onclick = () => { location.hash = String(1 + Math.floor(Math.random() * 99999)); };
  let work = Promise.resolve();
  addEventListener('hashchange', () => { work = work.then(() => build(seedInLink())).catch(fail); });
}

try {
  if (!navigator.gpu) throw new Error('This demo needs WebGPU. Try a recent Chrome, Edge or Safari.');
  resize();
  source = await packSource(JSON.stringify(pack));
  renderer = await createRenderer(canvas, {
    samples: Number(query.get('samples') ?? 4), indirectLight: query.get('light') !== '0', onDeviceLost: fail,
  });
  addEventListener('pagehide', event => { if (!event.persisted) renderer.dispose(); });
  if (!running) play.textContent = 'Play';
  await build(seedInLink());
  control();
  requestAnimationFrame(draw);
} catch (error) {
  fail(error);
}
