import { Land } from '@map3d/city';
import { bounds, car, frame, insideArea, mix, Obstacles, orientedBox, part, polyline, random, streetLamp, tramSections } from '@map3d/kit';
import { ways } from './map.js';
import { ground } from './peninsula.js';

const cars = {
  townEstate: ['estate', 'townSteel'],
  townSaloon: ['sedan', 'townBlue'],
  townCompact: ['hatchback', 'townWhite'],
  townHatch: ['hatchback', 'townScarlet'],
};
const lampHeight = 6.4, lampArm = 1.45;

export function streetModels() {
  const [townCab, townRear] = tramSections(2, {
    body: 'townWhite', frame: 'townTyre', roof: 'townSteel', glass: 'townBlue', door: 'townScarlet',
    headlight: 'townPaint', taillight: 'townScarlet', accent: 'townScarlet', length: 18, width: 2.85, height: 3.9,
  });
  const townPole = { parts: [part('box', 'townSteel', [0, 0, 3.2], [0.15, 0.15, 6.4])] };
  const townLamp = streetLamp({ pole: 'townSteel', bulb: 'townBulb', housing: 'townTyre', height: lampHeight, arm: lampArm });
  townLamp.distant = { model: 'townPole', from: 220 };
  const models = { townLamp, townPole, townCab, townRear };
  for (const [id, [style, body]] of Object.entries(cars)) {
    const vehicle = car({
      style, body, glass: 'townTyre', tyre: 'townTyre', headlight: 'townWhite', taillight: 'townScarlet',
    });
    const model = id + 'Far';
    models[id] = { ...vehicle, distant: { model, from: 145 } };
    models[model] = { parts: vehicle.parts.slice(0, 3) };
  }
  return models;
}

const widths = {
  secondary: 6.8, tertiary: 6.3, residential: 5, living_street: 4, service: 3.3, track: 2.7,
  pedestrian: 3.8, cycleway: 2.5, footway: 1.65, path: 1.18, steps: 1.4,
};
const surfaces = {
  paving_stones: 'townGranite', sett: 'townGranite', wood: 'townPlanks', asphalt: 'townRoad',
  dirt: 'townTrail', sand: 'townTrail', ground: 'townTrail', gravel: 'townBallast',
  concrete: 'townConcrete', 'concrete:plates': 'townConcrete',
};
const lifts = { secondary: 0.122, tertiary: 0.112, residential: 0.102, living_street: 0.092, service: 0.082 };
const normal = ([x, y], [u, v]) => {
  const d = Math.hypot(u - x, v - y);
  return [(y - v) / d, (u - x) / d];
};
const onGround = (x, y, lift) => [x, y, ground(x, y) + lift];

function ribbons(details, line, bands, step) {
  const normals = line.slice(1).map((p, i) => normal(line[i], p));
  const ends = line.map(([x, y], i) => {
    const [a, b] = normals[i - 1] ?? normals[i], [u, v] = normals[i] ?? normals[i - 1];
    const dot = Math.max(0.65, 1 + a * u + b * v);
    return [x, y, (a + u) / dot, (b + v) / dot];
  });
  for (let i = 1; i < line.length; i++) {
    const a = ends[i - 1], b = ends[i];
    const count = Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / step);
    const point = ([x, y, nx, ny], offset, lift) => onGround(x + nx * offset, y + ny * offset, lift);
    let start = a;
    for (let k = 1; k <= count; k++) {
      const end = k === count ? b : a.map((v, j) => mix(v, b[j], k / count));
      const x = (start[0] + end[0]) / 2, y = (start[1] + end[1]) / 2;
      if (ground(x, y) > 0.22) {
        const shapes = details.at(x, y);
        for (const [material, lo, hi, h] of bands) {
          shapes.polygon(material, [point(start, lo, h), point(end, lo, h), point(end, hi, h), point(start, hi, h)]);
        }
      }
      start = end;
    }
  }
}

function paint(shapes, material, at, x, y, width, length, lift) {
  const p = (i, j) => {
    const [u, v] = at(x + i * width / 2, y + j * length / 2, 0);
    return onGround(u, v, lift);
  };
  shapes.polygon(material, [p(-1, -1), p(1, -1), p(1, 1), p(-1, 1)]);
}

