import { createRenderer, limitFrame, pickBuildingRay, tierCanvasSize, tierRendererOptions } from '@map3d/engine';
import { attachOrbit, clamp, limitOrbit, orbitPose, panOrbit, screenRay, worldToScreen } from '@map3d/kit';
import { createProjection } from '@map3d/osm';
import { frame } from '../viewer/frame.js';
import { conditions, SEASONS, WEATHER } from '../viewer/weather.js';
import { districtScene } from './scene.js';
import { limits, stream } from './stream.js';
import { height, presets, projectionAt } from './tiles.js';
import { geocoder } from './requests.js';
import { coordinates, openingView, pair, readView, viewHash } from './location.js';

const $ = selector => document.querySelector(selector);
const canvas = $('canvas'), places = $('#places'), query = $('#query');
const params = new URLSearchParams(location.search);
const findPlace = geocoder(params.get('geocoder'));
const orbitLimits = { minDistance: 12, maxDistance: 320, minPitch: 0.12, maxPitch: 1.53 };
const fovY = 0.62;
let renderer, map, orbit, projection, choice, camera, selected, request, searchMessage, hasTiles;
let pendingFrame, animation, statusTimer, urlTimer, noticeTimer, stopped;

function status() {
  if (stopped || !map) return;
  const { count, info, message, loading, oldest } = map.status();
  const note = searchMessage || message;
  if ($('#message').textContent !== (note || '')) $('#message').textContent = note || '';
  if ($('#status').textContent !== info) $('#status').textContent = info;
  const date = count ? 'Oldest source · ' + new Date(oldest).toLocaleString() : '';
  if ($('#status').title !== date) $('#status').title = date;
  hasTiles = count > 0;
  canvas.classList.toggle('empty', !hasTiles);
  canvas.classList.toggle('waiting', loading && !hasTiles);
  $('header').classList.toggle('busy', loading || !!request);
  $('header').classList.toggle('problem', !!note && !request);
  $('#refresh').disabled = loading || !navigator.onLine;
}

function fail(error) {
  if (stopped) return;
  stopped = true;
  request?.abort();
  clearInterval(statusTimer);
  clearTimeout(animation);
  map?.close();
  renderer?.dispose();
  $('header').className = 'panel problem';
  $('#status').textContent = 'Map unavailable';
  $('#message').textContent = error.message || String(error);
  for (const control of document.querySelectorAll('button, input, select')) control.disabled = true;
}

function resize() {
  const { width, height } = tierCanvasSize('medium', innerWidth, innerHeight, devicePixelRatio);
  if (canvas.width !== width || canvas.height !== height) Object.assign(canvas, { width, height });
}

function invalidate() {
  if (!pendingFrame && !stopped) pendingFrame = requestAnimationFrame(draw);
}

function draw(stamp) {
  pendingFrame = undefined;
  clearTimeout(animation);
  if (stopped || document.hidden || !hasTiles) return;
  try {
    resize();
    const latitude = projection.toLatLon(orbit.target).lat * Math.PI / 180;
    const now = conditions(choice, { latitude: Math.abs(latitude), clear: 1.6 });
    // Keep the selected season local. North and south exchange places below
    // the equator, while sunrise is still in the east.
    if (latitude < 0) {
      const reflect = angle => (3 * Math.PI - angle) % (2 * Math.PI);
      now.environment.sunAzimuth = now.sun.azimuth = reflect(now.sun.azimuth);
      now.environment.moon.azimuth = reflect(now.environment.moon.azimuth);
    }
    now.environment.puddles = 0.6 * now.environment.wetness;
    now.environment.iceCover = choice.season === 'winter' ? 0.35 : 0;
    const picture = frame({
      ...orbitPose(orbit), aspect: canvas.width / canvas.height, fovY, near: 0.3, far: 1800,
      blur: 2.4, now, time: stamp / 1000,
      effects: { shadowRange: 180, surfaceDetail: true, wallShelter: 0.65, wallBounce: 0.4,
        saturation: 1, focusBand: 0.2, vignette: 0.22, weatherShelter: 70 },
    });
    if (!renderer.draw(limitFrame('medium', picture))) return invalidate();
    camera = picture.camera;
    if (selected) {
      const p = worldToScreen(camera, canvas.getBoundingClientRect(), selected.point);
      $('#point').hidden = !p?.visible;
      if (p?.visible) Object.assign($('#point').style, { left: p.x + 'px', top: p.y + 'px' });
    }
    if (now.environment.rain || now.environment.snow) animation = setTimeout(invalidate, 33);
  } catch (error) { fail(error); }
}

