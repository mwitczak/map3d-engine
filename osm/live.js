import { cached, download, endpoint, fresh, remember } from './cache.js';
import { TileQueue, age } from './queue.js';
import { checkDrivingSide } from './roads.js';
import { queryFor, tilesAround, windowBounds } from './tiles.js';

function builder(setup) {
  const worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
  const pending = new Map();
  let next = 0, failure;
  function close(reason = new Error('Map closed.')) {
    failure = reason;
    worker.terminate();
    for (const request of pending.values()) request.reject(reason);
    pending.clear();
  }
  worker.onerror = event => close(new Error(event.message));
  worker.onmessageerror = () => close(new Error('Cannot read the map worker response.'));
  worker.onmessage = ({ data }) => {
    const request = pending.get(data.id);
    if (!request) return;
    pending.delete(data.id);
    if (data.error) request.reject(new Error(data.error));
    else request.resolve(data.result);
  };
  return {
    close,
    cancel() { if (!failure && !setup) worker.postMessage({ kind: 'cancel' }); },
    send(message) {
      return new Promise((resolve, reject) => {
        if (failure) return reject(failure);
        const id = ++next;
        worker.postMessage({ setup, id, ...message });
        pending.set(id, { resolve, reject });
        setup = undefined;
      });
    },
  };
}

