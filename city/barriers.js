import { ROAD_LIFT } from './raised.js';
import { quad, surface } from './shape.js';

function ensureMesh(meshes, name, key, material) {
  let mesh = meshes.get(key);
  if (!mesh) meshes.set(key, (mesh = surface(`${name}/${key}`, material)));
  return mesh;
}

export function inTile(grid, x, y) {
  const sy = -y;
  return x >= grid.left && x < grid.right && sy >= grid.top && sy < grid.bottom;
}

function addBox(mesh, grid, cx, cy, z0, length, width, height, ux, uy) {
  const nx = -uy, ny = ux;
  const hl = length / 2, hw = width / 2;
  const p = (sx, sy, sz) => [cx + ux * sx + nx * sy, cy + uy * sx + ny * sy, z0 + sz];
  grid.reserve(36);
  quad(mesh, p(-hl, -hw, height), p(hl, -hw, height), p(hl, hw, height), p(-hl, hw, height));
  quad(mesh, p(-hl, -hw, 0), p(-hl, hw, 0), p(hl, hw, 0), p(hl, -hw, 0));
  quad(mesh, p(-hl, -hw, 0), p(hl, -hw, 0), p(hl, -hw, height), p(-hl, -hw, height));
  quad(mesh, p(hl, hw, 0), p(-hl, hw, 0), p(-hl, hw, height), p(hl, hw, height));
  quad(mesh, p(hl, -hw, 0), p(hl, hw, 0), p(hl, hw, height), p(hl, -hw, height));
  quad(mesh, p(-hl, hw, 0), p(-hl, -hw, 0), p(-hl, -hw, height), p(-hl, hw, height));
}

function addSlopedPrism(mesh, grid, ax, ay, z0a, z1a, bx, by, z0b, z1b, width, capStart, capEnd) {
  const dx = bx - ax, dy = by - ay;
  const len = Math.hypot(dx, dy);
  if (len < 1e-4) return;
  const nx = (-dy / len) * (width / 2), ny = (dx / len) * (width / 2);
  const pt = (x, y, sx, z) => [x + nx * sx, y + ny * sx, z];
  grid.reserve(24 + (capStart ? 6 : 0) + (capEnd ? 6 : 0));
  quad(mesh, pt(ax, ay, -1, z1a), pt(bx, by, -1, z1b), pt(bx, by, 1, z1b), pt(ax, ay, 1, z1a));
  quad(mesh, pt(ax, ay, 1, z0a), pt(bx, by, 1, z0b), pt(bx, by, -1, z0b), pt(ax, ay, -1, z0a));
  quad(mesh, pt(ax, ay, -1, z0a), pt(bx, by, -1, z0b), pt(bx, by, -1, z1b), pt(ax, ay, -1, z1a));
  quad(mesh, pt(bx, by, 1, z0b), pt(ax, ay, 1, z0a), pt(ax, ay, 1, z1a), pt(bx, by, 1, z1b));
  if (capStart) quad(mesh, pt(ax, ay, 1, z0a), pt(ax, ay, -1, z0a), pt(ax, ay, -1, z1a), pt(ax, ay, 1, z1a));
  if (capEnd) quad(mesh, pt(bx, by, -1, z0b), pt(bx, by, 1, z0b), pt(bx, by, 1, z1b), pt(bx, by, -1, z1b));
}

function subdivideLine(raw, maxStep = 5) {
  const clean = [];
  for (const p of raw) {
    if (!clean.length || Math.hypot(p[0] - clean.at(-1)[0], p[1] - clean.at(-1)[1]) >= 0.05) {
      clean.push(p);
    }
  }
  if (clean.length < 2) return [];
  const closed = Math.hypot(clean[0][0] - clean.at(-1)[0], clean[0][1] - clean.at(-1)[1]) < 0.05;
  const out = [clean[0]];
  for (let i = 1; i < clean.length; i++) {
    const a = clean[i - 1], b = clean[i];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const n = Math.max(1, Math.ceil(len / maxStep));
    for (let k = 1; k <= n; k++) {
      const t = k / n;
      out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
    }
  }
  return { pts: out, closed };
}

function addPostRails(mesh, postMesh, grid, ax, ay, za, bx, by, zb, step, postSize, height, railFracs, railWidth, railThick) {
  const dx = bx - ax, dy = by - ay;
  const len = Math.hypot(dx, dy);
  if (len < 0.15) return;
  const ux = dx / len, uy = dy / len;
  const count = Math.max(1, Math.round(len / step));
  for (let i = 0; i <= count; i++) {
    const t = i / count;
    const px = ax + dx * t, py = ay + dy * t;
    const pz = za + (zb - za) * t;
    if (!inTile(grid, px, py)) continue;
    addBox(postMesh, grid, px, py, pz - 0.15, postSize, postSize, height + 0.15, ux, uy);
  }
  if (!inTile(grid, (ax + bx) / 2, (ay + by) / 2)) return;
  for (const frac of railFracs) {
    const ra = za + height * frac, rb = zb + height * frac;
    addSlopedPrism(mesh, grid, ax, ay, ra - railThick / 2, ra + railThick / 2, bx, by, rb - railThick / 2, rb + railThick / 2, railWidth, true, true);
  }
}

