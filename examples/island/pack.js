import { part } from '@map3d/kit';

const TURN = Math.PI / 2;

/** A round bar lying along the model's forward axis, +Y. */
const bar = (material, [x, y, z], [width, length, height], extra = {}) =>
  part('frustum', material, [y, -x, z], [height, width, length], { yaw: TURN, tilt: TURN, ...extra });
/** A wheel or axle lying along X. */
const axle = (material, center, diameter, width) =>
  part('frustum', material, center, [diameter, diameter, width], { tilt: TURN });

const colors = {
  grass: [0.42, 0.57, 0.27], meadow: [0.54, 0.64, 0.31], woodland: [0.31, 0.45, 0.22],
  sand: [0.93, 0.83, 0.61], wetSand: [0.7, 0.58, 0.41], rock: [0.63, 0.6, 0.56], cliff: [0.52, 0.49, 0.47],
  path: [0.8, 0.68, 0.49], ballast: [0.56, 0.51, 0.46], crop: [0.88, 0.74, 0.31], soil: [0.5, 0.35, 0.22],
  foam: [0.93, 0.98, 0.97], stone: [0.72, 0.67, 0.6], arch: [0.77, 0.69, 0.57],
  plank: [0.62, 0.44, 0.28], trunk: [0.42, 0.29, 0.19], birch: [0.9, 0.88, 0.82],
  pine: [0.13, 0.36, 0.24], fir: [0.18, 0.43, 0.27],
  leaf: [0.33, 0.57, 0.18], lime: [0.5, 0.68, 0.22], olive: [0.42, 0.55, 0.27],
  white: [0.97, 0.95, 0.9], cream: [0.97, 0.88, 0.69], ochre: [0.93, 0.68, 0.3], rose: [0.91, 0.55, 0.47],
  sky: [0.52, 0.72, 0.8], sage: [0.6, 0.73, 0.57], barn: [0.68, 0.2, 0.15],
  terracotta: [0.78, 0.33, 0.19], brick: [0.64, 0.25, 0.17], slate: [0.32, 0.38, 0.46],
  glass: [0.2, 0.3, 0.36], lit: [0.34, 0.33, 0.3], door: [0.21, 0.36, 0.38],
  red: [0.84, 0.13, 0.1], navy: [0.08, 0.2, 0.34], gold: [0.98, 0.74, 0.22], canvas: [0.98, 0.95, 0.86],
  iron: [0.17, 0.18, 0.2], steel: [0.62, 0.64, 0.66], brass: [0.86, 0.66, 0.28],
  cloud: [1, 1, 1], smoke: [0.9, 0.9, 0.9], fleece: [0.96, 0.94, 0.88], face: [0.16, 0.14, 0.13],
  poppy: [0.95, 0.2, 0.13], daisy: [1, 0.97, 0.85], lavender: [0.62, 0.45, 0.85],
  lantern: [1, 0.86, 0.55], beacon: [1, 0.95, 0.8], headlamp: [1, 0.92, 0.7], burner: [1, 0.72, 0.3],
  dark: [0.03, 0.03, 0.035],
};
const metals = { steel: 0.8, brass: 0.7 };
const smooth = { wetSand: 0.4, glass: 0.12, lit: 0.12, steel: 0.35, brass: 0.35, red: 0.45, navy: 0.5, gold: 0.5 };

/** Sea colours from the shore to open water. Neighbours are close enough to read as a gradient. */
export const SEA = Array.from({ length: 30 }, (_, i) => 'sea' + String(i).padStart(2, '0'));
const shades = [[0.55, 0.88, 0.8], [0.25, 0.74, 0.74], [0.09, 0.53, 0.63], [0.05, 0.36, 0.5], [0.04, 0.27, 0.42]];
function seaColor(t) {
  const at = t * (shades.length - 1);
  const i = Math.min(shades.length - 2, Math.floor(at));
  return shades[i].map((v, k) => v + (shades[i + 1][k] - v) * (at - i));
}

