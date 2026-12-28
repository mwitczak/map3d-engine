import { runPage } from '@map3d/engine';
import { viewer } from '../viewer/ui.js';
import { views, profiles, frameAt } from './scene.js';
import { compare, link, lookAround, point, readView, scenes, solar } from './controls.js';
import { loadCoast } from './renderer.js';
import { seaState } from './sea.js';

const query = new URLSearchParams(location.search);
const state = readView(query);
const canvas = document.querySelector('canvas');
const el = id => document.getElementById(id);
const status = s => { el('status').textContent = s; };
const ui = viewer('Sea', {
  dock: `<button id="play"></button>
    <label data-icon="height"><input id="height" type="range" min="0" max="300" step="1" aria-label="Altitude in metres"><span id="altitude"></span></label>
    <label data-icon="time"><input id="hour" type="range" min="0" max="24" step="0.05" aria-label="Local solar time"><span id="solar"></span></label>
    <label data-icon="wind"><input id="bft" type="range" min="0" max="12" step="1" aria-label="Beaufort wind force"><span id="force"></span></label>`,
  keys: { n: 'nadir', c: 'reset', b: 'compare' },
  help: 'Drag to aim. Scroll or pinch to zoom. B changes shores, N looks down, C resets. Space pauses the waves.',
  filename: () => 'sea-' + state.view + '.png',
});
let redraw, withMoorings, then, next;

function picture({ now, aspect, requested }) {
  if (!requested && now + 1 < next) return;
  if (state.running && then !== undefined) state.time = (state.time + Math.min(0.1, (now - then) / 1000)) % 86400;
  then = now;
  const interval = 1000 / state.rate;
  next = !next || requested || next + interval < now ? now + interval : next + interval;
  return withMoorings(frameAt(state, aspect));
}

const windNames = ['Calm', 'Light air', 'Light breeze', 'Gentle breeze', 'Moderate breeze', 'Fresh breeze',
  'Strong breeze', 'Near gale', 'Gale', 'Strong gale', 'Storm', 'Violent storm', 'Hurricane force'];

function update() {
  ui.place(views[state.view].label);
  el('view').value = state.view;
  el('altitude').textContent = state.height + ' m';
  el('solar').textContent = solar(state.hour);
  el('force').textContent = state.bft + ' Bft';
  el('force').title = windNames[state.bft];
  for (const key of ['height', 'hour', 'bft', 'quality', 'rate', 'sky']) el(key).value = state[key];
  el('hour').setAttribute('aria-valuetext', solar(state.hour));
  el('bft').setAttribute('aria-valuetext', state.bft + ', ' + windNames[state.bft]);
  el('needle').style.transform = 'rotate(' + -state.heading + 'deg)';
  el('nadir').setAttribute('aria-pressed', String(state.tilt === 90));
  el('look').textContent = Math.round(state.heading) % 360 + '° bearing · ' + Math.round(-state.tilt) +
    '° pitch · ' + +state.fov.toFixed(1) + '° FOV';
  const { open, sheltered } = seaState(state.bft);
  el('wind').textContent = windNames[state.bft] + ' · ' + Math.hypot(...open.windEN).toFixed(1) + ' m/s at sea';
  el('waves').textContent = 'Hs · Baltic ' + open.significantHeight.toFixed(2) + ' m · Bay ' + sheltered.significantHeight.toFixed(2) + ' m';
  ui.playing(state.running);
  el('play').setAttribute('aria-label', state.running ? 'Pause waves' : 'Play waves');
  redraw();
}

function controls(signal) {
  for (const [name, group] of [['Viewpoints', views], ['Scenes with weather', scenes]]) {
    const options = document.createElement('optgroup');
    options.label = name;
    for (const [id, { label }] of Object.entries(group)) options.append(new Option(label, id));
    el('view').append(options);
  }
  el('play').onclick = () => { state.running = !state.running; then = undefined; update(); };
  el('view').onchange = e => {
    point(state, e.target.value);
    then = undefined;
    el('destinations').close();
    update();
    canvas.focus();
  };
  el('compare').onclick = () => { compare(state); update(); };
  el('reset').onclick = () => { point(state, state.view); update(); };
  el('nadir').onclick = () => {
    state.tilt = state.tilt === 90 ? (state.view === 'top' ? 23 : views[state.view].tilt) : 90;
    update();
  };
  for (const key of ['height', 'hour', 'bft', 'rate']) {
    el(key).oninput = e => { state[key] = Number(e.target.value); update(); };
  }
  el('sky').onchange = e => { state.sky = e.target.value; update(); };
  for (const row of document.querySelectorAll('.shortcuts')) {
    row.onclick = e => {
      if (e.target.tagName !== 'BUTTON') return;
      state[row.dataset.key] = Number(e.target.value);
      update();
    };
  }
  el('quality').onchange = e => {
    state.quality = e.target.value;
    const url = new URL(link(state, true), location.href);
    if (state.running) url.searchParams.set('play', '1');
    location.search = url.search;
  };
  el('copy').onclick = async () => {
    const url = new URL(link(state, true), location.href);
    try {
      await navigator.clipboard.writeText(url.href);
      el('copy').textContent = 'Link copied';
      setTimeout(() => { el('copy').textContent = 'Copy still link'; }, 1800);
    } catch {
      window.prompt('Copy a link to this frame', url.href);
    }
  };

  signal.addEventListener('abort', lookAround(canvas, state, update), { once: true });
  document.addEventListener('visibilitychange', () => { then = undefined; }, { signal });
  update();
}

const { samples, shadowSize, pixels } = profiles[state.quality];
runPage(canvas, {
  maxPixels: pixels, continuous: () => state.running,
  rendererOptions: { samples, shadowSize, vertexLimit: 12000000 },
  async setup({ renderer, signal, request }) {
    redraw = request;
    controls(signal);
    withMoorings = await loadCoast(renderer, status, signal);
    status('Lighting the sea…');
  },
  frame: picture,
  onDraw(info, frame) {
    if (!document.body.dataset.drawn) ui.busy('');
    document.body.dataset.drawn = state.view;
    return ui.presented(info, frame);
  },
  onError(error) {
    state.running = false;
    ui.fail(error);
    document.body.dataset.error = 'true';
  },
});
