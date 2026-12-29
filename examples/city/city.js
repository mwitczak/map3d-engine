import { Furniture, Land, Streets, Tracks, panelText, streetDecals, streetWear } from '@map3d/city';
import { Obstacles, SpatialIndex, Tiles, bounds, clamp, field, frame, fromBase64, inside, insideArea, layCell, leaning, polyline, random, scatter, toLine, toSegment } from '@map3d/kit';
import { TREE, furnitureStyle, land as landStyle, roadPack } from './pack.js';
import { roadPlan } from './sites.js';
import { placeSigns } from './signs.js';
import { roadMaterials } from './paving.js';

const surveyArea = 'poznan';

const terrain = ({ half, cell, columns, rows, heights }) => {
  const sample = field({
    half: [half, half],
    cell,
    columns: columns + 1,
    rows: rows + 1,
    values: Float32Array.from(fromBase64(heights, Int16Array), v => (v === -32768 ? NaN : v / 50)),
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

function lineDistance(list, cell = 32) {
  const index = new SpatialIndex(cell);
  const all = [];
  for (let i = 0; i < list.length; i++) {
    const line = list[i].line ?? list[i].pts;
    for (let j = 1; j < line.length; j++) {
      const a = line[j - 1], b = line[j];
      const minX = a[0] < b[0] ? a[0] : b[0], maxX = a[0] > b[0] ? a[0] : b[0];
      const minY = a[1] < b[1] ? a[1] : b[1], maxY = a[1] > b[1] ? a[1] : b[1];
      const seg = { a, b, minX, minY, maxX, maxY };
      index.add(seg, [minX, minY, maxX, maxY]);
      all.push(seg);
    }
  }
  return (x, y, limit = Infinity) => {
    const items = Number.isFinite(limit) ? index.near(x, y, limit) : all;
    let best = limit;
    for (let i = 0; i < items.length; i++) {
      const s = items[i];
      if (s.minX - x >= best || x - s.maxX >= best || s.minY - y >= best || y - s.maxY >= best) continue;
      const d = toSegment(x, y, s.a, s.b);
      if (d < best) best = d;
    }
    return best;
  };
}

function pavedDistance(lists) {
  const index = new SpatialIndex(24);
  for (let l = 0; l < lists.length; l++) {
    const list = lists[l];
    for (let i = 0; i < list.length; i++) {
      const { line, width, walks } = list[i];
      const half = width / 2 + Math.max(walks?.left ?? 0, walks?.right ?? 0);
      for (let j = 1; j < line.length; j++) {
        const a = line[j - 1], b = line[j];
        const left = (a[0] < b[0] ? a[0] : b[0]) - half;
        const right = (a[0] > b[0] ? a[0] : b[0]) + half;
        const low = (a[1] < b[1] ? a[1] : b[1]) - half;
        const high = (a[1] > b[1] ? a[1] : b[1]) + half;
        index.add({ a, b, half, left, right, low, high }, [left, low, right, high]);
      }
    }
  }
  return (x, y, limit = 40) => {
    const items = index.near(x, y, limit);
    let best = limit;
    for (let i = 0; i < items.length; i++) {
      const p = items[i];
      if (p.left - x >= best || x - p.right >= best || p.low - y >= best || y - p.high >= best) continue;
      const d = toSegment(x, y, p.a, p.b) - p.half;
      if (d < best) best = d;
    }
    return best;
  };
}

const FAR_WALLS = ['cream', 'ochre', 'terracotta', 'sandstone', 'sage', 'rose', 'paleGrey', 'brick'];
const FAR_ROOFS = ['clayRoof', 'slateRoof', 'copperRoof'];

function farWindows(lamps, occupied, place, w, d, yaw, height, pick) {
  if (height < 2.5 || w * d < 30) return;
  const floors = Math.max(1, Math.round(height / 3.2));
  for (let side = 0; side < 4; side++) {
    const alongX = side % 2 === 1;
    const length = alongX ? w : d;
    const bays = Math.floor(length / 3.5);
    const cells = bays * floors;
    const count = Math.min(3, Math.floor(0.055 * cells + pick()));
    const face = (side < 2 ? 1 : -1) * (0.5 * (alongX ? d : w) + 0.08);
    for (let i = 0; i < count; i++) {
      const start = Math.floor(i * cells / count);
      const end = Math.floor((i + 1) * cells / count);
      const cell = start + Math.floor(pick() * (end - start));
      const lateral = length * ((cell % bays + 0.5) / bays - 0.5);
      const z = 1.5 + height * (Math.floor(cell / bays) + 0.5) / floors;
      const at = alongX ? place(lateral, face, z) : place(face, lateral, z);
      const key = at.join(',');
      if (occupied.has(key)) continue;
      occupied.add(key);
      lamps.push({ at, material: 'litGlass', facing: yaw + side * Math.PI / 2 });
    }
  }
}

export function districtGround(data) {
  const nearField = terrain(data.near);
  const farField = terrain(data.far);
  return (x, y) => {
    const near = Math.abs(x) <= data.near.half && Math.abs(y) <= data.near.half;
    const h = (near ? nearField : farField)(x, y);
    return Number.isFinite(h) ? h : 10;
  };
}

export function keyHash(key) {
  let h = 2166136261;
  const s = String(key);
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

export function createCity(data, tier = 'medium') {
  const { pack, roads: profile } = roadPack(tier);
  const kit = { Obstacles, SpatialIndex, bounds, toSegment };
  const nx = data.near.half, ny = data.near.half;
  const fx = data.far.half, fy = data.far.half;
  const ground = districtGround(data);

  const buildingIndex = new SpatialIndex(32);
  for (let i = 0; i < data.buildings.length; i++) {
    const outer = data.buildings[i].outer;
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (let j = 0; j < outer.length; j++) {
      const q = outer[j];
      if (q[0] < minX) minX = q[0];
      if (q[0] > maxX) maxX = q[0];
      if (q[1] < minY) minY = q[1];
      if (q[1] > maxY) maxY = q[1];
    }
    buildingIndex.add({ outer, minX, maxX, minY, maxY }, [minX, minY, maxX, maxY]);
  }
  const inBuilding = (x, y, pad = 0) => {
    const near = buildingIndex.near(x, y, pad);
    const padSq = pad * pad;
    for (let i = 0; i < near.length; i++) {
      const b = near[i];
      if (x < b.minX - pad || x > b.maxX + pad || y < b.minY - pad || y > b.maxY + pad) continue;
      if (inside(b.outer, x, y) || (pad > 0 && distSqToPoly(x, y, b.outer) < padSq)) return true;
    }
    return false;
  };
  const railDist = lineDistance(data.rails, 32);
  const tramDist = lineDistance(data.trams, 32);
  const streetDist = lineDistance(data.streets, 24);
  const farRoadDist = lineDistance(data.farRoads, 64);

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
  const pave = roadMaterials(data.streets, Object.fromEntries(data.streets.filter(s => s.paved === false).map(s => [s.key, 'ground'])));
  const plan = roadPlan(kit, {
    streets: data.streets,
    paths: data.paths,
    crossings: data.crossings,
    roundabouts: data.roundabouts ?? [],
    calming: data.calming ?? [],
    tunnels: data.tunnels ?? [],
  }, { ways: data.roadTags, signs: data.signs }, profile);
  const groundStreets = new Streets(plan.network, profile.streets);
  const groundTrams = new Tracks({ tracks: data.trams }, pack.rail);
  const groundRails = new Tracks({ tracks: data.rails }, pack.rail);
  const furniture = new Furniture(
    {
      streets: plan.network.streets,
      tracks: data.trams,
      barriers: data.barriers ?? [],
      planters: data.planters ?? [],
      lamps: data.lamps ?? [],
      signals: data.signals ?? [],
      stops: data.stops ?? [],
      benches: data.benches ?? [],
      bollards: data.bollards ?? [],
      racks: data.racks ?? [],
    },
    furnitureStyle
  );

  const pierFree = ([x, y], radius) =>
    railDist(x, y, radius + 2.3) > radius + 2.2 && !inBuilding(x, y, radius + 0.5);
  const mastFree = ([x, y]) =>
    !inBuilding(x, y, 0.8) && streetDist(x, y, 3.3) > 3.2;
  const furnitureFree = ([x, y]) =>
    !inBuilding(x, y, 0.7) && railDist(x, y, 3.6) > 3.5 && tramDist(x, y, 2.3) > 2.2;

  const paved = pavedDistance([plan.network.streets, plan.network.paths]);
  const greens = data.areas.filter(a => ['park', 'meadow', 'forest'].includes(a.kind)).map(a => [a.outer, ...(a.holes ?? [])]);
  const hard = data.areas.filter(a => ['parking', 'yard', 'pavement'].includes(a.kind)).map(a => [a.outer, ...(a.holes ?? [])]);
  const within = areas => {
    const index = new SpatialIndex(48);
    for (let i = 0; i < areas.length; i++) {
      const rings = areas[i], outer = rings[0];
      let left = Infinity, right = -Infinity, low = Infinity, high = -Infinity;
      for (let j = 0; j < outer.length; j++) {
        const p = outer[j];
        if (p[0] < left) left = p[0];
        if (p[0] > right) right = p[0];
        if (p[1] < low) low = p[1];
        if (p[1] > high) high = p[1];
      }
      index.add({ rings, left, right, low, high }, [left, low, right, high]);
    }
    return (x, y) => {
      const near = index.near(x, y, 0);
      for (let i = 0; i < near.length; i++) {
        const a = near[i];
        if (x > a.left && x < a.right && y > a.low && y < a.high && insideArea(a.rings, x, y)) return true;
      }
      return false;
    };
  };
  const onGreen = within(greens), onHard = within(hard);
  const lawn = ([x, y], room) => onGreen(x, y) && !onHard(x, y) && paved(x, y) > room && !inBuilding(x, y, room)
    && railDist(x, y, 5.1) > 5 && tramDist(x, y, 2.5) > 2.4;

  const step = data.near.cell;
  const tiles = [], decals = [], core = [], decks = [];
  const treeList = fromBase64(data.trees, Int16Array);
  const mapCorners = [[-nx, ny], [nx, -ny]];

  for (const [qx, x0, x1] of [['w', -nx, 0], ['e', 0, nx]]) {
    for (const [qy, y0, y1] of [['s', -ny, 0], ['n', 0, ny]]) {
      const id = `${surveyArea}/${qx}${qy}`;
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

      const roads = pave(groundStreets.meshes(id, { ground: tileGround, joints: allJoints, onCrossing: plan.onCrossing }));
      const worn = streetWear(roads, { tier, seed: 7, asphalt: 'asphalt', paving: ['sidewalk'],
        ground: meshes.filter(m => ['park', 'meadow', 'forest', 'embankment', 'soil'].includes(m.material)) });
      meshes.push(...worn.meshes);
      decals.push(...worn.decals);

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

      for (let i = 0; i < treeList.length; i += 4) {
        const tx = treeList[i] / 10, ty = treeList[i + 1] / 10;
        if (tx < x0 || tx >= x1 || ty < y0 || ty >= y1) continue;
        if (inBuilding(tx, ty, 0.8) || railDist(tx, ty, 4.1) < 4 || streetDist(tx, ty, 2.6) < 2.5) continue;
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

      let plants = 0;
      const grow = (model, x, y, yaw, size, tall = size) => instances.push({
        id: `${id}/green/${plants++}`, model, at: [x, y, ground(x, y) - 0.02], yaw, scale: [size, size, tall], variation: 0, tilt: leaning(ground, x, y, yaw, 2),
      });
      const steep = (x, y) => Math.hypot(ground(x + 2, y) - ground(x - 2, y), ground(x, y + 2) - ground(x, y - 2)) / 4 > 0.2;
      const verge = ([x, y], room) => {
        if (!onGreen(x, y) || onHard(x, y)) return false;
        const d = paved(x, y, 9);
        return d < 9 && d > room && !steep(x, y) && !inBuilding(x, y, room)
          && railDist(x, y, 5.1) > 5 && tramDist(x, y, 2.5) > 2.4;
      };
      for (const { model, at: [x, y], yaw, scale: [size] } of scatter({
        box: [x0, y0, x1, y1], spacing: 1.75, jitter: 0.6, seed: 31, free: verge,
        kinds: [1, 2].map(i => ({ model: `turf${i}`, scale: [0.9, 1.2], room: 0.75 })),
      })) grow(model, x, y, yaw, size, size * (paved(x, y, 1.6) < 1.6 ? 0.7 : 1));
      const wild = random(41 + tiles.length);
      for (const { model, at: [x, y] } of instances.filter(i => i.id.startsWith(`${id}/tree/`))) {
        if (!lawn([x, y], 0.8) || steep(x, y)) continue;
        for (let k = 0; k < 4; k++) {
          const turn = wild() + k * 1.57, out = 0.45 + 0.4 * wild(), kind = wild();
          grow(kind < 0.6 ? 'rough1' : kind < 0.85 ? 'weeds1' : /pine|spruce/.test(model) ? 'fern1' : 'weeds1', x + Math.cos(turn) * out, y + Math.sin(turn) * out, wild() * 6.28, 0.7 + 0.4 * wild());
        }
      }

      let shrubIdx = 0;
      for (let sy = y0 + 5; sy < y1; sy += 9) {
        for (let sx = x0 + 5; sx < x1; sx += 9) {
          const jitterX = sx + Math.sin(sx * 0.37 + sy * 0.71) * 3.2;
          const jitterY = sy + Math.cos(sx * 0.53 - sy * 0.29) * 3.2;
          const dRail = railDist(jitterX, jitterY, 22.1);
          if (dRail < 10 || dRail > 22) continue;
          if (inBuilding(jitterX, jitterY, 1.5) || streetDist(jitterX, jitterY, 6.1) < 6) continue;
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
          for (let k = 0; k < 3; k++) {
            const turn = h * 40 + k * 2.1, px = jitterX + Math.cos(turn) * 1.5 * sc, py = jitterY + Math.sin(turn) * 1.5 * sc;
            if (paved(px, py, 0.85) > 0.8 && !inBuilding(px, py, 0.8)) grow(k ? 'bramble1' : 'tallGrass1', px, py, turn, 0.8 + h);
          }
        }
      }

      const tile = { id, meshes: meshes.filter(m => m.indices.length), instances };
      decks.push(...allBridgeOutlines);
      core.push({ tile, bounds: [[x0, y0], [x1, y1]] });
      tiles.push(tile);
    }
  }
  const postGround = (x, y) => {
    const west = Math.floor(x / step) * step, south = Math.floor(y / step) * step;
    const u = (x - west) / step, v = (y - south) / step;
    const se = ground(west + step, south), nw = ground(west, south + step);
    return u + v <= 1 ? ground(west, south) * (1 - u - v) + se * u + nw * v :
      ground(west + step, south + step) * (u + v - 1) + se * (1 - v) + nw * (1 - u);
  };
  placeSigns(kit, panelText, plan, profile, {
    ...data, trees: [], tracks: [...data.trams, ...data.rails], rail: pack.rail, decks,
  }, core, postGround);

  const wideSize = 1100;
  const wide = new Tiles(wideSize);
  const farArea = surveyArea + '-far';
  const lamps = new Map();
  const pointsAt = (x, y) => {
    const id = `${farArea}/${Math.floor(x / wideSize)}:${Math.floor(y / wideSize)}`;
    if (!lamps.has(id)) lamps.set(id, []);
    return lamps.get(id);
  };
  const coverBytes = fromBase64(data.far.cover);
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
      if (farRoadDist(cx, cy, 7.1) > 7) {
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

  const outerHeads = new Obstacles(32);
  for (const road of data.farRoads) {
    const hw = road.w / 2;
    const pts = road.pts;
    let next = 16;
    for (let i = 1; i < pts.length; i++) {
      const [ax, ay] = pts[i - 1], [bx, by] = pts[i];
      const len = Math.hypot(bx - ax, by - ay);
      if (len < 1) continue;
      const nxv = (-(by - ay) / len) * hw, nyv = ((bx - ax) / len) * hw;
      for (; next < len; next += 32) {
        const x = ax + (bx - ax) * next / len + 0.8 * nxv;
        const y = ay + (by - ay) * next / len + 0.8 * nyv;
        if ((Math.abs(x) < nx + 8 && Math.abs(y) < ny + 8) || coverAt(x, y) !== 0) continue;
        if (!outerHeads.free(x, y, furnitureStyle.lampDedupe)) continue;
        outerHeads.circle([x, y], 0);
        const major = road.w >= 9;
        pointsAt(x, y).push({ at: [x, y, ground(x, y) + (major ? 7 : 6)], material: major ? 'avenueLed' : 'lampSodium' });
      }
      next -= len;
      if (Math.abs((ax + bx) / 2) < nx - 4 && Math.abs((ay + by) / 2) < ny - 4) continue;
      const out = wide.at((ax + bx) / 2, (ay + by) / 2);
      out.polygon('asphalt', [
        [ax - nxv, ay - nyv, ground(ax - nxv, ay - nyv) + 0.18],
        [bx - nxv, by - nyv, ground(bx - nxv, by - nyv) + 0.18],
        [bx + nxv, by + nyv, ground(bx + nxv, by + nyv) + 0.18],
        [ax + nxv, ay + nyv, ground(ax + nxv, ay + nyv) + 0.18],
      ]);
    }
  }

  // Distant building data from OpenStreetMap and GUGiK.
  const farB = fromBase64(data.farBuildings, Int16Array);
  const occupiedWindows = new Set();
  for (let i = 0; i < farB.length; i += 7) {
    const cx = farB[i] / 2, cy = farB[i + 1] / 2;
    const w = farB[i + 2] / 4, d = farB[i + 3] / 4;
    const yaw = farB[i + 4] / 1000, h = farB[i + 5] / 10, st = farB[i + 6];
    const wall = FAR_WALLS[st & 7];
    const pitched = (st >> 3) & 1;
    const roof = pitched ? (FAR_ROOFS[(st >> 4) & 3] ?? 'clayRoof') : 'flatRoof';
    const out = wide.at(cx, cy);
    const place = frame([cx, cy, ground(cx, cy) - 1.5], yaw);
    const wallH = pitched ? Math.max(2.5, h - 1.4) + 1.5 : h + 1.5;
    out.box(wall, place, [0, 0, wallH / 2], [w, d, wallH]);
    farWindows(pointsAt(cx, cy), occupiedWindows, place, w, d, yaw, wallH - 1.5, random(keyHash(`${cx}:${cy}`)));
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

  for (const tile of wide.list(farArea)) {
    if (lamps.has(tile.id)) tile.lamps = lamps.get(tile.id);
    tiles.push(tile);
  }

  const tramRoutes = data.tramRoutes.map(route => polyline(route, { incoming: true }));
  return { tiles, decals: frame => streetDecals(decals, frame), ground, bridgeHeight: bridgeProfiles[0]?.height ?? ground, tramRoutes };
}
