// Local Overpass extract, © OpenStreetMap contributors (ODbL 1.0).
import { readFileSync, writeFileSync } from 'node:fs';
import { Obstacles, bounds, boxRing, frame, insideArea, orientedBox, random, toLine, toSegment } from '../../kit/index.js';
import { createProjection, osmToCity } from '../../osm/index.js';

const [input, output = new URL('./estate.json', import.meta.url)] = process.argv.slice(2);
if (!input) throw new Error('Usage: node convert.mjs osm.json [estate.json]');
const { elements, osm3s } = JSON.parse(readFileSync(input, 'utf8'));
const origin = { lat: 54.4092, lon: 18.5972 };
const local = createProjection(origin);
const decimetres = p => p.map(n => Math.round(n * 10) / 10);
const toMeters = p => decimetres(local.toMeters(p));
const half = 900;
const { city, trees } = osmToCity(elements, {
  projection: { toMeters }, bounds: [[-half, -half], [half, half]], sidewalk: 0, evidence: true,
});
const tags = new Map(elements.filter(e => e.tags).map(e => [e.type[0] + e.id, e.tags]));
const inside = ([x, y]) => Math.max(Math.abs(x), Math.abs(y)) < half;
const central = ([x, y]) => Math.abs(x + 70) < 550 && Math.abs(y + 60 - 0.27 * x) < 330;
const length = ([x, y], [u, v]) => Math.hypot(u - x, v - y);

// Keep the bends in a staircase section, ignoring door reveals and survey noise.
function simplify(line) {
  let split, error = 1.4;
  for (let i = 1; i < line.length - 1; ++i) {
    if (Math.min(length(line[0], line[i]), length(line[i], line.at(-1))) < 8) continue;
    const gap = toSegment(...line[i], line[0], line.at(-1));
    if (gap > error) { error = gap; split = i; }
  }
  return split ? [...simplify(line.slice(0, split + 1)), ...simplify(line.slice(split)).slice(1)] : [line[0], line.at(-1)];
}

// The two transverse walls can each be split at a doorway. Match both
// corners of a wall before removing it, irrespective of the way direction.
function section({ key, outer, levels, kind }) {
  if (kind !== 'apartments' || (levels !== 10 && levels !== 11)) return;
  const [west, , east] = bounds(outer);
  if (east - west < 34) return;
  const ends = [[], []];
  for (const [i, a] of outer.entries()) {
    const b = outer.at(i - 1), dy = Math.abs(b[1] - a[1]);
    if (dy > 4 && dy > Math.abs(b[0] - a[0])) ends[Number(a[0] > (west + east) / 2)].push(a, b);
  }
  if (ends.some(side => !side.length)) return;
  const [[sw, nw], [se, ne]] = ends.map(side => {
    side.sort((a, b) => a[1] - b[1]);
    return [side[0], side.at(-1)];
  });
  if ([length(sw, nw), length(se, ne)].some(d => d < 10 || d > 16)) return;
  function run(a, b, opposite) {
    const i = outer.indexOf(a), turn = outer.slice(i).concat(outer.slice(0, i));
    const side = turn.indexOf(opposite) < turn.indexOf(b) ? [a, ...turn.slice(1).reverse()] : turn;
    return simplify(side.slice(0, side.indexOf(b) + 1));
  }
  return { key, levels, start: [sw, nw].join(), end: [se, ne].join(),
    south: run(sw, se, nw), north: run(nw, ne, sw) };
}

function joinSlabs(buildings) {
  const sections = buildings.map(section).filter(Boolean);
  const starts = new Map(sections.map(s => [s.start, s]));
  const ends = new Set(sections.map(s => s.end));
  const used = new Set(), waves = [];
  for (const first of sections) {
    if (ends.has(first.start) || !starts.has(first.end)) continue;
    const north = [first.north[0]], south = [first.south[0]], stairs = [];
    for (let s = first; s; s = starts.get(s.end)) {
      if (s.levels !== first.levels || used.has(s.key)) throw new Error('Inconsistent slab at ' + s.key);
      used.add(s.key);
      let longest = 0;
      for (let i = 1; i < s.north.length - 1; i++)
        if (length(s.north[i], s.north[i + 1]) > length(s.north[longest], s.north[longest + 1])) longest = i;
      stairs.push(north.length - 1 + longest);
      north.push(...s.north.slice(1));
      south.push(...s.south.slice(1));
    }
    waves.push({ key: first.key, levels: first.levels, south, north, stairs });
  }
  waves.sort((a, b) => b.stairs.length - a.stairs.length);
  return { waves, buildings: buildings.filter(b => !used.has(b.key)) };
}

