import { exposedSpans } from './frontage.js';
import { emitPanels, fitBays } from './panels.js';
import { closeRecesses, project } from './projections.js';
import { wall } from './roofs.js';
import { OPEN, hollows, quad, reach } from './shape.js';

const EPS = 1e-6;
const contains = (spans, l, r) => spans.find(([a, b]) => a <= l && b >= r);
const byFloor = (band, i) => band.floors.first <= i && (band.floors.last === undefined || i <= band.floors.last);

function sideOf(face, ring, inner, shelter) {
  const { edge } = face;
  const a = ring[edge], end = (edge + 1) % ring.length, b = ring[end];
  const dx = b[0] - a[0], dy = b[1] - a[1], length = Math.hypot(dx, dy), ux = dx / length, uy = dy / length;
  const at = (u, depth, z) => [a[0] + ux * u + uy * depth, a[1] + uy * u - ux * depth, z];
  const over = shelter.over(a, b);
  const crease = (u, z) => [reach(z - shelter.ground), reach(over - z),
    inner[edge] ? reach(u) : OPEN, inner[end] ? reach(length - u) : OPEN];
  return { face, a, b, ux, uy, at, length, crease, holes: [], stacks: new Map(), joints: new Map(), accents: new Map(),
    left: inner[edge], right: inner[end] };
}

function strips(holes, start, end, bottom, top, draw) {
  const cuts = holes.filter(h => h.r > start + EPS && h.l < end - EPS &&
    h.top > bottom + EPS && h.low < Math.max(top(start), top(end)) - EPS);
  if (!cuts.length) return draw(start, end, bottom, top(start), top(end));
  const low = Math.max(bottom, cuts[0].low);
  if (low > bottom + EPS) draw(start, end, bottom, low, low);
  const nodes = [start, end];
  for (const h of cuts) nodes.push(Math.max(start, h.l), Math.min(end, h.r));
  nodes.sort((l, r) => l - r);
  for (let i = 1; i < nodes.length; ++i) {
    const l = nodes[i - 1], r = nodes[i];
    if (r - l < EPS) continue;
    let z = low;
    for (const h of cuts) {
      if (h.r <= l + EPS || h.l >= r - EPS) continue;
      if (h.low > z + EPS) draw(l, r, z, h.low, h.low);
      z = Math.max(z, h.top);
    }
    if (Math.max(top(l), top(r)) > z + EPS) draw(l, r, z, top(l), top(r));
  }
}

function cutWall(mesh, side) {
  const { a, ux, uy, at, holes, crease } = side;
  const u = p => (p[0] - a[0]) * ux + (p[1] - a[1]) * uy;
  const draw = (l, r, z, left, right) => {
    if (r - l < EPS || Math.max(left, right) - z < EPS) return;
    quad(mesh, at(l, 0, z), at(r, 0, z), at(r, 0, right), at(l, 0, left));
    mesh.creases.push(crease(l, z), crease(r, z), crease(r, right), crease(l, left));
  };
  return (a, b, c, e) => {
    const start = u(a), end = u(b);
    const top = x => e[2] + (c[2] - e[2]) * (x - start) / (end - start);
    strips(holes, start, end, a[2], top, draw);
  };
}

