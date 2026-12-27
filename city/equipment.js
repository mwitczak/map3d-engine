import { hash, quad, split, spend, surface } from './shape.js';
import { supported } from './relief.js';

const EPS = 1e-6;
const roofOps = new Set(['stack', 'dormer', 'roofBox', 'roofLight']);
const center = (a, b) => (a + b) / 2;
const abs = Math.abs;

// Use the actual triangulated surface, including valleys and breaks. A triangle
// contributes to a support exactly when its clipped intersection has positive area.
function supportPlanes(mesh) {
  const planes = [];
  for (let i = 0; i < mesh.indices.length; i += 3) {
    const tri = mesh.indices.slice(i, i + 3).map(k => mesh.vertices[k]);
    const [[x, y, z], [a, b, c], [d, e, f]] = tri;
    const det = (a - x) * (e - y) - (b - y) * (d - x);
    if (det <= 1e-10) continue;
    const dx = ((c - z) * (e - y) - (b - y) * (f - z)) / det;
    const dy = ((a - x) * (f - z) - (c - z) * (d - x)) / det;
    const contains = ([u, v]) => tri.every(([ax, ay], j) => {
      const [bx, by] = tri.at(j - 1);
      return (ax - bx) * (v - by) - (ay - by) * (u - bx) >= -EPS;
    });
    planes.push({ tri, dx, dy, contains, z: ([u, v]) => z + dx * (u - x) + dy * (v - y),
      left: Math.min(x, a, d), right: Math.max(x, a, d), low: Math.min(y, b, e), high: Math.max(y, b, e) });
  }
  return planes;
}

function oneSlope(rect, main, planes) {
  const { x, y, ux, uy, w, d } = rect;
  const rx = (abs(ux) * w + abs(uy) * d) / 2, ry = (abs(uy) * w + abs(ux) * d) / 2;
  let coverage = 0;
  for (const plane of planes) {
    if (plane.right < x - rx || plane.left > x + rx || plane.high < y - ry || plane.low > y + ry) continue;
    let area = plane.tri.map(([a, b]) => [ux * (a - x) + uy * (b - y), uy * (a - x) - ux * (b - y)]);
    for (const [axis, size] of [[0, w], [1, d]]) {
      area = split(area, p => p[axis], size / 2)[0];
      area = split(area, p => p[axis], -size / 2)[1];
      if (area.length < 3) break;
    }
    if (area.length < 3) continue;
    let double = 0;
    for (let i = 0; i < area.length; i++) {
      const [a, b] = area[i], [c, d] = area.at(i - 1);
      double += a * d - b * c;
    }
    if (abs(double) < 1e-9) continue;
    if (abs(plane.dx - main.dx) > EPS || abs(plane.dy - main.dy) > EPS ||
        abs(plane.z([x, y]) - main.z([x, y])) > EPS) return false;
    coverage += abs(double) / 2;
  }
  return abs(coverage - w * d) < EPS * Math.max(1, w * d);
}

// Separating axes for rectangles which can be on different roof planes.
function overlaps(a, b) {
  const dot = (x, y, u, v) => abs(x * u + y * v);
  const reach = (r, x, y) => (r.w * dot(x, y, r.ux, r.uy) + r.d * dot(x, y, r.uy, -r.ux)) / 2;
  for (const r of [a, b]) for (const [x, y] of [[r.ux, r.uy], [r.uy, -r.ux]])
    if (dot(x, y, a.x - b.x, a.y - b.y) >= reach(a, x, y) + reach(b, x, y)) return false;
  return true;
}

