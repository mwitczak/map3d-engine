import { Buildings, Streets, Tracks } from '@map3d/city';
import { Tiles, clamp, field, frame, inside } from '@map3d/kit';
import { TREE, pack } from './pack.js';

const bytes = text => Uint8Array.from(atob(text), c => c.charCodeAt(0));
const shorts = text => new Int16Array(bytes(text).buffer);
const terrain = ({ half, cell, columns, rows, heights }) => {
  const sample = field({
    half: [half, half],
    cell,
    columns: columns + 1,
    rows: rows + 1,
    values: Float32Array.from(shorts(heights), v => (v === -32768 ? NaN : v / 50)),
  });
  return (x, y) => sample(x, -y);
};

function distSqToPoly(x, y, poly) {
  let best = Infinity;
  for (let i = 0; i < poly.length; i++) {
    const [ax, ay] = poly[i], [bx, by] = poly[(i + 1) % poly.length];
    const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy || 1;
    const t = clamp(((x - ax) * dx + (y - ay) * dy) / l2, 0, 1);
    const d2 = (x - ax - t * dx) ** 2 + (y - ay - t * dy) ** 2;
    if (d2 < best) best = d2;
  }
  return best;
}

function distToLines(x, y, list) {
  let best = Infinity;
  for (const item of list) {
    const line = item.line ?? item.pts;
    for (let i = 1; i < line.length; i++) {
      const [ax, ay] = line[i - 1], [bx, by] = line[i];
      const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy || 1;
      const t = clamp(((x - ax) * dx + (y - ay) * dy) / l2, 0, 1);
      const d = Math.hypot(x - ax - t * dx, y - ay - t * dy);
      if (d < best) best = d;
    }
  }
  return best;
}

/** Triangulate a simple 2D polygon (CCW or CW) using ear clipping. */
function triangulate(ring) {
  const pts = ring.map(p => [...p]);
  let area = 0;
  for (let i = 0; i < pts.length; i++) {
    const [x0, y0] = pts[i], [x1, y1] = pts[(i + 1) % pts.length];
    area += x0 * y1 - x1 * y0;
  }
  if (area < 0) pts.reverse();
  const idx = pts.map((_, i) => i);
  const tris = [];
  const cross = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  const inTri = (p, a, b, c) => cross(a, b, p) >= -1e-9 && cross(b, c, p) >= -1e-9 && cross(c, a, p) >= -1e-9;
  let guard = pts.length * pts.length;
  while (idx.length > 3 && guard-- > 0) {
    let clipped = false;
    for (let i = 0; i < idx.length; i++) {
      const ia = idx[(i - 1 + idx.length) % idx.length], ib = idx[i], ic = idx[(i + 1) % idx.length];
      const a = pts[ia], b = pts[ib], c = pts[ic];
      if (cross(a, b, c) <= 1e-9) continue;
      if (idx.some(k => k !== ia && k !== ib && k !== ic && inTri(pts[k], a, b, c))) continue;
      tris.push(a, b, c);
      idx.splice(i, 1);
      clipped = true;
      break;
    }
    if (!clipped) break;
  }
  if (idx.length === 3) tris.push(pts[idx[0]], pts[idx[1]], pts[idx[2]]);
  return tris;
}

const FAR_WALLS = ['cream', 'ochre', 'terracotta', 'sandstone', 'sage', 'rose', 'paleGrey', 'brick'];
const FAR_ROOFS = ['clayRoof', 'slateRoof', 'copperRoof'];

