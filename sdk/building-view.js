import { buildingEntries } from './site.js';

export const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0;
export const coordinate = p => p.join(',');
export const boxDistance = ([x, y], [a, b, c, d]) => Math.hypot(Math.max(a - x, 0, x - c), Math.max(b - y, 0, y - d));
export const expand = ([a, b, c, d], r) => [a - r, b - r, c + r, d + r];
export const overlap = (a, b) => a[0] <= b[2] && a[2] >= b[0] && a[1] <= b[3] && a[3] >= b[1];
export const union = (a, b) => [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])];
const bounds = points => points.reduce((box, [x, y]) => union(box, [x, y, x, y]), [Infinity, Infinity, -Infinity, -Infinity]);
const pair = v => Array.isArray(v) && v.length === 2 && v.every(Number.isSafeInteger);
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const vector = p => Array.isArray(p) && p.length === 3 && p.every(Number.isFinite);

export function freeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const field of Object.values(value)) freeze(field);
    Object.freeze(value);
  }
  return value;
}

export function buildingDetail(distance, previous) {
  if (!Number.isFinite(distance) || distance < 0 ||
      previous !== undefined && !['near', 'middle', 'far'].includes(previous)) throw new RangeError('Bad architectural distance or detail');
  if (distance <= (previous === 'near' ? 96 : previous ? 64 : 80)) return 'near';
  if (distance <= (previous === 'far' ? 284 : previous ? 316 : 300)) return 'middle';
  return 'far';
}

export function cellBox([x, y], size, [u, v]) {
  const offset = size === 600 ? 300 : 0;
  const a = x * size - offset - u / 100, b = y * size - offset - v / 100;
  return [a, b, a + size, b + size];
}

// Interleave the three low bits of the 32 m cells within each accounting
// bin (Morton order). A visibility block is then less likely to span an
// entire neighbourhood just because two addresses have consecutive IDs.
function zone([x, y]) {
  const u = Math.floor(x / 3200), v = Math.floor(y / 3200);
  let index = 0;
  for (let b = 0; b < 3; b++) index |= ((u >> b & 1) | (v >> b & 1) << 1) << (2 * b);
  return String(index).padStart(2, '0');
}

/** Deep-copy once from the public plain data. Work on one immutable, complete
 * snapshot until the application deliberately selects a different release. */
export function buildingRelease(site, compiled, { originCm = [0, 0], ground } = {}) {
  const resolved = buildingEntries(site, compiled, { originCm, ground });
  // Thousands of different edges can use the same few band definitions.
  // Share by the full serialized definition, never by archetype or face
  // name. Structured clone preserves these references on worker transfer.
  const templates = new Map();
  for (const { layout } of resolved) layout.faces = layout.faces.map(face => {
    const key = JSON.stringify(face.bands);
    if (!templates.has(key)) templates.set(key, face.bands);
    return { ...face, bands: templates.get(key) };
  });
  const entries = structuredClone(resolved);
  const evidence = new Map(site.buildings.map(b => [b.key, b]));
  const parents = new Map(), statuses = new Set();
  const items = entries.map((entry, i) => {
    const plan = compiled.plans[i], data = evidence.get(plan.key);
    const { parent, part, key, sourceKey, ownerAnchorCm } = plan;
    const owner = ownerAnchorCm.map(n => Math.floor((n + 30000) / 60000));
    const bin = ownerAnchorCm.map(n => Math.floor(n / 25600));
    const box = bounds(entry.outer);
    let bottom = plan.base + plan.minHeight;
    for (const f of entry.layout.faces) if (f.grade) bottom = Math.min(bottom, ...f.grade);
    const top = plan.base + (plan.height ?? plan.wallHeight + plan.roof.height);
    const projection = plan.maximumProjection;
    const enlarged = expand(box, projection);
    const root = parents.get(parent);
    if (root && (coordinate(root.owner) !== coordinate(owner) || coordinate(root.bin) !== coordinate(bin)))
      throw new RangeError('A parent must have exactly one owner and bin');
    const extent = root ?? { owner, bin, bounds: enlarged };
    extent.bounds = union(extent.bounds, enlarged);
    parents.set(parent, extent);
    // The renderer sorts all feature IDs globally. Keep each geographic run
    // together, even with alternating source IDs. This prefix uses only the
    // canonical anchor, so a change of grid, detail or origin cannot change it.
    // Escaping keeps even slashes and the service prefix in one path component.
    const region = [owner, bin.map(n => Math.floor(n / 4)), bin].map(coordinate).join(':');
    entry.key = region + ':' + zone(ownerAnchorCm) + ':' + encodeURIComponent(parent).replace(/~/g, '%7E');
    const { complete, registerStatus = plan.provenance.registerSource ? 'ready' : 'missing',
      landStatus = Object.keys(data.context.landFractions1000).length ? 'ready' : 'missing' } = data.context;
    statuses.add([Number(complete), registerStatus, landStatus].join('/'));
    const pick = { key, sourceKey, parent, part, owner, bin, bounds: enlarged, box, bottom, top, projection,
      outer: entry.outer, holes: entry.holes, archetype: plan.archetype };
    return { entry, pick, extent };
  });
  const revision = { ...structuredClone(compiled.revision), originCm: [...originCm], evidenceStatus: [...statuses].sort(),
    colorHash: compiled.colorSource?.sha256 ?? '' };
  return freeze({ revision, items });
}

