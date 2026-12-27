import { defined, measure, number, round, word } from './values.js';

/** Metres of a storey, to turn storeys into heights where only one of them is known. */
const STOREY = 3;
const NOT_BUILT = new Set(['', 'no', 'roof', 'construction', 'proposed', 'ruins', 'collapsed', 'demolished', 'destroyed']);

const KINDS = new Map(Object.entries({
  apartments: ['apartments', 'residential', 'dormitory'],
  house: ['house', 'detached', 'semidetached_house', 'semi', 'terrace', 'bungalow', 'farm', 'cabin', 'villa'],
  retail: ['retail', 'commercial', 'kiosk', 'supermarket', 'shop'],
  office: ['office'],
  hotel: ['hotel', 'hostel'],
  church: ['church', 'chapel', 'cathedral', 'monastery', 'basilica', 'place_of_worship'],
  university: ['university', 'school', 'college', 'kindergarten'],
  civic: ['civic', 'public', 'government', 'townhall', 'courthouse', 'library', 'theatre', 'museum', 'hospital', 'train_station'],
}).flatMap(([kind, words]) => words.map(name => [name, kind])));

const LEVELS = new Map(Object.entries({ apartments: 4, house: 2, office: 4, hotel: 4, church: 4, university: 3 }));
const LOW = new Set(['garage', 'garages', 'carport', 'shed', 'hut', 'barn', 'farm_auxiliary', 'stable', 'sty', 'cowshed', 'greenhouse', 'service',
  'transformer_tower', 'silo', 'storage_tank', 'bunker', 'container']);
const FLAT = new Set(['garage', 'garages', 'carport', 'industrial', 'warehouse', 'supermarket', 'parking', 'hangar', 'greenhouse', 'service',
  'silo', 'storage_tank', 'bunker', 'container']);

function kindOf(tags, type) {
  const known = KINDS.get(type);
  if (known || (type !== 'yes' && type !== '')) return known;
  const use = [tags.amenity, tags.tourism].map(value => KINDS.get(word(value))).find(Boolean);
  return use ?? (tags.shop ? 'retail' : tags.office ? 'office' : undefined);
}

/** Hue in degrees, saturation and lightness of a hexadecimal colour. */
function tone(hex) {
  const full = hex.length === 3 ? [...hex].map(c => c + c).join('') : hex;
  const [r, g, b] = [0, 2, 4].map(i => parseInt(full.slice(i, i + 2), 16) / 255);
  const most = Math.max(r, g, b), least = Math.min(r, g, b), range = most - least, light = (most + least) / 2;
  if (!range) return [0, 0, light];
  const hue = most === r ? ((g - b) / range + 6) % 6 : most === g ? (b - r) / range + 2 : (r - g) / range + 4;
  return [hue * 60, range / (1 - Math.abs(2 * light - 1)), light];
}

/** One of a few words for any colour: white, grey, black, red, yellow, green or blue. */
function colourOf(value) {
  const text = word(value);
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/.exec(text)?.[1];
  if (hex) {
    const [hue, saturation, light] = tone(hex);
    if (light > 0.88) return 'white';
    if (light < 0.12) return 'black';
    if (saturation < 0.15) return light > 0.8 ? 'white' : 'grey';
    return hue < 25 || hue >= 330 ? 'red' : hue < 70 ? 'yellow' : hue < 170 ? 'green' : 'blue';
  }
  return [
    ['white', /white|cream|ivory|snow|linen/], ['grey', /gr[ea]y|silver/], ['black', /black|anthracite/],
    ['yellow', /yellow|beige|ochre|gold|sand|^tan$|wheat|khaki/], ['red', /red|terracotta|brick|maroon|brown|orange|salmon|pink|sienna/],
    ['green', /green|olive/], ['blue', /blue|navy|teal/],
  ].find(([, pattern]) => pattern.test(text))?.[0];
}

const WALLS = { white: 'cream', yellow: 'ochre', red: 'terracotta', grey: 'stone', green: 'sage' };

function facadeOf(tags) {
  const text = ['building:material', 'building:facade:material', 'building:cladding'].map(name => word(tags[name])).join(' ');
  const material = ['glass', 'brick', 'sandstone', 'stone'].find(name => text.includes(name));
  return material ?? WALLS[colourOf(tags['building:colour'])] ?? (/plaster|stucco|render/.test(text) ? 'plaster' : undefined);
}