function conifer(needles, height, width, tiers) {
  const parts = [part('frustum', 'trunk', [0, 0, height * 0.1], [0.42, 0.42, height * 0.24], { taper: 0.8 })];
  for (let i = 0; i < tiers; i++) {
    const t = i / tiers;
    const spread = width * (1 - t * 0.82);
    const rise = height * 0.88 / tiers;
    parts.push(part('frustum', needles, [0, 0, height * 0.14 + rise * (i + 0.62)],
      [spread, spread, rise * 1.42], { taper: 0.22, yaw: i * 0.42 }));
  }
  return { parts };
}

function broadleaf(bark, leaves, height, width) {
  const w = width;
  const crown = (x, y, z, s, i) => {
    const yaw = i * 0.9, c = Math.cos(yaw) * w, d = Math.sin(yaw) * w;
    return part('crown', leaves[i % leaves.length], [x * c + y * d, y * c - x * d, z * height],
      [s * w, s * w, s * w * 0.88], { yaw });
  };
  return { parts: [
    part('frustum', bark, [0, 0, height * 0.22], [0.4, 0.4, height * 0.5], { taper: 0.6 }),
    crown(0, 0, 0.66, 0.78, 0), crown(0.24, 0.06, 0.54, 0.58, 1), crown(-0.2, 0.16, 0.56, 0.6, 2),
    crown(0.02, -0.26, 0.55, 0.56, 3), crown(-0.13, -0.12, 0.82, 0.5, 4), crown(0.14, 0.14, 0.84, 0.46, 5),
  ] };
}

const sail = (material, y, z, length, height) =>
  part('taperedBox', material, [0, y, z + height / 2], [0.07, length, height], { taper: 0.04 });

const hull = (paint, width, length, height) => [
  part('frustum', paint, [0, 0, height * 0.28], [width, length, height], { taper: 1.32 }),
  part('frustum', 'white', [0, 0, height * 0.8], [width * 1.35, length * 1.33, 0.1]),
  part('frustum', 'plank', [0, 0, height * 0.84], [width * 1.18, length * 1.2, 0.08]),
];

const wheels = (rows, diameter) => rows.flatMap(y => [
  axle('iron', [-0.62, y, diameter / 2], diameter, 0.16), axle('iron', [0.62, y, diameter / 2], diameter, 0.16),
]);

const carriage = paint => ({ parts: [
  part('box', 'iron', [0, 0, 0.56], [1.5, 4, 0.2]),
  part('box', paint, [0, 0, 1.13], [1.8, 4, 0.95]),
  part('box', 'canvas', [0, 0, 1.92], [1.74, 3.94, 0.68]),
  ...[-1.35, -0.45, 0.45, 1.35].map(y => part('box', 'lit', [0, y, 1.94], [1.8, 0.62, 0.5])),
  part('taperedBox', 'slate', [0, 0, 2.38], [2, 4.2, 0.26], { taper: 0.8 }),
  ...wheels([-1.3, 1.3], 0.66),
] });

