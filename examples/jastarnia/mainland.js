import { ways } from './map.js';
import { coast as shores, place as onSpit, seam } from './peninsula.js';

// Heights above the Baltic become tangent-plane coordinates around the map origin.
function position(x, y, height) {
  return [x, y, height - (x * x + y * y) / (2 * 6371000)];
}

// Near the middle of the two towers at 54.5217 N, 18.5489 E.
export const seaTowers = position(-8489, -19840, 62);

const colors = {
  farSand: [0.71, 0.65, 0.54], farShoal: [0.86, 0.78, 0.63],
  farScrub: [0.44, 0.47, 0.28], farWood: [0.07, 0.16, 0.12], farCanopy: [0.17, 0.31, 0.18],
  farRidge: [0.32, 0.4, 0.39], farCrest: [0.19, 0.29, 0.27], farClearing: [0.56, 0.57, 0.35],
  farQuay: [0.29, 0.29, 0.28], farStone: [0.46, 0.48, 0.48], farPlaster: [0.75, 0.72, 0.65],
  farClay: [0.55, 0.33, 0.25], farZinc: [0.32, 0.37, 0.42], farSlate: [0.18, 0.22, 0.28],
  farWhite: [0.95, 0.96, 0.94], farPane: [0.09, 0.17, 0.22], farGlass: [0.24, 0.32, 0.37],
  farCool: [0.36, 0.49, 0.58], farBeacon: [0.76, 0.07, 0.03], farRed: [0.78, 0.19, 0.1],
  farHull: [0.08, 0.11, 0.15], farOchre: [0.86, 0.54, 0.19], farBlue: [0.11, 0.33, 0.51],
};

const bearing = ([x, y]) => (Math.atan2(x, y) * 180 / Math.PI + 360) % 360;

/** Where sight lines from Jastarnia first reach the opposite shore. A finer
 * angular step around the port preserves the ends of the quays in a long lens. */
function coast() {
  const scale = 32, start = 120 * scale, end = 304 * scale;
  const rays = [];
  for (let i = start; i < end; i++) {
    const degrees = i / scale;
    const zoom = Math.abs(degrees - 203);
    const stride = zoom <= 3 ? 1 : zoom <= 4 ? 2 : degrees >= 194 && degrees <= 214 ? 4 : 8;
    if (i % stride) continue;
    const a = degrees * Math.PI / 180;
    rays[i] = { degrees, u: Math.sin(a), v: Math.cos(a), shore: Infinity, outer: 0 };
  }
  function segment(a, b) {
    const [x, y] = a, [xx, yy] = b;
    const p = bearing(a), q = bearing(b);
    const first = Math.max(start, Math.ceil(scale * Math.min(p, q)));
    const last = Math.min(end - 1, Math.floor(scale * Math.max(p, q)));
    for (let i = first; i <= last; i++) {
      const ray = rays[i];
      if (!ray) continue;
      const { u, v } = ray;
      const det = u * (yy - y) - v * (xx - x);
      const distance = (x * yy - y * xx) / det;
      // The peninsula has its own detailed ground. Ignore it on both sides.
      if (!(distance > 11500) || (u > 0 && distance * v > -26000) ||
          (distance * v > 4000 && distance * u > -15750)) continue;
      // OpenStreetMap coastline ways have land on their left.
      if (det < 0) ray.shore = Math.min(ray.shore, distance);
      else ray.outer = Math.max(ray.outer, distance);
    }
  }
  for (const { tags, line } of ways) {
    if (tags.natural !== 'coastline') continue;
    for (let i = 1; i < line.length; i++) segment(line[i - 1], line[i]);
  }
  // Keep the full width of the detailed strip near Władysławowo. A single
  // coarse angular step here can otherwise miss the end of either beach.
  const { bay, baltic } = shores(seam);
  const join = [bay - 5, baltic + 5].map(t => {
    const [x, y] = onSpit(seam + 50, t), shore = Math.hypot(x, y);
    return { degrees: bearing([x, y]), u: x / shore, v: y / shore, shore, outer: 0 };
  });
  return rays.filter(r => Number.isFinite(r.shore) && (r.degrees < join[0].degrees || r.degrees > join[1].degrees))
    .concat(join).sort((a, b) => a.degrees - b.degrees);
}