// Single bays often have no type, only a succession of narrow footprints.
// Compare centres across the row, independent of the way direction.
function lowBuildings(buildings) {
  const tiny = [], bays = [], row = new Map();
  for (const b of buildings) {
    const unknown = !b.levels && !b.height && !b.minHeight && !b.part;
    if (!unknown && b.kind !== 'garage') continue;
    const area = Math.abs(b.outer.reduce((sum, [x, y], i, ring) => {
      const [u, v] = ring.at(i - 1);
      return sum + u * y - v * x;
    }, 0)) / 2;
    if (area > 65 || b.holes) continue;
    const box = orientedBox(b.outer);
    if (box.size[1] > box.size[0]) { box.size.reverse(); box.yaw += Math.PI / 2; }
    const [depth, width] = box.size;
    if (unknown && (area <= 40 || width <= 4.2)) tiny.push(b);
    if (b.kind && b.kind !== 'yes' && b.kind !== 'garage') continue;
    if (depth >= 3.8 && depth <= 8 && width >= 2.2 && width <= 4.2 && area >= 0.72 * width * depth)
      bays.push({ b, box, shared: [] });
  }
  for (const bay of bays) {
    const { at: [x, y], yaw, size: [depth, width] } = bay.box;
    const c = Math.cos(yaw), s = Math.sin(yaw), neighbours = [];
    for (const other of bays) {
      const { at: [u, v], yaw: angle, size: [d, w] } = other.box;
      if (Math.abs(depth - d) > 1 || Math.abs(Math.cos(angle - yaw)) < 0.96) continue;
      if (Math.abs((u - x) * c + (v - y) * s) > 0.8) continue;
      const offset = (v - y) * c - (u - x) * s;
      if (Math.abs(Math.abs(offset) - (width + w) / 2) >= 0.65) continue;
      neighbours[Number(offset > 0)] = other;
      const joint = bay.b.outer.filter(p => other.b.outer.some(q => p[0] === q[0] && p[1] === q[1]));
      joint.sort(([x, y], [u, v]) => (x - u) * c + (y - v) * s);
      if (joint.length >= 2 && length(joint[0], joint.at(-1)) > 0.7 * depth)
        bay.shared.push(joint[0], joint.at(-1));
    }
    // Include both ends of a run of at least three.
    if (neighbours[0] && neighbours[1]) for (const member of [bay, ...neighbours]) row.set(member.b, member);
  }
  let garages = 0;
  for (const b of tiny) {
    b.levels = 1;
    if (b.kind && b.kind !== 'yes' && b.kind !== 'garage') continue;
    b.roof ??= { shape: 'flat' };
    if (!row.has(b)) continue;
    if (b.kind !== 'garage') garages++;
    b.kind = 'garage';
    b.height = 2.7;
    // Drop small door reveals so a full door fits. Keep surveyed corners
    // on shared walls instead of rounding each bay to a different box.
    const { box, shared } = row.get(b);
    const corners = boxRing(box).map(p => shared.find(q => length(p, q) < 0.75) ??
      b.outer.reduce((a, q) => length(p, q) < length(p, a) ? q : a));
    if (new Set(corners).size === 4) b.outer = corners;
  }
  console.log(tiny.length, 'single-storey defaults, including', garages, 'inferred row garages');
}

