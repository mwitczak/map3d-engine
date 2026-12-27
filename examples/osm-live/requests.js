export const OVERPASS = 'https://overpass-api.de/api/interpreter';
const NOMINATIM = 'https://nominatim.openstreetmap.org/search';
const privacy = { referrerPolicy: 'no-referrer', credentials: 'omit' };
const CACHE = 'osm-live-v1';
export const TTL = 60 * 60 * 1000;
const MAX_BYTES = 10 * 1024 * 1024;
export const fresh = (saved, now = Date.now()) => saved > 0 && saved <= now && now - saved < TTL;

export function age(stamp, now = Date.now()) {
  const minutes = Math.max(0, Math.floor((now - stamp) / 60000));
  if (!minutes) return 'just now';
  if (minutes < 60) return minutes + ' min ago';
  if (minutes < 1440) return Math.floor(minutes / 60) + ' h ago';
  return Math.floor(minutes / 1440) + ' d ago';
}

export function endpoint(value, fallback) {
  const url = new URL(value || fallback, globalThis.location?.href);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('Invalid map service URL.');
  return url;
}

export async function cached(url) {
  try {
    const response = await (await caches.open(CACHE)).match(url);
    const saved = Number(response?.headers.get('X-Saved'));
    if (saved > 0) return { saved, blob: await response.blob(), cached: true };
  } catch { /* Storage can be disabled in a private window. */ }
}

export async function remember(url, { saved, blob }) {
  try {
    const cache = await caches.open(CACHE);
    await cache.put(url, new Response(blob, { headers: { 'X-Saved': String(saved) } }));
    const keys = await cache.keys();
    for (const key of keys.slice(0, -32)) await cache.delete(key);
    return true;
  } catch { return false; }
}

export function retryDelay(value, failures, now = Date.now()) {
  const delay = Math.min(300000, 15000 * 2 ** (failures - 1));
  const requested = /^\d+$/.test(value) ? Number(value) * 1000 : Date.parse(value) - now;
  return Math.max(delay, requested || 0);
}

export async function download(url, signal) {
  const request = AbortSignal.any([signal, AbortSignal.timeout(40000)]);
  const response = await fetch(url, { ...privacy, signal: request, cache: 'no-store' });
  if (!response.ok) {
    await response.body?.cancel();
    throw Object.assign(new Error('Overpass returned HTTP ' + response.status + '.'), {
      status: response.status, retryAfter: response.headers.get('Retry-After'),
    });
  }
  // The compressed response length need not bound a large multipolygon.
  const chunks = [];
  let length = 0;
  const reader = response.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    length += value.byteLength;
    if (length > MAX_BYTES) {
      await reader.cancel();
      throw new Error('Area too dense. The map exceeds 10 MiB.');
    }
    chunks.push(value);
  }
  return { saved: Date.now(), blob: new Blob(chunks), cached: false };
}

// Keep the slot until even a cancelled job settles. New jobs may check local
// storage during back-off. The loader calls reserve() just before fetching,
// returning immediately on false so that cache hits can pass a waiting job.
export class TileQueue {
  jobs = new Map();
  available = 0;
  failures = 0;

  constructor(run, changed) {
    this.run = run;
    this.changed = changed;
  }

  update(tiles, refresh = false) {
    const jobs = new Map();
    for (const tile of tiles) {
      const job = !refresh && this.jobs.get(tile.id);
      jobs.set(tile.id, job || { tile, refresh, waiting: refresh });
    }
    this.jobs = jobs;
    if (this.active && jobs.get(this.active.tile.id) !== this.active) this.active.controller.abort();
    this.settledAt = Date.now() + 350;
    this.schedule();
  }

  schedule() {
    clearTimeout(this.timer);
    this.changed();
    if (this.active) return;
    const pending = [...this.jobs.values()].filter(job => !job.done);
    const ready = !this.paused && Date.now() >= this.available;
    const job = ready ? pending[0] : pending.find(j => !j.waiting) ?? pending[0];
    if (!job || (job.waiting && this.paused)) return;
    const wait = Math.max(this.settledAt, job.waiting ? this.available : 0) - Date.now();
    this.timer = setTimeout(() => this.start(job), Math.max(0, Math.min(wait, 2147483647)));
  }

  async start(job) {
    const controller = new AbortController();
    job.controller = controller;
    job.waiting = false;
    this.active = job;
    let remote = false;
    const reserve = () => {
      job.waiting = this.paused || Date.now() < this.available;
      if (job.waiting) return false;
      this.available = Date.now() + 1200;
      remote = true;
      return true;
    };
    this.changed();
    try {
      await this.run(job.tile, controller.signal, job.refresh, reserve);
      if (job.waiting) return;
      job.done = true;
      if (remote) {
        this.failures = 0;
        this.busy = undefined;
      }
    } catch (error) {
      if (error.status === 429 || error.status === 504) {
        job.waiting = true;
        this.available = Date.now() + retryDelay(error.retryAfter, ++this.failures);
        this.busy = error.status;
        this.paused = this.failures >= 2;
      } else if (!controller.signal.aborted) {
        if (remote) this.busy = undefined;
        job.error = error.message || String(error);
        job.done = true;
      }
    } finally {
      this.active = undefined;
      this.schedule();
    }
  }

  refresh(tiles) {
    this.paused = false;
    this.update(tiles, true);
  }
}

// Only form submissions reach this function. Do not queue text while typing.
export function geocoder(service) {
  let next = 0;
  const results = new Map();
  return async (query, signal) => {
    if (results.has(query)) return results.get(query);
    if (Date.now() < next) throw new Error('Please wait a second before searching again.');
    const url = endpoint(service, NOMINATIM);
    url.searchParams.set('format', 'jsonv2');
    url.searchParams.set('limit', '1');
    url.searchParams.set('q', query);
    next = Date.now() + 1000;
    // Some browsers retain their own User-Agent. Hosts can configure an
    // identifying proxy with ?geocoder= while still omitting the referrer.
    const response = await fetch(url, { ...privacy, headers: { 'User-Agent': 'OSM-Place-Viewer/1.0 (interactive lookup)' },
      signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]) });
    if (!response.ok) throw new Error('Place search is unavailable. Try coordinates.');
    const [hit] = await response.json();
    if (!hit) throw new Error('No matching place. Try a town and country.');
    const place = { lat: Number(hit.lat), lon: Number(hit.lon), name: hit.display_name };
    if (!(Math.abs(place.lat) <= 90 && Math.abs(place.lon) <= 180)) throw new Error('Invalid search result. Try coordinates.');
    if (results.size >= 24) results.delete(results.keys().next().value);
    results.set(query, place);
    return place;
  };
}