function frame(d, side, p) {
  if (d.far || d.reduction >= 8) return;
  const { at } = side;
  const { role, l, r, low, high, depth, surround } = p;
  if (role === 'door') {
    if (d.near) d.panel('jambs', d.trim, at, p.u - 0.033, p.u + 0.033, 0.106, low, high);
    if (d.near && !d.reduction) {
      if (d.high) for (const x of [l - 0.064, r]) d.panel('jambs', d.trim, at, x, x + 0.064, 0.104, low, high);
      d.panel('lintels', d.trim, at, l - 0.075, r + 0.075, 0.11, high, Math.min(high + 0.12, p.ceiling));
      if (d.high) d.quad('lintels', d.trim, at(l - 0.075, 0, high), at(r + 0.075, 0, high),
        at(r + 0.075, 0.11, high), at(l - 0.075, 0.11, high));
    }
    return;
  }
  if (role === 'entrance' || role === 'shop') {
    const bar = role === 'shop' ? 0.043 : 0.054;
    const front = depth + d.openingDepth(p.grid) + 0.039;
    d.panel('mullions', d.trim, at, p.u - bar, p.u + bar, front, low, high);
    const y = low + 0.76 * (high - low);
    if (d.near) d.panel('mullions', d.trim, at, l, r, front - 0.002, y, y + 0.07);
    if (role === 'entrance' && d.near && !d.volume.building.minHeight)
      d.box('steps', d.trim, at, l, r, -0.01, 0.36, d.volume.bottom, low, { back: false, bottom: false });
    if (!d.high && p.cover) return;
  }
  if (!d.near || !surround || d.reduction) return;
  const t = Math.min(surround, (p.width - (r - l)) / 2 - 0.02);
  const y0 = Math.max(p.bottom, low - t), y1 = Math.min(p.ceiling, high + t);
  const front = depth + 0.065;
  if (t < 0.09) {
    if (d.high) d.panel('trim', d.trim, at, l - t, r + t, front, high, y1);
    if (r - l >= 0.4) p.sillTrim = { l: l - t, r: r + t, front, y0, low };
    return;
  }
  d.panel('trim', d.trim, at, l - t, r + t, front, high, y1);
  d.panel('trim', d.trim, at, l - t, r + t, front, y0, low);
  if (d.high || (role !== 'shop' && role !== 'entrance')) {
    d.panel('trim', d.trim, at, l - t, l, front, low, high);
    d.panel('trim', d.trim, at, r, r + t, front, low, high);
  }
}

function sills(d, side, row) {
  for (let i = 0, j; i < row.length; i = j) {
    const p = row[i], trim = p.sillTrim;
    j = i + 1;
    if (!trim) continue;
    const { l, front, y0, low } = trim;
    while (j < row.length && row[j].sillTrim && row[j].sillTrim.y0 === y0 && row[j].low === low &&
        row[j].slot === row[j - 1].slot + 1 && row[j].span === p.span && p.role === 'window' &&
        row[j].role === p.role && p.depth === 0 && row[j].depth === 0) ++j;
    d.panel('trim', d.trim, side.at, l, row[j - 1].sillTrim.r, front, y0, low);
  }
}

function seams(d, side, floor, bays, spans, bottom, ceiling) {
  const mat = d.layout.seamMaterial;
  if (!mat || !d.near || d.reduction >= 1) return;
  const half = 0.036;
  if (floor) for (const [l, r] of spans)
    d.panel('seams', mat, side.at, l, r, 0.065, bottom - half, bottom + half);
  for (let j = 1; j < bays.length; ++j) {
    const x = bays[j].left;
    if (!contains(spans, x - half, x + half)) continue;
    const seam = bays[j - 1].section === bays[j].section ? half : half * 1.4;
    let segments = side.joints.get(x);
    if (!segments) side.joints.set(x, segments = []);
    const last = segments.at(-1);
    if (last && last.top === bottom && last.width === seam) last.top = ceiling;
    else segments.push({ width: seam, low: bottom, top: ceiling });
  }
}

