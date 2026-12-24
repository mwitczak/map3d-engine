import { SEA } from './pack.js';
import { Shapes, clamp, cut, frame, mix, noise, random, step, toSegment } from '@map3d/kit';

const TAU = 2 * Math.PI;
const EXTENT = 92;
const CELL = 0.8;
const RAIL = 4.8;
const polar = (angle, radius) => [Math.cos(angle) * radius, Math.sin(angle) * radius];
const smallest = (a, b, k) => {
  const t = clamp(0.5 + 0.5 * (b - a) / k);
  return mix(b, a, t) - k * t * (1 - t);
};

/** Decide where everything goes. Heights and distances are metres. */
function layout(seed) {
  const next = random(seed);
  const flip = next() < 0.5 ? -1 : 1;
  const south = -Math.PI / 3 + (next() - 0.5) * 0.7;
  const at = turn => south + flip * turn;
  const waves = Array.from({ length: 6 }, () => next() * TAU);
  const around = a => 41 + 2 * Math.sin(2 * a + waves[4]) + 1.1 * Math.sin(3 * a + waves[5]);
  const spurAt = at(2.15 + next() * 0.25);
  return {
    next, flip, south, waves, around,
    bay: polar(south, 65), village: polar(south, 46), harbor: polar(south, 51),
    light: at(-1.02 - next() * 0.12), spur: polar(spurAt, around(spurAt)),
    fjord: at(1.45 + next() * 0.2), peak: polar(at(2.75 + next() * 0.3), 15 + next() * 4),
    second: polar(at(-2.35), 24), mill: polar(at(0.72), 27),
    height: 25 + next() * 7,
  };
}

function terrain(plan, seed) {
  const relief = noise(seed ^ 0x51a7), detail = noise(seed ^ 0x9e37);
  const { waves, bay, village, peak, second, spur, mill, light, fjord, around } = plan;
  const mouth = polar(fjord, 88), head = polar(fjord, 27);

  /** Metres inland from the shore, negative at sea. */
  function inland(x, y) {
    const a = Math.atan2(y, x), r = Math.hypot(x, y);
    let turn = Math.abs(a - light) % TAU;
    turn = Math.min(turn, TAU - turn);
    const shore = 61 * (1 + 0.075 * Math.sin(2 * a + waves[0]) + 0.05 * Math.sin(3 * a + waves[1]) + 0.03 * Math.sin(5 * a + waves[2]))
      + 5.5 * relief(x / 15, y / 15) + 13 * Math.exp(-((turn / 0.17) ** 2));
    let d = smallest(shore - r, Math.hypot(x - bay[0], y - bay[1]) - 15.5, 4);
    d = smallest(d, toSegment(x, y, mouth, head) - 3.4 - 0.06 * Math.max(0, r - 27) + relief(x / 7, y / 7, 2), 3);
    return d;
  }

  function wild(x, y) {
    const d = inland(x, y);
    if (d < 0) return Math.max(-7, d * 0.24 - 0.02);
    const coast = 1 - Math.exp(-d / 5);
    const hill = (to, high, wide) => high * Math.exp(-((x - to[0]) ** 2 + (y - to[1]) ** 2) / (wide * wide));
    let z = coast * 2.5 + step(3, 18, d) * (1.4 + 2.3 * relief(x / 21, y / 21));
    z = mix(z, 2.5 * coast + 0.05 * d, step(23, 13, Math.hypot(x - village[0], y - village[1])));
    const ridge = 0.78 + 0.62 * (1 - Math.abs(relief(x / 13, y / 13)) * 2.4) * 0.5 + 0.16 * detail(x / 4, y / 4);
    const steep = step(0, 9, d);
    z += steep * ridge * (hill(peak, plan.height, 15) + hill(second, 11, 9) + hill(spur, 13.5, 8.5));
    z += steep * hill(mill, 5.5, 11);
    const point = polar(light, 69);
    z += coast * hill(point, 4.4, 8) * (1 + 0.5 * detail(x / 3, y / 3));
    return z + coast * 0.16 * detail(x / 2.6, y / 2.6);
  }

  const samples = 720;
  const line = Array.from({ length: samples }, (_, i) => {
    const a = i / samples * TAU;
    return [...polar(a, around(a)), wild(...polar(a, around(a)))];
  });
  const softened = test => line.map((_, i) => {
    let sum = 0;
    for (let k = -7; k <= 7; k++) sum += test(line[(i + k + samples) % samples][2]);
    return sum / 15;
  });
  const softTunnel = softened(z => z > RAIL + 4.6 ? 1 : 0);
  // Ease the bed down to a viaduct, but end it sharply at a tunnel mouth.
  const bed = softened(z => z > RAIL - 2.2 ? 1 : 0)
    .map((v, i) => v * step(0.62, 0.4, softTunnel[i]));
  const index = (x, y) => Math.floor(((Math.atan2(y, x) / TAU + 1) % 1) * samples) % samples;
  const offTrack = (x, y) => Math.hypot(x, y) - around(Math.atan2(y, x));

  function height(x, y) {
    const z = wild(x, y);
    const off = Math.abs(offTrack(x, y));
    if (off > 6.5 || z < -0.6) return z;
    const strength = bed[index(x, y)] * step(6.5, 2, off);
    return mix(z, RAIL - 0.42, strength);
  }
  return { inland, height, line, bed, index, offTrack, relief, detail };
}