// Estimated landforms in metres above sea level, including the tree line.
// Bearing, bank, near hills, inland ridge, abundance of buildings.
const relief = [
  [120, 0, 0, 0, 0], [130, 3, 22, 8, 0], [168, 4, 17, 7, 0], // Vistula Spit
  [174, 3, 9, 20, 0.25], [180, 3, 13, 36, 0.5], [189, 4, 18, 123, 0.8], // Gdańsk
  [195, 4, 29, 145, 0.55], [197, 34, 84, 132, 0], [200, 21, 67, 118, 0.1], // Redłowo
  [201, 5, 52, 94, 0.4], [202, 3, 11, 118, 1], [203.25, 2, 9, 73, 1], [204.5, 2, 8, 101, 0.9], // Gdynia
  [205.5, 29, 44, 71, 0.16], [213, 38, 68, 61, 0.08], [221, 29, 57, 55, 0.05], // Oksywie
  [228, 4, 11, 44, 0.38], [235, 2, 6, 40, 0.22], [243, 2, 11, 55, 0], // Rewa
  [260, 22, 44, 71, 0.03], [274, 12, 28, 66, 0.16], [279, 5, 19, 50, 0.5], // Puck
  [288, 9, 25, 45, 0.05], [297, 3, 14, 53, 0.28], [302, 2, 8, 31, 0.35], [304, 0, 0, 0, 0],
];

