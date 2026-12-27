import { sweep } from './cut.js';
import { MAX_TAPER, at, band, bounds, hull } from './plan.js';
import clip from './polygons.js';
import { GeometryLimitError, split } from './shape.js';

const EPS = 1e-6;
const positive = n => Number.isFinite(n) && n > 0;
const number = n => Number.isFinite(n ?? 0);
const place = p => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite);
const text = s => typeof s === 'string' && !!s;
const direction = n => n === 1 || n === -1;
const record = o => !!o && typeof o === 'object' && !Array.isArray(o);
const known = (set, code) => text(code) && Object.hasOwn(set, code);
const list = (items, max) => Array.isArray(items) && items.length <= max;

function need(condition, what) {
  if (!condition) throw new TypeError('Streets: invalid ' + what);
}

/** Check references before visiting any cells. No periodic loop may have a zero or non-finite pitch. */
export function checkPaint(city, { markings: patterns }) {
  if (patterns !== undefined) {
    need(record(patterns), 'markings');
    const { glyphs, lines, rows, crossing, hatches } = patterns;
    for (const set of [glyphs, lines, rows, crossing, hatches]) need(record(set), 'marking dictionary');
    for (const [name, glyph] of Object.entries(glyphs)) {
      need(positive(glyph?.width) && positive(glyph.length) && list(glyph.polygons, 64) && glyph.polygons.length, name);
      let left = 2048;
      for (const polygon of glyph.polygons) {
        need(list(polygon, 32) && polygon.length, name);
        for (const ring of polygon) {
          need(list(ring, left) && ring.length >= 3 && ring.every(p => place(p) &&
            Math.abs(p[0]) <= glyph.width / 2 + EPS && p[1] >= 0 && p[1] <= glyph.length + EPS), name);
          left -= ring.length;
        }
      }
    }
    for (const [name, strokes] of Object.entries(lines)) {
      need(list(strokes, 8) && strokes.length, name);
      for (const stroke of strokes) {
        need(positive(stroke?.width) && number(stroke.offset), name);
        const { dash, gap, phase = 0, glyph, glyphPhase } = stroke;
        if (dash !== undefined || gap !== undefined || phase !== 0)
          need(positive(dash) && positive(gap) && positive(dash + gap) && Number.isFinite(phase), name);
        if (glyph !== undefined || glyphPhase !== undefined) {
          need(known(glyphs, glyph) && positive(gap), name);
          const centre = glyphPhase ?? (phase + dash + gap / 2);
          const half = glyphs[glyph].length / 2;
          need(Number.isFinite(centre) && centre - half >= phase + dash && centre + half <= phase + dash + gap, name);
        }
      }
    }
    for (const [name, row] of Object.entries(rows)) {
      need(positive(row?.depth), name);
      if (row.width !== undefined || row.gap !== undefined || row.triangle)
        need(positive(row.width) && positive(row.gap) && positive(row.gap + row.width), name);
    }
    for (const [name, hatch] of Object.entries(hatches))
      need([hatch?.gap, hatch?.width, hatch?.border, hatch?.slope].every(positive), name);
    for (const k of ['stripe', 'gap', 'block', 'blockGap', 'minWalk', 'maxSkew']) need(positive(crossing[k]), k);
    for (const k of ['setback', 'cycleSetback']) need(Number.isFinite(crossing[k]) && crossing[k] >= 0, k);
    need(known(rows, crossing.before), 'crossing row');
  }
  for (const way of [...(city.streets ?? []), ...(city.paths ?? [])]) {
    const { paint } = way;
    if (!paint) continue;
    const where = 'paint on ' + way.key;
    need(patterns && number(paint.station) && number(paint.divider) &&
      (!Object.hasOwn(paint, 'flow') || direction(paint.flow)), where);
    if (paint.bikeFlow !== undefined) need(record(paint.bikeFlow) &&
      Object.values(paint.bikeFlow).every(v => direction(v) || v === 0), where);
    const groups = new Map();
    for (const [field, set] of [['lines', 'lines'], ['symbols', 'glyphs'], ['rows', 'rows'], ['bands']]) {
      const items = paint[field];
      if (items === undefined) continue;
      need(list(items, 64), where);
      for (const item of items) {
        need(record(item) && (!set || (known(patterns[set], item.code) && typeof item.derived === 'boolean')), where);
        if (field !== 'rows') need(Number.isFinite(item.offset), where);
        if (field === 'lines' && item.interval !== undefined)
          need(place(item.interval) && item.interval[0] >= 0 && item.interval[1] > item.interval[0], where);
        if (field === 'lines' && item.guide !== undefined) need(known(patterns.lines, item.guide), where);
        if (field === 'lines' && item.connection !== undefined)
          need(text(item.connection) && item.derived && item.guide !== undefined, where);
        if (field === 'bands') need(positive(item.width) && text(item.material) &&
          (item.direction === undefined || direction(item.direction)), where);
        if (field === 'rows') need(place(item.at) && direction(item.direction) && number(item.setback) && (item.setback ?? 0) >= 0, where);
        if (field === 'symbols') need(direction(item.direction) && number(item.phase) &&
          (item.at === undefined ? positive(item.repeat) :
            place(item.at) && item.repeat === undefined && item.group === undefined) &&
          positive(item.scale ?? 1) && positive(item.stretch ?? 1) && ['turn', 'legend', 'cycle'].includes(item.kind), where);
        if (field === 'symbols' && item.group !== undefined) {
          need(Number.isSafeInteger(item.group) &&
            (!groups.has(item.group) || groups.get(item.group) === item.repeat), where);
          groups.set(item.group, item.repeat);
        }
        if (field === 'symbols' && item.approach !== undefined)
          need(item.kind === 'turn' && item.repeat && Number.isInteger(item.approach) &&
            item.approach > 0 && item.approach <= 64 && positive(item.approach * item.repeat), where);
        if (field === 'symbols' && item.ends !== undefined) {
          const { inset, spacing, reach } = item.ends ?? {};
          need(item.kind === 'legend' && item.repeat && [inset, spacing, reach].every(positive) && inset <= reach, where);
        }
      }
    }
    if (paint.materials !== undefined)
      need(record(paint.materials) && Object.values(paint.materials).every(text), where);
  }
  for (const h of city.hatches ?? []) {
    need(patterns && known(patterns.hatches, h?.code) && typeof h.derived === 'boolean' &&
      list(h.outline, 256) && h.outline.length >= 3 && h.outline.every(place) &&
      place(h.axis) && positive(Math.hypot(...h.axis)) && positive(h.slope ?? 1), 'hatch');
  }
}