function gridded(height) {
  const side = Math.round(2 * EXTENT / CELL) + 1;
  const values = new Float32Array(side * side);
  for (let j = 0; j < side; j++) {
    for (let i = 0; i < side; i++) values[j * side + i] = height(i * CELL - EXTENT, j * CELL - EXTENT);
  }
  const get = (i, j) => values[clamp(j, 0, side - 1) * side + clamp(i, 0, side - 1)];
  const slope = (i, j) => Math.hypot(get(i + 1, j) - get(i - 1, j), get(i, j + 1) - get(i, j - 1)) / (2 * CELL);
  /** The drawn surface at any point, so objects stand on it exactly. */
  function sample(x, y) {
    const u = (x + EXTENT) / CELL, v = (y + EXTENT) / CELL;
    const i = Math.floor(u), j = Math.floor(v), s = u - i, t = v - j;
    const a = get(i, j), b = get(i + 1, j), c = get(i + 1, j + 1), d = get(i, j + 1);
    return s > t ? a + (b - a) * s + (c - b) * t : a + (c - d) * s + (d - a) * t;
  }
  const steep = (x, y) => slope(Math.round((x + EXTENT) / CELL), Math.round((y + EXTENT) / CELL));
  return { side, get, slope, sample, steep };
}

function paintGround(shapes, land, grid, paths, fields) {
  const layers = [
    ['ballast', p => p[3]], ['path', p => p[4]], ['cliff', p => p[5] - 0.75], ['rock', p => p[5]],
    ['wetSand', p => p[10]], ['sand', p => p[6]], ['soil', p => p[9]], ['woodland', p => p[7]], ['meadow', p => p[8]],
  ];
  const vertex = (i, j) => {
    const x = i * CELL - EXTENT, y = j * CELL - EXTENT, z = grid.get(i, j);
    const n = land.relief(x / 9, y / 9), fine = land.detail(x / 3, y / 3);
    const slope = grid.slope(i, j);
    const near = Math.min(...paths.map(([a, b]) => toSegment(x + fine * 0.7, y + n * 0.9, a, b)));
    return [x, y, z,
      land.bed[land.index(x, y)] > 0.55 ? 1.45 - Math.abs(land.offTrack(x, y)) : -1,
      z > 0.7 ? 0.72 + fine * 0.18 - near - 2 * step(0.5, 0.85, slope) : -1,
      slope - 0.98 + 0.3 * n + 0.18 * fine + step(14, 24, z) * 0.45,
      1.05 + 0.5 * n + 0.2 * fine - z,
      forest(land, x, y) - 0.02, n + 0.35 * fine - 0.02, fields(x, y), 0.3 + 0.1 * fine - z];
  };
  const row = j => Array.from({ length: grid.side }, (_, i) => vertex(i, j));
  let low = row(0);
  for (let j = 1; j < grid.side; j++) {
    const high = row(j);
    for (let i = 1; i < grid.side; i++) {
      const a = low[i - 1], b = low[i], c = high[i], d = high[i - 1];
      if (Math.max(a[2], b[2], c[2], d[2]) < -0.5) continue;
      for (let rest of [[a, b, c], [a, c, d]]) {
        for (const [material, field] of layers) {
          const [match, other] = cut(rest, field);
          shapes.polygon(material, match);
          rest = other;
          if (rest.length < 3) break;
        }
        shapes.polygon('grass', rest);
      }
    }
    low = high;
  }
}

