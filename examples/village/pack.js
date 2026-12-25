import { bench, bramble, broadleafTree, clump, coniferTree, deciduous, evergreen, fern, grove, part, shrub, tallGrass, turf, weeds, withDistance, year } from '@map3d/kit';

/** Tree models are this tall in metres. */
export const TREE = 20;

const colors = {
  road: [0.43, 0.41, 0.37], worn: [0.405, 0.386, 0.348], shoulder: [0.43, 0.40, 0.33], verge: [0.40, 0.46, 0.22], yard: [0.41, 0.47, 0.24], forestFloor: [0.31, 0.29, 0.18], bank: [0.36, 0.42, 0.2], bed: [0.16, 0.17, 0.13],
  water: [0.09, 0.13, 0.12], bark: [0.31, 0.27, 0.23], birchBark: [0.82, 0.81, 0.77], pineBark: [0.55, 0.36, 0.24],
  linden: [0.34, 0.45, 0.18], maple: [0.37, 0.47, 0.19], birch: [0.42, 0.49, 0.22], willow: [0.42, 0.50, 0.27], fruit: [0.34, 0.43, 0.18], pine: [0.23, 0.33, 0.2], spruce: [0.16, 0.27, 0.17],
  weed: [0.30, 0.40, 0.19], fern: [0.35, 0.44, 0.18], bramble: [0.25, 0.33, 0.17], ears: [0.55, 0.47, 0.28],
  white: [0.88, 0.86, 0.80], cream: [0.85, 0.77, 0.60], ochre: [0.80, 0.63, 0.38], brick: [0.55, 0.29, 0.21], timber: [0.36, 0.28, 0.21], plinth: [0.48, 0.45, 0.42], trim: [0.42, 0.33, 0.26],
  tiles: [0.58, 0.25, 0.16], slate: [0.31, 0.31, 0.33], copper: [0.36, 0.52, 0.45], gold: [0.85, 0.65, 0.22], window: [0.2, 0.23, 0.26], arch: [0.2, 0.23, 0.26], straw: [0.80, 0.68, 0.40],
};
const shade = (c, k) => c.map(v => Math.min(1, v * k));
const snowy = [], materials = {};
/** Two close shades of a colour, which show the sown rows. */
function sown(name, color, spread = 0.015) {
  colors[name + 1] = shade(color, 1 + spread); colors[name + 2] = shade(color, 1 - spread); colors[name + 'Side'] = shade(color, 0.6);
  snowy.push(name + 1, name + 2, name + 'Side');
  return { rows: [name + 1, name + 2], low: name + 'Side' };
}
colors.tracks = [0.33, 0.29, 0.17]; colors.bare = [0.34, 0.25, 0.18];

const soil = { ...sown('soil', [0.42, 0.32, 0.23], 0.02), wide: 3, tall: 0.05 };
const ploughed = { ...sown('ploughed', [0.33, 0.235, 0.17], 0.02), wide: 0.9, tall: 0.24, ridge: true };
const stubble = { ...sown('stubble', [0.78, 0.67, 0.42], 0.015), wide: 3, tall: 0.12 };
const sprouting = { ...sown('sprouting', [0.40, 0.47, 0.21], 0.01), wide: 3, tall: 0.08, track: 'tracks' };
const spring = {
  wheat: { ...sown('wheatGreen', [0.30, 0.385, 0.235]), wide: 3, tall: 0.42, track: 'tracks', stand: 'wheatYoung' },
  rape: { ...sown('rapeYellow', [0.86, 0.74, 0.12], 0.03), wide: 3, tall: 1.05, track: 'tracks', stand: 'rape' },
  barley: { ...sown('barleyGreen', [0.40, 0.47, 0.295]), wide: 3, tall: 0.38, track: 'tracks', stand: 'wheatYoung' },
  beet: soil, corn: { ...soil, wide: 1.5 },
  meadow: { ...sown('meadowFresh', [0.40, 0.49, 0.22], 0.01), wide: 6, tall: 0.12, stand: 'meadowSpring' },
};
const summer = {
  wheat: { ...sown('wheatGold', [0.80, 0.62, 0.33]), wide: 3, tall: 0.7, track: 'tracks', stand: 'wheat' },
  rape: { ...stubble, bales: true },
  barley: { ...sown('barleyPale', [0.85, 0.75, 0.50], 0.04), wide: 3, tall: 0.6, track: 'tracks', stand: 'barley' },
  beet: { ...sown('beet', [0.29, 0.40, 0.18], 0.02), wide: 1.5, tall: 0.4, track: 'tracks', stand: 'beet' },
  corn: { ...sown('corn', [0.31, 0.41, 0.17], 0.03), wide: 1.5, tall: 1.9, stand: 'corn' },
  meadow: { ...sown('meadowCut', [0.54, 0.56, 0.29], 0.015), wide: 5, tall: 0.1, stand: 'meadowSummer' },
};
const autumn = {
  wheat: ploughed, rape: sprouting, barley: stubble, beet: { ...summer.beet }, corn: { ...ploughed, wide: 1.2 },
  meadow: { ...sown('meadowLate', [0.42, 0.49, 0.25], 0.01), wide: 6, tall: 0.12 },
};
for (const [crops, edge] of [[spring, 'meadowSpring'], [summer, 'meadowSummer']]) for (const id of Object.keys(crops)) crops[id] = { ...crops[id], edge };
/** What grows on every strip in each season. `order` sets how often a crop is picked. */
export const CROPS = {
  order: ['wheat', 'rape', 'barley', 'wheat', 'meadow', 'beet', 'rape', 'wheat', 'corn', 'barley'],
  spring, summer, autumn, winter: autumn,
};
const wide = (crops, ...names) => names.map(n => crops[n].rows[0]);
export const FAR_CROPS = {
  spring: wide(spring, 'wheat', 'rape', 'barley', 'beet', 'meadow', 'wheat', 'meadow'), summer: wide(summer, 'wheat', 'barley', 'rape', 'corn', 'meadow', 'wheat', 'beet'),
  autumn: wide(autumn, 'wheat', 'rape', 'barley', 'beet', 'meadow', 'corn', 'meadow'), winter: wide(autumn, 'wheat', 'rape', 'barley', 'wheat', 'meadow', 'corn', 'meadow'),
};

