import { earcut } from './earcut.js';
import { OPENING_OFFSET, buried, coveringWalls } from './frontage.js';
import { hash, quad, spend, surface } from './shape.js';

function orientedBox(mesh, cx, cy, z0, w, d, h, ux, uy, budget) {
  spend(budget, 36);
  const wx = ux * (w * 0.5), wy = uy * (w * 0.5);
  const nx = uy * (d * 0.5), ny = -ux * (d * 0.5);
  const bl = [cx - wx - nx, cy - wy - ny];
  const br = [cx + wx - nx, cy + wy - ny];
  const fr = [cx + wx + nx, cy + wy + ny];
  const fl = [cx - wx + nx, cy - wy + ny];
  const z1 = z0 + h;
  quad(mesh, [...fl, z0], [...fr, z0], [...fr, z1], [...fl, z1]);
  quad(mesh, [...br, z0], [...bl, z0], [...bl, z1], [...br, z1]);
  quad(mesh, [...fr, z0], [...br, z0], [...br, z1], [...fr, z1]);
  quad(mesh, [...bl, z0], [...fl, z0], [...fl, z1], [...bl, z1]);
  quad(mesh, [...fl, z1], [...fr, z1], [...br, z1], [...bl, z1]);
  quad(mesh, [...bl, z0], [...br, z0], [...fr, z0], [...fl, z0]);
}

export function wallBox(mesh, at, l, r, d0, d1, lo, hi, budget, { back = true, top = true, bottom = true } = {}) {
  spend(budget, 6 * (3 + back + top + bottom));
  quad(mesh, at(l, d1, lo), at(r, d1, lo), at(r, d1, hi), at(l, d1, hi));
  if (back) quad(mesh, at(r, d0, lo), at(l, d0, lo), at(l, d0, hi), at(r, d0, hi));
  quad(mesh, at(r, d1, lo), at(r, d0, lo), at(r, d0, hi), at(r, d1, hi));
  quad(mesh, at(l, d0, lo), at(l, d1, lo), at(l, d1, hi), at(l, d0, hi));
  if (top) quad(mesh, at(l, d1, hi), at(r, d1, hi), at(r, d0, hi), at(l, d0, hi));
  if (bottom) quad(mesh, at(l, d0, lo), at(r, d0, lo), at(r, d1, lo), at(l, d1, lo));
}

