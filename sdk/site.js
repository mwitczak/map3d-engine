/** Freeze a complete geographic release before any owner or camera selection.
 * All coordinates in this module after projection are integer centimetres. */
const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0;
const order = (a, b) => a[0] - b[0] || a[1] - b[1];
const byKey = (a, b) => compare(a.key, b.key);
const minus = ([x, y], [a, b]) => [x - a, y - b];
const cross = ([x, y], [a, b]) => x * b - y * a;
const dot = ([x, y], [a, b]) => x * a + y * b;
const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const edges = ring => ring.map((a, i) => [a, ring[(i + 1) % ring.length]]);
const rings = ({ outer, holes }) => [outer, ...holes];
const area = ring => edges(ring).reduce((s, [a, b]) => s + cross(minus(a, ring[0]), minus(b, ring[0])), 0) / 2;
const mapped = (value, origin = 'mapped') => ({ value, origin });

function bounds(points) {
  const box = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [x, y] of points) {
    box[0] = Math.min(box[0], x);
    box[1] = Math.min(box[1], y);
    box[2] = Math.max(box[2], x);
    box[3] = Math.max(box[3], y);
  }
  return box;
}

const center = ([x, y, u, v]) => [Math.round((x + u) / 2), Math.round((y + v) / 2)];
const near = (a, b, d) => a[0] <= b[2] + d && a[2] >= b[0] - d && a[1] <= b[3] + d && a[3] >= b[1] - d;

// Keep a release-wide index for repeated local queries. Splitting along the
// longest side also handles surveys of long, thin transport corridors.
function index(items) {
  if (items.length <= 16) return (box, d = 0, out = []) => {
    for (const i of items) if (near(i.box, box, d)) out.push(i);
    return out;
  };
  const box = bounds(items.flatMap(i => [[i.box[0], i.box[1]], [i.box[2], i.box[3]]]));
  const k = box[2] - box[0] >= box[3] - box[1] ? 0 : 1;
  const sorted = [...items].sort((a, b) => a.box[k] - b.box[k]);
  const mid = sorted.length >> 1;
  const left = index(sorted.slice(0, mid)), right = index(sorted.slice(mid));
  return (query, d = 0, out = []) => {
    if (near(query, box, d)) {
      left(query, d, out);
      right(query, d, out);
    }
    return out;
  };
}

function canonical(points, exterior) {
  const ring = points.filter((p, i) => order(p, points[(i + 1) % points.length]));
  const signed = area(ring);
  if (!signed || ring.length < 3) throw new RangeError('Degenerate whole building ring');
  if (signed > 0 !== exterior) ring.reverse();
  let start = 0;
  for (let i = 1; i < ring.length; i++) if (order(ring[i], ring[start]) < 0) start = i;
  return ring.slice(start).concat(ring.slice(0, start));
}

/** Minimum-area rectangle of the convex hull. Resolve equal boxes by the half-turn angle. */
function rectangle(points) {
  const sorted = [...points].sort(order);
  const chain = list => {
    const out = [];
    for (const p of list) {
      while (out.length > 1 && cross(minus(out.at(-1), out.at(-2)), minus(p, out.at(-1))) <= 0) out.pop();
      out.push(p);
    }
    out.pop();
    return out;
  };
  const hull = [...chain(sorted), ...chain(sorted.reverse())];
  let best;
  for (const [a, b] of edges(hull)) {
    const [x, y] = minus(b, a), length = distance(a, b);
    const [l, d, r, u] = bounds(hull.map(p => {
      const [s, t] = minus(p, a);
      return [(s * x + t * y) / length, (t * x - s * y) / length];
    }));
    const long = Math.max(r - l, u - d), short = Math.min(r - l, u - d);
    const angle = (Math.atan2(y, x) + (u - d > r - l ? Math.PI / 2 : 0) + Math.PI) % Math.PI;
    const size = Math.round(long * short * 100);
    if (!best || size < best.size || (size === best.size && angle < best.angle)) best = { long, short, angle, size };
  }
  return best;
}

