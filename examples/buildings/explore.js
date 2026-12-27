import { createRenderer, limitFrame, tierRendererOptions } from '@map3d/engine';
import { attachOrbit, orbitFrom, orbitPose } from '@map3d/kit';
import { prepare, openDistrict, selectBuilding } from './prepare.js';
import { cameras, place } from './place.js';

const query = new URLSearchParams(location.search);
const preset = query.get('region') === 'foothills' ? 'foothills' : 'lowlands';
const canvas = document.querySelector('canvas'), message = document.querySelector('output');
const drive = document.querySelector('#drive'), save = document.querySelector('#save');
const light = document.querySelector('#light'), region = document.querySelector('#region');
const stops = document.querySelectorAll('nav button');
const times = {
  day: { season: 'summer', hour: 9.1 }, fog: { season: 'autumn', hour: 11, weather: 'fog' },
  gold: { season: 'summer', hour: 17.5 }, night: { season: 'autumn', hour: 21.3 },
  snow: { season: 'winter', hour: 12, weather: 'snow' },
};
const go = () => drive.getAttribute('aria-pressed') === 'true';
let failed = false;

function fail(error) {
  failed = true;
  save.disabled = drive.disabled = true;
  message.textContent = error.message || String(error);
}

async function start() {
  const renderer = await createRenderer(canvas, { ...tierRendererOptions('medium'), onDeviceLost: fail });
  addEventListener('pagehide', event => { if (!event.persisted) renderer.dispose(); });
  const app = place(preset);
  const architecture = await prepare(app.site(), app.pack, { preset, colorLimit: 16 });
  const district = await openDistrict(renderer, architecture, app.tiles, { worker: !query.has('sync') });
  const aspect = canvas.width / canvas.height;
  let orbit, selected, camera, presented, queued, inFlight;
  let time = 3, previous;

  function draw(view) {
    if (failed) return;
    if (!renderer.draw(view)) throw new Error('Drawing buffer unavailable');
    presented = view;
    save.disabled = drive.disabled = false;
    canvas.dataset.ready = 'yes';
  }

  async function pump() {
    try {
      while (queued) {
        const view = queued;
        queued = undefined;
        const { eye } = view.camera;
        const overview = eye[2] > 420;
        const moved = !camera || Math.hypot(eye[0] - camera.eye[0], eye[1] - camera.eye[1]) >= 8;
        if (moved || overview || camera.eye[2] > 420) {
          await district.update({ focus: eye, ...(overview && { overview: { camera: view.camera, aspect } }) });
          camera = view.camera;
        }
        if (!queued) draw(view);
        if (!message.dataset.picked) message.textContent = '';
      }
    } catch (error) { fail(error); }
    finally { inFlight = false; }
  }

  function show() {
    if (failed) return;
    const pose = orbitPose(orbit);
    if (selected === 'flight') pose.fovY = cameras.flight.fovY;
    queued = limitFrame('medium', app.frame({ camera: pose, time, choice: times[light.value] }));
    if (!inFlight) { inFlight = true; pump(); }
    else if (go() && presented) draw(queued);
  }
  function stop() {
    drive.setAttribute('aria-pressed', 'false');
    drive.textContent = 'Drive';
    delete message.dataset.picked;
    if (presented && !failed) message.textContent = '';
  }
  function visit(name) {
    if (failed) return;
    stop();
    for (const button of stops) button.setAttribute('aria-pressed', String(name === button.value));
    selected = name;
    orbit = orbitFrom(cameras[name]);
    camera = undefined;
    save.disabled = true;
    show();
  }
  region.value = preset;
  region.onchange = () => {
    query.set('region', region.value);
    query.set('view', selected);
    location.search = query;
  };
  light.onchange = show;
  for (const button of stops) button.onclick = () => visit(button.value);
  visit(Object.hasOwn(cameras, query.get('view')) ? query.get('view') : 'farm');

  attachOrbit(canvas, {
    read: () => orbit,
    write: value => { stop(); orbit = value; show(); },
    limits: { minPitch: 0.035, minDistance: 4, maxDistance: 1800, area: { minX: -1300, maxX: 2020, minY: -120, maxY: 165 } },
  });
  selectBuilding(canvas, district, architecture.plans, () => presented?.camera, text => {
    stop();
    if (text) {
      message.dataset.picked = 'yes';
      message.textContent = text;
    }
  });

  function travel(stamp) {
    if (!go() || failed) return;
    time += Math.min(0.1, (stamp - previous) / 1000);
    previous = stamp;
    const x = time * 9.8 - 32 - 416;
    if (x > 1020) { stop(); return; }
    orbit = orbitFrom({ eye: [x - 11, -2.7, 5], target: [x + 25, 2.8, 1.8] });
    show();
    requestAnimationFrame(travel);
  }
  drive.onclick = () => {
    if (go()) return stop();
    // Two full traffic periods keep simulation time positive west of the farm.
    time = (Math.max(-260, Math.min(960, orbit.target[0])) - 18 + 32 + 416) / 9.8;
    previous = performance.now();
    drive.setAttribute('aria-pressed', 'true');
    drive.textContent = 'Pause';
    requestAnimationFrame(travel);
  };
  save.onclick = () => {
    stop();
    draw(presented);
    canvas.toBlob(blob => {
      if (!blob) return fail(new Error('Could not encode the frame'));
      const link = document.createElement('a');
      link.download = preset + '-' + selected + '.png';
      link.href = URL.createObjectURL(blob);
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 5000);
    });
  };
}

start().catch(fail);
