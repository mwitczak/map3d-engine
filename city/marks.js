import { Near } from './near.js';
import { MAX_TAPER, at, band, bounds, hull } from './plan.js';
import { anchorLegends, between, joinBands, laneGaps, mappedRows, paintHatches, paintRow, paintWay, panel } from './paint.js';
import { GeometryLimitError, hash, split, stationSpan } from './shape.js';

const EPS = 1e-6;
const CROSSING_MARGIN_METERS = 0.25;
const key = n => Math.round(n / EPS);
const south = ([x, y]) => [x, -y];
const station = (s, [x, y]) => (x - s.a[0]) * s.ux + (y - s.a[1]) * s.uy;
const offset = (s, [x, y]) => (y - s.a[1]) * s.ux - (x - s.a[0]) * s.uy;
const aligned = (s, t) => Math.abs(s.ux * t.uy - s.uy * t.ux) < 1e-8 && Math.abs(offset(s, t.a)) < EPS;

function forks(s, node, arms) {
  const away = r => (r.start === node ? 1 : -1);
  return (
    arms.some(r => r.half < s.half) &&
    arms.every(r => r === s || (r.half <= s.half && away(r) * away(s) * (r.ux * s.ux + r.uy * s.uy) < -Math.SQRT1_2))
  );
}

function beyondFork(s, node, arms, roads) {
  const name = 'node/' + node;
  const beyond = new Set([name, name + '/left', name + '/right']);
  const forward = s.end === node ? 1 : -1;
  for (const arm of arms) {
    if (arm.half >= s.half) continue;
    let road = arm;
    let from = node;
    let run = 0;
    for (;;) {
      beyond.add(road.id);
      run += road.length;
      if (run > s.half) break;
      const next = road.start === from ? road.end : road.start;
      const joined = roads.filter(r => r.start === next || r.end === next);
      const after = joined.find(r => r !== road);
      if (joined.length !== 2 || !after || after.half >= s.half) break;
      const heading = after.start === next ? forward : -forward;
      if (heading * (after.ux * s.ux + after.uy * s.uy) < Math.SQRT1_2) break;
      beyond.add('node/' + next);
      road = after;
      from = next;
    }
  }
  return beyond;
}

function crossingSite(s, t, marked, roads) {
  const ordinary = { s, centre: at(s, t, 0), marked };
  const end = Math.abs(t - s.length) <= EPS;
  if (!end && Math.abs(t) > EPS) return ordinary;
  const node = end ? s.end : s.start;
  const centre = end ? s.b : s.a;
  const arms = roads.filter(r => r.start === node || r.end === node);
  if (forks(s, node, arms)) {
    const beyond = beyondFork(s, node, arms, roads);
    return { ...ordinary, fork: { arms, beyond, end } };
  }
  if (arms.length !== 2) return ordinary;
  const other = arms[0] === s ? arms[1] : arms[0];
  if (!other.paved || s.half !== other.half || aligned(s, other)) return ordinary;
  const p = other.start === node ? other.a : other.b;
  if (Math.hypot(p[0] - centre[0], p[1] - centre[1]) > EPS) return ordinary;
  const sign = end ? -1 : 1;
  const next = other.start === node ? 1 : -1;
  const dx = s.ux * sign - other.ux * next;
  const dy = s.uy * sign - other.uy * next;
  const length = Math.hypot(dx, dy);
  if (length <= Math.SQRT2) return ordinary;
  const scale = (dx < 0 || (dx === 0 && dy < 0) ? -1 : 1) / length;
  const ux = dx * scale,
    uy = dy * scale;
  return {
    s: { ...s, id: 'node/' + node, a: centre, ux, uy },
    centre,
    marked,
    bend: { arms, cos: length / 2, sin: Math.abs(s.ux * other.uy - s.uy * other.ux) / length }
  };
}

const armsOf = site => (site.bend ?? site.fork)?.arms;

function nearby(a, b, limit) {
  if (Math.hypot(a.centre[0] - b.centre[0], a.centre[1] - b.centre[1]) >= limit - EPS) return false;
  return (
    aligned(a.s, b.s) ||
    !!armsOf(a)?.some(r => aligned(r, b.s) || armsOf(b)?.some(t => aligned(r, t))) ||
    !!armsOf(b)?.some(r => aligned(r, a.s))
  );
}

function crossings({ crossings = [], paths = [] }, roads, style) {
  const sites = [];
  for (const { at: place, marked = true, stop = false, cycle, width, combined, derived } of crossings) {
    if (!place) continue;
    const p = south(place);
    let best = Infinity;
    let matches = [];
    for (const s of roads) {
      if (!s.paved) continue;
      const t = station(s, p);
      if (t < -EPS || t > s.length + EPS) continue;
      const d = key(Math.abs(offset(s, p)));
      if (d > best || d > key(Math.min(4, s.half))) continue;
      if (d < best) {
        best = d;
        matches = [];
      }
      const site = crossingSite(s, t, marked, roads);
      if (style.markings) Object.assign(site, { cycle, pathWidth: width, combined, derived });
      if (stop) site.stop = true;
      if (!matches.some(other => aligned(other.s, site.s))) matches.push(site);
    }
    if (marked && matches.some(site => site.fork)) matches = matches.filter(site => site.fork);
    if (matches.length === 1 || !marked) sites.push(...matches);
  }
  const lines = [
    ...crossings.filter(c => c.line),
    ...paths.filter(p => p.kind === 'cycleway' && !p.paint)
      .map(({ line, width }) => ({ line, width, cycle: true, across: true, derived: true })),
  ];
  for (const { line, width, marked = true, cycle = false, across = false, stop = false, combined, derived } of lines) {
    if (cycle && marked && !style.cycleway) continue;
    for (let i = 1; i < line.length; i++) {
      const a = south(line[i - 1]), b = south(line[i]);
      const length = Math.hypot(a[0] - b[0], a[1] - b[1]);
      for (const s of roads) {
        if (!s.paved) continue;
        const u = offset(s, a), v = offset(s, b);
        if (Math.abs(u - v) < EPS) continue;
        if ((across || style.markings) && Math.abs(u - v) < 0.6 * length) continue;
        const f = u / (u - v);
        if (f < -EPS || f > 1 + EPS) continue;
        const t = station(s, a) * (1 - f) + station(s, b) * f;
        if (t < -EPS || t > s.length + EPS) continue;
        const site = crossingSite(s, t, marked, roads);
        if (marked) {
          site.pathWidth = width;
          site.cycle = cycle;
          if (style.markings) {
            Object.assign(site, { combined, derived });
            if (!site.bend && !site.fork) {
              const slope = (station(s, b) - station(s, a)) / (v - u);
              if (Math.abs(slope) <= style.markings.crossing.maxSkew + EPS) site.skew = slope;
            }
          }
          if (stop) site.stop = true;
        }
        sites.push(site);
      }
    }
  }
  const unmarked = sites.filter(site => !site.marked);
  return sites
    .filter(site => site.marked && !unmarked.some(p => nearby(p, site, 2)))
    .sort(
      (a, b) =>
        Number(!!a.derived) - Number(!!b.derived) ||
        Number(!!b.combined) - Number(!!a.combined) ||
        Number(!!a.cycle) - Number(!!b.cycle) ||
        Number(!!a.pathWidth) - Number(!!b.pathWidth) ||
        key(a.centre[0]) - key(b.centre[0]) ||
        key(a.centre[1]) - key(b.centre[1]) ||
        (b.pathWidth ?? 0) - (a.pathWidth ?? 0) ||
        (a.s.id < b.s.id ? -1 : a.s.id > b.s.id ? 1 : 0)
    );
}

