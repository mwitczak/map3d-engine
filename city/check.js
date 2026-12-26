const shapes = ['flat', 'gabled', 'hipped', 'pyramidal', 'dome', 'skillion', 'pitched'];
const orientations = ['along', 'across'];

const isObject = v => typeof v === 'object' && v !== null && !Array.isArray(v);
const isKey = v => (typeof v === 'string' && v !== '') || Number.isFinite(v);

/** Rules of one value: a test and the words for what it expects. */
const number = [Number.isFinite, 'a finite number'];
const positive = [v => Number.isFinite(v) && v > 0, 'a positive number'];
const size = [v => Number.isFinite(v) && v >= 0, 'a number that is not negative'];
const text = [v => typeof v === 'string', 'text'];
const truth = [v => typeof v === 'boolean', 'true or false'];
const list = [Array.isArray, 'a list'];
const object = [isObject, 'an object'];
const word = words => [v => words.includes(v), 'one of ' + words.join(', ')];
const key = [isKey, 'text that is not empty or a finite number'];

const cityRules = {
  buildings: list, neighbours: list, streets: list, paths: list, crossings: list, tracks: list,
  areas: list, waterways: list, roundabouts: list, calming: list, tunnels: list,
  barriers: list, planters: list, lamps: list, signals: list, stops: list,
  benches: list, bollards: list, racks: list, signs: list,
};
const balconyStyles = ['solid', 'railing', 'bay'];
const positiveInt = [v => Number.isInteger(v) && v >= 1, 'a whole number from 1'];
const buildingRules = {
  key,
  part: [v => Number.isInteger(v) && v >= 0, 'a whole number from 0'],
  outer: list,
  holes: list,
  base: number,
  foot: number,
  minHeight: size,
  openGround: [v => typeof v === 'boolean' || isObject(v), 'true, false or an object'],
  cornice: [v => typeof v === 'boolean' || isObject(v), 'true, false or an object'],
  eaves: [v => typeof v === 'boolean' || (Number.isFinite(v) && v >= 0), 'true, false or a number that is not negative'],
  balconies: [v => typeof v === 'boolean' || isObject(v), 'true, false or an object'],
  shopfront: [v => typeof v === 'boolean' || isObject(v), 'true, false or an object'],
  entrance: [v => typeof v === 'boolean' || isObject(v), 'true, false or an object'],
  roofDetails: [v => typeof v === 'boolean' || isObject(v), 'true, false or an object'],
  canopy: [v => typeof v === 'boolean' || isObject(v), 'true, false or an object'],
  blindWalls: [v => v === 'auto' || typeof v === 'boolean', "true, false or 'auto'"],
  levels: positive,
  height: positive,
  wallHeight: positive,
  kind: text,
  windows: truth,
  facade: text,
  roof: object,
};
const openGroundRules = { height: positive, spacing: positive, columnWidth: positive, inset: size };
const corniceRules = { depth: positive, height: positive, belts: truth, parapet: size };
const balconyRules = { style: word(balconyStyles), every: positiveInt, depth: positive };
const shopfrontRules = { awnings: truth, depth: positive, lit: truth };
const entranceRules = { canopy: truth, steps: truth, width: positive, depth: positive };
const roofDetailRules = { chimneys: truth, dormers: truth, penthouses: truth, hvac: truth, skylights: truth };
const canopyRules = { platformHeight: positive, roofHeight: positive, postSpacing: positive, safetyLine: truth };
const roofRules = {
  shape: word(shapes),
  assumed: truth,
  height: size,
  slope: size,
  direction: number,
  orientation: word(orientations),
  ridge: object,
  material: text,
  group: key,
};

const streetRules = {
  line: list,
  key,
  nodes: list,
  width: positive,
  walks: object,
  paved: truth,
  onGround: truth,
  lit: truth,
  lamp: word(['road', 'major', 'park']),
  lanes: object,
  bikes: object,
  turns: object,
  parking: object,
  yield: object,
  stop: object,
  manholes: truth,
};
const parkingKinds = ['parallel', 'diagonal', 'perpendicular'];
const handrails = ['left', 'right', 'both'];
const calmingKinds = ['hump', 'table', 'cushion', 'rumble'];
const pathRules = {
  line: list,
  key,
  nodes: list,
  width: positive,
  kind: word(['path', 'cycleway', 'sidewalk', 'steps']),
  tread: positive,
  handrail: [v => v === false || handrails.includes(v), 'false or one of left, right, both'],
};
const crossingRules = { at: list, line: list, width: positive, cycle: truth, marked: truth, stop: truth };
const roundaboutRules = { key, island: list, apron: size, fill: truth };
const calmingRules = { key, at: list, kind: word(calmingKinds), length: positive };
const tunnelRules = { key, at: list, direction: list, width: positive, height: positive };
const trackRules = { line: list, key, gauge: positive, wire: truth, hidden: list };
const lanes = [v => Number.isInteger(v) && v >= 0, 'a whole number from 0'];
const arrows = ['straight', 'left', 'right', 'straight-left', 'straight-right', 'merge-left', 'merge-right'];

