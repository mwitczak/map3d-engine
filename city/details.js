import { ROAD_LIFT } from './raised.js';
import { subtract, sweep } from './cut.js';
import { at, bounds } from './plan.js';
import clip from './polygons.js';
import { quad, surface } from './shape.js';

function addBox(mesh, grid, cx, cy, z0, length, width, height, dx, dy) {
  const norm = Math.hypot(dx, dy) || 1;
  const ux = dx / norm, uy = dy / norm;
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

function addBeam(mesh, grid, a, b, width, thick) {
  const dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2];
  const len = Math.hypot(dx, dy);
  if (len < 1e-4) return;
  const nx = (-dy / len) * (width / 2), ny = (dx / len) * (width / 2);
  const hz = thick / 2;
  const c = (pt, sx, sz) => [pt[0] + nx * sx, pt[1] + ny * sx, pt[2] + sz];
  grid.reserve(24);
  quad(mesh, c(a, -1, hz), c(b, -1, hz), c(b, 1, hz), c(a, 1, hz));
  quad(mesh, c(a, 1, -hz), c(b, 1, -hz), c(b, -1, -hz), c(a, -1, -hz));
  quad(mesh, c(a, -1, -hz), c(b, -1, -hz), c(b, -1, hz), c(a, -1, hz));
  quad(mesh, c(b, 1, -hz), c(a, 1, -hz), c(a, 1, hz), c(b, 1, hz));
}

function ensureMesh(meshes, name, key, material) {
  let mesh = meshes.get(key);
  if (!mesh) meshes.set(key, (mesh = surface(`${name}/${key}`, material)));
  return mesh;
}

/** 3D handrails and posts along `steps` paths whose midpoint lies in this tile. */
export function addStepHandrails(meshes, strips, grid, style, name) {
  const material = style.handrail ?? style.kerb;
  const steps = strips.filter(s => s.path === 'steps' && s.handrail !== false);
  if (!steps.length) return;
  const { left, top, right, bottom } = grid;
  const mesh = ensureMesh(meshes, name, 'handrail', material);
  const railHeight = 0.9;
  for (const s of steps) {
    const [mx, my] = at(s, s.length / 2, 0);
    if (mx < left || mx >= right || my < top || my >= bottom) continue;
    const dx = s.ux, dy = -s.uy;
    const sides = [];
    if (s.handrail !== 'right') sides.push(-s.left - 0.08);
    if (s.handrail !== 'left') sides.push(s.right + 0.08);
    for (const off of sides) {
      const [ax, ay] = at(s, 0, off);
      const [bx, by] = at(s, s.length, off);
      const za = grid.height(ax, -ay) + 0.02;
      const zb = grid.height(bx, -by) + 0.02;
      addBeam(mesh, grid, [ax, -ay, za + railHeight], [bx, -by, zb + railHeight], 0.09, 0.08);
      const posts = Math.max(1, Math.round(s.length / 3));
      for (let i = 0; i <= posts; i++) {
        const t = i / posts;
        const px = ax + (bx - ax) * t;
        const py = -(ay + (by - ay) * t);
        const pz = za + (zb - za) * t;
        addBox(mesh, grid, px, py, pz, 0.08, 0.08, railHeight + 0.04, dx, dy);
      }
    }
  }
}

/** Shrink a closed Y-south ring radially around its centroid by `inset` metres. */
function insetRing(ring, inset) {
  const open = ring.slice(0, -1);
  const cx = open.reduce((s, p) => s + p[0], 0) / open.length;
  const cy = open.reduce((s, p) => s + p[1], 0) / open.length;
  const shrunk = open.map(([x, y]) => {
    const dx = x - cx, dy = y - cy, d = Math.hypot(dx, dy) || 1;
    const scale = Math.max(0.25, (d - inset) / d);
    return [cx + dx * scale, cy + dy * scale];
  });
  shrunk.push(shrunk[0]);
  return shrunk;
}

