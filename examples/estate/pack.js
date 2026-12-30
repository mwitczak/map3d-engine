import { model, part, tramSections } from '@map3d/kit';
import { pack as city } from '../city/pack.js';
import { passenger } from '../village/passenger.js';

const paint = (color, roughness = 0.82) => ({ color, roughness, metallic: 0 });
const box = (material, center, size) => part('box', material, center, size);
const materials = {
  ...city.materials,
  // Fresh render. The procedural plaster finish also adds metre-wide
  // stains to the undersides of slabs, even with no building ageing.
  porcelain: paint([0.86, 0.85, 0.81], 0.94), harbour: paint([0.28, 0.45, 0.51], 0.92),
  honey: paint([0.86, 0.61, 0.32]), mist: paint([0.64, 0.70, 0.71], 0.94),
  enamel: paint([0.23, 0.25, 0.28], 0.62),
  rubber: paint([0.64, 0.32, 0.23]), court: paint([0.26, 0.43, 0.37]),
  marigold: paint([0.97, 0.66, 0.14]), coral: paint([0.84, 0.24, 0.14]),
  garnet: paint([0.67, 0.09, 0.12], 0.48), tyre: paint([0.045, 0.052, 0.065], 0.97),
  navy: paint([0.16, 0.24, 0.32], 0.49), silver: paint([0.61, 0.62, 0.64], 0.52),
  ivory: paint([0.82, 0.82, 0.8], 0.55), graphite: paint([0.25, 0.27, 0.3], 0.48),
  carGlass: paint([0.115, 0.16, 0.2], 0.54), bumper: paint([0.13, 0.15, 0.17]),
  rim: paint([0.51, 0.54, 0.57], 0.58), reflector: paint([0.65, 0.11, 0.08], 0.58),
  landing: city.materials.glazing, 'bp.warm': city.materials.litGlass,
};

// Mitre the two corners of a single U-shaped rail. The top and bottom
// faces meet on the diagonal instead of overlapping at eye height.
function handrail() {
  const triangles = [];
  const quad = (a, b, c, d) => triangles.push([a, b, c], [a, c, d]);
  const section = (x, y) => [[x, y, -0.5], [x, y, 0.5]];
  const outer = [section(-0.5, 0.5), section(-0.5, -0.5), section(0.5, -0.5), section(0.5, 0.5)];
  const inner = [section(-0.475, 0.5), section(-0.475, -0.445), section(0.475, -0.445), section(0.475, 0.5)];
  for (let i = 1; i < outer.length; i++) {
    const [a, A] = outer[i - 1], [b, B] = outer[i], [c, C] = inner[i], [d, D] = inner[i - 1];
    quad(a, b, B, A);
    quad(c, d, D, C);
    quad(A, B, C, D);
    quad(d, c, b, a);
  }
  return part('facets', 'enamel', [0, -0.69, 1.05], [3.12, 1.42, 0.07], { triangles });
}

// Keep the slab and opaque screens in the silhouette after the rails disappear.
function balcony(screen, planter) {
  const shell = [
    box('porcelain', [0, -0.69, -0.085], [3.18, 1.4, 0.17]),
    box(screen, [0, -1.32, 0.425], [3.12, 0.08, 0.87]),
    ...[-1, 1].map(s => box('porcelain', [s * 1.52, -0.64, 0.415], [0.07, 1.32, 0.87])),
  ];
  const bars = [
    box('porcelain', [-0.28, -0.07, 1.15], [0.07, 0.12, 2.25]),
    box('porcelain', [0.48, -0.08, 0.8], [1.58, 0.19, 0.07]),
    box('mist', [0.48, -0.055, 0.39], [1.54, 0.07, 0.78]),
    handrail(),
    ...[-1, 0, 1].map(s => box('enamel', [s * 1.52, -1.365, 0.51], [0.048, 0.05, 1.04])),
  ];
  const flowers = planter && [
    box('terracotta', [0.64, -1.45, 0.86], [1.22, 0.25, 0.23]),
    box('hedge', [0.64, -1.45, 1.02], [1.17, 0.29, 0.16]),
    ...[0.22, 0.67, 1.04].map(x => part('crown', 'garnet', [x, -1.52, 1.13], [0.24, 0.18, 0.16])),
  ];
  const id = 'balcony-' + screen;
  return {
    [id + '-far']: model(shell),
    [id]: model([shell, bars, flowers], { distant: { from: 95, model: id + '-far' } }),
  };
}

