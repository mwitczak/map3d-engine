import { Tiles, clamp, field, frame, fromBase64, house, inside, layCell, leaning, levelled, mix, noise, random, refine, shoreField, step, toSegment } from '@map3d/kit';
import { TREE } from './pack.js';
import { groupPlants } from '../viewer/vegetation.js';

const terrain = ({ heights, ...grid }) => field({ ...grid, values: Float32Array.from(fromBase64(heights, Int16Array), v => v === -32768 ? NaN : v / 50) });

const GROUND_STEP = 5;
const lakeDepth = distance => clamp(-0.22 * distance, -7, 7);

function lakeFloor([halfWidth, halfHeight], shore, spacing) {
  const columns = 1 + 2 * halfWidth / spacing, rows = 1 + 2 * halfHeight / spacing;
  const depth = new Array(columns * rows), exposure = new Array(depth.length);
  for (let r = 0; r < rows; r++) for (let c = 0; c < columns; c++) {
    const i = r * columns + c, d = lakeDepth(shore(c * spacing - halfWidth, r * spacing - halfHeight));
    depth[i] = Math.round(d * 100) / 100;
    exposure[i] = Math.round(step(2, 7, d) * 100) / 100;
  }
  return { origin: [-halfWidth, -halfHeight], columnStep: [spacing, 0], columns, rows, depth, exposure, bounded: true };
}