/** Raised central islands and optional mountable aprons for roundabouts. */
export function addRoundabouts(meshes, roundabouts = [], grid, style, name) {
  if (!roundabouts.length) return;
  const { left, top: minY, right, bottom: maxY } = grid;
  const box = grid.box();
  const top = ROAD_LIFT + style.kerbHeight;
  const kerbMat = style.kerb;
  const islandMat = style.island ?? style.sidewalk;
  const apronMat = style.apron ?? style.sidewalk;
  for (const rb of roundabouts) {
    const ring = grid.contour(rb.island.map(([x, y]) => [x, -y]));
    if (ring.length < 3) continue;
    ring.push(ring[0]);
    const b = bounds(ring);
    if (b.right <= left || b.left >= right || b.bottom <= minY || b.top >= maxY) continue;
    const clipped = sweep(clip.intersection, [[ring]], [box]);
    if (!clipped.length) continue;
    grid.walls(ensureMesh(meshes, name, 'roundabout-kerb', kerbMat), clipped, 0, top);
    if (rb.fill === false) {
      const inner = grid.contour(insetRing(ring, 0.35));
      const rim = subtract(clipped, [[inner]]);
      if (rim.length) grid.fill(ensureMesh(meshes, name, 'roundabout-kerb', kerbMat), rim, top);
      continue;
    }
    const apron = rb.apron ?? 0;
    if (apron > 0) {
      const inner = grid.contour(insetRing(ring, apron));
      const innerClip = sweep(clip.intersection, [[inner]], [box]);
      const apronPolys = subtract(clipped, [[inner]]);
      if (apronPolys.length) grid.fill(ensureMesh(meshes, name, 'roundabout-apron', apronMat), apronPolys, top);
      if (innerClip.length) grid.fill(ensureMesh(meshes, name, 'roundabout-island', islandMat), innerClip, top);
    } else {
      grid.fill(ensureMesh(meshes, name, 'roundabout-island', islandMat), clipped, top);
    }
  }
}

/** Concrete headwalls, piers, dark mouth recess and stepped wing walls for road tunnel portals. */
export function addTunnelPortals(meshes, tunnels = [], grid, style, name) {
  if (!tunnels.length) return;
  const { left, top, right, bottom } = grid;
  const portalMat = style.portal ?? style.kerb;
  const mouthMat = style.tunnel ?? style.road;
  const wallMesh = ensureMesh(meshes, name, 'tunnel-portal', portalMat);
  const mouthMesh = ensureMesh(meshes, name, 'tunnel-mouth', mouthMat);
  for (const tunnel of tunnels) {
    const [px, py] = tunnel.at;
    if (px < left || px >= right || -py < top || -py >= bottom) continue;
    const [rx, ry] = tunnel.direction;
    const len = Math.hypot(rx, ry) || 1;
    const dx = rx / len, dy = ry / len;
    const nx = -dy, ny = dx;
    const w = tunnel.width;
    const h = tunnel.height ?? 4.6;
    const z = grid.height(px, -py) + ROAD_LIFT;
    const depth = 2.4;
    const pierHalf = w * 0.5 + 0.55;
    const hx = px + dx * (depth * 0.5), hy = py + dy * (depth * 0.5);

    addBox(mouthMesh, grid, px + dx * 0.25, py + dy * 0.25, z - 0.5, 0.5, w + 0.4, h - 0.6, dx, dy);
    addBox(mouthMesh, grid, hx, hy, z - 0.05, depth, w, 0.1, dx, dy);
    for (const side of [-1, 1]) {
      const sx = nx * pierHalf * side, sy = ny * pierHalf * side;
      addBox(wallMesh, grid, hx + sx, hy + sy, z - 0.5, depth + 0.3, 1.05, h, dx, dy);
      for (const [off, wingLen, frac] of [[3.15, 1.45, 0.72], [4.5, 1.35, 0.46], [5.75, 1.25, 0.24]]) {
        const wx = px + dx * off + nx * (pierHalf + 0.1) * side;
        const wy = py + dy * off + ny * (pierHalf + 0.1) * side;
        addBox(wallMesh, grid, wx, wy, z - 0.5, wingLen, 0.72, h * frac, dx, dy);
      }
    }
    const lintelSpan = w + 2.3;
    addBox(wallMesh, grid, hx, hy, z + h - 1.15, depth + 0.4, lintelSpan, 1.15, dx, dy);
    addBox(wallMesh, grid, hx, hy, z + h, depth + 0.75, lintelSpan + 0.45, 0.32, dx, dy);
  }
}