const SHAPES = new Map(Object.entries({
  flat: ['flat', 'butterfly', 'sawtooth'],
  gabled: ['gabled', 'gambrel', 'saltbox', 'round', 'barrel', 'double_saltbox'],
  hipped: ['hipped', 'half-hipped', 'side_hipped', 'hipped-and-gabled', 'mansard', 'many', 'crosspitched', 'cross_gabled'],
  pyramidal: ['pyramidal', 'cone', 'conical', 'spherical_pyramid'],
  dome: ['dome', 'onion'],
  skillion: ['skillion', 'lean_to'],
}).flatMap(([shape, words]) => words.map(name => [name, shape])));

const COVERINGS = [['clay', /tile|clay/], ['copper', /copper/], ['slate', /slate/], ['metal', /metal|steel|zinc|tin|alumin/]];
const TILES = { red: 'clay', grey: 'slate', black: 'slate', green: 'copper' };

function materialOf(tags, pitched) {
  const text = word(tags['roof:material']);
  if (text) return COVERINGS.find(([, pattern]) => pattern.test(text))?.[0] ?? text;
  return pitched ? TILES[colourOf(tags['roof:colour'])] : undefined;
}

const WINDS = ['n', 'nne', 'ne', 'ene', 'e', 'ese', 'se', 'sse', 's', 'ssw', 'sw', 'wsw', 'w', 'wnw', 'nw', 'nnw'];

function directionOf(value) {
  const wind = WINDS.indexOf(word(value));
  const degrees = wind < 0 ? number(value) : wind * 22.5;
  return degrees === undefined ? undefined : round((degrees * Math.PI) / 180, 4);
}

function roofOf(tags, type, kind, levels) {
  const tagged = SHAPES.get(word(tags['roof:shape']));
  const guess = kind === 'church' ? 'gabled' : levels <= 5 && !FLAT.has(type) ? 'pitched' : 'flat';
  const shape = tagged ?? guess;
  const material = materialOf(tags, shape !== 'flat');
  if (shape === 'flat') return material || tagged ? defined({ shape, material }) : undefined;
  const angle = number(tags['roof:angle']);
  const orientation = word(tags['roof:orientation']);
  return defined({
    shape,
    assumed: shape === 'pitched' ? true : undefined,
    height: measure(tags, ['roof:height'], 0.1, 100),
    slope: angle > 0 && angle < 85 ? round(Math.tan((angle * Math.PI) / 180), 4) : undefined,
    direction: directionOf(tags['roof:direction']),
    orientation: orientation === 'along' || orientation === 'across' ? orientation : undefined,
    material,
  });
}

export function mapBuilding(tags) {
  const whole = word(tags.building), piece = word(tags['building:part']);
  if (NOT_BUILT.has(whole) && NOT_BUILT.has(piece)) return;
  const type = NOT_BUILT.has(whole) || (whole === 'yes' && piece !== '') ? piece : whole;
  const kind = kindOf(tags, type) ?? kindOf(tags, whole);
  const top = measure(tags, ['height', 'building:height', 'est_height'], 0.5, 1000);
  const storeys = number(tags['building:levels']);
  const lowest = Math.max(0, number(tags['building:min_level']) ?? 0);
  const storey = top && storeys > 0 ? top / storeys : STOREY;
  const base = measure(tags, ['min_height', 'building:min_height'], 0, 1000) ?? round(lowest * storey);
  const height = top > base ? round(top - base) : undefined;
  let levels = storeys > 0 && storeys <= 200 ? Math.max(1, Math.round(storeys - lowest)) : undefined;
  if (!height && !levels) levels = LOW.has(type) ? 1 : (LEVELS.get(kind) ?? 2);
  return defined({
    base: base > 0 ? base : undefined,
    levels,
    height,
    kind,
    windows: LOW.has(type) ? false : undefined,
    facade: facadeOf(tags),
    roof: roofOf(tags, type, kind, levels ?? height / STOREY),
  });
}

const fact = (value, origin = 'mapped', source) => value === undefined || value === ''
  ? undefined : defined({ value, origin, source });
const scaled = (n, scale, min, max) => n >= min && n <= max ? Math.round(n * scale) : undefined;

/** Decode one or more already decompressed blocks. ID deltas restart for each element
 * type and block. Missing observations use zero. An era needs the release's own codebook. */
