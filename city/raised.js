import { edgeKey } from './cut.js';
import { at, band, contains, joint } from './plan.js';
import { GeometryLimitError, MAX_INDICES, quad, stationSpan } from './shape.js';

export const ROAD_LIFT = 0.12;

export function raise(ground, { height, folds = [] }, where) {
  return ground.level({
    linear: !folds.length,
    height(x, y, z) {
      const raised = height(x, -y, z);
      if (!Number.isFinite(raised)) throw new RangeError(`${where}: height gives no finite number at ${x},${-y}`);
      return raised;
    },
    cuts: folds.map(([[x, y], [u, v]]) => {
      const length = Math.hypot(u - x, v - y);
      const nx = (v - y) / length, ny = (u - x) / length;
      return (px, py) => (px - x) * nx + (py + y) * ny;
    }),
  });
}

const PARAPET_FROM = 0.8;
const PARAPET_FULL = 1.8;

const CLIMB = 0.1;

const MAX_SAMPLES = 1000;
const widthOf = s => (s.half ? 2 * s.half : s.left + s.right);

export function splitAtEnds(polygons, ends) {
  if (!ends.length) return polygons;
  const corners = ends.flat();
  return polygons.map(rings => rings.map(ring => {
    const result = [ring[0]];
    for (let i = 1; i < ring.length; i++) {
      const a = ring[i - 1], b = ring[i];
      const dx = b[0] - a[0], dy = b[1] - a[1], length = Math.hypot(dx, dy);
      const cuts = [];
      for (const [x, y] of length ? corners : []) {
        const t = ((x - a[0]) * dx + (y - a[1]) * dy) / length;
        if (t > 0.005 && t < length - 0.005 && Math.abs((x - a[0]) * dy - (y - a[1]) * dx) / length < 0.005) cuts.push(t / length);
      }
      for (const t of cuts.sort((p, q) => p - q)) result.push([a[0] + t * dx, a[1] + t * dy]);
      result.push(b);
    }
    return result;
  }));
}

export function onCap(caps, a, b) {
  return caps.some(([p, q]) => {
    const length = Math.hypot(q[0] - p[0], q[1] - p[1]);
    const ux = (q[0] - p[0]) / length;
    const uy = (q[1] - p[1]) / length;
    return [a, b].every(([x, y]) => {
      const t = (x - p[0]) * ux + (y - p[1]) * uy;
      const off = (x - p[0]) * uy - (y - p[1]) * ux;
      return Math.abs(off) < 0.005 && t > -0.005 && t < length + 0.005;
    });
  });
}

function liftAt(s, d, raised, ground) {
  let most = 0;
  for (const off of [-s.left, 0, s.right]) {
    const [x, y] = at(s, d, off);
    most = Math.max(most, Math.abs(raised.height(x, y) - ground.height(x, y)));
  }
  return most;
}

function liftOf(s, raised, ground) {
  const steps = Math.min(MAX_SAMPLES, 2 * Math.ceil(s.length / 4));
  let most = 0;
  for (let i = 0; i <= steps; i++) most = Math.max(most, liftAt(s, (i / steps) * s.length, raised, ground));
  return most;
}

export function climbing(strips, raised, ground) {
  const paths = strips.filter(s => s.path);
  if (!paths.length) return new Set();
  const result = new Set();
  const add = s => result.add(s.id).add(joint(s, s.start)).add(joint(s, s.end));
  const joints = new Set();
  for (const s of paths) {
    if (liftOf(s, raised, ground) <= CLIMB) continue;
    add(s);
    if (liftAt(s, 0, raised, ground) > CLIMB) joints.add(joint(s, s.start));
    if (liftAt(s, s.length, raised, ground) > CLIMB) joints.add(joint(s, s.end));
  }
  for (const s of paths)
    if (!result.has(s.id) && (joints.has(joint(s, s.start)) || joints.has(joint(s, s.end)))) add(s);
  return result;
}