function intersection(a, b, c, d) {
  const x = b[0] - a[0], y = b[1] - a[1], u = d[0] - c[0], v = d[1] - c[1];
  const r = c[0] - a[0], q = c[1] - a[1];
  const det = x * v - y * u;
  if (!det) return;
  const t = (r * v - q * u) / det, s = (r * y - q * x) / det;
  if (t >= 0 && t <= 1 && s >= 0 && s <= 1) return [a[0] + t * x, a[1] + t * y];
}

function nearest(p, a, b) {
  const x = b[0] - a[0], y = b[1] - a[1];
  const t = clamp(((p[0] - a[0]) * x + (p[1] - a[1]) * y) / (x * x + y * y || 1), 0, 1);
  return [a[0] + t * x, a[1] + t * y];
}

const within = (p, box, d) => p[0] >= box[0] - d && p[0] <= box[2] + d && p[1] >= box[1] - d && p[1] <= box[3] + d;

function contains(lines, [x, y]) {
  let inside = false;
  for (const [[a, b], [c, d]] of lines)
    if (b > y !== d > y && x < a + (y - b) * (c - a) / (d - b)) inside = !inside;
  return inside;
}

// Test entire edges against a concave lot, including a possible island completely
// enclosed by the building. Different sources quantize shared boundaries
// independently. Allow the stated rounding error, including on cut spans.
function withinLot(lot, exterior, tolerance) {
  const inside = p => contains(lot.lines, p) || lot.lines.some(([a, b]) => distance(p, nearest(p, a, b)) <= tolerance);
  if (!exterior.every(inside)) return false;
  const sides = edges(exterior);
  for (const [a, b] of sides) {
    const cuts = [a, b];
    for (const [c, d] of lot.lines) {
      const p = intersection(a, b, c, d);
      if (p) cuts.push(p);
    }
    cuts.sort(order);
    for (let i = 1; i < cuts.length; ++i) {
      if (!inside(cuts[i].map((n, k) => (n + cuts[i - 1][k]) / 2))) return false;
    }
  }
  return !lot.holes.some(h => h.some(p => contains(sides, p)));
}

// Sweep the union once for the whole release, independent of owner windows.
// Outer rings run counter-clockwise, holes clockwise. Going north, a
// rightward edge therefore adds one solid and a leftward edge removes one.
// The order is fixed between consecutive endpoints and crossings.
function unionStrips(polygons) {
  const events = new Set(), edges = [];
  for (const { lines } of polygons) for (const [a, b] of lines) {
    if (a[0] === b[0]) continue;
    const enter = a[0] < b[0];
    const left = enter ? a : b, right = enter ? b : a;
    events.add(left[0]);
    events.add(right[0]);
    edges.push({ left, right, step: enter ? 1 : -1, box: bounds([a, b]), ordinate: 0,
      slope: (right[1] - left[1]) / (right[0] - left[0]) });
  }
  edges.sort((a, b) => a.left[0] - b.left[0]);
  for (let i = 0; i < edges.length; i++) {
    const e = edges[i];
    for (let j = i + 1; j < edges.length && edges[j].left[0] < e.right[0]; j++) {
      const f = edges[j];
      if (!near(e.box, f.box, 0)) continue;
      const p = intersection(e.left, e.right, f.left, f.right);
      if (p) events.add(p[0]);
    }
  }
  const spans = [], active = [];
  let i = 0, last;
  for (const end of [...events].sort((a, b) => a - b)) {
    if (last !== undefined) {
      const x = (last + end) / 2;
      let count = 0;
      for (const e of active) if (e.right[0] > last) active[count++] = e;
      active.length = count;
      while (i < edges.length && edges[i].left[0] <= last) active.push(edges[i++]);
      for (const e of active) e.ordinate = yAt(e, x);
      active.sort((a, b) => a.ordinate - b.ordinate || b.step - a.step);
      let depth = 0, bottom;
      for (const e of active) {
        if (depth === 0) bottom = e;
        depth += e.step;
        if (depth !== 0) continue;
        // An event outside this strip need not split it.
        const prev = bottom.span;
        if (prev?.end === last && prev.top === e) prev.end = end;
        else {
          bottom.span = { start: last, end, bottom, top: e };
          spans.push(bottom.span);
        }
      }
    }
    last = end;
  }
  for (const span of spans) span.box = [span.start, span.bottom.box[1], span.end, span.top.box[3]];
  return index(spans);
}

