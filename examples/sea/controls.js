import { attachLook, clamp, wrap } from '@map3d/kit';
import { views, profiles } from './scene.js';

const keys = ['height', 'hour', 'bft', 'heading', 'tilt', 'fov', 'quality', 'rate', 'sky'];

export const scenes = {
  dawn: { label: 'First light · 4 m', view: 'baltic', height: 4, hour: 4.75, bft: 5, sky: 'fair' },
  still: { label: 'Mirror calm · 0 Bft', view: 'bay', height: 12, hour: 10, bft: 0, sky: 'fair' },
  shores: { label: 'Both shores · 200 m', view: 'spit', hour: 9.5, bft: 5, sky: 'fair' },
  shallows: { label: 'Through the foam · 23 m', view: 'beach', height: 23, hour: 15, bft: 5,
    heading: 304, tilt: 59, fov: 34, time: 13 },
  storm: { label: 'Breaking seas · 10 Bft', view: 'baltic', height: 17, hour: 15.15, bft: 10,
    heading: 52, tilt: 12, fov: 50, time: 13 },
  sunset: { label: 'Last light · 9 m', view: 'bay', height: 9, hour: 19.75, bft: 3,
    heading: 291, tilt: 8, fov: 46, sky: 'fair' },
  night: { label: 'Harbour lights · 42 m', view: 'port', hour: 22, bft: 5 },
  moon: { label: 'Moonlit Baltic · 8 m', view: 'baltic', height: 8, hour: 22.3, bft: 5,
    heading: 125, tilt: 10, sky: 'fair' },
};

export function readView(query) {
  const scene = Object.hasOwn(scenes, query.get('scene')) ? scenes[query.get('scene')] : {};
  const view = Object.hasOwn(views, query.get('view')) ? query.get('view') : scene.view ?? 'beach';
  const fallback = { ...views[view], ...scene };
  const number = (key, initial, min, max) => {
    const n = Number(query.get(key));
    return query.get(key)?.trim() && Number.isFinite(n) ? clamp(n, min, max) : initial;
  };
  return {
    view,
    height: Math.round(number('height', fallback.height, 0, 300)),
    heading: wrap(number('heading', fallback.heading, -360, 360), 360),
    tilt: number('tilt', fallback.tilt, -40, 90),
    fov: number('fov', fallback.fov, 2, 88),
    hour: number('hour', fallback.hour ?? 10, 0, 24),
    bft: Math.round(number('bft', fallback.bft ?? 5, 0, 12)),
    time: number('t', fallback.time ?? 11.2, 0, 86399.99),
    running: !query.has('t') || query.get('play') === '1',
    quality: Object.hasOwn(profiles, query.get('quality')) ? query.get('quality') : 'balanced',
    sky: ['auto', 'clear', 'fair', 'overcast'].includes(query.get('sky')) ? query.get('sky') : fallback.sky ?? 'auto',
    rate: query.get('rate') === '60' ? 60 : 30,
  };
}

export function link(state, freeze = false) {
  const query = new URLSearchParams({ view: state.view });
  for (const key of keys) {
    const value = state[key];
    query.set(key, typeof value === 'string' ? value : String(+value.toFixed(5)));
  }
  if (!state.running || freeze) query.set('t', state.time.toFixed(5));
  return '?' + query;
}

export function point(state, id) {
  if (Object.hasOwn(scenes, id)) {
    const { quality, running, rate } = state;
    Object.assign(state, readView(new URLSearchParams({ scene: id })), { quality, running, rate });
    return;
  }
  const { height, heading, tilt, fov } = views[id];
  Object.assign(state, { view: id, height, heading, tilt, fov });
}

export function compare(state) {
  const other = ['bay', 'port', 'gdynia'].includes(state.view) ? 'baltic' : 'bay';
  state.heading = ['bay', 'baltic'].includes(state.view) ? wrap(state.heading + 180, 360) : views[other].heading;
  state.view = other;
}

export function solar(hour) {
  const mins = Math.round(hour * 60) % 1440;
  return [Math.floor(mins / 60), mins % 60].map(n => String(n).padStart(2, '0')).join(':');
}

// Links use degrees with tilt measured below the horizon.
export function lookAround(canvas, state, update, onTap) {
  const rad = Math.PI / 180;
  return attachLook(canvas, {
    read: () => ({ heading: state.heading * rad, pitch: -state.tilt * rad, fovY: state.fov * rad }),
    write({ heading, pitch, fovY }) {
      Object.assign(state, { heading: heading / rad, tilt: -pitch / rad, fov: fovY / rad });
      update();
    },
    limits: { minPitch: -90 * rad, maxPitch: 40 * rad, minFovY: 2 * rad, maxFovY: 88 * rad },
    wheelDelta: e => e.deltaY * (e.deltaMode ? 0.045 / 0.0014 : 1),
    onTap,
  });
}