export function createLandscape(data, compact = false, phone = compact) {
  const next = random(20), vary = noise(5);
  const [nx, ny] = data.near.half, [fx, fy] = data.far.half;
  const coasts = [data.island, ...data.islets];
  const nearShore = shoreField({ land: coasts, lake: data.lake, half: [nx, ny], cell: 4, reach: 90 }), farShore = shoreField({ land: coasts, lake: data.lake, half: [fx, fy], cell: data.far.cell, reach: 120 });
  const nearHeight = terrain(data.near), farHeight = terrain(data.far);
  const isNear = (x, y) => Math.abs(x) <= nx && Math.abs(y) <= ny;
  const shore = (x, y) => isNear(x, y) ? nearShore(x, y) : farShore(x, y);
  const exact = (x, y) => {
    const d = shore(x, y), h = (isNear(x, y) ? nearHeight : farHeight)(x, y);
    if (d < 0) return -lakeDepth(d);
    return mix(0.05, Math.max(0.35, Number.isFinite(h) ? h : 6), step(0, 9, d));
  };
  // Sample the coarser inland surface on the fine grid through the
  // transition. The two sides of each shared edge then have equal heights.
  const pitchInland = phone ? 2 * GROUND_STEP : GROUND_STEP;
  const inland = levelled(exact, pitchInland);
  const flat = phone ? levelled((x, y) => {
    const d = nearShore(x, y);
    if (d >= 36) return inland(x, y);
    return d <= 20 ? exact(x, y) : mix(exact(x, y), inland(x, y), step(20, 36, d));
  }, GROUND_STEP) : inland;
  const ground = (x, y) => isNear(x, y) ? flat(x, y) : exact(x, y);
  const boxes = data.areas.map(a => {
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (let i = 0; i < a.points.length; i++) {
      const p = a.points[i];
      if (p[0] < minX) minX = p[0];
      if (p[0] > maxX) maxX = p[0];
      if (p[1] < minY) minY = p[1];
      if (p[1] > maxY) maxY = p[1];
    }
    return { ...a, minX, maxX, minY, maxY };
  });
  const hasArea = (list, x, y) => {
    for (let i = 0; i < list.length; i++) {
      const a = list[i];
      if (x > a.minX && x < a.maxX && y > a.minY && y < a.maxY && inside(a.points, x, y)) return true;
    }
    return false;
  };
  const reedBoxes = boxes.filter(a => a.kind === 'reedbed');
  const marshBoxes = boxes.filter(a => a.kind === 'reedbed' || a.kind === 'wet_meadow');
  const woodBoxes = boxes.filter(a => a.kind === 'wood');
  const woodScrubBoxes = boxes.filter(a => a.kind === 'wood' || a.kind === 'scrub');
  const grassBoxes = boxes.filter(a => a.kind === 'grassland');
  const yardBoxes = boxes.filter(a => a.kind === 'grassland' || a.kind === 'residential' || a.kind === 'farmyard');
  const reedy = marshBoxes;
  const roofBoxes = data.buildings.map(ring => {
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (let i = 0; i < ring.length; i++) {
      const p = ring[i];
      if (p[0] < minX) minX = p[0];
      if (p[0] > maxX) maxX = p[0];
      if (p[1] < minY) minY = p[1];
      if (p[1] > maxY) maxY = p[1];
    }
    return { ring, minX, maxX, minY, maxY };
  });
  const inRoof = (x, y) => {
    for (let i = 0; i < roofBoxes.length; i++) {
      const r = roofBoxes[i];
      if (x >= r.minX && x <= r.maxX && y >= r.minY && y <= r.maxY && inside(r.ring, x, y)) return true;
    }
    return false;
  };

  const tiles = new Tiles(phone ? 240 : 170), wide = new Tiles(phone ? 1500 : 1000);
  const square = (x, y, w, height, h = w) => [[x, y], [x + w, y], [x + w, y + h], [x, y + h]].map(([a, b]) => [a, b, height(a, b)]);
  const known = kind => {
    const places = new Map();
    return (x, y) => {
      const key = x + ':' + y;
      if (!places.has(key)) places.set(key, kind(x, y));
      return places.get(key);
    };
  };
  const cover = known((x, y) => {
    const d = nearShore(x, y);
    return d < -3 ? 'bed' : d < 0.5 ? 'shore' : d < 1.5 + 3 * vary(x / 22, y / 22) && vary(x / 70, y / 70) > 0.12 ? 'sand'
      : hasArea(marshBoxes, x, y) ? 'marsh'
        : hasArea(woodBoxes, x, y) && !hasArea(grassBoxes, x, y) ? 'forestFloor'
          : hasArea(yardBoxes, x, y) ? (vary(x / 60, y / 60) > 0.05 ? 'meadow' : 'grass') : 'forestFloor';
  });

  refine({ minX: -nx, minY: -ny, maxX: nx, maxY: ny, step: pitchInland },
    (x, y, size) => {
      const d = nearShore(x + size / 2, y + size / 2);
      if (size > GROUND_STEP) return d >= -32 && d < 48;
      return d >= -24 && size > (compact ? 2.5 : 1.5) && Math.abs(d) < size * 1.1;
    },
    (x, y, size) => {
      const cx = x + size / 2, cy = y + size / 2;
      if (nearShore(cx, cy) < -24) return;
      layCell(tiles.at(cx, cy), square(x, y, size, ground), cover);
    });
  const canopy = fromBase64(data.far.canopy), cell = data.far.cell;
  const wooded = (x, y) => canopy[clamp(Math.round((y + fy) / cell), 0, data.far.rows - 1) * data.far.columns + clamp(Math.round((x + fx) / cell), 0, data.far.columns - 1)];
  const farCover = known((x, y) => farShore(x, y) < -4 ? 'bed' : wooded(x, y) > 5 ? 'forestFloor' : vary(x / 240, y / 240) > 0 ? 'meadow' : 'grass');
  // Double the pitch outside the inner shore without skipping a seam vertex.
  const pitch = (p, half, edge) => compact && (p < -edge - cell || p >= edge) && p + 2 * cell <= half ? 2 * cell : cell;
  for (let y = -fy; y < fy; y += pitch(y, fy, ny)) for (let x = -fx; x < fx; x += pitch(x, fx, nx)) {
    const w = pitch(x, fx, nx), h = pitch(y, fy, ny), cx = x + w / 2, cy = y + h / 2;
    if (Math.abs(cx) < nx && Math.abs(cy) < ny) continue;
    if (farShore(cx, cy) < -40) continue;
    layCell(wide.at(cx, cy), square(x, y, w, ground, h), farCover);
  }

  const list = fromBase64(data.trees, Int16Array), roofs = data.buildings, woods = ['beech1', 'beech2', 'beech3', 'oak1', 'oak2'];
  let count = 0;
  for (let i = 0; i < list.length; i += 3) {
    const x = list[i] / 10 + (next() - 0.5) * 0.8, y = list[i + 1] / 10 + (next() - 0.5) * 0.8, tall = list[i + 2] / 50;
    const d = nearShore(x, y);
    if (d < 0.5 || inRoof(x, y) || (tall < 4 && hasArea(reedBoxes, x, y))) continue;
    const patch = vary(x / 90, y / 90), pick = next();
    const dry = ground(x, y);
    let model = woods[pick < 0.8 ? Math.floor(pick / 0.8 * 3) : 3 + (i / 3) % 2];
    if (dry < 1.6 || d < 14) model = pick < 0.72 ? 'alder' + (1 + i / 3 % 2) : pick < 0.86 ? 'birch' + (1 + i / 3 % 2) : 'oak1';
    else if (patch > 0.32) model = pick < 0.75 ? 'pine' + (1 + i / 3 % 2) : pick < 0.88 ? 'spruce1' : 'birch1';
    else if (patch < -0.3) model = pick < 0.6 ? 'oak' + (1 + i / 3 % 2) : pick < 0.85 ? 'beech2' : 'birch2';
    const size = tall / TREE, broad = size * (0.88 + 0.3 * next()) * mix(1.45, 1, step(4, 18, tall));
    const yaw = next() * Math.PI * 2;
    if (compact && d > 65 && tall < 16 && i % 2) continue;
    // Keep species, location, size and yaw. One mesh per species in each
    // stand lets all its trees share the same draw and distance levels.
    if (phone) {
      const species = model.slice(0, -1);
      const variants = species === 'beech' ? 3 : species === 'spruce' ? 1 : 2;
      const stand = 7 * Math.floor(x / tiles.size) + 5 * Math.floor(y / tiles.size);
      model = species + (1 + Math.abs(stand) % variants);
    }
    tiles.plant(model, [x, y, dry - 0.2], yaw, [broad, broad, size]);
    count++;
  }
  for (let y = -ny; y < ny; y += 4) for (let x = -nx; x < nx; x += 4) {
    const px = x + next() * 4, py = y + next() * 4, d = nearShore(px, py);
    if (d < 1.5 || d > 300 || next() > (d < 22 ? 0.6 : 0.16) || !hasArea(woodScrubBoxes, px, py) || inRoof(px, py)) continue;
    const size = (0.7 + 0.9 * next()) * (d < 22 ? 1.25 : 0.9);
    tiles.plant(next() < 0.6 ? 'shrub1' : 'shrub2', [px, py, ground(px, py) - 0.2], next() * 6.28, [size * 1.1, size * 1.1, size]);
  }
  for (let y = -fy; y < fy; y += cell) for (let x = -fx; x < fx; x += cell) {
    const px = x + (next() - 0.5) * 7, py = y + (next() - 0.5) * 7, tall = wooded(x, y);
    if (tall < 5 || (Math.abs(px) < nx && Math.abs(py) < ny) || farShore(px, py) < 5) continue;
    const patch = vary(px / 420, py / 420) + 0.2 * next(), size = clamp(tall * 0.93, 6, 34) / TREE;
    const yaw = next() * 6.28, width = compact ? 1.48 : 1.12;
    if (compact && (x + y) % (2 * cell)) continue;
    wide.plant(patch > 0.12 ? 'grovePine' : patch > -0.15 ? 'groveBeech' : 'groveOak', [px, py, ground(px, py) - 0.5], yaw, [width, width, size]);
  }

  for (const a of reedy) {
    const gap = a.kind === 'reedbed' ? 1.75 : 2.6;
    for (let y = Math.max(-ny, a.minY); y < Math.min(ny, a.maxY); y += gap) for (let x = Math.max(-nx, a.minX); x < Math.min(nx, a.maxX); x += gap) {
      const px = x + next() * gap, py = y + next() * gap;
      if (!inside(a.points, px, py)) continue;
      const d = nearShore(px, py);
      if (d < -14 || d > 90) continue;
      const size = 0.6 + 0.55 * next() + 0.3 * vary(px / 14, py / 14);
      tiles.plant(a.kind === 'reedbed' ? 'reeds' : 'sedge', [px, py, Math.max(-0.7, ground(px, py)) - 0.1], next() * 6.28, [1, 1, size]);
    }
  }
  for (let y = -ny; y < ny; y += 2) for (let x = -nx; x < nx; x += 2) {
    const px = x + next() * 2, py = y + next() * 2, d = nearShore(px, py);
    if (d > 1.5 || d < -8) continue;
    const dense = vary(px / 35, py / 35);
    if (d < -1 - 7 * dense || next() > dense * 3.2 || hasArea(reedBoxes, px, py)) continue;
    tiles.plant('reeds', [px, py, Math.max(-0.7, ground(px, py)) - 0.1], next() * 6.28, [0.8 + 0.4 * next(), 1, (0.5 + 0.6 * next()) * (0.75 + dense)]);
  }
  for (let y = -ny; y < ny; y += 3.2) for (let x = -nx; x < nx; x += 3.2) {
    const px = x + next() * 3.2, py = y + next() * 3.2, d = nearShore(px, py);
    if (d < 1 || d > 260 || vary(px / 18, py / 18) < 0 || !hasArea(grassBoxes, px, py) || inRoof(px, py)) continue;
    tiles.plant('sedge', [px, py, ground(px, py) - 0.1], next() * 6.28, [1.1, 1.1, 0.45 + 0.5 * next()]);
  }

  for (const path of data.paths) for (let i = 1; i < path.length; i++) {
    const a = path[i - 1], b = path[i], length = Math.hypot(b[0] - a[0], b[1] - a[1]), side = [-(b[1] - a[1]) / length * 1.1, (b[0] - a[0]) / length * 1.1];
    for (let s = 0; s < length; s += 4) {
      const p = [s, Math.min(length, s + 4)].map(t => [mix(a[0], b[0], t / length), mix(a[1], b[1], t / length)]);
      if (!isNear(...p[0]) || nearShore(...p[0]) < 4) continue;
      const point = ([x, y], k) => [x + side[0] * k, y + side[1] * k, ground(x + side[0] * k, y + side[1] * k) + 0.12];
      const beside = cover(...p[0]), rim = 0.4, out = tiles.at(...p[0]);
      for (const [from, to, blend] of [[-1.15, -rim, [1, 1, 0, 0]], [-rim, rim], [rim, 1.15, [0, 0, 1, 1]]])
        out.polygon('path', [point(p[0], from), point(p[1], from), point(p[1], to), point(p[0], to)], blend && [beside, blend]);
    }
  }
  const wild = random(77);
  const grow = (model, x, y, size) => {
    const yaw = wild() * 6.28;
    tiles.plant(model, [x, y, ground(x, y) - 0.03], yaw, [size, size, size], 0, leaning(ground, x, y, yaw));
  };
  const onPath = (x, y, room) => data.paths.some(path => path.some((p, i) => i && toSegment(x, y, path[i - 1], p) < room));
  for (const path of data.paths) for (let i = 1; i < path.length; i++) {
    const [a, b] = [path[i - 1], path[i]], length = Math.hypot(b[0] - a[0], b[1] - a[1]), c = (b[0] - a[0]) / length, s = (b[1] - a[1]) / length;
    for (let along = 0; along < length; along += 1.5) for (const out of [-3.2, -1.9, 1.9, 3.2]) {
      const t = along + wild() - 0.5, k = out + 0.6 * (wild() - 0.5), x = a[0] + c * t - s * k, y = a[1] + s * t + c * k, pick = wild();
      if (!isNear(x, y) || nearShore(x, y) < 2 || onPath(x, y, 1.6) || inRoof(x, y)) continue;
      const kind = cover(x, y);
      if (kind === 'meadow' || kind === 'grass') {
        grow('turf/' + kind, x, y, 0.85 + 0.35 * wild());
        if (Math.abs(out) > 3 && pick < 0.45) grow(pick < 0.3 ? 'tallGrass/' + kind : 'weeds', x, y, 0.8 + 0.5 * wild());
      } else if (kind === 'forestFloor' && pick < 0.24 + 0.4 * vary(x / 14, y / 14)) grow((pick < 0.16 ? 'fern' : 'bramble') + (1 + Math.floor(wild() * 2)), x, y, 0.7 + 0.6 * wild());
    }
  }
  for (const pier of data.piers) for (let i = 1; i < pier.length; i++) {
    const [a, b] = [pier[i - 1], pier[i]], length = Math.hypot(b[0] - a[0], b[1] - a[1]), yaw = Math.atan2(b[1] - a[1], b[0] - a[0]);
    const place = frame([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, 0.55], yaw);
    tiles.at(...a).box('plank', place, [0, 0, 0], [length, 1.6, 0.12]);
    for (let s = -length / 2 + 0.3; s < length / 2; s += 2.6) for (const k of [-0.72, 0.72]) tiles.plant('pile', place(s, k, -0.7), 0, [1, 1, 1]);
  }
  data.buildings.forEach((ring, n) => cottage(tiles.at(...ring[0]), ring, ground, n));
  if (phone) {
    groupPlants(tiles);
    groupPlants(wide);
  }
  const built = [...tiles.list('near'), ...wide.list('far')];
  tiles.shapes.clear();
  tiles.plants.clear();
  wide.shapes.clear();
  wide.plants.clear();
  return {
    tiles: built, seaFloor: lakeFloor(data.far.half, shore, compact ? 10 : GROUND_STEP),
    ground, shore, count, course: course(data.island),
  };
}

