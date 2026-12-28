export const privacy = { referrerPolicy: 'no-referrer', credentials: 'omit' };
const CACHE = 'osm-live-v1';
export const TTL = 60 * 60 * 1000;
export const fresh = (saved, now = Date.now()) => saved > 0 && saved <= now && now - saved < TTL;

export function endpoint(value, fallback) {
  const url = new URL(value || fallback, globalThis.location?.href);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('Invalid map service URL.');
  return url;
}

export async function cached(url, name = CACHE) {
  try {
    const response = await (await caches.open(name)).match(url);
    const saved = Number(response?.headers.get('X-Saved'));
    if (saved > 0) return { saved, blob: await response.blob(), cached: true };
  } catch { /* Storage can be disabled in a private window. */ }
}

export async function remember(url, { saved, blob }, name = CACHE) {
  try {
    const cache = await caches.open(name);
    await cache.put(url, new Response(blob, { headers: { 'X-Saved': String(saved) } }));
    const keys = await cache.keys();
    for (const key of keys.slice(0, -32)) await cache.delete(key);
    return true;
  } catch { return false; }
}

export async function download(url, signal, terrain = false) {
  const request = AbortSignal.any([signal, AbortSignal.timeout(terrain ? 10000 : 40000)]);
  const response = await fetch(url, { ...privacy, signal: request, cache: 'no-store' });
  if (!response.ok) {
    await response.body?.cancel();
    throw Object.assign(new Error((terrain ? 'Terrain' : 'Overpass') + ' returned HTTP ' + response.status + '.'), {
      status: response.status, retryAfter: response.headers.get('Retry-After'),
    });
  }
  // Content-Length can describe compressed bytes while the response body contains decoded bytes.
  const chunks = [];
  let length = 0;
  const reader = response.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    length += value.byteLength;
    if (length > (terrain ? 1 : 10) * 1024 * 1024) {
      await reader.cancel();
      throw new Error(terrain ? 'Oversized height tile.' : 'Area too dense. The map exceeds 10 MiB.');
    }
    chunks.push(value);
  }
  return { saved: Date.now(), blob: new Blob(chunks), cached: false };
}