const bikeEdges = (s, side) => (side ? [s.half - s.bikes[1], s.half] : [-s.half, s.bikes[0] - s.half]);

function bikeDirection(s, side) {
  const label = (s.sign === -1 ? !side : side) ? 'right' : 'left';
  return (s.paint?.bikeFlow?.[label] ?? 0) * (s.sign ?? 1);
}

function bikeArm(s, node, side, roads, mutual = true) {
  if (!mutual && s.mixed?.some(link => link.node === node && link.side === side)) return;
  let best;
  let straight = Math.SQRT1_2;
  for (const road of roads) {
    if (road === s || (road.start !== node && road.end !== node)) continue;
    const same = (road.start === node) !== (s.start === node);
    const heading = (same ? 1 : -1) * (road.ux * s.ux + road.uy * s.uy);
    if (heading <= straight) continue;
    const across = same ? side : side ? 0 : 1;
    straight = heading;
    const compatible = (same ? 1 : -1) * bikeDirection(s, side) * bikeDirection(road, across) >= 0;
    best = compatible && road.bikes?.[across] ? { road, side: across } : undefined;
  }
  if (!best || !mutual) return best;
  const back = bikeArm(best.road, node, best.side, roads, false);
  return back?.road === s ? best : undefined;
}

function changesWidth(s, arm) {
  if (s.half === arm.half) return false;
  const dot = s.ux * arm.ux + s.uy * arm.uy;
  if (s.end === arm.start || s.start === arm.end) return dot > Math.SQRT1_2;
  if (s.start === arm.start || s.end === arm.end) return dot < -Math.SQRT1_2;
  return false;
}

function junctionArms(joins, node, s, clearance, through) {
  for (const arm of joins.get(node)) {
    let road = arm, from = node;
    let reach = s.paint ? Math.SQRT2 * (s.half + clearance) : 0;
    while (!through.has(road.id)) {
      through.add(road.id);
      reach -= road.length;
      if (reach < 0 || road === s) break;
      const end = road.start === from ? road.end : road.start;
      const pair = joins.get(end);
      if (pair.length !== 2) break;
      const next = pair[0] === road ? pair[1] : pair[0];
      const sign = (road.start === end) === (next.start === end) ? -1 : 1;
      if (next.half !== road.half || sign * (road.ux * next.ux + road.uy * next.uy) < Math.SQRT1_2) break;
      through.add('node/' + end);
      road = next;
      from = end;
    }
  }
}

function junctions(areas, roads, clearance, joins, roundabouts = []) {
  const byId = new Map(roads.map(s => [s.id, s]));
  for (const s of roads) {
    for (const node of [s.start, s.end]) {
      const arms = joins.get(node) ?? [];
      arms.push(s);
      joins.set(node, arms);
    }
  }
  const smooth = new Map();
  for (const [node, arms] of joins) {
    if (arms.length !== 2) continue;
    const [a, b] = arms;
    if (!a.paint || !b.paint) continue;
    const sign = (a.start === node) === (b.start === node) ? -1 : 1;
    if (a.half !== b.half || sign * (a.ux * b.ux + a.uy * b.uy) < 0.97) continue;
    for (const s of arms) {
      const ids = smooth.get(s) ?? new Set();
      ids.add('node/' + node);
      ids.add(s === a ? b.id : a.id);
      smooth.set(s, ids);
    }
  }
  const inset = Math.max(0, clearance - CROSSING_MARGIN_METERS);
  const masks = areas
    .filter(a => a.role === 'road')
    .map(area => ({ ...bounds(area.ring), ...area, road: byId.get(area.id) }));
  for (const { island } of roundabouts) {
    const ring = island.map(south);
    masks.push({ ...bounds(ring), ring, island: true });
  }
  const maskIndex = new Near(masks.map(m => ({ ...m, box: [m.left, m.top, m.right, m.bottom] })));
  return (s, join, through) => {
    const gaps = [];
    if (through?.size)
      for (const node of [s.start, s.end])
        if (through.has('node/' + node)) junctionArms(joins, node, s, clearance, through);
    const side = p => {
      const d = offset(s, p);
      return Math.abs(Math.abs(d) - s.half) < EPS ? Math.sign(d) * s.half : d;
    };
    const reach = s.half + clearance;
    const left = Math.min(s.a[0], s.b[0]) - reach;
    const right = Math.max(s.a[0], s.b[0]) + reach;
    const top = Math.min(s.a[1], s.b[1]) - reach;
    const bottom = Math.max(s.a[1], s.b[1]) + reach;
    for (const m of maskIndex.around([left, top, right, bottom], 0)) {
      if (
        m.left > right ||
        m.right < left ||
        m.top > bottom ||
        m.bottom < top ||
        through?.has(m.id) ||
        smooth.get(s)?.has(m.id) ||
        (join && (m.id === join.s.id || join.fork?.beyond.has(m.id) || (m.road && armsOf(join)?.includes(m.road)))) ||
        (m.road && m.road.half === s.half && aligned(s, m.road))
      )
        continue;
      const [below] = split(m.ring, side, s.half);
      const [, overlap] = split(below, side, -s.half);
      if (overlap.length < 3) continue;
      const distances = overlap.map(p => station(s, p));
      const from = Math.min(...distances) - clearance;
      const to = Math.max(...distances) + clearance;
      if (from < s.length && to > 0) {
        const fullMargin = m.road ? changesWidth(s, m.road) : m.arms?.some(({ s: arm }) => changesWidth(s, arm));
        const offsets = overlap.map(p => offset(s, p));
        const parallel =
          !!m.road && Math.abs(s.ux * m.road.ux + s.uy * m.road.uy) > Math.SQRT1_2 && !changesWidth(s, m.road);
        const lo = Math.min(...offsets);
        const hi = Math.max(...offsets);
        if (m.island && hi - lo < EPS) continue;
        const gap = [from, to, fullMargin ? 0 : inset, lo, hi];
        if (parallel || m.island) gap.push(overlap);
        gaps.push(gap);
      }
    }
    return gaps;
  };
}

