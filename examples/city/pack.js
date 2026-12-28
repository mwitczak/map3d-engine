import {
  bench,
  bicycleRack,
  bollard,
  bramble,
  broadleafTree,
  coniferTree,
  deciduous,
  evergreen,
  fern,
  finish,
  grove,
  part,
  shrub,
  streetLamp,
  tallGrass,
  trafficSignal,
  transitShelter,
  turf,
  weeds,
  withDistance,
} from '@map3d/kit';
import { signModels } from '@map3d/city';
import { manifest } from '@map3d/roads-pl';

export const TREE = 20;

const colors = {
  ground: [0.50, 0.47, 0.42], urban: [0.44, 0.41, 0.37], courtyard: [0.56, 0.52, 0.47],
  parking: [0.42, 0.41, 0.40], yard: [0.52, 0.48, 0.41], embankment: [0.31, 0.40, 0.20],
  park: [0.35, 0.46, 0.22], meadow: [0.37, 0.45, 0.22], forest: [0.25, 0.37, 0.20], water: [0.10, 0.17, 0.18],
  asphalt: [0.22, 0.22, 0.24], sidewalk: [0.56, 0.54, 0.50], kerb: [0.48, 0.46, 0.43],
  lane: [0.86, 0.85, 0.80], crossing: [0.88, 0.87, 0.82], cycleway: [0.55, 0.25, 0.20],
  manhole: [0.27, 0.27, 0.26], drain: [0.21, 0.23, 0.22], tunnel: [0.06, 0.07, 0.09],
  slab: [0.52, 0.50, 0.47], parapet: [0.36, 0.38, 0.40],
  ballast: [0.34, 0.32, 0.29], steel: [0.58, 0.59, 0.61], wire: [0.20, 0.24, 0.22],
  cream: [0.87, 0.83, 0.74], ochre: [0.82, 0.68, 0.44], terracotta: [0.69, 0.42, 0.31],
  sandstone: [0.76, 0.69, 0.56], sage: [0.66, 0.71, 0.61], rose: [0.78, 0.62, 0.56],
  paleGrey: [0.74, 0.74, 0.72], stone: [0.58, 0.56, 0.52], brick: [0.53, 0.28, 0.20],
  glassWall: [0.26, 0.34, 0.40], trim: [0.56, 0.53, 0.48],
  cornice: [0.76, 0.73, 0.67], railing: [0.24, 0.26, 0.29],
  awningGreen: [0.16, 0.34, 0.26], awningRed: [0.48, 0.19, 0.16], awningTrim: [0.86, 0.80, 0.66],
  shopLit: [0.95, 0.76, 0.42], hvac: [0.46, 0.48, 0.50],
  clayRoof: [0.54, 0.25, 0.18], slateRoof: [0.27, 0.28, 0.30], copperRoof: [0.32, 0.52, 0.44], flatRoof: [0.34, 0.34, 0.35],
  glazing: [0.20, 0.24, 0.28], litGlass: [0.24, 0.27, 0.28], archGlass: [0.19, 0.23, 0.27], archLitGlass: [0.24, 0.27, 0.28],
  bark: [0.32, 0.28, 0.24], birchBark: [0.82, 0.81, 0.77], pineBark: [0.55, 0.36, 0.24],
  linden: [0.33, 0.45, 0.18], maple: [0.36, 0.47, 0.19], oak: [0.32, 0.41, 0.18],
  birch: [0.42, 0.50, 0.22], pine: [0.23, 0.33, 0.20], spruce: [0.16, 0.27, 0.17],
  weed: [0.29, 0.39, 0.18], fern: [0.32, 0.42, 0.17], bramble: [0.24, 0.32, 0.16], ears: [0.52, 0.46, 0.27],
  tramGreen: [0.12, 0.42, 0.24], tramYellow: [0.88, 0.72, 0.14], tramWhite: [0.90, 0.90, 0.88],
  tramRoof: [0.34, 0.36, 0.37], tramGlass: [0.12, 0.15, 0.19],
  headlight: [0.98, 0.95, 0.86], taillight: [0.82, 0.12, 0.10], bird: [0.26, 0.28, 0.31],
  lampPole: [0.34, 0.36, 0.39], lampHousing: [0.24, 0.27, 0.30],
  lampSodium: [1.0, 0.72, 0.34], lampLed: [0.92, 0.96, 1.0], lampWarm: [1.0, 0.84, 0.56],
  avenueLed: [0.92, 0.96, 1.0],
  fenceMetal: [0.30, 0.33, 0.36], hedge: [0.25, 0.38, 0.18], hedgeTop: [0.32, 0.46, 0.22],
  planterStone: [0.62, 0.59, 0.54], soil: [0.28, 0.22, 0.17], wood: [0.58, 0.38, 0.22],
  signWhite: [0.92, 0.92, 0.89],
  signalGreen: [0.24, 0.88, 0.46], shelterGlass: [0.34, 0.46, 0.54],
};