const forest = (land, x, y) => land.relief(x / 17 + 40, y / 17 - 11) + 0.3 * land.detail(x / 5, y / 5);

function paintSea(shapes, land, grid) {
  const far = 2600, stride = 2;
  const depth = p => -p[3];
  const levels = SEA.slice(1).map((_, i) => 0.12 + 6.7 * ((i + 1) / (SEA.length - 1)) ** 1.6);
  const at = (i, j) => {
    const x = i * CELL - EXTENT, y = j * CELL - EXTENT;
    const edge = step(EXTENT - 12, EXTENT, Math.max(Math.abs(x), Math.abs(y)));
    return [x, y, 0, mix(grid.get(i, j) + 0.35 * step(0.4, 3, -grid.get(i, j)) * land.relief(x / 8, y / 8), -8, edge)];
  };
  for (let j = 0; j + stride < grid.side; j += stride) {
    for (let i = 0; i + stride < grid.side; i += stride) {
      const a = at(i, j), b = at(i + stride, j), c = at(i + stride, j + stride), d = at(i, j + stride);
      if (Math.min(a[3], b[3], c[3], d[3]) > 0.5) continue;
      for (let rest of [[a, b, c], [a, c, d]]) {
        const [wet, shore] = cut(rest, p => depth(p) - 0.075);
        shapes.polygon('foam', shore.map(p => [p[0], p[1], 0.015]));
        rest = wet;
        for (let k = levels.length; k-- > 0 && rest.length > 2;) {
          const [deep, shallow] = cut(rest, p => depth(p) - levels[k]);
          shapes.polygon(SEA[k + 1], deep);
          rest = shallow;
        }
        shapes.polygon(SEA[0], rest);
      }
    }
  }
  const e = Math.floor((grid.side - 1) / stride) * stride * CELL - EXTENT, w = -EXTENT;
  const open = SEA.at(-1);
  shapes.polygon(open, [[-far, -far, 0], [far, -far, 0], [far, w, 0], [-far, w, 0]]);
  shapes.polygon(open, [[-far, e, 0], [far, e, 0], [far, far, 0], [-far, far, 0]]);
  shapes.polygon(open, [[-far, w, 0], [w, w, 0], [w, e, 0], [-far, e, 0]]);
  shapes.polygon(open, [[e, w, 0], [far, w, 0], [far, e, 0], [e, e, 0]]);
}

/** Railway position after a distance in metres from its start. */
function railway(line) {
  const total = [0];
  for (let i = 0; i < line.length; i++) {
    const a = line[i], b = line[(i + 1) % line.length];
    total.push(total[i] + Math.hypot(b[0] - a[0], b[1] - a[1]));
  }
  const length = total.at(-1);
  function at(distance) {
    const d = ((distance % length) + length) % length;
    let low = 0, high = line.length;
    while (high - low > 1) {
      const middle = (low + high) >> 1;
      if (total[middle] <= d) low = middle; else high = middle;
    }
    const a = line[low], b = line[(low + 1) % line.length], c = line[(low + 2) % line.length];
    const t = (d - total[low]) / (total[low + 1] - total[low]);
    const angle = (p, q) => Math.atan2(p[0] - q[0], q[1] - p[1]);
    const turn = angle(b, c) - angle(a, b);
    return {
      at: [mix(a[0], b[0], t), mix(a[1], b[1], t), RAIL],
      yaw: angle(a, b) + Math.atan2(Math.sin(turn), Math.cos(turn)) * t,
      ground: mix(a[2], b[2], t),
    };
  }
  return { length, at };
}

