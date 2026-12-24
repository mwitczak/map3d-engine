import { defined, measure, number, round, word } from './values.js';

/** Metres from kerb to kerb where the map does not say. */
const STREETS = new Map(Object.entries({
  motorway: 10.5, trunk: 11, primary: 11, secondary: 9.5, tertiary: 8.5,
  motorway_link: 5.5, trunk_link: 5.5, primary_link: 5.5, secondary_link: 5.5, tertiary_link: 6.5,
  unclassified: 7, residential: 6.5, road: 6.5, busway: 7, living_street: 5.5, service: 4.5, pedestrian: 7, track: 3,
}));
const PATHS = new Map(Object.entries({ footway: 2, path: 2, bridleway: 2, cycleway: 2.2, steps: 2.4 }));
/** Streets that have sidewalks unless the map says otherwise. */
const WALKED = new Set(['primary', 'secondary', 'tertiary', 'tertiary_link', 'unclassified', 'residential', 'road', 'living_street']);
/** Streets without lane lines, unless their lanes are counted. */
const PLAIN = new Set(['living_street', 'service', 'pedestrian', 'track', 'road']);
const UNLIT = new Set(['motorway', 'service', 'track']);
const MAJOR = new Set(['motorway', 'trunk', 'primary', 'secondary']);
const UNPAVED = new Set(['unpaved', 'compacted', 'fine_gravel', 'gravel', 'pebblestone', 'ground', 'dirt', 'earth', 'mud', 'sand',
  'grass', 'woodchips', 'clay', 'rock', 'salt', 'snow', 'ice']);
const LANE = 3.2, BIKE = 1.5;

/** 1 along the line, -1 against it and 0 for both ways. */
function onewayOf(tags) {
  const value = word(tags.oneway);
  if (value === '-1' || value === 'reverse') return -1;
  if (['yes', '1', 'true'].includes(value)) return 1;
  if (value === 'no') return 0;
  return isRoundabout(tags) || tags.highway === 'motorway' ? 1 : 0;
}

export const isRoundabout = tags => tags.junction === 'roundabout' || tags.junction === 'circular';

function pavedOf(tags) {
  const surface = word(tags.surface);
  if (surface) return !UNPAVED.has(surface);
  return tags.highway !== 'track' || word(tags.tracktype) === 'grade1';
}

function widthOf(tags, oneway) {
  const tagged = measure(tags, ['width:carriageway', 'width', 'est_width'], 1.5, 40);
  if (tagged) return round(tagged);
  const lanes = number(tags.lanes);
  if (lanes >= 1) return round(Math.max(3.5, Math.min(30, lanes * LANE)));
  const usual = STREETS.get(tags.highway);
  // One of two separate carriageways.
  return oneway && tags.highway !== 'motorway' ? Math.min(7, usual) : usual;
}

function lanesOf(tags, oneway, width) {
  const count = name => {
    const value = Math.floor(number(tags[name]) ?? 0);
    return value >= 1 && value <= 12 ? value : undefined;
  };
  const total = count('lanes'), forward = count('lanes:forward'), backward = count('lanes:backward');
  if (oneway) {
    const own = total ?? (oneway > 0 ? forward : backward) ?? (PLAIN.has(tags.highway) ? undefined : width >= 7 ? 2 : 1);
    return own && (oneway > 0 ? { forward: own, backward: 0 } : { forward: 0, backward: own });
  }
  if (forward || backward) {
    const rest = own => Math.max(1, (total ?? own + 1) - own);
    return { forward: forward ?? rest(backward), backward: backward ?? rest(forward) };
  }
  if (total) return total > 1 ? { forward: Math.ceil(total / 2), backward: Math.floor(total / 2) } : undefined;
  if (!PLAIN.has(tags.highway) && width >= 5.5) return { forward: 1, backward: 1 };
}

const TURNS = new Map(Object.entries({
  through: 'straight', left: 'left', slight_left: 'left', sharp_left: 'left', right: 'right', slight_right: 'right', sharp_right: 'right',
  merge_to_left: 'merge-left', merge_to_right: 'merge-right',
}));

function arrowOf(lane) {
  const turns = [...new Set(lane.split(';').map(turn => TURNS.get(turn.trim())))];
  if (turns.length === 1) return turns[0] ?? null;
  if (turns.length !== 2 || !turns.includes('straight')) return null;
  return turns.includes('left') ? 'straight-left' : turns.includes('right') ? 'straight-right' : null;
}

function turnsOf(tags, lanes, oneway) {
  const read = (names, count) => {
    const text = names.map(name => tags[name]).find(Boolean);
    const arrows = text && count ? String(text).toLowerCase().split('|').map(arrowOf) : [];
    return arrows.length === count && arrows.some(Boolean) ? arrows : undefined;
  };
  const turns = defined({
    forward: read(oneway > 0 ? ['turn:lanes', 'turn:lanes:forward'] : ['turn:lanes:forward'], lanes?.forward),
    backward: read(oneway < 0 ? ['turn:lanes', 'turn:lanes:backward'] : ['turn:lanes:backward'], lanes?.backward),
  });
  return Object.keys(turns).length ? turns : undefined;
}

/** `left` and `right` with what `read` finds for them, or nothing if both are missing. */
function sides(read) {
  const both = defined({ left: read('left'), right: read('right') });
  return Object.keys(both).length ? both : undefined;
}

