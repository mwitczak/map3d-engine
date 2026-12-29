import { clamp, mix, random } from './shape.js';
import { bounds, insideArea, toLine } from './spatial.js';

/** One of `kinds` by weight, for a number in [0,1). Kinds without a weight count as 1. */
export function pick(kinds, value) {
  const weight = kind => Math.max(0, kind.weight ?? 1);
  let rest = value * kinds.reduce((sum, kind) => sum + weight(kind), 0), last;
  for (const kind of kinds) {
    if (!weight(kind)) continue;
    last = kind;
    rest -= weight(kind);
    if (rest < 0) break;
  }
  return last;
}

function local(seed, i, j) {
  let h = Math.imul(i, 0x8da6b343) ^ Math.imul(j, 0xd8163841) ^ Math.imul(seed, 0x9e3779b1);
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
  h = Math.imul(h ^ (h >>> 12), 0x297a2d39);
  return random(h ^ (h >>> 15));
}

const positive = (name, value) => {
  if (!(value > 0 && value < Infinity)) throw new RangeError(name + ' must be positive');
};
const between = (range, t) => typeof range === 'number' ? range : mix(range[0], range[1], t);
const grade = (height, x, y) => Math.hypot(height(x + 0.5, y) - height(x - 0.5, y), height(x, y + 0.5) - height(x, y - 0.5));

function pickWithTotal(kinds, value, total) {
  let rest = value * total, last;
  for (let i = 0; i < kinds.length; i++) {
    const kind = kinds[i];
    const w = Math.max(0, kind.weight ?? 1);
    if (!w) continue;
    last = kind;
    rest -= w;
    if (rest < 0) break;
  }
  return last;
}

function planter({ kinds, density = 1, free, height, steep = Infinity, sink = 0 }) {
  const dynamicKinds = typeof kinds === 'function';
  const dynamicDensity = typeof density === 'function';
  let totalWeight = 0;
  if (!dynamicKinds) {
    for (let i = 0; i < kinds.length; i++) totalWeight += Math.max(0, kinds[i].weight ?? 1);
  }
  return (x, y, next) => {
    const chance = next(), choice = next(), size = next(), broad = next(), turn = next(), variation = next();
    if (chance >= (dynamicDensity ? density(x, y) : density)) return;
    const kind = dynamicKinds ? pick(kinds(x, y), choice) : pickWithTotal(kinds, choice, totalWeight);
    if (!kind || (free && !free([x, y], kind.room ?? 0))) return;
    const z = height ? height(x, y) : 0;
    if (!Number.isFinite(z) || (height && steep < Infinity && !(grade(height, x, y) <= steep))) return;
    const tall = between(kind.scale ?? 1, size), wide = tall * between(kind.broad ?? 1, broad);
    return { model: kind.model, at: [x, y, z - sink], yaw: turn * Math.PI * 2, scale: [wide, wide, tall], variation };
  };
}

