import { anchor, DENSE, height, mergeElements, owns, padded, projectionAt, runsIn } from './tiles.js';
import { surfaces } from './surfaces.js';

async function read(tile) {
  let data;
  try { data = JSON.parse(await tile.blob.text()); }
  catch { throw new Error('Invalid map response. Check the Overpass endpoint.'); }
  if (!Array.isArray(data?.elements)) throw new Error('Invalid map response.');
  if (data.remark) {
    if (/memory/i.test(data.remark)) throw new Error(DENSE);
    throw new Error('Overpass returned an incomplete map. Try Refresh later.');
  }
  if (data.elements.length > 12000) throw new Error(DENSE);
  const polish = data.elements.some(item => item.type === 'area');
  const stamp = Date.parse(data.osm3s?.timestamp_osm_base) || tile.saved;
  return { ...tile, data, stamp, polish };
}

// Guard work that expands before the mesh budgets apply, particularly very
// long relations and runs of trees spaced at intervals along a line.
function visibleFeatures(osm, elements, projection) {
  const features = [];
  let points = 0, rows = 0;
  for (const e of elements.values()) {
    if (osm.structureOf(e.tags ?? {}).kind === 'tunnel') continue;
    points += e.geometry?.length ?? 0;
    for (const member of e.members ?? []) points += member.geometry?.length ?? 0;
    if (points > 220000) throw new Error(DENSE);
    if (e.tags?.natural === 'tree_row') {
      let last;
      for (const p of e.geometry ?? []) {
        const next = p && projection.toMeters(p);
        if (last && next) rows += Math.hypot(next[0] - last[0], next[1] - last[1]);
        if (rows > 160000) throw new Error(DENSE);
        last = next;
      }
    }
    features.push(e);
  }
  return features;
}

