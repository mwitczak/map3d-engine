import { cycleUse, flow, paintRoads } from './markings.js';

const add = ([x, y], [u, v], t) => [x + t * u, y + t * v];
const scale = ([x, y], d) => [x * d, y * d];
const dot = ([x, y], [u, v]) => x * u + y * v;
const cross = ([x, y], [u, v]) => x * v - y * u;
const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const ordinary = ({ tags }) => tags.highway && !/^(?:motorway|trunk|service|track|living_street|pedestrian)|_link$/.test(tags.highway);
const speed = (tags, d) => !tags['maxspeed:conditional'] &&
  (tags[d > 0 ? 'maxspeed:forward' : 'maxspeed:backward'] ?? tags.maxspeed)?.match(/^([1-9]\d{0,2})(?:\s*km\/h)?$/)?.[1];
const ground = tags => Number(tags.layer ?? 0) === 0 && tags.location !== 'underground' &&
  ![tags.tunnel, tags.bridge, tags.covered].some(value => value && value !== 'no');

function entry(tags, code, art) {
  if (!tags.oneway || tags.junction || (tags.access && tags.access !== 'yes') || tags['access:conditional'] ||
      Object.keys(tags).some(k => /^(?:vehicle|motor_vehicle|motorcar|bus|psv):/.test(k)) ||
      Object.keys(tags).some(k => k.startsWith('oneway:') && k !== 'oneway:bicycle') ||
      (tags['oneway:bicycle'] && !['yes', 'no'].includes(tags['oneway:bicycle']))) return;
  const opposite = ['cycleway', 'cycleway:left', 'cycleway:right'].some(k => tags[k]?.startsWith('opposite'));
  if (opposite && tags['oneway:bicycle'] === 'yes') return;
  const bikes = tags['oneway:bicycle'] === 'no' || opposite;
  if (bikes && tags.bicycle === 'no') return;
  return bikes ? [code, art.codes.except] : [code];
}

function facesFor(value, { panels, codes }) {
  if (['stop', 'give_way', 'bus_stop'].includes(value)) return [codes[value]];
  const faces = [];
  for (const token of value.split(/[;,]/)) {
    const m = /^(?:PL:)?([ABCDT])-?(\d{1,2})([ab]?)(?:\[(\d{1,3})(?:\s*(km\/h|m))?\])?$/i.exec(token.trim());
    if (!m || faces.length > 1) return;
    const code = m[1].toUpperCase() + '-' + m[2] + m[3].toLowerCase();
    if (code === 'T-22' && !m[4] && [codes.oneWay, codes.noEntry].includes(faces[0])) {
      faces.push(codes.except);
      continue;
    }
    const panel = panels[code];
    if (!panel || (m[4] ? !panel.variants?.includes(m[4]) : panel.variants)) return;
    if (m[5] && (m[5].toLowerCase() === 'm') !== (code === codes.distance)) return;
    faces.push(m[4] ? code + '-' + m[4] : code);
  }
  const [a, b] = faces;
  if (!b) return a.startsWith('T-') ? undefined : faces;
  if (faces.includes(codes.give_way) && faces.includes(codes.circle)) return [codes.give_way, codes.circle];
  if (b === codes.except || (b === codes.children && [codes.walk, codes.combined].includes(a)) ||
      (a === codes.give_way && b.startsWith(codes.distance + '-'))) return faces;
}

function segments({ SpatialIndex, bounds }, city, ways) {
  const edges = new SpatialIndex(), nodes = new Map(), paths = new Map();
  const pathWays = new Set(city.paths);
  for (const road of [...city.streets, ...city.paths]) {
    const tags = ways[road.key] ?? {};
    if (!ground(tags) || road.paved === false) continue;
    const path = pathWays.has(road);
    const one = path ? flow({ oneway: tags['oneway:bicycle'] ?? tags.oneway }) : road.paint.flow ?? 0;
    for (let i = 1; i < road.line.length; i++) {
      const a = road.line[i - 1], b = road.line[i], length = distance(a, b);
      if (length < 0.01) continue;
      const v = scale(add(b, a, -1), 1 / length);
      const edge = { a, b, length, v, road, tags, one, path };
      const [x, y, u, w] = bounds([a, b]), pad = road.width / 2 + 6;
      edges.add(edge, [x - pad, y - pad, u + pad, w + pad]);
      for (const d of [1, -1]) {
        if (path && i !== (d > 0 ? 1 : road.line.length - 1)) continue;
        const map = path ? paths : nodes;
        const at = d > 0 ? a : b, key = at.join(',');
        if (!map.has(key)) map.set(key, []);
        map.get(key).push({ ...edge, a: at, b: d > 0 ? b : a, v: scale(v, d), out: one * d, d });
      }
    }
  }
  return { edges, nodes, paths };
}