function inspect(hit) {
  selected = hit;
  $('#building').hidden = $('#point').hidden = !hit;
  if (!hit) return;
  const { source, tags, parent, parentTags } = hit.building;
  const fields = { ...parentTags, ...tags };
  const address = [fields['addr:street'], fields['addr:housenumber']].filter(Boolean).join(' ');
  $('h2').textContent = fields.name || address || (fields['building:part'] ? 'Building part' : 'Building');
  $('#address').textContent = fields.name ? address : '';
  $('#feature').textContent = 'OSM ' + source;
  $('#feature').href = 'https://www.openstreetmap.org/' + source;
  $('#parent').hidden = !parent;
  if (parent) {
    $('#parent').textContent = 'Parent ' + parent;
    $('#parent').href = 'https://www.openstreetmap.org/' + parent;
  }
  const list = $('dl');
  list.replaceChildren();
  for (const key of ['building', 'building:part', 'building:use', 'building:levels', 'height', 'min_height',
    'roof:shape', 'roof:height', 'roof:material', 'building:material', 'start_date', 'historic', 'amenity', 'shop']) {
    if (!fields[key]) continue;
    const term = document.createElement('dt'), value = document.createElement('dd');
    term.textContent = key;
    value.textContent = fields[key];
    list.append(term, value);
  }
  invalidate();
}

function shareView() {
  clearTimeout(urlTimer);
  const hash = viewHash(projection.toLatLon(orbit.target), projection.origin, orbit, choice);
  if (location.hash !== hash) history.replaceState(null, '', hash);
}

function move(next, reset = false) {
  if (stopped) return;
  const previous = orbit;
  orbit = limitOrbit(next, orbitLimits);
  const [x, y] = orbit.target;
  const place = projection.toLatLon(orbit.target);
  if (Math.hypot(x, y) > 8000) return visit(place, orbit);
  $('#north svg').style.transform = 'rotate(' + (orbit.yaw + Math.PI / 2) + 'rad)';
  if (reset || previous.target[0] !== x || previous.target[1] !== y || previous.distance !== orbit.distance) {
    if (!reset && Math.hypot(x, y) > 1) {
      places.options[0].text = place.lat.toFixed(5) + ', ' + place.lon.toFixed(5);
      places.value = '';
    }
    map.move(orbit, reset ? projection : undefined);
  }
  clearTimeout(urlTimer);
  urlTimer = setTimeout(shareView, 150);
  invalidate();
}

function visit(place, view = openingView(place)) {
  request?.abort();
  request = searchMessage = undefined;
  inspect();
  // Use the precision of the shared link for the grid and for its cache keys.
  const centre = coordinates(pair(place));
  projection = projectionAt(view.origin ? coordinates(pair(view.origin)) : centre, createProjection);
  let [x, y] = projection.toMeters(centre);
  if (Math.hypot(x, y) > 8000) {
    projection = projectionAt(centre, createProjection);
    x = y = 0;
  }
  const preset = presets.findIndex(p => pair(p) === pair(place));
  places.options[0].text = place.name || place.lat.toFixed(5) + ', ' + place.lon.toFixed(5);
  places.value = preset >= 0 ? String(preset) : '';
  query.value = '';
  move({ ...view, target: [x, y, height(x, y) + 3] }, true);
  shareView();
}

function lighting() {
  choice = { season: $('#season').value, hour: $('#hour').valueAsNumber, weather: $('#weather').value };
  const minutes = Math.round(choice.hour * 60);
  $('#clock').textContent = [Math.floor(minutes / 60), minutes % 60].map(v => String(v).padStart(2, '0')).join(':');
  $('#hour').setAttribute('aria-valuetext', $('#clock').textContent);
  clearTimeout(urlTimer);
  urlTimer = setTimeout(shareView, 150);
  invalidate();
}

function restore() {
  const view = readView(location);
  $('#season').value = Object.hasOwn(SEASONS, view.season) ? view.season : 'summer';
  $('#weather').value = Object.hasOwn(WEATHER, view.weather) ? view.weather : 'clear';
  $('#hour').value = String(clamp(view.hour, 0, 23.95));
  lighting();
  visit(view.place, view);
}