/** Draped 3D barriers (fences, hedges, masonry walls, guard rails) cut by segment ownership to this tile. */
export function addBarriers(meshes, barriers = [], grid, style, name) {
  for (const item of barriers) {
    const { pts, closed } = subdivideLine(item.line, 5);
    if (!pts || pts.length < 2) continue;
    const kind = item.kind;
    if (kind === 'fence') {
      if (!style.fence) continue;
      const railMesh = ensureMesh(meshes, name, 'fence', style.fence);
      const postMesh = ensureMesh(meshes, name, 'fence-post', style.fencePost ?? style.fence);
      const h = item.height ?? 1.25;
      for (let i = 1; i < pts.length; i++) {
        const [ax, ay] = pts[i - 1], [bx, by] = pts[i];
        const za = grid.height(ax, -ay), zb = grid.height(bx, -by);
        addPostRails(railMesh, postMesh, grid, ax, ay, za, bx, by, zb, 2.4, 0.11, h, [0.45, 0.86], 0.08, 0.09);
      }
      continue;
    }
    if (kind === 'guard_rail') {
      if (!style.guardRail) continue;
      const railMesh = ensureMesh(meshes, name, 'guardrail', style.guardRail);
      const postMesh = ensureMesh(meshes, name, 'guardrail-post', style.guardRailPost ?? style.guardRail);
      const h = item.height ?? 0.78;
      for (let i = 1; i < pts.length; i++) {
        const [ax, ay] = pts[i - 1], [bx, by] = pts[i];
        const za = grid.height(ax, -ay), zb = grid.height(bx, -by);
        addPostRails(railMesh, postMesh, grid, ax, ay, za, bx, by, zb, 2.6, 0.14, h, [0.68], 0.15, 0.26);
      }
      continue;
    }
    if (kind === 'hedge') {
      if (!style.hedge) continue;
      const baseMesh = ensureMesh(meshes, name, 'hedge', style.hedge);
      const topMesh = ensureMesh(meshes, name, 'hedge-top', style.hedgeTop ?? style.hedge);
      const w = item.width ?? 0.9;
      const h = item.height ?? 1.45;
      const splitH = h * 0.58;
      for (let i = 1; i < pts.length; i++) {
        const [ax, ay] = pts[i - 1], [bx, by] = pts[i];
        if (!inTile(grid, (ax + bx) / 2, (ay + by) / 2)) continue;
        const za = grid.height(ax, -ay), zb = grid.height(bx, -by);
        const capA = !closed && i === 1, capB = !closed && i === pts.length - 1;
        addSlopedPrism(baseMesh, grid, ax, ay, za - 0.15, za + splitH, bx, by, zb - 0.15, zb + splitH, w, capA, capB);
        addSlopedPrism(topMesh, grid, ax, ay, za + splitH, za + h, bx, by, zb + splitH, zb + h, w * 0.76, true, true);
      }
      continue;
    }
    const wallKey = kind === 'city_wall' ? 'cityWall' : kind === 'retaining_wall' ? 'retainingWall' : 'wall';
    const wallMat = style[wallKey] ?? style.wall;
    if (!wallMat) continue;
    const meshKey = kind === 'city_wall' ? 'city-wall' : kind === 'retaining_wall' ? 'retaining-wall' : 'wall';
    const wallMesh = ensureMesh(meshes, name, meshKey, wallMat);
    const capMesh = ensureMesh(meshes, name, `${meshKey}-cap`, style.wallCap ?? wallMat);
    const w = item.width ?? (kind === 'city_wall' ? 0.65 : kind === 'retaining_wall' ? 0.52 : 0.36);
    const h = item.height ?? (kind === 'city_wall' ? 2.8 : kind === 'retaining_wall' ? 1.85 : 1.55);
    for (let i = 1; i < pts.length; i++) {
      const [ax, ay] = pts[i - 1], [bx, by] = pts[i];
      if (!inTile(grid, (ax + bx) / 2, (ay + by) / 2)) continue;
      const za = grid.height(ax, -ay), zb = grid.height(bx, -by);
      const capA = !closed && i === 1, capB = !closed && i === pts.length - 1;
      addSlopedPrism(wallMesh, grid, ax, ay, za - 0.25, za + h, bx, by, zb - 0.25, zb + h, w, capA, capB);
      addSlopedPrism(capMesh, grid, ax, ay, za + h, za + h + 0.14, bx, by, zb + h, zb + h + 0.14, w + 0.12, true, true);
    }
  }
}

