import { osm } from './tiles.js';

export const { TTL, TileQueue, age, cached, download, endpoint, fresh, remember, retryDelay } = osm;
export const OVERPASS = 'https://overpass-api.de/api/interpreter';
const NOMINATIM = 'https://nominatim.openstreetmap.org/search';
const privacy = { referrerPolicy: 'no-referrer', credentials: 'omit' };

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
    // Browsers can override the requested User-Agent header.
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
