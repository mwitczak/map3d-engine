// Metres east and north in a single projection shared by all resident tiles.
export const SIZE = 400;
export const MARGIN = 100;
export const DENSE = 'Area too dense to draw safely. Move to a less crowded spot.';
export const height = (x, y) => 0;
const turn = n => (n + 540) % 360 - 180;

// Near a pole even a small tile can span every meridian. Keep the local
// east/north axes at the origin and use distance to the pole as a radius.
export function projectionAt(origin, createProjection) {
  if (Math.abs(origin.lat) < 89.5) return createProjection(origin);
  const sign = Math.sign(origin.lat), rad = Math.PI / 180;
  const scale = 111694; // metres per degree along a polar meridian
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

export const presets = [
  { name: 'Poznań · Stary Rynek', lat: 52.40828, lon: 16.93400, yaw: -0.81, pitch: 0.85, distance: 195 },
  { name: 'Warsaw · Centre', lat: 52.22998, lon: 21.01170, yaw: -2.52, pitch: 0.92, distance: 196 },
  { name: 'Gdańsk · Main Town', lat: 54.34865, lon: 18.65312, yaw: -2.78, pitch: 0.80, distance: 203 },
  { name: 'Lanckorona · Village', lat: 49.84484, lon: 19.71504, yaw: -1.87, pitch: 0.67, distance: 166 },
  { name: 'Amsterdam · Canals', lat: 52.36607, lon: 4.88636, yaw: -1.4, pitch: 0.64, distance: 152 },
];

export function tileAt([x, y]) {
  const i = Math.floor(x / SIZE + 0.5), j = Math.floor(y / SIZE + 0.5);
  const left = (i - 0.5) * SIZE, bottom = (j - 0.5) * SIZE;
  return { id: i + ',' + j, bounds: [[left, bottom], [left + SIZE, bottom + SIZE]] };
}

// Keep the window smaller than a tile, so at most four answers are needed.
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

// A multipolygon component and all its parts follow the same whole outline.
export function anchor(building) {
  const ring = building.evidence?.parentOutline?.outer ?? building.outer;
  let west = Infinity, south = Infinity, east = -Infinity, north = -Infinity;
  for (const [x, y] of ring) {
    west = Math.min(west, x); south = Math.min(south, y);
    east = Math.max(east, x); north = Math.max(north, y);
  }
  return [(west + east) / 2, (south + north) / 2];
}

export function queryFor(tile, projection) {
  const [[x, y], [u, v]] = padded(tile.bounds);
  const { lat, lon } = projection.toLatLon([(x + u) / 2, (y + v) / 2]);
  const corners = [[x, y], [x, v], [u, y], [u, v]].map(p => projection.toLatLon(p));
  const lats = corners.map(p => p.lat);
  // Order relative to the centre, also when the box crosses the date line.
  const lons = corners.map(p => turn(p.lon - lon));
  let west = turn(lon + Math.min(...lons)), east = turn(lon + Math.max(...lons));
  if (projection.poleY !== undefined) {
    // The highest absolute latitude may be on an edge or inside the box.
    const a = Math.max(x, Math.min(0, u)), b = Math.max(y, Math.min(projection.poleY, v));
    lats.push(projection.toLatLon([a, b]).lat);
    if (a === 0 && b === projection.poleY) [west, east] = [-180, 180];
  }
  const box = [Math.min(...lats), west, Math.max(...lats), east].map(n => n.toFixed(7)).join(',');
  // Limit relations to physical features. Keep the entire geometry of each hit.
  const areas = 'building|building:part|landuse|natural|waterway|leisure|barrier|highway';
  return `[out:json][timeout:25];
(
  way[~"^(${areas}|railway)$"~"."](${box});
  rel[type=multipolygon][~"^(${areas})$"~"."](${box});
  wr[amenity~"^(parking|grave_yard)$"](${box});
  wr[place=square](${box});
  node[highway~"^(crossing|street_lamp|traffic_signals)$"](${box});
  node[traffic_calming](${box});
  node[natural=tree](${box});
  node[place~"^(village|hamlet)$"](${box});
);
out geom;
is_in(${lat.toFixed(7)},${lon.toFixed(7)})->.here;
area.here["ISO3166-1"="PL"];
out ids;`;
}

// A newer source wins at the join. The tie-breaker and the order fed to the
// OSM adapter are independent of request and worker completion order.
export function mergeElements(sources) {
  const elements = new Map();
  for (const { data } of [...sources].sort((a, b) => a.stamp - b.stamp || a.id.localeCompare(b.id))) {
    for (const item of data.elements) {
      if (item.type !== 'area') elements.set(item.type + '/' + item.id, item);
    }
  }
  return new Map([...elements].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));
}

// Keep entire segments in the halo, including the original endpoints of
// dashes and junctions. Streets, Tracks and Land do the final cut on Ground.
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
          // A rail or a barrier may leave the box and later return.
          result.push({ ...way, key: i === 1 ? way.key : way.key + ':' + i, line: run });
        }
        run.push(b);
      }
    }
  }
  return result;
}
