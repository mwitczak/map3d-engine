import { cached, download, endpoint, fresh, remember } from './cache.js';
import { decodeTerrarium, terrainField } from './terrarium.js';

const CACHE = 'osm-terrain-v1';
const LIMIT = 3;

async function read(url, signal, refresh) {
  let answer = !refresh && await cached(url, CACHE);
  signal.throwIfAborted();
  if (globalThis.navigator?.onLine === false) {
    if (!answer) throw new Error('Missing height tile.');
  } else if (!answer || !fresh(answer.saved)) {
    answer = await download(url, signal, true);
  }
  signal.throwIfAborted();
  const values = await decodeTerrarium(answer.blob);
  signal.throwIfAborted();
  if (!answer.cached) await remember(url, answer, CACHE);
  return { values, saved: answer.saved };
}

// Cancellation holds a slot until fetch and decoding settle.
export class TerrainSource {
  jobs = new Map();
  active = 0;

  constructor(template) {
    this.template = template;
  }

  cancel() {
    for (const [key, job] of this.jobs) if (!job.result) {
      this.jobs.delete(key);
      job.controller.abort();
      job.reject(job.controller.signal.reason);
    }
  }

  start() {
    for (const job of this.jobs.values()) {
      if (this.active >= LIMIT) break;
      if (job.started) continue;
      job.started = true;
      this.active++;
      read(job.url, job.controller.signal, job.refresh).then(result => {
        job.result = result;
        job.resolve(result.values);
      }, job.reject).finally(() => {
        this.active--;
        this.start();
      });
    }
  }

  async tiles(keys, refresh) {
    if (!['{z}', '{x}', '{y}'].every(part => this.template.includes(part))) throw new Error('Invalid height template.');
    const next = new Map();
    for (const key of keys) {
      const current = this.jobs.get(key);
      if (!refresh && current && (!current.result || fresh(current.result.saved) || globalThis.navigator?.onLine === false)) {
        next.set(key, current);
        continue;
      }
      const [z, x, y] = key.split('/');
      const url = endpoint(this.template.replaceAll('{z}', z).replaceAll('{x}', x).replaceAll('{y}', y)).href;
      const job = { url, refresh, controller: new AbortController() };
      job.done = new Promise((resolve, reject) => Object.assign(job, { resolve, reject }));
      next.set(key, job);
    }
    for (const [key, job] of this.jobs) if (next.get(key) !== job && !job.result) {
      job.controller.abort();
      job.reject(job.controller.signal.reason);
    }
    this.jobs = next;
    this.start();
    return new Map(await Promise.all([...next].map(async ([key, job]) => [key, await job.done])));
  }

  async load(projection, bounds, refresh = false) {
    if (!this.template) return null;
    const token = this.pending = {};
    const { lat, lon } = projection.origin;
    const origin = lat + ',' + lon;
    if (this.origin !== origin) {
      this.origin = origin;
      this.level = undefined;
    }
    try {
      const field = await terrainField(projection, bounds, keys => this.tiles(keys, refresh), this.level);
      if (this.pending === token) this.level = field.level;
      return field;
    } catch {
      if (this.pending === token) this.cancel();
      return null;
    }
  }
}