export function between(gaps, length, visit) {
  let cursor = 0;
  for (const [a, b] of gaps.sort((p, q) => p[0] - q[0])) {
    if (cursor < a) visit(cursor, Math.min(a, length));
    cursor = Math.max(cursor, b);
    if (cursor >= length) return;
  }
  visit(cursor, length);
}

const station = (s, [x, y]) => (x - s.a[0]) * s.ux + (y - s.a[1]) * s.uy;
const offset = (s, [x, y]) => (y - s.a[1]) * s.ux - (x - s.a[0]) * s.uy;
const south = ([x, y]) => [x, -y];

/** Only the shoulders of a parallel road interrupt the corresponding outer lanes. */
export function laneGaps(s, gaps, lo, hi, clearance) {
  const result = [];
  const side = p => offset(s, p);
  for (const g of gaps) {
    const ring = g[5];
    if (!ring) {
      result.push(g);
      continue;
    }
    const [below] = split(ring, side, hi + 0.5);
    const [, slice] = split(below, side, lo - 0.5);
    if (slice.length < 3) continue;
    const ds = slice.map(p => station(s, p));
    result.push([Math.min(...ds) - clearance, Math.max(...ds) + clearance]);
  }
  return result;
}

// Centres of repeats in original way coordinates, even on a reversed piece. Bound the
// number of events before enumeration. Never march a floating point value up to infinity.
function repeats(s, shown, period, phase, radius) {
  const base = s.station ?? s.sign * (s.a[0] * s.ux + s.a[1] * s.uy);
  const a = (phase - base) * s.sign;
  const first = Math.ceil((shown[0] - radius - a) / period);
  const last = Math.floor((shown[1] + radius - a) / period);
  if (!Number.isSafeInteger(first) || !Number.isSafeInteger(last) || last - first >= 4096)
    throw new GeometryLimitError(s.where + ': too many markings');
  return [a + first * period, Math.max(0, last - first + 1)];
}

function roleOf(s, centre, otherwise) {
  if (s.path) return 'pathMark';
  return Math.abs(centre) > s.half ? 'sideMark' : otherwise;
}

function fits(s, lo, hi) {
  if (s.path) return lo >= -s.left - EPS && hi <= s.right + EPS;
  if (lo >= -s.half - EPS && hi <= s.half + EPS) return true;
  const edge = s.half + s.kerb;
  return (lo >= edge - EPS && hi <= edge + s.right + EPS) || (hi <= -edge + EPS && lo >= -edge - s.left - EPS);
}

