import { Tiles, clamp, field, frame, house, inside, layCell, leaning, levelled, mix, noise, random, refine, shoreField, step, toSegment } from '@map3d/kit';
import { TREE, WATER } from './pack.js';

const bytes = text => Uint8Array.from(atob(text), c => c.charCodeAt(0));
const shorts = text => new Int16Array(bytes(text).buffer);

/** Heights in metres above the lake. A few points have none. */
const terrain = ({ heights, ...grid }) => field({ ...grid, values: Float32Array.from(shorts(heights), v => v === -32768 ? NaN : v / 50) });

export function createLandscape(data) {
  const next = random(20), vary = noise(5);
  const [nx, ny] = data.near.half, [fx, fy] = data.far.half;
  const coasts = [data.island, ...data.islets];
  const nearShore = shoreField({ land: coasts, lake: data.lake, half: [nx, ny], cell: 4, reach: 90 }), farShore = shoreField({ land: coasts, lake: data.lake, half: [fx, fy], cell: data.far.cell, reach: 120 });
  const nearHeight = terrain(data.near), farHeight = terrain(data.far);
  const isNear = (x, y) => Math.abs(x) <= nx && Math.abs(y) <= ny;
  const shore = (x, y) => isNear(x, y) ? nearShore(x, y) : farShore(x, y);
  /** Ground height. The lake bed falls away from the shore. */
  const exact = (x, y) => {
    const d = shore(x, y), h = (isNear(x, y) ? nearHeight : farHeight)(x, y);
    if (d < 0) return Math.max(-7, d * 0.22);
    return mix(0.05, Math.max(0.35, Number.isFinite(h) ? h : 6), step(0, 9, d));
  };
  const flat = levelled(exact, 5), ground = (x, y) => isNear(x, y) ? flat(x, y) : exact(x, y);
  const boxes = data.areas.map(a => ({ ...a, box: [0, 1].map(k => [Math.min(...a.points.map(p => p[k])), Math.max(...a.points.map(p => p[k]))]) }));
  const area = (x, y, kinds) => boxes.find(a => kinds.includes(a.kind) && x > a.box[0][0] && x < a.box[0][1] && y > a.box[1][0] && y < a.box[1][1] && inside(a.points, x, y));

  const tiles = new Tiles(170), wide = new Tiles(1000);
  const square = (x, y, size, height) => [[x, y], [x + size, y], [x + size, y + size], [x, y + size]].map(([a, b]) => [a, b, height(a, b)]);
  const quad = (out, material, x, y, size, height) => out.polygon(material, square(x, y, size, height));
  /** Remembers what covers a place, since cells share their corners. */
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
      : area(x, y, ['reedbed', 'wet_meadow']) ? 'marsh'
        : area(x, y, ['wood']) && !area(x, y, ['grassland']) ? 'forestFloor'
          : area(x, y, ['grassland', 'residential', 'farmyard']) ? (vary(x / 60, y / 60) > 0.05 ? 'meadow' : 'grass') : 'forestFloor';
  });

  // The island and its shallows in five metre cells, the other shores in twenty metre cells.
  refine({ minX: -nx, minY: -ny, maxX: nx, maxY: ny, step: 5 },
    (x, y, size) => {
      const d = nearShore(x + size / 2, y + size / 2);
      return d >= -24 && size > 1.5 && Math.abs(d) < size * 1.1;
    },
    (x, y, size) => {
      const cx = x + size / 2, cy = y + size / 2;
      if (nearShore(cx, cy) < -24) return;
      layCell(tiles.at(cx, cy), square(x, y, size, ground), cover);
    });
  const canopy = bytes(data.far.canopy), cell = data.far.cell;
  const wooded = (x, y) => canopy[clamp(Math.round((y + fy) / cell), 0, data.far.rows - 1) * data.far.columns + clamp(Math.round((x + fx) / cell), 0, data.far.columns - 1)];
  const farCover = known((x, y) => farShore(x, y) < -4 ? 'bed' : wooded(x, y) > 5 ? 'forestFloor' : vary(x / 240, y / 240) > 0 ? 'meadow' : 'grass');
  for (let y = -fy; y < fy; y += cell) for (let x = -fx; x < fx; x += cell) {
    const cx = x + cell / 2, cy = y + cell / 2;
    if (Math.abs(cx) < nx && Math.abs(cy) < ny) continue;
    if (farShore(cx, cy) < -40) continue;
    layCell(wide.at(cx, cy), square(x, y, cell, ground), farCover);
  }

  // Water: fine cells near a shore, one colour step at a time, and large squares elsewhere.
  const shade = d => WATER[clamp(Math.floor((-d + 1.5 * vary(d, 3)) / 26 * WATER.length), 0, WATER.length - 1)];
  refine({ minX: -fx, minY: -fy, maxX: fx, maxY: fy, step: 80 },
    (x, y, size) => {
      const cx = x + size / 2, cy = y + size / 2, d = shore(cx, cy);
      return d <= size && size > (!isNear(cx, cy) ? 20 : d > -9 ? 2.5 : 5) && d > -26 - size * 0.75;
    },
    (x, y, size) => {
      const cx = x + size / 2, cy = y + size / 2, d = shore(cx, cy);
      if (d > size) return;
      quad((isNear(cx, cy) ? tiles : wide).at(cx, cy), shade(d), x, y, size, () => 0);
    });

  // Every measured tree top becomes a tree of that height.
  const list = shorts(data.trees), roofs = data.buildings, woods = ['beech1', 'beech2', 'beech3', 'oak1', 'oak2', 'birch1', 'birch2', 'pine1', 'pine2', 'spruce1'];
  let count = 0;
  for (let i = 0; i < list.length; i += 3) {
    const x = list[i] / 10 + (next() - 0.5) * 0.8, y = list[i + 1] / 10 + (next() - 0.5) * 0.8, tall = list[i + 2] / 50;
    const d = nearShore(x, y);
    if (d < 0.5 || roofs.some(r => inside(r, x, y)) || (tall < 4 && area(x, y, ['reedbed']))) continue;
    const patch = vary(x / 90, y / 90), pick = next();
    const dry = ground(x, y);
    let model = woods[pick < 0.8 ? Math.floor(pick / 0.8 * 3) : 3 + (i / 3) % 2];
    if (dry < 1.6 || d < 14) model = pick < 0.72 ? 'alder' + (1 + i / 3 % 2) : pick < 0.86 ? 'birch' + (1 + i / 3 % 2) : 'oak1';
    else if (patch > 0.32) model = pick < 0.75 ? 'pine' + (1 + i / 3 % 2) : pick < 0.88 ? 'spruce1' : 'birch1';
    else if (patch < -0.3) model = pick < 0.6 ? 'oak' + (1 + i / 3 % 2) : pick < 0.85 ? 'beech2' : 'birch2';
    const size = tall / TREE, broad = size * (0.88 + 0.3 * next()) * mix(1.45, 1, step(4, 18, tall));
    tiles.plant(model, [x, y, dry - 0.2], next() * Math.PI * 2, [broad, broad, size]);
    count++;
  }
  // Bushes close the edge of the forest towards the lake and the meadows.
  for (let y = -ny; y < ny; y += 4) for (let x = -nx; x < nx; x += 4) {
    const px = x + next() * 4, py = y + next() * 4, d = nearShore(px, py);
    if (d < 1.5 || d > 300 || next() > (d < 22 ? 0.6 : 0.16) || !area(px, py, ['wood', 'scrub']) || roofs.some(r => inside(r, px, py))) continue;
    const size = (0.7 + 0.9 * next()) * (d < 22 ? 1.25 : 0.9);
    tiles.plant(next() < 0.6 ? 'shrub1' : 'shrub2', [px, py, ground(px, py) - 0.2], next() * 6.28, [size * 1.1, size * 1.1, size]);
  }
  // Farther woods follow the measured canopy height with several trees per plant.
  for (let y = -fy; y < fy; y += cell) for (let x = -fx; x < fx; x += cell) {
    const px = x + (next() - 0.5) * 7, py = y + (next() - 0.5) * 7, tall = wooded(x, y);
    if (tall < 5 || (Math.abs(px) < nx && Math.abs(py) < ny) || farShore(px, py) < 5) continue;
    const patch = vary(px / 420, py / 420) + 0.2 * next(), size = clamp(tall * 0.93, 6, 34) / TREE;
    wide.plant(patch > 0.12 ? 'grovePine' : patch > -0.15 ? 'groveBeech' : 'groveOak', [px, py, ground(px, py) - 0.5], next() * 6.28, [1.12, 1.12, size]);
  }

  // Reeds stand on both sides of the waterline, sedge on the wet meadows.
  const reedy = boxes.filter(a => ['reedbed', 'wet_meadow'].includes(a.kind));
  for (const a of reedy) {
    const gap = a.kind === 'reedbed' ? 1.75 : 2.6;
    for (let y = Math.max(-ny, a.box[1][0]); y < Math.min(ny, a.box[1][1]); y += gap) for (let x = Math.max(-nx, a.box[0][0]); x < Math.min(nx, a.box[0][1]); x += gap) {
      const px = x + next() * gap, py = y + next() * gap;
      if (!inside(a.points, px, py)) continue;
      const d = nearShore(px, py);
      if (d < -14 || d > 90) continue;
      const size = 0.6 + 0.55 * next() + 0.3 * vary(px / 14, py / 14);
      tiles.plant(a.kind === 'reedbed' ? 'reeds' : 'sedge', [px, py, Math.max(-0.7, ground(px, py)) - 0.1], next() * 6.28, [1, 1, size]);
    }
  }
  // A thin uneven fringe of reeds grows along the rest of the shore.
  for (let y = -ny; y < ny; y += 2) for (let x = -nx; x < nx; x += 2) {
    const px = x + next() * 2, py = y + next() * 2, d = nearShore(px, py), dense = vary(px / 35, py / 35);
    if (d < -1 - 7 * dense || d > 1.5 || next() > dense * 3.2 || area(px, py, ['reedbed'])) continue;
    tiles.plant('reeds', [px, py, Math.max(-0.7, ground(px, py)) - 0.1], next() * 6.28, [0.8 + 0.4 * next(), 1, (0.5 + 0.6 * next()) * (0.75 + dense)]);
  }
  for (let y = -ny; y < ny; y += 3.2) for (let x = -nx; x < nx; x += 3.2) {
    const px = x + next() * 3.2, py = y + next() * 3.2, d = nearShore(px, py);
    if (d < 1 || d > 260 || vary(px / 18, py / 18) < 0 || !area(px, py, ['grassland']) || roofs.some(r => inside(r, px, py))) continue;
    tiles.plant('sedge', [px, py, ground(px, py) - 0.1], next() * 6.28, [1.1, 1.1, 0.45 + 0.5 * next()]);
  }

  // Footpaths follow the ground, piers stand on piles.
  for (const path of data.paths) for (let i = 1; i < path.length; i++) {
    const a = path[i - 1], b = path[i], length = Math.hypot(b[0] - a[0], b[1] - a[1]), side = [-(b[1] - a[1]) / length * 1.1, (b[0] - a[0]) / length * 1.1];
    for (let s = 0; s < length; s += 4) {
      const p = [s, Math.min(length, s + 4)].map(t => [mix(a[0], b[0], t / length), mix(a[1], b[1], t / length)]);
      if (!isNear(...p[0]) || nearShore(...p[0]) < 4) continue;
      const point = ([x, y], k) => [x + side[0] * k, y + side[1] * k, ground(x + side[0] * k, y + side[1] * k) + 0.12];
      // Feet wear the middle bare. The ground beside it grows back in from both sides.
      const beside = cover(...p[0]), rim = 0.4, out = tiles.at(...p[0]);
      for (const [from, to, blend] of [[-1.15, -rim, [1, 1, 0, 0]], [-rim, rim], [rim, 1.15, [0, 0, 1, 1]]])
        out.polygon('path', [point(p[0], from), point(p[1], from), point(p[1], to), point(p[0], to)], blend && [beside, blend]);
    }
  }
  // Grass grows beside the paths through the meadows, ferns and brambles in the wood. They have their own random numbers.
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
      if (!isNear(x, y) || nearShore(x, y) < 2 || onPath(x, y, 1.6) || roofs.some(r => inside(r, x, y))) continue;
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
  return { tiles: [...tiles.list('near'), ...wide.list('far')], ground, shore, count, course: course(data.island) };
}

