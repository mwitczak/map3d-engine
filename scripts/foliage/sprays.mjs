// Masks of sprays: a twig that enters at the bottom in the middle, with its leaves or needles.
import { clamp, cos, hash, mix, random, sin } from './math.mjs';

/** Strokes and leaves in a square from 0 to 1, with Y upwards. */
function shapes({ kind, seed, shoots, spread = 0.13, leaf, leaves, droop = 0, full = 1, twig: thick = [0.012, 0.007, 0.004], stray = 0, ends = 0 }) {
  const next = random(seed), twigs = [], blades = [];
  const twig = (a, turn, length, thick, bend, steps) => {
    const points = [a];
    let [x, y] = a;
    for (let i = 0; i < steps; i++) {
      const t = turn + bend * (i + 0.5) / steps;
      x += sin(t) * length / steps;
      y += cos(t) * length / steps;
      points.push([x, y]);
      twigs.push([points[i], points[i + 1], thick * (1 - 0.7 * i / steps), thick * (1 - 0.7 * (i + 1) / steps)]);
    }
    return points;
  };
  const stem = twig([0.5, 0], (next() - 0.5) * 0.04, 0.8, thick[0], (next() - 0.5) * (0.08 + 0.3 * stray), 6);
  const at = (line, t) => {
    const f = clamp(t, 0, 0.9999) * (line.length - 1), i = Math.floor(f);
    return [mix(line[i][0], line[i + 1][0], f - i), mix(line[i][1], line[i + 1][1], f - i)];
  };
  const turnOf = line => (line.at(-1)[0] - line[0][0]) * 0.25;
  const brush = (line, turn, count) => {
    for (let k = 0; k < count; k++) {
      const even = (k + next()) / count, t = 0.2 + 0.8 * mix(even, 1 - (1 - even) ** 3, ends), side = k % 2 ? 1 : -1, p = at(line, t);
      const [size, wide] = [leaf[0] * (0.7 + 0.5 * next()), leaf[1] * (0.8 + 0.4 * next())];
      const lean = kind === 'needle' ? mix(0.17, 0.05, t) * (0.5 + next()) : 0.06 + 0.2 * next();
      const own = turn + side * lean + (kind === 'needle' ? 0 : droop * (next() - 0.2));
      // Leaves stand off their twig on stalks.
      const stalk = kind === 'needle' ? 0 : size * (0.15 + 0.7 * next());
      blades.push({ at: [p[0] + sin(own) * stalk, p[1] + cos(own) * stalk], turn: own, size, wide, tilt: [next() - 0.5, next() - 0.5], shade: next() });
    }
  };
  for (let i = 0; i < shoots; i++) {
    const t = 0.12 + 0.86 * (i + (0.5 + stray) * next()) / shoots, side = (i % 2 ? 1 : -1) * (stray && next() < 0.3 * stray ? -1 : 1);
    const turn = side * spread * (0.7 - 0.5 * stray + (0.6 + stray) * next()) * mix(1.25, 0.6, t), length = mix(0.5, 0.2, t) * (0.65 - 0.3 * stray + (0.5 + 0.5 * stray) * next());
    const line = twig(at(stem, t), turn, length, thick[1], side * (droop - 0.12 * stray) * next(), 4);
    brush(line, turn, Math.round(leaves * length * full));
    // A second order of twigs, which shows once the leaves are gone.
    for (let k = 0; k < 3; k++) {
      const s = k % 2 ? 1 : -1, own = turn + s * spread * (0.6 + 0.5 * next());
      const small = twig(at(line, 0.3 + 0.2 * k), own, length * 0.4 * (0.6 + 0.6 * next()), thick[2], s * droop, 2);
      brush(small, own, Math.round(leaves * length * 0.4 * full));
    }
  }
  brush(stem.slice(3), turnOf(stem), Math.round(leaves * 0.35 * full));
  return { twigs, blades };
}

/** One mask as leaf cover, twig cover and the way in which its leaves face, X and Y. */
export function spray(recipe, side) {
  const { twigs, blades } = shapes(recipe), fine = 4, n = side * fine;
  const wood = new Uint8Array(n * n), leaf = new Int32Array(n * n).fill(-1);
  const reach = (low, high) => [clamp(Math.floor(low * n), 0, n), clamp(Math.ceil(high * n), 0, n)];
  const visit = (box, draw) => {
    const [x0, x1] = reach(box[0], box[2]), [y0, y1] = reach(box[1], box[3]);
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) draw((x + 0.5) / n, (y + 0.5) / n, (n - 1 - y) * n + x);
  };
  // Nothing may touch the edge, or it would end in a straight cut.
  const within = (x, y) => (Math.abs(x - 0.5) < 0.03 || (2 * x - 1) ** 2 + (2 * y - 1) ** 4 < 0.94) && y > 0;
  for (const [a, b, ra, rb] of twigs) {
    const d = [b[0] - a[0], b[1] - a[1]], square = d[0] * d[0] + d[1] * d[1], r = Math.max(ra, rb);
    visit([Math.min(a[0], b[0]) - r, Math.min(a[1], b[1]) - r, Math.max(a[0], b[0]) + r, Math.max(a[1], b[1]) + r], (x, y, i) => {
      const t = clamp(((x - a[0]) * d[0] + (y - a[1]) * d[1]) / square, 0, 1), own = mix(ra, rb, t);
      const [u, v] = [x - a[0] - d[0] * t, y - a[1] - d[1] * t];
      if (u * u + v * v < own * own && within(x, y)) wood[i] = 1;
    });
  }
  blades.forEach(({ at, turn, size, wide }, k) => {
    const [s, c] = [sin(turn), cos(turn)];
    visit([at[0] - size, at[1] - size, at[0] + size, at[1] + size], (x, y, i) => {
      const [u, v] = [x - at[0], y - at[1]], along = (u * s + v * c) / size, across = Math.abs(u * c - v * s) / wide;
      if (along < 0 || along > 1 || !within(x, y)) return;
      // Widest at two fifths of its length and pointed at its end.
      const half = along < 0.4 ? 1 - (1 - along / 0.4) ** 2 * 0.8 : 1 - ((along - 0.4) / 0.6) ** 2;
      if (across < half && (leaf[i] < 0 || hash(k, leaf[i], 9) < 0.5)) leaf[i] = k;
    });
  });
  const out = new Uint8Array(side * side * 4);
  for (let y = 0; y < side; y++) for (let x = 0; x < side; x++) {
    const sum = [0, 0, 0, 0];
    for (let v = 0; v < fine; v++) for (let u = 0; u < fine; u++) {
      const i = (y * fine + v) * n + x * fine + u;
      sum[1] += wood[i];
      if (leaf[i] < 0) continue;
      const { tilt } = blades[leaf[i]];
      sum[0]++;
      sum[2] += tilt[0];
      sum[3] += tilt[1];
    }
    const o = 4 * (y * side + x), count = Math.max(1, sum[0]);
    out[o] = Math.round(sum[0] / fine ** 2 * 255);
    out[o + 1] = Math.round(sum[1] / fine ** 2 * 255);
    out[o + 2] = Math.round((sum[2] / count * 0.9 * 0.5 + 0.5) * 255);
    out[o + 3] = Math.round((sum[3] / count * 0.9 * 0.5 + 0.5) * 255);
  }
  return out;
}