function glyphAt(plan, s, glyph, role, t, centre, dir, scale = 1, stretch = 1) {
  const half = glyph.width * scale / 2;
  if (!fits(s, centre - half, centre + half)) return;
  const ringOf = ring => ring.map(([x, y]) =>
    at(s, t + (y - glyph.length / 2) * dir * scale * stretch, centre + x * dir * scale));
  for (const [outline, ...holes] of glyph.polygons) {
    const cost = Math.ceil((outline.length + holes.reduce((n, r) => n + r.length, 0)) / 4);
    plan(s, role, 1, () => ({ ring: ringOf(outline), holes: holes.map(ringOf) }), [s], cost);
  }
}

function reaches(s, line, node) {
  if (!line.interval) return true;
  const atStart = (node === s.start) === (s.sign > 0);
  const d = s.progress + (atStart ? 0 : s.length);
  return line.interval[0] <= d + EPS && line.interval[1] >= d - EPS;
}

function continuation(s, line, node, arms) {
  if (!reaches(s, line, node)) return;
  let match;
  for (const other of arms) {
    if (other === s || other.half !== s.half) continue;
    const sign = (node === s.start) === (other.start === node) ? -1 : 1;
    if (line.connection && (!s.oneway || s.oneway !== sign * other.oneway || s.lanes !== other.lanes)) continue;
    if (sign * (s.ux * other.ux + s.uy * other.uy) < (line.connection ? Math.SQRT1_2 : 0.97)) continue;
    const counterpart = other.paint?.lines?.find(l => l.guide === line.guide && l.connection === line.connection &&
      reaches(other, l, node) && Math.abs(line.offset * s.sign - l.offset * other.sign * sign) < 0.05);
    if (!counterpart) continue;
    if (match) return;
    match = { road: other, line: counterpart };
  }
  return match;
}

/** A surveyed layout may also continue across a vertex on a bend. It must
 * agree in travel direction, lane count, movements and lateral position.
 * The protected gaps at crossing sites and stop rows always remain blocked. */
function guidance(s, line, gaps, joins, clearance) {
  if (!line.guide || !joins) return;
  let left = 0, right = s.length;
  const protectedGaps = gaps.filter(g => g.length < 3);
  for (const node of [s.start, s.end]) {
    const arms = joins.get(node);
    if (arms.length < 3 && !line.connection) continue;
    const start = node === s.start;
    const match = continuation(s, line, node, arms);
    if (!match || (line.connection && continuation(match.road, match.line, node, arms)?.road !== s)) {
      // An overlap can span the *entire* preceding sample. Keep the
      // unmatched end open even when its opposite end is confirmed.
      if (line.connection) protectedGaps.push(start ? [0, clearance] : [s.length - clearance, s.length]);
      continue;
    }
    for (const g of gaps) {
      if (g.length < 3) continue;
      if (start && g[0] <= 0) left = Math.max(left, g[1]);
      if (!start && g[1] >= s.length) right = Math.min(right, g[0]);
    }
  }
  if (!left && right === s.length) return;
  if (left < right) protectedGaps.push([left, right]);
  return protectedGaps;
}

// Only an inferred separator follows a shifting panel. A surveyed line
// keeps its own position even if a lane changes width at the same node.
function border(s, line) {
  if (!line.derived || !s.tapers) return;
  for (const [variant, { centre, width }] of s.tapers)
    if (Math.abs(Math.abs(line.offset * s.sign - centre) - width / 2) < EPS) return variant;
}

/** Parallel strokes, patterned gaps and complete legends. No symbol is sheared, cut by
 * a road junction, or reset at a tile edge. The final surface cutter owns tile clipping. */