function cottage(out, ring, ground, n) {
  let [a, b] = ring;
  for (let i = 1; i < ring.length; i++) if (Math.hypot(ring[i][0] - ring[i - 1][0], ring[i][1] - ring[i - 1][1]) > Math.hypot(b[0] - a[0], b[1] - a[1])) [a, b] = [ring[i - 1], ring[i]];
  const yaw = Math.atan2(b[1] - a[1], b[0] - a[0]), c = Math.cos(yaw), s = Math.sin(yaw);
  const along = ring.map(p => p[0] * c + p[1] * s), across = ring.map(p => p[1] * c - p[0] * s);
  const [u0, u1, v0, v1] = [Math.min(...along), Math.max(...along), Math.min(...across), Math.max(...across)];
  const u = (u0 + u1) / 2, v = (v0 + v1) / 2, w = u1 - u0, d = v1 - v0;
  const x = u * c - v * s, y = u * s + v * c, place = frame([x, y, Math.min(...ring.map(p => ground(...p)))], yaw);
  house(out, place, { w, d, tall: w * d < 40 ? 2.2 : 3, pitch: 0.84, wall: n % 2 ? 'wall' : 'timber', roof: n % 3 ? 'roof' : 'slate',
    trim: 'timber', window: 'lit', chimney: w * d < 40 ? undefined : 'roof', canopy: w * d >= 40 && n % 2 === 0 });
}