function fail(where, message) {
  throw new TypeError(`${where}: ${message}`);
}

/** Known fields only, each as its rule says. A field that is undefined counts as left out. */
function fields(value, rules, where, path = '') {
  if (!isObject(value)) fail(where, `${path.slice(0, -1) || 'value'} must be an object`);
  for (const [name, v] of Object.entries(value)) {
    if (!Object.hasOwn(rules, name)) fail(where, `unknown field ${path}${name}`);
    const [valid, expected] = rules[name];
    if (v !== undefined && !valid(v)) fail(where, `${path}${name} must be ${expected}`);
  }
}

const isPlace = p => Array.isArray(p) && p.length === 2 && Number.isFinite(p[0]) && Number.isFinite(p[1]);

function places(value, where, name) {
  if (!Array.isArray(value)) fail(where, `${name} must be a list`);
  for (let i = 0; i < value.length; i++)
    if (!isPlace(value[i])) fail(where, `${name}[${i}] must be a place of two finite numbers`);
}

function checkRidge(ridge, where) {
  fields(ridge, { axis: list, extent: object }, where, 'roof.ridge.');
  const { axis, extent } = ridge;
  if (!isPlace(axis) || !(Math.abs(Math.hypot(axis[0], axis[1]) - 1) <= 1e-6))
    fail(where, 'roof.ridge.axis must be a unit vector');
  if (extent === undefined) return;
  fields(extent, { along: list, across: list }, where, 'roof.ridge.extent.');
  for (const name of ['along', 'across']) {
    const range = extent[name];
    if (!isPlace(range) || range[0] > range[1])
      fail(where, `roof.ridge.extent.${name} must be a least and a greatest number`);
  }
}

function checkBuilding(building, at) {
  if (!isObject(building)) fail(at, 'must be an object');
  const where = isKey(building.key) ? `Building ${JSON.stringify(building.key)}` : at;
  fields(building, buildingRules, where);
  if (building.key === undefined) fail(where, 'key is missing');
  places(building.outer, where, 'outer');
  (building.holes ?? []).forEach((hole, i) => places(hole, where, `holes[${i}]`));
  if (building.openGround !== undefined && isObject(building.openGround))
    fields(building.openGround, openGroundRules, where, 'openGround.');
  if (building.cornice !== undefined && isObject(building.cornice))
    fields(building.cornice, corniceRules, where, 'cornice.');
  if (building.balconies !== undefined && isObject(building.balconies))
    fields(building.balconies, balconyRules, where, 'balconies.');
  if (building.shopfront !== undefined && isObject(building.shopfront))
    fields(building.shopfront, shopfrontRules, where, 'shopfront.');
  if (building.entrance !== undefined && isObject(building.entrance))
    fields(building.entrance, entranceRules, where, 'entrance.');
  if (building.roofDetails !== undefined && isObject(building.roofDetails))
    fields(building.roofDetails, roofDetailRules, where, 'roofDetails.');
  if (building.canopy !== undefined && isObject(building.canopy))
    fields(building.canopy, canopyRules, where, 'canopy.');
  const { levels, height, wallHeight, roof } = building;
  if (height !== undefined && wallHeight !== undefined) fail(where, 'give height or wallHeight, not both');
  if (levels === undefined && height === undefined && wallHeight === undefined)
    fail(where, 'levels, height or wallHeight is missing');
  if (roof === undefined) return;
  fields(roof, roofRules, where, 'roof.');
  if (roof.shape === undefined) fail(where, 'roof.shape is missing');
  if (roof.ridge === undefined) return;
  if (roof.direction !== undefined || roof.orientation !== undefined)
    fail(where, 'give roof.ridge or roof.direction and roof.orientation, not both');
  checkRidge(roof.ridge, where);
}

export function checkCity(city) {
  if (!isObject(city)) fail('City', 'must be an object');
  fields(city, cityRules, 'City');
  if (city.buildings === undefined) fail('City', 'buildings is missing');
  const seen = new Set(), keys = new Map();
  for (const name of ['buildings', 'neighbours']) {
    (city[name] ?? []).forEach((building, i) => {
      checkBuilding(building, `City ${name}[${i}]`);
      const id = JSON.stringify([String(building.key), building.part ?? 0]);
      if (seen.has(id))
        fail(`Building ${JSON.stringify(building.key)}`, `part ${building.part ?? 0} is there twice`);
      seen.add(id);
      const text = String(building.key);
      if ((keys.get(text) ?? building.key) !== building.key)
        fail(`Building ${JSON.stringify(building.key)}`, 'the same key is there as text and as a number');
      keys.set(text, building.key);
    });
  }
  checkWays(city);
}

/** A street or path with its line and the names of the places on it. Returns the words for it in errors. */
function checkWay(way, rules, at, name) {
  if (!isObject(way)) fail(at, 'must be an object');
  const where = isKey(way.key) ? `${name} ${JSON.stringify(way.key)}` : at;
  fields(way, rules, where);
  places(way.line, where, 'line');
  if (way.line.length < 2) fail(where, 'line must have two or more places');
  const { nodes, line } = way;
  if (nodes && !(nodes.length === line.length && nodes.every(n => n === null || (text[0](n) && n && !n.includes('/')))))
    fail(where, 'nodes must have a name without a slash, or null, for each place of the line');
  return where;
}