export function buildingRegister(blocks, { source, eras } = {}) {
  if (typeof source !== 'string' || !source.trim()) throw new TypeError('Expected register source and release');
  const rows = {};
  for (const block of blocks) {
    if (block.source !== source) throw new RangeError('Unexpected register release');
    for (const type of ['way', 'relation']) {
      if (!block[type]) continue;
      const { deltas, h, f, u, e } = block[type];
      if (!Array.isArray(deltas) || [h, f, u, e].some(column => column !== undefined &&
          (!Array.isArray(column) || column.length !== deltas.length || column.some(n => !Number.isSafeInteger(n) || n < 0))))
        throw new TypeError('Invalid building register columns');
      let id = 0;
      for (let i = 0; i < deltas.length; i++) {
        id += deltas[i];
        if (!(deltas[i] > 0) || !Number.isSafeInteger(id)) throw new RangeError('Invalid register ID delta');
        const key = type + '/' + id;
        const row = defined({ source, medianDm: h?.[i] || undefined, floors: f?.[i] || undefined,
          use: u?.[i] || undefined, era: e?.[i] && eras && Object.hasOwn(eras, e[i]) ? eras[e[i]] : undefined });
        if (Object.hasOwn(rows, key) && JSON.stringify(row) !== JSON.stringify(rows[key]))
          throw new RangeError('Conflicting register row ' + key);
        rows[key] = row;
      }
    }
  }
  return rows;
}

function exactYear(date) {
  const parts = /^(\d{4})(?:-(\d\d)(?:-(\d\d))?)?$/.exec(date);
  if (!parts || !+parts[1]) return;
  const iso = parts[1] + '-' + (parts[2] ?? '01') + '-' + (parts[3] ?? '01');
  const value = new Date(iso);
  if (Number.isFinite(value.getTime()) && value.toISOString().startsWith(iso)) return +parts[1];
}

/** Preserve facts before reducing use, colour, roof shape or height for the legacy style. */
export function mapBuildingEvidence(tags, register) {
  const text = name => word(tags[name]) || undefined;
  const list = name => {
    const values = String(tags[name] ?? '').split(';').map(word).filter(Boolean);
    if (values.length > 1) return values.join(';');
  };
  const cm = (names, least = 0) => scaled(measure(tags, names, least, 1000), 100, least, 1000);
  const tenths = name => scaled(number(tags[name]), 10, 0, 200);
  const orientation = text('roof:orientation'), direction = directionOf(tags['roof:direction']);
  const dates = ['start_date', 'building:construction_date', 'construction_date'].map(text).filter(Boolean);
  const year = dates.map(exactYear).find(Boolean);
  const height = cm(['height', 'building:height'], 0.1);
  const levels = tenths('building:levels');
  const source = register?.source;
  if (register && (!source || typeof source !== 'string' || !source.trim())) throw new TypeError('Expected register source and release');
  const measured = value => fact(value, 'register', source);
  const attributes = defined({
    type: text('building'), partType: text('building:part'), use: text('building:use'),
    typeList: list('building'), partTypeList: list('building:part'), useList: list('building:use'),
    roofFormList: list('roof:shape'),
    amenity: text('amenity'), shop: text('shop'), office: text('office'), landuse: text('landuse'),
    address: (tags['addr:housenumber'] || tags['addr:street']) ? true : undefined,
    constructionDate: dates[0], historic: text('historic'), renovation: text('building:renovation'),
    registerUse: register?.use, registerSource: source, registerEra: register?.era,
    registerLevels10: scaled(register?.floors, 10, 0.1, 200),
    estimatedHeightCm: cm(['est_height'], 0.1),
  });
  return defined({
    version: 1, attributes,
    year: year ? fact(year) : measured(Number.isInteger(register?.year) ? scaled(register.year, 1, 1, 9999) : undefined),
    levels10: levels ? fact(levels) : measured(attributes.registerLevels10),
    roofLevels10: fact(tenths('roof:levels')), minLevel10: fact(tenths('building:min_level')),
    heightCm: height ? fact(height) : fact(attributes.estimatedHeightCm, 'estimated'),
    minHeightCm: fact(cm(['min_height', 'building:min_height'])),
    wallHeightCm: fact(cm(['building:eaves:height', 'eaves:height'], 0.1)) ?? measured(register?.wallHeightCm),
    roofMedianCm: measured(scaled(register?.medianDm, 10, 1, 10000)),
    roof: defined({
      form: fact(text('roof:shape')), heightCm: fact(cm(['roof:height'])),
      pitchDeg10: fact(scaled(number(tags['roof:angle']), 10, 0, 89.9)),
      directionDeg10: fact(direction === undefined ? undefined : (3600 + Math.round(direction * 1800 / Math.PI) % 3600) % 3600),
      orientation: fact(['along', 'across'].includes(orientation) ? orientation : undefined),
      material: fact(text('roof:material')), color: fact(text('roof:colour') ?? text('roof:color')),
    }),
    wall: defined({
      material: fact(text('building:material') ?? text('building:facade:material') ?? text('building:cladding')),
      color: fact(text('building:colour') ?? text('building:color')),
    }),
  });
}
