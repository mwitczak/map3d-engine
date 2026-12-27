import { createRenderer, limitFrame, tierCanvasSize, tierRendererOptions } from '@map3d/engine';
import { SEASONS, WEATHER } from '@map3d/kit';

const canvas = document.querySelector('canvas'), status = document.querySelector('output'), veil = document.querySelector('#veil');
const film = document.querySelector('#film'), hour = document.querySelector('input'), clock = document.querySelector('#clock');
const query = new URLSearchParams(location.search);
const choice = {};
let renderer, demo, world, free, last = 0;
let running = !query.has('t'), time = Number(query.get('t') ?? 0);
for (const name of ['season', 'weather']) if (query.has(name)) choice[name] = query.get(name);
if (query.has('hour')) choice.hour = Number(query.get('hour'));
document.body.classList.toggle('bare', query.has('bare'));
document.body.classList.toggle('timed', query.get('timings') === '1');

function resize() {
  const ratio = Math.min(devicePixelRatio, Number(query.get('ratio') ?? 1.5));
  const { width, height } = demo.tier ? tierCanvasSize(demo.tier, innerWidth, innerHeight, ratio) :
    { width: Math.round(innerWidth * ratio), height: Math.round(innerHeight * ratio) };
  if (canvas.width !== width || canvas.height !== height) Object.assign(canvas, { width, height });
}

const say = async text => { status.textContent = text; await new Promise(done => setTimeout(done, 20)); };

function orbit() {
  const pitch = Math.min(1.5, Math.max(0.004, free.pitch));
  return { target: [free.x, free.y, free.z], eye: [free.x + Math.cos(free.turn) * Math.cos(pitch) * free.reach,
    free.y + Math.sin(free.turn) * Math.cos(pitch) * free.reach, free.z + Math.sin(pitch) * free.reach] };
}

/** The viewer takes over from where the film camera is. */
function take() {
  if (free) return;
  const { eye, target } = demo.frameAt(world, time, 1.6, choice).frame.camera;
  const [x, y, z] = eye.map((v, i) => v - target[i]);
  free = { x: target[0], y: target[1], z: target[2], reach: Math.hypot(x, y, z), turn: Math.atan2(y, x), pitch: Math.atan2(z, Math.hypot(x, y)) };
  show();
}

function show(chosen) {
  film.setAttribute('aria-pressed', String(!free && running));
  if (!chosen) return;
  for (const b of document.querySelectorAll('[data-name]')) b.setAttribute('aria-pressed', String(chosen[b.dataset.name] === b.value));
  if (document.activeElement !== hour) hour.value = String(chosen.hour);
  clock.textContent = `${String(Math.floor(chosen.hour)).padStart(2, '0')}:${String(Math.floor(chosen.hour % 1 * 60)).padStart(2, '0')}`;
}

/** GPU time per part of the frame, averaged over about a second, with `?timings=1`. */
const mean = {};
function report(interval) {
  const times = renderer.timings();
  for (const [part, ms] of Object.entries({ interval, ...times })) mean[part] = 0.97 * (mean[part] ?? ms) + 0.03 * ms;
  status.textContent = `${canvas.width} × ${canvas.height} · ` + (times ? '' : 'no GPU timings here · ')
    + Object.entries(mean).map(([part, ms]) => `${part} ${ms.toFixed(1)}`).join(' · ') + ' ms';
}

function draw(now) {
  const interval = now - last, passed = Math.min(0.1, interval / 1000);
  last = now;
  if (!world) return;
  try { if (!document.hidden) picture(interval, passed); } catch (error) { fail(error); }
  requestAnimationFrame(draw);
}

let ready = false;
function picture(interval, passed) {
  // The film waits while a world is still changing.
  if (running && ready) time = (time + passed) % demo.loop;
  resize();
  const { frame, chosen, fade, ready: done = true } = demo.frameAt(world, time, canvas.width / canvas.height, choice, free && orbit());
  if (ready !== done) status.textContent = done ? '' : demo.waiting;
  ready = done;
  if (query.get('agx') === '1') frame.dynamics.effects.agx = true;
  veil.style.opacity = !ready ? '1' : running ? String(1 - fade) : '0';
  show(chosen);
  if (renderer.draw(demo.tier ? limitFrame(demo.tier, frame) : frame) && ready) document.body.dataset.drawn = 'yes';
  if (ready && query.get('timings') === '1') report(interval);
}