const roughness = {
  water: 0.15, glazing: 0.12, litGlass: 0.12, archGlass: 0.12, archLitGlass: 0.12,
  glassWall: 0.18, tramGlass: 0.12, shelterGlass: 0.14, steel: 0.35, copperRoof: 0.55,
  headlight: 0.2, taillight: 0.2, lampSodium: 0.2, lampLed: 0.2, lampWarm: 0.2, signalGreen: 0.2, shopLit: 0.24,
  lampPole: 0.45, lampHousing: 0.42, fenceMetal: 0.48, railing: 0.46, hvac: 0.52,
};
const metallic = { steel: 0.75, parapet: 0.5, wire: 0.4, tramRoof: 0.3, lampPole: 0.55, lampHousing: 0.5, fenceMetal: 0.55, railing: 0.58, hvac: 0.35 };

const materials = Object.fromEntries(
  Object.entries(colors).map(([id, color]) => [id, { color, roughness: roughness[id] ?? 0.88, metallic: metallic[id] ?? 0 }])
);

const linden = { bark: 'bark', leaves: 'linden', width: 12, low: 0.18, sprays: 72, size: 3.3, thick: 0.65 };
const maple = { bark: 'bark', leaves: 'maple', width: 11.5, low: 0.18, sprays: 68, size: 3.2, thick: 0.6 };
const oak = { bark: 'bark', leaves: 'oak', width: 13, low: 0.18, sprays: 66, size: 3.8, thick: 0.75 };
const birch = { bark: 'birchBark', leaves: 'birch', width: 7.5, low: 0.22, sprays: 46, size: 2.7, thick: 0.35, branches: 3 };
const pine = { bark: 'pineBark', needles: 'pine', width: 7.8, low: 0.52, whorls: 6, each: 5, thick: 0.44, round: true };
const spruce = { bark: 'bark', needles: 'spruce', width: 7.2, low: 0.1, whorls: 10, each: 5, thick: 0.44 };

const STEPS = [{ from: 150, every: 2, grow: 1.3, trunk: true }, { from: 480, every: 4, grow: 1.62 }];