function checkStreet(street, at) {
  const where = checkWay(street, streetRules, at, 'Street');
  const { width, walks, bikes, lanes: counts, turns, parking, yield: giveWay, stop } = street;
  if (walks) fields(walks, { left: size, right: size }, where, 'walks.');
  if (counts) fields(counts, { forward: lanes, backward: lanes }, where, 'lanes.');
  if (parking) {
    const kind = word(parkingKinds);
    fields(parking, { left: kind, right: kind }, where, 'parking.');
  }
  if (giveWay) fields(giveWay, { start: truth, end: truth }, where, 'yield.');
  if (stop) fields(stop, { start: truth, end: truth }, where, 'stop.');
  if (bikes) {
    fields(bikes, { left: size, right: size }, where, 'bikes.');
    if (!((bikes.left ?? 0) + (bikes.right ?? 0) < width)) fail(where, 'bikes must be narrower than the street');
  }
  if (!turns) return;
  fields(turns, { forward: list, backward: list }, where, 'turns.');
  for (const [name, shown] of Object.entries(turns)) {
    if (!shown) continue;
    if (shown.length !== (counts?.[name] ?? 0)) fail(where, `turns.${name} must have one entry for each of the lanes.${name}`);
    if (!shown.every(arrow => arrow === null || arrows.includes(arrow)))
      fail(where, `turns.${name} must hold null or one of ${arrows.join(', ')}`);
  }
}

function checkCrossing(crossing, where) {
  if (!isObject(crossing)) fail(where, 'must be an object');
  fields(crossing, crossingRules, where);
  const { at, line, width, cycle } = crossing;
  if ((at === undefined) === (line === undefined)) fail(where, 'give at or line');
  if (line) {
    places(line, where, 'line');
    if (line.length < 2) fail(where, 'line must have two or more places');
  } else {
    if (!isPlace(at)) fail(where, 'at must be a place of two finite numbers');
    if (width !== undefined || cycle !== undefined) fail(where, 'width and cycle need a line');
  }
}

function checkRoundabout(item, at) {
  if (!isObject(item)) fail(at, 'must be an object');
  const where = isKey(item.key) ? `Roundabout ${JSON.stringify(item.key)}` : at;
  fields(item, roundaboutRules, where);
  places(item.island, where, 'island');
  if (item.island.length < 3) fail(where, 'island must have three or more places');
}

function checkCalming(item, at) {
  if (!isObject(item)) fail(at, 'must be an object');
  const where = isKey(item.key) ? `Calming ${JSON.stringify(item.key)}` : at;
  fields(item, calmingRules, where);
  if (!isPlace(item.at)) fail(where, 'at must be a place of two finite numbers');
}

function checkTunnel(item, at) {
  if (!isObject(item)) fail(at, 'must be an object');
  const where = isKey(item.key) ? `Tunnel ${JSON.stringify(item.key)}` : at;
  fields(item, tunnelRules, where);
  if (!isPlace(item.at)) fail(where, 'at must be a place of two finite numbers');
  if (!isPlace(item.direction) || Math.hypot(item.direction[0], item.direction[1]) <= 1e-6)
    fail(where, 'direction must be a non-zero vector');
  if (item.width === undefined) fail(where, 'width is missing');
}

function checkWays(city) {
  (city.streets ?? []).forEach((street, i) => checkStreet(street, `City streets[${i}]`));
  (city.paths ?? []).forEach((path, i) => checkWay(path, pathRules, `City paths[${i}]`, 'Path'));
  (city.crossings ?? []).forEach((crossing, i) => checkCrossing(crossing, `City crossings[${i}]`));
  (city.tracks ?? []).forEach((track, i) => checkTrack(track, `City tracks[${i}]`));
  (city.roundabouts ?? []).forEach((item, i) => checkRoundabout(item, `City roundabouts[${i}]`));
  (city.calming ?? []).forEach((item, i) => checkCalming(item, `City calming[${i}]`));
  (city.tunnels ?? []).forEach((item, i) => checkTunnel(item, `City tunnels[${i}]`));
}

function checkTrack(track, at) {
  const where = checkWay(track, trackRules, at, 'Track');
  (track.hidden ?? []).forEach((strip, i) => {
    fields(strip, { line: list, width: positive }, where, `hidden[${i}].`);
    places(strip.line, where, `hidden[${i}].line`);
    if (strip.line.length < 2) fail(where, `hidden[${i}].line must have two or more places`);
    if (strip.width === undefined) fail(where, `hidden[${i}].width is missing`);
  });
}

/** What `Tracks` reads. Everything else stays unchecked here. */
export function checkTracks(city) {
  if (!isObject(city)) fail('City', 'must be an object');
  fields(city, cityRules, 'City');
  const seen = new Set();
  (city.tracks ?? []).forEach((track, i) => {
    checkTrack(track, `City tracks[${i}]`);
    if (track.key === undefined) fail(`City tracks[${i}]`, 'key is missing');
    if (seen.has(String(track.key))) fail(`Track ${JSON.stringify(track.key)}`, 'is there twice');
    seen.add(String(track.key));
  });
}

