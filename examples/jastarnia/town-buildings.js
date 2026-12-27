import { Buildings } from '@map3d/city';
import { bounds, frame, insideArea, mix, orientedBox, random } from '@map3d/kit';
import { ways } from './map.js';
import { along, ground, offshore, place } from './peninsula.js';
import { canopy as surfaceHeight } from './survey.js';
import { gardens } from './town-gardens.js';

const architecture = {
  wallPalette: ['townChalk', 'townIvory', 'townSand', 'townIvory', 'townOchre', 'townChalk', 'townSalmon', 'townBrick'],
  facades: {
    brick: 'townBrick', wood: 'townWood', concrete: 'townConcrete', plaster: 'townIvory',
    steel: 'townSteel', platform: 'townConcrete', canopy: 'townZinc', stucco: 'townChalk',
    awning: 'townBlue', awningAlt: 'townScarlet', awningTrim: 'townWhite', steps: 'townGranite',
  },
  roofMaterials: {
    clay: 'townClay', red: 'townRed', brown: 'townBrown', umber: 'townUmber', slate: 'townSlate',
    graphite: 'townGraphite', faded: 'townFaded', zinc: 'townZinc', felt: 'townFelt', thatch: 'townStraw', chimney: 'townBrick',
  },
  pitchedRoof: 'townClay', flatRoof: 'townFelt', roofSlope: 0.65,
  trim: 'townTrim', glazing: 'townGlass', windowGrid: 'townGrid',
  storeyHeight: 3.08, bayWidth: 3.15, windowWidth: 1.52, windowHeight: 1.48, sillHeight: 0.84,
  balconyKinds: ['apartments', 'hotel'], balconyEvery: 2, balconyDepth: 0.95,
};

const cottage = new Set(['bungalow', 'hut', 'cabin']);
const outbuilding = new Set(['shed', 'outbuilding', 'garage', 'garages', 'farm_auxiliary', 'bunker', 'service']);
const tiles = ['clay', 'clay', 'red', 'faded', 'brown', 'umber', 'graphite', 'slate', 'slate', 'zinc'];
const spaHotel = 167561408;

// A 5 m surface model contains both buildings and trees. Sample each interior
// grid node once, avoiding courtyards, then reject sparse or inconsistent returns.
function surveyedRoof(outer, holes, base) {
  const [west, south, east, north] = bounds(outer.map(([x, y]) =>
    [x * along[0] + y * along[1], x * offshore[0] + y * offshore[1]]));
  const rings = [outer, ...holes], samples = [];
  for (let s = Math.ceil(west / 5) * 5; s <= east; s += 5) {
    for (let t = Math.ceil(south / 5) * 5; t <= north; t += 5) {
      const [x, y] = place(s, t);
      if (!insideArea(rings, x, y)) continue;
      const height = surfaceHeight(x, y);
      if (Number.isFinite(height)) samples.push(height + ground(x, y) - base);
    }
  }
  if (samples.length < 3) return;
  samples.sort((a, b) => a - b);
  const lower = samples[Math.floor(samples.length * 0.3)];
  const upper = samples[Math.round((samples.length - 1) * 0.7)];
  if (lower > 2.1 && upper >= 3 && upper - lower < Math.max(3, upper * 0.37)) return upper;
}