export function paintWay(plan, s, shown, gaps, { markings, junctionClearance }, grid, joins) {
  const { lines = [], symbols = [], bands = [] } = s.paint;
  for (const [variant, { offset, width, material }] of bands.entries()) {
    const centre = offset * s.sign;
    const lo = centre - width / 2, hi = centre + width / 2;
    if (!fits(s, lo, hi)) continue;
    grid.checkSpan(width);
    plan(s, s.path ? 'pathPanel' : Math.abs(centre) < s.half ? 'bikeLane' : 'sidePanel', 1, () => ({
      ring: panel(s, variant, lo, hi), material, variant,
    }));
  }
  for (const line of lines) {
    let interval;
    if (line.interval) {
      const [a, b] = line.interval.map(t => t - s.progress);
      interval = s.sign > 0 ? [a, b] : [s.length - b, s.length - a];
      if (interval[1] <= 0 || interval[0] >= s.length) continue;
    }
    const guide = guidance(s, line, gaps, joins, junctionClearance);
    const variant = border(s, line);
    const strokes = markings.lines[line.code];
    const all = guide ? strokes.concat(markings.lines[line.guide]) : strokes;
    for (const [index, { offset = 0, width, dash, gap, phase = 0, glyph, glyphPhase }] of all.entries()) {
      const centre = (line.offset + (line.mirror ? -offset : offset)) * s.sign;
      const lo = centre - width / 2, hi = centre + width / 2;
      if (!fits(s, lo, hi)) continue;
      const role = roleOf(s, centre, 'stroke');
      grid.checkSpan(width);
      if (dash) { grid.checkSpan(dash); grid.checkSpan(gap); }
      const joining = line.connection && index >= strokes.length;
      const blocked = index < strokes.length ? laneGaps(s, gaps, lo, hi, junctionClearance) : guide.slice();
      if (joining) {
        // A parallel entry may mask only some of the circulating lanes.
        // Fill just the missing length, never double an existing stroke.
        between(laneGaps(s, gaps, lo, hi, junctionClearance), s.length, (a, b) => blocked.push([a, b]));
      }
      between(blocked, s.length, (from, to) => {
        if (interval) {
          from = Math.max(from, interval[0]);
          to = Math.min(to, interval[1]);
        }
        if (to <= from + EPS || from > shown[1] || to < shown[0]) return;
        if (!dash) {
          // Avoid a short, isolated dash between a stop row and a crossing.
          if (line.derived && from > 0 && to < s.length && to - from < junctionClearance) return;
          plan(s, role, 1, () => panel(s, variant, lo, hi, from, to));
          return;
        }
        const period = dash + gap;
        const visible = [Math.max(from, shown[0]), Math.min(to, shown[1])];
        const [start, count] = repeats(s, visible, period, phase + dash / 2, dash / 2);
        plan(s, role, count, i => {
          const t = start + i * period;
          const a = Math.max(from, t - dash / 2), b = Math.min(to, t + dash / 2);
          // A guide clipped shorter than its width looks like a transverse
          // mark. Keep both ends of a sample where the dash may continue.
          if (joining && b - a < width && a > EPS && b < s.length - EPS) return;
          if (line.derived && !line.edge && b - a < dash - EPS &&
            s.rowGaps?.some(([u, v]) => Math.abs(b - u) < EPS || Math.abs(a - v) < EPS)) return;
          if (b > a + EPS) return panel(s, variant, lo, hi, a, b);
        });
        if (!glyph) return;
        const shape = markings.glyphs[glyph];
        const [first, n] = repeats(s, visible, period, glyphPhase ?? (phase + dash + gap / 2), shape.length / 2);
        for (let i = 0; i < n; i++) {
          const t = first + i * period;
          if (t - shape.length / 2 >= from && t + shape.length / 2 <= to)
            glyphAt(plan, s, shape, role, t, centre, s.sign * (line.mirror ? -1 : 1));
        }
      });
    }
  }
  if (!symbols.length) return;
  const legends = s.legends ?? describe(s, gaps, markings, junctionClearance);
  drawLegends(plan, s, shown, legends, joins);
}

function describe(s, gaps, markings, junctionClearance) {
  const symbols = s.paint.symbols;
  return symbols.map(item => {
    const { code, repeat, phase = 0, kind, scale = 1, stretch = 1 } = item;
    const shape = markings.glyphs[code];
    const centre = item.offset * s.sign;
    const dir = item.direction * s.sign;
    const half = shape.length * scale * stretch / 2;
    const role = roleOf(s, centre, kind === 'turn' ? 'turn' : 'symbol');
    const side = shape.width * scale / 2;
    const blocked = laneGaps(s, gaps, centre - side, centre + side, junctionClearance);
    if (!item.at) for (const mapped of symbols) {
      if (!mapped.at) continue;
      const mark = markings.glyphs[mapped.code];
      const span = mark.width * (mapped.scale ?? 1) / 2;
      if (Math.abs(mapped.offset - item.offset) >= span + side + 0.1) continue;
      const mid = station(s, south(mapped.at));
      const radius = Math.max(mark.length * (mapped.scale ?? 1) * (mapped.stretch ?? 1) / 2, repeat / 2 - half);
      blocked.push([mid - radius, mid + radius]);
    }
    const clear = t => fits(s, centre - side, centre + side) &&
      t - half >= 0.2 && t + half <= s.length - 0.2 &&
      !blocked.some(([a, b]) => a < t + half && b > t - half);
    const draw = (plan, t) => glyphAt(plan, s, shape, role, t, centre, dir, scale, stretch);
    return { clear, draw, phase, repeat, half, side, centre, kind, dir, blocked,
      code, group: item.group, approach: item.approach, ends: item.ends,
      fixed: item.at && station(s, south(item.at)) };
  });
}