const yAt = (e, x) => e.left[1] + (x - e.left[0]) * e.slope;

// Average height of a straight edge clipped to the north and south window
// limits. Integrate the ramp and the part above the upper limit separately.
function mean(e, x0, x1, south, height) {
  const a = yAt(e, x0) - south, b = yAt(e, x1) - south;
  const lo = Math.min(a, b), hi = Math.max(a, b);
  if (hi <= 0) return 0;
  if (lo >= height) return height;
  if (lo >= 0 && hi <= height) return (lo + hi) / 2;
  const low = Math.max(lo, 0), high = Math.min(hi, height);
  return ((high * high - low * low) / 2 + height * (hi - high)) / (hi - lo);
}

function coverage(spans, [x0, y0, x1, y1]) {
  const h = y1 - y0;
  let sum = 0;
  for (const { start, end, bottom, top } of spans([x0, y0, x1, y1])) {
    const l = Math.max(x0, start), r = Math.min(x1, end);
    sum += (r - l) * (mean(top, l, r, y0, h) - mean(bottom, l, r, y0, h));
  }
  return Math.round(1000 * sum / ((x1 - x0) * h));
}

function landAt([x, y], sample) {
  const counts = new Map();
  let total = 0, known = 0;
  for (let i = Math.floor(x / 200) - 60; i <= Math.floor(x / 200) + 60; i++) {
    for (let j = Math.floor(y / 200) - 60; j <= Math.floor(y / 200) + 60; j++) {
      const u = i * 200 + 100, v = j * 200 + 100;
      if ((u - x) ** 2 + (v - y) ** 2 > 12000 ** 2) continue;
      total++;
      const kind = sample(u / 100, v / 100);
      if (!kind) continue;
      known++;
      counts.set(kind, (counts.get(kind) ?? 0) + 1);
    }
  }
  const fractions = [...counts].map(([key, n]) => [key, Math.round(n * 1000 / known)]);
  return { landKnown1000: Math.round(known * 1000 / total), landFractions1000: Object.fromEntries(fractions) };
}

function streetFace(a, b, roads) {
  const m = center(bounds([a, b])), [x, y] = minus(b, a), length = distance(a, b);
  let nearestRoad = Infinity, facing;
  for (const { a: c, b: d, box } of roads) {
    if (!within(m, box, Math.min(2600, nearestRoad))) continue;
    const p = nearest(m, c, d), dist = distance(m, p);
    if (dist > 2600 || dist >= nearestRoad) continue;
    const turn = dot(minus(p, m), [y, -x]) / (length * (dist || 1));
    if (turn <= 0.35 || (dist >= 1000 && Math.abs(dot([x, y], minus(d, c))) <= 0.5 * length * distance(c, d))) continue;
    nearestRoad = dist;
    facing = turn;
  }
  return facing ? { streetDistanceCm: Math.round(nearestRoad), facing1000: Math.round(facing * 1000) } : {};
}

function shared(face, a, b, c, d, key) {
  const v = minus(b, a), len = distance(a, b), w = minus(d, c);
  if (dot(v, w) > -0.86 * len * distance(c, d)) return 0;
  const project = p => dot(v, minus(p, a)) / len;
  const lo = Math.max(0, project(d)), hi = Math.min(len, project(c));
  if (hi - lo < Math.max(120, Math.min(0.35 * len, 300))) return 0;
  // Measure separation only over the common run, not the overhanging ends.
  const separation = x => Math.abs(cross(v, minus(c, a)) + cross(v, w) * (x - project(c)) / (project(d) - project(c))) / len;
  if (Math.max(separation(lo), separation(hi)) > 135) return 0;
  face.sharedIntervalsCm.push([Math.round(lo), Math.round(hi)]);
  face.neighbours.push(key);
  return Math.round(hi - lo);
}