/** Preserve mapped levels and roofs. Fill the many unlabelled footprints by size and use. */
function house({ id, tags, line, holes }, { at: [x, y], size: [w, d] }, draw) {
  const kind = tags.building, area = w * d;
  const church = kind === 'church', station = kind === 'train_station';
  const tank = kind === 'storage_tank' || kind === 'gasometer';
  const shed = outbuilding.has(kind) || tank || area < 18;
  const canopy = kind === 'roof';
  const cabin = cottage.has(kind);
  const hotel = kind === 'hotel' || tags.tourism === 'hotel';
  const shop = kind === 'retail' || tags.amenity === 'restaurant';
  const block = hotel || kind === 'apartments';
  const detailed = Math.hypot(x, y) < 1500;
  const near = detailed && !shed && !church && (block || shop || station || !!tags.tourism || (area > 95 && draw() < 0.12));
  const storeys = +tags['building:levels'];
  let levels = storeys || (shed || cabin || shop || area < 50 ? 1 :
    block ? (area > 500 ? 4 : 3) : area > 210 ? 2 + Math.floor(draw() * 1.4) : draw() < 0.53 ? 2 : 1);
  const heights = line.map(([a, b]) => ground(a, b));
  const base = Math.max(...heights, ground(x, y)) + 0.08;
  const foot = Math.min(...heights) - 0.45;
  const wallHeight = church ? 10.4 : station ? 6.1 : tank ? 4.5 : shed ? 2.55 : levels * (2.9 + draw() * 0.35);

  const flat = tank || canopy || kind === 'bunker' || tags['roof:levels'] === '0' ||
    levels > 4 || (area > 450 && draw() < 0.7) || (shed && draw() < 0.55);
  const shape = tags['roof:shape']?.replace('half-hipped', 'halfHipped') ??
    (church || station ? 'gabled' : flat ? 'flat' : shed ? 'skillion' : cabin || draw() < 0.58 ? 'gabled' : 'hipped');
  // Adjacent summer cabins in a holiday camp often have matching roofs.
  const row = random(Math.floor(x / 90) * 991 + Math.floor(y / 90));
  const material = tags['roof:material'] ?? (tags['roof:colour'] === 'gray' ? 'zinc' :
    church || station ? 'red' : shape === 'flat' ? 'felt' : shed ? 'zinc' : tiles[Math.floor((cabin ? row : draw)() * tiles.length)]);
  const roof = {
    shape, material, wings: line.length > 6 && !church,
    slope: church ? 0.76 : shed ? 0.13 : 0.48 + 0.31 * (cabin ? row : draw)(),
    orientation: tags['roof:orientation'],
  };
  if (+tags['roof:height']) roof.height = +tags['roof:height'];
  let height = +tags.height;
  if (!height && !church && !shed && !canopy && area > 60) {
    const observed = surveyedRoof(line, holes, base);
    const run = shape === 'flat' ? 0 : d * (shape === 'skillion' ? 1 : 0.5);
    const rise = roof.height ?? Math.min(7, run * roof.slope);
    const limit = storeys ? 4 * storeys + rise + 1.5 : block ? 26 : area > 200 ? 18 : 13;
    if (observed >= (storeys || 1) * 2.6 && observed <= limit) {
      height = observed;
      if (!storeys) levels = Math.max(1, Math.round((height - rise) / architecture.storeyHeight));
      // Allow room for the windows under the eaves on the measured facade.
      if (run) roof.slope = Math.min(roof.slope, Math.max(0.35, height - 2.6 * levels) / run);
    }
  }
  const facade = tags['building:material'] ?? (church || station ? 'brick' : tank ? 'steel' :
    cabin ? 'wood' : shed ? 'concrete' : id === spaHotel ? 'stucco' : undefined);
  return {
    detail: shed || (!detailed && area < 90) ? 'far' : near ? 'near' : 'middle',
    building: {
      key: id, outer: line, holes, base, foot, levels, roof, facade,
      canopy: canopy && { platformHeight: 0.08, roofHeight: tags.amenity === 'fuel' ? 5.4 : 3.75, safetyLine: false },
      ...(height ? { height } : { wallHeight }),
      kind: hotel ? 'hotel' : shop ? 'retail' : kind,
      windows: !shed && !church && id !== spaHotel, entrance: near && (hotel || shop || station),
      shopfront: near && shop, eaves: church ? 0.5 : near && shape !== 'flat' ? 0.32 : 0,
      roofDetails: detailed && !shed && !church && area > 65 && (near || draw() < 0.51),
    },
  };
}

/** Wrap the terraces of Dom Zdrojowy around its curved, surveyed wings. */
function terraces(shapes, { outer, levels, base, height, wallHeight }) {
  const ring = outer.slice(0, -1), storey = (height ?? wallHeight) / levels;
  const area = ring.reduce((sum, [x, y], i) => sum + y * ring.at(i - 1)[0] - x * ring.at(i - 1)[1], 0);
  if (area < 0) ring.reverse();
  const normals = ring.map(([x, y], i) => {
    const [u, v] = ring[(i + 1) % ring.length], length = Math.hypot(u - x, v - y);
    return [(v - y) / length, (x - u) / length];
  });
  const corners = ring.map(([x, y], i) => {
    const [a, b] = normals.at(i - 1), [u, v] = normals[i];
    const dot = Math.max(0.8, 1 + a * u + b * v);
    return (out, z) => [x + out * (a + u) / dot, y + out * (b + v) / dot, base + z];
  });
  const lights = random(spaHotel);
  for (let i = 0; i < ring.length; i++) {
    const next = (i + 1) % ring.length, a = corners[i], b = corners[next];
    const length = Math.hypot(ring[i][0] - ring[next][0], ring[i][1] - ring[next][1]);
    const bays = Math.max(1, Math.round(length / 3.6));
    const band = (paint, depth, z, h) => shapes.polygon(paint, [a(depth, z), b(depth, z), b(depth, z + h), a(depth, z + h)]);
    for (let level = 0; level <= levels; level++) {
      const z = storey * level;
      if (level > 0) {
        const depth = level === levels ? 0.65 : 1.4;
        shapes.polygon('townConcrete', [a(0, z), a(depth, z), b(depth, z), b(0, z)]);
        band('townTrim', depth, z - 0.28, 0.28);
        band('townBalustrade', depth - 0.09, z, 0.93);
        band('townTrim', depth, z + 0.93, 0.095);
      }
      if (level === levels || length < 0.7) continue;
      const pane = (u, h) => a(0.08, z + h).map((v, k) => mix(v, b(0.08, z + h)[k], u / bays));
      for (let j = 0; j < bays; j++) {
        const h = storey - 0.45;
        shapes.polygon(lights() < 0.38 ? 'townGlass' : 'townShade',
          [pane(j + 0.05, 0.16), pane(j + 0.95, 0.16), pane(j + 0.95, h), pane(j + 0.05, h)]);
      }
    }
  }
}