/** Stalks that stand on a field close to the camera, with their share of flowers. */
const stalks = { wheat: ['wheatStalk', 1.02], barley: ['barleyStalk', 0.86], wheatYoung: ['youngStalk', 0.62], corn: ['cornStalk', 2.7], beet: ['beetLeaf', 0.6], rape: ['rapeStalk', 1.4], meadowSpring: ['springGrass', 0.42], meadowSummer: ['poppyGrass', 0.6] };
Object.assign(colors, { wheatStalk: [0.82, 0.62, 0.3], barleyStalk: [0.80, 0.70, 0.45], youngStalk: [0.35, 0.47, 0.2], cornStalk: [0.33, 0.43, 0.19], beetLeaf: [0.3, 0.42, 0.19], rapeStalk: [0.45, 0.52, 0.17], springGrass: [0.40, 0.5, 0.22], poppyGrass: [0.5, 0.54, 0.27] });

const linden = { bark: 'bark', leaves: 'linden', width: 13, low: 0.14, sprays: 128, size: 3.1, thick: 0.75, branches: 6 };
const maple = { bark: 'bark', leaves: 'maple', width: 12.5, low: 0.17, sprays: 124, size: 3, thick: 0.65, branches: 6 };
const birch = { bark: 'birchBark', leaves: 'birch', width: 7, low: 0.22, sprays: 48, size: 2.7, thick: 0.34, branches: 6 };
const willow = { bark: 'bark', leaves: 'willow', width: 15, low: 0.1, sprays: 96, size: 3.6, thick: 1.1, branches: 6 };
const fruit = { bark: 'bark', leaves: 'fruit', width: 15, low: 0.2, sprays: 60, size: 4.4, thick: 0.9, branches: 6 };
const pine = { bark: 'pineBark', needles: 'pine', width: 8, low: 0.56, whorls: 6, each: 5, thick: 0.45, round: true };
const spruce = { bark: 'bark', needles: 'spruce', width: 7.4, low: 0.08, whorls: 11, each: 5, thick: 0.45 };
const models = {
  ...withDistance({
    linden1: broadleafTree(11, linden), linden2: broadleafTree(12, linden), maple1: broadleafTree(21, maple), maple2: broadleafTree(22, maple),
    birch1: broadleafTree(31, birch), birch2: broadleafTree(32, birch), willow1: broadleafTree(41, willow), willow2: broadleafTree(42, willow),
    fruit1: broadleafTree(51, fruit), fruit2: broadleafTree(52, fruit), pine1: coniferTree(61, pine), pine2: coniferTree(62, pine), spruce1: coniferTree(71, spruce),
  }, [{ from: 150, every: 2, grow: 1.3, trunk: true }, { from: 520, every: 4, grow: 1.62 }]),
  ...Object.fromEntries([['groveLinden', 81, 'linden'], ['groveMaple', 82, 'maple'], ['grovePine', 83, 'pine']].map(([id, seed, leaves]) => [id, grove(seed, { leaves, count: 5, spread: 9, light: true })])),
  ...Object.fromEntries(Object.entries(stalks).map(([id, [material, tall]]) => [id, clump(material, 1.7, tall, 2)])),
  ...Object.fromEntries([1, 2, 3].map(i => ['turf' + i, turf(100 + i, 'verge')])),
  ...Object.fromEntries([1, 2].flatMap(i => [
    ['rough' + i, turf(110 + i, 'verge', { radius: 0.6, blades: 260, tall: [0.16, 0.5], wide: 0.018 })],
    ['tallGrass' + i, tallGrass(120 + i, 'verge', { ears: 'ears' })], ['weeds' + i, weeds(130 + i, 'weed')],
    ['fern' + i, fern(140 + i, 'fern')], ['bramble' + i, bramble(150 + i, 'bramble')],
  ])),
  shrub1: shrub(91, 'fruit'), shrub2: shrub(92, 'linden'),
  post: { parts: [part('box', 'timber', [0, 0, 0.55], [0.12, 0.12, 1.1])] },
  bench: bench({ wood: 'timber', frame: 'slate' }),
  bale: { parts: [part('frustum', 'straw', [0, 0, 0.75], [1.5, 1.5, 1.25], { tilt: Math.PI / 2 })] },
  bird: { parts: [part('crown', 'slate', [0, 0, 0], [0.26, 0.9, 0.24]),
    part('box', 'slate', [0.55, 0, 0.12], [1.1, 0.34, 0.04], { tilt: -0.22 }), part('box', 'slate', [-0.55, 0, 0.12], [1.1, 0.34, 0.04], { tilt: 0.22 })] },
};

