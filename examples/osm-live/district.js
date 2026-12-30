import { anchor, DENSE, drivingSideAt, owns, padded, projectionAt, runsIn } from './tiles.js';
import { surfaces } from './surfaces.js';
import { foundations, waterField } from './ground.js';
import { streetLights } from './lighting.js';
import { ageingFor } from '../buildings/ageing.js';
import { crossingUse, roadTags } from '../city/markings.js';
import { signNode } from '../city/sites.js';

function roadEvidence(features, projection, city, osm) {
  const signs = [], crossings = new Map(), ways = new Map();
  const project = p => projection.toMeters(p).map(v => Math.round(v * 100) / 100);
  for (const e of features) {
    const { tags } = e;
    if (!tags) continue;
    const node = e.type === 'node' && Number.isFinite(e.lat) && Number.isFinite(e.lon);
    if (node && signNode(tags)) signs.push({ at: project(e), tags: roadTags(tags) });
    if (!osm.mapCrossing(tags)) continue;
    const use = crossingUse(tags);
    if (!use) continue;
    const points = node ? [e] : [e.geometry?.[0], e.geometry?.at(-1)];
    if (points.every(p => Number.isFinite(p?.lat) && Number.isFinite(p.lon)))
      crossings.set(points.map(project).join('/'), use);
  }
  for (const w of [...city.streets, ...city.paths]) ways.set(w.key, w.line);
  return { signs, crossings, ways };
}

function localRoads(source, local, structures, elements, trees, points) {
  const ways = {}, crossings = [];
  const raised = structures.flatMap(s => [...s.city.streets, ...s.city.paths]);
  for (const w of [...local.streets, ...local.paths, ...raised]) {
    const [key, run] = w.key.split(':');
    const tags = roadTags(elements.get('way/' + key.slice(1).split('_')[0])?.tags ?? {});
    if (run) {
      const line = source.ways.get(key);
      let station = 0;
      for (let i = 1; i < Number(run); i++)
        station += Math.hypot(line[i][0] - line[i - 1][0], line[i][1] - line[i - 1][1]);
      tags.station = station;
    }
    ways[w.key] = tags;
  }
  for (const c of local.crossings) {
    const use = source.crossings.get(c.at ? c.at.join(',') : [c.line[0], c.line.at(-1)].join('/'));
    crossings.push(use ? { ...c, ...use } : c);
  }
  return { ways, crossings, signs: points(source.signs), trees: points(trees) };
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
  if (!villages.length) return;
  const homes = new Set(elements.filter(e => e.tags?.landuse === 'residential').map(e => e.type[0] + e.id));
  for (const area of city.areas) {
    if (area.kind !== 'urban' || !homes.has(area.key.split('_')[0])) continue;
    const rings = [area.outer, ...(area.holes ?? [])];
    if (villages.some(([x, y]) => kit.insideArea(rings, x, y))) area.kind = 'homeLawn';
  }
}

function neighbourhood(survey, elements, tile, bounds) {
  const { city, trees, bridges, tunnels } = survey;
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
    ...(city.drivingSide && { drivingSide: city.drivingSide }),
    buildings,
    streets: runsIn(city.streets, halo), paths: runsIn(city.paths, halo), tracks: runsIn(city.tracks, halo),
    crossings: city.crossings.filter(c => c.at ? owns(halo, c.at) : nearby(c.line)),
    roundabouts: city.roundabouts.filter(r => nearby(r.island)), calming: points(city.calming),
    areas: city.areas.filter(a => nearby(a.outer)),
    waterways: runsIn(city.waterways, halo), barriers: runsIn(city.barriers, halo),
    lamps: points(city.lamps), signals: points(city.signals), tunnels: points(city.tunnels),
  };
  local.roundabouts = local.roundabouts.filter(({ key, island }) => {
    const [x, y, u, v] = bounds(island);
    if (!runsIn(local.tracks, [[x, y], [u, v]]).length) return true;
    local.areas.push({ key, kind: 'grass', outer: island });
    return false;
  });
  const passes = b => [...b.city.streets, ...b.city.paths, ...b.city.tracks].some(w => nearby(w.line));
  const spans = bridges.filter(passes), below = tunnels.filter(passes);
  const paving = {};
  for (const w of [...local.streets, ...spans.flatMap(b => b.city.streets)]) {
    const key = 'way/' + w.key.slice(1).split(/[_:]/)[0];
    const { surface, highway } = elements.get(key)?.tags ?? {};
    if (['dirt', 'earth', 'ground'].includes(surface)) paving[w.key] = 'dirt';
    else if (w.paved === false) paving[w.key] = 'gravel';
    else if (['sett', 'cobblestone', 'unhewn_cobblestone'].includes(surface)) paving[w.key] = 'setts';
    else if (surface === 'paving_stones' || highway === 'pedestrian') paving[w.key] = 'sidewalk';
  }
  return {
    city: local, tags, polish: tile.inside, paving, bridges: spans, tunnels: below,
    ...(tile.inside && { roadSurvey: localRoads(survey.roads, local, [...spans, ...below], elements, trees, points) }),
    trees: trees.filter(t => owns(tile.bounds, t.at)),
  };
}

function evidenceForStyle({ evidence: e }) {
  const a = e.attributes;
  return e.levels10 || e.heightCm || e.year || e.roof.form || e.wall.material ||
    (a.type && a.type !== 'yes') || a.use || a.shop || a.amenity || a.historic;
}

