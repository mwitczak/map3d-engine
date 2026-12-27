import { views, profiles, frameAt } from './scene.js';
import { aim, compare, link, point, readView, scenes, solar, zoom } from './controls.js';
import { loadCoast } from './renderer.js';
import { seaState } from './sea.js';

const query = new URLSearchParams(location.search);
const state = readView(query);
const canvas = document.querySelector('canvas');
const el = id => document.getElementById(id);
const status = s => { el('status').textContent = s; };
document.body.classList.toggle('bare', query.has('bare'));
document.body.classList.toggle('still', query.has('bare') && !state.running);
let renderer, request, then, next;
let changed = true;

function fail(error) {
  changed = state.running = false;
  status(error?.message ?? String(error));
  document.body.dataset.error = 'true';
}

function resize() {
  const scale = Math.min(devicePixelRatio, Math.sqrt(profiles[state.quality].pixels / (innerWidth * innerHeight)));
  const width = Math.max(1, Math.round(innerWidth * scale));
  const height = Math.max(1, Math.round(innerHeight * scale));
  if (canvas.width !== width || canvas.height !== height) Object.assign(canvas, { width, height });
}

function redraw() {
  if (renderer && !document.hidden && !request && !document.body.dataset.error) {
    request = requestAnimationFrame(draw);
  }
}

function draw(now) {
  request = undefined;
  if (document.hidden) return;
  if (!changed && !state.running) return;
  if (!changed && now + 1 < next) return redraw();
  if (state.running && then !== undefined) state.time = (state.time + Math.min(0.1, (now - then) / 1000)) % 86400;
  then = now;
  const interval = 1000 / state.rate;
  next = !next || changed || next + interval < now ? now + interval : next + interval;
  changed = false;
  try {
    resize();
    const frame = frameAt(state, canvas.width / canvas.height);
    if (renderer.draw(frame)) {
      status('');
      document.body.dataset.drawn = state.view;
    } else {
      // A replacement swap chain can skip a frame, including a paused still.
      changed = true;
      redraw();
    }
  } catch (error) {
    return fail(error);
  }
  if (state.running) redraw();
}

const windNames = ['Calm', 'Light air', 'Light breeze', 'Gentle breeze', 'Moderate breeze', 'Fresh breeze',
  'Strong breeze', 'Near gale', 'Gale', 'Strong gale', 'Storm', 'Violent storm', 'Hurricane force'];

function update() {
  el('where').textContent = views[state.view].label;
  el('view').value = state.view;
  el('altitude').textContent = state.height + ' m';
  el('solar').textContent = solar(state.hour);
  el('force').textContent = state.bft;
  el('force').title = windNames[state.bft];
  for (const key of ['height', 'hour', 'bft', 'quality', 'rate', 'sky']) el(key).value = state[key];
  el('height').style.setProperty('--progress', state.height / 2 + '%');
  el('hour').setAttribute('aria-valuetext', solar(state.hour));
  el('bft').setAttribute('aria-valuetext', state.bft + ', ' + windNames[state.bft]);
  el('needle').style.transform = 'rotate(' + -state.heading + 'deg)';
  el('nadir').setAttribute('aria-pressed', String(state.tilt === 90));
  el('look').textContent = Math.round(state.heading) % 360 + '° bearing · ' + Math.round(-state.tilt) +
    '° pitch · ' + +state.fov.toFixed(1) + '° FOV';
  const { open, sheltered } = seaState(state.bft);
  el('wind').textContent = windNames[state.bft] + ' · ' + Math.hypot(...open.windEN).toFixed(1) + ' m/s at sea';
  el('waves').textContent = 'Hs · Baltic ' + open.significantHeight.toFixed(2) + ' m · Bay ' + sheltered.significantHeight.toFixed(2) + ' m';
  document.body.classList.toggle('paused', !state.running);
  el('play').setAttribute('aria-label', state.running ? 'Pause waves' : 'Play waves');
  changed = true;
  redraw();
}

function controls() {
  for (const [name, group] of [['Viewpoints', views], ['Scenes with weather', scenes]]) {
    const options = document.createElement('optgroup');
    options.label = name;
    for (const [id, { label }] of Object.entries(group)) options.append(new Option(label, id));
    el('view').append(options);
  }
  const options = show => {
    el('options').hidden = !show;
    el('more').setAttribute('aria-expanded', String(show));
  };
  const hide = () => {
    options(false);
    document.body.classList.remove('still');
    document.body.classList.toggle('bare');
    canvas.focus();
  };
  el('more').onclick = () => options(el('options').hidden);
  el('hide').onclick = el('restore').onclick = hide;
  el('play').onclick = () => { state.running = !state.running; then = undefined; update(); };
  el('view').onchange = e => {
    point(state, e.target.value);
    then = undefined;
    options(false);
    update();
    canvas.focus();
  };
  el('compare').onclick = () => { compare(state); update(); };
  el('reset').onclick = el('resetSmall').onclick = () => {
    point(state, state.view);
    options(false);
    update();
  };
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
    // Shadow targets and the multisample count are chosen at device creation.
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

  const pointers = new Map();
  let wake;
  const span = () => {
    const [a, b] = pointers.values();
    return Math.max(1, Math.hypot(a.x - b.x, a.y - b.y));
  };
  canvas.onpointerdown = e => {
    options(false);
    wake = !pointers.size && document.body.classList.contains('still') ? [e.clientX, e.clientY] : undefined;
    canvas.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  };
  canvas.onpointermove = e => {
    const point = pointers.get(e.pointerId);
    if (!point) return;
    if (wake && Math.hypot(e.clientX - wake[0], e.clientY - wake[1]) > 5) wake = undefined;
    const distance = pointers.size === 2 ? span() : 0;
    if (pointers.size === 1) aim(state, e.clientX - point.x, e.clientY - point.y, innerHeight);
    point.x = e.clientX;
    point.y = e.clientY;
    if (distance) zoom(state, distance / span());
    update();
  };
  canvas.onpointerup = () => {
    if (wake) hide();
    wake = undefined;
  };
  canvas.onlostpointercapture = e => pointers.delete(e.pointerId);
  canvas.onwheel = e => {
    e.preventDefault();
    zoom(state, Math.exp(e.deltaY * (e.deltaMode ? 0.045 : 0.0014)));
    update();
  };
  document.addEventListener('keydown', e => {
    if (e.altKey || e.ctrlKey || e.metaKey || e.repeat) return;
    if (e.key === 'Escape') {
      options(false);
      document.body.classList.remove('bare', 'still');
      canvas.focus();
      return;
    }
    const key = e.key.toLowerCase();
    if (key === ' ' && ['BUTTON', 'SELECT'].includes(e.target.tagName)) return;
    const action = { n: 'nadir', c: 'reset', b: 'compare', h: 'hide', ' ': 'play' }[key];
    if (action) {
      e.preventDefault();
      el(action).click();
    }
  });
  document.addEventListener('visibilitychange', () => { then = undefined; changed = true; redraw(); });
  addEventListener('resize', () => { changed = true; redraw(); });
  addEventListener('pagehide', e => { if (!e.persisted) renderer?.dispose(); });
  update();
}

try {
  if (!navigator.gpu) throw new Error('Jastarnia needs WebGPU. Open this page in a WebGPU browser on localhost or HTTPS.');
  controls();
  resize();
  renderer = await loadCoast(canvas, state.quality, status, fail);
  status('Lighting the sea…');
  redraw();
} catch (error) {
  fail(error);
}
