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
let redraw, withMoorings;
if (ui.graphics.phone) {
  state.rate = 30;
  el('rate').disabled = true;
}

function picture({ interval, aspect, quality }) {
  if (state.running) state.time = (state.time + Math.min(0.1, interval / 1000)) % 86400;
  const tier = quality.tier;
  const preset = tier === 'low' ? 'compact' : tier === 'medium' ? 'balanced' : 'ultra';
  return withMoorings(frameAt(tier ? { ...state, quality: preset } : state, aspect));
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
  for (const key of ['height', 'hour', 'bft', 'rate', 'sky']) el(key).value = state[key];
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
  el('view').replaceChildren();
  for (const [name, group] of [['Viewpoints', views], ['Scenes with weather', scenes]]) {
    const options = document.createElement('optgroup');
    options.label = name;
    for (const [id, { label }] of Object.entries(group)) options.append(new Option(label, id));
    el('view').append(options);
  }
  el('play').onclick = () => { state.running = !state.running; update(); };
  el('view').onchange = e => {
    point(state, e.target.value);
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
  for (const key of ['height', 'hour', 'bft']) {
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
  el('rate').onchange = e => {
    state.rate = Number(e.target.value);
    page.setMaxFps(state.rate);
    update();
  };
  el('copy').onclick = async () => {
    const url = new URL(link(state, true), location.href);
    if (ui.graphics.choice) url.searchParams.set('tier', ui.graphics.choice);
    try {
      await navigator.clipboard.writeText(url.href);
      el('copy').textContent = 'Link copied';
      setTimeout(() => { el('copy').textContent = 'Copy still link'; }, 1800);
    } catch {
      window.prompt('Copy a link to this frame', url.href);
    }
  };

  signal.addEventListener('abort', lookAround(canvas, state, update), { once: true });
  update();
}

const { samples, shadowSize, pixels } = profiles[state.quality];
const page = ui.run({
  desktop: { maxPixels: pixels, rendererOptions: { samples, shadowSize } },
  maxFps: state.rate, continuous: () => state.running,
  rendererOptions: { vertexLimit: 12_000_000 },
  async setup({ renderer, signal, request, compact }) {
    redraw = request;
    controls(signal);
    const moorings = await loadCoast(renderer, status, signal, compact);
    signal.throwIfAborted();
    withMoorings = moorings;
    status('Lighting the sea…');
    return () => { withMoorings = undefined; };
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
