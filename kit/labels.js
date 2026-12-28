import { clamp } from './shape.js';

const SLOPE = 0.3, AWAY = 0.5, HOLD = 0.35;
const CHORD = 0.9;

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const unit = v => { const l = Math.hypot(...v); return [v[0] / l, v[1] / l, v[2] / l]; };

/** Column-major matrix of 16 numbers. Depth runs from 0 at the near plane to 1 at the far plane. */
export function viewProjection({ eye, target, up = [0, 0, 1], fovY, near, far }, aspect) {
  const ahead = unit(sub(target, eye)), right = unit(cross(ahead, up)), top = cross(right, ahead);
  const h = 1 / Math.tan(fovY / 2), w = h / aspect, r = far / (near - far);
  const x = -dot(right, eye), y = -dot(top, eye), z = dot(ahead, eye);
  return [0, 1, 2].flatMap(i => [w * right[i], h * top[i], -r * ahead[i], ahead[i]])
    .concat(w * x, h * y, r * z + r * near, -z);
}

function toClip(m, [x, y, z = 0]) {
  const p = [0, 1, 2, 3].map(i => m[i] * x + m[i + 4] * y + m[i + 8] * z + m[i + 12]);
  return p.every(Number.isFinite) ? p : undefined;
}

function sides([x, y, z, w], { width, height }, margin) {
  const depth = [z, w - z, w - 1e-9];
  if (margin === Infinity) return depth;
  const a = (1 + 2 * margin / width) * w, b = (1 + 2 * margin / height) * w;
  return [...depth, a - x, a + x, b - y, b + y];
}

const toScreen = ([x, y, z, w], { width, height }) =>
  ({ x: (x / w + 1) / 2 * width, y: (1 - y / w) / 2 * height, depth: z / w, w });

/**
 * Pixels from the top left. Returns undefined outside the depth range or more than `margin` pixels off screen.
 */
export function projectPoint(matrix, point, viewport, margin = 0) {
  const p = toClip(matrix, point);
  return p && sides(p, viewport, margin).every(d => d >= 0) ? toScreen(p, viewport) : undefined;
}

/**
 * Clips to the view. Each screen point's `at` is the fractional
 * input index, so 2.25 lies a quarter of the way from point 2 to 3.
 */
export function projectPath(matrix, points, viewport, margin = 0) {
  const runs = [];
  let run, a, from;
  points.forEach((point, n) => {
    const b = toClip(matrix, point), to = b && sides(b, viewport, margin);
    let start = 0, end = 1;
    if (a && b) for (let k = 0; k < to.length; k++) {
      if (from[k] < 0 && to[k] < 0) end = -1;
      else if (from[k] < 0) start = Math.max(start, from[k] / (from[k] - to[k]));
      else if (to[k] < 0) end = Math.min(end, from[k] / (from[k] - to[k]));
    }
    if (a && b && start < end) {
      const along = t => ({ ...toScreen(t === 0 ? a : t === 1 ? b : a.map((v, i) => v + (b[i] - v) * t), viewport), at: n - 1 + t });
      if (!run || start > 0) runs.push(run = [along(start)]);
      run.push(along(end));
      if (end < 1) run = undefined;
    } else run = undefined;
    a = b;
    from = to;
  });
  return runs;
}

/** Equivalent text orientation in (−π/2, π/2] radians. */
export function readableAngle(angle) {
  angle %= Math.PI;
  if (angle <= -Math.PI / 2) return angle + Math.PI;
  return angle > Math.PI / 2 ? angle - Math.PI : angle;
}

function measured(run) {
  const points = [], sums = [];
  for (const p of run) {
    const last = points.at(-1), d = last ? Math.hypot(p.x - last.x, p.y - last.y) : 0;
    if (last && !(d > 1e-6)) continue;
    points.push(p);
    sums.push((sums.at(-1) ?? 0) + d);
  }
  return { points, sums, total: sums.at(-1) ?? 0 };
}

function after(sums, s) {
  let low = 1, high = sums.length - 1;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (sums[middle] < s) low = middle + 1;
    else high = middle;
  }
  return low;
}

function pointAt({ points, sums }, s) {
  const i = after(sums, s), a = points[i - 1], b = points[i];
  const t = clamp((s - sums[i - 1]) / (sums[i] - sums[i - 1]));
  const u = t * a.w / (t * a.w + (1 - t) * b.w);
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, at: a.at + (b.at - a.at) * u };
}

function lengthAt({ points, sums }, at) {
  if (!(at >= points[0].at && at <= points.at(-1).at)) return;
  const i = Math.max(1, points.findIndex(p => p.at >= at)), a = points[i - 1], b = points[i];
  const u = (at - a.at) / (b.at - a.at);
  return sums[i - 1] + (sums[i] - sums[i - 1]) * u * b.w / (u * b.w + (1 - u) * a.w);
}