/** What the generator needs from a rail style. `readPack` of the engine checks more. */
export function checkRailStyle(style) {
  if (!isObject(style)) fail('Style', 'must be an object');
  for (const name of ['ballast', 'steel', 'wire', 'mast']) if (!text[0](style[name])) fail('Style', `${name} must be text`);
  for (const name of ['gauge', 'railWidth', 'railHeight', 'wireWidth', 'wireHeight', 'mastOffset', 'mastSpacing'])
    if (!positive[0](style[name])) fail('Style', `${name} must be a positive number`);
  if (!size[0](style.bedMargin)) fail('Style', 'bedMargin must be a number that is not negative');
}

/** What `Streets` reads. Buildings are for `Buildings` and stay unchecked here. */
export function checkStreets(city) {
  if (!isObject(city)) fail('City', 'must be an object');
  fields(city, cityRules, 'City');
  checkWays(city);
  for (const [name, one] of [['streets', 'Street'], ['paths', 'Path']])
    (city[name] ?? []).forEach((way, i) => {
      const where = isKey(way.key) ? `${one} ${JSON.stringify(way.key)}` : `City ${name}[${i}]`;
      if (way.key === undefined) fail(where, 'key is missing');
      if (way.width === undefined) fail(where, 'width is missing');
    });
}

/** What the generator needs from a street style. `readPack` of the engine checks more. */
export function checkStreetStyle(style) {
  if (!isObject(style)) fail('Style', 'must be an object');
  for (const name of ['road', 'sidewalk', 'kerb', 'lane', 'crossing'])
    if (!text[0](style[name])) fail('Style', `${name} must be text`);
  for (const name of ['cycleway', 'manhole', 'drain', 'calming', 'island', 'apron', 'handrail', 'portal', 'tunnel'])
    if (style[name] !== undefined && !(text[0](style[name]) && style[name])) fail('Style', `${name} must be text`);
  if (style.stopBar !== undefined && !truth[0](style.stopBar)) fail('Style', 'stopBar must be true or false');
  for (const name of ['kerbWidth', 'kerbHeight', 'lineWidth', 'dashLength', 'dashGap', 'crossingWidth', 'stripeWidth', 'stripeGap'])
    if (!positive[0](style[name])) fail('Style', `${name} must be a positive number`);
  if (!size[0](style.junctionClearance)) fail('Style', 'junctionClearance must be a number that is not negative');
}

export function checkGround(ground, margin, where = 'Streets') {
  if (!isObject(ground)) fail(where, 'ground must be an object');
  fields(ground, { columns: lanes, rows: lanes, points: list }, where, 'ground.');
  const { columns, rows, points } = ground;
  if (!(columns > 0 && rows > 0)) fail(where, 'ground needs one or more columns and rows');
  if (points?.length !== (columns + 1) * (rows + 1)) fail(where, 'ground.points must have a point for each corner of the cells');
  for (let i = 0; i < points.length; i++)
    if (!(Array.isArray(points[i]) && points[i].length === 3 && points[i].every(Number.isFinite)))
      fail(where, `ground.points[${i}] must be three finite numbers`);
  if (!(points[0][0] < points.at(-1)[0] && points[0][1] > points.at(-1)[1]))
    fail(where, 'ground.points must run from the north-west to the south-east');
  const [west, north] = points[0], [east, south] = points.at(-1);
  points.forEach(([x, y], i) => {
    const column = ((x - west) / (east - west)) * columns, row = ((y - north) / (south - north)) * rows;
    if (Math.abs(column - (i % (columns + 1))) > 0.01 || Math.abs(row - Math.floor(i / (columns + 1))) > 0.01)
      fail(where, `ground.points[${i}] is not at its place in a sheet of equal cells, row by row from the north-west`);
  });
  if (!(typeof margin === 'number' && margin > 0)) fail(where, 'margin must be a positive number');
}

export function checkStreetOptions(options, more) {
  if (!isObject(options)) fail('Streets', 'the options must be an object');
  for (const name of Object.keys(options))
    if (!['ground', 'margin', 'limit', 'joints', ...more].includes(name)) fail('Streets', `unknown option ${name}`);
  const { joints } = options;
  if (joints !== undefined && !(Array.isArray(joints) && joints.every(text[0]))) fail('Streets', 'joints must be a list of names');
}

export function checkBridgeStyle(style, where, path) {
  if (!isObject(style)) fail(where, `${path} must be an object`);
  for (const name of ['slab', 'parapet']) if (!text[0](style[name])) fail(where, `${path}.${name} must be text`);
  for (const name of ['thickness', 'parapetHeight'])
    if (!positive[0](style[name])) fail(where, `${path}.${name} must be a positive number`);
  // A pier is almost 1.5 m long.
  const { pierSpacing } = style;
  if (pierSpacing !== undefined && !(Number.isFinite(pierSpacing) && pierSpacing >= 2)) fail(where, `${path}.pierSpacing must be a number from 2`);
}