function seat(drawing, planes, placed, op, point) {
  const { frame, eaves } = drawing.volume.profile;
  const [x, y] = point;
  const plane = planes.find(p => x >= p.left - EPS && x <= p.right + EPS &&
    y >= p.low - EPS && y <= p.high + EPS && p.contains(point));
  if (!plane) return;
  const [w, d, h] = op.size;
  const slope = Math.hypot(plane.dx, plane.dy);
  if (op.op === 'roofBox' && slope > EPS) return;
  if (op.op === 'dormer' && (slope < 0.18 || slope * d > h * 0.94)) return;
  const ux = slope > EPS ? plane.dy / slope : frame.ux, uy = slope > EPS ? -plane.dx / slope : frame.uy;
  if (!op.at && drawing.volume.building.height !== undefined && op.op !== 'roofLight' &&
      plane.z([x - uy * d / 2, y + ux * d / 2]) + h > eaves + frame.rise + 0.01) return;
  const extra = Math.max(op.clearance, op.op === 'stack' || op.op === 'dormer' ? 0.09 : 0.02);
  const rect = { x, y, ux, uy, w: w + 2 * extra, d: d + 2 * extra };
  if (placed.some(old => overlaps(old, rect))) return;
  const edge = drawing.layout.parapet > 0 ? 0.23 : 0;
  if (!supported({ ...rect, w: rect.w + edge * 2, d: rect.d + edge * 2 }, drawing.volume.rings)) return;
  // On a single flat plane the full ring test already excludes holes.
  if (frame.rise && !oneSlope(rect, plane, planes)) return;
  const at = (u, v, z) => [x + ux * u + uy * v, y + uy * u - ux * v, z];
  const base = (u, v, up = 0) => {
    const p = at(u, v, 0);
    p[2] = plane.z(p) + up;
    return p;
  };
  return { rect, at, base, half: w / 2, depth: d / 2, height: h };
}

function* candidates(drawing, op, index) {
  if (op.at) { yield op.at; return; }
  const { profile: { frame }, shell } = drawing.volume;
  const { ux, uy, rise } = frame;
  // Work in this member's bounds even when its roof crosses several owners.
  const along = ([x, y]) => x * ux + y * uy, across = ([x, y]) => y * ux - x * uy;
  const us = shell.map(along), vs = shell.map(across);
  const u0 = Math.min(...us), u1 = Math.max(...us), v0 = Math.min(...vs), v1 = Math.max(...vs);
  const span = u1 - u0, width = v1 - v0, count = op.maxCount;
  const [du, dv] = op.offset;
  const world = (u, v) => [(u + du) * ux - (v + dv) * uy, (u + du) * uy + (v + dv) * ux];
  const inRoof = (u, v) => world(u0 + u * span, v0 + v * width);
  const phase = hash(op.seed + '/side') % 2, side = (index + phase) % 2 ? 1 : -1;
  const offset = (index + 0.5) / count;
  if (op.op === 'dormer' || op.anchor === 'slope') {
    if (!rise) return;
    const front = center(v0, v1) + side * width * 0.27;
    const targets = drawing.anchors.filter(a => a.ring === 0 && a.role !== 'stair' && a.role !== 'entrance' &&
      abs(a.ux * ux + a.uy * uy) > 0.97 && (across(a.at) - center(v0, v1)) * side > 0);
    const target = u0 + (0.18 + 0.64 * offset) * span;
    targets.sort((a, b) => abs(along(a.at) - target) - abs(along(b.at) - target));
    for (const a of targets.slice(0, 3)) yield world(along(a.at), front);
    for (const v of [0.27, 0.18, 0.09]) yield inRoof(0.18 + 0.64 * offset, 0.5 + side * v);
  } else if (op.anchor === 'ridge') {
    const delta = op.size[1] / 2 + op.clearance + 0.09;
    for (const q of [0.22 + 0.56 * offset, 0.42, 0.58, 0.5]) {
      for (const sign of [side, -side]) yield world(u0 + q * span, center(v0, v1) + sign * delta);
    }
  } else {
    const cores = drawing.anchors.filter(a => a.role === 'entrance');
    if (op.op === 'roofBox' && !op.model && cores[index]) yield world(along(cores[index].at), center(v0, v1));
    const cols = Math.max(1, Math.min(count, Math.ceil(Math.sqrt(count * span / width))));
    const rows = Math.ceil(count / cols);
    const row = Math.floor(index / cols), cells = Math.min(cols, count - row * cols);
    const u = (index % cols + 0.5) / cells, v = (row + 0.5) / rows;
    yield inRoof(u, v);
    for (const direction of [1, -1]) yield inRoof(u, v + direction * 0.245 / rows);
  }
  // Alternate support points avoid atria and the hips of short roofs.
  for (let n = 0; n < 5; n++) {
    const pick = k => 0.12 + (hash([op.seed, index, n, k].join('/')) % 7600) / 10000;
    yield inRoof(pick(0), pick(1));
  }
}

function sides(d, name, material, base, at, w, v, top) {
  const corners = [[-w, v], [w, v], [w, -v], [-w, -v]];
  for (let i = 0; i < 4; ++i) {
    const a = corners.at(i - 1), b = corners[i];
    d.quad(name, material, base(...a), base(...b), at(...b, top), at(...a, top));
  }
}