const styles = { silver: 'sedan', navy: 'hatchback', ivory: 'hatchback', garnet: 'hatchback', graphite: 'sedan' };
export const cars = Object.keys(styles);
export const broadleaf = ['linden1', 'linden2', 'birch1', 'birch2', 'maple1', 'maple2', 'oak1', 'oak2'];
export const conifers = ['pine1', 'spruce1'];
const keep = new Set([...broadleaf, ...conifers, 'shrub1', 'shrub2', 'lampPark', 'lampMajor', 'lampRoad', 'bench', 'mast']);
const streetModels = Object.fromEntries(Object.entries(city.models).filter(([id]) => keep.has(id.split('/')[0])));
const vehicles = {};
for (const body of cars) {
  const id = 'car-' + body;
  const full = passenger(styles[body], { body, glass: 'carGlass', tyre: 'tyre', trim: 'bumper',
    hub: 'rim', plate: 'porcelain', headlight: 'ivory', taillight: 'reflector' });
  vehicles[id + '-far'] = model(full.parts.slice(0, 4));
  vehicles[id] = model(full.parts, { distant: { model: id + '-far', from: 95 } });
}
export const sections = [10, 10, 10];
const [tram, middle, rear] = tramSections(sections.length, {
  length: sections[0], body: 'tramWhite', glass: 'tramGlass', frame: 'tramRoof', accent: 'garnet',
  door: 'garnet', wire: city.rail.wireHeight, sign: 'tramYellow', headlight: 'headlight', taillight: 'taillight',
});

const slide = model([
  box('wood', [-1.06, 0, 1.44], [1.4, 1.35, 0.14]),
  part('taperedBox', 'coral', [-1.06, 0, 2.98], [1.68, 1.68, 0.58], { taper: 0.18 }),
  [0.3, 0.6, 0.9, 1.2].map(z => box('marigold', [-1.66, 0, z], [0.15, 1.15, 0.08])),
  part('box', 'marigold', [0.85, 0, 0.8], [2.78, 0.94, 0.1], { tilt: 0.5 }),
  [-1, 1].map(s => [
    [-1.66, -0.46].map(x => box('harbour', [x, s * 0.57, 1.35], [0.14, 0.14, 2.76])),
    box('mist', [-1.06, s * 0.57, 1.88], [1.2, 0.08, 0.8]),
    part('box', 'coral', [0.9, s * 0.47, 0.89], [2.78, 0.09, 0.26], { tilt: 0.5 }),
  ]),
]);
const swing = model([
  box('marigold', [0, 0, 2.52], [0.16, 3.8, 0.16]),
  [-1, 1].map(s => [
    [-1, 1].map(k => part('box', 'harbour', [k * 0.55, s * 1.68, 1.24], [0.13, 0.13, 2.8], { tilt: -k * 0.41 })),
    [-1, 1].map(k => box('enamel', [0, s * 0.77 + k * 0.26, 1.47], [0.034, 0.034, 1.98])),
    box('coral', [0, s * 0.77, 0.48], [0.34, 0.63, 0.09]),
  ]),
]);

export const pack = {
  ...city, id: 'example.estate', materials,
  models: {
    ...streetModels, ...vehicles, tram, middle, rear, slide, swing,
    ...balcony('porcelain', false), ...balcony('mist', true), ...balcony('harbour', false),
    porch: model([
      box('porcelain', [0, -1.17, 2.64], [3.85, 2.36, 0.19]),
      box('harbour', [0, -2.37, 2.62], [3.94, 0.1, 0.28]),
      box('lampWarm', [0, -1.04, 2.52], [0.72, 0.24, 0.06]),
      ...[-1, 1].map(s => box('railing', [s * 1.65, -2.07, 1.28], [0.11, 0.11, 2.56])),
    ]),
  },
  finishes: {
    ...city.finishes,
    park: 'lawn', sidewalk: 'pavingBlocks', parking: 'wornAsphalt', rubber: 'grain', court: 'grain',
    landing: 'window', 'bp.warm': 'window',
  },
  windowGrids: { ...city.windowGrids, plain: { glazing: 'glazing', occupied: { glazing: 'litGlass', fraction: 0.46 } } },
  lighting: { ...city.lighting, emitters: {
    ...city.lighting.emitters,
    'bp.warm': { trigger: 'night', radiance: [2.3, 2.2, 1.98], reach: 0 },
    landing: { trigger: 'night', radiance: [1.55, 1.47, 1.26], reach: 0 },
  } },
};
