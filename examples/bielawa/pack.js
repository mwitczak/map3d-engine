import { bramble, broadleafTree, clump, coniferTree, deciduous, evergreen, fern, grove, lighter, mix, part, reeds, shrub, tallGrass, turf, weeds, withDistance } from '@map3d/kit';

/** Tree models are this tall in metres. Each measured tree scales one of them. */
export const TREE = 20;

const colors = {
  forestFloor: [0.33, 0.30, 0.2], grass: [0.43, 0.48, 0.27], meadow: [0.48, 0.50, 0.30], marsh: [0.36, 0.39, 0.23],
  shore: [0.36, 0.32, 0.25], sand: [0.60, 0.55, 0.44], bed: [0.12, 0.15, 0.13], path: [0.56, 0.49, 0.38],
  bark: [0.33, 0.29, 0.25], beechBark: [0.50, 0.49, 0.46], birchBark: [0.82, 0.81, 0.77], pineBark: [0.55, 0.36, 0.24],
  beech: [0.29, 0.40, 0.15], oak: [0.34, 0.41, 0.19], alder: [0.25, 0.36, 0.17], birch: [0.42, 0.49, 0.23],
  pine: [0.24, 0.34, 0.22], spruce: [0.16, 0.27, 0.17], reed: [0.47, 0.52, 0.27], sedge: [0.38, 0.47, 0.20],
  weed: [0.30, 0.39, 0.19], fern: [0.33, 0.43, 0.18], bramble: [0.24, 0.32, 0.16], ears: [0.56, 0.49, 0.30],
  plank: [0.50, 0.45, 0.38], wall: [0.82, 0.78, 0.69], timber: [0.43, 0.32, 0.23], roof: [0.48, 0.25, 0.19], slate: [0.31, 0.32, 0.33],
  lit: [0.24, 0.26, 0.27], hull: [0.90, 0.90, 0.88], deck: [0.62, 0.50, 0.36], sail: [0.94, 0.93, 0.89], mast: [0.70, 0.70, 0.70],
  kayak: [0.78, 0.28, 0.13], person: [0.24, 0.29, 0.36], skin: [0.72, 0.54, 0.43], swan: [0.95, 0.95, 0.93], beak: [0.82, 0.42, 0.12],
};
/** Water from the shore to the deep. A forest lake turns dark within a few metres. */
export const WATER = Array.from({ length: 12 }, (_, i) => 'water' + String(i).padStart(2, '0'));
const shallow = [0.2, 0.25, 0.19], deep = [0.075, 0.145, 0.16];

const beech = { bark: 'beechBark', leaves: 'beech', width: 11, low: 0.2, sprays: 62, size: 3.9, thick: 0.6 };
const oak = { bark: 'bark', leaves: 'oak', width: 12.5, low: 0.18, sprays: 64, size: 4.2, thick: 0.75 };
const alder = { bark: 'bark', leaves: 'alder', width: 8, low: 0.16, sprays: 52, size: 3.1, thick: 0.42 };
const birch = { bark: 'birchBark', leaves: 'birch', width: 7, low: 0.22, sprays: 46, size: 2.7, thick: 0.34, branches: 3 };
const pine = { bark: 'pineBark', needles: 'pine', width: 8, low: 0.56, whorls: 6, each: 5, thick: 0.45, round: true };
const spruce = { bark: 'bark', needles: 'spruce', width: 7.4, low: 0.08, whorls: 11, each: 5, thick: 0.45 };

const person = (x, y, z) => [part('taperedBox', 'person', [x, y, z + 0.32], [0.42, 0.28, 0.62], { taper: 0.8 }), part('crown', 'skin', [x, y, z + 0.8], [0.24, 0.24, 0.3])];

/** A lighter tree stands in for a fuller one from these distances in metres. */
const STEPS = [{ from: 150, every: 2, grow: 1.3, trunk: true }, { from: 520, every: 4, grow: 1.62 }];