// Each quadrilateral adds eight endpoint events to the polygon-clipping sweep.
const MARKS_PER_STRIP = 4096;
const MARKS_PER_TILE = 1_000_000 / 8;

function arrowShape(arrow) {
  if (arrow === 'merge-left' || arrow === 'merge-right') {
    const merge = [
      [-1.6, -0.12],
      [0.15, -0.12],
      [0.62, 0.35],
      [0.9, 0.12],
      [1.05, 0.92],
      [0.24, 0.72],
      [0.45, 0.52],
      [-0.02, 0.12],
      [-1.6, 0.12]
    ];
    return arrow === 'merge-left' ? merge.map(([x, y]) => [x, -y]) : merge;
  }
  const stem = [[-1.6, -0.12]];
  if (arrow.startsWith('straight')) stem.push([0.65, -0.12], [0.65, -0.44], [1.6, 0], [0.65, 0.44], [0.65, 0.12]);
  if (arrow !== 'straight') {
    if (stem.length === 1) stem.push([0.32, -0.12]);
    else stem.push([0.32, 0.12]);
    stem.push([0.52, 0.5], [0.82, 0.5], [0.28, 1], [-0.26, 0.5], [0.21, 0.5], [0.01, 0.12]);
  }
  stem.push([-1.6, 0.12]);
  return arrow.endsWith('left') ? stem.map(([x, y]) => [x, -y]) : stem;
}

function visible(s, { left, top, right, bottom }) {
  const wide = s.half + MAX_TAPER;
  let from = 0, to = s.length;
  for (const [a, u, low, high] of [[s.a[0], s.ux, left - wide, right + wide], [s.a[1], s.uy, top - wide, bottom + wide]]) {
    if (Math.abs(u) < 1e-9) {
      if (a < low || a > high) return;
      continue;
    }
    const ends = [(low - a) / u, (high - a) / u];
    from = Math.max(from, Math.min(...ends));
    to = Math.min(to, Math.max(...ends));
  }
  return from <= to ? [from, to] : undefined;
}

function lanes(plan, s, shown, gaps, style, grid) {
  const { lineWidth, dashLength, dashGap } = style;
  const [left, right] = s.bikes ?? [0, 0];
  const low = -s.half + left;
  const high = s.half - right;
  const laneWidth = (high - low) / (s.lanes || 1);
  if (s.lanes > 1 && lineWidth >= laneWidth) throw new RangeError(`${s.where}: lanes are not wider than lineWidth`);
  for (const { direction, arrows } of lineWidth < laneWidth ? s.turns ?? [] : []) {
    for (const back of [5.5, 9.5, 13.5]) {
      const t = direction === 1 ? s.length - back : back;
      if (t < 2 || t > s.length - 2 || gaps.some(([a, b]) => a < t + 2 && b > t - 2)) continue;
      const edge = direction * s.trafficSide === 1 ? high : low;
      const scale = Math.min(1, (laneWidth - lineWidth) * 0.45);
      for (let i = 0; i < arrows.length; i++) {
        const arrow = arrows[i];
        if (!arrow) continue;
        // OpenStreetMap orders turn lanes from the driver's left on either side of the road.
        const centre = s.trafficSide === 1 ? edge - direction * (arrows.length - i - 0.5) * laneWidth
          : edge + direction * (i + 0.5) * laneWidth;
        plan(s, 'arrow', 1, () =>
          arrowShape(arrow).map(([x, y]) => at(s, t + direction * x, centre + direction * y * scale))
        );
      }
      break;
    }
  }
  const period = dashLength + dashGap;
  const base = s.a[0] * s.ux + s.a[1] * s.uy;
  const clearance = style.junctionClearance;
  for (let i = 1; i < s.lanes; i++) {
    const centre = i * laneWidth + low;
    const lo = centre - lineWidth / 2;
    const hi = centre + lineWidth / 2;
    between(laneGaps(s, gaps, lo, hi, clearance), s.length, (from, to) => {
      if (to - from <= EPS) return;
      function stripe(a, b) {
        if (b - a <= EPS) return;
        grid.checkSpan(lineWidth);
        if (s.lanes > 2 && i !== s.divider) grid.checkSpan(laneWidth - lineWidth);
        if ((a === from && from > 0) || (b === to && to < s.length)) grid.checkSpan(style.junctionClearance);
        return band(s, a, b, lo, hi);
      }
      if (i === s.divider) {
        plan(s, 'lane', 1, () => stripe(from, to));
        return;
      }
      const first = Math.max(from, shown[0]);
      if (first >= Math.min(to, shown[1])) return;
      const start = Math.floor((base + first) / period) * period - base;
      plan(s, 'lane', Math.ceil((Math.min(to, shown[1]) - start) / period), j => {
        const t = start + j * period;
        if (t >= to || (t < from && dashLength <= from - t)) return;
        grid.checkSpan(dashLength);
        const end = t + dashLength;
        if (t > from || end < to) grid.checkSpan(dashGap);
        return stripe(Math.max(from, t), Math.min(to, end));
      });
    });
  }
}