/** Ranks label positions on `projectPath` runs at least half a label width apart. Dimensions are in pixels. */
export function labelSegments(runs, { width, height, bend = height / 2, slope = Math.PI / 2, focus, previous, limit = 6 }) {
  if (!(width > 0 && height > 0)) throw new RangeError('label size must be positive');
  const found = [];
  for (const run of runs) {
    const line = measured(run), { points, sums, total } = line, room = total - width;
    if (!(room >= 0)) continue;
    const steps = Math.min(64, Math.ceil(room / (width / 4))), starts = [];
    for (let i = 0; i <= steps; i++) starts.push(steps ? room * i / steps : 0);
    for (const s of sums) starts.push(s, s - width);
    const kept = previous && lengthAt(line, previous.at);
    const tried = starts.filter(s => s >= 0 && s <= room).sort((a, b) => a - b)
      .filter((s, i, all) => i === 0 || Math.floor(s / width * 32) !== Math.floor(all[i - 1] / width * 32));
    tried.push(room / 2);
    if (kept !== undefined) tried.push(clamp(kept - width / 2, 0, room));
    tried.forEach((s, n) => {
      const a = pointAt(line, s), b = pointAt(line, s + width), middle = pointAt(line, s + width / 2);
      const chord = Math.hypot(b.x - a.x, b.y - a.y);
      if (chord < CHORD * width) return;
      const angle = readableAngle(Math.atan2(b.y - a.y, b.x - a.x));
      if (Math.abs(angle) > slope) return;
      const nx = -(b.y - a.y) / chord, ny = (b.x - a.x) / chord;
      let low = 0, high = 0;
      for (let i = after(sums, s); i < points.length && sums[i] < s + width; i++) {
        const off = (points[i].x - a.x) * nx + (points[i].y - a.y) * ny;
        low = Math.min(low, off);
        high = Math.max(high, off);
      }
      const off = (low + high) / 2, half = (high - low) / 2;
      if (half > bend) return;
      const x = (a.x + b.x) / 2 + nx * off, y = (a.y + b.y) / 2 + ny * off;
      const away = focus ? Math.hypot(x - focus[0], y - focus[1]) : Math.abs(s - room / 2);
      const cost = (bend > 0 ? half / bend : 0) + SLOPE * Math.abs(angle) / (Math.PI / 2) + AWAY * away / (away + width)
        - (kept !== undefined && n === tried.length - 1 ? HOLD : 0);
      found.push({ x, y, angle, width, height, at: middle.at, bend: half, cost });
    });
  }
  const best = [];
  for (const place of found.sort((a, b) => a.cost - b.cost)) {
    if (best.length >= limit) break;
    if (best.every(p => Math.hypot(p.x - place.x, p.y - place.y) >= width / 2)) best.push(place);
  }
  return best;
}

/** The best place of `labelSegments`, or undefined when the text fits nowhere. */
export const labelSegment = (runs, options) => labelSegments(runs, { ...options, limit: 1 })[0];

function reach({ width, height, angle = 0 }) {
  const c = Math.abs(Math.cos(angle)), s = Math.abs(Math.sin(angle));
  return [(width * c + height * s) / 2, (width * s + height * c) / 2];
}

/** Compares rotated boxes with a pixel gap. Touching edges alone do not overlap. */
export function labelsOverlap(a, b, gap = 0) {
  const dx = b.x - a.x, dy = b.y - a.y, p = reach(a), q = reach(b);
  if (Math.abs(dx) >= p[0] + q[0] + gap || Math.abs(dy) >= p[1] + q[1] + gap) return false;
  const turn = (b.angle ?? 0) - (a.angle ?? 0), c = Math.abs(Math.cos(turn)), s = Math.abs(Math.sin(turn));
  const parted = (one, other) => {
    const x = Math.cos(one.angle ?? 0), y = Math.sin(one.angle ?? 0);
    return Math.abs(dx * x + dy * y) >= (one.width + other.width * c + other.height * s) / 2 + gap
      || Math.abs(dy * x - dx * y) >= (one.height + other.width * s + other.height * c) / 2 + gap;
  };
  return !parted(a, b) && !parted(b, a);
}

/** Takes the first free position by descending priority. Ties favour previous labels, then input order. */
export function layoutLabels(labels, { viewport, gap = 2, blocked = [], previous = [] } = {}) {
  const shown = new Set(previous), taken = [...blocked], placed = [], ids = new Set();
  const order = labels.map((label, index) => ({ label, index, priority: label.priority ?? 0, held: shown.has(label.id) ? 1 : 0 }))
    .sort((a, b) => b.priority - a.priority || b.held - a.held || a.index - b.index);
  const free = box => {
    const [w, h] = reach(box);
    if (![box.x, box.y, w, h].every(Number.isFinite)) return false;
    if (viewport && !(box.x >= w && box.x <= viewport.width - w && box.y >= h && box.y <= viewport.height - h)) return false;
    return !taken.some(other => labelsOverlap(box, other, gap));
  };
  for (const { label } of order) {
    if (ids.has(label.id)) continue;
    const { id, width, height } = label;
    for (const [place, { x, y, angle = 0 }] of label.places.entries()) {
      const box = { id, x, y, angle, width, height, place };
      if (!free(box)) continue;
      taken.push(box);
      placed.push(box);
      ids.add(id);
      break;
    }
  }
  return placed;
}
