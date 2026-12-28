import { createProjection } from './projection.js';
import { osmToCity } from './convert.js';
import { groundFromHeights } from './heights.js';
import { terrainHeight } from './terrarium.js';

// Tile dimensions are in metres east and north in a shared projection.
export const SIZE = 400;
export const MARGIN = 100;
export const DENSE = 'Area too dense to draw safely. Move to a less crowded spot.';
const turn = n => (n + 540) % 360 - 180;

// Within 0.5° of either pole, radial distance is measured
// from the pole with local east and north axes at the origin.
export function projectionAt(origin, project = createProjection) {
  if (Math.abs(origin.lat) < 89.5) return project(origin);
  const sign = Math.sign(origin.lat), rad = Math.PI / 180;
  const scale = 111694;
  const radius = lat => (90 - sign * lat) * scale;
  const poleY = sign * radius(origin.lat);
  return {
    system: 'local', origin, poleY,
    toMeters({ lat, lon }) {
      const a = (lon - origin.lon) * rad, r = radius(lat);
      return [r * Math.sin(a), poleY - sign * r * Math.cos(a)];
    },
    toLatLon([x, y]) {
      const dy = sign * (poleY - y);
      const lat = sign * (90 - Math.hypot(x, dy) / scale);
      const lon = !x && dy >= 0 ? origin.lon : turn(origin.lon + Math.atan2(x, dy) / rad);
      return { lat, lon };
    },
  };
}

export function tileAt([x, y]) {
  const i = Math.floor(x / SIZE + 0.5), j = Math.floor(y / SIZE + 0.5);
  const left = (i - 0.5) * SIZE, bottom = (j - 0.5) * SIZE;
  return { id: i + ',' + j, bounds: [[left, bottom], [left + SIZE, bottom + SIZE]] };
}

export function tilesAround([x, y], distance) {
  const radius = Math.max(90, Math.min(190, distance * 1.05));
  const tiles = new Map();
  for (const dx of [-radius, radius]) for (const dy of [-radius, radius]) {
    const tile = tileAt([x + dx, y + dy]);
    const [[a, b]] = tile.bounds;
    tile.distance = Math.hypot(a + SIZE / 2 - x, b + SIZE / 2 - y);
    tiles.set(tile.id, tile);
  }
  return [...tiles.values()].sort((a, b) => a.distance - b.distance);
}

export const padded = ([[x, y], [u, v]], m = MARGIN) => [[x - m, y - m], [u + m, v + m]];
export const owns = ([[x, y], [u, v]], [a, b]) => a >= x && a < u && b >= y && b < v;

// A multipolygon component and its parts share the whole outline's anchor.
export function anchor(building) {
  const ring = building.evidence?.parentOutline?.outer ?? building.outer;
  let west = Infinity, south = Infinity, east = -Infinity, north = -Infinity;
  for (const [x, y] of ring) {
    west = Math.min(west, x); south = Math.min(south, y);
    east = Math.max(east, x); north = Math.max(north, y);
  }
  return [(west + east) / 2, (south + north) / 2];
}

export function queryFor(tile, projection, country) {
  if (country !== undefined && !/^[A-Z]{2}$/.test(country)) throw new TypeError('Expected a two-letter country code.');
  const [[x, y], [u, v]] = padded(tile.bounds);
  const { lat, lon } = projection.toLatLon([(x + u) / 2, (y + v) / 2]);
  const corners = [[x, y], [x, v], [u, y], [u, v]].map(p => projection.toLatLon(p));
  const lats = corners.map(p => p.lat);
  const lons = corners.map(p => turn(p.lon - lon));
  let west = turn(lon + Math.min(...lons)), east = turn(lon + Math.max(...lons));
  if (projection.poleY !== undefined) {
    const a = Math.max(x, Math.min(0, u)), b = Math.max(y, Math.min(projection.poleY, v));
    lats.push(projection.toLatLon([a, b]).lat);
    if (a === 0 && b === projection.poleY) [west, east] = [-180, 180];
  }
  const box = [Math.min(...lats), west, Math.max(...lats), east].map(n => n.toFixed(7)).join(',');
  const areas = 'building|building:part|landuse|natural|waterway|leisure|barrier|highway';
  const region = country ? `
is_in(${lat.toFixed(7)},${lon.toFixed(7)})->.here;
area.here["ISO3166-1"="${country}"]->.region;
.region out ids;` : '';
  const signs = country ? `
  node[~"^traffic_sign(:(forward|backward))?$"~"."](${box})(area.region);
  node[highway~"^(stop|give_way|bus_stop)$"](${box})(area.region);` : '';
  return `[out:json][timeout:25];${region}
(
  way[~"^(${areas}|railway)$"~"."](${box});
  rel[type=multipolygon][~"^(${areas})$"~"."](${box});
  wr[amenity~"^(parking|grave_yard)$"](${box});
  wr[place=square](${box});
  node[highway~"^(crossing|street_lamp|traffic_signals)$"](${box});${signs}
  node[traffic_calming](${box});
  node[natural=tree](${box});
  node[place~"^(village|hamlet)$"](${box});
);
out geom;`;
}