function edgeOperations(d, side, floors, ground) {
  const { face, at, length } = side, eaves = d.volume.profile.eaves;
  for (const op of d.operations) {
    if (op.faces && !op.faces.includes(face.role)) continue;
    if (!['floor', 'edge', 'corner'].includes(op.anchor)) continue;
    const [w, depth, h] = op.size;
    const [x, y, offset] = op.offset;
    const level = op.anchor === 'floor';
    const parapet = op.op === 'parapet', soffit = op.op === 'soffit', column = op.op === 'column';
    if (parapet && d.volume.profile.frame.rise) continue;
    const full = op.op === 'band' || parapet || soffit;
    const role = column ? 'columns' : parapet ? 'parapets' : soffit ? 'soffits' : op.op === 'box' ? 'fixtures' : 'bands';
    const measured = d.volume.building.height !== undefined;
    const start = level ? op.firstFloor : 0;
    for (let i = start; i < (level ? floors.length : 1); i += op.every) {
      let anchor = level ? floors[i] : eaves;
      if (column && !i) anchor = ground;
      if (soffit) anchor = d.volume.building.minHeight ? ground : eaves - h;
      if (parapet && measured) anchor -= h;
      const bottom = anchor + offset;
      let top = measured ? Math.min(eaves, bottom + h) : bottom + h;
      if (soffit && d.volume.building.minHeight)
        for (const cut of side.holes) top = Math.min(top, cut.low);
      if (top <= bottom || (d.volume.building.minHeight && bottom < ground)) continue;
      for (const [a, b] of exposedSpans(face, length, bottom, top)) {
        if (b - a < 0.15) continue;
        const u = op.anchor === 'corner' ? a + w / 2 : (a + b) / 2;
        const half = full ? (b - a) / 2 : w / 2;
        const l = Math.max(a, u - half + x), r = Math.min(b, u + half + x);
        if (l >= r || side.holes.some(c => c.low < top && c.top > bottom && c.l < r && c.r > l)) continue;
        if (!d.admit(op, [face.ring, face.edge, i, a].join('/'))) continue;
        if (op.op === 'band' && (!d.near || (!d.high && level))) d.panel('bands', op.material, at, l, r, depth + y, bottom, top);
        else d.box(role, op.material, at, l, r, y - 0.01, y + depth, bottom, top,
          { back: op.op !== 'band' || y > 0 || bottom >= eaves });
        if (parapet) (d.parapets ??= new Set()).add(face);
      }
    }
  }
}

function gradeAt(side, u) {
  const { grade } = side.face;
  const t = Math.max(0, Math.min(1, u / side.length)) * (grade.length - 1);
  const i = Math.min(grade.length - 2, Math.floor(t));
  return grade[i] + (grade[i + 1] - grade[i]) * (t - i);
}

function opening(bay, width, bottom, ceiling, ground, floor, side, u, volume) {
  const door = bay.role === 'entrance' || bay.role === 'door';
  const w = bay.opening, space = ceiling - bottom;
  const height = Math.min(w.height, space * 0.93);
  const sill = Math.max(0.03, Math.min(w.sill, space - height - 0.04));
  const half = Math.min(w.width / 2, width / 2 - (bay.role === 'recess' ? 0.19 : 0.09));
  let threshold = ground;
  if (door && !floor && !volume.building.minHeight && side.face.grade)
    threshold = Math.max(volume.bottom, gradeAt(side, u - half), gradeAt(side, u), gradeAt(side, u + half));
  const low = door && !floor ? threshold + Math.min(sill, 0.06) : bottom + sill;
  const high = Math.min(ceiling - 0.035, bottom + sill + height + threshold - ground);
  return { ...w, half, low, high, threshold };
}

function arrange(face, length, count) {
  const patterns = new Map(), rows = [];
  for (let i = 0; i < count; ++i) {
    const band = face.bands.find(b => byFloor(b, i));
    if (!band) { rows.push({ bays: [] }); continue; }
    if (!patterns.has(band)) {
      let bays = fitBays(band, length, count);
      const below = rows[0]?.bays;
      if (below?.length && band.repeat === 'fit' && band.pattern.length === 1 &&
          below.every(b => b.width >= 0.82 * band.nominalBay && b.width <= 1.18 * band.nominalBay))
        bays = below.map(b => ({ ...b, bay: band.pattern[0] }));
      patterns.set(band, bays);
    }
    rows.push({ band, bays: patterns.get(band) });
  }
  return rows;
}

function entranceShift(bays, spans) {
  let shift = Infinity;
  for (const { bay, width, u } of bays) {
    if (!bay.opening || (bay.role !== 'entrance' && bay.role !== 'door')) continue;
    const half = Math.min(bay.opening.width / 2, width / 2 - 0.09) + bay.opening.surround;
    if (contains(spans, u - half, u + half)) return 0;
    for (const [a, b] of spans) {
      if (b - a < 2 * (half + EPS)) continue;
      const clearance = Math.min((b - a) / 2, Math.max(half + EPS, width / 2));
      const move = Math.max(a + clearance, Math.min(u, b - clearance)) - u;
      if (Math.abs(move) < Math.abs(shift)) shift = move;
    }
  }
  return Number.isFinite(shift) ? shift : 0;
}