function course(island) {
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (let i = 0; i < island.length; i++) {
    const p = island[i];
    if (p[0] < minX) minX = p[0];
    if (p[0] > maxX) maxX = p[0];
    if (p[1] < minY) minY = p[1];
    if (p[1] > maxY) maxY = p[1];
  }
  const away = (x, y) => {
    if (x >= minX && x <= maxX && y >= minY && y <= maxY && inside(island, x, y)) return 0;
    let best = Infinity;
    for (let k = 1; k < island.length; k++) {
      const d = toSegment(x, y, island[k - 1], island[k]);
      if (d < best) best = d;
    }
    return best;
  };
  const made = new Map();
  return (distance, angle) => {
    if (!made.has(distance)) {
      const steps = 360, radius = new Float64Array(steps);
      for (let i = 0; i < steps; i++) {
        const a = i / steps * Math.PI * 2;
        const ca = Math.cos(a), sa = Math.sin(a);
        let r = 1000, d;
        while (r > 50 && (d = away(ca * r, sa * r)) > distance) r -= Math.max(2, d - distance);
        radius[i] = r;
      }
      const wide = new Float64Array(steps);
      for (let i = 0; i < steps; i++) {
        let best = -Infinity;
        for (let k = -3; k <= 3; k++) {
          const v = radius[(i + k + steps) % steps];
          if (v > best) best = v;
        }
        wide[i] = best;
      }
      const soft = new Float64Array(steps);
      for (let i = 0; i < steps; i++) {
        let sum = 0, weight = 0;
        for (let k = -11; k <= 11; k++) {
          const w = Math.exp(-k * k / 40);
          sum += w * wide[(i + k + steps) % steps];
          weight += w;
        }
        soft[i] = sum / weight;
      }
      made.set(distance, soft);
    }
    const list = made.get(distance), u = ((angle / (Math.PI * 2)) % 1 + 1) % 1 * list.length, i = Math.floor(u);
    const r = mix(list[i], list[(i + 1) % list.length], u - i);
    return [Math.cos(angle) * r, Math.sin(angle) * r];
  };
}
