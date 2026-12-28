/** The mesh index count would exceed `limit`. */
export class GeometryLimitError extends RangeError {
  get code() { return 'MAP3D_GEOMETRY_LIMIT'; }
}

export const MAX_INDICES = 6_000_000;

export function stationSpan(first, last) {
  return Number.isSafeInteger(first) && Number.isSafeInteger(last) ? last - first : Infinity;
}

export const surface = (id, material) => ({ id, material, vertices: [], indices: [] });

export function quad(mesh, a, b, c, d) {
  const i = mesh.vertices.length;
  mesh.vertices.push(a, b, c, d);
  mesh.indices.push(i, i + 1, i + 2, i, i + 2, i + 3);
}

export const OPEN = 99;

export const reach = away => away === Infinity ? OPEN : Math.min(away, 39.9);

export const creased = (id, material) => ({ ...surface(id, material), creases: [] });

export function hollows(ring) {
  return ring.map((p, i) => {
    const a = ring.at(i - 1), b = ring[(i + 1) % ring.length];
    const ux = p[0] - a[0], uy = p[1] - a[1], vx = b[0] - p[0], vy = b[1] - p[1];
    const u = Math.hypot(ux, uy), v = Math.hypot(vx, vy);
    return u > 0.3 && v > 0.3 && ux * vy - uy * vx < -0.35 * u * v;
  });
}

const lerp = (a, b, t) => (t === 1 ? b : a + (b - a) * t);

export function split(ring, plane, edge) {
  const low = [], high = [];
  let a = ring.at(-1);
  for (const b of ring) {
    const u = plane(a) - edge, v = plane(b) - edge;
    if (u * v < 0) {
      const t = u / (u - v);
      const p = [lerp(a[0], b[0], t), lerp(a[1], b[1], t)];
      low.push(p);
      high.push(p);
    }
    if (v <= 0) low.push(b);
    if (v >= 0) high.push(b);
    a = b;
  }
  return [low, high];
}

export function hash(text) {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return h >>> 0;
}

export function spend(budget, indices) {
  budget.used += indices;
  if (budget.used > budget.limit) throw new GeometryLimitError(`${budget.where}: more indices than the limit`);
}
