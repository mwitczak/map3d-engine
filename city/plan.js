export const MAX_TAPER = 12;

export function bounds(ring) {
  const x = ring.map(p => p[0]);
  const y = ring.map(p => p[1]);
  return { left: Math.min(...x), right: Math.max(...x), top: Math.min(...y), bottom: Math.max(...y) };
}

/** Whether a place lies inside polygons with holes. */
export function contains(polygons, x, y) {
  return polygons.some(polygon => {
    let inside = false;
    for (const ring of polygon) {
      let [u, v] = ring.at(-1);
      for (const [a, b] of ring) {
        if (b > y !== v > y && x < a + ((u - a) * (y - b)) / (v - b)) inside = !inside;
        u = a;
        v = b;
      }
    }
    return inside;
  });
}

export function at(s, t, offset) {
  return [s.a[0] + s.ux * t - s.uy * offset, s.a[1] + s.uy * t + s.ux * offset];
}

export function band(s, from, to, lo, hi) {
  return [at(s, from, lo), at(s, to, lo), at(s, to, hi), at(s, from, hi)];
}

/** What is painted on one piece of a street. A piece points east or south, so it can run against its street. */
function paintOf(street, flip, style) {
  const paint = { lanes: 0, divider: 0, oneway: 0 };
  const { lanes, bikes, turns } = street;
  const { left = 0, right = 0 } = bikes ?? {};
  if (style.cycleway && left + right) paint.bikes = flip ? [right, left] : [left, right];
  if (!lanes) return paint;
  const { forward = 0, backward = 0 } = lanes;
  paint.lanes = forward + backward;
  paint.divider = forward && backward ? (flip ? forward : backward) : 0;
  if (forward && !backward) paint.oneway = flip ? -1 : 1;
  else if (backward && !forward) paint.oneway = flip ? 1 : -1;
  const shown = [
    { direction: flip ? -1 : 1, arrows: turns?.forward },
    { direction: flip ? 1 : -1, arrows: turns?.backward },
  ].filter(({ arrows }) => arrows?.some(Boolean));
  if (shown.length) paint.turns = shown;
  return paint;
}

function endFlags(value, first, last, flip) {
  if (!value) return undefined;
  const start = (last && flip && !!value.end) || (first && !flip && !!value.start);
  const end = (last && !flip && !!value.end) || (first && flip && !!value.start);
  return start || end ? [start, end] : undefined;
}

/** Two lines meet where they give a node the same name, or else where their places agree to a centimetre. */
export const nodeName = ([x, y]) => (Math.round(x * 100) / 100 + 0) + ',' + (Math.round(y * 100) / 100 + 0);