function landscape({ mix, noise, random, step }, place) {
  const forest = noise(7185), next = random(8501), grove = random(512), groups = new Map();
  const last = [];
  // Neighbouring strips share their vertices in each material.
  function quad(material, corners) {
    if (!groups.has(material)) groups.set(material, { vertices: [], indices: [], index: new Map() });
    const { vertices, indices, index } = groups.get(material);
    const [a, b, c, d] = corners.map(p => {
      if (!index.has(p)) index.set(p, vertices.push(p) - 1);
      return index.get(p);
    });
    // Extra layers converge to a single edge at either end of the port.
    if (b !== c) indices.push(a, b, c);
    if (a !== d) indices.push(a, c, d);
  }
  let previous, sector = 1;
  for (const { degrees, u, v, shore, outer } of coast()) {
    while (degrees > relief[sector][0]) sector++;
    const a = relief[sector - 1], b = relief[sector];
    const t = (degrees - a[0]) / (b[0] - a[0]);
    const [, bank, low, high, town] = a.map((value, k) => mix(value, b[k], t));
    // Stop at the next sea on the two narrow ends of the bay.
    const span = (degrees < 140 || degrees > 290) && outer > shore ? Math.min(9000, outer - shore) : 9000;
    const width = span / 9000;
    function inland(d, height) {
      const x = u * (shore + d * width), y = v * (shore + d * width);
      // The port cuts through the ridges behind Oksywie. Gdańsk's lowland
      // continues much farther inland than the narrow beaches of Sopot.
      const port = step(3000, 1300, Math.abs(y + 18600 + 0.44 * (x + 8500))) * step(-16000, -13200, x);
      const plain = step(-26000, -31100, y) * step(-9900, -6900, x);
      const limit = Math.min(mix(200, 3 + 12 * step(-11400, -13000, x), port),
        mix(200, 7 + 14 * step(-3500, -7000, x), plain));
      return [x, y, Math.min(height, limit)];
    }
    // Sample each ridge along its arc. Offset ridges independently so long
    // piers and gaps between quays don't imprint themselves on the skyline.
    const arc = (degrees - 200) * Math.PI / 180 * 23000;
    const fold = (length, seed) => forest(arc / length, seed, 2);
    const trees = fold(48, 5), valley = fold(430, 11);
    const detailed = degrees >= 194 && degrees <= 214;
    const crest = high * (0.88 + 0.57 * fold(660, 1) + 0.24 * fold(210, 2)) * step(0, 3400, span);
    // Confine the short, steep normals of the canopy to the last few metres.
    // The longer flanks below stay soft and break into separate wooded spurs.
    const crown = step(0, 42, crest) * (14 + 10 * fold(47, 3) + 11 * fold(14, 4));
    const spur = high * (0.66 + 0.4 * fold(520, 6) + 0.16 * fold(195, 7));
    const rise = high * (0.49 + 0.47 * valley + 0.11 * fold(160, 12)) * step(0, 2400, span);
    const hill = low * (1 + 0.45 * fold(210, 8) + 0.14 * trees) * step(0, 1000, span);
    const edge = bank * (1 + 0.29 * trees);
    const ridgeDistance = 5400 + 850 * fold(580, 7);
    const land = [inland(-8, -4), inland(0, 0), inland(35, edge), inland(250, mix(edge, hill, 0.45)),
      inland(950, hill), inland(2200 + 500 * valley, rise), inland(3570 + 510 * fold(670, 13), spur),
      inland(ridgeDistance - 80, crest), inland(ridgeDistance, crest + crown), inland(9000, -6)];
    const row = land.map(p => position(...p));
    if (!detailed) {
      row[6] = row[5];
      row[7] = row[8];
    }
    if (previous) {
      const materials = ['farSand', town > 0.6 ? 'farQuay' : 'farSand',
        town > 0.72 ? 'farStone' : 'farScrub', trees < 0 ? 'farWood' : 'farCanopy',
        'farWood', 'farCanopy', 'farRidge', 'farCrest', 'farWood'];
      for (let i = 0; i < materials.length; i++)
        if (previous[i] !== previous[i + 1] || row[i] !== row[i + 1])
          quad(materials[i], [previous[i], row[i], row[i + 1], previous[i + 1]]);
    }
    previous = row;

    if (detailed && low > 22 && grove() < 0.2) {
      const [x, y, base] = land[grove() < 0.4 ? 3 : 4];
      if (base > 12) place('farGrove', x, y, base, 3 * grove(), [0.7 + grove(), 0.9, 0.7 + grove()]);
    }
    if (!town || width < 0.18) continue;
    // Space blocks by metres, independently of the angular mesh density.
    // Low warehouses on the quay leave the residential skyline visible.
    const city = degrees > 200 && degrees < 205.5, port = degrees > 203.35 && degrees < 205.4;
    for (let i = port ? 2 : 3; i <= 4; i++) {
      const [x, y, base] = land[i], along = 23 + next() * (i === 2 ? 76 : 36);
      if (next() > town || Math.hypot(x - seaTowers[0], y - seaTowers[1]) < 120) continue;
      if (last[i] && Math.hypot(x - last[i].x, y - last[i].y) < (along + last[i].along) / 2 + 5) continue;
      last[i] = { x, y, along };
      const type = next();
      let model = ['farPlaster', 'farStone', 'farClay', 'farZinc'][Math.floor(4 * type)];
      let height = 7 + (7 + 25 * town) * next();
      if (i === 2) {
        model = type < 0.7 ? 'farWarehouse' : 'farZinc';
        height = 7 + next() * 10;
      } else if (city) {
        model = i === 4 ? (type < 0.55 ? 'farFlats' : 'farOffices') : (type < 0.6 ? 'farTerrace' : 'farBrick');
        height = i === 4 ? 12 + 39 * next() : 9 + 17 * next();
      }
      const yaw = city ? -0.42 + 0.41 * (next() - 0.5) : (next() - 0.5) * 0.7;
      place(model, x, y, base - 7, yaw, [along, 16 + 17 * next(), height + 7]);
    }
  }
  return Array.from(groups, ([material, { vertices, indices }]) => {
    const mesh = { id: 'farCoast/' + material, material, vertices, indices };
    if (['farWood', 'farCanopy', 'farRidge'].includes(material))
      mesh.blend = { material: 'farClearing', weights: vertices.map(([x, y]) =>
        0.36 * step(-0.36, 0.55, forest(x / 330, y / 330))) };
    return mesh;
  });
}