export function createCity(data) {
  const nx = data.near.half, ny = data.near.half;
  const fx = data.far.half, fy = data.far.half;
  const nearField = terrain(data.near);
  const farField = terrain(data.far);
  const isNear = (x, y) => Math.abs(x) <= nx && Math.abs(y) <= ny;
  const ground = (x, y) => {
    const h = (isNear(x, y) ? nearField : farField)(x, y);
    return Number.isFinite(h) ? h : 10;
  };

  const parkBoxes = data.parks.map(p => ({
    ...p,
    minX: Math.min(...p.outer.map(q => q[0])), maxX: Math.max(...p.outer.map(q => q[0])),
    minY: Math.min(...p.outer.map(q => q[1])), maxY: Math.max(...p.outer.map(q => q[1])),
  }));
  const touchesPark = (x0, y0, x1, y1) =>
    parkBoxes.some(p => p.maxX >= x0 && p.minX <= x1 && p.maxY >= y0 && p.minY <= y1);
  const inPark = (x, y) => parkBoxes.some(p =>
    x >= p.minX && x <= p.maxX && y >= p.minY && y <= p.maxY &&
    inside(p.outer, x, y) && !(p.holes?.some(h => inside(h, x, y)))
  );

  const railBoxes = data.rails.map(r => ({
    minX: Math.min(...r.line.map(q => q[0])) - 28, maxX: Math.max(...r.line.map(q => q[0])) + 28,
    minY: Math.min(...r.line.map(q => q[1])) - 28, maxY: Math.max(...r.line.map(q => q[1])) + 28,
  }));
  const touchesRail = (x0, y0, x1, y1) =>
    railBoxes.some(r => r.maxX >= x0 && r.minX <= x1 && r.maxY >= y0 && r.minY <= y1);

  const buildingBoxes = data.buildings.map(b => ({
    ...b,
    cx: b.outer.reduce((s, p) => s + p[0], 0) / b.outer.length,
    cy: b.outer.reduce((s, p) => s + p[1], 0) / b.outer.length,
    minX: Math.min(...b.outer.map(q => q[0])), maxX: Math.max(...b.outer.map(q => q[0])),
    minY: Math.min(...b.outer.map(q => q[1])), maxY: Math.max(...b.outer.map(q => q[1])),
  }));
  const inBuilding = (x, y, pad = 0) => buildingBoxes.some(b =>
    x >= b.minX - pad && x <= b.maxX + pad && y >= b.minY - pad && y <= b.maxY + pad &&
    (inside(b.outer, x, y) || (pad > 0 && distSqToPoly(x, y, b.outer) < pad * pad))
  );

  const preparedBuildings = buildingBoxes.map(b => {
    const zs = b.outer.map(([x, y]) => ground(x, y));
    const maxZ = Math.max(...zs), minZ = Math.min(...zs);
    return {
      key: b.key,
      outer: b.outer,
      ...(b.holes ? { holes: b.holes } : {}),
      base: Math.round(maxZ * 100) / 100,
      foot: Math.round((minZ - 1.5) * 100) / 100,
      levels: b.levels,
      ...(b.height ? { height: b.height } : {}),
      kind: b.kind,
      ...(b.facade ? { facade: b.facade } : {}),
      roof: b.roof,
      ...(b.windows === false ? { windows: false } : {}),
      _cx: b.cx, _cy: b.cy, _minX: b.minX, _maxX: b.maxX, _minY: b.minY, _maxY: b.maxY,
    };
  });

  const allJoints = data.bridges.flatMap(b => b.joints);
  const bridgeProfiles = data.bridges.map(b => {
    const { westX, westZ, eastX, eastZ } = b.span;
    const slope = (eastZ - westZ) / (eastX - westX);
    const height = x => westZ + slope * (clamp(x, westX, eastX) - westX);
    const streets = new Streets({ streets: b.streets, paths: b.paths, crossings: [] }, pack.streets);
    const trams = b.trams.length ? new Tracks({ tracks: b.trams }, pack.rail) : null;
    return { ...b, height, streets, trams };
  });

  const groundStreets = new Streets(
    { streets: data.streets, paths: data.paths, crossings: data.crossings },
    pack.streets
  );
  const groundTrams = new Tracks({ tracks: data.trams }, pack.rail);
  const groundRails = new Tracks({ tracks: data.rails }, pack.rail);

  const pierFree = ([x, y], radius) =>
    distToLines(x, y, data.rails) > radius + 2.2 && !inBuilding(x, y, radius + 0.5);
  const mastFree = ([x, y]) =>
    !inBuilding(x, y, 0.8) && distToLines(x, y, data.streets) > 3.2;

  // Build the 2x2 core tiles covering [-nx, nx] x [-ny, ny] at 10 m grid resolution.
  const step = data.near.cell;
  const tiles = [];
  const treeList = shorts(data.trees);
  const mapCorners = [[-nx, ny], [nx, -ny]];

  for (const [qx, x0, x1] of [['w', -nx, 0], ['e', 0, nx]]) {
    for (const [qy, y0, y1] of [['s', -ny, 0], ['n', 0, ny]]) {
      const id = `poznan/${qx}${qy}`;
      const cols = Math.round((x1 - x0) / step);
      const rows = Math.round((y1 - y0) / step);
      const points = [];
      for (let r = 0; r <= rows; r++) {
        const y = y1 - r * step;
        for (let c = 0; c <= cols; c++) {
          const x = x0 + c * step;
          points.push([x, y, ground(x, y)]);
        }
      }
      const tileGround = { columns: cols, rows, points };
      const meshes = [];

      // Terrain surface triangles matching Ground's NW-to-SE diagonal; subdivide cells near parks or rail cutting.
      const surfVerts = { ground: [], park: [], ballast: [], embankment: [] };
      const surfIdx = { ground: [], park: [], ballast: [], embankment: [] };
      const emitCell = (ax, ay, az, bx, by, bz, cx, cy, cz, dx, dy, dz, kind) => {
        const verts = surfVerts[kind], idx = surfIdx[kind], k = verts.length;
        verts.push([ax, ay, az], [cx, cy, cz], [dx, dy, dz], [bx, by, bz]);
        idx.push(k, k + 1, k + 2, k, k + 2, k + 3);
      };
      const bilerp = (nw, ne, sw, se, u, v) =>
        u >= v
          ? nw[2] + u * (ne[2] - nw[2]) + v * (se[2] - ne[2])
          : nw[2] + v * (sw[2] - nw[2]) + u * (se[2] - sw[2]);
      const terrainKind = (mx, my, zSpan) => {
        if (inPark(mx, my)) return 'park';
        const dRail = distToLines(mx, my, data.rails);
        if (dRail < 7.5) return 'ballast';
        if (dRail < 24 || (zSpan > 1.1 && distToLines(mx, my, data.streets) > 6.5)) return 'embankment';
        return 'ground';
      };

      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          const nw = points[r * (cols + 1) + c];
          const ne = points[r * (cols + 1) + c + 1];
          const sw = points[(r + 1) * (cols + 1) + c];
          const se = points[(r + 1) * (cols + 1) + c + 1];
          const zSpan = Math.max(nw[2], ne[2], sw[2], se[2]) - Math.min(nw[2], ne[2], sw[2], se[2]);
          if (touchesPark(nw[0], se[1], se[0], nw[1]) || touchesRail(nw[0], se[1], se[0], nw[1]) || zSpan > 1.1) {
            const sub = 4;
            for (let sj = 0; sj < sub; sj++) {
              const v0 = sj / sub, v1 = (sj + 1) / sub;
              const yA = nw[1] + v0 * (sw[1] - nw[1]), yB = nw[1] + v1 * (sw[1] - nw[1]);
              for (let si = 0; si < sub; si++) {
                const u0 = si / sub, u1 = (si + 1) / sub;
                const xA = nw[0] + u0 * (ne[0] - nw[0]), xB = nw[0] + u1 * (ne[0] - nw[0]);
                const mx = (xA + xB) / 2, my = (yA + yB) / 2;
                const az = bilerp(nw, ne, sw, se, u0, v0), bz = bilerp(nw, ne, sw, se, u1, v0);
                const cz = bilerp(nw, ne, sw, se, u0, v1), dz = bilerp(nw, ne, sw, se, u1, v1);
                emitCell(xA, yA, az, xB, yA, bz, xA, yB, cz, xB, yB, dz, terrainKind(mx, my, zSpan));
              }
            }
          } else {
            emitCell(nw[0], nw[1], nw[2], ne[0], ne[1], ne[2], sw[0], sw[1], sw[2], se[0], se[1], se[2], 'ground');
          }
        }
      }
      for (const kind of Object.keys(surfIdx)) {
        if (surfIdx[kind].length) meshes.push({ id: `${id}/${kind}`, material: kind, vertices: surfVerts[kind], indices: surfIdx[kind] });
      }

      // Water basin in Park Mickiewicza.
      for (let wIdx = 0; wIdx < data.water.length; wIdx++) {
        const w = data.water[wIdx];
        const wcx = w.outer.reduce((s, p) => s + p[0], 0) / w.outer.length;
        const wcy = w.outer.reduce((s, p) => s + p[1], 0) / w.outer.length;
        if (wcx < x0 || wcx >= x1 || wcy < y0 || wcy >= y1) continue;
        const wz = ground(wcx, wcy) + 0.08;
        const tris = triangulate(w.outer);
        const wVerts = tris.map(([px, py]) => [px, py, wz]);
        const wIdxArr = tris.map((_, i) => i);
        if (wIdxArr.length) meshes.push({ id: `${id}/water/${wIdx}`, material: 'water', vertices: wVerts, indices: wIdxArr });
      }

      // Buildings assigned by centroid to this tile, with nearby neighbours.
      const own = [], neighbours = [];
      for (const b of preparedBuildings) {
        const inTile = b._cx >= x0 && b._cx < x1 && b._cy >= y0 && b._cy < y1;
        if (inTile) own.push(b);
        else if (b._maxX >= x0 - 60 && b._minX <= x1 + 60 && b._maxY >= y0 - 60 && b._minY <= y1 + 60) neighbours.push(b);
      }
      const stripMeta = ({ _cx, _cy, _minX, _maxX, _minY, _maxY, ...rest }) => rest;
      if (own.length) {
        meshes.push(
          ...new Buildings({
            buildings: own.map(stripMeta),
            neighbours: neighbours.map(stripMeta),
            streets: data.streets,
          }, pack.architecture, { seed: 7 }).meshes(id)
        );
      }

      // Streets, crossings and paths on ground.
      meshes.push(...groundStreets.meshes(id, { ground: tileGround, joints: allJoints }));

      // Both viaducts (Most Uniwersytecki road+tram bridge and northern pedestrian/cycle footbridge).
      const allBridgeOutlines = [];
      const instances = [];
      bridgeProfiles.forEach((b, bIdx) => {
        const bridgeId = `${id}/bridge-${bIdx}`;
        const opts = {
          ground: tileGround,
          height: b.height,
          joints: b.joints,
          style: pack.bridges,
          piers: { free: pierFree, map: mapCorners },
        };
        meshes.push(...b.streets.bridge(bridgeId, opts));
        const outline = b.streets.outline({ ground: tileGround, joints: b.joints });
        allBridgeOutlines.push(...outline);
        if (b.trams) {
          meshes.push(...b.trams.meshes(`${id}/bridge-trams-${bIdx}`, {
            ground: tileGround,
            raised: { height: b.height },
            on: outline,
          }));
          instances.push(...b.trams.masts(`${id}/bridge-tram-masts-${bIdx}`, {
            ground: tileGround,
            raised: { height: b.height },
            map: mapCorners,
          }));
        }
      });

      // Tram tracks on ground and continuous railway tracks in cutting.
      meshes.push(...groundTrams.meshes(`${id}/trams`, { ground: tileGround, off: allBridgeOutlines }));
      meshes.push(...groundRails.meshes(`${id}/rails`, { ground: tileGround, bridgesAbove: allBridgeOutlines }));

      instances.push(
        ...groundTrams.masts(`${id}/tram-masts`, { ground: tileGround, off: allBridgeOutlines, free: mastFree, map: mapCorners }),
        ...groundRails.masts(`${id}/rail-masts`, {
          ground: tileGround,
          bridgesAbove: allBridgeOutlines,
          free: mastFree,
          map: mapCorners,
        })
      );

      // Real OSM trees inside this tile, excluding buildings and railway beds.
      for (let i = 0; i < treeList.length; i += 4) {
        const tx = treeList[i] / 10, ty = treeList[i + 1] / 10;
        if (tx < x0 || tx >= x1 || ty < y0 || ty >= y1) continue;
        if (inBuilding(tx, ty, 0.8) || distToLines(tx, ty, data.rails) < 4) continue;
        const tall = treeList[i + 2] / 50;
        const sp = data.species[treeList[i + 3]] ?? 'linden';
        const variant = sp === 'pine' || sp === 'spruce' ? '1' : String(1 + ((i / 4) % 2));
        const scale = tall / TREE;
        const yaw = ((Math.sin(tx * 12.9898 + ty * 78.233) * 43758.5453) % 1 + 1) % 1 * Math.PI * 2;
        instances.push({
          id: `${id}/tree/${i / 4}`,
          model: `${sp}${variant}`,
          at: [tx, ty, ground(tx, ty) - 0.15],
          yaw,
          scale: [scale * 0.95, scale * 0.95, scale],
          variation: ((i / 4) * 0.6180339887) % 1,
        });
      }

      // Embankment shrubs along grassy railway cutting slopes.
      let shrubIdx = 0;
      for (let sy = y0 + 5; sy < y1; sy += 9) {
        for (let sx = x0 + 5; sx < x1; sx += 9) {
          const jitterX = sx + Math.sin(sx * 0.37 + sy * 0.71) * 3.2;
          const jitterY = sy + Math.cos(sx * 0.53 - sy * 0.29) * 3.2;
          const dRail = distToLines(jitterX, jitterY, data.rails);
          if (dRail < 10 || dRail > 22) continue;
          if (inBuilding(jitterX, jitterY, 1.5) || distToLines(jitterX, jitterY, data.streets) < 6) continue;
          if (jitterY > -155 && jitterY < -55 && jitterX > -250 && jitterX < -135) continue;
          const h = ((Math.sin(jitterX * 19.1 + jitterY * 43.7) * 913.7) % 1 + 1) % 1;
          if (h > 0.42) continue;
          const sc = 0.75 + h * 1.1;
          instances.push({
            id: `${id}/shrub/${shrubIdx++}`,
            model: h < 0.22 ? 'shrub1' : 'shrub2',
            at: [jitterX, jitterY, ground(jitterX, jitterY) - 0.15],
            yaw: h * Math.PI * 10,
            scale: [sc * 1.15, sc * 1.15, sc],
            variation: h,
          });
        }
      }

      tiles.push({ id, meshes: meshes.filter(m => m.indices.length), instances });
    }
  }

  // Far surround ring from [-fx, fx] x [-fy, fy] outside the core square using OSM cover, avenues and buildings.
  const wide = new Tiles(1100);
  const coverBytes = bytes(data.far.cover);
  const coverCell = data.far.coverCell, coverCols = data.far.coverColumns, coverRows = data.far.coverRows;
  const coverAt = (x, y) => {
    const c = clamp(Math.floor((x + fx) / coverCell), 0, coverCols - 1);
    const r = clamp(Math.floor((fy - y) / coverCell), 0, coverRows - 1);
    return coverBytes[r * coverCols + c];
  };
  const coverMat = ['urban', 'meadow', 'water', 'ballast'];
  const emitFarCell = (x, y, cellSize) => {
    const cx = x + cellSize / 2, cy = y + cellSize / 2;
    const code = coverAt(cx, cy);
    wide.at(cx, cy).polygon(
      coverMat[code] ?? 'urban',
      [[x, y], [x + cellSize, y], [x + cellSize, y + cellSize], [x, y + cellSize]].map(([a, b]) => [a, b, ground(a, b)])
    );
    if (code === 1 || (code === 0 && Math.sin(cx * 0.041 + cy * 0.037) > 0.65)) {
      if (distToLines(cx, cy, data.farRoads) > 7) {
        const h = Math.sin(cx * 0.053 + cy * 0.029);
        if (code === 1 ? h > -0.35 : h > 0.72) {
          wide.plant(h > 0.65 ? 'grovePine' : 'groveBroad', [cx, cy, ground(cx, cy) - 0.4], (cx + cy) * 0.1, [1.05, 1.05, 0.75]);
        }
      }
    }
  };
  const farStep = data.far.cell;
  for (let y = -fy; y < fy; y += farStep) {
    for (let x = -fx; x < fx; x += farStep) {
      const cx = x + farStep / 2, cy = y + farStep / 2;
      if (Math.abs(cx) < nx && Math.abs(cy) < ny) continue;
      if (Math.abs(cx) < 860 && Math.abs(cy) < 860) {
        for (const dy of [0, coverCell]) for (const dx of [0, coverCell]) emitFarCell(x + dx, y + dy, coverCell);
      } else {
        emitFarCell(x, y, farStep);
      }
    }
  }

  // Far arterial avenues radiating from the core into surrounding neighborhoods.
  for (const road of data.farRoads) {
    const hw = road.w / 2;
    const pts = road.pts;
    for (let i = 1; i < pts.length; i++) {
      const [ax, ay] = pts[i - 1], [bx, by] = pts[i];
      if (Math.abs((ax + bx) / 2) < nx - 4 && Math.abs((ay + by) / 2) < ny - 4) continue;
      const len = Math.hypot(bx - ax, by - ay);
      if (len < 1) continue;
      const nxv = (-(by - ay) / len) * hw, nyv = ((bx - ax) / len) * hw;
      const out = wide.at((ax + bx) / 2, (ay + by) / 2);
      out.polygon('asphalt', [
        [ax - nxv, ay - nyv, ground(ax - nxv, ay - nyv) + 0.18],
        [bx - nxv, by - nyv, ground(bx - nxv, by - nyv) + 0.18],
        [bx + nxv, by + nyv, ground(bx + nxv, by + nyv) + 0.18],
        [ax + nxv, ay + nyv, ground(ax + nxv, ay + nyv) + 0.18],
      ]);
    }
  }

  // Far surrounding OSM+GUGiK buildings as lightweight oriented blocks with roofs.
  const farB = shorts(data.farBuildings);
  for (let i = 0; i < farB.length; i += 7) {
    const cx = farB[i] / 2, cy = farB[i + 1] / 2;
    const w = farB[i + 2] / 4, d = farB[i + 3] / 4;
    const yaw = farB[i + 4] / 1000, h = farB[i + 5] / 10, st = farB[i + 6];
    const wall = FAR_WALLS[st & 7] ?? 'cream';
    const pitched = (st >> 3) & 1;
    const roof = pitched ? (FAR_ROOFS[(st >> 4) & 3] ?? 'clayRoof') : 'flatRoof';
    const out = wide.at(cx, cy);
    const place = frame([cx, cy, ground(cx, cy) - 1.5], yaw);
    const wallH = pitched ? Math.max(2.5, h - 1.4) + 1.5 : h + 1.5;
    out.box(wall, place, [0, 0, wallH / 2], [w, d, wallH]);
    if (pitched && Math.min(w, d) >= 4) {
      const rise = Math.min(2.6, Math.min(w, d) * 0.18);
      const top = wallH;
      const hw = w / 2, hd = d / 2;
      out.facing(roof, [place(-hw, -hd, top), place(hw, -hd, top), place(hw, 0, top + rise), place(-hw, 0, top + rise)], place(0, 0, top - 2));
      out.facing(roof, [place(hw, hd, top), place(-hw, hd, top), place(-hw, 0, top + rise), place(hw, 0, top + rise)], place(0, 0, top - 2));
      out.facing(wall, [place(hw, -hd, top), place(hw, hd, top), place(hw, 0, top + rise)], place(0, 0, top));
      out.facing(wall, [place(-hw, hd, top), place(-hw, -hd, top), place(-hw, 0, top + rise)], place(0, 0, top));
    } else {
      out.box(roof, place, [0, 0, wallH + 0.12], [w + 0.2, d + 0.2, 0.24]);
    }
  }

  tiles.push(...wide.list('poznan-far'));

  return { tiles, ground, bridgeHeight: bridgeProfiles[0].height, tramRoutes: data.tramRoutes };
}