function road(details, blocked, heads, { line, tags, width }) {
  const { highway: kind, surface } = tags;
  const h = lifts[kind] ?? 0.069, r = width / 2;
  const path = polyline(line);
  const main = kind === 'secondary' || kind === 'tertiary';
  const stripe = main && width >= 5.5;
  const zebra = tags.footway === 'crossing';
  const material = main ? 'townAsphalt' : kind === 'cycleway' ? 'townPavers' :
    surfaces[surface] ?? (kind === 'path' || kind === 'track' ? 'townTrail' : 'townGranite');
  if (!zebra) {
    const bands = [[material, -r, r, h]];
    if (main || kind === 'residential') {
      const shoulder = main ? 1.2 : 0.65;
      bands.push(['townConcrete', -r - shoulder, -r, h - 0.02], ['townConcrete', r, r + shoulder, h - 0.02]);
    }
    if (stripe) bands.push(['townPaint', -r + 0.14, -r + 0.25, h + 0.014], ['townPaint', r - 0.25, r - 0.14, h + 0.014]);
    ribbons(details, line, bands, main ? 7 : lifts[kind] ? 13 : 7);
  }
  if (stripe || zebra) {
    for (let s = zebra ? 0.65 : 5; s <= path.length - (zebra ? 0.45 : 4); s += zebra ? 0.95 : 9) {
      const { at, yaw } = path.at(s);
      paint(details.at(...at), 'townPaint', frame(at, yaw), 0, 0, zebra ? 2.9 : 0.14, zebra ? 0.48 : 3.5, 0.153);
    }
  }
  if (!main && kind !== 'residential') return;
  for (let s = 18; s < path.length - 8; s += main ? 38 : 54) {
    const { at, yaw } = path.at(s);
    const [x, y] = frame(at, yaw)(-r - (main ? 0.8 : 0.5), 0, 0);
    if (Math.hypot(x, y) > 1950 || !blocked.free(x, y, 0.28)) continue;
    details.plant('townLamp', onGround(x, y, 0), yaw, [1, 1, 1]);
    const [u, v] = frame([x, y, 0], yaw)(lampArm, 0, 0);
    heads.circle([u, v], 0);
    blocked.circle([x, y], 0.35);
  }
}

function missingHeads(roads, heads) {
  const lamps = [];
  for (const { line, tags, width } of roads) {
    const main = tags.highway === 'secondary' || tags.highway === 'tertiary';
    if ((!main && tags.highway !== 'residential') || tags.lit === 'no' || tags.bridge) continue;
    const path = polyline(line);
    const count = Math.ceil(path.length / 6);
    for (let i = 0; i < count; i++) {
      const { at, yaw } = path.at(path.length * (i + 0.5) / count);
      const [x, y] = frame(at, yaw)(lampArm - width / 2 - (main ? 0.8 : 0.5), 0, 0);
      if (Math.hypot(x, y) > 1950 || !heads.free(x, y, 23) || ground(x, y) <= 0.22) continue;
      lamps.push({ material: 'townBulb', at: onGround(x, y, lampHeight - 0.17) });
      heads.circle([x, y], 0);
    }
  }
  return lamps;
}

function railway(details, { line, id, tags }) {
  const rail = (+tags.gauge || 1435) / 2000 + 0.045;
  ribbons(details, line, [
    ['townBallast', -1.99, 1.99, 0.088],
    ['townSteel', -rail - 0.045, -rail + 0.045, 0.19],
    ['townSteel', rail - 0.045, rail + 0.045, 0.19],
  ], 13);
  const path = polyline(line);
  for (let s = 0.34; s < path.length; s += 0.68) {
    const { at, yaw } = path.at(s);
    if (Math.hypot(...at) < 1150) paint(details.at(...at), 'townTies', frame(at, yaw), 0, 0, 2.48, 0.21, 0.106);
  }
  if (id === 418445754) for (const [model, s] of [['townCab', 241.2], ['townRear', 223]]) {
    const { at: [x, y], yaw } = path.at(s, { base: 13 });
    details.plant(model, onGround(x, y, 0.19), yaw, [1, 1, 1]);
  }
}

function platform(details, way) {
  pavedArea(details, way, 'townConcrete', 0.48);
  const { line } = way, { at: [x, y] } = orientedBox(line);
  const shapes = details.at(x, y), inside = onGround(x, y, 0.24);
  for (let i = 1; i < line.length; i++) {
    const [a, b] = line[i - 1], [c, d] = line[i];
    const n = Math.ceil(Math.hypot(c - a, d - b) / 12);
    for (let k = 0; k < n; k++) {
      const p = (t, h) => onGround(mix(a, c, t / n), mix(b, d, t / n), h);
      shapes.facing('townConcrete', [p(k, 0), p(k + 1, 0), p(k + 1, 0.48), p(k, 0.48)], inside);
    }
    if (Math.hypot(c - a, d - b) < 6) continue;
    const inward = Math.sign((c - a) * (y - b) - (d - b) * (x - a));
    const offset = 0.58 * inward;
    ribbons(details, [line[i - 1], line[i]], [['townYellow', offset - 0.08, offset + 0.08, 0.51]], 12);
  }
}