function fail(error) { world = undefined; veil.style.opacity = '1'; status.textContent = error?.message ?? String(error); }

function control() {
  const pointers = new Map();
  const spread = () => { const [a, b] = [...pointers.values()]; return Math.hypot(a.x - b.x, a.y - b.y); };
  const zoom = by => { take(); free.reach = Math.min(demo.reach, Math.max(12, free.reach * by)); };
  canvas.oncontextmenu = event => event.preventDefault();
  canvas.onpointerdown = event => { canvas.setPointerCapture(event.pointerId); pointers.set(event.pointerId, { x: event.clientX, y: event.clientY }); };
  canvas.onpointermove = event => {
    const from = pointers.get(event.pointerId);
    if (!from) return;
    take();
    const before = pointers.size === 2 ? spread() : 0, dx = event.clientX - from.x, dy = event.clientY - from.y;
    if (event.buttons === 2 || event.shiftKey || pointers.size === 2) {
      const k = free.reach * 0.0012 / Math.max(1, pointers.size), c = Math.cos(free.turn), s = Math.sin(free.turn);
      free.x = Math.min(demo.area, Math.max(-demo.area, free.x + (dx * s - dy * c) * k));
      free.y = Math.min(demo.area, Math.max(-demo.area, free.y - (dx * c + dy * s) * k));
    } else {
      free.turn -= dx * 0.005;
      free.pitch = Math.min(1.5, Math.max(0.004, free.pitch + dy * 0.004));
    }
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (before) zoom(before / spread());
  };
  canvas.onpointerup = canvas.onpointercancel = event => pointers.delete(event.pointerId);
  canvas.addEventListener('wheel', event => { event.preventDefault(); zoom(Math.exp(event.deltaY * 0.001)); }, { passive: false });
  film.onclick = () => {
    if (free || Object.keys(choice).length) { free = undefined; for (const k of Object.keys(choice)) delete choice[k]; running = true; }
    else running = !running;
    show();
  };
  hour.oninput = () => { choice.hour = Number(hour.value); };
  for (const b of document.querySelectorAll('[data-name]')) b.onclick = () => { take(); choice[b.dataset.name] = b.value; };
}

/**
 * Run an example with a film, seasons, hours and weather. `open` loads the world
 * and may report a later error. `waiting` is shown while a frame is not `ready`.
 * `frameAt` gives the engine frame for a time. `scene` is the length of one
 * scene and `loop` of the film, both in seconds.
 */
export async function run(options) {
  demo = options;
  if (query.has('scene')) time += Number(query.get('scene')) * demo.scene;
  try {
    if (!navigator.gpu) throw new Error('This demo needs WebGPU. Try a recent Chrome, Edge or Safari on a computer.');
    for (const [name, values] of [['season', SEASONS], ['weather', WEATHER]]) {
      for (const value of Object.keys(values)) {
        const button = Object.assign(document.createElement('button'), { type: 'button', value, textContent: value[0].toUpperCase() + value.slice(1) });
        button.dataset.name = name;
        document.querySelector('#' + name).append(button);
      }
    }
    resize();
    const defaults = demo.tier ? tierRendererOptions(demo.tier) : { samples: 4, shadowSize: 4096, indirectLight: false };
    renderer = await createRenderer(canvas, {
      ...defaults, samples: Number(query.get('samples') ?? defaults.samples),
      indirectLight: query.has('light') ? query.get('light') === '1' : defaults.indirectLight,
      shadowSize: Number(query.get('shadow') ?? defaults.shadowSize),
      vertexLimit: demo.vertexLimit, timings: query.get('timings') === '1', onDeviceLost: fail,
    });
    addEventListener('pagehide', event => { if (!event.persisted) renderer.dispose(); });
    world = await demo.open(renderer, say, fail, { time, choice });
    status.textContent = demo.waiting ?? '';
    control();
    requestAnimationFrame(draw);
  } catch (error) {
    fail(error);
  }
}