for (const [id, color] of Object.entries(colors)) materials[id] = { color, roughness: { water: 0.15, window: 0.12, arch: 0.12, gold: 0.35 }[id] ?? 0.9, metallic: id === 'gold' ? 0.8 : 0 };
const finish = (kind, ids) => ids.map(id => [id, kind]);
/** Rows of bare earth and rows of green. The ripe crops keep a fine grain. */
const earth = /^(soil|ploughed)/, green = /^(meadow\w+|sprouting|beet|corn|wheatGreen|barleyGreen)[12S]/;
const roofs = ['tiles', 'slate', 'copper'], ground = ['verge', 'yard', 'bank', 'forestFloor'], crowns = ['linden', 'maple', 'birch', 'willow', 'fruit', 'pine', 'spruce'];
const herbs = ['weed', 'fern', 'bramble', 'ears'];
const blades = accent => ({ shape: 'blades', accent, even: 1, variation: 0.6 });
const gold = [[0.70, 0.52, 0.09], [0.62, 0.42, 0.07], [0.46, 0.3, 0.07]];
/** Fruit trees turn white in spring. In autumn a tint makes their green orange. */
const blossom = { shape: 'spray', staggered: 0.4, variation: 0.6, accent: [0.13, 0.105, 0.085], turned: [[0.86, 0.8, 0.78], [0.88, 0.68, 0.7]],
  turning: year(1, 0, 0, 0), bare: year(0, 0, 0.35, 1), tint: year([1, 1, 1], [1, 1, 1], [4, 1.7, 1.2], [1, 1, 1]) };

export const pack = {
  id: 'example.village', version: '1.0.0', format: 1, minEngine: '0.4.0', materials, models,
  finishes: Object.fromEntries([
    ...finish('grass', ['verge', 'yard', 'bank', ...herbs]), ...finish('asphalt', ['road', 'worn']), ...finish('grain', ['shoulder', 'forestFloor', ...snowy.filter(id => !earth.test(id) && !green.test(id))]),
    ...finish('soil', ['tracks', ...snowy.filter(id => earth.test(id))]), ...finish('grass', snowy.filter(id => green.test(id))), ...finish('sea', ['water']),
    ...finish('tiles', ['tiles', 'slate']), ...finish('plaster', ['white', 'cream', 'ochre']), ...finish('brick', ['brick']), ...finish('timber', ['timber', 'trim']),
    ...finish('bark', ['bark', 'birchBark', 'pineBark']),
    ...finish('window', ['window']), ...finish('archedWindow', ['arch']),
  ]),
  cards: Object.fromEntries([
    ['linden', deciduous(gold)],
    ['maple', deciduous([[0.74, 0.42, 0.06], [0.68, 0.24, 0.05], [0.56, 0.13, 0.05]])],
    ['birch', deciduous(gold)], ['willow', deciduous([[0.5, 0.46, 0.14]], { turning: 0.5, shed: 0.2, spring: [1.5, 1.45, 0.8] })],
    ['fruit', blossom],
    ...finish(blades([0.9, 0.68, 0.32]), ['wheatStalk', 'barleyStalk', 'youngStalk', 'cornStalk', 'beetLeaf']), ...finish(blades([0.92, 0.78, 0.08]), ['rapeStalk', 'springGrass']), ['poppyGrass', blades([0.78, 0.07, 0.03])], ...finish(evergreen(), ['pine', 'spruce']),
  ]),
  weather: { wet: ['road', 'worn', 'shoulder', 'tracks', 'forestFloor', ...roofs], snow: ['timber', ...ground, ...herbs, ...snowy, ...crowns, ...roofs, 'road', 'worn', 'shoulder', 'straw', 'trim'] },
  lighting: { fixtures: {}, emitters: { window: { trigger: 'night', radiance: [1.7, 0.66, 0.15], reach: 0 }, arch: { trigger: 'night', radiance: [1.3, 0.5, 0.12], reach: 0 } } },
};
