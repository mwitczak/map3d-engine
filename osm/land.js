import { defined, measure, word } from './values.js';

/** Which cover each value of a tag gives, the more telling tags first. */
const COVER = [
  ['natural', { water: 'water', wood: 'forest', scrub: 'scrub', heath: 'scrub', grassland: 'meadow', wetland: 'wetland', sand: 'sand', beach: 'sand', bare_rock: 'rock', scree: 'rock' }],
  ['waterway', { riverbank: 'water', dock: 'water' }],
  ['place', { square: 'pavement' }],
  ['amenity', { parking: 'parking', grave_yard: 'park' }],
  ['leisure', { park: 'park', garden: 'garden', playground: 'yard', pitch: 'yard', golf_course: 'grass', swimming_pool: 'water' }],
  ['landuse', {
    forest: 'forest', meadow: 'meadow', grass: 'grass', village_green: 'grass', recreation_ground: 'grass', flowerbed: 'garden',
    allotments: 'garden', cemetery: 'park', orchard: 'orchard', vineyard: 'orchard', farmland: 'farmland', reservoir: 'water', basin: 'water',
    railway: 'ballast', brownfield: 'yard', construction: 'yard', farmyard: 'yard', residential: 'urban', retail: 'urban', commercial: 'urban', industrial: 'urban',
  }],
].map(([name, values]) => [name, new Map(Object.entries(values))]);

const WALKED = new Set(['pedestrian', 'footway', 'path', 'living_street', 'service']);
const HIDDEN = new Set(['underground', 'multi-storey', 'rooftop', 'sheds', 'carports', 'garage_boxes']);

export function areaKind(tags) {
  if (tags.highway) return tags.area === 'yes' && WALKED.has(tags.highway) ? 'pavement' : undefined;
  if (tags.amenity === 'parking' && HIDDEN.has(word(tags.parking))) return;
  for (const [name, values] of COVER) {
    const kind = values.get(word(tags[name]));
    if (kind) return kind;
  }
}

const WATERWAYS = new Map(Object.entries({ river: 14, canal: 8, stream: 3, tidal_channel: 3, drain: 1.5, ditch: 1.2 }));

export function mapWaterway(tags) {
  if (!WATERWAYS.has(tags.waterway)) return;
  return { width: measure(tags, ['width', 'est_width'], 0.2, 5000) ?? WATERWAYS.get(tags.waterway) };
}

const BARRIERS = new Map(Object.entries({
  fence: { kind: 'fence' }, hedge: { kind: 'hedge' }, wall: { kind: 'wall' }, retaining_wall: { kind: 'retaining_wall' },
  city_wall: { kind: 'city_wall' }, guard_rail: { kind: 'guard_rail' }, cable_barrier: { kind: 'guard_rail' },
  handrail: { kind: 'fence', height: 1.1 }, railing: { kind: 'fence', height: 1.1 }, jersey_barrier: { kind: 'wall', width: 0.6, height: 0.8 },
}));

export function mapBarrier(tags) {
  const usual = BARRIERS.get(tags.barrier);
  if (!usual) return;
  const noise = tags.wall === 'noise_barrier' ? { width: 0.25, height: 3 } : {};
  return {
    ...usual, ...noise,
    ...defined({ width: measure(tags, ['width', 'est_width'], 0.05, 6), height: measure(tags, ['height', 'est_height'], 0.2, 20) }),
  };
}

const CONIFERS = new Set(['abies', 'cedrus', 'chamaecyparis', 'cupressus', 'juniperus', 'larix', 'metasequoia', 'picea', 'pinus', 'pseudotsuga',
  'sequoia', 'sequoiadendron', 'taxodium', 'taxus', 'thuja', 'tsuga']);

/** A tree or each tree of a row. */
export function mapTree(tags) {
  if (tags.natural !== 'tree' && tags.natural !== 'tree_row') return;
  const genus = word(tags.genus ?? tags.species ?? tags.taxon).split(/\s+/)[0] || undefined;
  const leaf = word(tags.leaf_type);
  return defined({
    height: measure(tags, ['height', 'est_height'], 0.5, 120),
    crown: measure(tags, ['diameter_crown'], 0.3, 60),
    genus,
    leaf: leaf === 'broadleaved' || leaf === 'needleleaved' ? leaf : genus && (CONIFERS.has(genus) ? 'needleleaved' : undefined),
  });
}