export function createOsmStream({ api, heights, country, drivingSide, builder: module, setup, present, remove = () => {}, changed = () => {} }) {
  if (drivingSide !== undefined) checkDrivingSide(drivingSide);
  if (!api || typeof present !== 'function') throw new TypeError('Expected an Overpass URL and a window handler.');
  if (country !== undefined && !/^[A-Z]{2}$/.test(country)) throw new TypeError('Expected a two-letter country code.');
  const service = endpoint(api);
  if (heights) {
    // Relative URLs in workers resolve against the worker script.
    try { heights = endpoint(heights).href.replace(/%7B([zxy])%7D/gi, '{$1}'); }
    catch { heights = 'invalid'; }
  }
  const remote = builder({ module: module && new URL(module, globalThis.location?.href).href, setup, heights });
  const live = new Map();
  const queue = new TileQueue(load, update);
  let projection, wanted = [], view, stage, warning, closed, displayed, serial = Promise.resolve();
  const entries = () => [...live.values()];

  function prune() {
    for (const id of live.keys()) if (!queue.jobs.has(id)) {
      remove(id);
      live.delete(id);
      displayed = undefined;
    }
  }

  function update() {
    if (closed) return;
    prune();
    changed();
  }

  function prepare(refresh = false) {
    if (refresh) remote.cancel();
    view?.controller.abort();
    const controller = new AbortController();
    const { signal } = controller;
    const current = view = { controller, pending: true };
    current.ready = !heights ? Promise.resolve(null) : new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        remote.send({ kind: 'terrain', origin: projection.origin, bounds: windowBounds(wanted), refresh }).then(resolve, reject);
      }, 350);
      signal.addEventListener('abort', () => {
        clearTimeout(timer);
        resolve(null);
      }, { once: true });
    });
    current.ready.then(async field => {
      if (signal.aborted) return;
      current.failed = !!heights && !field;
      if (live.size && (refresh || displayed === undefined || !!field !== !!displayed)) await publish(undefined, signal);
    }).catch(error => {
      if (!signal.aborted) current.error = error.message;
    }).finally(() => {
      current.pending = false;
      if (!signal.aborted) changed();
    });
  }

  function move({ target, distance }, next) {
    if (closed) return;
    if (!projection && !next) throw new TypeError('The first move needs a projection.');
    if (next) {
      if (next.system !== 'local') throw new TypeError('Live maps use a local projection.');
      remote.cancel();
      view?.controller.abort();
      queue.update([]);
      projection = next;
      warning = undefined;
    }
    wanted = tilesAround(target, distance);
    if (next || queue.jobs.size !== wanted.length || wanted.some(t => !queue.jobs.has(t.id))) prepare();
    queue.update(wanted);
  }

  async function load(tile, signal, refresh, reserve) {
    const url = new URL(service);
    url.searchParams.set('data', queryFor(tile, projection, country));
    stage = 'Reading cache';
    warning = undefined;
    changed();
    let answer = !refresh && await cached(url.href);
    signal.throwIfAborted();
    if (globalThis.navigator?.onLine === false) {
      if (!answer) throw new Error('Missing map tile. Reconnect and use Refresh.');
    } else if (!answer || !fresh(answer.saved)) {
      if (!reserve()) return;
      stage = refresh ? 'Refreshing' : 'Loading map';
      changed();
      try {
        answer = await download(url, signal);
      } catch (error) {
        if (error.status || /too dense/.test(error.message)) throw error;
        signal.throwIfAborted();
        if (!answer) throw new Error('Offline or Overpass unreachable. Check your connection and refresh.');
        warning = 'Offline or Overpass unreachable. Using older data.';
      }
    }
    signal.throwIfAborted();
    await publish({ id: tile.id, bounds: tile.bounds, ...answer }, signal);
    if (!answer.cached && !await remember(url.href, answer)) warning = 'Browser cache unavailable.';
  }

  async function publish(source, signal) {
    const current = view;
    const field = await current.ready;
    signal.throwIfAborted();
    const run = serial.then(async () => {
      const active = AbortSignal.any([signal, current.controller.signal]);
      active.throwIfAborted();
      if (!source && (!live.size || displayed === field)) return;
      const tiles = entries().filter(t => t.id !== source?.id);
      if (source) tiles.unshift({ ...source, signature: live.get(source.id)?.signature });
      stage = 'Building map';
      changed();
      const { value, stamp, signatures } = await remote.send({ kind: 'build', origin: projection.origin, tiles, field, drivingSide });
      active.throwIfAborted();
      stage = 'Placing tiles';
      changed();
      await present(value, active);
      active.throwIfAborted();
      for (const tile of tiles) {
        tile.signature = signatures?.get(tile.id) ?? tile.signature;
        if (tile.id === source?.id) tile.stamp = stamp;
        live.set(tile.id, tile);
      }
      displayed = field;
      changed();
    });
    serial = run.catch(() => {});
    try { await run; }
    catch (error) {
      if (current !== view && !signal.aborted) return publish(source, signal);
      throw error;
    }
  }

  function status() {
    const jobs = [...queue.jobs.values()];
    const error = jobs.find(job => job.error)?.error;
    const pending = jobs.some(job => !job.done);
    const waiting = pending && !queue.active && queue.busy && jobs.every(job => job.waiting || job.done);
    const tiles = live.size + (live.size === 1 ? ' tile' : ' tiles');
    const oldest = Math.min(...entries().map(t => t.stamp));
    const info = [tiles];
    if (live.size) info.push((entries().every(t => t.cached) ? 'Cached · ' : 'OSM · ') + age(oldest));
    let message = error || view?.error || warning;
    if (waiting) {
      const seconds = Math.max(0, Math.ceil((queue.available - Date.now()) / 1000));
      message = 'Overpass busy (HTTP ' + queue.busy + '). ' +
        (queue.paused ? 'Try Refresh later.' : 'Retrying in ' + seconds + ' s.');
    } else if (globalThis.navigator?.onLine === false) message = live.size ? 'Offline. Showing saved tiles.' : 'Offline. No saved tiles here.';
    if (view?.failed) message = [message, 'Heights unavailable. Level ground. Try Refresh.'].filter(Boolean).join(' ');
    const loading = !!view?.pending || (pending && !waiting);
    if (loading) info.unshift(queue.active ? stage ?? 'Loading' : 'Loading');
    return { loading, info: info.join(' · '), message, oldest, count: live.size };
  }

  return {
    move, status,
    refresh() { if (view && !closed) { prepare(true); queue.refresh(wanted); } },
    close() {
      closed = true;
      view?.controller.abort();
      queue.update([]);
      remote.close();
      prune();
    },
  };
}