/** At most one plant per grid cell. Adjacent boxes yield the same plants as their union. */
export function scatter(options) {
  const { area, spacing, apart = 0, jitter = 0.8, seed = 0 } = options;
  positive('spacing', spacing);
  if (!(apart >= 0 && apart < Infinity)) throw new RangeError('apart must not be negative');
  if (!area?.[0]?.length && !options.box) throw new RangeError('A scatter needs an area or a box');
  const all = [-Infinity, -Infinity, Infinity, Infinity];
  const outline = area ? bounds(area[0]) : all, box = options.box ?? all;
  const low = [0, 1].map(k => Math.max(outline[k], box[k])), high = [2, 3].map(k => Math.min(outline[k], box[k]));
  if (![...low, ...high].every(Number.isFinite)) throw new RangeError('A scatter needs finite bounds');

  const plant = planter(options), shift = clamp(jitter);
  const iMin = Math.floor(low[0] / spacing), iMax = Math.floor(high[0] / spacing);
  const jMin = Math.floor(low[1] / spacing), jMax = Math.floor(high[1] / spacing);
  const plants = [];

  if (!apart) {
    for (let j = jMin; j <= jMax; j++) {
      for (let i = iMin; i <= iMax; i++) {
        const next = local(seed, i, j);
        const x = (i + 0.5 + shift * (next() - 0.5)) * spacing;
        const y = (j + 0.5 + shift * (next() - 0.5)) * spacing;
        next(); // rank
        if (area && !insideArea(area, x, y)) continue;
        const found = plant(x, y, next);
        if (!found || x < box[0] || x >= box[2] || y < box[1] || y >= box[3]) continue;
        plants.push(found);
      }
    }
    return plants;
  }

  const cells = new Map();
  const cellKey = (i, j) => i >= -0x2000000 && i < 0x2000000 && j >= -0x2000000 && j < 0x2000000
    ? i * 0x4000000 + j
    : i + ':' + j;
  const candidate = (i, j) => {
    const k = cellKey(i, j);
    if (cells.has(k)) return cells.get(k);
    const next = local(seed, i, j);
    const x = (i + 0.5 + shift * (next() - 0.5)) * spacing, y = (j + 0.5 + shift * (next() - 0.5)) * spacing, rank = next();
    const found = !area || insideArea(area, x, y) ? plant(x, y, next) : undefined;
    const result = found && { plant: found, x, y, rank, i, j };
    cells.set(k, result);
    return result;
  };
  const before = (a, b) => (a.rank - b.rank || a.j - b.j || a.i - b.i) < 0;
  const reach = Math.ceil(apart / spacing);
  const crowded = own => {
    for (let j = own.j - reach; j <= own.j + reach; j++) for (let i = own.i - reach; i <= own.i + reach; i++) {
      if (i === own.i && j === own.j) continue;
      const other = candidate(i, j);
      if (other && before(other, own) && Math.hypot(other.x - own.x, other.y - own.y) < apart) return true;
    }
    return false;
  };

  for (let j = jMin; j <= jMax; j++) {
    for (let i = iMin; i <= iMax; i++) {
      const own = candidate(i, j);
      if (!own || own.x < box[0] || own.x >= box[2] || own.y < box[1] || own.y >= box[3]) continue;
      if (!crowded(own)) plants.push(own.plant);
    }
  }
  return plants;
}

/** Plants in rows along a line, at equal distances measured on the line. */
export function alley(options) {
  const { line, spacing, width = 0, offset = 0, spread = 0, sides = 'both', jitter = 0, seed = 0 } = options;
  positive('spacing', spacing);
  const parts = [];
  let total = 0;
  for (let n = 1; n < line.length; n++) {
    const a = line[n - 1], b = line[n], length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (!length) continue;
    parts.push({ a, start: total, along: [(b[0] - a[0]) / length, (b[1] - a[1]) / length] });
    total += length;
  }
  if (!parts.length) return [];

  const plant = planter(options), plants = [], away = width / 2 + offset;
  const rows = sides === 'left' ? [1] : sides === 'right' ? [-1] : away || spread ? [1, -1] : [1];
  const count = Math.floor(total / spacing + 1e-9) + 1, first = (total - (count - 1) * spacing) / 2;
  let part = 0;
  for (let k = 0; k < count; k++) for (const side of rows) {
    const next = local(seed, k, side);
    const s = clamp(first + (k + clamp(jitter) * (next() - 0.5)) * spacing, 0, total), across = side * (away + spread * next());
    while (part && parts[part].start > s) part--;
    while (part < parts.length - 1 && parts[part + 1].start <= s) part++;
    const { a, start, along: [dx, dy] } = parts[part];
    const x = a[0] + dx * (s - start) - dy * across, y = a[1] + dy * (s - start) + dx * across;
    if (toLine(x, y, line) < away - 1e-6) continue;
    const found = plant(x, y, next);
    if (found) plants.push(found);
  }
  return plants;
}