/** A height with its folds, in an option of its own if `path` names one. */
export function checkRise(rise, where, path, more = []) {
  if (path) {
    if (!isObject(rise)) fail(where, `${path} must be an object`);
    for (const name of Object.keys(rise)) if (!['height', 'folds', ...more].includes(name)) fail(where, `unknown option ${path}.${name}`);
  }
  const prefix = path ? path + '.' : '';
  const { height, folds, parapet } = rise;
  if (typeof height !== 'function') fail(where, `${prefix}height must be a function`);
  if (parapet !== undefined && typeof parapet !== 'function') fail(where, `${prefix}parapet must be a function`);
  if (folds === undefined) return;
  if (!Array.isArray(folds)) fail(where, `${prefix}folds must be a list`);
  folds.forEach((line, i) => {
    if (!(Array.isArray(line) && line.length === 2 && line.every(isPlace) && Math.hypot(line[1][0] - line[0][0], line[1][1] - line[0][1]) > 0))
      fail(where, `${prefix}folds[${i}] must be two different places`);
  });
}

export function checkPiers(piers, where, prefix = 'piers.') {
  if (piers === undefined || piers === false) return;
  if (!isObject(piers)) fail(where, 'piers must be an object or false');
  for (const name of Object.keys(piers)) if (!['free', 'map'].includes(name)) fail(where, `unknown option ${prefix}${name}`);
  const { free, map } = piers;
  if (free !== undefined && typeof free !== 'function') fail(where, `${prefix}free must be a function`);
  if (map !== undefined && !(Array.isArray(map) && map.length === 2 && map.every(isPlace) && map[0][0] < map[1][0] && map[0][1] > map[1][1]))
    fail(where, `${prefix}map must be the north-western and the south-eastern corner of the ground`);
}

export function checkTrackOptions(options, more) {
  const where = 'Tracks';
  if (!isObject(options)) fail(where, 'the options must be an object');
  for (const name of Object.keys(options))
    if (!['ground', 'off', ...more].includes(name)) fail(where, `unknown option ${name}`);
  for (const name of ['on', 'off', 'bridgesAbove']) {
    const areas = options[name];
    if (areas === undefined) continue;
    if (!Array.isArray(areas)) fail(where, `${name} must be a list of areas`);
    areas.forEach((rings, i) => {
      if (!Array.isArray(rings) || !rings.length) fail(where, `${name}[${i}] must be a list of one or more rings`);
      rings.forEach((ring, j) => {
        places(ring, where, `${name}[${i}][${j}]`);
        if (ring.length < 3) fail(where, `${name}[${i}][${j}] must have three or more places`);
      });
    });
  }
}

export function checkStreetDetail(detail, where = 'Streets') {
  const [valid, expected] = word(['near', 'middle', 'far']);
  if (!valid(detail)) fail(where, `detail must be ${expected}`);
}

/** What the generator needs from a style. `readPack` of the engine checks more. */
export function checkStyle(style) {
  if (!isObject(style)) fail('Style', 'must be an object');
  const filled = v => Array.isArray(v) && v.length > 0;
  if (!filled(style.wallPalette)) fail('Style', 'wallPalette must not be empty');
  if (!isObject(style.facades)) fail('Style', 'facades must be an object');
  if (!isObject(style.roofMaterials)) fail('Style', 'roofMaterials must be an object');
  if (!Array.isArray(style.balconyKinds)) fail('Style', 'balconyKinds must be a list');
  for (const name of ['flatRoof', 'pitchedRoof', 'glazing', 'trim'])
    if (!text[0](style[name])) fail('Style', `${name} must be text`);
  const dimensions = ['balconyDepth', 'bayWidth', 'storeyHeight', 'windowWidth', 'windowHeight', 'sillHeight', 'roofSlope'];
  for (const name of dimensions)
    if (!positive[0](style[name])) fail('Style', `${name} must be a positive number`);
  if (!Number.isInteger(style.balconyEvery) || style.balconyEvery < 1)
    fail('Style', 'balconyEvery must be a whole number from 1');
  const inferred = style.inferredRoof;
  if (inferred !== undefined) {
    if (!isObject(inferred)) fail('Style', 'inferredRoof must be an object');
    if (!filled(inferred.palette)) fail('Style', 'inferredRoof.palette must not be empty');
    if (!positive[0](inferred.maxRise)) fail('Style', 'inferredRoof.maxRise must be a positive number');
    if (!positive[0](inferred.flatFromLevel)) fail('Style', 'inferredRoof.flatFromLevel must be a positive number');
  }
  const { occupied } = style;
  if (occupied !== undefined && !(isObject(occupied) && text[0](occupied.glazing) && Number.isFinite(occupied.fraction)))
    fail('Style', 'occupied must have a glazing and a fraction');
  const { townHouseLevels: levels, wideWindowsAbove, maxWindowRows, windowGrid, archedWindowGrid } = style;
  const whole = (v, least) => Number.isInteger(v) && v >= least;
  if (levels !== undefined &&
    !(Array.isArray(levels) && levels.length === 2 && whole(levels[0], 0) && whole(levels[1], levels[0])))
    fail('Style', 'townHouseLevels must be two whole numbers, the least first');
  if (wideWindowsAbove !== undefined && !whole(wideWindowsAbove, 0))
    fail('Style', 'wideWindowsAbove must be a whole number from 0');
  if (maxWindowRows !== undefined && !whole(maxWindowRows, 1))
    fail('Style', 'maxWindowRows must be a whole number from 1');
  for (const [name, grid] of Object.entries({ windowGrid, archedWindowGrid }))
    if (grid !== undefined && !(typeof grid === 'string' && grid && !grid.includes('/')))
      fail('Style', `${name} must be text without a slash`);
  if (archedWindowGrid !== undefined && windowGrid === undefined) fail('Style', 'archedWindowGrid needs windowGrid');
}