// Place cars along the edges of surface lots, keeping the aisles open.
function parking(areas, occupied) {
  const cars = [], pick = random(54);
  for (const { kind, outer, holes = [] } of areas) {
    if (kind !== 'parking' || !outer.some(central)) continue;
    const { at, size: [width, depth], yaw } = orientedBox(outer);
    const place = frame([...at, 0], yaw);
    const parallel = depth < 4.9, spacing = parallel ? 5.4 : 2.7;
    const offset = depth / 2 - (depth > 12 ? 3.25 : 2.55);
    const rows = depth > 10 ? [-offset, offset] : [0];
    for (const y of rows) for (let x = (spacing - width) / 2; x < (width - spacing) / 2; x += spacing) {
      if (pick() > 0.63) continue;
      const center = decimetres(place(x, y, 0).slice(0, 2));
      const angle = yaw + (parallel ? Math.PI / 2 : 0) + (pick() < 0.5 ? Math.PI : 0);
      const corners = boxRing({ at: center, size: [2, 4.8], yaw: angle });
      if (!corners.every(p => insideArea([outer, ...holes], ...p) && occupied.free(...p, 0.15))) continue;
      if (!occupied.free(...center, 1.1)) continue;
      cars.push([...center, Math.round(angle * 1000) / 1000]);
      occupied.area([corners]);
    }
  }
  return cars;
}

// Keep a clear circle around each play set, including in concave yards.
function playAreas(areas, occupied) {
  const slides = [], swings = [];
  for (const { kind, outer, holes = [] } of areas) {
    if (kind !== 'playground' || !outer.some(central)) continue;
    const { at, size: [w, d], yaw } = orientedBox(outer);
    const place = frame([...at, 0], yaw), rings = [outer, ...holes];
    const edges = rings.map(ring => [...ring, ring[0]]);
    const sets = [slides, swings];
    for (const [u, v] of [[-0.21, 0], [0.21, 0], [0, -0.22], [0, 0.22], [0, 0]]) {
      const p = decimetres(place(u * w, v * d, 0).slice(0, 2));
      if (!insideArea(rings, ...p) || edges.some(edge => toLine(...p, edge) < 3.4) || !occupied.free(...p, 3.4)) continue;
      sets.shift().push([...p, Math.round(yaw * 1000) / 1000]);
      occupied.circle(p, 3.4);
      if (!sets.length) break;
    }
  }
  return { slides, swings };
}

// Low beds and clipped hedges follow paths, with gaps at crossings.
function borders(paths, north, occupied) {
  const pick = random(82), hedges = [], shrubs = [];
  for (const { line, kind, width } of paths) {
    if (kind !== 'path') continue;
    for (let i = 1; i < line.length; i++) {
      const a = line[i - 1], b = line[i], span = length(a, b);
      if (span < 12) continue;
      const place = frame([...a, 0], Math.atan2(b[1] - a[1], b[0] - a[0]));
      const mid = span / 2, centre = place(mid, 0, 0);
      if (!central(centre)) continue;
      const gallery = toLine(centre[0], centre[1], north) < 15;
      if (!gallery && pick() > 0.46) continue;
      const side = gallery ? Math.sign(a[0] - b[0]) : pick() < 0.5 ? -1 : 1;
      const offset = side * (width / 2 + 1.65), run = Math.min(10, span - 7);
      const points = Array.from({ length: 7 }, (_, j) =>
        decimetres(place(mid + (j / 6 - 0.5) * run, offset, 0).slice(0, 2)));
      if (points.some(p => !occupied.free(...p, 1.3))) continue;
      const strip = [points[0], points.at(-1)];
      if (pick() < 0.5) hedges.push(strip);
      else shrubs.push(...points.filter((_, j) => j % 2 === 0 || run > 8));
      occupied.line(strip, 2.2);
    }
  }
  return { hedges, shrubs };
}

// Young groups in the gaps between blocks, especially the southern lawns.
function copses(occupied) {
  const pick = random(36), saplings = [];
  for (let i = 0; i < 800; i++) {
    const x = pick() * 940 - 520, y = pick() * 555 - 410;
    if (!occupied.free(x, y, 4.3)) continue;
    const group = [decimetres([x, y])], angle = pick() * 2 * Math.PI;
    for (let j = 0; j < 3; j++) {
      const r = 5.5 + pick() * 3, turn = angle + j * 2.1;
      const p = decimetres([x + r * Math.cos(turn), y + r * Math.sin(turn)]);
      if (occupied.free(...p, 3.7)) group.push(p);
    }
    if (group.length < 2) continue;
    for (const p of group) occupied.circle(p, 2.5);
    saplings.push(...group);
  }
  return saplings;
}