function buildRailway(shapes, rail) {
  const spacing = 0.95, count = Math.floor(rail.length / spacing), pitch = rail.length / count;
  const inside = Array.from({ length: count }, (_, i) => rail.at(i * pitch).ground > RAIL + 4.6);
  for (let i = 0; i < count; i++) {
    const p = rail.at(i * pitch), q = rail.at((i + 1) * pitch);
    if (inside[i] && inside[(i + 1) % count] && inside[(i + count - 1) % count]) continue;
    const from = frame(p.at, p.yaw), to = frame(q.at, q.yaw);
    shapes.box('trunk', from, [0, 0, -0.3], [2, 0.34, 0.16]);
    for (const x of [-0.62, 0.62]) {
      const [l, r, t, b] = [x - 0.06, x + 0.06, 0, -0.24];
      shapes.polygon('steel', [from(l, 0, t), from(r, 0, t), to(r, 0, t), to(l, 0, t)]);
      shapes.polygon('iron', [from(r, 0, b), to(r, 0, b), to(r, 0, t), from(r, 0, t)]);
      shapes.polygon('iron', [to(l, 0, b), from(l, 0, b), from(l, 0, t), to(l, 0, t)]);
    }
  }
  portals(shapes, rail, inside, pitch);
  viaducts(shapes, rail);
}

function portals(shapes, rail, inside, pitch) {
  inside.forEach((hidden, i) => {
    const before = inside[(i + inside.length - 1) % inside.length];
    if (hidden === before) return;
    const { at, yaw } = rail.at(i * pitch);
    const local = frame(at, hidden ? yaw : yaw + Math.PI);
    const ring = Array.from({ length: 13 }, (_, k) => {
      const a = Math.PI * k / 12;
      return [Math.cos(a) * 1.55, 1.9 + Math.sin(a) * 1.5];
    });
    const inner = [[1.55, -0.4], ...ring, [-1.55, -0.4]];
    const outer = inner.map(([x, z]) => {
      const up = z - 1.6, reach = Math.min(3.3 / Math.max(Math.abs(x), 1e-6), up > 0 ? 3.6 / up : Infinity);
      return z < 0 ? [Math.sign(x) * 3.3, -2] : [x * reach, 1.6 + up * reach];
    });
    const front = -0.9, back = 0.6, core = local(0, 1, 1.6);
    shapes.polygon('dark', inner.map(([x, z]) => local(x, front + 0.7, z)));
    for (let k = 1; k < inner.length; k++) {
      const [a, b, c, d] = [inner[k - 1], inner[k], outer[k], outer[k - 1]];
      const at = ([x, z], y) => local(x, y, z);
      shapes.facing('arch', [at(a, front), at(b, front), at(c, front), at(d, front)], core);
      shapes.facing('stone', [at(d, front), at(c, front), at(c, back), at(d, back)], core);
      shapes.polygon('stone', [at(a, front), at(b, front), at(b, front + 0.7), at(a, front + 0.7)]);
    }
    shapes.box('stone', local, [0, front + 0.6, 5.3], [7.1, 1.9, 0.35]);
  });
}

function viaducts(shapes, rail) {
  const step = 0.5, count = Math.floor(rail.length / step);
  const open = Array.from({ length: count }, (_, i) => rail.at(i * step).ground < RAIL - 1.9);
  let begin = open.findIndex((v, i) => v && !open[(i + count - 1) % count]);
  const runs = [];
  for (let k = 0, i = begin; begin >= 0 && k < count;) {
    let size = 0;
    while (k < count && open[(i + size) % count]) { size++; k++; }
    if (size > 3) runs.push([i * step - 2.6, size * step + 5.2]);
    i += size;
    while (k < count && !open[i % count]) { i++; k++; }
  }
  for (const [start, length] of runs) {
    const spans = Math.max(1, Math.round(length / 6.4)), span = length / spans, parts = 12;
    const deck = -0.36;
    for (let s = 0; s <= spans; s++) {
      const { at, yaw, ground } = rail.at(start + s * span);
      const foot = Math.min(-1.5, ground - RAIL - 1);
      const local = frame(at, yaw);
      shapes.box('arch', local, [0, 0, (foot + deck) / 2 - 0.2], [2.5, 1.25, deck - foot - 0.4]);
      shapes.box('stone', local, [0, 0, -3.35], [2.9, 1.6, 0.3]);
      if (ground < 0.3) shapes.box('stone', local, [0, 0, -RAIL + 0.1], [3.4, 2.3, 0.9]);
    }
    const under = d => {
      const u = clamp(Math.abs((d / span) % 1 * 2 - 1) * span / (span - 1.2));
      return deck - 0.55 - 2.7 * (1 - Math.sqrt(Math.max(0, 1 - u * u)));
    };
    for (let s = 0; s < spans * parts; s++) {
      const a = s * span / parts, b = a + span / parts;
      const p = rail.at(start + a), q = rail.at(start + b);
      const from = frame(p.at, p.yaw), to = frame(q.at, q.yaw);
      const za = under(s % parts ? a : a + 1e-6), zb = under(b - 1e-6);
      for (const side of [-1, 1]) {
        const x = 1.3 * side, wall = [from(x, 0, za), to(x, 0, zb), to(x, 0, deck), from(x, 0, deck)];
        shapes.polygon('arch', side > 0 ? wall : wall.reverse());
        const l = side * 1.5, r = side * 1.24, top = 0.12;
        const [m, n] = side > 0 ? [r, l] : [l, r];
        shapes.polygon('stone', [from(m, 0, top), from(n, 0, top), to(n, 0, top), to(m, 0, top)]);
        shapes.polygon('stone', [from(n, 0, deck - 0.2), to(n, 0, deck - 0.2), to(n, 0, top), from(n, 0, top)]);
        shapes.polygon('stone', [to(m, 0, deck - 0.2), from(m, 0, deck - 0.2), from(m, 0, top), to(m, 0, top)]);
      }
      shapes.polygon('ballast', [from(-1.3, 0, deck), from(1.3, 0, deck), to(1.3, 0, deck), to(-1.3, 0, deck)]);
      shapes.polygon('arch', [from(1.3, 0, za), from(-1.3, 0, za), to(-1.3, 0, zb), to(1.3, 0, zb)]);
    }
  }
}