const models = {
  ...withDistance({
    linden1: broadleafTree(11, linden), linden2: broadleafTree(12, linden),
    maple1: broadleafTree(21, maple), maple2: broadleafTree(22, maple),
    oak1: broadleafTree(31, oak), oak2: broadleafTree(32, oak),
    birch1: broadleafTree(41, birch), birch2: broadleafTree(42, birch),
    pine1: coniferTree(51, pine), spruce1: coniferTree(61, spruce),
  }, STEPS),
  ...Object.fromEntries([['groveBroad', 71, 'linden'], ['grovePine', 72, 'pine']].map(([id, seed, leaves]) => [id, grove(seed, { leaves, count: 5, spread: 9, light: true })])),
  shrub1: shrub(81, 'linden'), shrub2: shrub(82, 'maple'),
  turf1: turf(101, 'park', { radius: 1.05 }), turf2: turf(102, 'park', { radius: 1.05 }), rough1: turf(111, 'park', { radius: 0.6, blades: 220, tall: [0.14, 0.42] }),
  tallGrass1: tallGrass(121, 'park', { ears: 'ears' }), weeds1: weeds(131, 'weed'), fern1: fern(141, 'fern'), bramble1: bramble(151, 'bramble'),
  mast: {
    parts: [
      part('frustum', 'parapet', [0, 0, 0.5], [0.065, 0.065, 1.0]),
      part('box', 'parapet', [0.5, 0, 0.96], [1.0, 0.03, 0.025]),
      part('box', 'parapet', [0.35, 0, 0.87], [0.78, 0.022, 0.02], { tilt: -0.24 }),
    ],
  },
  tram: {
    parts: [
      part('taperedBox', 'tramGreen', [0, 0, 0.45], [2.4, 20.5, 0.65], { taper: 0.96 }),
      part('taperedBox', 'tramYellow', [0, 0, 0.92], [2.36, 20.3, 0.34], { taper: 0.98 }),
      part('box', 'tramGlass', [0, 0, 1.65], [2.26, 19.6, 1.15]),
      part('box', 'tramWhite', [0, 0, 2.38], [2.32, 20.1, 0.34]),
      part('box', 'tramRoof', [0, 0, 2.68], [1.6, 14.5, 0.28]),
      part('box', 'parapet', [0, 2.5, 3.3], [0.95, 1.8, 0.95]),
      part('box', 'headlight', [-0.75, 10.26, 0.56], [0.24, 0.05, 0.16], { fixedColor: true }),
      part('box', 'headlight', [0.75, 10.26, 0.56], [0.24, 0.05, 0.16], { fixedColor: true }),
      part('box', 'taillight', [-0.78, -10.26, 0.56], [0.22, 0.05, 0.14], { fixedColor: true }),
      part('box', 'taillight', [0.78, -10.26, 0.56], [0.22, 0.05, 0.14], { fixedColor: true }),
    ],
  },
  bird: {
    parts: [
      part('crown', 'bird', [0, 0, 0], [0.26, 0.9, 0.24]),
      part('box', 'bird', [0.55, 0, 0.12], [1.1, 0.34, 0.04], { tilt: -0.22 }),
      part('box', 'bird', [-0.55, 0, 0.12], [1.1, 0.34, 0.04], { tilt: 0.22 }),
    ],
  },
  lampRoad: streetLamp({ style: 'road', pole: 'lampPole', housing: 'lampHousing', bulb: 'lampSodium', height: 6.0, arm: 1.35 }),
  lampMajor: streetLamp({ style: 'road', pole: 'lampPole', housing: 'lampHousing', bulb: 'lampLed', height: 6.8, arm: 1.5 }),
  lampPark: streetLamp({ style: 'park', pole: 'lampPole', housing: 'lampHousing', bulb: 'lampWarm', height: 4.1 }),
  signal: trafficSignal({ pole: 'lampPole', housing: 'lampHousing', trim: 'signWhite', active: 'signalGreen' }),
  shelter: transitShelter({ frame: 'lampHousing', glass: 'shelterGlass', roof: 'slateRoof', bench: 'wood', accent: 'tramGreen', sign: 'tramYellow' }),
  stopPole: transitShelter({ frame: 'lampPole', glass: 'shelterGlass', roof: 'slateRoof', accent: 'tramGreen', sign: 'tramYellow', open: true }),
  bench: bench({ wood: 'wood', frame: 'lampHousing' }),
  bollard: bollard({ body: 'lampHousing', band: 'signWhite' }),
  rack: bicycleRack({ metal: 'steel', hoops: 4 }),
};

const walls = ['cream', 'ochre', 'terracotta', 'sandstone', 'sage', 'rose', 'paleGrey'];
const roofs = ['clayRoof', 'slateRoof', 'copperRoof', 'flatRoof'];
const leaves = ['linden', 'maple', 'oak', 'birch'];
const needles = ['pine', 'spruce'];
const herbs = ['weed', 'fern', 'bramble', 'ears'];

export const streetDetails = {
  manhole: 'manhole',
  drain: 'drain',
  calming: 'kerb',
  island: 'park',
  apron: 'sidewalk',
  handrail: 'parapet',
  portal: 'slab',
  tunnel: 'tunnel',
  stopBar: true,
};

export const furnitureStyle = {
  fence: 'fenceMetal',
  fencePost: 'lampHousing',
  hedge: 'hedge',
  hedgeTop: 'hedgeTop',
  wall: 'planterStone',
  retainingWall: 'slab',
  wallCap: 'kerb',
  guardRail: 'steel',
  guardRailPost: 'parapet',
  planterRim: 'planterStone',
  planterSoil: 'soil',
  platform: 'sidewalk',
  platformEdge: 'tramYellow',
  lampSpacing: 32,
  lampOffset: 0.75,
  lampDedupe: 18,
  majorStreetWidth: 9.2,
  shrubScale: 0.22,
  models: {
    lampRoad: 'lampRoad',
    lampMajor: 'lampMajor',
    lampPark: 'lampPark',
    signal: 'signal',
    shelter: 'shelter',
    stopPole: 'stopPole',
    bench: 'bench',
    bollard: 'bollard',
    rack: 'rack',
    shrub: 'shrub1',
  },
};

