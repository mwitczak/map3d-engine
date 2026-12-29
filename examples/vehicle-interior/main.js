import { runPage } from '@map3d/engine';
import { clamp } from '@map3d/kit';
import { viewer } from '../viewer/ui.js';
import { duration, frameAt, moments, scene } from './scene.js';
import { makeRepairs } from './repairs.js';

const query = new URLSearchParams(location.search);
let view = Object.hasOwn(moments, query.get('view')) ? query.get('view') : 'ride';
const start = Number.parseFloat(query.get('t'));
let seconds = Number.isFinite(start) ? clamp(start, 0, duration) : moments[view].time;
let running = view === 'ride' && !query.has('t');

const ui = viewer('Vehicle interior', {
  dock: `<button id="play"></button>
    <label data-icon="time"><input id="time" type="range" min="0" max="${duration}" step="0.001" aria-label="Ride time in seconds"><span id="clock"></span></label>
    <select id="view" aria-label="Moment" data-icon="forward">${Object.entries(moments)
      .map(([id, { label }]) => `<option value="${id}">${label}</option>`).join('')}</select>
    <select id="layers" aria-label="Compare" data-icon="layers">
      <option value="all">All</option><option value="street">No cabin</option><option value="cabin">No post</option>
      <option value="open">No panes</option><option value="bright">Full sky fill</option>
      <option value="base">Base finishes</option>
    </select>`,
  help: 'Choose a moment or drag the time slider to pause. In Road and wall repairs, choose Base finishes to hide both patches. Space plays or pauses. R restarts the ride.',
  filename: () => 'vehicle-' + view + '-' + seconds.toFixed(3) + '.png',
});
const slider = document.querySelector('#time'), clock = document.querySelector('#clock');
const menu = document.querySelector('#view'), layers = document.querySelector('#layers');
const baseFinish = document.querySelector('#layers-menu button[value="base"]');
ui.set('view', view);
ui.playing(running);

runPage(document.querySelector('canvas'), {
  tier: 'medium',
  rendererOptions: { closeView: true },
  continuous: () => running,
  async setup({ renderer, request, signal }) {
    let pages, revision = 0;
    async function load() {
      const current = ++revision;
      const repairs = view === 'repairs' ? await (pages ??= makeRepairs()) : undefined;
      if (signal.aborted || current !== revision) return;
      baseFinish.hidden = !repairs;
      if (!repairs && layers.value === 'base') ui.set('layers', 'all');
      const world = scene(view, { panes: layers.value !== 'open', shade: layers.value !== 'bright', repairs: repairs?.source });
      renderer.load(world, { atlas: layers.value === 'base' ? false : repairs?.atlas });
      if (layers.value === 'cabin') renderer.removeTile('post');
      request();
    }
    function link() {
      if (running) query.delete('t');
      else query.set('t', seconds.toFixed(3));
      query.set('view', view);
      history.replaceState(null, '', '?' + query);
    }
    function play(active) {
      running = active;
      ui.playing(running);
      request();
    }
    function choose() {
      view = menu.value;
      seconds = moments[view].time;
      load().catch(ui.fail);
      play(view === 'ride');
      link();
    }
    menu.onchange = choose;
    layers.onchange = () => load().catch(ui.fail);
    slider.oninput = () => { seconds = Number(slider.value); play(false); };
    slider.onchange = link;
    document.querySelector('#play').onclick = () => { play(!running); link(); };
    document.querySelector('#reset').onclick = () => { ui.set('view', 'ride'); ui.set('layers', 'all'); choose(); };
    await load();
    ui.busy('');
  },
  frame({ interval, requested }) {
    if (running && !requested) seconds = (seconds + Math.min(interval / 1000, 0.1)) % duration;
    slider.value = seconds;
    clock.textContent = seconds.toFixed(3) + ' s';
    return frameAt(seconds, view, { cabin: layers.value !== 'street', autoExposure: running });
  },
  onDraw: ui.presented,
  onError: ui.fail,
});