/** The straight pieces of all streets and paths, in the order of their names. From here on Y points south. */
function pieces({ streets = [], paths = [] }, style, margin) {
  const unique = new Map();
  function add(prefix, where, { line, nodes, paint, material }, half, left, right, more) {
    let distance = 0;
    for (let i = 1; i < line.length; i++) {
      const p = line[i - 1], q = line[i];
      const dx = q[0] - p[0], dy = p[1] - q[1];
      const length = Math.hypot(dx, dy);
      const flip = (Math.abs(dx) + 1e-9 * length >= Math.abs(dy) ? dx : dy) < 0;
      const [a, b] = flip ? [q, p] : [p, q];
      const names = [nodes?.[i - 1] ?? nodeName(p), nodes?.[i] ?? nodeName(q)];
      // Places that round to one name are one place.
      if (length < 0.001 || (names[0] === names[1] && length < 0.02)) continue;
      if (length === Infinity) throw new RangeError(`${where}: line is too long`);
      const [start, end] = flip ? [names[1], names[0]] : names;
      const id = prefix + '/' + [start, end].sort().join('/');
      if (unique.has(id)) throw new TypeError(`${where}: the piece from ${names[0]} to ${names[1]} is there twice`);
      const { kerb = 0, paved = false, path, street } = more;
      const reach = Math.hypot(half + kerb + Math.max(left, right), street ? MAX_TAPER : 0);
      if (reach >= margin) throw new RangeError(`${where}: reaches ${reach.toFixed(1)} m, further than the margin`);
      const sign = flip ? -1 : 1;
      const first = i === 1, last = i === line.length - 1;
      const parking = street?.parking
        ? [flip ? street.parking.right : street.parking.left, flip ? street.parking.left : street.parking.right]
        : undefined;
      const giveWay = street ? endFlags(street.yield, first, last, flip) : undefined;
      const stop = street ? endFlags(street.stop, first, last, flip) : undefined;
      unique.set(id, {
        id,
        where,
        streetKey: street?.key,
        start,
        end,
        a: [a[0], -a[1]],
        b: [b[0], -b[1]],
        ux: (sign * dx) / length,
        uy: (sign * dy) / length,
        length,
        half,
        kerb,
        left: flip ? right : left,
        right: flip ? left : right,
        paved,
        ...(paved ? paintOf(street, flip, style) : { lanes: 0, divider: 0, oneway: 0 }),
        ...(paint && (paved || path) ? {
          paint, sign, progress: distance,
          ...(paint.station !== undefined ? { station: paint.station + distance + (flip ? length : 0) } : {}),
          ...(paint.flow ? { oneway: paint.flow * sign } : {}),
        } : {}),
        ...(material ? { material } : {}),
        ...(parking?.some(Boolean) ? { parking } : {}),
        ...(giveWay ? { yield: giveWay } : {}),
        ...(stop ? { stop } : {}),
        ...(street?.manholes === false ? { manholes: false } : {}),
        ...(path ? { path } : {}),
        ...(path === 'steps' ? {
          tread: more.tread,
          handrail: flip && more.handrail === 'left' ? 'right' : flip && more.handrail === 'right' ? 'left' : more.handrail,
        } : {}),
        ...(street?.onGround ? { onGround: true } : {}),
      });
      distance += length;
    }
  }
  for (const street of streets) {
    const { key, width, walks, paved = true } = street;
    const half = width / 2, left = walks?.left ?? 0, right = walks?.right ?? 0;
    const kerb = left || right || (half > 2 && paved) ? style.kerbWidth : 0;
    add('road/' + key, `Street ${JSON.stringify(key)}`, street, half, left, right, { kerb, paved, street });
  }
  for (const path of paths) {
    const { key, width, kind = 'path', tread = 0.4, handrail } = path;
    if (kind === 'cycleway' && !style.cycleway) continue;
    const prefix = kind === 'sidewalk' ? 'walk' : kind;
    add(prefix + '/' + key, `Path ${JSON.stringify(key)}`, path, 0, width / 2, width / 2,
      kind === 'sidewalk' ? {} : { path: kind, tread, handrail });
  }
  return [...unique.values()].sort((a, b) => (a.id < b.id ? -1 : 1));
}

export function hull(points) {
  points.sort(([x, y], [u, v]) => x - u || y - v);
  function chain(ps) {
    const result = [];
    for (const p of ps) {
      while (result.length >= 2) {
        const [x, y] = result.at(-2);
        const [u, v] = result.at(-1);
        if ((u - x) * (p[1] - y) - (v - y) * (p[0] - x) > 1e-9) break;
        result.pop();
      }
      result.push(p);
    }
    result.pop();
    return result;
  }
  return [...chain(points), ...chain(points.reverse())];
}

function offsets(s, role) {
  const h = s.half + (role === 'road' ? 0 : s.kerb);
  return role === 'road' || role === 'kerb' ? [-h, h] : [-h - s.left, h + s.right];
}

const outward = ({ s, end }) => (end ? [-s.ux, -s.uy] : [s.ux, s.uy]);
const axis = ({ s, end }, t) => at(s, end ? s.length - t : t, 0);

/** Point on one side of an arm, seen when leaving the junction. */
function edge({ s, end }, t, side, role) {
  const right = end ? side < 0 : side > 0;
  return at(s, end ? s.length - t : t, offsets(s, role)[right ? 1 : 0]);
}

/**
 * A road that splits into narrower branches keeps the gore between them open.
 * Only the outer edge of the two outermost branches tapers from the full width.
 */
function forks(arms, half) {
  if (arms.length < 3) return;
  // Of several widest arms it is the one that the branches lead away from. None if that could be two of them.
  const splits = arms.filter(({ s }) => s.half === half).map(main => split(main, arms, half)).filter(Boolean);
  return splits.length === 1 ? splits[0] : undefined;
}

function split(main, arms, half) {
  const [mx, my] = outward(main);
  const branches = arms
    .filter(a => a !== main && a.s.half < half)
    .map(arm => {
      const [x, y] = outward(arm);
      return { arm, dot: -(x * mx + y * my), turn: x * my - y * mx };
    })
    .filter(({ dot }) => dot > Math.SQRT1_2)
    .sort((a, b) => a.turn - b.turn);
  if (branches.length < 2) return;
  return {
    main,
    sides: [
      ['left', branches[0].arm, -1],
      ['right', branches.at(-1).arm, 1]
    ]
  };
}