function relation(a, b, barriers) {
  let gap = Infinity, overlap = 0;
  for (let i = 0; i < a.lines.length; i++) {
    const [p, q] = a.lines[i];
    for (let j = 0; j < b.lines.length; j++) {
      if (!near(a.extents[i], b.extents[j], Math.max(135, Math.min(gap, 10000)))) continue;
      const [r, s] = b.lines[j];
      if (gap) {
        gap = Math.min(gap, distance(p, nearest(p, r, s)), distance(r, nearest(r, p, q)));
        if (intersection(p, q, r, s)) gap = 0;
      }
      if (!near(a.extents[i], b.extents[j], 135)) continue;
      overlap += shared(a.data.faces[i], p, q, r, s, b.key);
      shared(b.data.faces[j], r, s, p, q, a.key);
    }
  }
  if (gap > 10000) return;
  const first = a.data, second = b.data;
  const delta = Math.abs(first.axisDeg10 - second.axisDeg10);
  const ratio = (x, y) => Math.round(Math.max(x, y) * 1000 / Math.min(x, y));
  const attributes = { shortRatio1000: ratio(first.shortCm, second.shortCm) };
  if (a.road && b.road) {
    const direction = minus(first.anchorCm, second.anchorCm);
    const alignment = road => {
      const v = minus(road.a, road.b);
      return Math.abs(dot(v, direction)) / (Math.hypot(...v) * Math.hypot(...direction) || 1);
    };
    attributes.roadAlignment1000 = Math.round(1000 * Math.min(alignment(a.road), alignment(b.road)));
    attributes.setbackDifferenceCm = Math.round(Math.abs(b.depth - a.depth));
  }
  const floors = item => item.levels10?.value;
  const height = item => item.wallHeightCm?.value ?? item.heightCm?.value ?? item.roofMedianCm?.value;
  if (height(first) && height(second)) {
    attributes.heightRatio1000 = ratio(height(first), height(second));
    attributes.heightDifferenceCm = Math.abs(height(first) - height(second));
  }
  if (floors(first) && floors(second)) attributes.levelsDifference10 = Math.abs(floors(first) - floors(second));
  if (a.parcel && b.parcel) attributes.sameParcel = a.parcel === b.parcel;
  const compatible = name => [first, second].some(item => !['mapped', 'measured', 'register'].includes(item.roof[name]?.origin)) ||
    first.roof[name].value === second.roof[name].value;
  attributes.roofCompatible = ['form', 'material', 'color', 'orientation', 'heightCm', 'pitchDeg10', 'directionDeg10'].every(compatible);
  const corridor = bounds([first.anchorCm, second.anchorCm]);
  const blocked = barriers(corridor).filter(line =>
    intersection(first.anchorCm, second.anchorCm, line.a, line.b)).map(line => line.kind);
  return {
    a: a.key, b: b.key, gapCm: Math.round(gap), axisDifferenceDeg10: Math.min(delta, 1800 - delta), sharedCm: overlap,
    relativeDepthCm: Number.isFinite(a.depth + b.depth) ? Math.round(b.depth - a.depth) : 0,
    barriers: [...new Set(blocked)].sort(), attributes,
  };
}

/** A plain city entry without source evidence is an authored building. A decoder which
 * supplied evidence may also have guessed some legacy fields. Never promote those guesses. */