export function staying(strips) {
  const result = new Set(), low = new Set(), other = new Set();
  for (const s of strips) {
    if (s.path) continue;
    if (s.onGround) result.add(s.id);
    for (const node of [s.start, s.end]) (s.onGround ? low : other).add(node);
  }
  for (const node of low)
    if (!other.has(node)) for (const part of ['', '/left', '/right']) result.add('node/' + node + part);
  return result;
}

export function edgeOf(polygons) {
  if (!polygons.length) return () => false;
  return (a, b) => {
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (!length) return false;
    const nx = ((b[1] - a[1]) / length) * 0.02;
    const ny = ((a[0] - b[0]) / length) * 0.02;
    const x = (a[0] + b[0]) / 2;
    const y = (a[1] + b[1]) / 2;
    return contains(polygons, x + nx, y + ny) || contains(polygons, x - nx, y - ny);
  };
}

export function rampParapet(raised, ground) {
  return (x, y) => {
    const t = Math.max(0, Math.min(1, (raised.height(x, y) - ground.height(x, y) - PARAPET_FROM) / (PARAPET_FULL - PARAPET_FROM)));
    return t * t * (3 - 2 * t);
  };
}

function panels(polygons, step, { left, top, right, bottom, budget }) {
  const low = [left, top], high = [right, bottom];
  let remaining = MAX_INDICES / 6;
  return polygons.map(rings => rings.map(ring => {
    const result = [ring[0]];
    for (let i = 1; i < ring.length; i++) {
      const a = ring[i - 1], b = ring[i];
      const axis = Math.abs(b[0] - a[0]) >= Math.abs(b[1] - a[1]) ? 0 : 1;
      const from = Math.max(low[axis], Math.min(a[axis], b[axis])), to = Math.min(high[axis], Math.max(a[axis], b[axis]));
      const stations = [];
      if (from < to) {
        const first = Math.floor(from / step) + 1, last = Math.ceil(to / step);
        remaining -= stationSpan(first, last);
        if (remaining < 0) throw new GeometryLimitError(`${budget.where}: more indices than the limit`);
        for (let k = first; k < last; k++) stations.push(k * step);
      }
      if (a[axis] > b[axis]) stations.reverse();
      for (const v of stations) {
        const t = (v - a[axis]) / (b[axis] - a[axis]);
        const p = [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])];
        p[axis] = v;
        result.push(p);
      }
      result.push(b);
    }
    return result;
  }));
}

const PANEL = 1;
const LONG_PANEL = 5;
const FAR = 100;

export function addParapets(mesh, grid, outline, { height, ends, floors, wanted, share }) {
  const near = ends.filter(tip => tip.some(([x, y]) => x > grid.left - FAR && x < grid.right + FAR && y > grid.top - FAR && y < grid.bottom + FAR));
  const edges = splitAtEnds(outline, near);
  const rings = wanted ? panels(edges, PANEL, grid) : share ? panels(edges, LONG_PANEL, grid) : edges;
  const on = floors.map(({ polygons }) => edgeOf(polygons));
  const floor = new Map();
  const floorOf = (a, b) => {
    const key = edgeKey(a, b);
    if (!floor.has(key)) floor.set(key, on.findIndex(has => has(a, b)));
    return floor.get(key);
  };
  const free = (a, b) => !onCap(near, a, b) && (!wanted || wanted([(a[0] + b[0]) / 2, -(a[1] + b[1]) / 2]));
  floors.forEach(({ lift }, i) => {
    const high = share ? (x, y) => lift + height * share(x, y) : lift + height;
    grid.walls(mesh, rings, lift, high, (a, b) => floorOf(a, b) === i && free(a, b));
  });
}

