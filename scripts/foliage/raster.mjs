// Draws a plant from one direction without perspective, into cover, colour, facing and depth.
import { add, clamp, cross, dot, hash, mix, sub, unit } from './math.mjs';

/** The view towards a direction. Both ends of the engine follow this rule: right, up and towards the eye. */
export function frame(dir) {
  const right = Math.abs(dir[0]) + Math.abs(dir[1]) < 1e-6 ? [1, 0, 0] : unit(cross([0, 0, 1], dir));
  return { right, up: cross(dir, right), dir };
}
/** Half extents of an upright cylinder in such a view: across, upwards and towards the eye. */
export function extent([radius, half], dir) {
  const flat = Math.sqrt(Math.max(0, 1 - dir[2] * dir[2]));
  return [radius, half * flat + radius * dir[2], radius * flat + half * dir[2]];
}
/** All directions of an atlas in the order of its pictures. */
export function directions(n) {
  const out = [];
  for (let j = -n; j <= n; j++) for (let i = -n; i <= n; i++) if (Math.abs(i) + Math.abs(j) <= n) out.push(unit([i, j, n - Math.abs(i) - Math.abs(j)]));
  return out;
}

const oct = n => {
  const l = Math.abs(n[0]) + Math.abs(n[1]) + Math.abs(n[2]), [x, y] = [n[0] / l, n[1] / l];
  const fold = (a, b) => (1 - Math.abs(b)) * (a < 0 ? -1 : 1);
  return n[2] < 0 ? [fold(x, y), fold(y, x)] : [x, y];
};
export const byte = v => clamp(Math.round(v * 255), 0, 255);

/** How open each place of the crown lies to the sky, on a grid over the box around the plant. */
export function openness(list, box) {
  const n = 20, fill = new Float64Array(n * n * n), [radius, half] = box;
  const cell = p => [(p[0] / radius * 0.5 + 0.5) * n, (p[1] / radius * 0.5 + 0.5) * n, p[2] / (2 * half) * n];
  const index = c => (c.every(v => v >= 0 && v < n) ? (Math.floor(c[2]) * n + Math.floor(c[1])) * n + Math.floor(c[0]) : -1);
  for (const c of list) for (let k = 0; k < 9; k++) {
    const p = add(add(c.at, c.x, (k % 3 - 1) * 0.3 * c.size[0]), c.y, (Math.floor(k / 3) - 1) * 0.3 * c.size[1]), i = index(cell(p));
    if (i >= 0) fill[i] += c.size[0] * c.size[1] / 9;
  }
  // Metres of leaves to a cubic metre of crown dim the light along a ray.
  const room = (2 * radius / n) ** 2 * (2 * half / n), step = 2 * radius / n;
  const rays = [[0, 0, 1]];
  for (let k = 0; k < 8; k++) rays.push(unit([[1, 0.7, 0, -0.7, -1, -0.7, 0, 0.7][k], [0, 0.7, 1, 0.7, 0, -0.7, -1, -0.7][k], k % 2 ? 1.3 : 0.6]));
  const total = rays.reduce((s, r) => s + r[2], 0), known = new Map();
  return p => {
    const start = cell(p), key = index(start.map(v => clamp(v, 0, n - 0.01)));
    if (known.has(key)) return known.get(key);
    const middle = [((key % n) + 0.5) / n * 2 * radius - radius, ((Math.floor(key / n) % n) + 0.5) / n * 2 * radius - radius, (Math.floor(key / n / n) + 0.5) / n * 2 * half];
    let light = 0;
    for (const r of rays) {
      let thick = 0;
      for (let k = 1; k < n; k++) { const i = index(cell(add(middle, r, k * step))); if (i < 0) break; thick += fill[i] / room * step; }
      light += r[2] / (1 + 0.45 * thick * thick * 0.5 + 0.35 * thick);
    }
    known.set(key, light / total);
    return light / total;
  };
}

/**
 * One picture of `side` pixels. `masks` are sprays of `maskSide` pixels. Gives four arrays of numbers per pixel:
 * leaf cover, wood cover, tone, two of the facing, leaf depth, openness and wood depth.
 */