function bikeLanes(plan, s, joins, gapsOf, reserved, grid, spans) {
  for (const side of [0, 1]) {
    const width = s.bikes?.[side];
    if (!width) continue;
    grid.checkSpan(width);
    const [low, high] = bikeEdges(s, side);
    const material = s.paint?.materials?.[(s.sign === -1 ? !side : side) ? 'right' : 'left'];
    const surface = ring => material ? { ring, material, variant: side } : ring;
    const own = reserved.get(s) ?? [];
    const mixedAt = node => s.mixed?.some(link => link.node === node && link.side === side);
    const through = new Set(), tips = [];
    for (const [node, t] of [
      [s.start, 0],
      [s.end, s.length]
    ]) {
      const mixed = mixedAt(node);
      const next = mixed ? undefined : bikeArm(s, node, side, joins.get(node));
      if (!mixed && !next) continue;
      through.add('node/' + node);
      if (!next) continue;
      const join = () => {
        if (s.id > next.road.id) return;
        const u = next.road.start === node ? 0 : next.road.length;
        const [from, to] = bikeEdges(next.road, next.side);
        const joint = hull([at(s, t, low), at(s, t, high), at(next.road, u, from), at(next.road, u, to)]);
        if (joint.length >= 3) plan(s, 'bikeLane', 1, () => surface(joint));
      };
      if (spans) tips.push({ node, t, next, join });
      else if (!own.some(([a, b]) => a < t && b > t)) join();
    }
    const gaps = gapsOf(s, undefined, through).filter(gap => gap[3] < high - EPS && gap[4] > low + EPS);
    between([...gaps, ...own], s.length, (from, to) => {
      if (to - from <= EPS) return;
      const [before, after] = s.beyond ?? [0, 0];
      const draw = () => plan(s, 'bikeLane', 1, () => surface(panel(s, -1 - side, low, high,
        from === 0 ? -before : from, to === s.length ? to + after : to)));
      if (!spans) return draw();
      const continued = (from === 0 && (before || mixedAt(s.start))) || (to === s.length && (after || mixedAt(s.end)));
      const links = tips.filter(({ t }) => from <= t && t <= to);
      spans.add({ s, side, low, high, from, to, draw, continued, links });
    });
  }
}

function drawBikeLanes(spans) {
  const ends = new Map();
  const keyOf = (node, s, side) => node + '/' + s.id + '/' + side;
  for (const span of spans) for (const { node } of span.links)
    ends.set(keyOf(node, span.s, span.side), span);
  for (const first of spans) {
    const run = new Set([first]);
    let length = 0, minimum = 0, continued = false;
    for (const span of run) {
      spans.delete(span);
      const { s, from, to, links, side } = span;
      length += to - from;
      if (span.continued) continued = true;
      let cut = from > 0 || to < s.length;
      for (const link of links) {
        const other = ends.get(keyOf(link.node, link.next.road, link.next.side));
        if (other) run.add(other);
        else {
          link.join = undefined;
          cut = true;
        }
      }
      if (cut) minimum = Math.max(minimum, 2 * s.bikes[side]);
    }
    for (const { s, low, high, from, to, draw, links } of run) {
      if (!continued && length < minimum) {
        (s.bikeCuts ??= []).push([from, to, low, high]);
        continue;
      }
      for (const link of links) link.join?.();
      draw();
    }
  }
}

const BAY_TICKS = {
  parallel: [2.0, 5.5, 0],
  diagonal: [3.6, 3.2, 2.0],
  perpendicular: [4.5, 2.6, 0],
};

function approachSpans(s) {
  const [left, right] = s.bikes ?? [0, 0];
  const low = -s.half + left, high = s.half - right;
  const spans = [];
  const divider = s.paint?.divider !== undefined ? s.paint.divider * s.sign :
    s.divider > 0 ? low + s.divider * ((high - low) / (s.lanes || 1)) : 0;
  for (const dir of [1, -1]) {
    if (s.oneway && s.oneway !== dir) continue;
    const right = dir === s.trafficSide;
    const start = s.oneway || !right ? low : divider;
    const end = s.oneway || right ? high : divider;
    const inset = Math.min(0.2, (end - start) * 0.15);
    if (end - start - 2 * inset >= 0.6) spans.push([dir, start + inset, end - inset]);
  }
  return spans;
}

function rowSpans(s) {
  let motor = approachSpans(s);
  const cycles = [];
  for (const side of [0, 1]) {
    if (!s.bikes?.[side]) continue;
    const [lo, hi] = bikeEdges(s, side);
    const flow = s.paint?.bikeFlow?.[(s.sign === -1 ? !side : side) ? 'right' : 'left'];
    if (flow === 0) cycles.push([-s.trafficSide, lo, (lo + hi) / 2], [s.trafficSide, (lo + hi) / 2, hi]);
    else cycles.push([flow ? s.sign * flow : side ? s.trafficSide : -s.trafficSide, lo, hi]);
  }
  for (const band of s.paint?.bands ?? []) {
    if (!band.direction) continue;
    const d = band.offset * s.sign;
    const lo = d - band.width / 2, hi = d + band.width / 2;
    if (lo < -s.half || hi > s.half) continue;
    cycles.push([band.direction * s.sign, lo, hi]);
    const next = [];
    for (const [dir, a, b] of motor) {
      if (hi <= a || lo >= b) next.push([dir, a, b]);
      else {
        if (lo - a > 0.6) next.push([dir, a, lo - 0.1]);
        if (b - hi > 0.6) next.push([dir, hi + 0.1, b]);
      }
    }
    motor = next;
  }
  return { motor, cycles };
}