/** Walls, gables, roof, chimney, door and windows for one house. */
function house(shapes, at, yaw, style, next) {
  const { width: w, depth: d, storeys, wall, roof, pitch } = style;
  const local = frame(at, yaw), h = storeys * 2.15 + 0.35, rise = d / 2 * pitch;
  shapes.box('stone', local, [0, 0, -0.75], [w + 0.18, d + 0.18, 2.1]);
  shapes.box(wall, local, [0, 0, h / 2], [w, d, h]);
  const middle = local(0, 0, h * 0.8);
  const out = d / 2 + 0.38, long = w / 2 + 0.3, low = h - 0.38 * pitch, top = h + rise, thick = 0.17;
  for (const s of [-1, 1]) {
    shapes.facing(wall, [local(s * w / 2, -d / 2, h), local(s * w / 2, d / 2, h), local(s * w / 2, 0, top)], middle);
    const slab = z => [local(-long, s * out, low + z), local(long, s * out, low + z), local(long, 0, top + z), local(-long, 0, top + z)];
    const upper = slab(thick), lower = slab(0);
    shapes.facing(roof, upper, middle);
    shapes.facing('plank', lower, upper[0]);
    for (const i of [0, 1, 3]) {
      const k = (i + 1) % 4;
      shapes.facing('white', [lower[i], lower[k], upper[k], upper[i]], middle);
    }
  }
  if (next() < 0.8) {
    const x = (next() < 0.5 ? -1 : 1) * w * 0.27, y = d * 0.16;
    shapes.box('brick', local, [x, y, h + rise * 0.7 + 0.35], [0.52, 0.52, 1.5]);
    shapes.box('iron', local, [x, y, h + rise * 0.7 + 1.16], [0.4, 0.4, 0.14]);
    style.chimney = local(x, y, h + rise * 0.7 + 1.3);
  }
  const panel = (material, side, u, z, wide, high, off = 0.035) => {
    const long = side % 2 === 0, reach = (long ? d : w) / 2 + off;
    const q = (a, b) => {
      const e = u + a * wide / 2;
      return side === 0 ? local(e, -reach, z + b * high) : side === 1 ? local(reach, e, z + b * high)
        : side === 2 ? local(-e, reach, z + b * high) : local(-reach, -e, z + b * high);
    };
    shapes.polygon(material, [q(-1, 0), q(1, 0), q(1, 1), q(-1, 1)]);
  };
  const glass = () => next() < 0.7 ? 'lit' : 'glass';
  for (let side = 0; side < 4; side++) {
    const wide = side % 2 ? d : w, bays = Math.max(1, Math.floor(wide / 1.65)), entry = Math.floor(bays / 2);
    for (let storey = 0; storey < storeys; storey++) {
      for (let i = 0; i < bays; i++) {
        const u = (i - (bays - 1) / 2) * wide / bays;
        if (side === 0 && storey === 0 && i === entry) {
          panel('white', side, u, 0.3, 1.12, 1.95, 0.03);
          panel('door', side, u, 0.3, 0.86, 1.8, 0.06);
          shapes.box('stone', local, [u, -d / 2 - 0.4, 0.16], [1.3, 0.8, 0.3]);
          continue;
        }
        panel('white', side, u, storey * 2.15 + 0.82, 1.06, 1.36, 0.025);
        panel(glass(), side, u, storey * 2.15 + 0.92, 0.86, 1.16, 0.05);
      }
    }
    if (side % 2 && rise > 1.5) {
      panel('white', side, 0, h + 0.1, 0.84, 0.95, 0.025);
      panel(glass(), side, 0, h + 0.17, 0.68, 0.8, 0.05);
    }
  }
}