function authored(b) {
  const facts = { attributes: {}, roof: {}, wall: {} };
  if (b.kind) facts.attributes.type = b.kind;
  if (b.levels) facts.levels10 = mapped(Math.round(b.levels * 10));
  for (const name of ['height', 'wallHeight', 'minHeight'])
    if (b[name] !== undefined) facts[name + 'Cm'] = mapped(Math.round(b[name] * 100));
  if (b.base !== undefined) facts.baseCm = Math.round(b.base * 100);
  if (b.foot !== undefined) facts.footCm = Math.round(b.foot * 100);
  const r = b.roof;
  if (r) {
    if (r.shape) facts.roof.form = mapped(r.shape, r.assumed ? 'derived' : 'mapped');
    if (r.height !== undefined) facts.roof.heightCm = mapped(Math.round(r.height * 100));
    if (r.direction !== undefined) facts.roof.directionDeg10 = mapped((3600 + Math.round(r.direction * 1800 / Math.PI) % 3600) % 3600);
    if (r.slope !== undefined) facts.roof.pitchDeg10 = mapped(Math.round(Math.atan(r.slope) * 1800 / Math.PI));
    for (const name of ['orientation', 'material']) if (r[name]) facts.roof[name] = mapped(r[name]);
  }
  if (b.facade) facts.wall.material = mapped(b.facade);
  return facts;
}