function mapped(at, value, direction, edges, profile) {
  const { signs: art, rules } = profile;
  const { codes } = art;
  const faces = facesFor(value, art);
  if (!faces) return;
  const code = faces[0], path = [codes.bicycles, codes.pedestrians].includes(code);
  const against = code === codes.noEntry;
  const candidates = [];
  for (const edge of edges.near(...at)) {
    const { a, v, road, tags, one } = edge;
    if (path !== edge.path || (code === codes.bicycles && (road.kind !== 'cycleway' || tags.bicycle === 'no')) ||
        (code === codes.pedestrians && tags.foot === 'no')) continue;
    const delta = add(at, a, -1), t = dot(v, delta), offset = cross(delta, v), side = Math.abs(offset);
    if (t < -0.05 || t > edge.length + 0.05 || side > road.width / 2 + (code === codes.bus_stop ? 6 : 3)) continue;
    let d;
    if (direction === 'forward' || direction === 'backward') d = direction === 'forward' ? 1 : -1;
    else if (direction !== undefined) {
      if (!/^\d{1,3}(\.\d+)?$/.test(direction) || Number(direction) > 360) continue;
      const bearing = Number(direction) * Math.PI / 180;
      const along = dot(v, [-Math.sin(bearing), -Math.cos(bearing)]);
      if (Math.abs(along) < 0.82) continue;
      d = Math.sign(along);
    } else d = side > 0.45 ? Math.sign(offset) : against ? -one : one;
    if (!d || (one && one !== (against ? -d : d))) continue;
    const left = offset * d < -0.45;
    if (left && !(one && [codes.walk, codes.cycle, codes.combined].includes(code))) continue;
    let stack = faces;
    if (against || code === codes.oneWay) {
      const required = one && entry(tags, code, art);
      if (!required || (faces[1] && (tags['oneway:bicycle'] === 'yes' || tags.bicycle === 'no'))) continue;
      if (required.length > stack.length) stack = required;
    }
    if (code.startsWith(codes.limit + '-')) {
      const limit = speed(tags, d);
      if (tags['maxspeed:conditional'] || (limit && code !== codes.limit + '-' + limit)) continue;
    }
    candidates.push({ edge, at: add(a, v, t), travel: scale(v, d), left, offset: side, d,
      faces: stack, rank: 0, derived: value === 'bus_stop' });
  }
  candidates.sort((a, b) => a.offset - b.offset);
  const best = candidates[0];
  if (!best || candidates.some(c => c.offset < best.offset + 0.3 && dot(c.travel, best.travel) < 0.92)) return;
  const row = rules.controls[code], rows = best.edge.road.paint?.rows;
  if (row && !faces[1]?.startsWith(codes.distance + '-') && rows) {
    const item = { at: best.at, direction: best.d, code: row, derived: true };
    const nearby = rows.findIndex(r => r.direction === best.d && distance(r.at, best.at) < 6);
    if (nearby !== -1) rows[nearby] = item;
    else if (rows.length < 64) rows.push(item);
  }
  return best;
}