function stack(d, op, seat) {
  const { at, base, half: w, depth: v, height } = seat;
  const chimney = op.op === 'stack';
  const role = chimney ? 'chimneys' : 'equipment';
  const top = base(0, -v)[2] + height;
  const cap = op.secondaryMaterial ?? op.material;
  const rim = d.near && !d.reduction && height >= 0.25 ? Math.min(0.13, height * 0.18) : 0;
  sides(d, role, op.material, base, at, w, v, top - rim);
  if (rim) d.box('caps', cap, at, -w - 0.075, w + 0.075, -v - 0.075, v + 0.075, top - rim, top);
  else d.quad(role, cap, at(-w, v, top), at(w, v, top), at(w, -v, top), at(-w, -v, top));
}

function dormer(d, op, seat) {
  const { at, base, half: w, depth: v, height } = seat;
  const front = base(0, v)[2], ridge = front + height, eave = Math.max(base(0, -v)[2] + 0.025, front + height * 0.75);
  const finish = d.layout.roofMaterial;
  sides(d, 'dormers', op.material, base, at, w, v, eave);
  for (const k of [1, -1]) {
    const face = d.mesh('dormers', op.material);
    const i = face.vertices.length;
    spend(d.budget, 3);
    face.vertices.push(at(-k * w, k * v, eave), at(k * w, k * v, eave), at(0, k * v, ridge));
    face.indices.push(i, i + 1, i + 2);
    const out = d.near && d.reduction < 5 ? 0.06 : 0;
    const x = k * (w + out), z = eave - out * (ridge - eave) / w;
    d.quad('dormer-roofs', finish, at(0, k * (v + out), ridge), at(x, k * (v + out), z),
      at(x, -k * (v + out), z), at(0, -k * (v + out), ridge));
  }
  if (op.secondaryMaterial && d.near && d.reduction < 5) d.panel('dormer-windows', op.secondaryMaterial, at,
    -w * 0.67, w * 0.67, v + 0.035, front + 0.17 * height, eave - 0.1 * height);
}

function light(d, op, seat) {
  const { half: w, depth: v, height, base } = seat;
  const split = d.near && d.reduction < 3;
  const cols = split ? op.columns ?? 1 : 1, rows = split ? op.rows ?? 1 : 1;
  const gap = cols * rows > 1 ? Math.min(w / cols, v / rows, 0.027) * 0.65 : 0;
  const quadAt = (role, mat, a, b, l, r, h) => d.quad(role, mat,
    base(a, r, h), base(b, r, h), base(b, l, h), base(a, l, h));
  if (split) {
    // Both ends of the curb follow the roof plane. Multi-pane groups share a
    // single backing just below the glass, visible only between the panes.
    const rim = op.secondaryMaterial ?? d.trim;
    const top = gap ? height - Math.min(0.018, height * 0.25) : height;
    sides(d, 'roof-frames', rim, base, base, w, v, top);
    if (gap) quadAt('roof-frames', rim, -w, w, -v, v, top);
  }
  for (let i = 0; i < cols; ++i) for (let j = 0; j < rows; ++j) {
    quadAt('roof-lights', op.material, -w + 2 * w * i / cols + gap, -w + 2 * w * (i + 1) / cols - gap,
      -v + 2 * v * j / rows + gap, -v + 2 * v * (j + 1) / rows - gap, height);
  }
}

// Short mitres keep a single edge profile on the exterior and on courtyard rings.
function parapets(d) {
  const { rings, profile, building } = d.volume;
  const height = d.layout.parapet;
  if (d.far || d.reduction >= 7 || profile.frame.rise || !height) return;
  const mat = d.layout.parapetMaterial ?? d.trim;
  const measured = building.height !== undefined;
  const top = profile.eaves + (measured ? 0 : height), low = top - height;
  const width = measured ? 0.13 : 0.22;
  const point = (ring, i, depth, z) => {
    const [x, y] = ring[i];
    const normal = (u, v) => [v / Math.hypot(u, v), -u / Math.hypot(u, v)];
    const [a, b] = ring.at(i - 1), [c, e] = ring[(i + 1) % ring.length];
    const [nx, ny] = normal(x - a, y - b), [mx, my] = normal(c - x, e - y);
    const scale = depth / Math.max(0.55, 1 + nx * mx + ny * my);
    return [x + (nx + mx) * scale, y + (ny + my) * scale, z];
  };
  for (const face of d.layout.faces) {
    if (face.role === 'party' || d.parapets?.has(face)) continue;
    const ring = rings[face.ring], i = face.edge, j = (i + 1) % ring.length;
    const at = (i, k, z) => point(ring, i, k, z);
    const front = measured ? width : 0.045, back = front - width;
    d.quad('parapets', mat, at(i, front, low), at(j, front, low), at(j, front, top), at(i, front, top));
    if (d.near || height > 0.2)
      d.quad('parapets', mat, at(i, front, top), at(j, front, top), at(j, back, top), at(i, back, top));
    if (d.near && d.high && !measured)
      d.quad('parapets', mat, at(j, back, low), at(i, back, low), at(i, back, top), at(j, back, top));
  }
}