// Travel through unbranched samples, even if they change way or canonical
// direction. Neither a clipped end nor an oncoming one-way arm is a turn.
function nextJunction(s, dir, joins, reach) {
  if (!joins) return Infinity;
  let distance = 0;
  for (let steps = 0; steps < 128 && distance < reach; steps++) {
    const node = dir > 0 ? s.end : s.start;
    const arms = joins.get(node);
    const next = arms.find(r => r !== s && (!r.oneway || r.oneway === (r.start === node ? 1 : -1)));
    if (!next) break;
    if (arms.length > 2) return distance;
    const to = next.start === node ? 1 : -1;
    if (dir * to * (s.ux * next.ux + s.uy * next.uy) < Math.SQRT1_2) break;
    s = next;
    dir = to;
    distance += s.length;
  }
  return Infinity;
}

const groupOf = (legends, item) => item.group === undefined ? [item] : legends.filter(l => l.group === item.group);

/** Follow a designated lane through two-arm samples. Select anchors in
 * continuous travel coordinates, so a curve vertex never restarts a legend.
 * The lane run is temporary. The caller's street descriptions are immutable. */
export function anchorLegends(roads, joins, obstacles, { markings, junctionClearance }) {
  const lanes = new Map();
  for (const s of roads) {
    if (!s.paint?.symbols?.some(l => l.ends)) continue;
    const legends = describe(s, obstacles(s), markings, junctionClearance);
    s.legends = legends;
    const entries = [];
    for (const label of legends) {
      if (!label.ends) continue;
      const { dir } = label;
      const parts = groupOf(legends, label);
      const shift = l => (l.phase - label.phase) * s.sign;
      const lo = Math.min(...parts.map(l => shift(l) - l.half));
      const hi = Math.max(...parts.map(l => shift(l) + l.half));
      const windows = [];
      between(parts.flatMap(l => l.blocked), s.length, (from, to) => {
        const a = from + 0.21 - lo, b = to - 0.21 - hi;
        if (b < a) return;
        windows.push(dir > 0 ? [a, b] : [s.length - b, s.length - a]);
      });
      label.anchors = [];
      label.exclusions = [];
      entries.push({ s, label, windows, start: dir > 0 ? s.start : s.end, end: dir > 0 ? s.end : s.start });
    }
    lanes.set(s, entries);
  }
  const adjacent = (a, node, endpoint) => {
    const { label: l, s } = a;
    const matches = [];
    for (const other of joins.get(node)) for (const b of lanes.get(other) ?? []) {
      const r = b.label;
      if (s === other || b[endpoint] !== node || l.code !== r.code ||
        l.dir * r.dir * (s.ux * other.ux + s.uy * other.uy) < Math.SQRT1_2) continue;
      if (Math.abs(l.dir * l.centre - r.dir * r.centre) < 0.5) matches.push(b);
    }
    return matches.length === 1 ? matches[0] : undefined;
  };
  for (const entries of lanes.values()) for (const a of entries) {
    a.prev = adjacent(a, a.start, 'end');
    a.next = adjacent(a, a.end, 'start');
  }
  for (const entries of lanes.values()) for (const first of entries) {
    if (first.prev?.next === first && joins.get(first.start).length === 2) continue;
    const run = [];
    let length = 0;
    for (let a = first; a; a = a.next) {
      a.base = length;
      length += a.s.length;
      run.push(a);
      if (a.next?.prev !== a || joins.get(a.end).length !== 2) break;
    }
    const local = (a, t) => a.label.dir > 0 ? t - a.base : a.base + a.s.length - t;
    const reserve = end => {
      const { inset, reach, spacing } = (end ? run.at(-1) : first).label.ends;
      let chosen, best = Infinity;
      for (const a of run) for (const [low, high] of a.windows) {
        const pad = Math.min(inset, (high - low) / 2);
        const t = a.base + (end ? high - pad : low + pad);
        const distance = end ? length - t : t;
        if (distance > reach || distance >= best) continue;
        best = distance;
        chosen = a;
      }
      if (!chosen) return;
      const t = end ? length - best : best;
      const x = local(chosen, t);
      if (chosen.label.exclusions.some(v => Math.abs(v - x) < spacing)) return;
      chosen.label.anchors.push(x);
      for (const a of run) {
        const u = local(a, t);
        if (u > -spacing && u < a.s.length + spacing) a.label.exclusions.push(u);
      }
    };
    if (joins.get(run.at(-1).end).length > 2) reserve(true);
    if (!first.prev) reserve(false);
  }
}