export function checkName(name, where = 'Buildings') {
  if (typeof name !== 'string' || !name) fail(where, 'name must be text that is not empty');
}

export function checkSeed(seed, where = 'Buildings') {
  if (!Number.isInteger(seed)) fail(where, 'seed must be a whole number');
}

export function checkLimit(limit, where = 'Buildings') {
  if (!(typeof limit === 'number' && limit >= 0)) fail(where, 'limit must be a number that is not negative');
}

const isColor = c => Array.isArray(c) && c.length === 3 && c.every(v => Number.isFinite(v) && v >= 0);
const solidRules = { outer: list, holes: list, base: number, top: number, color: [isColor, 'three numbers that are not negative'] };

export function checkLight(bounds, materials, solids) {
  const where = 'Buildings.light';
  if (!Array.isArray(bounds) || bounds.length !== 4 || !bounds.every(Number.isFinite) || bounds[0] >= bounds[2] || bounds[1] >= bounds[3])
    fail(where, 'bounds must be the least x and y, then the greatest x and y');
  if (!isObject(materials)) fail(where, 'materials must be an object');
  for (const [name, material] of Object.entries(materials))
    if (!isColor(material?.color)) fail(where, `materials.${name} must have a color of three numbers that are not negative`);
  if (!Array.isArray(solids)) fail(where, 'solids must be a list');
  solids.forEach((solid, i) => {
    const at = `Solid ${i}`;
    fields(solid, solidRules, at);
    for (const name of ['outer', 'base', 'top']) if (solid[name] === undefined) fail(at, `${name} is missing`);
    places(solid.outer, at, 'outer');
    (solid.holes ?? []).forEach((hole, j) => places(hole, at, `holes[${j}]`));
    if (solid.top < solid.base) fail(at, 'top lies below base');
  });
}

export function checkDetail(detail, facades) {
  if (detail === undefined) return;
  if (facades !== undefined) fail('Buildings', 'give detail or facades, not both');
  const [valid, expected] = word(['near', 'middle', 'far']);
  if (!valid(detail)) fail('Buildings', `detail must be ${expected}`);
}

export function checkOnly(only, keys) {
  if (only !== undefined && !(isKey(only) && keys.has(String(only))))
    fail('Buildings', `no building has the key ${JSON.stringify(only)}`);
}

const areaRules = { key, kind: text, outer: list, holes: list, axis: number };
const waterwayRules = { key, line: list, width: positive, bank: size };
const landStyleRules = { terrain: text, cover: object, order: list, rock: text, rockGrade: positive, bankWidth: size, rows: object };

function checkArea(area, at) {
  if (!isObject(area)) fail(at, 'must be an object');
  const where = isKey(area.key) ? `Area ${JSON.stringify(area.key)}` : at;
  fields(area, areaRules, where);
  if (!area.kind) fail(where, 'kind is missing');
  places(area.outer, where, 'outer');
  if (area.outer.length < 3) fail(where, 'outer must have three or more places');
  (area.holes ?? []).forEach((hole, i) => {
    places(hole, where, `holes[${i}]`);
    if (hole.length < 3) fail(where, `holes[${i}] must have three or more places`);
  });
}

function checkWaterway(way, at) {
  const where = checkWay(way, waterwayRules, at, 'Waterway');
  if (way.width === undefined) fail(where, 'width is missing');
}

/** What `Land` reads. Everything else stays unchecked here. */
export function checkLand(city) {
  if (!isObject(city)) fail('City', 'must be an object');
  fields(city, cityRules, 'City');
  (city.areas ?? []).forEach((area, i) => checkArea(area, `City areas[${i}]`));
  (city.waterways ?? []).forEach((way, i) => checkWaterway(way, `City waterways[${i}]`));
}

export function checkLandStyle(style) {
  if (!isObject(style)) fail('Style', 'must be an object');
  fields(style, landStyleRules, 'Style');
  if (!style.terrain) fail('Style', 'terrain is missing');
  if (style.cover) {
    for (const [k, v] of Object.entries(style.cover))
      if (!text[0](v)) fail('Style', `cover.${k} must be text`);
  }
  if (style.order && !style.order.every(k => text[0](k) && k))
    fail('Style', 'order must be a list of names');
  if (style.rock !== undefined && !style.rock) fail('Style', 'rock must not be empty');
  if (style.rows) {
    for (const [k, r] of Object.entries(style.rows)) {
      fields(r, { pitch: positive, width: positive }, 'Style', `rows.${k}.`);
      if (r.pitch === undefined || r.width === undefined) fail('Style', `rows.${k} must have pitch and width`);
      if (!(r.width >= 0.1 && r.pitch - r.width >= 0.1))
        fail('Style', `rows.${k} bands and gaps must each span at least 0.1 metres`);
    }
  }
}