/** Every model is an assembly of the engine's four basic solids. */
const models = {
  fir: conifer('fir', 6.4, 3.2, 6),
  pine: conifer('pine', 8, 3.4, 7),
  spruce: conifer('pine', 5, 2.5, 5),
  oak: broadleaf('trunk', ['leaf', 'olive'], 5.4, 4.3),
  linden: broadleaf('trunk', ['lime', 'leaf'], 5.9, 3.6),
  silver: broadleaf('birch', ['lime'], 5.6, 2.7),
  bush: { parts: [
    part('crown', 'olive', [0, 0, 0.35], [1.3, 1.2, 0.95]), part('crown', 'leaf', [0.5, 0.2, 0.26], [0.9, 0.9, 0.7]),
  ] },
  boulder: { parts: [
    part('crown', 'rock', [0, 0, 0.18], [1.7, 1.35, 1.1], { tilt: 0.3 }),
    part('crown', 'cliff', [0.75, 0.25, 0.08], [0.95, 0.85, 0.65], { yaw: 0.7 }),
  ] },
  poppies: { parts: [part('crown', 'poppy', [0.35, 0, 0.24], [0.2, 0.2, 0.17], { repeat: 5 }),
    part('crown', 'poppy', [0.1, 0.1, 0.3], [0.2, 0.2, 0.17])] },
  daisies: { parts: [part('crown', 'daisy', [0.38, 0, 0.2], [0.18, 0.18, 0.13], { repeat: 6 })] },
  lavender: { parts: [part('crown', 'lavender', [0.28, 0, 0.26], [0.22, 0.22, 0.5], { repeat: 5 })] },
  sheep: { parts: [
    part('crown', 'fleece', [0, 0, 0.62], [0.72, 1.12, 0.72]), part('crown', 'face', [0, 0.6, 0.76], [0.3, 0.42, 0.34]),
    ...[[-0.2, -0.3], [0.2, -0.3], [-0.2, 0.3], [0.2, 0.3]].map(([x, y]) => part('box', 'face', [x, y, 0.2], [0.1, 0.1, 0.4])),
  ] },
  vine: { parts: [part('taperedBox', 'leaf', [0, 0, 0.5], [1.1, 0.5, 0.9], { taper: 0.75 }),
    part('crown', 'lime', [0.2, 0, 0.95], [0.7, 0.55, 0.4]), part('crown', 'lavender', [-0.3, -0.2, 0.55], [0.24, 0.24, 0.34])] },
  haystack: { parts: [part('frustum', 'crop', [0, 0, 0.6], [1.7, 1.7, 1.2], { taper: 0.88 }),
    part('crown', 'crop', [0, 0, 1.2], [1.56, 1.56, 1.1])] },
  lamp: { parts: [
    part('frustum', 'iron', [0, 0, 1.3], [0.16, 0.16, 2.6], { taper: 0.6 }),
    part('crown', 'lantern', [0, 0, 2.72], [0.42, 0.42, 0.46]),
    part('frustum', 'iron', [0, 0, 2.98], [0.52, 0.52, 0.18], { taper: 0.2 }),
  ] },
  lighthouse: { parts: [
    part('frustum', 'stone', [0, 0, 0.1], [6, 6, 2.2], { taper: 0.92 }),
    ...[0, 1, 2, 3, 4].map(i => {
      const base = 3.9 - i * 0.36;
      return part('frustum', i % 2 ? 'red' : 'white', [0, 0, 2.4 + i * 2.4], [base, base, 2.4], { taper: 1 - 0.36 / base });
    }),
    part('frustum', 'iron', [0, 0, 13.35], [3.4, 3.4, 0.3]),
    part('frustum', 'steel', [1.55, 0, 13.85], [0.08, 0.08, 0.8], { repeat: 10 }),
    part('frustum', 'steel', [0, 0, 14.26], [3.25, 3.25, 0.07]),
    part('frustum', 'glass', [0, 0, 13.8], [1.9, 1.9, 0.7]),
    part('frustum', 'iron', [0.92, 0, 14.9], [0.1, 0.1, 1.6], { repeat: 8 }),
    part('frustum', 'red', [0, 0, 16.1], [2.5, 2.5, 1.1], { taper: 0.14 }),
    part('crown', 'brass', [0, 0, 16.75], [0.36, 0.36, 0.36]),
  ] },
  beam: { parts: [part('crown', 'beacon', [0, 0.25, 0], [0.8, 0.8, 1])] },
  mill: { parts: [
    part('frustum', 'stone', [0, 0, 0.4], [4.6, 4.6, 1.8], { taper: 0.94 }),
    part('frustum', 'white', [0, 0, 4], [4.1, 4.1, 5.6], { taper: 0.68 }),
    part('frustum', 'brick', [0, 0, 7.55], [3.3, 3.3, 1.6], { taper: 0.2 }),
    bar('trunk', [0, 1.5, 6.9], [0.34, 1.6, 0.34]),
    part('box', 'door', [0, 1.92, 1.9], [0.9, 0.2, 1.7]),
  ] },
  sails: { parts: [0, 1, 2, 3].flatMap(i => {
    const a = i * TURN;
    const spin = (x, z) => [x * Math.cos(a) + z * Math.sin(a), 0, z * Math.cos(a) - x * Math.sin(a)];
    return [
      part('box', 'trunk', spin(0, 2.35), [0.16, 0.14, 4.7], { tilt: a }),
      part('box', 'canvas', spin(0.48, 2.9), [0.86, 0.06, 3.3], { tilt: a }),
    ];
  }) },
  sloop: { parts: [...hull('navy', 1.25, 4, 1.05),
    part('frustum', 'plank', [0, 0.25, 3.7], [0.14, 0.14, 6.2], { taper: 0.6 }),
    sail('canvas', -0.95, 1.5, 2.3, 4.8), sail('red', 1.35, 1.35, 1.9, 3.7),
    part('box', 'white', [0, -0.9, 1.08], [0.8, 1.2, 0.4])] },
  yacht: { parts: [...hull('white', 1.2, 4.2, 1.05),
    part('frustum', 'plank', [0, 0.25, 3.9], [0.14, 0.14, 6.6], { taper: 0.6 }),
    sail('canvas', -0.98, 1.5, 2.4, 5.2), sail('gold', 1.4, 1.35, 1.9, 4)] },
  trawler: { parts: [...hull('red', 1.7, 4.4, 1.35),
    part('box', 'white', [0, -0.7, 1.75], [1.3, 1.5, 1.35]), part('box', 'lit', [0, -0.7, 2], [1.36, 1.1, 0.46]),
    part('box', 'navy', [0, -0.7, 2.5], [1.55, 1.8, 0.14]),
    part('frustum', 'iron', [0, 1.1, 2.4], [0.14, 0.14, 2.8], { taper: 0.6 }),
    part('crown', 'lantern', [0, 1.1, 3.85], [0.26, 0.26, 0.26])] },
  dinghy: { parts: [...hull('sage', 0.8, 2, 0.6), part('box', 'trunk', [0, 0, 0.58], [0.9, 0.24, 0.07])] },
  wake: { parts: [part('taperedBox', 'foam', [-0.75, -2.6, 0.03], [0.22, 3.2, 0.05], { yaw: 0, tilt: 0, taper: 0.5 }),
    part('taperedBox', 'foam', [0.75, -2.6, 0.03], [0.22, 3.2, 0.05], { taper: 0.5 })] },
  engine: { parts: [
    part('box', 'iron', [0, 0, 0.62], [1.4, 4.3, 0.26]),
    bar('red', [0, 0.7, 1.45], [1.3, 2.7, 1.3]), bar('iron', [0, 2.12, 1.45], [1.36, 0.22, 1.36]),
    ...[-0.1, 0.8, 1.6].map(y => bar('brass', [0, y, 1.45], [1.36, 0.09, 1.36])),
    part('box', 'red', [0, -1.3, 1.65], [1.75, 1.5, 1.8]), part('box', 'lit', [0, -1.3, 2.1], [1.81, 0.9, 0.6]),
    part('taperedBox', 'iron', [0, -1.3, 2.68], [2, 1.9, 0.26], { taper: 0.8 }),
    part('frustum', 'iron', [0, 1.65, 2.45], [0.36, 0.36, 1], { taper: 1.7 }),
    part('crown', 'brass', [0, 0.45, 2.16], [0.56, 0.56, 0.66]),
    part('taperedBox', 'iron', [0, 2.35, 0.42], [1.5, 0.5, 0.5], { taper: 0.6 }),
    part('crown', 'headlamp', [0, 2.3, 1.85], [0.42, 0.3, 0.42]),
    ...wheels([-1.4, -0.3, 0.75], 0.94), ...wheels([1.7], 0.6),
  ] },
  tender: { parts: [part('box', 'iron', [0, 0, 0.6], [1.5, 2.3, 0.2]), part('box', 'red', [0, 0, 1.15], [1.7, 2.3, 0.95]),
    part('crown', 'dark', [0, 0, 1.6], [1.45, 2, 0.7]), ...wheels([-0.65, 0.65], 0.66)] },
  coach: carriage('red'), saloon: carriage('navy'),
  puff: { parts: [part('crown', 'smoke', [0, 0, 0], [1, 1, 0.9]), part('crown', 'smoke', [0.34, 0.2, 0.12], [0.7, 0.7, 0.66])] },
  cloud: { parts: [
    [0, 0, 0, 9, 6, 4.6], [4.4, 0.8, -0.5, 6.4, 5, 3.4], [-4.6, -0.6, -0.5, 6.6, 5, 3.2],
    [1.9, -1.5, 1.4, 5.4, 4.4, 3.6], [-2.2, 1.2, 1.2, 5.6, 4.4, 3.4], [7.2, 0, -0.9, 4, 3.4, 2.1], [-7.4, 0.3, -0.9, 4, 3.3, 2],
  ].map(([x, y, z, a, b, c], i) => part('crown', 'cloud', [x, y, z], [a, b, c], { yaw: i * 0.13 })) },
  balloon: { parts: [
    ...['red', 'canvas'].map((color, i) => part('crown', color, [1.02, 0, 7.6], [4.3, 3.3, 7], { repeat: 6, yaw: i * Math.PI / 6 })),
    part('frustum', 'gold', [0, 0, 4.55], [1.5, 1.5, 1.4], { taper: 2 }),
    part('crown', 'burner', [0, 0, 3.3], [0.5, 0.5, 0.9]),
    ...[-0.5, 0.5].flatMap(x => [-0.5, 0.5].map(y => part('box', 'trunk', [x, y, 2.7], [0.05, 0.05, 2.7]))),
    part('taperedBox', 'plank', [0, 0, 0.8], [1.1, 1.1, 1], { taper: 1.15 }), part('box', 'trunk', [0, 0, 1.32], [1.36, 1.36, 0.12]),
  ] },
  gull: { parts: [
    part('crown', 'white', [0, 0, 0], [0.26, 0.9, 0.26]),
    part('box', 'white', [0.55, 0, 0.18], [1.1, 0.32, 0.05], { tilt: -0.34 }),
    part('box', 'white', [-0.55, 0, 0.18], [1.1, 0.32, 0.05], { tilt: 0.34 }),
    part('box', 'iron', [1.12, 0, 0.36], [0.24, 0.24, 0.05], { tilt: -0.34 }),
    part('box', 'iron', [-1.12, 0, 0.36], [0.24, 0.24, 0.05], { tilt: 0.34 }),
  ] },
};

