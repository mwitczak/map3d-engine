/** The meshes would need more indices than `limit`. */
export class GeometryLimitError extends RangeError {}

/** Most indices of one call unless `limit` says otherwise, and of the windows of one wall. */
export const MAX_INDICES = 6_000_000;

export const surface = (id, material) => ({ id, material, vertices: [], indices: [] });

/** Two triangles over four corners in order. */
export function quad(mesh, a, b, c, d) {
  const i = mesh.vertices.length;
  mesh.vertices.push(a, b, c, d);
  mesh.indices.push(i, i + 1, i + 2, i, i + 2, i + 3);
}

const lerp = (a, b, t) => (t === 1 ? b : a + (b - a) * t);

/** Cuts a ring where `plane` equals `edge` into the part below and the part above. */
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

/** 32-bit FNV-1a over the UTF-16 units of a text. */
export function hash(text) {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return h >>> 0;
}

/** Takes indices from what is left of the limit. `where` names the building that needs them. */
export function spend(budget, indices) {
  budget.left -= indices;
  if (budget.left < 0) throw new GeometryLimitError(`${budget.where}: more indices than the limit`);
}