export function ringBox(ring) {
  let bestLen = 0, bestAngle = 0;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i], b = ring[(i + 1) % ring.length];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (len > bestLen) { bestLen = len; bestAngle = Math.atan2(b[1] - a[1], b[0] - a[0]); }
  }
  const c = Math.cos(bestAngle), s = Math.sin(bestAngle);
  let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
  for (const [x, y] of ring) {
    const u = x * c + y * s, v = y * c - x * s;
    if (u < u0) u0 = u; if (u > u1) u1 = u;
    if (v < v0) v0 = v; if (v > v1) v1 = v;
  }
  const uc = (u0 + u1) / 2, vc = (v0 + v1) / 2;
  return { cx: uc * c - vc * s, cy: uc * s + vc * c, ux: c, uy: s, w: u1 - u0, d: v1 - v0 };
}

/** Raised stone planter rims and soil beds for mapped planters in this tile. */
export function addPlanters(meshes, planters = [], grid, style, name) {
  const placed = [];
  if (!style.planterRim && !style.planterSoil) return placed;
  const rimMesh = style.planterRim ? ensureMesh(meshes, name, 'planter-rim', style.planterRim) : null;
  const soilMesh = style.planterSoil ? ensureMesh(meshes, name, 'planter-soil', style.planterSoil) : null;
  for (let i = 0; i < planters.length; i++) {
    const p = planters[i];
    const box = ringBox(p.outer);
    if (!inTile(grid, box.cx, box.cy)) continue;
    const w = Math.max(0.55, Math.min(16, box.w));
    const d = Math.max(0.55, Math.min(16, box.d));
    const h = p.height ?? 0.45;
    const rim = Math.min(p.rim ?? 0.16, w / 5, d / 5);
    const zs = p.outer.map(([x, y]) => grid.height(x, -y));
    const minZ = Math.min(grid.height(box.cx, -box.cy), ...zs);
    const maxZ = Math.max(grid.height(box.cx, -box.cy), ...zs);
    const foot = minZ - 0.25;
    const totalH = maxZ + h - foot;
    const px = -box.uy, py = box.ux;
    if (rimMesh) {
      for (const s of [-1, 1]) {
        const offN = s * (d / 2 - rim / 2);
        addBox(rimMesh, grid, box.cx + px * offN, box.cy + py * offN, foot, w, rim, totalH, box.ux, box.uy);
        const offU = s * (w / 2 - rim / 2);
        addBox(rimMesh, grid, box.cx + box.ux * offU, box.cy + box.uy * offU, foot, rim, Math.max(0.05, d - 2 * rim), totalH, box.ux, box.uy);
      }
    }
    if (soilMesh) {
      const soilZ = maxZ + h - 0.08;
      addBox(soilMesh, grid, box.cx, box.cy, foot, Math.max(0.1, w - 2 * rim), Math.max(0.1, d - 2 * rim), soilZ - foot, box.ux, box.uy);
    }
    placed.push({ item: p, index: i, cx: box.cx, cy: box.cy, zTop: maxZ + h - 0.08, span: Math.min(w, d) - 2 * rim });
  }
  return placed;
}

/** Raised paving platforms with tactile edges at public transit stops in this tile. */
export function addPlatforms(meshes, stops = [], grid, style, name, yawFor) {
  if (!style.platform) return;
  const platMesh = ensureMesh(meshes, name, 'platform', style.platform);
  const edgeMesh = style.platformEdge ? ensureMesh(meshes, name, 'platform-edge', style.platformEdge) : null;
  for (const stop of stops) {
    if (stop.platform === false || (stop.shelter === false && stop.platform !== true)) continue;
    const [x, y] = stop.at;
    if (!inTile(grid, x, y)) continue;
    const yaw = yawFor(stop);
    const ux = Math.cos(yaw), uy = Math.sin(yaw);
    const px = -uy, py = ux;
    const len = stop.length ?? 11.5;
    const w = 2.2;
    const topH = ROAD_LIFT + 0.14;
    const base = grid.height(x, -y);
    const foot = base - 0.15;
    addBox(platMesh, grid, x, y, foot, len, w, topH + 0.15, ux, uy);
    if (edgeMesh) {
      const edgeOff = -(w * 0.5 - 0.16);
      addBox(edgeMesh, grid, x + px * edgeOff, y + py * edgeOff, base + topH, Math.max(0.5, len - 0.3), 0.24, 0.03, ux, uy);
    }
  }
}