export function roofEquipment(d, roof) {
  parapets(d);
  // A mapped dormer has precedence over a coplanar mapped array. Determine all
  // support positions before choosing detail to avoid moving a surviving chimney.
  const ops = d.layout.attachments.filter(o => roofOps.has(o.op)).sort((a, b) =>
    Number(!!b.at) - Number(!!a.at) || b.priority - a.priority || Number(a.op === 'roofLight') - Number(b.op === 'roofLight'));
  if (!ops.some(op => d.operations.includes(op))) return;
  const planes = supportPlanes(roof), placed = [];
  for (const op of ops) {
    const active = d.operations.includes(op);
    if (!active && !op.at && !ops.some(b => d.operations.includes(b) && b.priority < op.priority)) continue;
    for (let i = 0; i < op.maxCount; ++i) {
      if (!d.admit(op, i)) continue;
      for (const p of candidates(d, op, i)) {
        const part = seat(d, planes, placed, op, p);
        if (!part) continue;
        placed.push(part.rect);
        if (active) {
          if (op.op === 'dormer') dormer(d, op, part);
          else if (op.op === 'roofLight') light(d, op, part);
          else if (op.model && d.services) d.services.push({ id: d.id, op, part, index: i });
          else stack(d, op, part);
        }
        break;
      }
    }
  }
}

const MODEL_CORNERS = 48;
const BOX_CORNERS = 30;

/** Queue identical service boxes at the end of the tile. The prototype occupies
 * local z=[1,2], avoiding model feet. Only replace a long, separate plain range
 * (the renderer specializes at 1536 corners) with one contiguous model draw. */
export function finishServices(name, services, meshes, poseLimit, budget) {
  if (!services.length) return [];
  const prefix = name + '/~services/';
  const last = meshes.reduce((a, m) => a.id > m.id ? a : m);
  const model = services[0].op.model;
  const boxes = services.reduce((n, s) => n + s.op.modelParts.length, 0);
  // Both panels and creased walls end a Building stretch. Plain meshes
  // after either of them can switch to Ground at the specialization limit.
  const walls = last.id.endsWith('/window-grid') || last.id.endsWith('/walls') && last.creases;
  const share = services.length <= poseLimit && boxes * BOX_CORNERS >= 1536 &&
    services.every(s => s.op.model === model) && last.id < prefix && walls &&
    budget.left >= boxes * MODEL_CORNERS;
  const instances = [], batches = new Map();
  for (const { id, op, part, index } of services) {
    const { at, base, height, rect } = part;
    const key = prefix + id.slice(name.length + 1);
    budget.where = 'Service equipment ' + id;
    const z = base(0, 0)[2];
    if (share) {
      spend(budget, op.modelParts.length * MODEL_CORNERS);
      instances.push({ id: key + '/' + op.seed + '/' + index, model, at: at(0, 0, z - height),
        yaw: Math.atan2(rect.uy, rect.ux), scale: op.size, variation: 0 });
      continue;
    }
    for (const { material, center, size } of op.modelParts) {
      const [x, y, h] = center.map((v, i) => v * op.size[i]);
      const [u, d, half] = size.map((v, i) => v * op.size[i] / 2);
      const bottom = z + h - height - half, top = z + h - height + half;
      const k = key + '/' + material;
      if (!batches.has(k)) batches.set(k, surface(k, material));
      const mesh = batches.get(k);
      const points = [[x - u, d - y], [x + u, d - y], [x + u, -d - y], [x - u, -d - y]];
      spend(budget, BOX_CORNERS);
      for (let i = 0; i < 4; ++i) {
        const l = points.at(i - 1), r = points[i];
        quad(mesh, at(...l, bottom), at(...r, bottom), at(...r, top), at(...l, top));
      }
      quad(mesh, ...points.map(p => at(...p, top)));
    }
  }
  meshes.push(...batches.values());
  return instances;
}