const minus = (a, b) => a.map((n, i) => n - b[i]);
const cross = ([x, y, z], [a, b, c]) => [y * c - z * b, z * a - x * c, x * b - y * a];
function normalized(v) {
  const n = Math.hypot(...v);
  if (!(n > 1e-10)) throw new RangeError('Degenerate overview camera axes');
  return v.map(x => x / n);
}

function hull(points) {
  const side = list => {
    const out = [];
    for (const [x, y] of list) {
      while (out.length >= 2) {
        const [a, b] = out.at(-2), [u, v] = out.at(-1);
        if ((u - a) * (y - b) > (v - b) * (x - a)) break;
        out.pop();
      }
      out.push([x, y]);
    }
    out.pop();
    return out;
  };
  points.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  return side(points).concat(side(points.reverse()));
}

// The hull is convex and counterclockwise. Its inward normals plus the axes
// of the box form a complete separating axis test.
export function visible({ polygon, bounds }, box) {
  if (!polygon.length || !overlap(bounds, box)) return false;
  for (let i = 0, prev = polygon.length - 1; i < polygon.length; prev = i++) {
    const x = polygon[i][0], y = polygon[i][1];
    const nx = polygon[prev][1] - y, ny = x - polygon[prev][0];
    if (nx * (box[nx < 0 ? 0 : 2] - x) + ny * (box[ny < 0 ? 1 : 3] - y) < -1e-6) return false;
  }
  return true;
}

/** Clip the twelve edges of an actual perspective frustum to a height slab.
 * Project the intersection to the ground, including off-axis and near clipping. */