function crossings(accepted, edges, art, toSegment, sites) {
  const { codes, mounting } = art, used = new Set();
  for (const c of accepted) {
    if (used.has(c)) continue;
    const edge = edges.near(...c.at, c.halfLength).find(e => !e.path && e.road.key === c.key &&
      Math.abs(dot(c.axis, e.v)) > 0.94 && toSegment(...c.at, e.a, e.b) < c.halfLength + 0.1);
    if (!edge) continue;
    used.add(c);
    const other = accepted.find(p => {
      if (used.has(p) || p.bikes === c.bikes || p.pedestrians === c.pedestrians ||
          p.halfWidth !== c.halfWidth || Math.abs(dot(c.axis, p.axis)) < 0.98) return false;
      const delta = add(p.at, c.at, -1);
      return Math.abs(cross(c.axis, delta)) < 0.4 && Math.abs(dot(c.axis, delta)) < c.halfLength + p.halfLength + 1;
    });
    if (other) used.add(other);
    const code = other || (c.bikes && c.pedestrians) ? codes.combined : c.bikes ? codes.cycle : codes.walk;
    for (const d of [1, -1]) {
      const travel = scale(c.axis, d);
      if (edge.one * dot(travel, edge.v) < 0) continue;
      for (const side of edge.one ? [1, -1] : [1]) {
        const near = p => dot(add(p.at, c.at, -1), travel) + side * p.halfWidth * p.skew - p.halfLength;
        const t = Math.min(near(c), other ? near(other) : Infinity) - mounting.crossing;
        sites.push({ at: add(c.at, travel, t), edge, travel, left: side < 0, faces: [code], rank: 2, derived: true });
      }
    }
  }
}

function along(nodes, edge, metres, d, faces, rank, name) {
  for (let i = 0; i < 20; i++) {
    if (metres <= edge.length) return {
      edge, at: add(edge.a, edge.v, metres), travel: scale(edge.v, d), faces, rank, name, derived: true,
    };
    const next = nodes.get(edge.b.join(','));
    if (next?.length !== 2) return;
    const other = next.find(e => dot(edge.v, e.v) > 0.8);
    if (!other || edge.tags.name !== other.tags.name || edge.out !== other.out || other.tags.junction) return;
    metres -= edge.length;
    edge = other;
  }
}

function junctions(nodes, mapped, art, sites) {
  const { codes, mounting, panels, alphabet } = art;
  for (const arms of nodes.values()) {
    if (arms.length < 2 || arms.some(e => e.tags.junction === 'circular')) continue;
    const ring = arms.filter(e => e.tags.junction === 'roundabout');
    const branches = arms.filter(e => e.tags.junction !== 'roundabout');
    const names = [];
    for (const arm of branches) {
      const { a, tags, v, out } = arm;
      const place = (...args) => {
        const site = along(nodes, arm, ...args);
        if (site) (site.name ? names : sites).push(site);
      };
      if (ring.length) {
        if (ring.length !== 2 || ring[0].out * ring[1].out !== -1 || out > 0 ||
            branches.some(e => dot(v, e.v) < -0.8) ||
            mapped.near(...a, 25).some(s => distance(s.at, a) < 25 && /B-?20\b|^stop$|D-?1\b/i.test(s.value))) continue;
        const half = Math.max(...ring.map(e => e.road.width / 2));
        const crossing = sites.some(s => s.rank === 2 && distance(s.at, a) < half + 14 && dot(v, s.travel) < -0.8);
        place(Math.min(24, half + mounting.approach + (crossing ? 9 : 0)), -1, [codes.give_way, codes.circle], 1);
        continue;
      }
      if (arms.length === 2 && out >= 0 && tags.name &&
          (tags['source:maxspeed'] === 'sign' || tags['maxspeed:type'] === 'sign')) {
        const before = arms.find(e => e !== arm), limit = speed(tags, arm.d), old = speed(before.tags, -before.d);
        if (old && limit !== old && panels[codes.limit].variants.includes(limit) && before.out <= 0 &&
            before.tags.name === tags.name && dot(v, before.v) < -0.94) place(0, 1, [codes.limit + '-' + limit], 3);
      }
      if (arms.length < 3 || !ordinary(arm) || tags.junction) continue;
      const across = arms.filter(e => ordinary(e) && Math.abs(cross(v, e.v)) > 0.6);
      if (!across.length) continue;
      const width = Math.max(...across.map(e => e.road.width / (2 * Math.abs(cross(v, e.v)))));
      if (width > 10) continue;
      if (out && !arms.some(e => e !== arm && (dot(v, e.v) < -0.78 || (tags.name && e.tags.name === tags.name && e.out)))) {
        const faces = entry(tags, out > 0 ? codes.oneWay : codes.noEntry, art);
        if (faces) place(width + mounting.entry, 1, faces, 4);
      }
      if (out > 0 || !tags.name) continue;
      const right = across.filter(e => cross(v, e.v) > 0.85 && e.tags.name && e.tags.name !== tags.name);
      if (right.length !== 1) continue;
      const name = right[0].tags.name.trim().normalize('NFC');
      if (name.length >= 3 && name.length <= 26 && !/^(?:rondo|alej[ae]|plac|most|osiedle|droga|skwer|trasa)\b/i.test(name) &&
          [...name].every(c => Object.hasOwn(alphabet, c))) place(width + mounting.setback, -1, ['street'], 6, name);
    }
    const group = s => art.groups[s.edge.tags.highway] ?? 3;
    if (names.length) sites.push(names.sort((a, b) => group(a) - group(b))[0]);
  }
}