export function draw({ list, wood, box, middle, outward, open }, dir, side, masks, maskSide, fine = 4) {
  const { right, up } = frame(dir), [across, high, deep] = extent(box, dir), n = side * fine, centre = [0, 0, box[1]];
  const leaf = new Int32Array(n * n).fill(-1), leafDepth = new Float64Array(n * n).fill(-2), stem = new Float64Array(n * n).fill(-2), local = new Float32Array(n * n * 2);
  const place = p => { const d = sub(p, centre); return [(dot(d, right) / across * 0.5 + 0.5) * n, (0.5 - dot(d, up) / high * 0.5) * n, dot(d, dir) / deep]; };
  list.forEach((c, k) => {
    const o = place(c.at), px = place(add(c.at, c.x)), py = place(add(c.at, c.y));
    const a = [px[0] - o[0], px[1] - o[1], px[2] - o[2]].map(v => v * c.size[0]), b = [py[0] - o[0], py[1] - o[1], py[2] - o[2]].map(v => v * c.size[1]);
    const area = a[0] * b[1] - a[1] * b[0];
    // A card that is seen from its edge shows nothing.
    if (Math.abs(area) < 0.08 * c.size[0] * c.size[1] * (n / across * 0.5) * (n / high * 0.5)) return;
    const reach = i => 0.5 * (Math.abs(a[i]) + Math.abs(b[i]));
    const [x0, x1] = [clamp(Math.floor(o[0] - reach(0)), 0, n), clamp(Math.ceil(o[0] + reach(0)), 0, n)], [y0, y1] = [clamp(Math.floor(o[1] - reach(1)), 0, n), clamp(Math.ceil(o[1] + reach(1)), 0, n)];
    const mask = masks[c.mask];
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
      const [dx, dy] = [x + 0.5 - o[0], y + 0.5 - o[1]], s = (dx * b[1] - dy * b[0]) / area, t = (a[0] * dy - a[1] * dx) / area;
      if (Math.abs(s) >= 0.5 || Math.abs(t) >= 0.5) continue;
      const m = 4 * (Math.floor((0.5 - s) * maskSide) * maskSide + Math.floor((t + 0.5) * maskSide)), i = y * n + x, z = o[2] + a[2] * s + b[2] * t, chance = hash(x, y, k) * 255;
      if (mask[m + 1] > chance && z > stem[i]) stem[i] = z;
      if (mask[m] > chance && z > leafDepth[i]) { leafDepth[i] = z; leaf[i] = k; local[2 * i] = mask[m + 2] / 127.5 - 1; local[2 * i + 1] = mask[m + 3] / 127.5 - 1; }
    }
  });
  for (const [k, w] of wood.entries()) {
    const a = place(w.a), b = place(w.b), d = [b[0] - a[0], b[1] - a[1]], square = Math.max(1e-9, d[0] * d[0] + d[1] * d[1]);
    const scale = n / across * 0.5, r = Math.max(w.ra, w.rb) * scale + 1;
    const [x0, x1] = [clamp(Math.floor(Math.min(a[0], b[0]) - r), 0, n), clamp(Math.ceil(Math.max(a[0], b[0]) + r), 0, n)], [y0, y1] = [clamp(Math.floor(Math.min(a[1], b[1]) - r), 0, n), clamp(Math.ceil(Math.max(a[1], b[1]) + r), 0, n)];
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
      const t = clamp(((x + 0.5 - a[0]) * d[0] + (y + 0.5 - a[1]) * d[1]) / square, 0, 1), own = mix(w.ra, w.rb, t) * scale;
      const u = x + 0.5 - a[0] - d[0] * t, v = y + 0.5 - a[1] - d[1] * t, wide = Math.max(own, 0.5), i = y * n + x;
      // Wood that is thinner than a sample covers only some of them.
      if (u * u + v * v < wide * wide && hash(x, y, k + 5000) < own / wide) stem[i] = Math.max(stem[i], mix(a[2], b[2], t) + mix(w.ra, w.rb, t) / deep);
    }
  }
  const facing = list.map(c => { const f = unit(cross(c.y, c.x)), s = dot(f, dir) < 0 ? -1 : 1; return f.map(v => v * s); });
  const out = new Float64Array(side * side * 9);
  for (let y = 0; y < side; y++) for (let x = 0; x < side; x++) {
    let leaves = 0, woods = 0, tone = 0, depth = 0, back = 0, light = 0, normal = [0, 0, 0];
    for (let v = 0; v < fine; v++) for (let u = 0; u < fine; u++) {
      const i = (y * fine + v) * n + x * fine + u;
      if (stem[i] > -2) { woods++; back += stem[i]; }
      if (leaf[i] < 0) continue;
      const c = list[leaf[i]], z = leafDepth[i];
      const p = add(add(add(centre, right, ((x * fine + u + 0.5) / n * 2 - 1) * across), up, (1 - (y * fine + v + 0.5) / n * 2) * high), dir, z * deep);
      leaves++;
      depth += z;
      tone += c.tone;
      light += open(p);
      const round = [0, 1, 2].map(k => (p[k] - middle[k]) / outward[k]);
      const own = add(add(facing[leaf[i]], c.y, local[2 * i] * 0.6), c.x, local[2 * i + 1] * 0.6);
      normal = add(normal, unit(add(round, own, 0.4)));
    }
    const o = 9 * (y * side + x), k = Math.max(1, leaves), e = oct(unit(normal));
    out.set([leaves / fine ** 2, woods / fine ** 2, tone / k, e[0] * 0.5 + 0.5, e[1] * 0.5 + 0.5, depth / k * 0.5 + 0.5, light / k, woods ? back / woods * 0.5 + 0.5 : 0], o);
  }
  return out;
}