export function buildingSite(city, options = {}) {
  const { release, frame, originCm = [0, 0], landCover, parcels = [], complete = true, groupRevision = release } = options;
  const { parcelToleranceCm = 1 } = options;
  if (!Number.isSafeInteger(parcelToleranceCm) || parcelToleranceCm < 0 || parcelToleranceCm > 50)
    throw new RangeError('Expected parcel coordinate tolerance between 0 and 50 centimetres');
  if (!release || !frame || !originCm.every(Number.isSafeInteger)) throw new TypeError('Expected a building release, frame and integer origin');
  const point = p => {
    const value = [0, 1].map(i => originCm[i] + Math.round(p[i] * 100) + 0);
    if (p.length !== 2 || !p.every(Number.isFinite) || !value.every(Number.isSafeInteger)) throw new RangeError('Invalid building coordinate');
    return value;
  };
  const normalize = ({ outer, holes = [] }) => ({
    outer: canonical(outer.map(point), true),
    holes: holes.map(h => canonical(h.map(point), false)).sort((a, b) => order(a[0], b[0]) || compare(JSON.stringify(a), JSON.stringify(b))),
  });
  const segments = (paths, kind) => (paths ?? []).flatMap(path => path.line.slice(1).map((end, i) => {
    const a = point(path.line[i]), b = point(end);
    return { a, b, box: bounds([a, b]), kind: kind ?? path.kind };
  }));
  const roadOrder = (a, b) => order(a.a, b.a) || order(a.b, b.b);
  const roads = segments((city.streets ?? []).filter(s => s.onGround !== false), 'road').sort(roadOrder);
  const streets = index(roads);
  const barriers = index([...roads, ...segments(city.tracks, 'track'), ...segments(city.waterways, 'water'), ...segments(options.barriers)]);
  const lots = parcels.map(p => {
    const shape = normalize(p);
    return { key: String(p.key), lines: rings(shape).flatMap(edges), holes: shape.holes, box: bounds(shape.outer) };
  }).sort(byKey);
  const features = new Map(), parents = new Map();
  for (const b of city.buildings) {
    if (b.clipped && !b.whole) throw new RangeError('Missing whole building ' + b.key);
    const { version = 1, parentOutline, ...source } = structuredClone(b.evidence ?? authored(b));
    if (version !== 1) throw new RangeError('Unsupported building evidence version');
    const outline = normalize(b.whole ?? b);
    const key = source.key ?? (b.part === undefined ? String(b.key) : b.key + '/part/' + b.part);
    if (b.part !== undefined && !source.key) {
      source.part = String(b.part);
      source.parent = String(b.key);
    }
    const root = source.parent ?? key;
    const parent = parentOutline ? normalize(parentOutline) : outline;
    const box = bounds(outline.outer), anchorCm = center(box);
    const paths = rings(outline), lines = paths.flatMap(edges);
    const net = paths.reduce((sum, path) => sum + area(path), 0);
    const perimeter = lines.reduce((sum, [a, b]) => sum + distance(a, b), 0);
    const { long, short, angle } = rectangle(outline.outer);
    const frontages = streets(box, 2600).sort(roadOrder);
    if (!(net > 0 && short >= 1)) throw new RangeError('Invalid building outline ' + key);
    const context = {
      landFractions1000: {}, groups: {}, groupFacts: {}, complete,
      ...(options.registerStatus && { registerStatus: options.registerStatus }),
      ...(options.landStatus && { landStatus: options.landStatus }),
      ...source.context,
    };
    const data = {
      attributes: {}, roof: {}, wall: {}, ...source, key, outline, anchorCm, context,
      areaDm2: Math.round(net / 100), perimeterCm: Math.round(perimeter),
      longCm: Math.round(long), shortCm: Math.round(short),
      compactness1000: Math.round(4000 * Math.PI * net / perimeter ** 2),
      rectangularity1000: Math.round(1000 * net / (long * short)),
      axisDeg10: Math.round(angle * 1800 / Math.PI) % 1800,
      faces: paths.flatMap((points, ring) => edges(points).map(([a, b], edge) => ({
        ring, edge, lengthCm: Math.round(distance(a, b)), sharedIntervalsCm: [], neighbours: [], roleHints: [],
        ...(!ring && streetFace(a, b, frontages)),
      }))),
    };
    if (features.has(key)) {
      if (JSON.stringify(features.get(key).data) !== JSON.stringify(data)) throw new Error('Conflicting whole building ' + key);
      continue;
    }
    let depth = Infinity, road;
    for (const r of roads) {
      if (!within(anchorCm, r.box, depth)) continue;
      const d = distance(anchorCm, nearest(anchorCm, r.a, r.b));
      if (d < depth) { depth = d; road = r; }
    }
    const matches = lots.filter(lot => near(lot.box, box, 0) && withinLot(lot, outline.outer, parcelToleranceCm));
    const parcel = context.parcel ?? (matches.length === 1 ? matches[0].key : undefined);
    features.set(key, { key, root, box, lines, extents: lines.map(bounds), depth, road, parcel, data });
    const list = parents.get(root) ?? [];
    if (!list.some(p => p.whole)) {
      if (parentOutline || !source.parent) list.length = 0;
      list.push({ whole: !!parentOutline || !source.parent, box: bounds(parent.outer), lines: rings(parent).flatMap(edges) });
    }
    parents.set(root, list);
  }
  const sorted = [...features.values()].sort(byKey), pairs = [];
  const footprints = [...parents].sort(([a], [b]) => compare(a, b)).map(([key, polygons]) => {
    const box = bounds(polygons.flatMap(p => [[p.box[0], p.box[1]], [p.box[2], p.box[3]]]));
    return { key, box, anchor: center(box), polygons };
  });
  const summaries = new Map();
  const spans = unionStrips(footprints.flatMap(p => p.polygons));
  const nearby = index(footprints);
  for (const { key, anchor: [x, y] } of footprints) {
    const window = [x - 10000, y - 10000, x + 10000, y + 10000];
    const local = nearby(window);
    const metrics = {
      ownerAnchorCm: [x, y],
      coverage1000: coverage(spans, window),
      neighbourCount: local.filter(p => p.key !== key && distance(p.anchor, [x, y]) <= 10000).length,
    };
    if (landCover) Object.assign(metrics, landAt([x, y], landCover));
    summaries.set(key, metrics);
  }
  // Sweep in X so far-apart owners need no pairwise geometry tests.
  const west = [...sorted].sort((a, b) => a.box[0] - b.box[0] || byKey(a, b));
  for (let i = 0; i < west.length; i++) {
    const a = west[i];
    for (let j = i + 1; j < west.length && west[j].box[0] <= a.box[2] + 10000; j++) {
      const b = west[j];
      if (!near(a.box, b.box, 10000)) continue;
      const pair = byKey(a, b) < 0 ? relation(a, b, barriers) : relation(b, a, barriers);
      if (pair && a.root !== b.root) pairs.push(pair);
    }
  }
  for (const { data, root, parcel } of sorted) {
    const { ownerAnchorCm, ...metrics } = summaries.get(root);
    data.ownerAnchorCm = ownerAnchorCm;
    if (parcel) data.context.parcel = parcel;
    if (data.context.complete) Object.assign(data.context, metrics);
  }
  pairs.sort((a, b) => compare(a.a, b.a) || compare(a.b, b.b));
  return { format: 1, evidenceVersion: 1, release, groupRevision, frame, buildings: sorted.map(f => f.data), pairs };
}