const models = {
  ...withDistance({
  beech1: broadleafTree(11, beech), beech2: broadleafTree(12, beech), beech3: broadleafTree(13, { ...beech, width: 9.5, low: 0.3 }),
  oak1: broadleafTree(21, oak), oak2: broadleafTree(22, oak), alder1: broadleafTree(31, alder), alder2: broadleafTree(32, alder),
  birch1: broadleafTree(41, birch), birch2: broadleafTree(42, birch),
  pine1: coniferTree(51, pine), pine2: coniferTree(52, pine), spruce1: coniferTree(61, spruce),
  }, STEPS),
  ...Object.fromEntries([['groveBeech', 71, 'beech'], ['groveOak', 72, 'oak'], ['grovePine', 73, 'pine']].flatMap(([id, seed, leaf]) => [
    [id, { ...grove(seed, { leaves: leaf, count: 5, spread: 9 }), distant: { model: id + 'Far', from: 1300 } }], [id + 'Far', grove(seed, { leaves: leaf, count: 5, spread: 9, light: true })],
  ])),
  ...Object.fromEntries([['shrub1', 81, 'alder'], ['shrub2', 82, 'oak']].flatMap(([id, seed, leaf]) => {
    const bush = shrub(seed, leaf);
    return [[id, { ...bush, distant: { model: id + 'Far', from: 260 } }],
      [id + 'Far', lighter(bush, { every: 3, grow: 1.6 })]];
  })),
  reeds: { ...clump('reed', 1.9, 2.5), distant: { model: 'reedsFar', from: 260 } }, reedsFar: clump('reed', 2.3, 2.4, 2),
  sedge: { ...clump('sedge', 1.5, 0.8), distant: { model: 'sedgeFar', from: 200 } }, sedgeFar: clump('sedge', 1.8, 0.8, 1),
  ...Object.fromEntries(['meadow', 'grass'].flatMap((ground, i) => [
    ['turf/' + ground, turf(101 + i, ground, { blades: 260, tall: [0.12, 0.36], wide: 0.019 })], ['tallGrass/' + ground, tallGrass(121 + i, ground, { ears: 'ears' })],
  ])),
  ...Object.fromEntries([1, 2].flatMap(i => [['fern' + i, fern(140 + i, 'fern')], ['bramble' + i, bramble(150 + i, 'bramble')]])), weeds: weeds(131, 'weed'),
  pile: { parts: [part('frustum', 'plank', [0, 0, 0], [0.2, 0.2, 2.6])] },
  yacht: { parts: [
    part('taperedBox', 'hull', [0, 0, 0.3], [1.7, 6.4, 0.8], { taper: 1.2 }), part('taperedBox', 'deck', [0, -0.4, 0.74], [1.7, 5.6, 0.1]),
    part('taperedBox', 'hull', [0, 0.7, 0.98], [1.15, 2.1, 0.45], { taper: 0.75 }), part('frustum', 'mast', [0, 0.9, 4.9], [0.11, 0.11, 8.6]),
    part('taperedBox', 'sail', [0, -0.75, 5.1], [0.04, 3.1, 7.4], { taper: 0.05 }), part('taperedBox', 'sail', [0, 2.05, 4.2], [0.04, 2.1, 6], { taper: 0.04 }),
    ...person(0.2, -2, 0.75),
  ] },
  kayak: { parts: [part('crown', 'kayak', [0, 0, 0.12], [0.72, 4.6, 0.5]), ...person(0, -0.3, 0.15),
    part('box', 'mast', [0, 0.05, 0.75], [2.2, 0.05, 0.05], { tilt: 0.3 })] },
  swan: { parts: [part('crown', 'swan', [0, 0, 0.16], [0.52, 1.1, 0.5]), part('taperedBox', 'swan', [0, 0.46, 0.52], [0.12, 0.13, 0.66], { taper: 0.7 }),
    part('crown', 'swan', [0, 0.53, 0.86], [0.15, 0.25, 0.16]), part('box', 'beak', [0, 0.69, 0.84], [0.06, 0.13, 0.05])] },
  bird: { parts: [part('crown', 'person', [0, 0, 0], [0.26, 0.9, 0.24]),
    part('box', 'person', [0.55, 0, 0.12], [1.1, 0.34, 0.04], { tilt: -0.22 }), part('box', 'person', [-0.55, 0, 0.12], [1.1, 0.34, 0.04], { tilt: 0.22 })] },
};

const smooth = { lit: 0.12, hull: 0.35, kayak: 0.4 };
const materials = Object.fromEntries(Object.entries(colors).map(([id, color]) => [id, { color, roughness: smooth[id] ?? 0.9, metallic: 0 }]));
WATER.forEach((id, i) => {
  const t = 1 - (1 - i / (WATER.length - 1)) ** 2;
  materials[id] = { color: shallow.map((v, k) => mix(v, deep[k], t)), roughness: 0.18, metallic: 0 };
});
const finish = (kind, ids) => ids.map(id => [id, kind]);
const leaves = ['beech', 'oak', 'alder', 'birch'], needles = ['pine', 'spruce'], herbs = ['weed', 'fern', 'bramble', 'ears'], ground = ['forestFloor', 'grass', 'meadow', 'marsh', 'shore', 'sand', 'path'];

export const pack = {
  id: 'example.bielawa', version: '1.0.0', format: 1, minEngine: '0.4.0', materials, models,
  finishes: Object.fromEntries([
    ...finish('grass', ['grass', 'meadow', 'marsh', ...herbs]), ...finish('grain', ['forestFloor', 'shore', 'sand', 'path']),
    ...finish('sea', WATER), ...finish('timber', ['plank', 'timber']), ...finish('bark', ['bark', 'beechBark', 'birchBark', 'pineBark']), ...finish('tiles', ['roof', 'slate']), ...finish('plaster', ['wall']),
    ...finish('window', ['lit']),
  ]),
  cards: Object.fromEntries([
    ['beech', deciduous([[0.56, 0.3, 0.06], [0.5, 0.19, 0.045], [0.3, 0.12, 0.045]])],
    ['oak', deciduous([[0.4, 0.27, 0.08], [0.32, 0.17, 0.06], [0.24, 0.12, 0.05]], { turning: 0.65, shed: 0.25 })],
    ['birch', deciduous([[0.66, 0.46, 0.07], [0.6, 0.38, 0.05]], { turning: 0.8 })],
    ['alder', deciduous([[0.24, 0.25, 0.09]], { turning: 0.4, shed: 0.35 })],
    ...finish(evergreen(), needles), ...finish(reeds(), ['reed', 'sedge']),
  ]),
  weather: { wet: ['shore', 'sand', 'path', 'plank', 'roof', 'slate', 'forestFloor'], snow: [...ground, ...leaves, ...needles, ...herbs, 'reed', 'sedge', 'roof', 'slate', 'plank'] },
  lighting: { fixtures: {}, emitters: { lit: { trigger: 'night', radiance: [4.2, 2.4, 0.9], reach: 0 } } },
};