function pointsOfInterest(elements, projection, city, kit) {
  const lamps = [], signals = [], villages = [];
  for (const { type, id, lat, lon, tags } of elements) {
    if (type !== 'node' || !Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    const light = { key: 'n' + id, at: projection.toMeters({ lat, lon }) };
    if (tags?.highway === 'street_lamp') lamps.push(light);
    if (tags?.highway === 'traffic_signals') signals.push(light);
    if (tags?.place === 'village' || tags?.place === 'hamlet') villages.push(light.at);
  }
  city.lamps = lamps;
  city.signals = signals;
  // Give the background of mapped village residential areas a grass finish.
  // More specific land cover, including squares and paths, takes priority.
  if (!villages.length) return;
  const homes = new Set(elements.filter(e => e.tags?.landuse === 'residential').map(e => e.type[0] + e.id));
  for (const area of city.areas) {
    if (area.kind !== 'urban' || !homes.has(area.key.split('_')[0])) continue;
    const rings = [area.outer, ...(area.holes ?? [])];
    if (villages.some(([x, y]) => kit.insideArea(rings, x, y))) area.kind = 'homeLawn';
  }
}

// Project and resolve parent/part coverage once for the union. An edge can
// change when the other answer supplies e.g. a long way with no nearby nodes.
function neighbourhood(survey, elements, tile, bounds) {
  const { city, trees, bridges } = survey;
  const halo = padded(tile.bounds);
  const [[west, south], [east, north]] = halo;
  const nearby = points => {
    const [x, y, u, v] = bounds(points);
    return x <= east && u >= west && y <= north && v >= south;
  };
  const buildings = city.buildings.filter(b => nearby(b.evidence.parentOutline?.outer ?? b.outer));
  if (buildings.length > 2000) throw new Error(DENSE);
  const tags = {};
  for (const { evidence: { sourceKey, parent } } of buildings) {
    tags[sourceKey] = elements.get(sourceKey)?.tags;
    if (parent) {
      const key = parent.split('/component/')[0];
      tags[key] = elements.get(key)?.tags;
    }
  }
  const points = list => list.filter(p => owns(halo, p.at));
  const local = {
    buildings,
    streets: runsIn(city.streets, halo), paths: runsIn(city.paths, halo), tracks: runsIn(city.tracks, halo),
    crossings: city.crossings.filter(c => c.at ? owns(halo, c.at) : nearby(c.line)),
    roundabouts: city.roundabouts.filter(r => nearby(r.island)), calming: points(city.calming),
    areas: city.areas.filter(a => nearby(a.outer)),
    waterways: runsIn(city.waterways, halo), barriers: runsIn(city.barriers, halo),
    lamps: points(city.lamps), signals: points(city.signals),
  };
  // An ordinary raised traffic island would bury any trams crossing it.
  local.roundabouts = local.roundabouts.filter(({ key, island }) => {
    const [x, y, u, v] = bounds(island);
    if (!runsIn(local.tracks, [[x, y], [u, v]]).length) return true;
    local.areas.push({ key, kind: 'grass', outer: island });
    return false;
  });
  const spans = bridges.filter(b =>
    [...b.city.streets, ...b.city.paths, ...b.city.tracks].some(w => nearby(w.line)));
  const paving = {};
  for (const w of [...local.streets, ...spans.flatMap(b => b.city.streets)]) {
    const key = 'way/' + w.key.slice(1).split(/[_:]/)[0];
    const { surface, highway } = elements.get(key)?.tags ?? {};
    if (w.paved === false) paving[w.key] = 'gravel';
    else if (['sett', 'cobblestone', 'unhewn_cobblestone'].includes(surface)) paving[w.key] = 'setts';
    else if (surface === 'paving_stones' || highway === 'pedestrian') paving[w.key] = 'sidewalk';
  }
  return {
    city: local, tags, polish: tile.polish, paving, bridges: spans,
    trees: trees.filter(t => owns(tile.bounds, t.at)),
  };
}

function evidenceForStyle({ evidence: e }) {
  const a = e.attributes;
  return e.levels10 || e.heightCm || e.year || e.roof.form || e.wall.material ||
    (a.type && a.type !== 'yes') || a.use || a.shop || a.amenity || a.historic;
}

async function architecture(context, { city, polish }, tile, revision) {
  const { engine, program, scene } = context;
  const resolved = new Map();
  if (polish && city.buildings.some(evidenceForStyle)) {
    const buildings = city.buildings.map(b => ({
      ...b, evidence: { ...b.evidence, context: { complete: owns(tile.bounds, anchor(b)) } },
    }));
    try {
      const site = engine.buildingSite({ ...city, buildings }, {
        release: revision, frame: 'local', registerStatus: 'missing', landStatus: 'missing',
      });
      const compiled = await engine.compileBuildings(site, await program(), scene.seed);
      const entries = engine.buildingEntries(site, compiled, { ground: height });
      entries.forEach((entry, i) => resolved.set(compiled.plans[i].key, entry));
    } catch (error) {
      // Partial or contradictory evidence can still yield plain city meshes.
      if (error.kind !== 'Evidence' && !/^Invalid building outline /.test(error.message)) throw error;
    }
  }
  const buildings = [], neighbours = [];
  let regional = 0;
  for (const b of city.buildings) {
    const own = owns(tile.bounds, anchor(b));
    const entry = evidenceForStyle(b) && resolved.get(b.evidence.key);
    if (entry && own) regional++;
    // Use the source key and part number also for mixed resolved/plain groups.
    (own ? buildings : neighbours).push(entry ? { ...entry, key: b.key, part: b.part ?? 0 } : b);
  }
  return { buildings, neighbours, regional };
}

// Pick the displayed solids, including courtyards and lifted parts. Their
// vertical extents come from the meshes, even for an inferred pitched roof.
function pickRecords(own, resolved, meshes, tags, bounds) {
  const tops = new Map();
  for (const mesh of meshes) {
    const [, key, part] = mesh.id.split('/');
    const name = key + '/' + part;
    let top = tops.get(name) ?? -Infinity;
    for (const p of mesh.vertices) top = Math.max(top, p[2]);
    tops.set(name, top);
  }
  return resolved.flatMap(({ key, part = 0, outer, holes = [], base, minHeight }, i) => {
    const top = tops.get(key + '/' + part);
    if (!Number.isFinite(top)) return [];
    const e = own[i].evidence, source = e.sourceKey, parent = e.parent?.split('/component/')[0];
    return [{ key: e.key, source, parent, tags: tags[source], parentTags: tags[parent],
      outer, holes, box: bounds(outer), bottom: (base ?? 0) + (minHeight ?? 0), top }];
  });
}

async function build(context, tile, data, signature) {
  const { engine, city: { Buildings }, osm, kit, style, scene, meter } = context;
  const { city, tags } = data;
  const { id, bounds } = tile;
  const ground = osm.groundFromHeights(height, bounds, 50);
  const { buildings, neighbours, regional } = await architecture(context, data, tile, signature);
  const block = new Buildings({ buildings, neighbours, streets: city.streets }, style.architecture, { seed: scene.seed });
  const houses = block.meshes(id, { detail: 'near', limit: 1800000 });
  const picks = pickRecords(city.buildings.filter(b => owns(bounds, anchor(b))), buildings, houses, tags, kit.bounds);
  const light = block.light(bounds.flat(), { materials: meter.materials });
  const { meshes, instances } = surfaces(context, data, tile, ground);
  const packed = engine.packTile({ id, meshes: meshes.concat(houses), instances, light });
  const cost = meter.measure(packed);
  const empty = !picks.length && !instances.length && meshes.every(m => m.id === id + '/land/ground');
  return { id, packed, signature, cost, picks, regional, empty };
}

export async function readDistrict({ osm, kit }, { origin, tiles }) {
  const sources = await Promise.all(tiles.map(read));
  const elements = mergeElements(sources);
  const projection = projectionAt(origin, osm.createProjection);
  const features = visibleFeatures(osm, elements, projection);
  const [x, y, u, v] = kit.bounds(tiles.flatMap(t => t.bounds));
  const survey = osm.osmToCity(features, { projection, bounds: padded([[x, y], [u, v]]), evidence: true, ground: height });
  pointsOfInterest(features, projection, survey.city, kit);
  return { stamp: sources[0].stamp, districts: sources.map(tile => neighbourhood(survey, elements, tile, kit.bounds)) };
}

export async function createBuilder(context) {
  const { engine, scene, pl } = context;
  const meter = await engine.createGeometryMeter(scene);
  let regional;
  const program = () => regional ??= engine.readBuildingProgram(pl.manifest('lowlands'), scene.packs);
  return async request => {
    const { stamp, districts } = await readDistrict(context, request);
    const changes = [];
    for (const [i, tile] of request.tiles.entries()) {
      const data = districts[i];
      const bytes = new TextEncoder().encode(JSON.stringify(data));
      const signature = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)).join('-');
      if (signature !== tile.signature) changes.push(await build({ ...context, meter, program }, tile, data, signature));
    }
    return { stamp, changes };
  };
}