export function buildingOverview(camera, aspect, options = {}) {
  const { eye, target, up, fovY, near, far } = camera;
  const { ground = 0, top = ground, maxDistance = 5000, originCm = [0, 0] } = options;
  if (![eye, target, up].every(vector) || !pair(originCm) || ![aspect, fovY, near, far, ground, top, maxDistance].every(Number.isFinite) ||
      !(aspect > 0 && fovY > 0 && fovY < Math.PI && near > 0 && near < Math.min(far, maxDistance) && top >= ground))
    throw new RangeError('Invalid overview camera, distance, height interval or origin');
  const forward = normalized(minus(target, eye)), right = normalized(cross(forward, up)), north = cross(right, forward);
  const corners = [], points = [];
  for (const z of [near, Math.min(far, maxDistance)]) for (const h of [-1, 1]) for (const w of [-1, 1]) {
    const scale = Math.tan(fovY / 2);
    corners.push(eye.map((n, i) => n + z * (forward[i] + scale * (h * north[i] + w * aspect * right[i]))));
  }
  for (const [i, a] of corners.entries()) {
    if (a[2] >= ground && a[2] <= top) points.push(a);
    for (const bit of [1, 2, 4]) {
      if (i & bit) continue;
      const b = corners[i | bit];
      if (a[2] === b[2]) continue;
      for (const z of [ground, top]) {
        const t = (z - a[2]) / (b[2] - a[2]);
        if (t >= 0 && t <= 1) points.push(a.map((n, k) => n + t * (b[k] - n)));
      }
    }
  }
  const polygon = hull(points), bins = [];
  const view = { polygon, bounds: polygon.length ? bounds(polygon) : null, bins };
  if (polygon.length < 3) return { polygon: [], bounds: null, bins };
  const [x0, y0, x1, y1] = view.bounds.map((v, i) => Math.floor((v * 100 + originCm[i % 2]) / 25600));
  if (![x0, y0, x1, y1].every(Number.isSafeInteger) || (x1 - x0 + 1) * (y1 - y0 + 1) > 4096)
    throw new RangeError('Overview exceeds 4096 candidate bins. Limit camera distance.');
  for (let x = x0; x <= x1; ++x) for (let y = y0; y <= y1; ++y)
    if (visible(view, cellBox([x, y], 256, originCm))) bins.push([x, y]);
  return view;
}

function distanceToRing([x, y], ring) {
  let inside = false, d = Infinity;
  for (let i = 0; i < ring.length; i++) {
    const [a, b] = ring[i], [c, e] = ring.at(i - 1);
    const dx = c - a, dy = e - b;
    if ((b > y) !== (e > y) && x < a + dx * (y - b) / dy) inside = !inside;
    const t = clamp(((x - a) * dx + (y - b) * dy) / (dx * dx + dy * dy), 0, 1);
    d = Math.min(d, Math.hypot(x - a - t * dx, y - b - t * dy));
  }
  return inside ? -d : d;
}

/** Query the immutable geographic solids, independent of decorative triangles.
 * Prefer an occupied footprint to an overlapping projection margin. */
export function pickBuilding(records, point, { projections = true } = {}) {
  if (!Array.isArray(point) || ![2, 3].includes(point.length) || !point.every(Number.isFinite))
    throw new TypeError('Expected a finite point in scene metres');
  let chosen, best = Infinity;
  for (const p of records) {
    if (boxDistance(point, p.bounds) || point[2] < p.bottom || point[2] > p.top) continue;
    const d = Math.max(0, distanceToRing(point, p.outer));
    if (d > (projections ? p.projection : 0) || p.holes.some(h => distanceToRing(point, h) < 0)) continue;
    if (d < best || d === best && (p.top > chosen.top || p.top === chosen.top && p.key < chosen.key)) {
      chosen = p;
      best = d;
    }
  }
  return chosen;
}

// Within the vertical slab the only possible first crossings are the edge
// strips, their rounded ends, and the unexpanded walls of a courtyard.
function rayEdge(origin, direction, a, b, pad, lo, hi) {
  const [x, y] = direction, u = b[0] - a[0], v = b[1] - a[1];
  const rx = origin[0] - a[0], ry = origin[1] - a[1], length = u * u + v * v;
  const cross = x * v - y * u;
  let first = Infinity;
  if (cross) {
    const r = pad * Math.sqrt(length);
    for (const edge of pad ? [-r, r] : [0]) {
      const t = (edge - rx * v + ry * u) / cross;
      if (t < lo || t > hi) continue;
      const along = (rx + x * t) * u + (ry + y * t) * v;
      if (along >= 0 && along <= length) first = Math.min(first, t);
    }
  }
  if (pad) {
    const aa = x * x + y * y, dot = x * rx + y * ry;
    const discriminant = dot * dot - aa * (rx * rx + ry * ry - pad * pad);
    if (aa && discriminant >= 0) {
      const t = (-dot - Math.sqrt(discriminant)) / aa;
      if (t >= lo && t <= hi) first = Math.min(first, t);
    }
  }
  return first;
}