// Rybitwia Mielizna between Rewa and Kuźnica. Sweep the mapped islands
// separately from the distant shore so the channels between them stay open.
function sandbars({ Shapes, noise }) {
  const sand = new Shapes(), relief = noise(1257);
  const edges = [], changes = new Map();
  for (const { tags, line } of ways) {
    if (tags.natural !== 'coastline' ||
        !line.every(([x, y]) => x > -11000 && x < -5500 && y > -4000 && y < 2600)) continue;
    for (let i = 1; i < line.length; i++) {
      const [x, y] = line[i - 1], [u, v] = line[i];
      if (y === v) continue;
      const low = Math.min(y, v), high = Math.max(y, v);
      changes.set(low, (changes.get(low) ?? 0) + 1);
      changes.set(high, (changes.get(high) ?? 0) - 1);
      edges.push({ low, high, at: h => x + (u - x) * ((h - y) / (v - y)) });
    }
  }
  const levels = [...changes.keys()].sort((a, b) => a - b);
  for (let i = 1; i < levels.length; i++) {
    const south = levels[i - 1], north = levels[i], y = (south + north) / 2;
    const cuts = edges.filter(e => e.low < y && y < e.high).sort((a, b) => a.at(y) - b.at(y));
    for (let j = 0; j < cuts.length; j += 2) {
      const cross = h => {
        const left = cuts[j].at(h), right = cuts[j + 1].at(h), middle = (left + right) / 2;
        // Where one bar splits in two, both sections meet at the same level.
        const crest = changes.get(h) ? -0.03 : Math.min(0.02 * (right - left), 0.19 + 0.12 * relief(middle / 80, h / 80));
        return [position(left, h, -0.03), position(middle, h, crest), position(right, h, -0.03)];
      };
      const a = cross(south), b = cross(north);
      for (let k = 0; k < 2; k++) {
        if (Math.fround(a[k][0]) < Math.fround(a[k + 1][0])) sand.polygon('farShoal', [a[k], a[k + 1], b[k]]);
        if (Math.fround(b[k][0]) < Math.fround(b[k + 1][0])) sand.polygon('farShoal', [b[k], a[k + 1], b[k + 1]]);
      }
    }
  }
  return sand.meshes('farBars');
}

