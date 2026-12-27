import { mapBuilding, mapBuildingEvidence } from './buildings.js';
import { partCoverage, sortComponents } from './components.js';
import { areaKind, mapBarrier, mapTree, mapWaterway } from './land.js';
import { boxOf, cleanRing, doubleArea, inside, innerPlace, joinRings, placeName, polygonsOf, shrink } from './rings.js';
import { isRoundabout, mapCalming, mapCrossing, mapPath, mapStreet, mapTrack } from './roads.js';
import { round, structureOf } from './values.js';

/** Places of a line that lie closer together are one place, unless another line meets it there. */
const STEP = 0.25;
/** Parts replace the outline of a building when they cover at least this share of it. */
const COVERED = 0.6;

const numbered = (key, i) => (i ? `${key}_${i}` : key);
const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0;

/** Elements by type and number, with geometry in metres. */
class Source {
  #projection;
  #items = { node: new Map(), way: new Map(), relation: new Map() };
  #lines = new Map();

  constructor(data, projection) {
    this.#projection = projection;
    const elements = Array.isArray(data) ? data : data?.elements;
    if (!Array.isArray(elements)) throw new TypeError('OSM: elements must be a list');
    for (const element of elements) this.#items[element.type]?.set(element.id, element);
  }

  *tagged(type) {
    for (const element of this.#items[type].values()) if (element.tags) yield element;
  }

  place(point) {
    if (!Number.isFinite(point?.lat) || !Number.isFinite(point.lon)) return;
    return this.#projection.toMeters(point).map(v => round(v));
  }

  /** The places of a way, with nothing where the extract has a gap. */
  line(way) {
    let line = this.#lines.get(way);
    if (!line) {
      const points = way.geometry ?? way.nodes?.map(id => this.#items.node.get(id)) ?? [];
      this.#lines.set(way, (line = points.map(p => this.place(p))));
    }
    return line;
  }

  #whole(way) {
    const line = way ? this.line(way) : [];
    return line.length > 1 && line.every(Boolean) ? [line] : [];
  }

  /** The areas of a closed way, a relation or an element that already has `polygons`. */
  polygons(element) {
    const { polygons, members = [], type } = element;
    if (polygons) {
      return polygons.flatMap(rings => {
        const [outer, ...holes] = rings.map(ring => {
          const places = ring.map(p => this.place(p));
          return places.every(Boolean) ? cleanRing(places) : undefined;
        });
        return outer ? [{ outer, holes: holes.filter(Boolean) }] : [];
      });
    }
    if (type === 'way') return polygonsOf(joinRings(this.#whole(element)), []);
    const lines = inner => members
      .filter(m => m.type === 'way' && (m.role === 'inner') === inner)
      .flatMap(m => this.#whole(m.geometry ? m : this.#items.way.get(m.ref)));
    return polygonsOf(joinRings(lines(false)), joinRings(lines(true)));
  }
}

/** The unbroken lines of a way. A new one starts after a gap and before a piece that is already there. */
function runs(line, keep) {
  const result = [], seen = new Set();
  let run = [];
  const close = () => {
    if (run.length > 1) result.push(run);
    run = [];
  };
  line.forEach((place, i) => {
    if (!place) return close();
    const last = run.at(-1);
    if (last) {
      const gap = Math.hypot(place[0] - last[0], place[1] - last[1]);
      if (!gap || (gap < STEP && i < line.length - 1 && !keep(place))) return;
      const piece = [placeName(last), placeName(place)].sort().join(' ');
      if (seen.has(piece)) close();
      seen.add(piece);
    }
    run.push(place);
  });
  close();
  return result;
}

/** Bridges or tunnels: ways of one layer that share a place belong together. */
function structures(ways, outside) {
  const groups = [];
  for (const way of ways) {
    const names = new Set(way.value.line.map(placeName));
    const near = groups.filter(g => g.layer === way.layer && [...names].some(name => g.names.has(name)));
    const group = near[0] ?? { layer: way.layer, names: new Set(), ways: [] };
    if (!near.length) groups.push(group);
    for (const other of near.slice(1)) {
      group.ways.push(...other.ways);
      for (const name of other.names) group.names.add(name);
      groups.splice(groups.indexOf(other), 1);
    }
    group.ways.push(way);
    for (const name of names) group.names.add(name);
  }
  return groups.map(({ layer, names, ways: own }) => {
    const city = { streets: [], paths: [], crossings: [], calming: [], tracks: [] };
    for (const { list, value } of own) city[list].push(value);
    return { names, result: { key: own[0].value.key, layer, city, joints: [...names].filter(name => outside(name, own)) } };
  });
}

/** Central islands inside closed roundabouts, which can consist of several ways. */
function islands(ways) {
  const lines = ways.map(w => w.value.line);
  return joinRings(lines).flatMap(ring => {
    const names = new Set(ring.map(placeName));
    const own = ways.filter(w => w.value.line.every(p => names.has(placeName(p))));
    const island = shrink(ring, Math.max(...own.map(w => w.value.width)) / 2);
    return island ? [{ key: own[0].value.key, island: island.map(p => p.map(v => round(v))) }] : [];
  });
}

/** Mouths where a street leaves a tunnel, with the way out as a unit vector. */
function portals(tunnels, open) {
  return tunnels.filter(w => w.list === 'streets').flatMap(({ value: { key, line, width } }) =>
    [[line[0], line[1]], [line.at(-1), line.at(-2)]].flatMap(([at, next], i) => {
      if (!open.has(placeName(at))) return [];
      const dx = at[0] - next[0], dy = at[1] - next[1], length = Math.hypot(dx, dy);
      return [{ key: `${key}_${i}`, at, direction: [round(dx / length, 4), round(dy / length, 4)], width }];
    })
  );
}

/** Evenly spaced places along a line, with one at each end. */
function along(line, spacing) {
  const lengths = line.slice(1).map((p, i) => Math.hypot(p[0] - line[i][0], p[1] - line[i][1]));
  const total = lengths.reduce((a, b) => a + b, 0), count = Math.max(1, Math.round(total / spacing));
  const places = [];
  let i = 0, before = 0;
  for (let k = 0; k <= count; k++) {
    const want = (total * k) / count;
    while (i < lengths.length - 1 && before + lengths[i] < want) before += lengths[i++];
    const t = Math.min(1, (want - before) / lengths[i]), [x, y] = line[i], [u, v] = line[i + 1];
    places.push([round(x + (u - x) * t), round(y + (v - y) * t)]);
  }
  return places;
}

/** What a part takes from its building where it does not say otherwise. */
function partTags(tags, whole) {
  const result = { ...tags };
  for (const name of ['building', 'building:material', 'building:facade:material', 'building:colour', 'roof:material', 'roof:colour'])
    result[name] ??= whole[name];
  if (['height', 'building:levels', 'building:height', 'est_height'].every(name => tags[name] === undefined))
    for (const name of ['height', 'building:levels']) result[name] = whole[name];
  return result;
}

function buildingsOf(source, visible, ground, evidence) {
  const wholes = [], parts = [];
  const threshold = evidence?.partCoverage ?? COVERED;
  if (!Number.isFinite(threshold) || threshold <= 0 || threshold > 1)
    throw new RangeError('OSM: partCoverage must be a fraction in (0, 1]');
  // A way can repeat the building of the relation around it.
  const repeated = new Set();
  for (const type of ['relation', 'way']) {
    for (const element of source.tagged(type)) {
      const { tags, id } = element;
      const list = tags['building:part'] && tags['building:part'] !== 'no' ? parts : wholes;
      if (repeated.has(id) && type === 'way' && list === wholes) continue;
      if (!mapBuilding(tags)) continue;
      const polygons = source.polygons(evidence && element.wholePolygons ? { ...element, polygons: element.wholePolygons } : element);
      if (evidence) {
        if (element.clipped && !element.wholePolygons) throw new RangeError('Missing whole building ' + type + '/' + id);
        sortComponents(polygons);
      }
      polygons.forEach((polygon, i) => {
        const sourceKey = type + '/' + id;
        const identity = polygons.length > 1 ? sourceKey + '/component/' + i : sourceKey;
        const shape = { ...polygon, tags, sourceKey, identity, key: numbered(type[0] + id, i), box: boxOf(polygon.outer), parts: [] };
        shape.size = Math.abs(doubleArea(polygon.outer));
        if (!evidence && !visible(shape.box)) return;
        list.push(shape);
        if (type === 'relation' && list === wholes)
          for (const m of element.members ?? []) if (m.type === 'way' && m.role !== 'inner') repeated.add(m.ref);
      });
    }
  }
  const alone = [];
  if (evidence) {
    wholes.sort((a, b) => compare(a.identity, b.identity));
    parts.sort((a, b) => compare(a.identity, b.identity));
  }
  for (const part of parts) {
    const [x, y] = innerPlace(part.outer);
    let home;
    for (const whole of wholes) {
      const [west, south, east, north] = whole.box;
      if (x < west || x > east || y < south || y > north || (home && home.size <= whole.size)) continue;
      if (inside(whole.outer, x, y) && !(evidence && whole.holes.some(h => inside(h, x, y)))) home = whole;
    }
    if (home) home.parts.push(part);
    else alone.push(part);
  }

  function building(shape, tags, part) {
    const { outer, holes, key, identity, parent, sourceKey } = shape;
    const fields = mapBuilding(tags);
    const heights = ground ? outer.map(([x, y]) => ground(x, y)).filter(Number.isFinite) : [];
    const lift = fields.base ?? 0;
    const place = {};
    if (heights.length || lift) {
      place.base = round((heights.length ? Math.max(...heights) : 0) + lift);
      place.foot = lift ? place.base : round(Math.min(...heights) - 1);
    }
    if (evidence) {
      const facts = mapBuildingEvidence(tags, evidence.register?.[sourceKey] ?? evidence.register?.[parent?.sourceKey]);
      place.evidence = { ...facts, key: identity, sourceKey,
        ...(parent && { parent: parent.identity, part: identity, parentOutline: { outer: parent.outer, holes: parent.holes } }),
        ...(heights.length && { baseCm: Math.round(Math.max(...heights) * 100), footCm: Math.round(Math.min(...heights) * 100) - 100 }),
      };
    }
    return { key, ...(part ? { part } : {}), outer, ...(holes.length ? { holes } : {}), ...fields, ...place };
  }
  return [
    ...wholes.flatMap(whole => {
      if (evidence && ![whole, ...whole.parts].some(p => visible(p.box))) return [];
      const pieces = whole.parts.map(part => ({ ...part, parent: whole, key: whole.key, tags: partTags(part.tags, whole.tags) }));
      const low = pieces.filter(part => !mapBuilding(part.tags).base);
      const replace = evidence ? partCoverage(whole, low) >= threshold :
        low.reduce((sum, part) => sum + part.size, 0) >= COVERED * whole.size;
      const all = replace ? pieces : [whole, ...pieces];
      return all.map((shape, i) => building(shape, shape.tags, i));
    }),
    ...alone.filter(part => visible(part.box)).map(part => building(part, part.tags, 0)),
  ];
}

export function osmToCity(data, options = {}) {
  const { projection, bounds, ground, sidewalk, covers = {}, treeSpacing = 8 } = options;
  if (typeof projection?.toMeters !== 'function') throw new TypeError('OSM: projection is missing');
  if (!(treeSpacing > 0)) throw new RangeError('OSM: treeSpacing must be a positive number');
  const source = new Source(data, projection);
  const visible = ([west, south, east, north]) =>
    !bounds || (west <= bounds[1][0] && east >= bounds[0][0] && south <= bounds[1][1] && north >= bounds[0][1]);

  // How many lines meet at each place.
  const uses = new Map();
  for (const way of source.tagged('way')) {
    if (!way.tags.highway && !way.tags.railway) continue;
    for (const name of new Set(source.line(way).filter(Boolean).map(placeName))) uses.set(name, (uses.get(name) ?? 0) + 1);
  }
  const shared = place => uses.get(placeName(place)) > 1;

  const ways = [], crossingLines = [];
  const city = {
    buildings: buildingsOf(source, visible, ground, options.evidence),
    streets: [], paths: [], crossings: [], roundabouts: [], calming: [], tunnels: [], tracks: [], areas: [], waterways: [], barriers: [],
  };
  const trees = [];

  function addLines(way) {
    const { tags } = way, structure = structureOf(tags), onGround = structure.kind === 'ground';
    const found = [];
    const street = mapStreet(tags, { sidewalk }), path = mapPath(tags), track = mapTrack(tags);
    if (street) found.push(['streets', street]);
    if (path) found.push(['paths', path]);
    if (track) found.push(['tracks', track]);
    const crossing = mapCrossing(tags);
    const waterway = onGround && mapWaterway(tags);
    const barrier = onGround && !tags.highway && mapBarrier(tags);
    const row = tags.natural === 'tree_row' && mapTree(tags);
    if (!found.length && !crossing && !waterway && !barrier && !row) return;
    runs(source.line(way), shared).filter(line => visible(boxOf(line))).forEach((line, i) => {
      const key = numbered('w' + way.id, i);
      for (const [list, fields] of found) ways.push({ list, ...structure, tags, value: { key, line, ...fields } });
      if (crossing) crossingLines.push({ line, ...crossing });
      if (waterway) city.waterways.push({ key, line, ...waterway });
      if (barrier) city.barriers.push({ key, line, ...barrier });
      if (row) along(line, treeSpacing).forEach((at, k) => trees.push({ key: `${key}_${k}`, at, ...row }));
    });
  }

  function addAreas(element) {
    const { tags, type, id } = element;
    if (tags.building || structureOf(tags).kind !== 'ground') return;
    const own = areaKind(tags), kind = own && Object.hasOwn(covers, own) ? covers[own] : own;
    // Lines of closed ways are there already.
    const barrier = (type === 'relation' || !(element.geometry || element.nodes)) && mapBarrier(tags);
    if (!kind && !barrier) return;
    source.polygons(element).filter(p => visible(boxOf(p.outer))).forEach(({ outer, holes }, i) => {
      const key = numbered(type[0] + id, i);
      if (kind) city.areas.push({ key, kind, outer, ...(holes.length ? { holes } : {}) });
      if (barrier) city.barriers.push({ key, line: [...outer, outer[0]], ...barrier });
    });
  }

  for (const way of source.tagged('way')) {
    addLines(way);
    addAreas(way);
  }
  for (const relation of source.tagged('relation'))
    if (relation.polygons || ['multipolygon', 'boundary'].includes(relation.tags.type)) addAreas(relation);

  const places = way => way.value.line.map(placeName);
  const above = ways.filter(w => w.kind !== 'tunnel');
  const byName = new Map();
  for (const way of ways) for (const name of new Set(places(way))) byName.set(name, [...(byName.get(name) ?? []), way]);
  const outside = (name, own) => byName.get(name).some(w => !own.includes(w) && w.list !== 'tracks');
  const bridges = structures(ways.filter(w => w.kind === 'bridge'), outside);
  const tunnels = structures(ways.filter(w => w.kind === 'tunnel'), outside);
  const level = ways.filter(w => w.kind === 'ground');
  for (const { list, value } of level) city[list].push(value);
  city.roundabouts = islands(level.filter(w => w.list === 'streets' && isRoundabout(w.tags)));
  city.tunnels = portals(ways.filter(w => w.kind === 'tunnel'), new Set(above.filter(w => w.list === 'streets').flatMap(places)));

  /** The city or the structure whose street passes one of these places. */
  const onStreet = new Set(level.filter(w => w.list === 'streets').flatMap(places));
  function home(line) {
    const names = line.map(placeName);
    if (names.some(name => onStreet.has(name))) return city;
    return [...bridges, ...tunnels].find(s => names.some(name => s.names.has(name)))?.result.city ?? city;
  }
  for (const crossing of crossingLines) home(crossing.line).crossings.push(crossing);

  for (const node of source.tagged('node')) {
    const { tags } = node, at = source.place(node);
    if (!at || !visible([...at, ...at])) continue;
    const key = 'n' + node.id, crossing = mapCrossing(tags), calming = mapCalming(tags);
    if (crossing) home([at]).crossings.push({ at, ...crossing });
    if (calming) home([at]).calming.push({ key, at, ...calming });
    if (tags.natural === 'tree') trees.push({ key, at, ...mapTree(tags) });
  }
  return { city, bridges: bridges.map(s => s.result), tunnels: tunnels.map(s => s.result), trees };
}