function entrances(paths, edges, city, art, toSegment, sites) {
  const ends = new Set(city.crossings.flatMap(c => c.line ? [c.line[0].join(','), c.line.at(-1).join(',')] : [c.at.join(',')]));
  for (const [key, arms] of paths) {
    if (ends.has(key)) continue;
    for (const edge of arms) {
      const { road, tags, out, a, v, length, d } = edge;
      if (road.kind !== 'cycleway' || tags.bicycle !== 'designated' || out < 0) continue;
      const use = cycleUse(tags);
      const others = arms.filter(e => e !== edge);
      if (others.some(e => e.road.kind === 'cycleway' && cycleUse(e.tags) === use)) continue;
      const join = edges.near(...a).find(e => !e.path && ordinary(e) && !e.tags.junction &&
        Math.abs(cross(v, e.v)) > 0.7 && toSegment(...a, e.a, e.b) < 0.1);
      if (!join && !(others.length === 1 && others[0].tags.bicycle === 'designated' &&
          others[0].road.kind === 'cycleway' && dot(v, others[0].v) < -0.8)) continue;
      const step = 1.3 + (join ? join.road.width / (2 * Math.abs(cross(v, join.v))) : 0);
      if (length < step + 0.5) continue;
      const code = use === 'shared' ? 'shared' : use === 'split' ? (d > 0 ? 'bike-right' : 'bike-left') : art.codes.bicycles;
      sites.push({ edge, at: add(a, v, step), travel: v, faces: [code], rank: 5, derived: true });
    }
  }
}

export function signNode(tags) {
  return tags && ground(tags) && (tags.traffic_sign || tags['traffic_sign:forward'] ||
    tags['traffic_sign:backward'] || ['stop', 'give_way', 'bus_stop'].includes(tags.highway));
}

export function roadPlan(kit, source, { ways = {}, signs = [] }, profile) {
  const network = paintRoads(source, { ways }, profile);
  const { edges, nodes, paths } = segments(kit, network, ways);
  const records = new kit.SpatialIndex(), surveyed = [], accepted = new Map();
  for (const { at, tags } of signs) {
    if (!signNode(tags)) continue;
    const record = (value, direction) => {
      records.add({ at, value }, [...at, ...at]);
      const site = mapped(at, value, direction, edges, profile);
      if (site) surveyed.push(site);
    };
    if (tags['traffic_sign:forward'] || tags['traffic_sign:backward']) {
      for (const d of ['forward', 'backward']) if (tags['traffic_sign:' + d]) record(tags['traffic_sign:' + d], d);
    } else record(tags.traffic_sign ?? tags.highway, tags['traffic_sign:direction'] ?? tags.direction);
  }
  return {
    network,
    onCrossing(c) {
      if (!c.derived) accepted.set(c.key + '/' + c.at.join(','), c);
    },
    sites() {
      const sites = [];
      crossings([...accepted.values()], edges, profile.signs, kit.toSegment, sites);
      junctions(nodes, records, profile.signs, sites);
      entrances(paths, edges, network, profile.signs, kit.toSegment, sites);
      return surveyed.concat(sites.filter(site => {
        if (site.name) return true;
        if (site.edge.tags.traffic_sign === 'no') return false;
        return !records.near(...site.at, 10).some(({ at, value }) =>
          distance(at, site.at) < 10 && (value === 'no' ||
            (site.rank === 4 && /(?:B-?2|D-?3)\b/i.test(value)) ||
            (site.rank === 3 && /B-?33\b/i.test(value))));
      }));
    },
  };
}
