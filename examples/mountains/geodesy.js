import { toGrid } from '../../osm/index.js';

// Local coordinates are east and north in metres on the observer's tangent plane.
export const rad = Math.PI / 180;
const a = 6378137, f = 1 / 298.257223563, b = a * (1 - f), e2 = f * (2 - f);
const { sin, cos, sqrt, atan2, hypot } = Math;

export function tangent(lat, lon) {
  const phi = lat * rad, c = cos(phi), s = sin(phi);
  const nu = a / sqrt(1 - e2 * s * s);
  const ox = nu * c, oz = nu * (1 - e2) * s;
  const aa = 1 / (a * a), bb = 1 / (b * b), A = c*c*aa + s*s*bb;
  const k = c*c*bb + s*s*aa;
  function drop(x, y) {
    const C = x*x*aa + y*y*k;
    const B = nu*aa + y*s*c*(bb-aa);
    return C / (B + sqrt(B*B - A*C));
  }
  function geographic(x, y) {
    const z = -drop(x, y), X = ox - s*y + c*z, Z = oz + c*y + s*z;
    return [atan2(Z, (1-e2)*hypot(X,x)) / rad, lon + atan2(x, X) / rad];
  }
  function toPlane(latitude, longitude) {
    const p = latitude * rad, l = (longitude-lon) * rad;
    const n = a / sqrt(1 - e2 * sin(p)**2);
    return [n*cos(p)*sin(l), (n*(1-e2)*sin(p)-oz)*c - (n*cos(p)*cos(l)-ox)*s];
  }
  return { toPlane, geographic, drop };
}

// Returns easting first in the Polish national grid (EPSG:2180).
export function national(lat, lon) {
  return toGrid(lon, lat);
}
