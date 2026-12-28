const yes = value => ['yes', 'true', '1'].includes(value);
const reverse = value => value === '-1' || value === 'reverse';
const sides = ['left', 'right'];
const sideTag = (tags, side, suffix = '') =>
  tags['cycleway:' + side + suffix] ?? tags['cycleway:both' + suffix] ?? tags['cycleway' + suffix];

const fields = new Set([
  'highway', 'name', 'junction', 'layer', 'covered', 'bridge', 'tunnel', 'location', 'access', 'access:conditional',
  'bicycle', 'foot', 'segregated', 'surface', 'width', 'width:carriageway', 'est_width', 'lanes:both_ways',
  'lane_markings', 'centre_line', 'source:maxspeed', 'maxspeed:type', 'maxspeed:conditional', 'traffic_sign:direction', 'direction',
]);

export function roadTags(tags) {
  return Object.fromEntries(Object.entries(tags).filter(([key, value]) => typeof value === 'string' && (
    fields.has(key) || /^oneway(?::|$)/.test(key) ||
    /^cycleway(?::(?:both|left|right))?(?::(?:width|oneway|foot|segregated))?$/.test(key) ||
    /^(?:vehicle|motor_vehicle|motorcar|bus|psv):(?:forward|backward)$/.test(key) ||
    /^(?:lanes|turn:lanes|bus:lanes|maxspeed|traffic_sign)(?::forward|:backward)?$/.test(key)
  )));
}

export function flow(tags) {
  if (reverse(tags.oneway)) return -1;
  if (yes(tags.oneway)) return 1;
  return !tags.oneway && (tags.junction === 'roundabout' || tags.highway === 'motorway') ? 1 : 0;
}

export function crossingUse(tags) {
  const signed = /^(?:PL:)?D-?6([ab])$/i.exec(tags.traffic_sign ?? '')?.[1].toLowerCase();
  const bike = tags.cycleway === 'crossing' || tags.bicycle === 'designated';
  const foot = tags.footway === 'crossing' || tags.foot === 'designated';
  if (signed === 'b' || (bike && foot)) return { cycle: true, combined: true };
  if (signed === 'a' || bike) return { cycle: true };
}

export function cycleUse(tags) {
  if (tags.foot !== 'designated') return 'cycle';
  return tags.segregated === 'yes' ? 'split' : 'shared';
}

function symbols(paint, { rules, streets }, offset, width, one, use = 'cycle', walk) {
  const bike = streets.markings.glyphs[rules.bicycle], person = streets.markings.glyphs[rules.pedestrians];
  const shared = use === 'shared';
  const scale = width >= (one || shared ? 1 : 2) * bike.width ? 1 : rules.cycleMini;
  if (width < bike.width * scale || (shared && width < person.width)) return;
  for (const direction of one ? [one] : [1, -1]) {
    const shift = one || shared ? 0 : direction * Math.min(width / 4, (width - bike.width * scale) / 2);
    const phase = 5 + (direction > 0 ? 0 : shared ? rules.cyclePitch / 2 : rules.cycleStagger);
    const entry = { direction, repeat: rules.cyclePitch, kind: 'cycle', derived: true };
    if (shared || walk !== undefined) entry.group = paint.symbols.length;
    paint.symbols.push({ ...entry, code: rules.bicycle, offset: offset + shift, phase, scale });
    if (entry.group !== undefined) {
      const gap = shared ? direction * ((person.length + bike.length * scale) / 2 + rules.symbolGap) : 0;
      paint.symbols.push({ ...entry, code: rules.pedestrians, offset: walk ?? offset, phase: phase + gap });
    }
  }
}

