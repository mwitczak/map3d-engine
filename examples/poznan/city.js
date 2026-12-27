import { Buildings, Furniture, Land, Streets, Tracks } from '@map3d/city';
import { Tiles, clamp, field, frame, inside, insideArea, layCell, leaning, random, scatter, toSegment } from '@map3d/kit';
import { TREE, furnitureStyle, land as landStyle, pack, streetDetails } from './pack.js';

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

/** Metres from a place to the nearest edge of a carriageway, sidewalk or path. Negative on it. */
function pavedDistance(lists) {
  const pieces = lists.flat().flatMap(({ line, width, walks }) => line.slice(1).map((b, i) => {
    const half = width / 2 + Math.max(walks?.left ?? 0, walks?.right ?? 0), a = line[i];
    return { a, b, half, left: Math.min(a[0], b[0]) - half, right: Math.max(a[0], b[0]) + half, low: Math.min(a[1], b[1]) - half, high: Math.max(a[1], b[1]) + half };
  }));
  return (x, y) => pieces.reduce((best, { a, b, half, left, right, low, high }) => {
    if (left - x >= best || x - right >= best || low - y >= best || y - high >= best) return best;
    return Math.min(best, toSegment(x, y, a, b) - half);
  }, 40);
}

const FAR_WALLS = ['cream', 'ochre', 'terracotta', 'sandstone', 'sage', 'rose', 'paleGrey', 'brick'];
const FAR_ROOFS = ['clayRoof', 'slateRoof', 'copperRoof'];

export function districtGround(data) {
  const nearField = terrain(data.near);
  const farField = terrain(data.far);
  return (x, y) => {
    const near = Math.abs(x) <= data.near.half && Math.abs(y) <= data.near.half;
    const h = (near ? nearField : farField)(x, y);
    return Number.isFinite(h) ? h : 10;
  };
}