/** Intersect the same geographic prisms as point picking. Input and output
 * distances are metres regardless of the length of the supplied direction. */
export function pickBuildingRay(records, { origin, direction }, { near = 0, far = Infinity, projections = true } = {}) {
  if (!vector(origin) || !vector(direction) || !(Math.hypot(...direction) > 1e-10) ||
      !Number.isFinite(near) || near < 0 || !(far > near) || typeof far !== 'number')
    throw new TypeError('Expected a finite ray and an increasing distance interval');
  const unit = normalized(direction);
  const at = t => origin.map((n, i) => n + t * unit[i]);
  let hit;
  for (const p of records) {
    const [left, south, right, north] = projections ? p.bounds : p.box;
    const a = [left, south, p.bottom], b = [right, north, p.top];
    let lo = near, hi = hit?.distance ?? far;
    for (let i = 0; i < 3; ++i) {
      if (!unit[i]) {
        if (origin[i] < a[i] || origin[i] > b[i]) { hi = -1; break; }
      } else {
        const x = (a[i] - origin[i]) / unit[i], y = (b[i] - origin[i]) / unit[i];
        lo = Math.max(lo, Math.min(x, y));
        hi = Math.min(hi, Math.max(x, y));
      }
    }
    if (lo > hi) continue;
    const pad = projections ? p.projection : 0, start = at(lo);
    let t = Infinity;
    if (distanceToRing(start, p.outer) <= pad && !p.holes.some(h => distanceToRing(start, h) < 0)) t = lo;
    else for (const ring of [p.outer, ...p.holes]) for (let i = 0; i < ring.length; i++) {
      const distance = rayEdge(origin, unit, ring.at(i - 1), ring[i], ring === p.outer ? pad : 0, lo, hi);
      t = Math.min(t, distance);
    }
    if (Number.isFinite(t) && (!hit || t < hit.distance || t === hit.distance && p.key < hit.building.key))
      hit = { building: p, point: at(t), distance: t };
  }
  return hit;
}

/** Conservative CPU counterpart to the renderer's cutaway broad phase. */
export function buildingCutaway(records, camera) {
  if (!camera.cutaway) return [];
  const { center, radius, path, pathRadius } = camera.cutaway;
  if (!vector(center) || !vector(camera.eye) || !(Number.isFinite(radius) && radius > 0) ||
      pathRadius !== undefined && (!path || !Number.isFinite(pathRadius) || pathRadius <= 0) ||
      path !== undefined && (!Array.isArray(path) || !path.length || path.length > 8 || !path.every(vector)))
    throw new TypeError('Invalid cutaway');
  const low = [...center], high = [...center];
  for (const point of path ?? []) for (let i = 0; i < 3; i++) {
    low[i] = Math.min(low[i], point[i]);
    high[i] = Math.max(high[i], point[i]);
  }
  const half = high.map((v, i) => (v - low[i]) / 2);
  const reach = Math.max(radius * 1.35, (pathRadius ?? radius) * 1.18);
  const from = low.map((v, i) => v + half[i]);
  return records.filter(({ bounds: [left, south, right, north], bottom, top }) => {
    if (top <= low[2]) return false;
    const min = [left, south, bottom], max = [right, north, top];
    let start = 0, end = 1;
    for (let i = 0; i < 3; i++) {
      const dr = reach + half[i];
      const step = camera.eye[i] - from[i], l = min[i] - dr - from[i], h = max[i] + dr - from[i];
      if (Math.abs(step) < 1e-6) {
        if (l > 0 || h < 0) return false;
      } else {
        start = Math.max(start, (step < 0 ? h : l) / step);
        end = Math.min(end, (step < 0 ? l : h) / step);
        if (start > end) return false;
      }
    }
    return true;
  });
}