export function checkLandOptions(options) {
  if (!isObject(options)) fail('Land', 'the options must be an object');
  for (const name of Object.keys(options))
    if (!['ground', 'limit', 'frame'].includes(name)) fail('Land', `unknown option ${name}`);
  const { frame } = options;
  if (frame !== undefined) {
    fields(frame, { east: number, north: number, eastScale: positive }, 'Land', 'frame.');
    if (frame.east === undefined || frame.north === undefined || frame.eastScale === undefined)
      fail('Land', 'frame must have east, north and eastScale');
  }
}

const barrierKinds = ['fence', 'hedge', 'wall', 'retaining_wall', 'city_wall', 'guard_rail'];
const lampStyles = ['road', 'major', 'park', 'wall'];
const signShapes = ['circle', 'triangle', 'yield', 'octagon', 'square', 'diamond'];
const barrierRules = { key, kind: word(barrierKinds), line: list, width: positive, height: positive };
const planterRules = { key, outer: list, height: positive, rim: positive, shrub: truth };
const lampRules = { key, at: list, style: word(lampStyles), yaw: number, height: positive };
const signalRules = { key, at: list, yaw: number, cantilever: truth };
const stopRules = { key, at: list, yaw: number, shelter: truth, platform: truth, length: positive };
const benchRules = { key, at: list, yaw: number, backrest: truth };
const bollardRules = { key, at: list, yaw: number };
const rackRules = { key, at: list, yaw: number, hoops: positive, covered: truth };
const signRules = { key, at: list, yaw: number, shape: word(signShapes), size: positive };
const furnitureStyleRules = {
  fence: text, fencePost: text, hedge: text, hedgeTop: text,
  wall: text, retainingWall: text, cityWall: text, wallCap: text,
  guardRail: text, guardRailPost: text,
  planterRim: text, planterSoil: text,
  platform: text, platformEdge: text,
  models: object,
  lampSpacing: positive, lampOffset: positive, lampDedupe: size, majorStreetWidth: positive,
  shrubScale: positive,
};

function checkPointItem(item, rules, where, required = []) {
  if (!isObject(item)) fail(where, 'must be an object');
  const label = isKey(item.key) ? `${where} ${JSON.stringify(item.key)}` : where;
  fields(item, rules, label);
  if (!isPlace(item.at)) fail(label, 'at must be a place of two finite numbers');
  for (const name of required) if (item[name] === undefined) fail(label, `${name} is missing`);
}

/** What `Furniture` reads. Other city fields stay unchecked here. */
export function checkFurniture(city) {
  if (!isObject(city)) fail('City', 'must be an object');
  fields(city, cityRules, 'City');
  (city.streets ?? []).forEach((street, i) => checkStreet(street, `City streets[${i}]`));
  (city.tracks ?? []).forEach((track, i) => checkTrack(track, `City tracks[${i}]`));
  (city.barriers ?? []).forEach((item, i) => {
    const where = isObject(item) && isKey(item.key) ? `Barrier ${JSON.stringify(item.key)}` : `City barriers[${i}]`;
    fields(item, barrierRules, where);
    if (!item.kind) fail(where, 'kind is missing');
    places(item.line, where, 'line');
    if (item.line.length < 2) fail(where, 'line must have two or more places');
  });
  (city.planters ?? []).forEach((item, i) => {
    const where = isObject(item) && isKey(item.key) ? `Planter ${JSON.stringify(item.key)}` : `City planters[${i}]`;
    fields(item, planterRules, where);
    places(item.outer, where, 'outer');
    if (item.outer.length < 3) fail(where, 'outer must have three or more places');
  });
  (city.lamps ?? []).forEach((item, i) => checkPointItem(item, lampRules, `City lamps[${i}]`));
  (city.signals ?? []).forEach((item, i) => checkPointItem(item, signalRules, `City signals[${i}]`));
  (city.stops ?? []).forEach((item, i) => checkPointItem(item, stopRules, `City stops[${i}]`));
  (city.benches ?? []).forEach((item, i) => checkPointItem(item, benchRules, `City benches[${i}]`));
  (city.bollards ?? []).forEach((item, i) => checkPointItem(item, bollardRules, `City bollards[${i}]`));
  (city.racks ?? []).forEach((item, i) => checkPointItem(item, rackRules, `City racks[${i}]`));
  (city.signs ?? []).forEach((item, i) => checkPointItem(item, signRules, `City signs[${i}]`));
}

export function checkFurnitureStyle(style) {
  if (!isObject(style)) fail('Style', 'must be an object');
  fields(style, furnitureStyleRules, 'Style');
  for (const [k, v] of Object.entries(style.models ?? {})) {
    if (v !== undefined && !(text[0](v) && v)) fail('Style', `models.${k} must be text`);
  }
}

