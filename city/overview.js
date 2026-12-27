import { roofFrame, roofProfile } from './roofs.js';

const cross = (a, b, p) => (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);
const area = ring => ring.reduce((s, p, i) => s + cross(ring[0], ring.at(i - 1), p), 0);
const net = rings => rings.reduce((s, ring) => s + area(ring), 0);

function distance(p, a, b) {
  const x = p[0] - a[0], y = p[1] - a[1], u = b[0] - a[0], v = b[1] - a[1];
  const t = Math.max(0, Math.min(1, (x * u + y * v) / (u * u + v * v)));
  return Math.hypot(x - u * t, y - v * t);
}

// Replacing two adjacent edges by their chord must neither cross another
// edge nor sweep away a whole hole. Walls and courtyard walls share this test.
function clear(a, b, c, rings) {
  for (const ring of rings) for (let i = 0; i < ring.length; i++) {
    const p = ring[i], q = ring.at(i - 1);
    if (p === a || p === b || p === c) continue;
    const u = cross(a, b, p), v = cross(b, c, p), w = cross(c, a, p);
    if (!u && !v && !w && distance(p, a, c) > 0) continue;
    if (Math.max(u, v, w) <= 0 || Math.min(u, v, w) >= 0) return false;
    if (q === a || q === c) continue;
    if (w * cross(c, a, q) <= 0 && cross(p, q, a) * cross(p, q, c) <= 0) return false;
  }
  return true;
}

function simplify(ring, rings, tolerance) {
  const source = ring.slice(), original = area(source);
  const links = new Map(source.map((v, i) => [v, i]));
  let sum = original;
  while (ring.length > 4) {
    let pick, best = tolerance;
    for (let i = 0; i < ring.length; i++) {
      const a = ring.at(i - 1), b = ring[i], c = ring[(i + 1) % ring.length];
      const next = sum - cross(a, b, c);
      if (Math.abs(next / original - 1) > 0.18 || distance(b, a, c) > best) continue;
      let error = 0;
      // Measure from all original points, including previously removed ones.
      for (let j = links.get(a) + 1; source[j % source.length] !== c; j++) {
        error = Math.max(error, distance(source[j % source.length], a, c));
        if (error > best) break;
      }
      if (error <= best && clear(a, b, c, rings)) {
        best = error;
        pick = { index: i, next };
        if (!best) break;
      }
    }
    if (!pick) break;
    ring.splice(pick.index, 1);
    sum = pick.next;
  }
}

/** A pitched roof on four edges can be covered without a triangle fan
 * through each hip. Fit only shallow returns along the true roof axes. */
function rectangle(volume, tolerance) {
  const { shell, profile: { frame: { ux, uy } } } = volume;
  const { u0, u1, v0, v1, width, span } = roofFrame(shell, undefined, false, { axis: [ux, uy] });
  if (2 * width * span > area(shell) * 1.18) return;
  const ring = [[u0, v0], [u1, v0], [u1, v1], [u0, v1]].map(([u, v]) => [ux * u - uy * v, uy * u + ux * v]);
  const near = (a, b) => a.every(p => b.some((q, i) => distance(p, q, b.at(i - 1)) <= tolerance));
  if (near(ring, shell) && near(shell, ring)) return ring;
}

/** Bounded overview simplification. Keep the source, ridge, elevations,
 * picking geometry and lighting geometry unchanged. Never drop a ring. */
export function overviewVolume(volume, tolerance, style) {
  const { rings, building, profile, base } = volume;
  if (!tolerance || !building.layout || rings.reduce((s, r) => s + r.length, 0) > 512) return volume;
  const coarse = rings.map(r => r.slice());
  const rect = rings.length === 1 && rings[0].length >= 4 && rectangle(volume, tolerance);
  if (rect) coarse[0] = rect;
  else for (const ring of coarse) simplify(ring, coarse, tolerance);
  if (Math.abs(net(coarse) / net(rings) - 1) > 0.18) return volume;
  const shell = coarse[0];
  const roof = profile.wings ? roofProfile(shell, building, style, base, coarse) : profile;
  return { ...volume, shell, rings: coarse, profile: roof };
}