function drawLegends(plan, s, shown, legends, joins) {
  const labels = legends.filter(l => l.kind === 'legend' && l.repeat !== undefined)
    .map(label => ({ label, parts: groupOf(legends, label) }));
  const allowed = (l, t) => !l.exclusions?.some(x => Math.abs(t - x) < l.ends.spacing);
  const handled = new Set();
  for (const legend of legends) {
    const { phase, repeat, kind, group, draw, fixed } = legend;
    if (fixed !== undefined) {
      if (legend.clear(fixed)) draw(plan, fixed);
      continue;
    }
    const pair = groupOf(legends, legend);
    if (group !== undefined) {
      if (handled.has(group)) continue;
      const leader = pair.find(l => l.ends || l.approach);
      if (leader && leader !== legend) continue;
      handled.add(group);
    }
    const shift = l => (l.phase - phase) * s.sign;
    const low = Math.min(...pair.map(l => shift(l) - l.half));
    const high = Math.max(...pair.map(l => shift(l) + l.half));
    const radius = Math.max(...pair.map(l => Math.abs(shift(l)) + l.half + l.side));
    // A turn and a lane legend may have different periods. Check the
    // legend's station even when its centre lies beyond this cell.
    const conflicts = (l, t) => kind === 'turn' && labels.some(({ label, parts }) => {
      if (pair.includes(label)) return false;
      const delta = part => (part.phase - label.phase) * s.sign;
      return parts.some(part => {
        if (Math.abs(l.centre - part.centre) >= l.side + part.side) return false;
        const target = t - delta(part);
        const gap = l.half + part.half;
        if (label.anchors?.some(x => Math.abs(target - x) < gap)) return true;
        const [start, count] = repeats(s, [target, target], label.repeat, label.phase, gap);
        for (let i = 0; i < count; i++) {
          const x = start + i * label.repeat;
          if (Math.abs(target - x) < gap && allowed(label, x) && parts.every(p => p.clear(x + delta(p)))) return true;
        }
        return false;
      });
    });
    const place = t => {
      if (!pair.every(l => l.clear(t + shift(l)) && !conflicts(l, t + shift(l)))) return false;
      for (const l of pair) l.draw(plan, t + shift(l));
      return true;
    };
    if (legend.approach) {
      const { dir, approach } = legend;
      const distance = nextJunction(s, dir, joins, approach * repeat);
      if (Number.isFinite(distance)) for (let i = 1; i <= approach; i++) {
        const t = (dir > 0 ? s.length : 0) + dir * (distance - i * repeat);
        if (t >= shown[0] - radius && t <= shown[1] + radius) place(t);
      }
      continue;
    }
    for (const t of legend.anchors ?? []) if (t >= shown[0] - radius && t <= shown[1] + radius) place(t);
    const [first, n] = repeats(s, shown, repeat, phase, radius);
    let placed = false;
    for (let i = 0; i < n; i++) {
      const t = first + i * repeat;
      if (allowed(legend, t) && place(t)) placed = true;
    }
    // A turn-only pocket can be shorter than a single period.
    if (!placed && kind === 'turn' && s.length < repeat) place((s.length - low - high) / 2);
  }
}

/** The reference is the edge nearest the conflict, not the centre of a triangle or bar. */
export function paintRow(plan, s, row, edge, [dir, lo, hi], gaps, grid) {
  const { depth, width, gap, triangle } = row;
  const tail = edge - dir * depth;
  const a = Math.min(edge, tail), b = Math.max(edge, tail);
  if (a < -EPS || b > s.length + EPS || gaps.some(([u, v]) => u < b - EPS && v > a + EPS)) return;
  grid.checkSpan(depth);
  if (!width) plan(s, 'stop', 1, () => band(s, a, b, lo, hi));
  else {
    grid.checkSpan(width);
    grid.checkSpan(gap);
    const count = Math.floor((hi - lo + gap) / (width + gap));
    if (count < 1) return;
    plan(s, triangle ? 'yield' : 'stop', count, i => {
      const mid = (lo + hi) / 2 + (i - (count - 1) / 2) * (width + gap);
      return triangle
        ? [at(s, tail, mid), at(s, edge, mid - width / 2), at(s, edge, mid + width / 2)]
        : band(s, a, b, mid - width / 2, mid + width / 2);
    });
  }
  return [a - 0.1, b + 0.1];
}