function yieldTriangles(plan, s, t, dir, lo, hi) {
  const span = hi - lo;
  const count = Math.max(2, Math.floor(span / 0.85));
  const stepW = span / count;
  const halfW = Math.min(0.28, stepW * 0.36);
  plan(s, 'yield', count, i => {
    const lat = lo + (i + 0.5) * stepW;
    return [
      at(s, t - dir * 0.55, lat),
      at(s, t + dir * 0.25, lat - halfW),
      at(s, t + dir * 0.25, lat + halfW),
    ];
  });
}

function stopRect(plan, s, t, lo, hi) {
  plan(s, 'stop', 1, () => band(s, t - 0.19, t + 0.19, lo, hi));
}

function endMarkings(plan, s, dir, blocked, mode) {
  if (s.length < 4 || s.half < 2.0) return;
  const endPos = dir === 1 ? s.length : 0;
  let edge = 0;
  for (const [a, b] of blocked) {
    if (dir === 1 && b > s.length - 0.5 && a < s.length) edge = Math.max(edge, s.length - a);
    if (dir === -1 && a < 0.5 && b > 0) edge = Math.max(edge, b);
  }
  const t = dir === 1 ? endPos - edge - 0.65 : endPos + edge + 0.65;
  if (t < 0.6 || t > s.length - 0.6) return;
  if (blocked.some(([a, b]) => a < t + 0.25 && b > t - 0.25)) return;
  const spans = approachSpans(s).filter(([d]) => d === dir);
  for (const [, lo, hi] of spans) {
    if (mode === 'stop') stopRect(plan, s, t, lo, hi);
    else yieldTriangles(plan, s, t, dir, lo, hi);
  }
}

function parkingMarkings(plan, s, shown, blocked) {
  if (!s.parking) return;
  between(blocked, s.length, (from, to) => {
    const origin = from + 0.8;
    const loT = Math.max(origin, shown[0] - 6), hiT = Math.min(to - 0.8, shown[1] + 6);
    if (to - 0.8 - origin < 2.4 || hiT < loT) return;
    for (const side of [0, 1]) {
      const kind = s.parking[side];
      if (!kind) continue;
      const [depthM, pitchM, slantM] = BAY_TICKS[kind];
      const depth = Math.min(depthM, s.half * 0.65);
      if (depth < 0.8) continue;
      const slant = slantM * (depth / depthM);
      const pitch = Math.max(pitchM, (to - from) / 48);
      const sign = side === 0 ? -1 : 1;
      const edge = s.half - 0.15;
      const inner = edge - depth;
      const w = 0.08;
      const len = Math.hypot(depth, slant) || 1;
      const tx = slant / len, ty = depth / len;
      const first = Math.ceil((loT - origin) / pitch);
      const end = Math.min(48, Math.floor((hiT - origin) / pitch) + 1);
      if (first >= end) continue;
      plan(s, 'parking', end - first, i => {
        const cx = origin + (first + i) * pitch;
        if (cx > hiT) return;
        const t0 = cx - slant, t1 = cx;
        if (Math.min(t0, t1) < from + 0.2 || Math.max(t0, t1) > to - 0.2) return;
        const off0 = sign * inner, off1 = sign * edge;
        return [
          at(s, t0 - w * ty, off0 + sign * w * tx),
          at(s, t1 - w * ty, off1 + sign * w * tx),
          at(s, t1 + w * ty, off1 - sign * w * tx),
          at(s, t0 + w * ty, off0 - sign * w * tx),
        ];
      });
    }
  });
}

function calmingMarkings(plan, roads, calming = [], junctionsAndCrossings, grid) {
  const calmMap = new Map();
  if (!calming.length) return calmMap;
  const defaults = { table: 6, hump: 3.6, cushion: 2.8, rumble: 3 };
  for (const item of calming) {
    const p = south(item.at);
    if (p[0] < grid.left - 12 || p[0] > grid.right + 12 || p[1] < grid.top - 12 || p[1] > grid.bottom + 12) continue;
    let best, bestD = Infinity, bestT = 0;
    for (const s of roads) {
      if (!s.paved) continue;
      const t = station(s, p);
      if (t < 1 || t > s.length - 1) continue;
      const d = Math.abs(offset(s, p));
      if (d < s.half && d < bestD) { best = s; bestD = d; bestT = t; }
    }
    if (!best) continue;
    const kind = item.kind ?? 'hump';
    const halfAlong = (item.length ?? defaults[kind]) / 2;
    const halfAcross = best.half - 0.4;
    if (halfAcross < 1.2) continue;
    const blocked = junctionsAndCrossings(best);
    if (blocked.some(([a, b]) => a < bestT + halfAlong + 0.5 && b > bestT - halfAlong - 0.5)) continue;
    const list = calmMap.get(best) ?? [];
    list.push([bestT - halfAlong - 0.5, bestT + halfAlong + 0.5]);
    calmMap.set(best, list);
    if (kind === 'table') {
      plan(best, 'calming', 1, () => band(best, bestT - halfAlong, bestT + halfAlong, -halfAcross, halfAcross));
      for (const side of [-1, 1]) {
        const atT = bestT + side * (halfAlong - 0.15);
        plan(best, 'calmingMark', 1, () => band(best, atT - 0.15, atT + 0.15, -halfAcross, halfAcross));
      }
    } else if (kind === 'hump') {
      plan(best, 'calming', 1, () => band(best, bestT - halfAlong, bestT + halfAlong, -halfAcross, halfAcross));
      const count = Math.max(2, Math.min(6, Math.floor(halfAcross / 0.9)));
      const stepW = (halfAcross * 2) / count;
      const base = Math.min(stepW * 0.65, 1.0);
      const tip = Math.min(halfAlong * 0.85, 1.1);
      for (const side of [-1, 1]) {
        const edge = bestT + side * (halfAlong - 0.1);
        plan(best, 'calmingMark', count, i => {
          const lat = -halfAcross + stepW * (i + 0.5);
          return [at(best, edge, lat - base / 2), at(best, edge, lat + base / 2), at(best, edge - side * tip, lat)];
        });
      }
    } else if (kind === 'cushion') {
      for (const side of [-1, 1]) {
        const c = side * halfAcross * 0.45;
        plan(best, 'calming', 1, () => band(best, bestT - halfAlong, bestT + halfAlong, c - 0.85, c + 0.85));
      }
    } else {
      const count = Math.max(2, Math.min(6, Math.round((halfAlong * 2) / 0.5)));
      plan(best, 'calmingMark', count, i => {
        const atT = bestT - halfAlong + ((halfAlong * 2) * (i + 0.5)) / count;
        return band(best, atT - 0.11, atT + 0.11, -halfAcross, halfAcross);
      });
    }
  }
  return calmMap;
}

