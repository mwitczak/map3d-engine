import { Buildings, Streets, Tracks } from '@map3d/city';
import { Tiles, clamp, field, inside } from '@map3d/kit';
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
    const line = item.line;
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

  // Set base and foot heights on every building from the NMT ground along its footprint.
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

  // Linear deck elevation profile for the Most Uniwersytecki viaduct over the railway cutting.
  const { westX, westZ, eastX, eastZ } = data.bridge.span;
  const deckSlope = (eastZ - westZ) / (eastX - westX);
  const bridgeHeight = x => westZ + deckSlope * (clamp(x, westX, eastX) - westX);

  const groundStreets = new Streets(
    { streets: data.streets, paths: data.paths, crossings: data.crossings },
    pack.streets
  );
  const bridgeStreets = new Streets(
    { streets: data.bridge.streets, paths: data.bridge.paths, crossings: [] },
    pack.streets
  );
  const groundTrams = new Tracks({ tracks: data.trams }, pack.rail);
  const bridgeTrams = new Tracks({ tracks: data.bridge.trams }, pack.rail);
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

      // Terrain surface triangles matching Ground's NW-to-SE diagonal; subdivide cells near parks for crisp lawns.
      const groundVerts = [], groundIdx = [], parkVerts = [], parkIdx = [];
      const emitCell = (ax, ay, az, bx, by, bz, cx, cy, cz, dx, dy, dz, isGreen) => {
        const verts = isGreen ? parkVerts : groundVerts;
        const idx = isGreen ? parkIdx : groundIdx;
        const k = verts.length;
        verts.push([ax, ay, az], [cx, cy, cz], [dx, dy, dz], [bx, by, bz]);
        idx.push(k, k + 1, k + 2, k, k + 2, k + 3);
      };
      const bilerp = (nw, ne, sw, se, u, v) =>
        u >= v
          ? nw[2] + u * (ne[2] - nw[2]) + v * (se[2] - ne[2])
          : nw[2] + v * (sw[2] - nw[2]) + u * (se[2] - sw[2]);
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          const nw = points[r * (cols + 1) + c];
          const ne = points[r * (cols + 1) + c + 1];
          const sw = points[(r + 1) * (cols + 1) + c];
          const se = points[(r + 1) * (cols + 1) + c + 1];
          if (touchesPark(nw[0], se[1], se[0], nw[1])) {
            const sub = 4;
            for (let sj = 0; sj < sub; sj++) {
              const v0 = sj / sub, v1 = (sj + 1) / sub;
              const yA = nw[1] + v0 * (sw[1] - nw[1]), yB = nw[1] + v1 * (sw[1] - nw[1]);
              for (let si = 0; si < sub; si++) {
                const u0 = si / sub, u1 = (si + 1) / sub;
                const xA = nw[0] + u0 * (ne[0] - nw[0]), xB = nw[0] + u1 * (ne[0] - nw[0]);
                const mx = (xA + xB) / 2, my = (yA + yB) / 2;
                emitCell(
                  xA, yA, bilerp(nw, ne, sw, se, u0, v0),
                  xB, yA, bilerp(nw, ne, sw, se, u1, v0),
                  xA, yB, bilerp(nw, ne, sw, se, u0, v1),
                  xB, yB, bilerp(nw, ne, sw, se, u1, v1),
                  inPark(mx, my)
                );
              }
            }
          } else {
            emitCell(nw[0], nw[1], nw[2], ne[0], ne[1], ne[2], sw[0], sw[1], sw[2], se[0], se[1], se[2], false);
          }
        }
      }
      if (groundIdx.length) meshes.push({ id: `${id}/ground`, material: 'ground', vertices: groundVerts, indices: groundIdx });
      if (parkIdx.length) meshes.push({ id: `${id}/park`, material: 'park', vertices: parkVerts, indices: parkIdx });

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
      meshes.push(...groundStreets.meshes(id, { ground: tileGround, joints: data.bridge.joints }));

      // Most Uniwersytecki bridge deck, parapets and piers.
      const bridgeOpts = {
        ground: tileGround,
        height: bridgeHeight,
        joints: data.bridge.joints,
        style: pack.bridges,
        piers: { free: pierFree, map: mapCorners },
      };
      const bridgeMeshes = bridgeStreets.bridge(`${id}/bridge`, bridgeOpts);
      meshes.push(...bridgeMeshes);
      const bridgeOutline = bridgeStreets.outline({ ground: tileGround, joints: data.bridge.joints });

      // Tram tracks on ground and on bridge, plus railway tracks in cutting.
      meshes.push(...groundTrams.meshes(`${id}/trams`, { ground: tileGround, off: bridgeOutline }));
      meshes.push(...bridgeTrams.meshes(`${id}/bridge-trams`, {
        ground: tileGround,
        raised: { height: bridgeHeight },
        on: bridgeOutline,
      }));
      meshes.push(...groundRails.meshes(`${id}/rails`, { ground: tileGround, bridgesAbove: bridgeOutline }));

      const instances = [
        ...groundTrams.masts(`${id}/tram-masts`, { ground: tileGround, off: bridgeOutline, free: mastFree, map: mapCorners }),
        ...bridgeTrams.masts(`${id}/bridge-tram-masts`, {
          ground: tileGround,
          raised: { height: bridgeHeight },
          map: mapCorners,
        }),
        ...groundRails.masts(`${id}/rail-masts`, {
          ground: tileGround,
          bridgesAbove: bridgeOutline,
          free: mastFree,
          map: mapCorners,
        }),
      ];

      // Real OSM trees inside this tile, excluding buildings, carriageways and railway beds.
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

      tiles.push({ id, meshes: meshes.filter(m => m.indices.length), instances });
    }
  }

  // Far surround ring from [-fx, fx] x [-fy, fy] outside the core square.
  const wide = new Tiles(1100);
  const farStep = data.far.cell;
  for (let y = -fy; y < fy; y += farStep) {
    for (let x = -fx; x < fx; x += farStep) {
      const cx = x + farStep / 2, cy = y + farStep / 2;
      if (Math.abs(cx) < nx && Math.abs(cy) < ny) continue;
      const mat = Math.sin(cx * 0.011 + cy * 0.008) > 0.25 ? 'ground' : 'meadow';
      wide.at(cx, cy).polygon(mat, [[x, y], [x + farStep, y], [x + farStep, y + farStep], [x, y + farStep]].map(([a, b]) => [a, b, ground(a, b)]));
      if (Math.abs(cx) > nx + 40 || Math.abs(cy) > ny + 40) {
        const h = Math.sin(cx * 0.037 + cy * 0.023);
        if (h > 0.55) {
          wide.plant(h > 0.8 ? 'grovePine' : 'groveBroad', [cx, cy, ground(cx, cy) - 0.4], (cx + cy) * 0.1, [1.1, 1.1, 0.75]);
        }
      }
    }
  }
  tiles.push(...wide.list('poznan-far'));

  return { tiles, ground, bridgeHeight, tramRoutes: data.tramRoutes };
}