const blocks = joinSlabs(city.buildings);
const buildings = blocks.buildings.map(({ key, part, outer, holes, evidence: e }) => ({
  key, part, outer, holes, kind: e.attributes.type,
  levels: e.levels10 && e.levels10.value / 10,
  height: e.heightCm && e.heightCm.value / 100,
  minHeight: e.minHeightCm && e.minHeightCm.value / 100,
  roof: e.roof.form && { shape: e.roof.form.value },
}));
lowBuildings(buildings);
const areas = city.areas.flatMap(({ key, kind, outer, holes }) => {
  const leisure = tags.get(key)?.leisure;
  if (leisure === 'playground' || leisure === 'pitch') kind = leisure;
  if (kind === 'urban' || kind === 'sand' || (kind === 'grass' && !outer.some(central))) return [];
  return [{ kind, outer, holes }];
});
const points = select => elements.filter(e => e.type === 'node' && e.tags && select(e.tags)).map(toMeters).filter(inside);
const paths = city.paths.filter(p => p.kind === 'cycleway' || p.line.some(central));
const occupied = new Obstacles();
for (const b of city.buildings) occupied.area([b.outer, ...(b.holes ?? [])]);
for (const road of [...city.streets, ...paths]) occupied.line(road.line, road.width);
for (const track of city.tracks) occupied.line(track.line, 4.4);
const lamps = points(t => t.highway === 'street_lamp');
const benches = points(t => t.amenity === 'bench').filter(central);
for (const point of [...lamps, ...benches]) occupied.circle(point, 0.7);
const planting = [];
for (const { at, leaf } of trees) if (inside(at) && occupied.free(...at, 0.45)) {
  planting.push(leaf === 'needleleaved' ? [...at, 1] : at);
  occupied.circle(at, 0.8);
}
const cars = parking(areas, occupied);
// Southern courtyards have little mapped canopy. Fill gaps in the lawns.
for (const { kind, outer, holes = [] } of areas) {
  if (['parking', 'pavement', 'pitch', 'water', 'yard'].includes(kind)) occupied.area([outer, ...holes]);
}
const equipment = playAreas(areas, occupied);
for (const { kind, outer, holes = [] } of areas) if (kind === 'playground') occupied.area([outer, ...holes]);
const pick = random(18);
for (let x = -630; x < 520; x += 16) for (let y = -440; y < 470; y += 16) {
  if (pick() > 0.45) continue;
  const at = decimetres([x + pick() * 14, y + pick() * 14]);
  if (!occupied.free(...at, 5.5)) continue;
  planting.push(at);
  occupied.circle(at, 2);
}
// Reserve kerbs and even the footpaths omitted at the edge of the scene.
for (const { line, width } of city.streets) occupied.line(line, width + 2.5);
const drawn = new Set(paths);
for (const p of city.paths) if (!drawn.has(p)) occupied.line(p.line, p.width);
for (const { kind, outer, holes = [] } of areas) {
  if (['forest', 'wetland', 'garden', 'scrub'].includes(kind)) occupied.area([outer, ...holes]);
}
const wave = blocks.waves[0];
occupied.line(wave.north, 7);
const beds = borders(paths, wave.north, occupied);
occupied.line(wave.north, 24).line(wave.south, 12);
const saplings = copses(occupied);
const data = {
  credit: '© OpenStreetMap contributors, ODbL 1.0', date: osm3s.timestamp_osm_base, origin, half,
  waves: blocks.waves, buildings, areas,
  streets: city.streets, crossings: city.crossings, tracks: city.tracks,
  paths, trees: planting, lamps, benches, cars, saplings, ...beds, ...equipment,
};
const json = JSON.stringify(data) + '\n';
writeFileSync(output, json);
console.log(Buffer.byteLength(json), 'bytes', Object.fromEntries(Object.entries(data)
  .filter(([, value]) => Array.isArray(value)).map(([key, list]) => [key, list.length])));
for (const { key, stairs, levels, north, south } of blocks.waves) {
  const span = line => line.slice(1).reduce((sum, p, i) => sum + length(line[i], p), 0);
  console.log(key, stairs.length, 'sections,', levels, 'floors,', Math.round((span(north) + span(south)) / 2), 'm');
}