function models({ part }) {
  const box = (material, x, z, width, height, depth) => part('box', material, [x, 0, z], [width, depth, height]);
  const beam = (a, z, b, top, size, material = 'farRed') => part('box', material, [(a + b) / 2, 0, (z + top) / 2],
    [size, 7, Math.hypot(b - a, top - z)], { tilt: Math.atan2(b - a, top - z) });
  const result = {};
  for (const material of ['farPlaster', 'farStone', 'farClay', 'farZinc'])
    result[material] = { parts: [box(material, 0, 0.5, 1, 1, 1)] };
  result.farGrove = { parts: [
    part('crown', 'farCanopy', [1, 0, 1], [29, 19, 17]),
    part('stem', 'farWood', [-8, 2, 2], [12, 12, 21], { sides: 5, taper: 0.08 }),
  ] };

  // Model the facade in horizontal sections. At 20 km, separate panes laid
  // over a solid wall can occupy the same depth sample as the wall.
  result.farFlats = { parts: [
    box('farZinc', 0.39, 0.46, 0.22, 0.92, 0.8), box('farPlaster', -0.11, 0.26, 0.78, 0.52, 1),
    box('farPane', -0.11, 0.57, 0.78, 0.1, 0.95), box('farStone', -0.11, 0.69, 0.78, 0.14, 1),
    box('farGlass', -0.38, 0.81, 0.24, 0.1, 0.94), box('farPane', 0.01, 0.81, 0.54, 0.1, 0.94),
    box('farPlaster', -0.11, 0.9, 0.78, 0.08, 1), box('farQuay', 0.08, 0.97, 0.28, 0.06, 0.48),
  ] };
  result.farOffices = { parts: [
    box('farStone', -0.41, 0.5, 0.18, 1, 1), box('farSlate', 0, 0.32, 0.64, 0.64, 0.94),
    box('farCool', 0, 0.67, 0.64, 0.06, 0.94), box('farPane', 0, 0.81, 0.64, 0.22, 0.94),
    box('farPlaster', 0, 0.94, 0.68, 0.04, 1), box('farStone', 0.41, 0.39, 0.18, 0.78, 0.86),
  ] };
  result.farTerrace = { parts: [
    box('farZinc', -0.41, 0.46, 0.18, 0.92, 1), box('farPlaster', 0.09, 0.31, 0.82, 0.62, 1),
    box('farPane', 0.09, 0.68, 0.82, 0.12, 0.88), box('farStone', 0.09, 0.8, 0.82, 0.12, 1),
    box('farPlaster', -0.12, 0.93, 0.38, 0.14, 0.8),
  ] };
  result.farBrick = { parts: [
    box('farClay', 0.16, 0.43, 0.68, 0.86, 0.94), box('farSlate', 0.16, 0.91, 0.68, 0.1, 1),
    box('farQuay', -0.34, 0.32, 0.32, 0.64, 0.86), box('farStone', -0.24, 0.78, 0.12, 0.28, 0.86),
  ] };
  result.farWarehouse = { parts: [
    box('farQuay', 0, 0.35, 1, 0.7, 1), box('farCool', -0.39, 0.75, 0.22, 0.1, 1),
    box('farBlue', 0.11, 0.75, 0.78, 0.1, 1), box('farStone', 0, 0.9, 1.04, 0.2, 1.06),
  ] };

  // Sea Towers share a podium and a glazed bridge. The mast reaches 141.6 m.
  function tower(x, h, bands) {
    const floors = [], pitch = (h - 22) / bands;
    for (let i = 0; i < bands; i++) {
      const z = 16 + i * pitch, center = z + (pitch + 1.5) / 2;
      floors.push(box(i % 3 ? 'farPlaster' : 'farStone', x, z + 0.75, 26, 1.5, 33));
      if (i % 3 === 1) {
        const side = i % 2 ? 1 : -1;
        floors.push(box(i % 4 ? 'farGlass' : 'farCool', x + 8 * side, center, 10, pitch - 1.5, 30),
          box('farPane', x - 5 * side, center, 16, pitch - 1.5, 30));
      } else floors.push(box('farPane', x, center, 26, pitch - 1.5, 30));
    }
    return [...floors,
      ...[-1, 1].map(side => box(side < 0 ? 'farStone' : 'farWhite', x + side * 14.5, (10 + h) / 2, 3, h - 22, 31)),
      box('farStone', x, h - 4.5, 31, 3, 32), box('farWhite', x + 2, h - 1.5, 23, 3, 26),
    ];
  }
  result.farSeaTowers = { parts: [
    box('farStone', 0, 7, 86, 18, 45), box('farPane', 0, 58, 15, 23, 16),
    ...tower(-23, 95, 12), ...tower(23, 125.4, 17),
    box('farHull', 22, 132.4, 1.8, 14, 1.8), box('farBeacon', 22, 140.5, 2.2, 2.2, 2.2),
  ] };
  for (const raised of [false, true]) {
    const paint = raised ? 'farBlue' : 'farRed';
    const [arm, end] = raised ? [38, 104] : [68, 55];
    result[raised ? 'farRaisedCrane' : 'farCrane'] = { parts: [
      beam(-21, 0, -11, 55, 5, paint), beam(16, 0, 11, 55, 5, paint),
      beam(-12, 55, 0, 86, 4, paint), beam(12, 55, 0, 86, 4, paint),
      beam(-52, 55, 0, 85, 1.8, paint), beam(0, 85, arm, end, 1.8, paint),
      box(paint, -20, 55, 68, 5, 8), beam(12, 55, arm, end, 5, paint),
      box('farStone', -29, 63, 23, 11, 14), box('farCool', 12, 49, 7, 7, 10),
      box('farBeacon', raised ? arm : 0, raised ? end : 86, 3, 3, 3),
    ] };
  }
  result.farSilos = { parts: [
    ...[-27, -9, 9, 27].map(x => part('frustum', 'farPlaster', [x, 0, 15], [17, 17, 40])),
    box('farQuay', 0, 36, 68, 3, 6), box('farStone', -30, 42, 12, 12, 14),
    box('farCool', -30, 46, 13, 3, 15),
  ] };
  result.farGantry = { parts: [
    beam(-76, 0, -68, 96, 10), beam(76, 0, 68, 96, 10),
    box('farRed', 0, 98, 167, 10, 15), box('farStone', 11, 106, 31, 8, 18),
    box('farBeacon', -79, 104, 3, 3, 3), box('farBeacon', 79, 104, 3, 3, 3),
  ] };
  result.farStack = { parts: [
    box('farStone', 0, -3, 24, 6, 24), box('farBeacon', 0, 161, 4, 3, 4),
    ...Array.from({ length: 8 }, (_, i) =>
      box(i % 2 ? 'farRed' : 'farWhite', 0, 10 + 20 * i, 13 - i * 0.8, 20, 13 - i * 0.8)),
  ] };
  result.farOffice = { parts: [box('farPane', 0, 78, 42, 156, 45), box('farStone', 2, 168, 2, 24, 2)] };
  result.farFreighter = { parts: [
    part('frustum', 'farRed', [0, 0, -1.5], [169, 25, 9], { taper: 1.06 }),
    part('frustum', 'farHull', [0, 0, 7.5], [179, 26.5, 9], { taper: 1.12 }),
    box('farWhite', -66, 22, 15, 20, 20), box('farCool', -66, 34, 23, 4, 28),
    box('farWhite', -66, 37, 24, 2, 28), box('farRed', -78, 24, 7, 24, 9),
    box('farHull', -78, 36, 7, 3, 9), box('farStone', -61, 43, 1.7, 10, 1.7),
    box('farCool', -61, 49, 2, 2, 2), box('farStone', 85, 19, 1.4, 14, 1.4),
    ...['farRed', 'farBlue', 'farOchre', 'farStone', 'farRed', 'farBlue'].map((m, i) =>
      box(m, -45 + i * 21, 17, 20, 10, 20)),
    ...['farStone', 'farRed', 'farBlue'].map((m, i) => box(m, -45 + i * 42, 24, 19, 4, 19)),
  ] };
  return result;
}

