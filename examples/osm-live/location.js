import { presets } from './tiles.js';

export function coordinates(text) {
  const match = /^\s*([+-]?(?:\d+(?:\.\d*)?|\.\d+))(?:\s*,\s*|\s+)([+-]?(?:\d+(?:\.\d*)?|\.\d+))\s*$/.exec(text);
  if (!match) return;
  const lat = Number(match[1]), lon = Number(match[2]);
  if (Math.abs(lat) <= 90 && Math.abs(lon) <= 180) return { lat, lon };
}

export const pair = ({ lat, lon }) => lat.toFixed(7) + ',' + lon.toFixed(7);

export const openingView = place => presets.find(p => pair(place) === pair(p)) ??
  { yaw: -1.02, pitch: 0.86, distance: 172 };

export function readView({ search, hash }) {
  const query = new URLSearchParams(search);
  const fragment = new URLSearchParams(hash.slice(1));
  const get = k => fragment.get(k) ?? query.get(k);
  const numeric = (k, fallback) => get(k) && Number.isFinite(+get(k)) ? +get(k) : fallback;
  const tagged = params => coordinates(params.get('lat') + ',' + params.get('lon')) || coordinates(params.get('q'));
  const place = coordinates(fragment.keys().next().value) || tagged(fragment) ||
    coordinates(query.keys().next().value) || tagged(query) || presets[0];
  const view = openingView(place);
  return {
    place, origin: coordinates(get('origin')) ?? place,
    yaw: numeric('yaw', view.yaw), pitch: numeric('pitch', view.pitch), distance: numeric('distance', view.distance),
    season: get('season'), weather: get('weather'), hour: numeric('hour', 15.5),
  };
}

export function viewHash(place, origin, { yaw, pitch, distance }, { season, weather, hour }) {
  const params = new URLSearchParams({ yaw: yaw.toFixed(5), pitch: pitch.toFixed(5), distance: distance.toFixed(2), season, weather, hour });
  // Keeping the projection when sharing a pan also keeps the tile cache keys.
  const grid = pair(place) !== pair(origin) ? '&origin=' + pair(origin) : '';
  return '#' + pair(place) + grid + '&' + params;
}