/** Convert once per session origin. Only geometry and its stable key enter a city
 * worker. In particular a shared ridge must be translated in its own coordinate frame. */
export function buildingEntries(site, compiled, { originCm = [0, 0], ground } = {}) {
  const { revision, plans } = compiled;
  if (revision.frame !== site.frame || revision.sourceRelease !== site.release || revision.evidenceVersion !== site.evidenceVersion ||
      revision.groupRevision !== (site.groupRevision ?? site.release) || compiled.format !== 1 || compiled.generator !== 1)
    throw new RangeError('Building plans and site must belong to the same revision');
  if (originCm.length !== 2 || !originCm.every(Number.isSafeInteger)) throw new TypeError('Expected an integer building origin');
  if (ground !== undefined && typeof ground !== 'function') throw new TypeError('Expected a building ground sampler');
  const [x, y] = originCm.map(n => n / 100);
  const local = p => [(p[0] - originCm[0]) / 100, (p[1] - originCm[1]) / 100];
  const outlines = new Map(site.buildings.map(b => [b.key, b.outline]));
  if (outlines.size !== plans.length) throw new RangeError('Incomplete building release');
  return plans.map(plan => {
    const outline = outlines.get(plan.key);
    if (!outline) throw new RangeError('Unknown or duplicate building plan ' + plan.key);
    outlines.delete(plan.key);
    const roof = structuredClone(plan.roof);
    if (roof.ridge?.extent) {
      const { axis: [u, v], extent } = roof.ridge;
      extent.along = extent.along.map(n => n - (u * x + v * y));
      extent.across = extent.across.map(n => n - (u * y - v * x));
    }
    const layout = {};
    for (const k of ['wallMaterial', 'roofMaterial', 'storeyHeights', 'plinth', 'parapet', 'faces', 'attachments',
      'panelSeed', 'maxRows', 'maximumProjection', 'seamMaterial', 'accentMaterial', 'parapetMaterial'])
      if (plan[k] !== undefined) layout[k] = plan[k];
    layout.attachments = layout.attachments.map(a => a.at ? { ...a, at: [a.at[0] - x, a.at[1] - y] } : a);
    // Sample only accessible faces. Every worker sees the same serializable
    // street grade, including when the building runs across more than one tile.
    if (ground && !plan.minHeight) layout.faces = layout.faces.map(face => {
      if (!face.bands.some(b => b.floors.first === 0 && b.pattern.some(p => ['entrance', 'door'].includes(p.role)))) return face;
      const ring = face.ring ? outline.holes[face.ring - 1] : outline.outer;
      const [x0, y0] = local(ring[face.edge]), [x1, y1] = local(ring[(face.edge + 1) % ring.length]);
      const n = Math.min(128, Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0) / 3)));
      const grade = Array.from({ length: n + 1 }, (_, i) => {
        const z = ground(x0 + (x1 - x0) * i / n, y0 + (y1 - y0) * i / n);
        if (!Number.isFinite(z)) throw new RangeError('Invalid building ground sample for ' + plan.key);
        return Math.round(z * 100) / 100;
      });
      return { ...face, grade };
    });
    return {
      key: plan.parent, part: plan.part, outer: outline.outer.map(local), holes: outline.holes.map(r => r.map(local)),
      base: plan.base, foot: plan.foot, levels: plan.levels, minHeight: plan.minHeight,
      ...(plan.height === undefined ? { wallHeight: plan.wallHeight } : { height: plan.height }),
      roof, eaves: plan.eaves, layout,
    };
  });
}