function pathPaint(path, tags, profile) {
  if (path.kind !== 'cycleway') return path;
  const { rules, streets } = profile;
  const paint = { station: tags.station ?? 0, lines: [], symbols: [] };
  const use = cycleUse(tags), one = flow({ oneway: tags['oneway:bicycle'] ?? tags.oneway });
  const unpaved = /^(unpaved|gravel|fine_gravel|compacted|ground|dirt|earth|sand|grass|mud)$/.test(tags.surface);
  const marked = !unpaved && tags.bicycle !== 'no' && tags.lane_markings !== 'no';
  const width = !tags.highway || tags.width || tags.est_width ? path.width : use === 'split' ? rules.segregated
    : use === 'shared' ? rules.shared : one ? rules.trackOneWay : rules.trackTwoWay;
  const material = unpaved ? streets.sidewalk : tags.surface === 'asphalt' || use === 'shared' ? streets.road : streets.cycleway;
  const riding = use === 'split' ? width * rules.cycleShare : width, walking = width - riding;
  if (walking) {
    paint.bands = [{ offset: -riding / 2, width: walking, material: streets.sidewalk }];
    if (marked) paint.lines.push({ code: rules.cycleDivider, offset: walking - width / 2, derived: true });
  }
  if (marked) symbols(paint, profile, walking / 2, riding, one, use, walking ? -riding / 2 : undefined);
  return { ...path, width, material, paint };
}

function cycleLanes(road, tags, profile) {
  const { streets, rules } = profile;
  const { paint } = road;
  const marked = tags.lane_markings !== 'no' && tags.bicycle !== 'no';
  const bikes = { ...road.bikes };
  const tracks = [];
  for (const side of sides) {
    const sign = side === 'right' ? 1 : -1;
    const mode = sideTag(tags, side);
    const opposite = mode === 'opposite_lane' || mode === 'opposite_track';
    const sided = tags['cycleway:' + side] || tags['cycleway:both'];
    if (!sided && opposite && !paint.flow) continue;
    if (!sided && paint.flow && sign !== (opposite ? -paint.flow : paint.flow)) continue;
    const lane = mode === 'lane' || mode === 'opposite_lane';
    if (!lane && !bikes[side] && mode !== 'track' && mode !== 'opposite_track') continue;
    const tagged = sideTag(tags, side, ':oneway');
    const one = tagged === 'no' ? 0 : reverse(tagged) ? -1 : yes(tagged) ? 1 : sign;
    const raw = sideTag(tags, side, ':width')?.replace(',', '.');
    const w = /^\d+(?:\.\d+)?\s*m?$/.test(raw) ? Number.parseFloat(raw) : undefined;
    const width = w >= 0.5 && w <= 4 ? w : undefined;
    if (lane || bikes[side]) {
      bikes[side] = width ?? bikes[side] ?? rules.bikeLane;
      (paint.bikeFlow ??= {})[side] = one;
    } else {
      const shared = sideTag(tags, side, ':foot') === 'designated' && sideTag(tags, side, ':segregated') !== 'yes';
      const fallback = shared ? rules.shared : one ? rules.trackOneWay : rules.trackTwoWay;
      tracks.push({ side, sign, one, shared, width: width ?? fallback });
    }
  }
  const total = (bikes.left ?? 0) + (bikes.right ?? 0);
  if (total) {
    const motor = (road.lanes?.forward ?? 0) + (road.lanes?.backward ?? 0);
    if (!tags.width && !tags['width:carriageway'] && !tags.est_width)
      road.width = Math.max(road.width, total + Math.max(1, motor) * rules.minMotorLane);
    if (total < road.width) {
      road.bikes = bikes;
      for (const side of sides) if (marked && bikes[side]) {
        const sign = side === 'right' ? 1 : -1;
        const edge = sign * road.width / 2;
        paint.lines.push({ code: rules.cycleDivider, offset: edge - sign * bikes[side], derived: true });
        symbols(paint, profile, edge - sign * bikes[side] / 2, bikes[side], paint.bikeFlow?.[side] ?? sign);
      }
    }
  }
  for (const { side, sign, width, one, shared } of tracks) {
    const offset = sign * (road.width / 2 + streets.kerbWidth + width / 2);
    const walk = road.walks?.[side] ?? 0;
    road.walks = { ...road.walks, [side]: shared ? Math.max(walk, width) : walk + width };
    (paint.bands ??= []).push({ offset, width, material: shared ? streets.sidewalk : streets.cycleway });
    if (marked) symbols(paint, profile, offset, width, one, shared ? 'shared' : 'cycle');
  }
}