function decorate(d, side, floors, ground, anchorsOnly = false) {
  const { face, at, length } = side;
  const { plinth, maxRows, wallMaterial } = d.layout;
  const openings = [], colours = [];
  const count = Math.min(floors.length, maxRows);
  const patterns = arrange(face, length, count);
  if ((d.near || !d.far && plinth > 0.6) && d.reduction < 7 && floors[0] > ground) for (const [l, r] of exposedSpans(face, length, ground, floors[0]))
    d.panel('plinth', d.layout.seamMaterial ?? d.trim, at, l, r, 0.019 * d.layerScale, ground, floors[0]);
  for (let i = 0; i < (anchorsOnly ? Math.min(count, 1) : count); ++i) {
    const bottom = floors[i], row = [];
    const { band, bays } = patterns[i];
    openings.push(row);
    if (!band || bottom < ground - EPS) continue;
    const ceiling = Math.min(floors[i + 1] ?? d.volume.profile.eaves, bottom + (band.height ?? Infinity));
    if (ceiling <= bottom + 0.2) continue;
    const spans = exposedSpans(face, length, bottom, ceiling);
    if (!i && (face.obstructions.length || face.coveredIntervals.length)) {
      const shift = entranceShift(bays, spans);
      if (shift) for (const row of new Set(patterns.map(p => p.bays))) {
        for (const b of row) { b.u += shift; b.left += shift; b.right += shift; }
      }
    }
    if (!anchorsOnly && band.material) for (const [a, b] of spans)
      colours.push([a, b, bottom, ceiling, band.material]);
    if (!anchorsOnly) seams(d, side, i, bays, spans, bottom, ceiling);
    for (const [slot, fitted] of bays.entries()) {
      const { bay, width, u, left, right } = fitted;
      const role = bay.role;
      if (anchorsOnly && role !== 'entrance') continue;
      const wall = bay.wallRole ?? band.material ?? wallMaterial;
      if (bay.wallRole && contains(spans, left, right)) {
        const key = JSON.stringify([left, right, wall]);
        let run = side.accents.get(key);
        if (!run) side.accents.set(key, run = []);
        const last = run.at(-1);
        if (last && last.high === bottom) last.high = ceiling;
        else run.push({ left, right, low: bottom, high: ceiling, wall });
      }
      if (!bay.opening || role === 'blank') continue;
      const window = opening(bay, width, bottom, ceiling, ground, i, side, u, d.volume);
      const { low, high, half } = window;
      const l = u - half, r = u + half;
      if (half < 0.08 || high - low < 0.14) continue;
      const span = contains(spans, l - window.surround, r + window.surround);
      if (!span) continue;
      if (i === count - 1 || role === 'entrance' || role === 'stair')
        d.anchors.push({ role, edge: face.edge, ring: face.ring, at: at(u, 0, ceiling), ux: side.ux, uy: side.uy });
      if (anchorsOnly) continue;
      const p = { ...window, role, u, l, r, width, wall, slot, span, floor: i, depth: 0, bottom, ceiling };
      for (const op of d.operations) {
        if (op.key === bay.attachment ||
            (op.anchor === 'section' && op.op !== 'column' && slot % band.pattern.length === 0)) project(d, side, p, op);
      }
      if (p.cover) for (const op of d.operations) if (op.anchor === 'section' && op.op === 'column') project(d, side, p, op);
      frame(d, side, p);
      row.push(p);
    }
    if (d.near && !d.reduction) sills(d, side, row);
  }
  if (anchorsOnly) return;
  closeRecesses(d, side);
  side.holes.sort((a, b) => a.low - b.low);
  const paint = (role, depth, left, right, low, high, wall) => strips(side.holes, left, right, low, () => high,
    (l, r, z, top) => d.panel(role, wall, at, l, r, depth * d.layerScale, z, top));
  for (const colour of colours) paint('bands', 0.015, ...colour);
  for (const [x, segments] of side.joints) for (const { width, low, top } of segments)
    d.panel('seams', d.layout.seamMaterial, at, x - width, x + width, 0.072, low, top);
  for (const run of side.accents.values()) for (const { wall, left, right, low, high } of run)
    paint('accents', 0.024, left, right, low, high, wall);
  if (!d.far) edgeOperations(d, side, floors, ground);
  emitPanels(d, side, openings);
}

