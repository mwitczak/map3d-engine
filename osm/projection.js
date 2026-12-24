const RADIANS = Math.PI / 180;
// GRS 80, which differs from WGS 84 by a tenth of a millimetre.
const A = 6378137, F = 1 / 298.257222101, E = F * (2 - F), Q = E / (1 - E);

/** Transverse Mercator without scale or offset: metres east of a meridian and north of the equator. */
function mercator(lat, lon, meridian) {
  let turn = lon - meridian;
  if (turn > 180) turn -= 360;
  else if (turn < -180) turn += 360;
  const p = lat * RADIANS, s = Math.sin(p), c = Math.cos(p), t = Math.tan(p) ** 2;
  const n = A / Math.sqrt(1 - E * s * s), h = Q * c * c, l = turn * RADIANS * c;
  const arc = A * ((1 - E / 4 - 3 * E ** 2 / 64 - 5 * E ** 3 / 256) * p
    - (3 * E / 8 + 3 * E ** 2 / 32 + 45 * E ** 3 / 1024) * Math.sin(2 * p)
    + (15 * E ** 2 / 256 + 45 * E ** 3 / 1024) * Math.sin(4 * p)
    - 35 * E ** 3 / 3072 * Math.sin(6 * p));
  return [
    n * (l + (1 - t + h) * l ** 3 / 6 + (5 - 18 * t + t * t + 72 * h - 58 * Q) * l ** 5 / 120),
    arc + n * Math.tan(p) * (l * l / 2 + (5 - t + 9 * h + 4 * h * h) * l ** 4 / 24
      + (61 - 58 * t + t * t + 600 * h - 330 * Q) * l ** 6 / 720),
  ];
}

/** The place that `mercator` puts at `x` and `y`, found by stepping towards it. */
function unproject(x, y, meridian) {
  let lat = y / A / RADIANS, lon = meridian;
  for (let i = 0; i < 40; i++) {
    const [u, v] = mercator(lat, lon, meridian);
    const dx = x - u, dy = y - v;
    lat += dy / A / RADIANS;
    lon += dx / (A * Math.cos(lat * RADIANS)) / RADIANS;
    if (Math.hypot(dx, dy) < 1e-7) break;
  }
  if (lon > 180) lon -= 360;
  else if (lon < -180) lon += 360;
  return { lat, lon };
}

const SCALE = 0.9993, MERIDIAN = 19, EAST = 500000, NORTH = -5300000;

export function wgs84ToEpsg2180(lon, lat) {
  const [x, y] = mercator(lat, lon, MERIDIAN);
  return [EAST + SCALE * x, NORTH + SCALE * y];
}

export { wgs84ToEpsg2180 as toGrid };

export function epsg2180ToWgs84(easting, northing) {
  const { lat, lon } = unproject((easting - EAST) / SCALE, (northing - NORTH) / SCALE, MERIDIAN);
  return [lon, lat];
}

export function latLonToMeters(lat, lon, origin) {
  const [x, y] = mercator(lat, lon, origin.lon);
  return [x, y - mercator(origin.lat, origin.lon, origin.lon)[1]];
}

export function metersToLatLon(x, y, origin) {
  return unproject(x, y + mercator(origin.lat, origin.lon, origin.lon)[1], origin.lon);
}

export function createProjection({ lat, lon, system = 'local' }) {
  if (!(Math.abs(lat) < 90 && Math.abs(lon) <= 180)) throw new RangeError('Projection: lat and lon must be degrees');
  if (system !== 'local' && system !== 'epsg2180') throw new TypeError('Projection: system must be one of local, epsg2180');
  const origin = { lat, lon };
  if (system === 'local') {
    return {
      system, origin,
      toMeters: p => latLonToMeters(p.lat, p.lon, origin),
      toLatLon: ([x, y]) => metersToLatLon(x, y, origin),
    };
  }
  const gridOrigin = wgs84ToEpsg2180(lon, lat);
  return {
    system, origin, gridOrigin,
    toMeters(p) {
      const [x, y] = wgs84ToEpsg2180(p.lon, p.lat);
      return [x - gridOrigin[0], y - gridOrigin[1]];
    },
    toLatLon([x, y]) {
      const place = epsg2180ToWgs84(x + gridOrigin[0], y + gridOrigin[1]);
      return { lon: place[0], lat: place[1] };
    },
  };
}