/** The ground that each piece and each junction covers, before they are cut to one another. `ends` are the edges
 * across all dead ends, and `caps` those of streets that go on in a surface which is drawn separately, because their
 * node is in `joints`. */
export function streetPlan(city, style, margin, joints = []) {
  const strips = pieces(city, style, margin);
  const nodes = new Map();
  const areas = [];
  const caps = [], tips = [];
  const shared = new Set(joints);
  function connect(s, end) {
    const prefix = s.half ? 'node' : s.path === 'path' ? 'footway' : (s.path ?? 'path');
    const key = prefix + '/' + (end ? s.end : s.start);
    let list = nodes.get(key);
    if (!list) nodes.set(key, (list = []));
    list.push({ s, end });
    return list;
  }
  const ends = strips.map(s => ({ s, a: connect(s, false), b: connect(s, true) }));
  function enabled(s, role) {
    if (role === 'road') return s.half > 0;
    if (role === 'kerb') return s.kerb > 0;
    if (s.path) return role === s.path;
    return role === 'sidewalk' && (s.left > 0 || s.right > 0);
  }
  for (const role of ['road', 'kerb', 'sidewalk', 'path', 'cycleway', 'steps']) {
    for (const { s, a, b } of ends) {
      if (!enabled(s, role)) continue;
      const margin = Math.min(0.9, s.half * 0.4);
      const from = a.length > 1 ? 0 : -margin;
      const to = s.length + (b.length > 1 ? 0 : margin);
      const ring = band(s, from, to, ...offsets(s, role));
      for (const [arms, node, tip] of [[a, s.start, [ring[0], ring[3]]], [b, s.end, [ring[1], ring[2]]]]) {
        if (arms.length > 1) continue;
        tips.push(tip);
        if (s.half && shared.has(node)) {
          caps.push(tip);
          (s.beyond ??= [0, 0])[node === s.start ? 0 : 1] = margin;
        }
      }
      if (a.length > 1) ring.push(s.a);
      if (b.length > 1) ring.splice(2, 0, s.b);
      if (s.half && (role === 'kerb' || role === 'sidewalk')) {
        const [lo, hi] = offsets(s, role === 'kerb' ? 'road' : 'kerb');
        // With the corners of the carriageway, so that rounding moves both edges alike and no sliver stays between them.
        const across = role === 'kerb' ? [lo, hi] : [lo, -s.half, s.half, hi];
        if (a.length === 1) ring.push(...across.map(w => at(s, from, w)).reverse());
        if (b.length === 1) ring.splice(2, 0, ...across.map(w => at(s, to, w)));
      }
      areas.push({ id: s.id, role, ring, material: s.material });
    }
    for (const [id, arms] of nodes) {
      if (arms.length < 2 || !arms.some(({ s }) => enabled(s, role))) continue;
      const half = Math.max(...arms.map(({ s }) => s.half));
      const fork = forks(arms, half);
      const points = [];
      for (const { s, end } of arms) {
        const run = fork ? 0 : Math.min(s.length, MAX_TAPER, 4 * (half - s.half));
        for (const w of offsets(s, role)) {
          points.push(at(s, end ? s.length : 0, w));
          if (run > 0) points.push(at(s, end ? s.length - run : run, w));
        }
      }
      const ring = hull(points);
      // Rotated variants of the same paver may have different ids. Only fill the
      // uncovered wedge of a path joint, using the material of a real arm.
      const material = arms.find(({ s }) => s.material && s.material !== style.cycleway)?.s.material ??
        arms[0].s.material;
      if (ring.length >= 3) areas.push({ id, role, ring, arms, material });
      if (!fork) continue;
      const { main, sides } = fork;
      for (const [name, arm, side] of sides) {
        const run = Math.min(arm.s.length, MAX_TAPER, 4 * (half - arm.s.half));
        const taper = hull([
          edge(main, 0, -side, role),
          edge(arm, 0, side, role),
          edge(arm, run, side, role),
          axis(arm, 0),
          axis(arm, run)
        ]);
        if (taper.length >= 3) areas.push({ id: id + '/' + name, role, ring: taper, arms: [main, arm] });
      }
    }
  }
  return { strips, areas, caps, ends: tips };
}