function manholeAndDrainMarkings(plan, s, shown, blocked, style) {
  if (!s.paved || s.half < 2.5 || s.length < 6 || s.manholes === false) return;
  const proj = s.a[0] * s.ux + s.a[1] * s.uy;
  const margin = 3;
  const stations = (start, end, period) => {
    const first = Math.ceil((proj + start) / period);
    const last = Math.floor((proj + end) / period);
    if (stationSpan(first, last) >= MARKS_PER_STRIP) throw new GeometryLimitError(`${s.where}: too many markings`);
    return [first, last];
  };
  const clear = (t, r) => !blocked.some(([a, b]) => a < t + r && b > t - r);
  if (style.manhole) {
    const period = 50;
    const [kFrom, kTo] = stations(Math.max(margin, shown[0]), Math.min(s.length - margin, shown[1]), period);
    for (let k = kFrom; k <= kTo; k++) {
      const h = hash(`mh/${k}/${Math.round(s.a[0])},${Math.round(s.a[1])},${Math.round(s.b[0])},${Math.round(s.b[1])}`);
      const t = k * period - proj + ((((h >>> 3) % 1000) / 999) - 0.5) * 16;
      if (t < margin || t > s.length - margin || !clear(t, 0.8)) continue;
      const lateral = ((h >>> 13) & 1 ? 1 : -1) * s.half * 0.4;
      const r = 0.42, oct = [];
      for (let i = 0; i < 8; i++) {
        const ang = (i * Math.PI) / 4 + Math.PI / 8;
        oct.push(at(s, t + Math.cos(ang) * r, lateral + Math.sin(ang) * r));
      }
      plan(s, 'manhole', 1, () => oct);
    }
  }
  if (style.drain) {
    const period = 27;
    between(blocked, s.length, (from, to) => {
      const start = Math.max(from + 1.5, margin, shown[0] - 2);
      const end = Math.min(to - 1.5, s.length - margin, shown[1] + 2);
      if (end - start < 8) return;
      const [kFrom, kTo] = stations(start, end, period);
      for (let k = kFrom; k <= kTo; k++) {
        const h = hash(`dr/${k}/${Math.round(s.a[0])},${Math.round(s.a[1])},${Math.round(s.b[0])},${Math.round(s.b[1])}`);
        const t = k * period - proj + ((((h >>> 4) % 1000) / 999) - 0.5) * 6;
        if (t < start || t > end || !clear(t, 0.7)) continue;
        const side = h & 1 ? 1 : -1;
        const lat = side * (s.half - 0.37);
        plan(s, 'drain', 1, () => band(s, t - 0.21, t + 0.21, lat - 0.12, lat + 0.12));
      }
    });
  }
}

function stepTreads(plan, strips, grid) {
  for (const s of strips) {
    if (s.path !== 'steps') continue;
    const shown = visible(s, grid);
    if (!shown) continue;
    const spacing = s.tread ?? 0.4;
    const count = Math.min(60, Math.floor(s.length / spacing));
    if (count < 1) continue;
    const pitch = s.length / count;
    const depth = Math.min(0.22, pitch * 0.35);
    const halfD = depth / 2;
    plan(s, 'tread', count, i => {
      const d = pitch * (i + 0.5);
      if (d < shown[0] - 1 || d > shown[1] + 1) return;
      return band(s, d - halfD, d + halfD, -s.left * 0.85, s.right * 0.85);
    });
  }
}

function crossingSize(site, sites, style) {
  const { crossingWidth: walk, markings } = style;
  const width = Math.min(walk, site.pathWidth ?? walk);
  if (!markings) return width;
  const { minWalk, block } = markings.crossing;
  if (site.combined) return width + walk - block;
  if (site.cycle) return width;
  let room = Math.max(minWalk, width);
  for (const other of sites) {
    if (!other.cycle || other.combined || !nearby(site, other, walk + block)) continue;
    const d = Math.hypot(site.centre[0] - other.centre[0], site.centre[1] - other.centre[1]);
    const free = 2 * (d - block) - Math.min(walk, other.pathWidth ?? walk);
    room = Math.min(room, Math.max(minWalk, free));
  }
  return room;
}

function across({ s, skew = 0 }, a, b, lo, hi) {
  return [at(s, a + lo * skew, lo), at(s, b + lo * skew, lo),
    at(s, b + hi * skew, hi), at(s, a + hi * skew, hi)];
}

function cycleSite(plan, site, a, b, width, patterns, grid) {
  const { s, bend } = site;
  plan(s, 'bikeCrossing', 1, () => across(site, a, b, -width, width), bend?.arms);
  if (!patterns) return;
  const { block, blockGap } = patterns.crossing;
  grid.checkSpan(block);
  grid.checkSpan(blockGap);
  const count = Math.floor((2 * width + blockGap) / (block + blockGap));
  for (const edge of [a, b - block]) {
    plan(s, 'crossing', count, i => {
      const lo = (i - (count - 1) / 2) * (block + blockGap) - block / 2;
      return across(site, edge, edge + block, lo, lo + block);
    }, bend?.arms);
  }
}