async function search(event) {
  event.preventDefault();
  const value = query.value.trim();
  request?.abort();
  const controller = new AbortController();
  request = controller;
  try {
    const point = coordinates(value);
    if (point) return visit(point);
    if (!value || /^[+\d.,\s-]+$/.test(value)) throw new Error('Use latitude, longitude in degrees.');
    if (!navigator.onLine) throw new Error('Offline. Use coordinates or a preset.');
    searchMessage = 'Searching…';
    status();
    const place = await findPlace(value, controller.signal);
    if (!controller.signal.aborted) visit(place);
  } catch (error) {
    if (!controller.signal.aborted) searchMessage = error instanceof TypeError ?
      'Place search unavailable. Try coordinates.' : error.message;
  } finally {
    if (request === controller) request = undefined;
    status();
  }
}

function controls() {
  places.add(new Option('Custom location', ''));
  places.options[0].disabled = true;
  presets.forEach(({ name }, i) => places.add(new Option(name, String(i))));
  places.onchange = () => visit(presets[places.value]);
  $('form').onsubmit = search;
  query.oninput = () => { request?.abort(); searchMessage = undefined; status(); };
  for (const [selector, options] of [['#season', SEASONS], ['#weather', WEATHER]]) {
    for (const key of Object.keys(options)) $(selector).add(new Option(key[0].toUpperCase() + key.slice(1), key));
    $(selector).onchange = lighting;
  }
  $('#hour').oninput = lighting;
  $('#north').onclick = () => move({ ...orbit, yaw: -Math.PI / 2 });
  $('#refresh').onclick = () => { inspect(); searchMessage = undefined; map.refresh(); };
  $('#dismiss').onclick = () => inspect();
  $('#share').onclick = async () => {
    shareView();
    try {
      await navigator.clipboard.writeText(location.href);
      $('#notice').textContent = 'View link copied';
    } catch { $('#notice').textContent = 'Copy the URL from your address bar.'; }
    clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => { $('#notice').textContent = ''; }, 2500);
  };
  const zoom = scale => move({ ...orbit, distance: orbit.distance * scale });
  $('#closer').onclick = () => zoom(0.8);
  $('#wider').onclick = () => zoom(1.25);
  attachOrbit(canvas, { read: () => orbit, write: move, fovY, limits: orbitLimits });
  let down;
  canvas.addEventListener('pointerdown', e => { down = e.isPrimary && e.button === 0 ? [e.clientX, e.clientY] : undefined; });
  canvas.addEventListener('click', e => {
    if (!camera || !down || !hasTiles || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 4) return;
    const rect = canvas.getBoundingClientRect();
    const ray = screenRay(camera, rect, [e.clientX - rect.x, e.clientY - rect.y]);
    inspect(pickBuildingRay(map.picks(), ray, { near: camera.near, far: camera.far, projections: false }));
  });
  const arrows = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] };
  canvas.onkeydown = e => {
    if (Object.hasOwn(arrows, e.key)) {
      e.preventDefault();
      move(panOrbit(orbit, ...arrows[e.key].map(s => s * orbit.distance * 0.2)));
    } else if (e.key === '+') zoom(0.8);
    else if (e.key === '-') zoom(1.25);
  };
  addEventListener('keydown', e => { if (e.key === 'Escape') inspect(); });
  addEventListener('hashchange', restore);
  addEventListener('online', status);
  addEventListener('offline', status);
  addEventListener('resize', invalidate);
  document.addEventListener('visibilitychange', invalidate);
}

async function start() {
  if (!navigator.gpu || !await navigator.gpu.requestAdapter()) throw new Error('WebGPU unavailable. Use a recent WebGPU browser with hardware acceleration.');
  resize();
  renderer = await createRenderer(canvas, {
    ...tierRendererOptions('medium'), ...limits, samples: 4, shadowSize: 2048, uploadBudgetMs: 4, onDeviceLost: fail,
  });
  const world = await districtScene();
  renderer.load(world.scene);
  map = stream(renderer, world, params.get('api'), () => {
    if (selected && !map.picks().includes(selected.building)) inspect();
    status();
    invalidate();
  });
  controls();
  restore();
  statusTimer = setInterval(status, 1000);
  addEventListener('pagehide', event => {
    if (event.persisted) return;
    stopped = true;
    request?.abort();
    map.close();
    renderer.dispose();
  });
}

start().catch(fail);