function church(shapes, at, yaw, next) {
  house(shapes, at, yaw, { width: 7.4, depth: 4.4, storeys: 2, wall: 'white', roof: 'slate', pitch: 1.35 }, () => 0.9 * next() + 0.05);
  const local = frame(at, yaw), x = -4.5, half = 1.25, top = 9.6;
  shapes.box('stone', local, [x, 0, -0.6], [2.8, 2.8, 2.2]);
  shapes.box('white', local, [x, 0, top / 2], [half * 2, half * 2, top]);
  shapes.box('stone', local, [x, 0, top + 0.1], [2.9, 2.9, 0.24]);
  const base = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => local(x + a * 1.35, b * 1.35, top + 0.2));
  const tip = local(x, 0, top + 6.4);
  base.forEach((p, i) => shapes.polygon('slate', [p, base[(i + 1) % 4], tip]));
  shapes.box('brass', local, [x, 0, top + 6.7], [0.1, 0.1, 1.1]);
  shapes.box('brass', local, [x, 0, top + 6.85], [0.1, 0.56, 0.1]);
  for (const [a, b] of [[0, -1], [-1, 0], [0, 1], [1, 0]]) {
    const o = half + 0.05;
    const q = (u, z) => local(x + a * o - b * u, b * o + a * u, z);
    shapes.polygon('lit', [q(-0.4, 7.2), q(0.4, 7.2), q(0.4, 8.9), q(-0.4, 8.9)]);
  }
}

function pier(shapes, from, to) {
  const length = Math.hypot(to[0] - from[0], to[1] - from[1]);
  const local = frame([from[0], from[1], 1.05], Math.atan2(to[1] - from[1], to[0] - from[0]));
  for (let x = 0.2; x < length; x += 0.42) shapes.box('plank', local, [x, 0, 0], [0.37, 2.1, 0.12]);
  for (const y of [-0.8, 0.8]) {
    shapes.box('trunk', local, [length / 2, y, -0.15], [length, 0.16, 0.2]);
    for (let x = 0.6; x < length + 0.3; x += 2.3) shapes.box('trunk', local, [x, y * 1.25, -1.1], [0.24, 0.24, 3.2]);
  }
  const head = length - 1.2;
  shapes.box('plank', local, [head, 0, 0.02], [2.4, 6, 0.12]);
  for (const y of [-2.8, 2.8]) for (const x of [head - 1, head + 1]) shapes.box('trunk', local, [x, y, -1.1], [0.24, 0.24, 3.2]);
}