function approachRows(plan, roads, sites, gaps, patterns, grid) {
  const { crossing } = patterns;
  const row = patterns.rows[crossing.before];
  for (const s of roads) {
    if (!s.paved) continue;
    const { motor, cycles } = rowSpans(s);
    const occupied = mappedRows(plan, s, motor, gaps(s), patterns, grid);
    const reserved = [...occupied];
    for (const { site, depth } of sites) {
      if (!(site.bend ? site.bend.arms.includes(s) : aligned(s, site.s))) continue;
      const t = station(s, site.centre);
      if (t < -depth - crossing.setback - row.depth || t > s.length + depth + crossing.setback + row.depth) continue;
      const first = dir => !sites.some(other => other.site !== site &&
        nearby(site, other.site, depth + other.depth + 2 * crossing.setback + row.depth) &&
        dir * (station(s, other.site.centre) - t) < -EPS);
      for (const span of motor) {
        const [dir] = span;
        const edge = t - dir * (depth + crossing.setback);
        if (occupied.some(([a, b, d]) => d === dir && a < edge + crossing.setback && b > edge - crossing.setback)) continue;
        if (!first(dir)) continue;
        const range = paintRow(plan, s, row, edge, span, gaps(s), grid);
        if (range) reserved.push(range);
      }
      for (const span of cycles) {
        const [dir] = span;
        if (!first(dir)) continue;
        const edge = t - dir * (depth + crossing.cycleSetback);
        const clear = gaps(s).filter(([a, b]) => Math.abs((a + b) / 2 - t) > EPS);
        paintRow(plan, s, row, edge, span, clear, grid);
      }
    }
    if (reserved.length) {
      s.rowGaps = reserved;
      for (const [a, b] of reserved) gaps(s).push([a, b]);
    }
  }
}