export function createCity(data, { separateBuildings = false } = {}) {
  const nx = data.near.half, ny = data.near.half;
  const fx = data.far.half, fy = data.far.half;
  const ground = districtGround(data);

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

  const keyHash = key => {
    let h = 2166136261;
    const s = String(key);
    for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
    return h >>> 0;
  };
  const preparedBuildings = separateBuildings ? [] : buildingBoxes.map(b => {
    const zs = b.outer.map(([x, y]) => ground(x, y));
    const maxZ = Math.max(...zs), minZ = Math.min(...zs);
    const kh = keyHash(b.key);
    const levels = b.levels ?? Math.max(1, Math.round((b.height ?? 10) / 3.4));
    const flat = !b.roof || b.roof.shape === 'flat' || (b.roof.assumed && levels >= 6);
    const nearStreet = distToLines(b.cx, b.cy, data.streets) < 28;
    const relief = {};
    if (b.windows !== false) {
      if (levels >= 2) relief.blindWalls = 'auto';
      if (!flat && levels >= 3 && levels <= 5) {
        relief.cornice = { depth: 0.30, height: 0.22, belts: true };
        relief.eaves = 0.36;
        if (b.kind === 'apartments' || ((!b.kind || b.kind === 'generic') && kh % 2 === 0)) {
          relief.balconies = { style: kh % 4 === 0 ? 'bay' : 'railing', every: 2, depth: 0.85 };
        }
        if (nearStreet) {
          relief.entrance = { canopy: true, steps: true };
          if (b.kind === 'retail' || kh % 3 === 0) relief.shopfront = { awnings: true, lit: true };
        }
        relief.roofDetails = { chimneys: true, dormers: true };
      } else if (flat && levels >= 3) {
        relief.cornice = { depth: 0.24, height: 0.20, parapet: 0.55, belts: levels <= 6 };
        if ((b.kind === 'apartments' || !b.kind || b.kind === 'generic') && levels <= 8 && kh % 2 === 0) {
          relief.balconies = { style: 'railing', every: 2, depth: 0.88 };
        }
        if (nearStreet) relief.entrance = { canopy: true, steps: true };
        if (b.kind === 'retail' && nearStreet) relief.shopfront = { awnings: true, lit: true };
        relief.roofDetails = {
          penthouses: true,
          hvac: true,
          skylights: b.kind === 'retail' || b.kind === 'office' || b.kind === 'university',
        };
      } else {
        if (!flat) relief.eaves = 0.38;
        if (nearStreet) relief.entrance = { canopy: true, steps: true };
        relief.roofDetails = { chimneys: true, dormers: false };
      }
    }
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
      ...relief,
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

  const land = new Land({ areas: data.areas ?? [], waterways: data.waterways ?? [] }, landStyle, { seed: 7 });
  const groundStreets = new Streets(
    {
      streets: data.streets,
      paths: data.paths,
      crossings: data.crossings,
      roundabouts: data.roundabouts ?? [],
      calming: data.calming ?? [],
      tunnels: data.tunnels ?? [],
    },
    { ...pack.streets, ...streetDetails }
  );
  const groundTrams = new Tracks({ tracks: data.trams }, pack.rail);
  const groundRails = new Tracks({ tracks: data.rails }, pack.rail);
  const furniture = new Furniture(
    {
      streets: data.streets,
      tracks: data.trams,
      barriers: data.barriers ?? [],
      planters: data.planters ?? [],
      lamps: data.lamps ?? [],
      signals: data.signals ?? [],
      stops: data.stops ?? [],
      benches: data.benches ?? [],
      bollards: data.bollards ?? [],
      racks: data.racks ?? [],
      signs: data.signs ?? [],
    },
    furnitureStyle
  );

  const pierFree = ([x, y], radius) =>
    distToLines(x, y, data.rails) > radius + 2.2 && !inBuilding(x, y, radius + 0.5);
  const mastFree = ([x, y]) =>
    !inBuilding(x, y, 0.8) && distToLines(x, y, data.streets) > 3.2;
  const furnitureFree = ([x, y]) =>
    !inBuilding(x, y, 0.7) && distToLines(x, y, data.rails) > 3.5 && distToLines(x, y, data.trams) > 2.2;

  const paved = pavedDistance([data.streets, data.paths]);
  const greens = data.areas.filter(a => ['park', 'meadow', 'forest'].includes(a.kind)).map(a => [a.outer, ...(a.holes ?? [])]);
  const hard = data.areas.filter(a => ['parking', 'yard', 'pavement'].includes(a.kind)).map(a => [a.outer, ...(a.holes ?? [])]);
  const within = areas => {
    const boxes = areas.map(rings => [0, 1].map(k => [Math.min(...rings[0].map(p => p[k])), Math.max(...rings[0].map(p => p[k]))]));
    return (x, y) => areas.some((rings, i) => {
      const [[left, right], [low, high]] = boxes[i];
      return x > left && x < right && y > low && y < high && insideArea(rings, x, y);
    });
  };
  const onGreen = within(greens), onHard = within(hard);
  const lawn = ([x, y], room) => onGreen(x, y) && !onHard(x, y) && paved(x, y) > room && !inBuilding(x, y, room)
    && distToLines(x, y, data.rails) > 5 && distToLines(x, y, data.trams) > 2.4;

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
      const meshes = land.meshes(id, { ground: tileGround });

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

      // Bridges if present in the core tile.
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
      meshes.push(...furniture.meshes(`${id}/furniture`, { ground: tileGround }));

      instances.push(
        ...groundTrams.masts(`${id}/tram-masts`, { ground: tileGround, off: allBridgeOutlines, free: mastFree, map: mapCorners }),
        ...groundRails.masts(`${id}/rail-masts`, {
          ground: tileGround,
          bridgesAbove: allBridgeOutlines,
          free: mastFree,
          map: mapCorners,
        }),
        ...furniture.instances(`${id}/furniture`, {
          ground: tileGround,
          free: furnitureFree,
          map: [[x0, y1], [x1, y0]],
          bridgesAbove: allBridgeOutlines,
        })
      );

      // Real OSM trees inside this tile, excluding buildings, carriageways and railway beds.
      for (let i = 0; i < treeList.length; i += 4) {
        const tx = treeList[i] / 10, ty = treeList[i + 1] / 10;
        if (tx < x0 || tx >= x1 || ty < y0 || ty >= y1) continue;
        if (inBuilding(tx, ty, 0.8) || distToLines(tx, ty, data.rails) < 4 || distToLines(tx, ty, data.streets) < 2.5) continue;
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

      // Grass along the paths and streets through the parks. Steep ground has its own colour.
      let plants = 0;
      const grow = (model, x, y, yaw, size, tall = size) => instances.push({
        id: `${id}/green/${plants++}`, model, at: [x, y, ground(x, y) - 0.02], yaw, scale: [size, size, tall], variation: 0, tilt: leaning(ground, x, y, yaw, 2),
      });
      const steep = (x, y) => Math.hypot(ground(x + 2, y) - ground(x - 2, y), ground(x, y + 2) - ground(x, y - 2)) / 4 > 0.2;
      const verge = ([x, y], room) => paved(x, y) < 9 && !steep(x, y) && lawn([x, y], room);
      for (const { model, at: [x, y], yaw, scale: [size] } of scatter({
        box: [x0, y0, x1, y1], spacing: 1.75, jitter: 0.6, seed: 31, free: verge,
        kinds: [1, 2].map(i => ({ model: `turf${i}`, scale: [0.9, 1.2], room: 0.75 })),
      })) grow(model, x, y, yaw, size, size * (paved(x, y) < 1.6 ? 0.7 : 1));
      // Mowers leave a ring around the trunks, where weeds and wild grass stay.
      const wild = random(41 + tiles.length);
      for (const { model, at: [x, y] } of instances.filter(i => i.id.startsWith(`${id}/tree/`))) {
        if (!lawn([x, y], 0.8) || steep(x, y)) continue;
        for (let k = 0; k < 4; k++) {
          const turn = wild() + k * 1.57, out = 0.45 + 0.4 * wild(), kind = wild();
          grow(kind < 0.6 ? 'rough1' : kind < 0.85 ? 'weeds1' : /pine|spruce/.test(model) ? 'fern1' : 'weeds1', x + Math.cos(turn) * out, y + Math.sin(turn) * out, wild() * 6.28, 0.7 + 0.4 * wild());
        }
      }

      // Embankment shrubs along grassy railway slopes.
      let shrubIdx = 0;
      for (let sy = y0 + 5; sy < y1; sy += 9) {
        for (let sx = x0 + 5; sx < x1; sx += 9) {
          const jitterX = sx + Math.sin(sx * 0.37 + sy * 0.71) * 3.2;
          const jitterY = sy + Math.cos(sx * 0.53 - sy * 0.29) * 3.2;
          const dRail = distToLines(jitterX, jitterY, data.rails);
          if (dRail < 10 || dRail > 22) continue;
          if (inBuilding(jitterX, jitterY, 1.5) || distToLines(jitterX, jitterY, data.streets) < 6) continue;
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
          // Brambles and tall grass close the gaps under them.
          for (let k = 0; k < 3; k++) {
            const turn = h * 40 + k * 2.1, px = jitterX + Math.cos(turn) * 1.5 * sc, py = jitterY + Math.sin(turn) * 1.5 * sc;
            if (paved(px, py) > 0.8 && !inBuilding(px, py, 0.8)) grow(k ? 'bramble1' : 'tallGrass1', px, py, turn, 0.8 + h);
          }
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
    layCell(
      wide.at(cx, cy),
      [[x, y], [x + cellSize, y], [x + cellSize, y + cellSize], [x, y + cellSize]].map(([a, b]) => [a, b, ground(a, b)]),
      (px, py) => coverMat[coverAt(px, py)] ?? 'urban',
      ['water']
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

  return { tiles, ground, bridgeHeight: bridgeProfiles[0]?.height ?? ground, tramRoutes: data.tramRoutes };
}