/** A gabled house on the longest wall of a mapped outline. */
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

/** A closed smooth course for boats and the camera at a given distance from the island. */
function course(island) {
  const away = (x, y) => inside(island, x, y) ? 0 : Math.min(...island.slice(1).map((p, i) => toSegment(x, y, island[i], p)));
  const made = new Map();
  return (distance, angle) => {
    if (!made.has(distance)) {
      const steps = 360, radius = Array.from({ length: steps }, (_, i) => {
        const a = i / steps * Math.PI * 2;
        let r = 1000;
        while (r > 50 && away(Math.cos(a) * r, Math.sin(a) * r) > distance) r -= Math.max(2, away(Math.cos(a) * r, Math.sin(a) * r) - distance);
        return r;
      });
      const wide = radius.map((_, i) => Math.max(...[-3, -2, -1, 0, 1, 2, 3].map(k => radius[(i + k + steps) % steps])));
      const soft = Array.from({ length: steps }, (_, i) => {
        let sum = 0, weight = 0;
        for (let k = -11; k <= 11; k++) { const w = Math.exp(-k * k / 40); sum += w * wide[(i + k + steps) % steps]; weight += w; }
        return sum / weight;
      });
      made.set(distance, soft);
    }
    const list = made.get(distance), u = ((angle / (Math.PI * 2)) % 1 + 1) % 1 * list.length, i = Math.floor(u);
    const r = mix(list[i], list[(i + 1) % list.length], u - i);
    return [Math.cos(angle) * r, Math.sin(angle) * r];
  };
}