export function mappedRows(plan, s, spans, gaps, patterns, grid) {
  const occupied = [];
  for (const item of s.paint?.rows ?? []) {
    const p = south(item.at);
    const t = station(s, p);
    if (Math.abs(offset(s, p)) > s.half || t < -EPS || t > s.length + EPS) continue;
    const dir = item.direction * s.sign;
    let edge = t;
    for (const [a, b] of gaps) if (a < t + EPS && b > t - EPS)
      edge = dir > 0 ? Math.min(edge, a) : Math.max(edge, b);
    const blocked = [...gaps, ...occupied.filter(r => r[2] === dir)];
    let range;
    for (const span of spans) if (span[0] === dir)
      range = paintRow(plan, s, patterns.rows[item.code], edge - dir * (item.setback ?? 0), span, blocked, grid) ?? range;
    if (range) occupied.push([...range, dir]);
  }
  return occupied;
}

/** An interior lane moves sideways when a turn lane begins or ends. Approach the
 * shared section from each side, without leaving the paved width of either arm. */
export function panel(s, variant, lo, hi, from = 0, to = s.length) {
  const taper = s.tapers?.get(variant);
  if (!taper) return band(s, from, to, lo, hi);
  const { start, end } = taper;
  const shift = t => {
    if (start && t < start.run) return start.shift * (1 - Math.max(0, t) / start.run);
    if (end && s.length - t < end.run) return end.shift * (1 - Math.max(0, s.length - t) / end.run);
    return 0;
  };
  const edge = d => [
    at(s, from, d + shift(from)),
    ...(start && from < start.run && start.run < to ? [at(s, start.run, d)] : []),
    ...(end && from < s.length - end.run && s.length - end.run < to ? [at(s, s.length - end.run, d)] : []),
    at(s, to, d + shift(to)),
  ];
  return [...edge(lo), ...edge(hi).reverse()];
}

function tip({ s, d, end, item, variant }, target = d) {
  const shift = target - d;
  if (Math.abs(shift) > EPS) {
    const map = s.tapers ??= new Map();
    const taper = map.get(variant) ?? { centre: d, width: item.width };
    const run = Math.min(0.45 * s.length, 4 * Math.abs(shift), MAX_TAPER);
    taper[end ? 'end' : 'start'] = { shift, run };
    map.set(variant, taper);
  }
  const t = end ? s.length : 0;
  return [at(s, t, target - item.width / 2), at(s, t, target + item.width / 2)];
}

/** Fill the outside of bends only between mutual continuations. A pavement cap
 * cannot bridge a road, since every carriageway and kerb cuts this band first. */
export function joinBands(plan, strips) {
  const edges = new Map();
  for (const s of strips) {
    if (!s.paint?.bands?.length && !s.paint?.bikeFlow) continue;
    for (const [node, end] of [[s.start, false], [s.end, true]]) {
      const key = (s.path ?? 'road') + '/' + node;
      const others = edges.get(key) ?? [];
      for (const [variant, item] of (s.paint.bands ?? []).entries()) {
        const d = s.sign * item.offset;
        const lo = d - item.width / 2, hi = d + item.width / 2;
        if (!fits(s, lo, hi)) continue;
        const role = s.path ? 'pathPanel' : Math.abs(d) < s.half ? 'bikeLane' : 'sidePanel';
        others.push({ s, d, end, item, variant, role });
      }
      // The lane that ran between two motor lanes may continue by the
      // kerb beyond the turn. Negative variants denote the two outer lanes.
      for (const side of [0, 1]) {
        const width = s.bikes?.[side];
        const label = (s.sign === -1 ? !side : side) ? 'right' : 'left';
        const direction = s.paint.bikeFlow?.[label];
        if (!width || direction === undefined) continue;
        const d = (side ? 1 : -1) * (s.half - width / 2);
        const item = { width, direction, material: s.paint.materials?.[label] };
        others.push({ s, d, end, item, variant: -1 - side, role: 'bikeLane', side });
      }
      edges.set(key, others);
    }
  }
  for (const arms of edges.values()) {
    for (const arm of arms) {
      let best = Infinity;
      const { s, d, end, item, role } = arm;
      for (const other of arms) {
        const sign = end === other.end ? -1 : 1;
        if (other.s === s || role !== other.role || other.d * sign * d < 0) continue;
        const straight = sign * (s.ux * other.s.ux + s.uy * other.s.uy);
        if (straight < (arm.side !== undefined || other.side !== undefined ? Math.SQRT1_2 : 0.5)) continue;
        if (item.direction && other.item.direction &&
          item.direction * s.sign !== sign * other.item.direction * other.s.sign) continue;
        const score = Math.abs(other.d * sign - d) + 10 * (1 - straight);
        if (score < best) {
          best = score;
          arm.next = other;
          arm.sign = sign;
        }
      }
    }
    for (const arm of arms) {
      const { s, d, next, sign, role, item, variant } = arm;
      if (next?.next !== arm || s.id > next.s.id) continue;
      if (arm.side !== undefined && next.side !== undefined) continue;
      const outer = arm.side !== undefined ? arm : next;
      if (outer.side !== undefined) {
        const node = outer.end ? outer.s.end : outer.s.start;
        (outer.s.mixed ??= []).push({ node, side: outer.side });
      }
      let target = d, other = next.d;
      if (role === 'bikeLane') {
        const room = Math.min(s.half - item.width / 2, next.s.half - next.item.width / 2);
        target = Math.max(-room, Math.min(room, (d + other * sign) / 2));
        other = sign * target;
      }
      const ring = hull([...tip(arm, target), ...tip(next, other)]);
      if (ring.length > 2)
        plan(s, role, 1, () => ({ ring, variant, material: item.material }));
    }
  }
}