async function architecture(context, { city, polish }, tile, revision) {
  const { engine, program, scene, height, ageing } = context;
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
      const entries = engine.buildingEntries(site, compiled, { ground: height, ageing });
      entries.forEach((entry, i) => resolved.set(compiled.plans[i].key, entry));
    } catch (error) {
      if (error.kind !== 'Evidence' && !/^Invalid building outline /.test(error.message)) throw error;
    }
  }
  const buildings = [], neighbours = [];
  let regional = 0;
  for (const b of city.buildings) {
    const own = owns(tile.bounds, anchor(b));
    const entry = evidenceForStyle(b) && resolved.get(b.evidence.key);
    if (entry && own) regional++;
    const plain = !entry && ageing?.({ provenance: b.evidence });
    (own ? buildings : neighbours).push(entry ? { ...entry, key: b.key, part: b.part ?? 0 } : plain ? { ...b, ageing: plain } : b);
  }
  return { buildings, neighbours, regional };
}

function pickRecords(own, resolved, meshes, tags, bounds) {
  const tops = new Map();
  for (const mesh of meshes) {
    const [, key, part] = mesh.id.split('/');
    const name = key + '/' + part;
    let top = tops.get(name) ?? -Infinity;
    for (const p of mesh.vertices) top = Math.max(top, p[2]);
    tops.set(name, top);
  }
  return resolved.flatMap(({ key, part = 0, outer, holes = [], base, foot, minHeight }, i) => {
    const top = tops.get(key + '/' + part);
    if (!Number.isFinite(top)) return [];
    const e = own[i].evidence, source = e.sourceKey, parent = e.parent?.split('/component/')[0];
    return [{ key: e.key, source, parent, tags: tags[source], parentTags: tags[parent],
      outer, holes, box: bounds(outer), bottom: minHeight ? (base ?? 0) + minHeight : foot ?? base ?? 0, top }];
  });
}

async function build(context, tile, data, signature) {
  const { engine, city: { Buildings }, kit, style, scene, meter } = context;
  const { city, tags, ground } = data;
  const { id, bounds } = tile;
  const { buildings, neighbours, regional } = await architecture(context, data, tile, signature);
  const block = new Buildings({ buildings, neighbours, streets: city.streets }, style.architecture, { seed: scene.seed });
  const compact = style.wear?.tier === 'low';
  const houses = block.meshes(id, { detail: compact ? 'middle' : 'near', reduction: compact ? 3 : 0, limit: 1800000 });
  const picks = pickRecords(city.buildings.filter(b => owns(bounds, anchor(b))), buildings, houses, tags, kit.bounds);
  const light = compact ? undefined : block.light(bounds.flat(), { materials: meter.materials });
  const { meshes, instances, decals } = surfaces(context, data, tile, ground);
  const packed = engine.packTile({ id, meshes: meshes.concat(houses), instances, light, lamps: data.lamps });
  const cost = meter.measure(packed);
  const empty = !picks.length && !instances.length && meshes.every(m => m.id === id + '/land/ground');
  return { id, packed, signature, cost, picks, decals, regional, empty, urbanShare: data.urbanShare };
}

export async function readDistrict({ osm, kit }, request) {
  const { origin, tiles, field, elements, drivingSide = drivingSideAt(origin) } = request.elements ? request : await osm.readTileWindow(request);
  const projection = projectionAt(origin, osm.createProjection);
  const features = [...elements.values()].filter(e => osm.structureOf(e.tags ?? {}).kind !== 'tunnel' ||
    (field && e.type === 'way' && (e.tags.highway || e.tags.railway)));
  const [x, y, u, v] = kit.bounds(tiles.flatMap(t => t.bounds));
  const survey = osm.osmToCity(features, {
    projection, drivingSide, bounds: padded([[x, y], [u, v]]), evidence: true, ground: field ? undefined : () => 0,
  });
  const terrain = waterField({ osm, kit }, survey.city, elements, field);
  const height = osm.terrainHeight(terrain, { triangles: true });
  if (terrain) foundations(survey.city.buildings, height, terrain);
  pointsOfInterest(features, projection, survey.city, kit);
  if (tiles.some(t => t.inside)) survey.roads = roadEvidence(features, projection, survey.city, osm);
  const lighting = streetLights(kit, survey.city, elements, tiles, height);
  const districts = tiles.map((tile, i) => ({
    ...neighbourhood(survey, elements, tile, kit.bounds),
    ...lighting[i],
    ground: osm.groundFromHeights(height, tile.bounds, field ? field.cell : 50),
  }));
  return { stamp: tiles[0].stamp, districts, height, terrain };
}

export async function createBuilder(context) {
  const { engine, scene, pl } = context;
  const meter = await engine.createGeometryMeter(scene);
  let regional;
  const program = () => regional ??= engine.readBuildingProgram(pl.manifest('lowlands'), scene.packs);
  const ageing = context.style.wear?.tier === 'low' ? undefined : ageingFor(pl.look('lowlands'));
  return async request => {
    const { stamp, districts, height, terrain } = await readDistrict(context, request);
    const changes = [];
    for (const [i, tile] of request.tiles.entries()) {
      const data = districts[i];
      const bytes = new TextEncoder().encode(JSON.stringify(data));
      const signature = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)).join('-');
      if (signature !== tile.signature) changes.push(await build({ ...context, height, meter, program, ageing }, tile, data, signature));
    }
    return { stamp, changes, terrain };
  };
}