function walksOf(tags, paved, assumed) {
  const whole = word(tags.sidewalk);
  const known = whole || ['left', 'right', 'both'].some(side => tags['sidewalk:' + side]);
  if (!known) {
    if (!assumed || !paved || !WALKED.has(tags.highway)) return;
    // Nobody walks around the island of a roundabout.
    return isRoundabout(tags) ? { right: assumed } : { left: assumed, right: assumed };
  }
  return sides(side => {
    const own = word(tags['sidewalk:' + side] ?? tags['sidewalk:both'] ?? (whole === side || whole === 'both' ? 'yes' : whole));
    if (own !== 'yes') return;
    return measure(tags, [`sidewalk:${side}:width`, 'sidewalk:both:width', 'sidewalk:width'], 0.5, 15) ?? (assumed || 2.2);
  });
}

function bikesOf(tags, oneway, width) {
  const bikes = sides(side => {
    // A lane without a side lies on the right of the traffic.
    const plain = !oneway || side === (oneway > 0 ? 'right' : 'left') ? tags.cycleway : undefined;
    if (word(tags['cycleway:' + side] ?? tags['cycleway:both'] ?? plain) !== 'lane') return;
    return measure(tags, [`cycleway:${side}:width`, 'cycleway:both:width', 'cycleway:width'], 0.5, 4) ?? BIKE;
  });
  return bikes && (bikes.left ?? 0) + (bikes.right ?? 0) <= width / 2 ? bikes : undefined;
}

function parkingOf(tags) {
  const kinds = ['parallel', 'diagonal', 'perpendicular'];
  return sides(side => {
    const place = word(tags['parking:' + side] ?? tags['parking:both']);
    if (['no', 'separate', 'street_side', 'on_kerb'].includes(place)) return;
    return [place, tags[`parking:${side}:orientation`], tags['parking:both:orientation'], tags['parking:lane:' + side], tags['parking:lane:both']]
      .map(word).find(kind => kinds.includes(kind));
  });
}

function litOf(tags) {
  const value = word(tags.lit);
  if (value) return value !== 'no' && value !== 'disused';
  return UNLIT.has(tags.highway) ? false : undefined;
}

export function mapStreet(tags, { sidewalk = 2.2 } = {}) {
  if (!STREETS.has(tags.highway) || tags.area === 'yes') return;
  const oneway = onewayOf(tags), paved = pavedOf(tags), width = widthOf(tags, oneway);
  const lanes = paved ? lanesOf(tags, oneway, width) : undefined;
  return defined({
    width,
    walks: walksOf(tags, paved, sidewalk),
    paved: paved ? undefined : false,
    lanes,
    bikes: paved ? bikesOf(tags, oneway, width) : undefined,
    turns: turnsOf(tags, lanes, oneway),
    parking: paved ? parkingOf(tags) : undefined,
    lit: litOf(tags),
    lamp: MAJOR.has(tags.highway) ? 'major' : undefined,
  });
}

function handrailOf(tags) {
  const whole = word(tags.handrail);
  const on = side => word(tags['handrail:' + side] ?? tags['handrail:both'] ?? (whole === side || whole === 'both' ? 'yes' : whole));
  const left = on('left'), right = on('right');
  if (!left && !right) return;
  if (left === 'yes' && right === 'yes') return 'both';
  return left === 'yes' ? 'left' : right === 'yes' ? 'right' : false;
}

const isCrossing = tags => ['footway', 'cycleway', 'path'].some(name => tags[name] === 'crossing');

export function mapPath(tags) {
  const { highway } = tags;
  if (!PATHS.has(highway) || tags.area === 'yes' || isCrossing(tags)) return;
  const kind = highway === 'steps' || highway === 'cycleway' ? highway
    : tags.footway === 'sidewalk' || tags.path === 'sidewalk' ? 'sidewalk'
      : highway !== 'bridleway' && tags.bicycle === 'designated' ? 'cycleway' : 'path';
  const steps = kind === 'steps';
  return defined({
    width: round(measure(tags, ['width', 'est_width'], 0.4, 20) ?? PATHS.get(kind) ?? PATHS.get(highway)),
    kind,
    tread: steps ? measure(tags, ['step:length'], 0.2, 2) : undefined,
    handrail: steps ? handrailOf(tags) : undefined,
  });
}

/** A place or a line where people cross. */
export function mapCrossing(tags) {
  const way = isCrossing(tags) && PATHS.has(tags.highway);
  if ((!way && tags.highway !== 'crossing') || tags.crossing === 'no') return;
  const plain = ['unmarked', 'informal'].includes(word(tags.crossing)) || word(tags['crossing:markings']) === 'no';
  return defined({
    width: way ? measure(tags, ['width'], 0.4, 20) : undefined,
    cycle: way && tags.cycleway === 'crossing' ? true : undefined,
    marked: plain ? false : undefined,
  });
}

const CALMING = new Map(Object.entries({ hump: 'hump', bump: 'hump', table: 'table', cushion: 'cushion', rumble_strip: 'rumble' }));

export function mapCalming(tags) {
  const kind = CALMING.get(word(tags.traffic_calming));
  return kind && { kind };
}

/** Whether the wire hangs above these tracks unless the map says otherwise. */
const TRACKS = new Map(Object.entries({ tram: true, light_rail: true, rail: false, subway: false, narrow_gauge: false, funicular: false, preserved: false }));

export function mapTrack(tags) {
  if (!TRACKS.has(tags.railway)) return;
  const gauge = number(tags.gauge) / 1000, power = word(tags.electrified);
  return defined({
    gauge: gauge >= 0.3 && gauge <= 3 ? round(gauge, 3) : undefined,
    wire: power && power !== 'yes' ? power === 'contact_line' : TRACKS.get(tags.railway) || power === 'yes',
  });
}