// Newer data wins. Ties and output order are independent of request order.
export function mergeElements(sources) {
  const elements = new Map();
  for (const { data } of [...sources].sort((a, b) => a.stamp - b.stamp || a.id.localeCompare(b.id))) {
    for (const item of data.elements) {
      if (item.type !== 'area') elements.set(item.type + '/' + item.id, item);
    }
  }
  return new Map([...elements].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));
}

// Keeps whole segments in the margin, including original dash and junction endpoints.
export function runsIn(ways, [[x, y], [u, v]]) {
  const result = [];
  for (const way of ways) {
    const { line } = way;
    let run;
    for (let i = 1; i < line.length; i++) {
      const a = line[i - 1], b = line[i];
      if (Math.max(a[0], b[0]) < x || Math.min(a[0], b[0]) > u ||
          Math.max(a[1], b[1]) < y || Math.min(a[1], b[1]) > v) {
        run = undefined;
      } else {
        if (!run) {
          run = [a];
          result.push({ ...way, key: i === 1 ? way.key : way.key + ':' + i, line: run });
        }
        run.push(b);
      }
    }
  }
  return result;
}

export function windowBounds(tiles) {
  const corners = tiles.flatMap(t => t.bounds);
  const x = corners.map(p => p[0]), y = corners.map(p => p[1]);
  return padded([[Math.min(...x), Math.min(...y)], [Math.max(...x), Math.max(...y)]]);
}

async function read(tile) {
  let data;
  try { data = JSON.parse(await tile.blob.text()); }
  catch { throw new Error('Invalid map response. Check the Overpass endpoint.'); }
  if (!Array.isArray(data?.elements)) throw new Error('Invalid map response.');
  if (data.remark) {
    if (/memory/i.test(data.remark)) throw new Error(DENSE);
    throw new Error('Overpass returned an incomplete map. Try Refresh later.');
  }
  if (data.elements.length > 12000) throw new Error(DENSE);
  const inside = data.elements.some(item => item.type === 'area');
  const stamp = Date.parse(data.osm3s?.timestamp_osm_base) || tile.saved;
  return { ...tile, data, stamp, inside };
}

function limitElements(elements, projection) {
  let points = 0, rows = 0;
  for (const e of elements.values()) {
    points += e.geometry?.length ?? 0;
    for (const member of e.members ?? []) points += member.geometry?.length ?? 0;
    if (points > 220000) throw new Error(DENSE);
    if (e.tags?.natural === 'tree_row') {
      let last;
      for (const p of e.geometry ?? []) {
        const next = p && projection.toMeters(p);
        if (last && next) rows += Math.hypot(next[0] - last[0], next[1] - last[1]);
        if (rows > 160000) throw new Error(DENSE);
        last = next;
      }
    }
  }
}

export async function readTileWindow({ origin, tiles, field = null, drivingSide }) {
  const sources = await Promise.all(tiles.map(read));
  const elements = mergeElements(sources);
  limitElements(elements, projectionAt(origin));
  const items = sources.map(({ id, bounds, signature, stamp, inside }) => ({ id, bounds, signature, stamp, inside }));
  return { origin, tiles: items, elements, field, ...(drivingSide !== undefined && { drivingSide }) };
}

export function surveyWindow({ origin, tiles, field, elements, drivingSide }) {
  const height = terrainHeight(field, { triangles: true });
  const survey = osmToCity([...elements.values()], {
    projection: projectionAt(origin), bounds: windowBounds(tiles), evidence: true, ground: height, drivingSide,
  });
  return {
    ...survey, origin, field,
    tiles: tiles.map(tile => ({ ...tile, ground: groundFromHeights(height, tile.bounds, field?.cell ?? 50) })),
  };
}