function lanePaint(road, tags, { rules, streets }) {
  const { paint, width, bikes, lanes, turns } = road;
  if (!lanes || tags.lane_markings === 'no' || Number(tags['lanes:both_ways']) > 0) return;
  if (tags.highway && !tags.lanes && !tags['lanes:forward'] && !tags['lanes:backward'] && !tags.centre_line &&
      (rules.plainClasses.includes(tags.highway) || width < rules.minUncounted)) return;
  const { forward = 0, backward = 0 } = lanes;
  const count = forward + backward;
  const left = -width / 2 + (bikes?.left ?? 0), right = width / 2 - (bikes?.right ?? 0);
  const lane = (right - left) / count;
  if (!count || lane < rules.minMotorLane) return;
  const fast = rules.fastClasses.includes(tags.highway) || Number(tags.maxspeed) > rules.fastAbove;
  const regime = fast ? rules.long : rules.short;
  const divider = left + backward * lane;
  if (forward && backward) paint.divider = divider;
  for (let i = 1; i < count; i++) {
    const centre = i === backward;
    if (centre && (tags.centre_line === 'no' || right - left < rules.minTwoWay)) continue;
    const tagged = centre && tags.centre_line;
    const code = tagged && (Object.hasOwn(streets.markings.lines, tagged) ? tagged :
      Object.hasOwn(rules.aliases, tagged) && rules.aliases[tagged]);
    const mapped = !!code && Object.hasOwn(streets.markings.lines, code);
    if (tagged && !mapped && tagged !== 'yes') continue;
    paint.lines.push({ code: mapped ? code : centre && count > 2 ? rules.divider : regime.line,
      offset: left + i * lane, derived: !mapped });
  }
  for (const [dir, n, suffix] of [[1, forward, 'forward'], [-1, backward, 'backward']]) {
    const list = key => (tags[key + ':' + suffix] ?? (dir === paint.flow ? tags[key] : undefined))?.split('|');
    const arrows = list('turn:lanes'), bus = list('bus:lanes');
    for (let i = 0; i < n; i++) {
      const offset = divider + dir * (i + 0.5) * lane;
      const turn = arrows?.length === n ? arrows[i].split(';').map(s => s.trim()).sort().join(';')
        : turns?.[suffix]?.[i]?.replace('straight', 'through').split('-').sort().join(';');
      if (turn && Object.hasOwn(rules.arrows, turn)) {
        const short = rules.arrows[turn];
        const code = Object.hasOwn(streets.markings.glyphs, short + regime.suffix) ? short + regime.suffix : short;
        paint.symbols.push({ code, offset, direction: dir, kind: 'turn', derived: true,
          repeat: regime.arrowPitch, approach: rules.arrowRows });
      }
      if (bus?.length === n && bus[i] === 'designated') paint.symbols.push({
        code: rules.bus, offset, direction: dir, kind: 'legend', derived: true,
        stretch: regime.busLength / streets.markings.glyphs[rules.bus].length, repeat: rules.busPitch, ends: rules.busEnds,
      });
    }
  }
}

function streetPaint(source, tags, profile) {
  if (source.paved === false) return source;
  const { stop, yield: giveWay, ...road } = source;
  const paint = road.paint = { station: tags.station ?? 0, lines: [], symbols: [], rows: [] };
  const counts = !tags.highway && !tags.oneway && road.lanes;
  const one = flow(tags) || (counts?.backward === 0 && counts.forward ? 1 :
    counts?.forward === 0 && counts.backward ? -1 : 0);
  if (one) paint.flow = one;
  cycleLanes(road, tags, profile);
  lanePaint(road, tags, profile);
  for (const [end, direction, at] of [['start', -1, road.line[0]], ['end', 1, road.line.at(-1)]]) {
    const control = stop?.[end] ? 'stop' : giveWay?.[end] ? 'give_way' : undefined;
    if (control) paint.rows.push({ code: profile.rules.controls[control], at, direction, derived: true });
  }
  return road;
}

export function paintRoads(city, { ways = {} }, profile) {
  return {
    ...city,
    streets: (city.streets ?? []).map(road => streetPaint(road, ways[road.key] ?? {}, profile)),
    paths: (city.paths ?? []).map(path => pathPaint(path, ways[path.key] ?? {}, profile)),
    crossings: (city.crossings ?? []).map(c => c.cycle && !c.width ? { ...c, width: profile.rules.twoWayCrossing } : c),
  };
}