function ribs(ring, axis, style, item) {
  const masks = [];
  const { border, width, gap } = style;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i], b = ring[(i + 1) % ring.length];
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (length < EPS) continue;
    const edge = { a, ux: (b[0] - a[0]) / length, uy: (b[1] - a[1]) / length };
    masks.push([band(edge, -border, length + border, -border, border)]);
  }
  const along = ring.map(p => station(axis, p));
  const across = ring.map(p => offset(axis, p));
  const low = Math.min(...across), high = Math.max(...across);
  const mid = (low + high) / 2;
  const slope = item.slope ?? style.slope;
  const pitch = (width + gap) * Math.hypot(1, slope);
  const half = width * Math.hypot(1, slope) / 2;
  const from = Math.min(...along) - (high - low) * slope / 2;
  const to = Math.max(...along) + (high - low) * slope / 2;
  const count = Math.ceil((to - from + 2 * half) / pitch) + 1;
  if (!Number.isSafeInteger(count) || count > 512) throw new GeometryLimitError('Streets: too many hatch strokes');
  for (let i = 0; i < count; i++) {
    const t = from - half + i * pitch;
    const side = (d, w) => at(axis, t + w + (item.chevron ? Math.abs(d - mid) : d - mid) * slope, d);
    // Trace the near edge and then come back along the far edge. The two
    // chevron tips must lie between the endpoints of their own edge.
    const edge = w => item.chevron
      ? [side(low, w), side(mid, w), side(high, w)]
      : [side(low, w), side(high, w)];
    masks.push([[...edge(-half), ...edge(half).reverse()]]);
  }
  return sweep(clip.intersection, [ring], sweep(clip.union, masks));
}

/** Clip both paint and the unpainted gaps to paved carriageways. Never extend the
 * street footprint, even if the surveyed outline lies partly outside the road. */
export function paintHatches(plan, roads, items, patterns, grid) {
  const touches = (a, b) => a.left <= b.right && a.right >= b.left && a.top <= b.bottom && a.bottom >= b.top;
  for (const item of items ?? []) {
    const ring = item.outline.map(south);
    const box = bounds(ring);
    if (!touches(box, grid)) continue;
    const [x, y] = south(item.axis);
    const length = Math.hypot(x, y);
    const axis = { a: ring[0], ux: x / length, uy: y / length };
    const style = patterns.hatches[item.code];
    for (const n of [style.width, style.gap, style.border]) grid.checkSpan(n);
    const marks = ribs(ring, axis, style, item);
    for (const s of roads) {
      if (!s.paved) continue;
      const road = band(s, 0, s.length, -s.half, s.half);
      if (!touches(box, bounds(road))) continue;
      for (const [role, shape] of [['hatchBase', [[ring]]], ['hatch', marks]]) {
        const cut = sweep(clip.intersection, shape, [road]);
        for (const [outer, ...inner] of cut) {
          const cost = Math.ceil((outer.length + inner.reduce((n, r) => n + r.length, 0)) / 4);
          plan(s, role, 1, () => ({ ring: outer.slice(1), holes: inner.map(r => r.slice(1)) }), [s], cost);
        }
      }
    }
  }
}