export const land = {
  terrain: 'ground',
  rock: 'embankment',
  rockGrade: 0.22,
  cover: {
    water: 'water',
    pavement: 'sidewalk',
    parking: 'parking',
    ballast: 'ballast',
    park: 'park',
    grass: 'park',
    garden: 'park',
    forest: 'forest',
    meadow: 'meadow',
    yard: 'yard',
    urban: 'courtyard',
  },
};

const base = {
  id: 'example.city',
  version: '1.0.0',
  format: 1,
  minEngine: '0.4.0',
  materials,
  models,
  streets: {
    road: 'asphalt',
    sidewalk: 'sidewalk',
    kerb: 'kerb',
    lane: 'lane',
    crossing: 'crossing',
    cycleway: 'cycleway',
    sidewalkWidth: 2.2,
    kerbWidth: 0.16,
    kerbHeight: 0.12,
    lineWidth: 0.14,
    dashLength: 3,
    dashGap: 4,
    crossingWidth: 4,
    stripeWidth: 0.5,
    stripeGap: 0.5,
    junctionClearance: 1,
  },
  architecture: {
    wallPalette: walls,
    facades: {
      brick: 'brick',
      glass: 'glassWall',
      stone: 'stone',
      sandstone: 'sandstone',
      plaster: 'cream',
      cream: 'cream',
      ochre: 'ochre',
      terracotta: 'terracotta',
      arch: 'archGlass',
      occupiedArch: 'archLitGlass',
      cornice: 'cornice',
      railing: 'railing',
      canopy: 'railing',
      steps: 'stone',
      awning: 'awningGreen',
      awningAlt: 'awningRed',
      awningTrim: 'awningTrim',
      shopLit: 'shopLit',
      hvac: 'hvac',
    },
    roofMaterials: {
      clay: 'clayRoof',
      slate: 'slateRoof',
      copper: 'copperRoof',
      chimney: 'brick',
    },
    flatRoof: 'flatRoof',
    pitchedRoof: 'clayRoof',
    glazing: 'glazing',
    trim: 'trim',
    balconyKinds: ['apartments', 'hotel'],
    balconyEvery: 2,
    balconyDepth: 0.9,
    bayWidth: 3.4,
    storeyHeight: 3.4,
    windowWidth: 1.5,
    windowHeight: 1.8,
    sillHeight: 0.85,
    roofSlope: 0.48,
    inferredRoof: { maxRise: 3.4, flatFromLevel: 6, palette: ['clayRoof', 'slateRoof', 'copperRoof'] },
    occupied: { glazing: 'litGlass', fraction: 0.36 },
    windowGrid: 'plain',
    archedWindowGrid: 'arched',
    townHouseLevels: [3, 5],
    wideWindowsAbove: 8,
    maxWindowRows: 12,
  },
  windowGrids: {
    plain: { glazing: 'glazing', occupied: { glazing: 'litGlass', fraction: 0.36 } },
    arched: { glazing: 'archGlass', occupied: { glazing: 'archLitGlass', fraction: 0.38 } },
  },
  bridges: {
    slab: 'slab',
    parapet: 'parapet',
    thickness: 0.85,
    parapetHeight: 1.05,
    pierSpacing: 14,
  },
  rail: {
    ballast: 'ballast',
    steel: 'steel',
    wire: 'wire',
    mast: 'mast',
    tram: 'tram',
    train: 'tram',
    tramWire: true,
    gauge: 1.435,
    railWidth: 0.1,
    railHeight: 0.05,
    bedMargin: 0.55,
    wireWidth: 0.05,
    wireHeight: 5.5,
    mastOffset: 3.1,
    mastSpacing: 26,
  },
  finishes: Object.fromEntries([
    ...finish('asphalt', ['asphalt', 'tunnel']),
    ...finish('paving', ['sidewalk', 'kerb', 'cycleway']),
    ...finish('concrete', ['slab', 'manhole', 'drain', 'lampPole', 'lampHousing', 'fenceMetal', 'railing', 'hvac']),
    ...finish('grain', ['ground', 'urban', 'courtyard', 'parking', 'yard']), ['ballast', 'gravel'],
    ['soil', 'soil'], ['meadow', 'meadow'], ['forest', 'forestFloor'],
    ...finish('grass', ['park', 'embankment', 'hedge', 'hedgeTop', ...herbs]),
    ...finish('water', ['water']),
    ...finish('plaster', [...walls, 'stone', 'sandstone', 'planterStone', 'cornice', 'awningGreen', 'awningRed', 'awningTrim']),
    ...finish('timber', ['wood']),
    ...finish('bark', ['bark', 'birchBark', 'pineBark']),
    ...finish('brick', ['brick']),
    ...finish('rock', ['trim']),
    ...finish('tiles', ['clayRoof', 'slateRoof']),
    ...finish('standingSeam', ['copperRoof']),
    ...finish('window', ['glazing', 'litGlass', 'shopLit']),
    ...finish('archedWindow', ['archGlass', 'archLitGlass']),
  ]),
  cards: Object.fromEntries([
    ['linden', deciduous([[0.68, 0.50, 0.09], [0.58, 0.38, 0.07], [0.44, 0.26, 0.06]])],
    ['maple', deciduous([[0.74, 0.40, 0.07], [0.68, 0.22, 0.05], [0.54, 0.13, 0.05]])],
    ['oak', deciduous([[0.46, 0.30, 0.08], [0.36, 0.20, 0.06], [0.26, 0.14, 0.05]], { turning: 0.65, shed: 0.25 })],
    ['birch', deciduous([[0.72, 0.54, 0.08], [0.62, 0.42, 0.06]], { turning: 0.85 })],
    ...finish(evergreen(), needles),
  ]),
  weather: {
    wet: ['asphalt', 'sidewalk', 'kerb', 'cycleway', 'ground', 'urban', 'courtyard', 'parking', 'yard', 'ballast', 'manhole', 'drain', 'slab', 'planterStone', ...roofs],
    snow: ['ground', 'urban', 'courtyard', 'parking', 'yard', 'embankment', 'park', 'forest', 'meadow', 'asphalt', 'sidewalk', 'kerb', 'cycleway', 'ballast', 'manhole', 'drain', 'slab', 'planterStone', 'soil', 'hedge', 'hedgeTop', ...herbs, ...roofs, ...leaves, ...needles],
  },
  lighting: {
    fixtures: {
      roadSodium: 'lampRoad',
      roadLed: 'lampMajor',
      park: 'lampPark',
    },
    emitters: {
      litGlass: { trigger: 'night', radiance: [3.2, 1.75, 0.65], reach: 0 },
      archLitGlass: { trigger: 'night', radiance: [3.4, 1.85, 0.7], reach: 0 },
      shopLit: { trigger: 'night', radiance: [2.6, 1.75, 0.85], reach: 0 },
      lampSodium: { trigger: 'downlight', radiance: [6.4, 1.95, 0.32], reach: 28 },
      lampLed: { trigger: 'downlight', radiance: [5.2, 3.8, 2.4], reach: 35 },
      avenueLed: { trigger: 'downlight', radiance: [3.71, 2.62, 1.64], reach: 28 },
      lampWarm: { trigger: 'downlight', radiance: [3.0, 1.67, 0.68], reach: 14 },
      signalGreen: { trigger: 'night', radiance: [0.3, 2.8, 0.8], reach: 0 },
      headlight: { trigger: 'headlights', radiance: [7.0, 6.2, 4.6], reach: 16 },
      taillight: { trigger: 'taillights', radiance: [3.8, 0.3, 0.2], reach: 0 },
    },
  },
};

const profiles = new Map();

export function roadPack(tier = 'medium') {
  const detail = tier === 'high' || tier === 'ultra' ? 'full' : 'compact';
  if (!profiles.has(detail)) {
    const { signs, palette, rules, patterns } = manifest(detail);
    const art = signModels(signs);
    const streets = { ...base.streets, ...streetDetails, crossingWidth: rules.walkCrossing, markings: patterns };
    for (const [role, { color, roughness, finish }] of Object.entries(palette)) {
      const id = 'pl-' + role;
      art.materials[id] = { ...materials[streets[role]], color, roughness };
      art.finishes[id] = finish;
      streets[role] = id;
    }
    const pack = {
      ...base, materials: { ...materials, ...art.materials }, models: { ...models, ...art.models },
      finishes: { ...base.finishes, ...art.finishes },
      weather: { wet: [...base.weather.wet, streets.cycleway], snow: [...base.weather.snow, streets.cycleway] },
    };
    profiles.set(detail, { pack, roads: { streets, signs, rules } });
  }
  return profiles.get(detail);
}

export const { pack, roads } = roadPack();