const materials = Object.fromEntries(Object.entries(colors).map(([id, color]) =>
  [id, { color, roughness: smooth[id] ?? 0.86, metallic: metals[id] ?? 0 }]));
SEA.forEach((id, i) => { materials[id] = { color: seaColor(i / (SEA.length - 1)), roughness: 0.2, metallic: 0 }; });

const ground = ['grass', 'meadow', 'woodland', 'sand', 'wetSand', 'rock', 'cliff', 'path', 'ballast', 'soil'];
const roofs = ['terracotta', 'brick', 'slate'];
const crowns = ['pine', 'fir', 'leaf', 'lime', 'olive'];
const finish = (kind, ids) => ids.map(id => [id, kind]);

export const pack = {
  id: 'example.island', version: '1.0.0', format: 1, minEngine: '0.4.0',
  materials, models,
  finishes: Object.fromEntries([
    ...finish('grass', ['grass', 'meadow', 'woodland']), ...finish('grain', ['sand', 'wetSand', 'path', 'soil', 'crop']),
    ...finish('rock', ['rock', 'cliff']), ...finish('plaster', ['white', 'cream', 'ochre', 'rose', 'sky', 'sage']),
    ...finish('asphalt', ['ballast']), ...finish('brick', ['stone', 'arch']), ...finish('timber', ['plank', 'barn']),
    ...finish('tiles', roofs), ...finish('foliage', ['leaf', 'lime', 'olive']), ...finish('evergreen', ['pine', 'fir']),
    ...finish('sea', SEA), ...finish('window', ['glass', 'lit']),
  ]),
  weather: {
    wet: ['sand', 'wetSand', 'rock', 'cliff', 'path', 'ballast', 'soil', 'stone', 'arch', 'plank', ...roofs],
    snow: [...ground, ...roofs, ...crowns, 'stone', 'arch', 'plank', 'poppy', 'daisy', 'lavender'],
  },
  lighting: {
    fixtures: { street: 'lamp' },
    emitters: {
      lit: { trigger: 'night', radiance: [4.6, 2.5, 0.85], reach: 0 },
      lantern: { trigger: 'night', radiance: [6, 3.2, 1.2], reach: 10 },
      burner: { trigger: 'night', radiance: [8, 3.6, 0.9], reach: 13 },
      beacon: { trigger: 'headlights', radiance: [4.4, 4, 2.9], reach: 100 },
      headlamp: { trigger: 'headlights', radiance: [8, 6, 3.4], reach: 26 },
    },
  },
};