export function markStreets(areas, strips, city, style, margin, grid, detail = 'near', onCrossing) {
  const roads = strips.filter(s => s.half > 0);
  const hasDetails = detail === 'near' && (style.manhole || style.drain);
  const hasExtra = !!(city.calming?.length || city.hatches?.length) || strips.some(s => s.path === 'steps' || s.paint) ||
    roads.some(s => s.parking || s.yield || s.stop || hasDetails);
  const { crossingWidth, junctionClearance, markings } = style;
  const stripeWidth = markings?.crossing.stripe ?? style.stripeWidth;
  const stripeGap = markings?.crossing.gap ?? style.stripeGap;
  const sites = crossings(city, roads, style);
  if (!sites.length && !roads.some(s => s.lanes || s.bikes) && !hasExtra) return;
  let radius = 15;
  for (const road of roads) radius = Math.max(radius, road.half);
  const bendReach = sites.some(site => site.bend) ? radius * Math.min(Math.SQRT1_2, stripeWidth / crossingWidth) : 0;
  const setback = sites.some(site => site.fork) ? crossingWidth : 0;
  const along = 2 * (crossingWidth + junctionClearance) + 2 + 4 * bendReach + setback;
  const reach = Math.hypot(along, 2 * radius) + Math.hypot(radius, MAX_TAPER);
  if (reach >= margin) throw new RangeError(`Streets: markings need a margin of more than ${reach.toFixed(1)} m`);
  const joins = new Map();
  const junctionGaps = junctions(areas, roads, junctionClearance, joins, markings ? city.roundabouts : undefined);
  const runs = [];
  const totals = new Map();
  let remaining = MARKS_PER_TILE;
  const plan = (s, role, count, ring, owners = [s], cost = role === 'arrow' ? 4 : 1) => {
    for (const owner of owners) {
      const total = (totals.get(owner) ?? 0) + count * cost;
      if (!Number.isSafeInteger(count) || count < 0 || total > MARKS_PER_STRIP)
        throw new GeometryLimitError(`${owner.where}: too many markings`);
      totals.set(owner, total);
    }
    remaining -= count * cost;
    if (remaining < 0) throw new GeometryLimitError('Streets: too many markings');
    runs.push(() => {
      for (let i = 0; i < count; i++) {
        const points = ring(i);
        if (points) areas.push(Array.isArray(points) ? { id: s.id, role, ring: points } : { id: s.id, role, ...points });
      }
    });
  };
  const blocked = new Map();
  function gaps(s) {
    let list = blocked.get(s);
    if (!list) blocked.set(s, (list = junctionGaps(s)));
    return list;
  }
  const eligible = [];
  const reservations = [];
  const crossingStops = [];
  const { left, top, right, bottom } = grid;
  for (const site of sites) {
    const [x, y] = site.centre;
    if (x < left - reach || x > right + reach || y < top - reach || y > bottom + reach) continue;
    const { s } = site;
    const scale = Math.hypot(1, site.skew ?? 0);
    const half = crossingSize(site, sites, style) * scale / 2;
    if (site.fork) {
      site.centre = at(s, site.fork.end ? s.length - half : half, 0);
    }
    const { centre } = site;
    const atCentre = station(s, centre);
    const parts = [];
    let width = s.half;
    let depth = half + width * Math.abs(site.skew ?? 0);
    if (site.bend) {
      const { arms, cos, sin } = site.bend;
      if (crossingWidth * sin > stripeWidth) continue;
      width = s.half * cos - half * sin;
      depth = half * cos + s.half * sin;
      if (
        arms.some(road => {
          const t = station(road, centre);
          return (
            road.length < depth + junctionClearance ||
            junctionGaps(road, site).some(([a, b]) => a < t + depth - EPS && b > t - depth + EPS)
          );
        })
      )
        continue;
    }
    const pad = depth + junctionClearance;
    const coverage = [];
    for (const road of roads) {
      if (!road.paved || !(site.bend ? site.bend.arms.some(r => aligned(r, road)) : aligned(s, road))) continue;
      const t = station(road, centre);
      if (t < -pad || t > road.length + pad) continue;
      parts.push({ road, t, pad, depth });
      if (site.bend || road.half !== s.half) continue;
      const conflicts = site.fork ? junctionGaps(road, site) : gaps(road);
      if (conflicts.some(([a, b, inset = 0, , , ring]) => {
        if (a + inset >= t + depth - EPS || b - inset <= t - depth + EPS) return false;
        if (!site.skew || !ring) return true;
        const distances = ring.map(p => station(s, p) - atCentre - site.skew * offset(s, p));
        const limit = half + junctionClearance - inset - EPS;
        return Math.min(...distances) < limit && Math.max(...distances) > -limit;
      })) continue;
      const a = station(s, road.a) - atCentre;
      const b = station(s, road.b) - atCentre;
      coverage.push([Math.min(a, b), Math.max(a, b)]);
    }
    if (!site.bend) {
      let end = -depth;
      for (const [a, b] of coverage.sort((p, q) => p[0] - q[0])) if (a <= end + EPS) end = Math.max(end, b);
      if (end < depth - EPS) continue;
    }
    const period = stripeWidth + stripeGap;
    const count = Math.floor((2 * width + stripeGap) / period);
    if (count < 1) continue;
    const combined = markings && site.combined;
    const walkEnd = combined ? atCentre - half + crossingWidth * scale : atCentre + half;
    const cycleStart = combined ? walkEnd - markings.crossing.block : atCentre - half;
    if (markings && site.cycle) {
      const { block } = markings.crossing;
      if (!style.cycleway || atCentre + half - cycleStart <= 2 * block + EPS || 2 * width < block) continue;
    }
    const overlap = eligible.some(({ site: p, depth: other, half: h }) => {
      const needs = site.skew && p.skew && aligned(s, p.s) ?
        half + h + width * Math.abs(site.skew - p.skew) : depth + other;
      return nearby(p, site, needs - (markings && !!p.cycle !== !!site.cycle && !p.combined && !site.combined
        ? markings.crossing.block : 0));
    });
    if (markings && overlap) continue;
    eligible.push({ site, depth, half });
    if (overlap) continue;
    reservations.push(...parts);
    grid.checkSpan(half * 2);
    onCrossing?.({
      key: s.streetKey, at: [centre[0], -centre[1]], axis: [s.ux, -s.uy],
      halfWidth: s.half, halfLength: half, skew: site.skew ?? 0,
      pedestrians: !site.cycle || !!combined, bikes: !!site.cycle || !!combined, derived: !!site.derived,
    });
    if (site.cycle || combined) {
      cycleSite(plan, site, cycleStart, atCentre + half, width, markings, grid);
      if (!combined) continue;
    }
    plan(
      s,
      'crossing',
      count,
      i => {
        const lo = (i - (count - 1) / 2) * period - stripeWidth / 2;
        return across(site, atCentre - half, walkEnd, lo, lo + stripeWidth);
      },
      site.bend?.arms
    );
    grid.checkSpan(stripeWidth);
    if (count > 1) grid.checkSpan(stripeGap);
    const outer = ((count - 1) * period + stripeWidth) / 2;
    const margin = site.bend
      ? Math.min(s.half * site.bend.cos - outer, s.half - (outer * site.bend.cos + half * site.bend.sin))
      : s.half - outer;
    if (margin > Number.EPSILON * s.half) grid.checkSpan(margin);
    if (!markings && (site.stop || style.stopBar) && !site.bend && s.half >= 1.8) {
      crossingStops.push({ s, atCentre, half });
    }
  }
  const reserved = new Map();
  for (const { road, t, pad, depth } of reservations) {
    gaps(road).push([t - pad, t + pad]);
    const own = reserved.get(road) ?? [];
    const cut = markings ? depth : pad;
    own.push([t - cut, t + cut]);
    reserved.set(road, own);
  }
  for (const { s, atCentre, half } of crossingStops) {
    const jGaps = junctionGaps(s);
    const others = (reserved.get(s) ?? []).filter(([a, b]) => Math.abs((a + b) / 2 - atCentre) > 0.5);
    for (const [dir, lo, hi] of approachSpans(s)) {
      const barT = atCentre - dir * (half + 0.9);
      if (barT < 0.4 || barT > s.length - 0.4) continue;
      if (jGaps.some(([a, b]) => a < barT + 0.25 && b > barT - 0.25)) continue;
      if (others.some(([a, b]) => a < barT + 0.25 && b > barT - 0.25)) continue;
      stopRect(plan, s, barT, lo, hi);
      gaps(s).push([barT - 0.3, barT + 0.3]);
    }
  }
  if (markings) {
    approachRows(plan, roads, eligible, gaps, markings, grid);
    paintHatches(plan, roads, city.hatches, markings, grid);
    joinBands(plan, strips);
    const spans = new Set();
    for (const s of roads) if (s.bikes && visible(s, grid)) bikeLanes(plan, s, joins, junctionGaps, reserved, grid, spans);
    drawBikeLanes(spans);
    for (const s of strips) {
      if (!s.path || !s.paint) continue;
      const shown = visible(s, grid);
      if (shown) paintWay(plan, s, shown, [], style, grid);
    }
  }
  const calmGaps = calmingMarkings(plan, roads, city.calming, gaps, grid);
  const obstacles = s => [...gaps(s), ...(calmGaps.get(s) ?? [])];
  if (markings) anchorLegends(roads, joins, obstacles, style);
  for (const s of roads) {
    const shown = visible(s, grid);
    if (!shown) continue;
    const fullBlocked = obstacles(s);
    if (s.paint) paintWay(plan, s, shown, fullBlocked, style, grid, joins);
    else if (s.lanes) lanes(plan, s, shown, gaps(s), style, grid);
    if (!markings && s.bikes) bikeLanes(plan, s, joins, junctionGaps, reserved, grid);
    if (s.stop?.[0]) endMarkings(plan, s, -1, fullBlocked, 'stop');
    if (s.stop?.[1]) endMarkings(plan, s, 1, fullBlocked, 'stop');
    if (s.yield?.[0]) endMarkings(plan, s, -1, fullBlocked, 'yield');
    if (s.yield?.[1]) endMarkings(plan, s, 1, fullBlocked, 'yield');
    if (s.parking) parkingMarkings(plan, s, shown, fullBlocked);
    if (hasDetails) manholeAndDrainMarkings(plan, s, shown, fullBlocked, style);
  }
  stepTreads(plan, strips, grid);
  for (const run of runs) run();
}
