// Orthographic east/north on the ellipsoid at a fixed observer. Work in metres
// relative to that tangent plane, preserving the surveyed vertical scale.
export const rad = Math.PI / 180;
const a = 6378137, f = 1 / 298.257223563, b = a * (1 - f), e2 = f * (2 - f);
const { sin, cos, tan, sqrt, atan2, hypot } = Math;

export function tangent(lat, lon) {
  const phi = lat * rad, c = cos(phi), s = sin(phi);
  const nu = a / sqrt(1 - e2 * s * s);
  const ox = nu * c, oz = nu * (1 - e2) * s;
  const aa = 1 / (a * a), bb = 1 / (b * b), A = c*c*aa + s*s*bb;
  const k = c*c*bb + s*s*aa;
  function drop(x, y) {
    // Short root of the intersection of the local vertical through (x,y)
    // with the reference ellipsoid. Avoid subtracting two Earth radii.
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

// Polish national grid, EPSG:2180 (GRS80 transverse Mercator). East first.
export function national(lat, lon) {
  const p = lat*rad, e = 0.00669438002290;
  const n = a / sqrt(1 - e * sin(p)**2), t = tan(p)**2, c = e/(1-e) * cos(p)**2;
  const u = (lon-19)*rad*cos(p), v = u*u;
  const m = a*((1-e/4-3*e**2/64-5*e**3/256)*p -
    (3*e/8+3*e**2/32+45*e**3/1024)*sin(2*p) +
    (15*e**2/256+45*e**3/1024)*sin(4*p) - 35*e**3/3072*sin(6*p));
  const x = n*u*(1+v*((1-t+c)/6+v*(5-18*t+t*t+72*c-58*e/(1-e))/120));
  const y = m + n*tan(p)*v*(0.5+v*((5-t+9*c+4*c*c)/24+v*(61-58*t+t*t+600*c-330*e/(1-e))/720));
  return [500000+0.9993*x, -5300000+0.9993*y];
}
