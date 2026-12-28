export const osm = await import(import.meta.url.startsWith('file:')
  ? '../../osm/index.js' : '../node_modules/@map3d/osm/index.js');

export const { SIZE, MARGIN, DENSE, projectionAt, tileAt, tilesAround, padded, owns, anchor, mergeElements, runsIn } = osm;
export const queryFor = (tile, projection) => osm.queryFor(tile, projection, 'PL');
export const height = osm.terrainHeight(null);

// Uses approximate left-driving regions for the British Isles, Japan, Australia and New Zealand.
export function drivingSideAt({ lat, lon }) {
  const isles = lat >= 49.8 && lat <= 61 && lon >= -11 && lon <= (lat < 50.7 ? -0.5 : lat < 51.1 ? 1.5 : 1.9);
  const japan = lat >= 31 && lat <= 45.6 && lon >= (lat > 42 ? 139 : 130) && lon <= 146;
  const australia = lat >= -44 && lat <= -10 && lon >= 112 && lon <= 154;
  const nz = lat >= -48 && lat <= -34 && lon >= 166 && lon <= 179;
  return isles || japan || australia || nz ? 'left' : 'right';
}

export const presets = [
  { name: 'Poznań · Stary Rynek', lat: 52.40828, lon: 16.93400, yaw: -0.81, pitch: 0.85, distance: 195 },
  { name: 'Warsaw · Centre', lat: 52.22998, lon: 21.01170, yaw: -2.52, pitch: 0.92, distance: 196 },
  { name: 'Gdańsk · Main Town', lat: 54.34865, lon: 18.65312, yaw: -2.78, pitch: 0.80, distance: 203 },
  { name: 'Lanckorona · Village', lat: 49.84484, lon: 19.71504, yaw: -1.87, pitch: 0.67, distance: 166 },
  { name: 'Karpacz · Wang Church', lat: 50.77685, lon: 15.72410, yaw: -0.32, pitch: 0.65, distance: 185 },
  { name: 'Amsterdam · Canals', lat: 52.36607, lon: 4.88636, yaw: -1.4, pitch: 0.64, distance: 152 },
];