/** The west tower of the Visitation church has a brick belfry and a copper cupola. */
function belfry(shapes, { outer, base }) {
  const x = -567.5, y = 335.6, yaw = -0.256;
  const local = frame([x, y, base], yaw);
  // The tower has its own surface return, well above the nave.
  const observed = surfaceHeight(x, y), top = observed > 30 && observed < 48 ? observed : 38.5;
  const shoulder = top * 0.72;
  shapes.box('townBrick', local, [0, 0, shoulder / 2], [8, 8, shoulder]);
  for (const z of [-8.7, -8, -0.9, -0.2]) shapes.box('townTrim', local, [0, 0, shoulder + z], [8.36, 8.36, 0.28]);
  for (let side = 0; side < 4; side++) {
    const face = frame([x, y, base], yaw + side * Math.PI / 2);
    for (const i of [-1, 0, 1]) {
      const pane = (u, h) => face(i * 1.95 + u, -4.04, shoulder + h);
      shapes.polygon('townArch', [pane(-0.67, -7), pane(0.67, -7), pane(0.67, -1.65), pane(-0.67, -1.65)]);
    }
  }
  const cap = [[4.4, 0], [3.6, 0.1], [3.4, 0.19], [3.8, 0.32], [3.4, 0.5], [1.9, 0.68], [1.2, 0.76], [0.25, 1]];
  const ring = ([r, h], i) => local(r * Math.cos(i * Math.PI / 8), r * Math.sin(i * Math.PI / 8),
    shoulder + h * (top - shoulder));
  for (let j = 1; j < cap.length; j++) for (let i = 0; i < 16; i++) {
    const a = cap[j - 1], b = cap[j];
    shapes.polygon('townCopper', [ring(a, i), ring(a, i + 1), ring(b, i + 1), ring(b, i)]);
  }
  shapes.box('townCopper', local, [0, 0, top + 1.2], [0.25, 0.25, 2.8]);
  shapes.box('townCopper', local, [0, 0, top + 1.8], [0.25, 1.6, 0.23]);
  // Fit the tall stained-glass panels to the actual long nave walls.
  for (let i = 1; i < outer.length; i++) {
    const [a, b] = outer[i - 1], dx = outer[i][0] - a, dy = outer[i][1] - b;
    const length = Math.hypot(dx, dy), n = Math.floor(length / 3.25);
    if (length < 8 || Math.abs(dy) > Math.abs(dx)) continue;
    const at = frame([a, b, base], Math.atan2(dy, dx));
    for (let k = 0; k < n; k++) shapes.box('townArch', at, [(k + 0.5) * length / n, 0, 5.7], [1.5, 0.14, 5.3]);
  }
}

/** Keep the neighbourhood context for shared walls and entrances, then batch by block. */
export function neighbourhoods(details, blocked, streets) {
  const buildings = [], blocks = new Map(), yards = [];
  for (const way of ways) {
    const { id, tags, line } = way;
    // The lighthouse and its enclosure are part of the navigation marks.
    if (!tags.building || id === 955951548 || line.length < 4) continue;
    const box = orientedBox(line), [x, y] = box.at;
    const draw = random(typeof id === 'number' ? id : parseInt(id.slice(1), 10));
    const { building, detail } = house(way, box, draw);
    buildings.push(building);
    const block = 'town/houses/' + Math.floor(x / 256) + '/' + Math.floor(y / 256);
    if (!blocks.has(block)) blocks.set(block, new Map());
    blocks.get(block).set(String(id), { detail });
    if (id === 73203132) belfry(details.at(x, y), building);
    else if (id === spaHotel) terraces(details.at(x, y), building);
    else if (detail !== 'far' && !building.canopy) yards.push({ box, draw });
  }
  gardens(details, blocked, streets, yards);
  const city = new Buildings({ buildings, streets }, architecture);
  return Array.from(blocks, ([id, members]) => ({ id, meshes: city.meshes(id, { members }), instances: [] }));
}