export function stationsOf(ground, map) {
  const span = (a, b, from, to) => (map ? [from, (to - from) / (b - a)] : [a, 1]);
  const scales = [
    span(ground.left, ground.right, map?.[0][0], map?.[1][0]),
    span(ground.top, ground.bottom, map && -map[0][1], map && -map[1][1]),
  ];
  return (from, to, step, shift = 0) => {
    const dx = to[0] - from[0], dy = to[1] - from[1];
    const across = Math.abs(dx) + 1e-9 * Math.hypot(dx, dy) >= Math.abs(dy) ? 0 : 1;
    const [corner, scale] = scales[across];
    const a = corner + (from[across] - (across ? ground.top : ground.left)) * scale;
    const b = a + (across ? dy : dx) * scale;
    const first = Math.ceil(Math.min(a, b) / step - 0.5 - shift);
    const last = Math.ceil(Math.max(a, b) / step - 0.5 - shift);
    return {
      first, last, count: stationSpan(first, last),
      t: k => ((k + 0.5 + shift) * step - a) / (b - a),
    };
  };
}

const SHIFTS = [0, -0.15, 0.15, -0.3, 0.3];
const MAX_PIERS = 20_000;

export function addPiers(mesh, { strips, outline, ground, deck, style, lift, free = () => true, map, widest = 2.4 }) {
  const step = style.pierSpacing;
  const used = [];
  let left = MAX_PIERS;
  const stations = stationsOf(ground, map);
  const axes = [...strips.filter(s => s.half), ...strips.filter(s => !s.half)];
  const reach = s => s.half + s.kerb + Math.max(s.left, s.right);
  for (const s of axes) {
    const { count } = stations(s.a, s.b, step);
    left -= (count + 1) * SHIFTS.length;
    if (!(left >= 0)) throw new GeometryLimitError(`${s.where}: too many places for piers`);
  }
  for (const shift of SHIFTS)
    for (const s of axes) {
      const [from, to] = s.a[0] < s.b[0] || (s.a[0] === s.b[0] && s.a[1] < s.b[1]) ? [s.a, s.b] : [s.b, s.a];
      const dx = to[0] - from[0], dy = to[1] - from[1];
      const length = Math.hypot(dx, dy);
      const { first, last, count, t: placeOf } = stations(from, to, step, shift);
      if (count > MAX_PIERS) throw new GeometryLimitError(`${s.where}: too many places for piers`);
      const width = widthOf(s);
      const wing = Math.min(widest, width * 0.3);
      if (wing < 0.4) continue;
      for (let k = first; k < last; k++) {
        const t = placeOf(k);
        const x = from[0] + t * dx, y = from[1] + t * dy;
        const taken = ([u, v, street]) => {
          const off = Math.abs((x - u) * dy - (y - v) * dx) / length;
          if (street && !s.half && off < street + reach(s) + 1) return Math.abs((x - u) * dx + (y - v) * dy) / length < step * 0.62;
          return Math.hypot(x - u, y - v) < step * 0.62 && off < Math.max(3, width / 2);
        };
        if (used.some(taken)) continue;
        const axis = { a: [x, y], ux: dx / length, uy: dy / length };
        const bearing = band(axis, -0.72, 0.72, -wing, wing);
        if (!contains(outline, x, y) || bearing.some(([u, v]) => !contains(outline, u, v))) continue;
        if (!free([x, -y], Math.hypot(wing, 0.72))) continue;
        const top = bearing.map(([u, v]) => deck.height(u, v) + lift - style.thickness);
        const base = Math.min(...bearing.map(([u, v]) => ground.height(u, v)));
        const shoulder = Math.min(...top) - 0.55;
        if (shoulder - base < 0.9) continue;
        used.push([x, y, s.half ? reach(s) : 0]);
        if (x < ground.left || x >= ground.right || y < ground.top || y >= ground.bottom) continue;
        const shaft = band(axis, -0.5, 0.5, -wing * 0.58, wing * 0.58);
        const foot = shaft.map(([u, v]) => [u, -v, base - 0.2]);
        const neck = shaft.map(([u, v]) => [u, -v, shoulder]);
        const cap = bearing.map(([u, v], i) => [u, -v, top[i] + Math.min(0.05, style.thickness / 4)]);
        ground.reserve(48);
        for (let i = 0; i < 4; i++) {
          const j = (i + 1) % 4;
          quad(mesh, foot[i], neck[i], neck[j], foot[j]);
          quad(mesh, neck[i], cap[i], cap[j], neck[j]);
        }
      }
    }
}