// A deck follows the outside of the wall. Adjacent runs share the same
// mitre at a bend, including on the inside of a corner.
function galleries(d, floors, { side, depth, slab, rail }) {
  const { rings } = d.volume;
  const runs = rings.map(() => new Map());
  for (const f of d.layout.faces) {
    if (f.role !== side || f.coveredIntervals.length || f.obstructions.length) continue;
    const ring = rings[f.ring], [x, y] = ring[f.edge], [u, v] = ring[(f.edge + 1) % ring.length];
    const length = Math.hypot(u - x, v - y);
    runs[f.ring].set(f.edge, [(v - y) / length, (x - u) / length]);
  }
  for (const [k, edges] of runs.entries()) for (const [i, normal] of edges) {
    const ring = rings[k], j = (i + 1) % ring.length;
    const previous = edges.get((i + ring.length - 1) % ring.length), next = edges.get(j);
    const corner = ([x, y], [a, b], [c, e]) => {
      const step = 1 / Math.max(0.55, 1 + a * c + b * e);
      return r => [x + r * step * (a + c), y + r * step * (b + e)];
    };
    const left = corner(ring[i], previous ?? normal, normal), right = corner(ring[j], normal, next ?? normal);
    const a = left(depth), b = right(depth), back = Math.max(depth * 0.8, depth - 0.1);
    const n = Math.min(128, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 2.4));
    for (const z of floors.slice(1)) {
      const panel = (mat, l, r, low, high) =>
        d.quad('galleries', mat, [...l, low], [...r, low], [...r, high], [...l, high]);
      d.quad('galleries', slab, [...a, z], [...b, z], [...ring[j], z], [...ring[i], z]);
      panel(slab, a, b, z - 0.16, z + 0.76);
      panel(rail, a, b, z + 1, z + 1.07);
      if (!previous) panel(slab, ring[i], a, z - 0.16, z + 1.07);
      if (!next) panel(slab, b, ring[j], z - 0.16, z + 1.07);
      if (!d.near) continue;
      const low = z - 0.16;
      d.quad('galleries', slab, [...ring[i], low], [...ring[j], low], [...b, low], [...a, low]);
      panel(slab, right(back), left(back), z, z + 0.76);
      const top = z + 0.76;
      d.quad('galleries', slab, [...a, top], [...b, top], [...right(back), top], [...left(back), top]);
      const at = t => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
      for (let p = 0; p < n; p++) panel(rail, at(p / n), at((p + 0.035) / n), z + 0.76, z + 1);
    }
  }
}

export function plannedWalls(drawing, mesh, wallBottom, ground, shell) {
  const { rings, profile, building } = drawing.volume;
  const { faces, plinth, storeyHeights } = drawing.layout;
  const corners = rings.map(hollows), floors = [];
  const cores = drawing.operations.some(op => op.op === 'roofBox' && !op.model);
  let height = drawing.volume.base + (building.minHeight ?? 0) + plinth;
  for (const h of storeyHeights) { floors.push(height); height += h; }
  if (building.gallery && !drawing.far && drawing.reduction < 6) galleries(drawing, floors, building.gallery);
  for (const face of faces) {
    const side = sideOf(face, rings[face.ring], corners[face.ring], shell);
    if (face.role !== 'party' && building.windows !== false) {
      const visible = drawing.reduction < 10 && (drawing.reduction < 8 || face.role === 'street' || face.role === 'rear');
      if (visible || cores) decorate(drawing, side, floors, ground, !visible);
    }
    wall(mesh, side.a, side.b, wallBottom, profile, {
      ...shell, left: side.left, right: side.right, cut: side.holes.length ? cutWall(mesh, side) : undefined,
    });
  }
}