/** Build one island. The result has engine tiles and the routes that the animation follows. */
export function createIsland(seed) {
  const plan = layout(seed), { next } = plan;
  const land = terrain(plan, seed), grid = gridded(land.height);
  const rail = railway(land.line);
  const instances = [];
  const stand = (x, y) => grid.sample(x, y);
  const blocked = [];
  const clear = (x, y, r) => blocked.every(b => Math.hypot(x - b[0], y - b[1]) > r + b[2]);
  const reserve = (p, r) => blocked.push([p[0], p[1], r]);
  function put(model, x, y, { yaw = next() * TAU, scale = 1, sink = 0, variation = 0, z = stand(x, y) } = {}) {
    const id = model + '/' + String(instances.length).padStart(5, '0');
    instances.push({ id, model, at: [x, y, z - sink], yaw, scale: [scale, scale, scale], variation });
  }

  const beacon = polar(plan.light, 68);
  const chapel = polar(plan.south + 0.3, 29.5);
  const inner = polar(plan.south, 33);
  const paths = [
    [polar(plan.south, 51.5), inner], [inner, plan.mill], [inner, chapel],
    [polar(plan.south - 0.04, 46), polar((plan.south + plan.light) / 2, 52)], [polar((plan.south + plan.light) / 2, 52), beacon],
  ];
  const offPath = (x, y) => Math.min(...paths.map(([a, b]) => toSegment(x, y, a, b)));

  const built = new Shapes();
  reserve(beacon, 4.5);
  put('lighthouse', ...beacon, { yaw: 0, sink: 0.4 });
  reserve(plan.mill, 6);
  put('mill', ...plan.mill, { yaw: plan.south + Math.PI / 2 + 0.5, sink: 0.3 });
  const nave = [chapel[0], chapel[1], stand(...chapel) + 0.2];
  reserve(chapel, 7);
  church(built, nave, plan.south + Math.PI / 2 + 0.35, next);

  const walls = ['white', 'cream', 'ochre', 'rose', 'sky', 'sage', 'barn', 'white', 'ochre'];
  const roofs = ['terracotta', 'terracotta', 'brick', 'slate'];
  const chimneys = [];
  let homes = 0;
  for (let tries = 0; tries < 2500 && homes < 27; tries++) {
    const a = plan.south + (next() - 0.5) * 1.75, r = 24 + next() * 36;
    const [x, y] = polar(a, r), z = stand(x, y);
    const style = {
      width: 4 + next() * 1.9, depth: 3.5 + next() * 0.6, storeys: next() < 0.42 ? 2 : 1,
      wall: walls[Math.floor(next() * walls.length)], roof: roofs[Math.floor(next() * roofs.length)], pitch: 0.85 + next() * 0.35,
    };
    if (z < 1.35 || grid.steep(x, y) > 0.42 || land.inland(x, y) < 3 || !clear(x, y, 3.1)) continue;
    if (Math.abs(land.offTrack(x, y)) < 4.9 || offPath(x, y) < 2.9) continue;
    const yaw = Math.atan2(plan.bay[1] - y, plan.bay[0] - x) + Math.PI / 2 + (next() - 0.5) * 0.3;
    house(built, [x, y, z + 0.15], yaw, style, next);
    if (style.chimney) chimneys.push(style.chimney);
    reserve([x, y], 3);
    homes++;
  }

  const quay = polar(plan.south, 50), outer = polar(plan.south, 65);
  let start = quay;
  for (let r = 44; r < 60; r += 0.4) {
    if (stand(...polar(plan.south, r)) < 1.1) { start = polar(plan.south, r - 1.2); break; }
  }
  pier(built, start, outer);
  reserve(start, 2);

  const lamps = [];
  const lamp = (x, y, z) => { lamps.push([x, y]); put('lamp', x, y, { yaw: 0, z: z ?? stand(x, y) }); reserve([x, y], 0.8); };
  const aside = polar(plan.south + Math.PI / 2, 0.95);
  lamp(outer[0] + aside[0] * 2.6, outer[1] + aside[1] * 2.6, 1.05);
  for (const [i, r] of [57, 48, 44.5, 36, 32].entries()) {
    const p = polar(plan.south, r), s = i % 2 ? 1.35 : -1.35;
    lamp(p[0] + aside[0] * s, p[1] + aside[1] * s, r > 53 ? 1.05 : undefined);
  }
  for (const turn of [-0.24, 0.24, 0.42]) {
    for (let r = 52; r > 30; r -= 1.5) {
      const p = polar(plan.south + turn, r);
      if (stand(...p) > 1.4 && clear(...p, 0.7) && Math.abs(land.offTrack(...p)) > 3) { lamp(...p); break; }
    }
  }

  const pasture = polar(plan.south + (plan.mill[0] * plan.village[1] > plan.mill[1] * plan.village[0] ? -1 : 1) * 1.0, 29);
  const [ox, oy] = [Math.cos(plan.south + 0.6), Math.sin(plan.south + 0.6)];
  const cropped = (x, y) => {
    const u = (x - pasture[0]) * ox + (y - pasture[1]) * oy, v = (y - pasture[1]) * ox - (x - pasture[0]) * oy;
    const edge = Math.min(6.6 - Math.abs(u), 5 - Math.abs(v), Math.abs(land.offTrack(x, y)) - 3, offPath(x, y) - 1.3);
    return clear(x, y, 0.4) && stand(x, y) > 1.5 ? Math.max(-1, edge) : -1;
  };
  const ground = new Shapes(), sea = new Shapes(), tracks = new Shapes();
  paintGround(ground, land, grid, paths, cropped);
  paintSea(sea, land, grid);
  buildRailway(tracks, rail);
  for (let v = -4.2; v < 4.8; v += 1.4) {
    for (let u = -6; u < 6.4; u += 1.2) {
      const x = pasture[0] + u * ox - v * oy, y = pasture[1] + u * oy + v * ox;
      if (cropped(x, y) > 0.35) put('vine', x, y, { yaw: plan.south + 0.6, sink: 0.1 });
    }
  }
  reserve(pasture, 6.5);

  const pitch = 1.75;
  for (let j = -EXTENT; j < EXTENT; j += pitch) {
    for (let i = -EXTENT; i < EXTENT; i += pitch) {
      const x = i + next() * pitch, y = j + next() * pitch, pick = next(), size = 0.72 + next() * 0.5;
      const z = stand(x, y);
      if (z < -0.9) continue;
      const slope = grid.steep(x, y), off = Math.abs(land.offTrack(x, y));
      if (!clear(x, y, 0.9) || offPath(x, y) < 1.5) continue;
      const tunnel = z > RAIL + 4;
      if (z < 1.25) { if (pick < 0.035 && off > 3) put('boulder', x, y, { scale: size * 0.9, variation: 0.6 }); continue; }
      if (off < 3.4 && !tunnel) continue;
      if (slope > 0.95) { if (pick < 0.05) put('boulder', x, y, { scale: size * 0.8, variation: 0.5 }); continue; }
      const wood = forest(land, x, y);
      if (wood > 0.03 && z < 19 && pick < 0.88) {
        const high = z > 7.5 + 3 * land.relief(x / 10, y / 10);
        const kind = high ? ['fir', 'pine', 'spruce'] : ['oak', 'linden', 'silver', 'oak', 'fir'];
        put(kind[Math.floor(next() * kind.length)], x, y, { scale: size * mix(0.78, 0.6, step(8, 19, z)), sink: 0.15, variation: 0.35 });
      } else if (pick < 0.05 && z < 14) put(z > 6 ? 'fir' : 'linden', x, y, { scale: size * 0.72, sink: 0.15, variation: 0.3 });
      else if (pick < 0.11) put('bush', x, y, { scale: size, variation: 0.6 });
      else if (pick < 0.3 && z < 9 && slope < 0.5) put(['poppies', 'daisies', 'lavender'][Math.floor(next() * 3)], x, y, { scale: size * 1.3, variation: 0.6 });
    }
  }
  const flock = polar(Math.atan2(plan.mill[1], plan.mill[0]), 35);
  for (let i = 0, tries = 0; i < 12 && tries < 200; tries++) {
    const [x, y] = [flock[0] + (next() - 0.5) * 15, flock[1] + (next() - 0.5) * 15];
    if (stand(x, y) < 1.6 || Math.abs(land.offTrack(x, y)) < 3 || grid.steep(x, y) > 0.6 || !clear(x, y, 0.8)) continue;
    put('sheep', x, y, { scale: 0.85, variation: 0.2 });
    reserve([x, y], 0.6);
    i++;
  }

  const tile = (id, meshes, list = []) => ({ id, meshes, instances: list });
  return {
    seed, plan, rail, chimneys, homes, stand, beacon: [...beacon, stand(...beacon) + 13.45],
    hub: [...plan.mill, stand(...plan.mill) + 6.6], millYaw: plan.south + Math.PI / 2 + 0.5,
    offshore: (angle, margin) => {
      for (let r = 95; r > 30; r--) if (land.inland(...polar(angle, r)) > -1) return r + margin;
      return 60;
    },
    tiles: [tile('ground', ground.meshes('ground')), tile('sea', sea.meshes('sea')),
      tile('built', [...built.meshes('built'), ...tracks.meshes('track')]), tile('scenery', [], instances)],
  };
}