export function pointInRing(x, y, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

export function boxInsideBuilding(cx, cy, halfW, halfD, ux, uy, outer, holes = []) {
  const inside = (x, y) => pointInRing(x, y, outer) && holes.every(h => !pointInRing(x, y, h));
  if (!inside(cx, cy)) return false;
  for (const sx of [-1, 1]) {
    for (const sy of [-1, 1]) {
      const px = cx + ux * (sx * halfW) + uy * (sy * halfD);
      const py = cy + uy * (sx * halfW) - ux * (sy * halfD);
      if (!inside(px, py)) return false;
    }
  }
  return true;
}

/** Segment vs. closed rectangle in the support frame. Captures short concavities and
 * entire courtyards even where the centre and all four support corners are solid. */
export function touchesSupport(a, b, rect) {
  const { x, y, ux, uy, w, d } = rect;
  const ax = a[0] - x, ay = a[1] - y, dx = b[0] - a[0], dy = b[1] - a[1];
  let low = 0, high = 1;
  const slab = (start, delta, half) => {
    if (Math.abs(delta) < 1e-10) return Math.abs(start) <= half;
    const u = (-half - start) / delta, v = (half - start) / delta;
    low = Math.max(low, Math.min(u, v));
    high = Math.min(high, Math.max(u, v));
    return low <= high;
  };
  return slab(ax * ux + ay * uy, dx * ux + dy * uy, w / 2) &&
    slab(ay * ux - ax * uy, dy * ux - dx * uy, d / 2);
}

/** Is the *whole* rectangle inside the solid, or wholly outside it? */
export function supported(rect, rings, inside = true) {
  const solid = pointInRing(rect.x, rect.y, rings[0]) && !rings.slice(1).some(r => pointInRing(rect.x, rect.y, r));
  if (solid !== inside) return false;
  return !rings.some(ring => ring.some((p, i) => touchesSupport(p, ring.at(i - 1), rect)));
}

function facadeMat(style, key, fallback) {
  if (key !== undefined && Object.hasOwn(style.facades, key)) return style.facades[key];
  return fallback;
}

/** True when at least 4 of 5 samples along the wall sit buried inside neighbouring buildings. */
export function isBlindWall(a, b, base, top, context) {
  if (!context?.buildings?.length || top - base < 0.8) return false;
  const dx = b[0] - a[0], dy = b[1] - a[1], len = Math.hypot(dx, dy);
  if (len < 0.4) return false;
  const nx = dy / len, ny = -dx / len;
  const lo = base + 0.5, hi = top - 0.5;
  if (hi <= lo) return false;
  let covered = 0;
  for (const t of [0.15, 0.32, 0.5, 0.68, 0.85]) {
    const mx = a[0] + dx * t + nx * 0.25, my = a[1] + dy * t + ny * 0.25;
    const p = [mx - (dx / len) * 0.15, my - (dy / len) * 0.15];
    const q = [mx + (dx / len) * 0.15, my + (dy / len) * 0.15];
    const walls = coveringWalls(context.buildings, p, q);
    if (walls.length && buried(walls, lo, hi)) covered++;
  }
  return covered >= 4;
}

/** 3D projecting crown cornice, inter-floor string courses, and optional flat-roof parapet. */
export function addCorniceAndBelts(meshes, at, length, height, floors, storey, opts, roofFlat, budget) {
  const cfg = opts === true ? {} : opts;
  const depth = cfg.depth ?? 0.28;
  const cHeight = Math.min(cfg.height ?? 0.22, height * 0.35);
  wallBox(meshes.cornice, at, -0.02, length + 0.02, -0.02, depth, height - cHeight, height + 0.02, budget);
  if (cfg.belts && floors >= 2) {
    const beltD = Math.min(depth * 0.58, 0.18);
    for (let k = 1; k < floors; k++) {
      const z = k * storey;
      if (z + 0.1 >= height - cHeight) continue;
      wallBox(meshes.cornice, at, -0.01, length + 0.01, -0.02, beltD, z - 0.08, z + 0.08, budget);
    }
  }
  if (roofFlat && cfg.parapet > 0) {
    const pH = cfg.parapet;
    const pT = Math.min(depth + 0.04, 0.34);
    wallBox(meshes.cornice, at, -0.02, length + 0.02, -pT * 0.5, pT * 0.5, height + 0.02, height + pH, budget);
    wallBox(meshes.cornice, at, -0.04, length + 0.04, -pT * 0.6, pT * 0.6 + 0.04, height + pH, height + pH + 0.08, budget);
  }
}

/** Detailed balcony (`solid` parapet, open `railing`, or enclosed `bay` projection). */
export function addDetailedBalcony(meshes, at, u, half, span, floor, storey, depth, mode, budget) {
  const l = u - span, r = u + span;
  const slabH = 0.16;
  if (mode === 'bay') {
    const bayTop = floor + storey - 0.12;
    if (bayTop <= floor + 0.8) return;
    wallBox(meshes.bayWall, at, l, r, -0.02, depth, floor, bayTop, budget);
    wallBox(meshes.cornice, at, l - 0.06, r + 0.06, -0.02, depth + 0.1, bayTop, bayTop + 0.14, budget);
    const winLo = floor + Math.min(0.65, (bayTop - floor) * 0.25);
    const winHi = Math.max(winLo + 0.4, bayTop - 0.25);
    const winSpan = Math.min(span * 0.72, half * 1.1);
    spend(budget, 6);
    quad(meshes.glass, at(u - winSpan, depth + 0.03, winLo), at(u + winSpan, depth + 0.03, winLo),
      at(u + winSpan, depth + 0.03, winHi), at(u - winSpan, depth + 0.03, winHi));
    return;
  }
  wallBox(meshes.balconies, at, l, r, -0.02, depth, floor - 0.02, floor + slabH, budget);
  const top = floor + slabH + Math.min(0.92, storey * 0.36);
  if (mode === 'solid') {
    const t = 0.1;
    wallBox(meshes.balconies, at, l, r, depth - t, depth, floor + slabH, top, budget);
    wallBox(meshes.balconies, at, l, l + t, -0.02, depth, floor + slabH, top, budget);
    wallBox(meshes.balconies, at, r - t, r, -0.02, depth, floor + slabH, top, budget);
    return;
  }
  const rail = meshes.railing ?? meshes.balconies;
  const railH = 0.05;
  wallBox(rail, at, l, r, depth - 0.06, depth, top - railH, top, budget);
  wallBox(rail, at, l, r, depth - 0.05, depth - 0.01, floor + slabH + (top - floor - slabH) * 0.48, floor + slabH + (top - floor - slabH) * 0.48 + 0.035, budget);
  wallBox(rail, at, l, l + 0.05, -0.02, depth, top - railH, top, budget);
  wallBox(rail, at, r - 0.05, r, -0.02, depth, top - railH, top, budget);
  const posts = Math.max(2, Math.round((r - l) / 0.7) + 1);
  for (let i = 0; i < posts; i++) {
    const px = l + ((r - l) * i) / (posts - 1);
    const pl = Math.max(l, px - 0.025), pr = Math.min(r, px + 0.025);
    wallBox(rail, at, pl, pr, depth - 0.055, depth - 0.005, floor + slabH, top - railH, budget);
  }
}

/** Entrance canopy and low stone doorstep on the building's street entrance bay. */
export function addEntrance(meshes, at, u, bayWidth, doorTop, storey, opts, budget) {
  const cfg = opts === true ? {} : opts;
  const w = Math.min(cfg.width ?? 2.2, bayWidth * 0.9);
  const l = u - w * 0.5, r = u + w * 0.5;
  if (cfg.canopy !== false) {
    const depth = cfg.depth ?? 0.92;
    const z0 = Math.min(storey - 0.24, doorTop + 0.06);
    if (z0 > 1.8) {
      wallBox(meshes.canopy, at, l, r, 0.09, depth, z0, z0 + 0.16, budget);
      for (const bx of [l + 0.1, r - 0.1]) {
        wallBox(meshes.canopy, at, bx - 0.03, bx + 0.03, 0.09, depth * 0.85, z0 - 0.14, z0, budget);
      }
    }
  }
  if (cfg.steps !== false) {
    wallBox(meshes.steps, at, l + 0.12, r - 0.12, -0.02, 0.55, -0.08, 0.12, budget);
    wallBox(meshes.steps, at, l + 0.18, r - 0.18, -0.02, 0.30, 0.12, 0.24, budget);
  }
}

/** Ground-floor shopfront fascia, fabric awnings, and optional warm night strip. */
export function addShopfront(meshes, at, length, bays, storey, opts, seedHash, budget) {
  const cfg = opts === true ? {} : opts;
  if (length < 4 || storey < 2.5) return;
  const back = Math.min(3.15, storey * 0.88);
  const fH = 0.22;
  wallBox(meshes.cornice, at, 0.1, length - 0.1, -0.02, 0.16, back, back + fH, budget);
  if (cfg.lit) {
    wallBox(meshes.shopLit, at, 0.18, length - 0.18, 0.11, 0.15, back - 0.06, back, budget);
  }
  if (cfg.awnings === false) return;
  const count = Math.min(4, Math.max(1, Math.floor(length / 7.5)));
  const half = Math.min(2.05, (0.42 * length) / Math.max(1, bays));
  const depth = cfg.depth ?? 0.84;
  const drop = Math.min(0.42, back - 2.15);
  if (drop < 0.16 || half < 0.55) return;
  const hem = back - drop;
  const lip = hem + Math.min(0.12, drop * 0.32);
  const awningMesh = seedHash % 2 === 0 ? meshes.awning : meshes.awningAlt;
  for (let i = 0; i < count; i++) {
    const bay = Math.floor(((i + 0.5) * bays) / count);
    const u = ((bay + 0.5) / bays) * length;
    const l = Math.max(0.15, u - half), r = Math.min(length - 0.15, u + half);
    if (r - l < 0.8) continue;
    const a = at(l, 0.09, back), b = at(r, 0.09, back);
    const c = at(l, depth, lip), d = at(r, depth, lip);
    const e = at(l, depth, hem), f = at(r, depth, hem);
    spend(budget, 18);
    quad(awningMesh, c, d, b, a);
    quad(meshes.awningTrim, e, f, d, c);
    awningMesh.vertices.push(a, e, c, b, d, f);
    const n = awningMesh.vertices.length - 6;
    awningMesh.indices.push(n, n + 1, n + 2, n + 3, n + 4, n + 5);
  }
}

/** Downward-facing `-Z` floor plate for elevated `minHeight` and colonnade overhangs. */
export function addSoffit(mesh, rings, z, budget) {
  const points = [], holes = [];
  for (const ring of rings) {
    if (points.length) holes.push(points.length);
    for (const p of ring) points.push(p);
  }
  const indices = earcut(points.flat(), holes);
  if (!indices.length) return;
  spend(budget, indices.length);
  const start = mesh.vertices.length;
  for (const [x, y] of points) mesh.vertices.push([x, y, z]);
  for (let i = 0; i < indices.length; i += 3) {
    mesh.indices.push(start + indices[i], start + indices[i + 2], start + indices[i + 1]);
  }
}

/** Perimeter structural columns + recessed core under an elevated ground floor. */
export function addColonnade(meshes, id, rings, base, bottom, openHeight, opts, wallMat, trimMat, budget, near) {
  const cfg = opts === true ? {} : opts;
  const zTop = base + openHeight;
  const soffit = surface(id + '/soffit', trimMat);
  addSoffit(soffit, rings, zTop, budget);
  if (soffit.indices.length) meshes.push(soffit);
  if (!near) return;

  const colW = cfg.columnWidth ?? 0.46;
  const spacing = cfg.spacing ?? 4.2;
  const inset = cfg.inset ?? 1.8;
  const cols = surface(id + '/columns', trimMat);
  const core = surface(id + '/core', wallMat);
  const ring = rings[0];
  let cx = 0, cy = 0;
  for (const p of ring) { cx += p[0]; cy += p[1]; }
  cx /= ring.length; cy /= ring.length;

  for (let i = 0; i < ring.length; i++) {
    const a = ring[i], b = ring[(i + 1) % ring.length];
    const dx = b[0] - a[0], dy = b[1] - a[1], len = Math.hypot(dx, dy);
    if (len < colW * 1.4) continue;
    const ux = dx / len, uy = dy / len;
    const nx = uy, ny = -ux;
    const steps = Math.max(1, Math.floor(len / spacing));
    for (let s = 0; s < steps; s++) {
      const t = s / steps;
      const px = a[0] + dx * t - nx * (colW * 0.52);
      const py = a[1] + dy * t - ny * (colW * 0.52);
      orientedBox(cols, px, py, bottom, colW, colW, zTop - bottom + 0.02, ux, uy, budget);
    }
    const coreW = len - colW * 1.5;
    if (coreW > 1.2) {
      const midX = (a[0] + b[0]) * 0.5, midY = (a[1] + b[1]) * 0.5;
      const toCx = cx - midX, toCy = cy - midY;
      if (toCx * (-nx) + toCy * (-ny) > inset + 0.5) {
        orientedBox(core, midX - nx * inset, midY - ny * inset, bottom, coreW, 0.3, zTop - bottom + 0.02, ux, uy, budget);
      }
    }
  }
  if (cols.indices.length) meshes.push(cols);
  if (core.indices.length) meshes.push(core);
}

/** Pitched roof eaves overhanging exterior walls outside neighbour overlaps. */
export function addEaves(meshes, id, shell, profile, overhang, roofMat, trimMat, context, budget) {
  if (!profile.planes.length || !(overhang > 0)) return;
  const n = shell.length;
  const top = surface(id + '/eaves', roofMat);
  const fascia = surface(id + '/eaves/fascia', trimMat);
  const edgeNormal = i => {
    const a = shell[i], b = shell[(i + 1) % n];
    const dx = b[0] - a[0], dy = b[1] - a[1], len = Math.hypot(dx, dy) || 1;
    return [dy / len, -dx / len];
  };
  const env = xy => Math.min(...profile.planes.map(f => f(xy)));
  const skip = [];
  for (let i = 0; i < n; i++) {
    const a = shell[i], b = shell[(i + 1) % n];
    const mid = [(a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5];
    const short = Math.hypot(b[0] - a[0], b[1] - a[1]) < 0.4;
    const gable = profile.wings ? profile.wings.boundary(a, b).some(p => env(p) > 0.001)
      : env(a) > 0.08 || env(b) > 0.08 || env(mid) > 0.08;
    const buriedEdge = context ? isBlindWall(a, b, profile.eaves - 1.5, profile.eaves + 0.5, context) : false;
    skip.push(short || gable || buriedEdge);
  }
  const miterFor = (i, edgeIdx) => {
    const prevIdx = (i - 1 + n) % n;
    const nPrev = edgeNormal(prevIdx), nNext = edgeNormal(i);
    if (skip[prevIdx] || skip[i]) {
      const nEdge = edgeNormal(edgeIdx);
      return [shell[i][0] + nEdge[0] * overhang, shell[i][1] + nEdge[1] * overhang];
    }
    const sx = nPrev[0] + nNext[0], sy = nPrev[1] + nNext[1];
    const denom = 1 + nPrev[0] * nNext[0] + nPrev[1] * nNext[1];
    if ((profile.resolved || profile.wings) && denom > 0.5)
      return [shell[i][0] + sx / denom * overhang, shell[i][1] + sy / denom * overhang];
    const scale = denom > 0.25 ? Math.min(2.0, 1 / denom) : 1;
    const ml = Math.hypot(sx, sy) || 1;
    return [shell[i][0] + (sx / ml) * overhang * scale, shell[i][1] + (sy / ml) * overhang * scale];
  };
  const thick = 0.14;
  for (let i = 0; i < n; i++) {
    if (skip[i]) continue;
    const a = shell[i], b = shell[(i + 1) % n];
    const oa = miterFor(i, i), ob = miterFor((i + 1) % n, i);
    const za = profile.eaves + Math.min(0.02, env(a));
    const zb = profile.eaves + Math.min(0.02, env(b));
    const zoa = profile.eaves + Math.max(-0.45, Math.min(0.02, env(oa)));
    const zob = profile.eaves + Math.max(-0.45, Math.min(0.02, env(ob)));
    spend(budget, 18);
    quad(top, [oa[0], oa[1], zoa], [ob[0], ob[1], zob], [b[0], b[1], zb], [a[0], a[1], za]);
    quad(fascia, [a[0], a[1], za - thick], [b[0], b[1], zb - thick], [ob[0], ob[1], zob - thick], [oa[0], oa[1], zoa - thick]);
    quad(fascia, [oa[0], oa[1], zoa - thick], [ob[0], ob[1], zob - thick], [ob[0], ob[1], zob], [oa[0], oa[1], zoa]);
  }
  if (top.indices.length) meshes.push(top);
  if (fascia.indices.length) meshes.push(fascia);
}

/** Chimneys, pitched-roof dormers, and flat-roof penthouses, HVAC units, and skylights. */
export function addRoofDetails(meshes, id, profile, shell, holes, building, style, wallMat, roofMat, detail, budget) {
  const cfg = building.roofDetails === true ? {} : building.roofDetails;
  const f = profile.frame;
  if (!f || f.span < 4 || f.width < 4) return;
  const { ux, uy, u0, u1, v0, v1, span, width } = f;
  const midU = (u0 + u1) * 0.5, midV = (v0 + v1) * 0.5;
  const toWorld = (lu, lv) => [lu * ux - lv * uy, lu * uy + lv * ux];
  const near = detail === 'near';

  if (profile.planes.length) {
    const rise = f.rise ?? 0;
    const heightAt = xy => profile.eaves + Math.min(...profile.planes.map(p => p(xy)));
    if (near && cfg.dormers !== false && f.shape !== 'skillion' && rise >= 1.1 && building.levels >= 2 && span >= 6 && width >= 5.5) {
      const usable = span - 4.2;
      const count = usable > 0 ? Math.min(4, Math.max(1, Math.floor(usable / 7.5))) : 0;
      const slopeFrac = 0.52;
      const halfSpan = width * 0.5;
      const dWall = surface(id + '/dormers', wallMat);
      const dCap = surface(id + '/dormers/caps', roofMat);
      const dGlass = surface(id + '/dormers/windows', style.glazing);
      for (let i = 0; i < count; i++) {
        const lu = u0 + 2.1 + ((i + 0.5) / Math.max(1, count)) * usable;
        for (const side of [-1, 1]) {
          const lv = midV + side * halfSpan * slopeFrac;
          const [wx, wy] = toWorld(lu, lv);
          if (!boxInsideBuilding(wx, wy, 0.95, 0.85, ux, uy, shell, holes)) continue;
          const baseZ = profile.eaves + rise * (1 - slopeFrac) - 0.35;
          orientedBox(dWall, wx, wy, baseZ, 1.45, 1.15, 1.32, ux, uy, budget);
          orientedBox(dCap, wx, wy, baseZ + 1.32, 1.66, 1.34, 0.16, ux, uy, budget);
          const [gx, gy] = toWorld(lu, lv + side * 0.59);
          orientedBox(dGlass, gx, gy, baseZ + 0.42, 0.92, 0.06, 0.68, ux, uy, budget);
        }
      }
      for (const m of [dWall, dCap, dGlass]) if (m.indices.length) meshes.push(m);
    }
    if (cfg.chimneys !== false) {
      const stackMat = style.roofMaterials?.chimney ?? roofMat;
      const cWalls = surface(id + '/chimneys', stackMat);
      const cCaps = surface(id + '/caps', style.flatRoof);
      const count = span >= 20 ? 2 : 1;
      for (let i = 0; i < count; i++) {
        const lu = u0 + span * (count === 1 ? 0.56 : i === 0 ? 0.32 : 0.72);
        const lv = midV + width * 0.1;
        const [cx, cy] = toWorld(lu, lv);
        if (!boxInsideBuilding(cx, cy, 0.75, 0.55, ux, uy, shell, holes)) continue;
        const z0 = heightAt([cx, cy]) - 0.25;
        orientedBox(cWalls, cx, cy, z0, 0.95, 0.72, 1.45, ux, uy, budget);
        orientedBox(cCaps, cx, cy, z0 + 1.45, 1.15, 0.88, 0.16, ux, uy, budget);
      }
      if (cWalls.indices.length) meshes.push(cWalls, cCaps);
    }
    return;
  }

  // Flat roofs: elevator penthouses (near & middle), HVAC boxes & skylights (near).
  const capMat = facadeMat(style, 'hvac', style.trim);
  if (cfg.penthouses !== false && span >= 7 && width >= 5.5) {
    const pCount = Math.min(3, Math.max(1, Math.floor(span / 18)));
    const pw = Math.min(3.4, span * 0.25), pd = Math.min(2.6, width * 0.34);
    const pWall = surface(id + '/penthouses', wallMat);
    const pCap = surface(id + '/penthouses/caps', capMat);
    for (let i = 0; i < pCount; i++) {
      const lu = u0 + ((i + 0.5) / pCount) * span;
      let placed;
      for (const lv of [midV - width * 0.12, v0 + Math.max(pd * 0.65, width * 0.14), v1 - Math.max(pd * 0.65, width * 0.14)]) {
        const [px, py] = toWorld(lu, lv);
        if (boxInsideBuilding(px, py, pw * 0.55, pd * 0.55, ux, uy, shell, holes)) {
          placed = [px, py];
          break;
        }
      }
      if (!placed) continue;
      const [px, py] = placed;
      orientedBox(pWall, px, py, profile.eaves - 0.02, pw, pd, 1.95, ux, uy, budget);
      orientedBox(pCap, px, py, profile.eaves + 1.93, pw + 0.22, pd + 0.22, 0.18, ux, uy, budget);
    }
    if (pWall.indices.length) meshes.push(pWall, pCap);
  }
  if (near && cfg.hvac !== false && span >= 7 && width >= 6) {
    const hMesh = surface(id + '/hvac', capMat);
    const hCount = Math.min(3, Math.max(1, Math.floor(span / 16)));
    for (let i = 0; i < hCount; i++) {
      const lu = u0 + ((i + 0.5) / hCount) * span + Math.min(2.4, span * 0.12);
      if (lu > u1 - 1.5) continue;
      let placed;
      for (const lv of [midV + width * 0.18, v1 - width * 0.14, v0 + width * 0.14]) {
        const [hx, hy] = toWorld(lu, lv);
        if (boxInsideBuilding(hx, hy, 0.65, 0.55, ux, uy, shell, holes)) {
          placed = [hx, hy];
          break;
        }
      }
      if (!placed) continue;
      orientedBox(hMesh, placed[0], placed[1], profile.eaves - 0.02, 1.05, 0.85, 0.88, ux, uy, budget);
    }
    if (hMesh.indices.length) meshes.push(hMesh);
  }
  if (near && cfg.skylights && span >= 12 && width >= 9) {
    const sMesh = surface(id + '/skylights', style.glazing);
    const strips = Math.min(3, Math.max(1, Math.floor(width / 9)));
    const sLen = span * 0.62;
    for (let i = 0; i < strips; i++) {
      const lv = v0 + ((i + 0.5) / strips) * width;
      const [sx, sy] = toWorld(midU, lv);
      if (boxInsideBuilding(sx, sy, sLen * 0.52, 0.85, ux, uy, shell, holes)) {
        orientedBox(sMesh, sx, sy, profile.eaves - 0.02, sLen, 1.35, 0.45, ux, uy, budget);
        continue;
      }
      const segLen = span * 0.22;
      for (const lu of [u0 + span * 0.16, u1 - span * 0.16]) {
        const [wx, wy] = toWorld(lu, lv);
        if (boxInsideBuilding(wx, wy, segLen * 0.52, 0.85, ux, uy, shell, holes)) {
          orientedBox(sMesh, wx, wy, profile.eaves - 0.02, segLen, 1.35, 0.45, ux, uy, budget);
        }
      }
    }
    if (sMesh.indices.length) meshes.push(sMesh);
  }
}

/** Open-sided station/transit platform with elevated canopy slab, safety stripe, columns and rafters. */
export function addStationCanopy(meshes, id, rings, shell, profile, base, bottom, opts, style, detail, budget) {
  const cfg = opts === true ? {} : opts;
  const f = profile.frame;
  if (!f || f.span < 2 || f.width < 1) return;
  const { ux, uy, u0, u1, v0, v1, span, width } = f;
  const pH = cfg.platformHeight ?? 0.72;
  const rH = cfg.roofHeight ?? 5.0;
  const zFloor = base + pH, zRoof = base + rH, rThick = 0.24;
  const holes = rings.slice(1);
  const points = [], holeIdx = [];
  for (const r of rings) { if (points.length) holeIdx.push(points.length); for (const p of r) points.push(p); }
  const tris = earcut(points.flat(), holeIdx);
  if (!tris.length) return;

  const platformMat = facadeMat(style, 'platform', style.trim);
  const roofMat = facadeMat(style, 'canopy', style.flatRoof);
  const steelMat = facadeMat(style, 'steel', style.trim);
  const safetyMat = facadeMat(style, 'safety', style.trim);

  const platform = surface(id + '/platform', platformMat);
  const canopyRoof = surface(id + '/canopy/roof', roofMat);
  const canopyUnder = surface(id + '/canopy/soffit', steelMat);
  const fascia = surface(id + '/canopy/fascia', steelMat);
  spend(budget, tris.length * 3);

  const pf0 = platform.vertices.length, cr0 = canopyRoof.vertices.length, cu0 = canopyUnder.vertices.length;
  for (const [x, y] of points) {
    platform.vertices.push([x, y, zFloor]);
    canopyRoof.vertices.push([x, y, zRoof]);
    canopyUnder.vertices.push([x, y, zRoof - rThick]);
  }
  for (let i = 0; i < tris.length; i += 3) {
    platform.indices.push(pf0 + tris[i], pf0 + tris[i + 1], pf0 + tris[i + 2]);
    canopyRoof.indices.push(cr0 + tris[i], cr0 + tris[i + 1], cr0 + tris[i + 2]);
    canopyUnder.indices.push(cu0 + tris[i], cu0 + tris[i + 2], cu0 + tris[i + 1]);
  }

  const safety = surface(id + '/canopy/safety', safetyMat);
  const centerX = (u0 + u1) * 0.5 * ux - (v0 + v1) * 0.5 * uy;
  const centerY = (u0 + u1) * 0.5 * uy + (v0 + v1) * 0.5 * ux;
  for (const ring of rings) {
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i], b = ring[(i + 1) % ring.length];
      const dx = b[0] - a[0], dy = b[1] - a[1], len = Math.hypot(dx, dy);
      if (len < 1e-3) continue;
      spend(budget, 12);
      quad(platform, [...a, bottom], [...b, bottom], [...b, zFloor], [...a, zFloor]);
      quad(fascia, [...a, zRoof - rThick], [...b, zRoof - rThick], [...b, zRoof], [...a, zRoof]);
      if (detail === 'near' && cfg.safetyLine !== false && ring === shell && Math.abs(dx * ux + dy * uy) >= 0.88 * len) {
        const inward = Math.sign((centerX - a[0]) * -dy + (centerY - a[1]) * dx) || 1;
        const ex = dx / len, ey = dy / len;
        const nx = (-ey * inward), ny = ex * inward;
        const d0 = 0.72, d1 = 0.90;
        spend(budget, 6);
        quad(safety,
          [a[0] + nx * d0, a[1] + ny * d0, zFloor + 0.02],
          [b[0] + nx * d0, b[1] + ny * d0, zFloor + 0.02],
          [b[0] + nx * d1, b[1] + ny * d1, zFloor + 0.02],
          [a[0] + nx * d1, a[1] + ny * d1, zFloor + 0.02],
        );
      }
    }
  }
  meshes.push(platform, canopyRoof, canopyUnder, fascia);
  if (safety.indices.length) meshes.push(safety);

  if (detail === 'far') return;
  const columns = surface(id + '/canopy/columns', steelMat);
  const spacing = cfg.postSpacing ?? 9.5;
  const postCount = Math.max(2, Math.round(span / spacing));
  const midV = (v0 + v1) * 0.5;
  for (let i = 0; i < postCount; i++) {
    const lu = u0 + ((i + 0.5) / postCount) * span;
    const px = lu * ux - midV * uy, py = lu * uy + midV * ux;
    if (!pointInRing(px, py, shell) || holes.some(h => pointInRing(px, py, h))) continue;
    orientedBox(columns, px, py, zFloor, 0.32, 0.36, zRoof - rThick - zFloor + 0.04, ux, uy, budget);
    orientedBox(columns, px, py, zRoof - rThick - 0.34, 0.24, Math.max(0.6, width * 0.84), 0.34, ux, uy, budget);
  }
  if (columns.indices.length) meshes.push(columns);
}