function pavedArea(details, way, material, lift) {
  const { line: outer, holes } = way;
  const [west, south, east, north] = bounds(outer);
  const columns = Math.ceil((east - west + 2) / 15), rows = Math.ceil((north - south + 2) / 15);
  const points = [];
  for (let j = 0; j <= rows; j++) for (let i = 0; i <= columns; i++)
    points.push([mix(west - 1, east + 1, i / columns), mix(north + 1, south - 1, j / rows), 0]);
  const land = new Land({ areas: [{ kind: 'pavement', outer, holes }] }, { terrain: 'ground', cover: { pavement: material } });
  const shapes = details.at((west + east) / 2, (south + north) / 2);
  for (const mesh of land.meshes('town', { ground: { columns, rows, points } })) {
    if (mesh.material !== material) continue;
    const vertices = mesh.vertices.map(([x, y]) => onGround(x, y, lift));
    for (let i = 0; i < mesh.indices.length; i += 3) {
      const triangle = mesh.indices.slice(i, i + 3).map(k => vertices[k]);
      if (triangle.every(p => p[2] > 0.25)) shapes.polygon(material, triangle);
    }
  }
}

function parking(details, blocked, { id, line, holes }) {
  const { at: [x, y], size: [w, d], yaw } = orientedBox(line);
  const at = frame([x, y, 0], yaw), draw = random(id);
  const choices = Object.keys(cars), rings = [line, ...holes];
  const parallel = d < 4.8, a = parallel ? 2.35 : 1, b = parallel ? 1 : 2.35;
  for (const side of d > 15 ? [-1, 1] : [1]) {
    const j = side * Math.max(0, d / 2 - 2.65);
    for (let i = -w / 2 + a + 0.5; i < w / 2 - a; i += 2 * a + 0.68) {
      const [u, v] = at(i, j, 0), z = ground(u, v);
      if (z < 0.38 || !blocked.free(u, v, 1.15)) continue;
      const inside = (dx, dy) => insideArea(rings, ...at(i + dx, j + dy, 0));
      if (!inside(-a, -b) || !inside(-a, b) || !inside(a, -b) || !inside(a, b)) continue;
      paint(details.at(u, v), 'townPaint', at, i - a - 0.29, j, 0.083, 2 * b, 0.073);
      if (draw() > 0.52) continue;
      const car = choices[Math.floor(draw() * choices.length)];
      const turn = yaw + (parallel ? Math.PI / 2 : 0) + (draw() < 0.5 ? 0 : Math.PI) + (draw() - 0.5) * 0.073;
      details.plant(car, [u, v, z + 0.054], turn, [1, 1, 1]);
      blocked.circle([u, v], 1.24);
    }
  }
}

function sports(details, way) {
  const { at: [x, y], size: [w, d], yaw } = orientedBox(way.line);
  const shapes = details.at(x, y), at = frame([x, y, 0], yaw);
  const tennis = way.tags.sport === 'tennis';
  const a = tennis ? Math.min(w - 2, 23.77) : w - 2, b = tennis ? Math.min(d - 2, 10.97) : d - 2;
  paint(shapes, tennis ? 'townCourt' : 'townTurf', at, 0, 0, w, d, 0.047);
  const stripe = (i, j, width, depth) => paint(shapes, 'townPaint', at, i, j, width, depth, 0.063);
  stripe(0, 0, 0.11, b);
  for (const side of [-1, 1]) {
    stripe(side * a / 2, 0, 0.11, b);
    stripe(0, side * b / 2, a, 0.11);
    if (tennis) {
      stripe(0, side * b * 0.38, a, 0.083);
      stripe(side * a * 0.27, 0, 0.083, b * 0.76);
    }
  }
}

export function streets(details, blocked) {
  const roads = [], tracks = [];
  for (const way of ways) {
    const { tags, id } = way;
    if (tags.man_made === 'pier' || tags.bridge === 'boardwalk' || tags.tunnel) continue;
    if (tags.railway === 'rail' || widths[tags.highway]) {
      const line = way.line.filter(([x, y]) => Math.hypot(x, y) < 3650);
      if (line.length < 2) continue;
      if (tags.railway === 'rail') {
        tracks.push({ id, line, tags });
        blocked.line(line, 4.3);
      } else {
        const width = +tags.width || (tags.lanes === '1' ? 3.65 : tags.lanes === '3' ? 9.5 : widths[tags.highway]);
        roads.push({ id, line, tags, width });
        blocked.line(line, width);
      }
    }
  }
  for (const way of ways) {
    const { tags, line, holes } = way;
    if (tags.railway === 'platform') {
      platform(details, way);
    } else if (tags.amenity === 'parking') {
      pavedArea(details, way, surfaces[tags.surface] ?? 'townRoad', 0.055);
      parking(details, blocked, way);
      blocked.area([line, ...holes]);
    } else if (tags.leisure === 'pitch' && ['tennis', 'soccer'].includes(tags.sport)) {
      sports(details, way);
    } else if (tags.landuse === 'retail' || tags.landuse === 'religious' ||
      (tags.landuse === 'commercial' && tags.leisure !== 'resort')) {
      pavedArea(details, way, 'townGranite', 0.023);
    }
  }
  const heads = new Obstacles(36);
  for (const way of roads) road(details, blocked, heads, way);
  for (const way of tracks) railway(details, way);
  return {
    roads: roads.filter(({ tags }) => lifts[tags.highway]).map(({ id, line, width }) => ({ key: id, line, width })),
    lamps: missingHeads(roads, heads),
  };
}