/** A distant silhouette for the bay. Heights, building masses and ships are illustrative. */
export function mainland(kit) {
  const materials = Object.fromEntries(Object.entries(colors).map(([id, color]) =>
    [id, { color, metallic: 0, roughness: 0.78 }]));
  const instances = [];
  function place(model, x, y, height, yaw, scale = [1, 1, 1]) {
    instances.push({ id: model + '/' + instances.length, model, at: position(x, y, height), yaw, scale, variation: 0 });
  }

  place('farSeaTowers', seaTowers[0], seaTowers[1], 2, -0.3);
  place('farOffice', -7077, -33013, 20, -0.1); // Olivia Star, Gdańsk
  place('farStack', -12889, -16312, 14, 0);
  place('farGantry', -11130, -18210, 5, -0.5);
  for (let i = 0; i < 6; i++) {
    // Leave the central berth occupied by the gantry clear.
    if (i !== 2) place(i % 3 ? 'farRaisedCrane' : 'farCrane', -10810 - 164 * i, -18243 + 22 * i, i < 4 ? 4 : 2, 0.5);
    place(i % 2 ? 'farCrane' : 'farRaisedCrane', 1860 + 175 * i, -33740 - 67 * i, 6, 0.8);
  }
  place('farSilos', -8280, -18755, 2, -0.34);
  place('farRaisedCrane', -8400, -18640, 2, -0.6, [0.7, 0.7, 0.7]);
  place('farCrane', -8535, -18652, 2, 2.25, [0.84, 0.84, 0.84]);
  place('farCrane', -8710, -18664, 4, -0.3, [0.63, 0.63, 0.63]);
  place('farFreighter', -4470, -11380, 0, -0.35);
  place('farFreighter', -6440, -12350, 0, 0.25, [1.32, 1.17, 1.12]);
  place('farFreighter', -1270, -17500, 0, -0.74);
  const meshes = landscape(kit, place);
  return { materials, finishes: {}, models: models(kit), tiles: [
    { id: 'farCoast', meshes, instances: [] }, { id: 'farSkyline', meshes: [], instances },
    { id: 'farBars', meshes: sandbars(kit), instances: [] },
  ] };
}
