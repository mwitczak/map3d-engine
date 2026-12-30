import { SEASONS, WEATHER, attachOrbit, orbitFrom, orbitPose } from '@map3d/kit';
import { climate, viewer } from '../viewer/ui.js';
import { prepare, openDistrict, selectBuilding } from '../buildings/prepare.js';
import { cameras, place } from './valley.js';

export function drive(title, stops, start, preset, query) {
  const canvas = document.querySelector('canvas'), label = document.querySelector('#building');
  const view = document.querySelector('#view');
  let selected, orbit, loaded, pending, presented, app, district, request, fail, spacing;
  let driving = false, time = Number(query.get('t') ?? 3);
  const choice = { season: query.get('season') ?? 'summer', hour: Number(query.get('hour') ?? 9.1),
    weather: query.get('weather') ?? 'clear' };
  const ui = viewer(title, {
    dock: '<button id="drive"></button>' + climate(SEASONS, WEATHER),
    help: 'Drag to orbit. Shift-drag to pan. Scroll or pinch to zoom. Select a building for details. Space starts or stops the drive. R resets.',
    filename: () => preset + '-' + selected + '.png',
  });

  function stop() {
    driving = false;
    ui.playing(false, 'Drive');
    label.textContent = '';
  }
  function visit(button) {
    stop();
    for (const item of stops) item.setAttribute('aria-pressed', String(item === button));
    selected = button.value;
    query.set('view', selected);
    if (query.has('tier') && ui.graphics.choice) query.set('tier', ui.graphics.choice);
    history.replaceState(null, '', '?' + query);
    ui.place(button.textContent);
    ui.busy('Opening the village…');
    orbit = orbitFrom(cameras[selected]);
    loaded = undefined;
    request();
  }
  function controls() {
    for (const button of stops) button.onclick = () => visit(button);
    document.querySelector('#reset').onclick = () => visit(stops.find(b => b.value === selected));
    document.querySelector('#drive').onclick = () => {
      if (driving) return stop();
      time = (Math.max(-260, Math.min(960, orbit.target[0])) - 18 + 32 + 416) / 9.8;
      driving = true;
      label.textContent = '';
      ui.playing(true);
      request();
    };
    for (const key of ['season', 'weather']) {
      ui.set(key, choice[key]);
      document.getElementById(key).onchange = e => { choice[key] = e.target.value; request(); };
    }
    ui.hour(choice.hour);
    document.querySelector('#hour').oninput = e => { choice.hour = e.target.valueAsNumber; ui.hour(choice.hour); request(); };
    visit(stops.find(b => b.value === selected) ?? start);
    return attachOrbit(canvas, {
      read: () => orbit, write: value => { stop(); orbit = value; request(); },
      limits: { minPitch: 0.035, minDistance: 4, maxDistance: 1800, area: { minX: -1300, maxX: 2020, minY: -120, maxY: 165 } },
    });
  }

  function picture({ interval, aspect }) {
    if (driving) {
      time += Math.min(0.1, interval / 1000);
      const x = time * 9.8 - 32 - 416;
      if (x > 1020) stop();
      else orbit = orbitFrom({ eye: [x - 11, -2.7, 5], target: [x + 25, 2.8, 1.8] });
    }
    const pose = orbitPose(orbit);
    if (selected === 'flight') pose.fovY = cameras.flight.fovY;
    const frame = app.frame({ camera: pose, time, choice, aspect });
    const { camera } = frame, { eye } = camera;
    const overview = eye[2] > 420;
    if (!pending && (!loaded || (loaded.orbit !== orbit && (overview || loaded.eye[2] > 420 ||
        Math.hypot(eye[0] - loaded.eye[0], eye[1] - loaded.eye[1]) >= spacing)))) {
      loaded = { orbit, eye };
      const current = district;
      pending = current.update({ focus: eye, ...(overview && { overview: { camera, aspect } }) })
        .then(() => { if (current === district) { pending = undefined; request(); } }, fail);
    }
    if (!pending || driving) return frame;
  }

  view.classList.toggle('wide', !ui.graphics.choice);
  return ui.run({
    desktop: { tier: 'medium', size: () => ({ width: 1920, height: 1080 }) },
    look: 'outdoor-v1', loading: () => !!pending,
    continuous: () => driving,
    async setup(page) {
      const { renderer, signal, compact } = page;
      ({ request, fail } = page);
      const tier = compact ? 'low' : 'medium';
      spacing = compact ? 16 : 8;
      const next = place(preset, tier);
      const architecture = await prepare(next.site(), next.pack, { preset, colorLimit: 16, tier });
      const opened = await openDistrict(renderer, architecture, next.tiles, {
        worker: !query.has('sync'), signal, compact, limits: compact ? { sceneCorners: 3_000_000 } : undefined,
      });
      signal.throwIfAborted();
      district = opened;
      app = next;
      selectBuilding(canvas, district, architecture.plans, () => presented?.camera, text => {
        stop();
        label.textContent = text;
      }, signal);
      const detach = controls();
      return () => {
        detach();
        pending = presented = district = app = loaded = undefined;
      };
    },
    frame: picture,
    onDraw(info, frame) {
      presented = frame;
      if (document.body.classList.contains('loading')) ui.busy('');
      document.body.dataset.drawn = selected;
      return ui.presented(info, frame, pending);
    },
    onError: ui.fail,
  });
}
