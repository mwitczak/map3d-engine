import { TileQueue, OVERPASS, age, cached, download, endpoint, fresh, remember } from './requests.js';
import { DENSE, queryFor, tilesAround } from './tiles.js';

export const limits = { tileBudgetBytes: 256 * 1024 ** 2, vertexLimit: 12000000 };

function builder(scene, style) {
  const urls = ['engine', 'osm', 'city', 'kit', 'buildings-pl'].map(name => import.meta.resolve('@map3d/' + name));
  const worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
  let setup = { urls, scene, style }, pending, failure;
  function close(reason = new Error('Map closed.')) {
    failure = reason;
    worker.terminate();
    pending?.reject(reason);
  }
  worker.onerror = event => close(new Error(event.message));
  worker.onmessageerror = () => close(new Error('Cannot read the map worker response.'));
  worker.onmessage = ({ data }) => {
    if (data.error) pending.reject(new Error(data.error));
    else pending.resolve(data.result);
    pending = undefined;
  };
  return {
    close,
    build(origin, tiles) {
      return new Promise((resolve, reject) => {
        if (failure) return reject(failure);
        pending = { resolve, reject };
        worker.postMessage({ setup, origin, tiles });
        setup = undefined;
      });
    },
  };
}

export function stream(renderer, world, service, changed) {
  const api = endpoint(service, OVERPASS);
  const remote = builder(world.scene, world.style);
  const live = new Map();
  const queue = new TileQueue(load, update);
  let projection, wanted = [], stage, warning, closed;
  const entries = () => [...live.values()];

  function prune() {
    for (const id of live.keys()) if (!queue.jobs.has(id)) {
      renderer.removeTile(id);
      live.delete(id);
    }
  }

  function update() {
    if (closed) return;
    if (!queue.active) prune();
    changed();
  }

  function move({ target, distance }, next) {
    if (next) {
      queue.update([]);
      projection = next;
      prune();
      warning = undefined;
    }
    wanted = tilesAround(target, distance);
    queue.update(wanted);
  }

  async function load(tile, signal, refresh, reserve) {
    const url = new URL(api);
    url.searchParams.set('data', queryFor(tile, projection));
    stage = 'Reading cache';
    warning = undefined;
    changed();
    let answer = !refresh && await cached(url.href);
    signal.throwIfAborted();
    if (!navigator.onLine) {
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
    prune();
    stage = 'Building in 3D';
    changed();
    const source = { id: tile.id, bounds: tile.bounds, signature: live.get(tile.id)?.source.signature, ...answer };
    const neighbours = entries().map(t => t.source).filter(t => t.id !== tile.id);
    const { stamp, changes } = await remote.build(projection.origin, [source, ...neighbours]);
    signal.throwIfAborted();

    if (changes.length) {
      const proposed = new Map(changes.map(c => [c.id, c]));
      const costs = entries().filter(t => !proposed.has(t.source.id)).concat(changes).map(t => t.cost);
      const total = field => costs.reduce((sum, c) => sum + c[field], 0);
      // Reserve half the byte budget for an atomic replacement of the window.
      if (total('logicalCorners') >= limits.vertexLimit || total('gpuBytes') > limits.tileBudgetBytes / 2)
        throw new Error(DENSE);
      stage = 'Placing tiles';
      changed();
      const ids = [...proposed.keys()];
      await renderer.replaceTiles(ids, id => {
        const { packed, cost } = proposed.get(id);
        return { id, packed, expectedCost: cost };
      }, { add: ids.filter(id => !live.has(id)), signal });
      // Only committed geometry can be picked. Never retain mesh buffers.
      for (const { id, signature, cost, picks, empty, regional } of changes) {
        const previous = live.get(id);
        const item = id === tile.id ? source : previous.source;
        item.signature = signature;
        live.set(id, { source: item, stamp: id === tile.id ? stamp : previous.stamp, cost, picks, empty, regional });
      }
    }
    // Even when only a neighbour changed, renew this answer and its timestamp.
    Object.assign(live.get(tile.id), { source, stamp });
    changed();
    if (!answer.cached && !await remember(url.href, answer)) warning = 'Browser cache unavailable.';
  }

  function status() {
    const jobs = [...queue.jobs.values()];
    const error = jobs.find(job => job.error)?.error;
    const pending = jobs.some(job => !job.done);
    const waiting = pending && !queue.active && queue.busy && jobs.every(job => job.waiting || job.done);
    const tiles = live.size + (live.size === 1 ? ' tile' : ' tiles');
    const oldest = Math.min(...entries().map(t => t.stamp));
    const info = [tiles];
    if (live.size) info.push((entries().every(t => t.source.cached) ? 'Cached · ' : 'OSM · ') + age(oldest));
    let message = error || warning;
    if (waiting) {
      const seconds = Math.max(0, Math.ceil((queue.available - Date.now()) / 1000));
      message = 'Overpass busy (HTTP ' + queue.busy + '). ' +
        (queue.paused ? 'Try Refresh later.' : 'Retrying in ' + seconds + ' s.');
    } else if (!navigator.onLine) message = live.size ? 'Offline. Showing saved tiles.' : 'Offline. No saved tiles here.';
    else if (!message && !pending && live.size && entries().every(t => t.empty)) message = 'No data here. Try a nearby place.';
    const loading = pending && !waiting;
    if (loading) info.unshift(queue.active ? stage ?? 'Loading' : 'Loading');
    return { loading, info: info.join(' · '), message, oldest, count: live.size };
  }

  return {
    move, status,
    picks: () => entries().flatMap(t => t.picks),
    refresh: () => queue.refresh(wanted),
    close() {
      closed = true;
      queue.update([]);
      remote.close();
      live.clear();
    },
  };
}
