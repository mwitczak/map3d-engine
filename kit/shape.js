/** The seed determines a repeatable sequence in [0, 1). */
export function random(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let h = Math.imul(state ^ (state >>> 15), state | 1);
    h ^= h + Math.imul(h ^ (h >>> 7), h | 61);
    return ((h ^ (h >>> 14)) >>> 0) / 4294967296;
  };
}

export const clamp = (v, low = 0, high = 1) => Math.min(high, Math.max(low, v));
export const mix = (a, b, t) => a + (b - a) * t;
export function step(low, high, v) {
  const t = clamp((v - low) / (high - low));
  return t * t * (3 - 2 * t);
}

/** A value moved into [0, length), such as an angle into one turn. */
export const wrap = (v, length = Math.PI * 2) => ((v % length) + length) % length;

/** Smooth value noise around zero, about -1 to 1. */
export function noise(seed) {
  const corner = (x, y) => {
    let h = Math.imul(x, 0x8da6b343) ^ Math.imul(y, 0xd8163841) ^ seed;
    h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
    h = Math.imul(h ^ (h >>> 12), 0x297a2d39);
    return ((h ^ (h >>> 15)) >>> 0) / 2147483648 - 1;
  };
  const single = (x, y) => {
    const i = Math.floor(x), j = Math.floor(y);
    const fx = x - i, fy = y - j;
    const u = fx * fx * (3 - 2 * fx), v = fy * fy * (3 - 2 * fy);
    const a = corner(i, j), b = corner(i + 1, j);
    const c = corner(i, j + 1), d = corner(i + 1, j + 1);
    const lo = a + (b - a) * u, hi = c + (d - c) * u;
    return lo + (hi - lo) * v;
  };
  return (x, y, octaves = 3) => {
    let sum = 0, gain = 0.55;
    for (let i = 0; i < octaves; i++, gain *= 0.5) {
      sum += gain * single(x, y);
      const nx = x * 1.6 - y * 1.2 + 17.3;
      y = x * 1.2 + y * 1.6 - 9.1;
      x = nx;
    }
    return sum;
  };
}

/** Returns the shortest ground distance to the finite segment. */
export function toSegment(x, y, a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const t = clamp(((x - a[0]) * dx + (y - a[1]) * dy) / (dx * dx + dy * dy || 1));
  return Math.hypot(x - a[0] - dx * t, y - a[1] - dy * t);
}

/** Whether a point lies in a closed ring, by the even-odd rule. */
export function inside(ring, x, y) {
  let odd = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i], b = ring[j];
    if (a[1] > y !== b[1] > y && x < a[0] + (y - a[1]) / (b[1] - a[1]) * (b[0] - a[0])) odd = !odd;
  }
  return odd;
}

/** Cut a convex polygon along field zero. Returns the parts above and below it. */
export function cut(polygon, field) {
  const n = polygon.length;
  const above = [], below = [];
  if (!n) return [above, below];
  const values = new Array(n);
  for (let i = 0; i < n; i++) values[i] = field(polygon[i]);
  for (let i = 0; i < n; i++) {
    const j = i + 1 === n ? 0 : i + 1;
    const p = polygon[i], q = polygon[j];
    const a = values[i], b = values[j];
    if (a > 0) above.push(p);
    else below.push(p);
    if ((a > 0) !== (b > 0)) {
      const t = a / (a - b);
      let point;
      if (p.length === 3) {
        point = [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t, p[2] + (q[2] - p[2]) * t];
      } else {
        point = new Array(p.length);
        for (let k = 0; k < p.length; k++) point[k] = p[k] + (q[k] - p[k]) * t;
      }
      above.push(point);
      below.push(point);
    }
  }
  return [above, below];
}

export const part = (shape, material, center, size, extra = {}) => ({
  shape, material, center, size, yaw: 0, tilt: 0, repeat: 1, taper: 1, ...extra,
});

/** Collects triangles by material and turns them into engine meshes. */
export class Shapes {
  groups = new Map();

  /** The optional blend pairs a material with one weight from 0 to 1 per point. */
  polygon(material, points, blend) {
    if (points.length < 3) return;
    const [under, weights] = blend && blend[0] !== material && blend[1].some(w => w > 0) ? blend : [];
    const key = under === undefined ? material : material + '>' + under;
    let group = this.groups.get(key);
    if (!group) this.groups.set(key, group = { material, vertices: [], indices: [], ...under !== undefined && { blend: { material: under, weights: [] } } });
    const first = group.vertices.length;
    if (weights) group.blend.weights.push(...weights);
    for (const p of points) group.vertices.push([p[0], p[1], p[2]]);
    for (let i = 2; i < points.length; i++) group.indices.push(first, first + i - 1, first + i);
  }

  /** Orients the polygon front away from the reference point. */
  facing(material, points, behind) {
    const [a, b] = points, c = points.at(-1);
    const u = b.map((v, i) => v - a[i]), v = c.map((w, i) => w - a[i]), out = a.map((w, i) => w - behind[i]);
    const side = out[0] * (u[1] * v[2] - u[2] * v[1]) + out[1] * (u[2] * v[0] - u[0] * v[2]) + out[2] * (u[0] * v[1] - u[1] * v[0]);
    this.polygon(material, side < 0 ? [...points].reverse() : points);
  }

  /** A box in a local frame. The frame maps local metres to the world. */
  box(material, frame, [x, y, z], [w, d, h]) {
    const p = (i, j, k) => frame(x + w * (i - 0.5), y + d * (j - 0.5), z + h * (k - 0.5));
    this.polygon(material, [p(0, 0, 1), p(1, 0, 1), p(1, 1, 1), p(0, 1, 1)]);
    this.polygon(material, [p(0, 0, 0), p(0, 1, 0), p(1, 1, 0), p(1, 0, 0)]);
    this.polygon(material, [p(0, 0, 0), p(1, 0, 0), p(1, 0, 1), p(0, 0, 1)]);
    this.polygon(material, [p(1, 0, 0), p(1, 1, 0), p(1, 1, 1), p(1, 0, 1)]);
    this.polygon(material, [p(1, 1, 0), p(0, 1, 0), p(0, 1, 1), p(1, 1, 1)]);
    this.polygon(material, [p(0, 1, 0), p(0, 0, 0), p(0, 0, 1), p(0, 1, 1)]);
  }

  meshes(name) {
    return [...this.groups].map(([key, mesh]) => ({ id: name + '/' + key, ...mesh }));
  }
}

/** Local X and Y turned by yaw and moved to a place in the world. */
export function frame(at, yaw) {
  const c = Math.cos(yaw), s = Math.sin(yaw);
  return (x, y, z) => [at[0] + x * c - y * s, at[1] + x * s + y * c, at[2] + z];
}