export function checkFurnitureOptions(options, allowed) {
  if (!isObject(options)) fail('Furniture', 'the options must be an object');
  for (const name of Object.keys(options))
    if (!['ground', ...allowed].includes(name)) fail('Furniture', `unknown option ${name}`);
  if (options.free !== undefined && typeof options.free !== 'function')
    fail('Furniture', 'free must be a function');
  if (options.map !== undefined) checkPiers({ map: options.map }, 'Furniture', '');
  if (options.bridgesAbove !== undefined) {
    checkTrackOptions(
      { ground: { columns: 1, rows: 1, points: [[0, 1, 0], [1, 1, 0], [0, 0, 0], [1, 0, 0]] }, bridgesAbove: options.bridgesAbove },
      ['bridgesAbove']
    );
  }
}

const share = [v => Number.isFinite(v) && v >= 0 && v <= 1, 'a number from 0 to 1'];
const callable = [v => typeof v === 'function', 'a function'];
const isBox = v => Array.isArray(v) && v.length === 2 && v.every(isPlace) && v[0][0] < v[1][0] && v[0][1] > v[1][1];
const horizonRules = {
  inner: [v => positive[0](v) || isBox(v), 'a radius or the north-western and the south-eastern corner'],
  edge: list,
  center: [isPlace, 'a place of two finite numbers'],
  outer: positive,
  cell: positive,
  step: positive,
  height: callable,
  blend: size,
  hills: object,
  cover: callable,
  town: object,
  woods: share,
  skirt: size,
};
const horizonStyleRules = { terrain: text, cover: object, walls: list, roofs: list, flatRoof: text, canopy: text };

export function failHorizon(message) {
  fail('Horizon', message);
}

export function checkHorizon(shape) {
  if (!isObject(shape)) failHorizon('the shape must be an object');
  fields(shape, horizonRules, 'Horizon');
  const { inner, edge, hills, town } = shape;
  if ((inner === undefined) === (edge === undefined)) failHorizon('give inner or edge, one of the two');
  if (shape.outer === undefined) failHorizon('outer is missing');
  if (edge) {
    if (shape.step !== undefined) failHorizon('step is only for inner');
    edge.forEach((p, i) => {
      if (!(Array.isArray(p) && p.length === 3 && p.every(Number.isFinite))) failHorizon(`edge[${i}] must be a point of three finite numbers`);
    });
  }
  if (hills) fields(hills, { height: size, size: positive }, 'Horizon', 'hills.');
  if (town) {
    const range = [v => Array.isArray(v) && v.length === 2 && v.every(positive[0]) && v[0] <= v[1], 'two positive numbers, the least first'];
    fields(town, { reach: size, share, height: range }, 'Horizon', 'town.');
  }
}

export function checkHorizonStyle(style) {
  if (!isObject(style)) fail('Style', 'must be an object');
  fields(style, horizonStyleRules, 'Style');
  if (!style.terrain) fail('Style', 'terrain is missing');
  for (const [name, v] of Object.entries(style.cover ?? {})) if (!text[0](v)) fail('Style', `cover.${name} must be text`);
  for (const name of ['walls', 'roofs'])
    if (!(style[name] ?? []).every(v => text[0](v) && v)) fail('Style', `${name} must be a list of names`);
}

export function checkHorizonOptions(options) {
  if (!isObject(options)) failHorizon('the options must be an object');
  for (const name of Object.keys(options)) if (!['limit', 'sectors'].includes(name)) failHorizon(`unknown option ${name}`);
  const { sectors } = options;
  if (sectors !== undefined && !(Number.isInteger(sectors) && sectors >= 1)) failHorizon('sectors must be a whole number from 1');
}

/** A height that the application gives. */
export function checkHeight(z, x, y) {
  if (!Number.isFinite(z)) failHorizon(`height(${x}, ${y}) must be a finite number`);
  return z;
}

/** The triangles of a mesh are not checked one by one, because `Streets` and `Tracks` made them. */
export function checkDeckLayers(layers, name) {
  const where = 'DeckSurface';
  if (!Array.isArray(layers)) fail(where, `${name} must be a list`);
  layers.forEach((layer, i) => {
    fields(layer, { meshes: list, level: [Number.isInteger, 'a whole number'] }, where, `${name}[${i}].`);
    if (!layer.meshes) fail(where, `${name}[${i}] needs meshes`);
    layer.meshes.forEach((mesh, j) => {
      if (!(isObject(mesh) && text[0](mesh.id) && Array.isArray(mesh.vertices) && Array.isArray(mesh.indices)))
        fail(where, `${name}[${i}].meshes[${j}] must be a mesh`);
    });
  });
}

export function checkDeckOptions(options, tracks) {
  const where = 'DeckSurface';
  if (!isObject(options)) fail(where, 'the options must be an object');
  fields(options, { cellSize: positive, hysteresis: size, railHeight: size }, where);
  if (tracks && options.railHeight === undefined) fail(where, 'tracks need the railHeight of their style');
}
