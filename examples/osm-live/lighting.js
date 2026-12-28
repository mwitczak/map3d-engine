import { anchor, owns } from './tiles.js';

const streets = new Set(['residential', 'living_street', 'tertiary', 'secondary', 'primary', 'unclassified']);

export function windowLighting(...packs) {
  const materials = {}, finishes = {}, emitters = {};
  for (const pack of packs) {
    for (const [id, emitter] of Object.entries(pack.lighting.emitters)) {
      const finish = pack.finishes[id];
      if ((finish !== 'window' && finish !== 'archedWindow') || emitter.trigger !== 'night' || emitter.reach !== 0) continue;
      const radiance = emitter.radiance.map(v => Math.min(8, 20 * v));
      materials[id] = pack.materials[id];
      finishes[id] = finish;
      emitters[id] = { ...emitter, radiance };
    }
  }
  return { format: 1, id: 'example.osm-live.windows', version: '1.0.0', minEngine: '0.4.0',
    materials, finishes, models: {}, lighting: { fixtures: {}, emitters } };
}

// Pass the whole window so fixtures across tile edges can exclude proposed lights.
export function streetLights(kit, city, elements, tiles, height) {
  const land = new kit.SpatialIndex(64), houses = new kit.SpatialIndex(64);
  for (const { kind, outer, holes = [] } of city.areas) {
    if (['urban', 'homeLawn', 'forest', 'water'].includes(kind))
      land.add({ kind, rings: [outer, ...holes] }, kit.bounds(outer));
  }
  for (const b of city.buildings) {
    const at = anchor(b);
    houses.add(b.evidence.parent ?? b.evidence.key, [...at, ...at]);
  }
  function built(x, y) {
    let urban = false;
    for (const { kind, rings } of land.near(x, y)) {
      if (!kit.insideArea(rings, x, y)) continue;
      if (kind === 'forest' || kind === 'water') return false;
      urban = true;
    }
    return urban || new Set(houses.near(x, y, 50)).size >= 2;
  }
  const result = tiles.map(({ bounds: [[x, y], [u, v]] }) => {
    let count = 0;
    for (const i of [1, 3, 5]) for (const j of [1, 3, 5])
      if (built(x + (u - x) * i / 6, y + (v - y) * j / 6)) count++;
    return { urbanShare: count / 9, lamps: [] };
  });
  const mapped = new kit.SpatialIndex(32), taken = new kit.Obstacles(32);
  for (const { at } of city.lamps) {
    mapped.add(at, [...at, ...at]);
    taken.circle(at, 0);
  }
  const [x0, y0, x1, y1] = kit.bounds(tiles.flatMap(t => t.bounds));
  const radius = Math.hypot(x1 - x0, y1 - y0) / 2;
  for (const { key, line, width, lit, lamp } of city.streets) {
    const tags = elements.get('way/' + key.slice(1).split('_')[0])?.tags;
    if (!tags || lit === false || tags.highway === 'track' || tags.highway === 'pedestrian' ||
        tags.access === 'forestry' || tags.service === 'forestry' || (tags.lit !== 'yes' && !streets.has(tags.highway))) continue;
    const [a, b, c, d] = kit.bounds(line), r = width / 2 + 5;
    if (mapped.query([a - r, b - r, c + r, d + r]).some(([x, y]) => kit.toLine(x, y, line) <= r)) continue;
    const major = lamp === 'major';
    const road = kit.polyline(line);
    const step = road.length / Math.max(1, Math.round(road.length / 48));
    let start = 0;
    for (let i = 1; i < line.length; i++) {
      const [x, y] = line[i - 1], [u, v] = line[i];
      const end = start + Math.hypot(u - x, v - y);
      // Overpass can return ways extending beyond the requested window.
      const mid = start + Math.hypot(x - (x0 + x1) / 2, y - (y0 + y1) / 2);
      const first = Math.ceil(Math.max(start, mid - radius) / step - 0.5);
      for (let s = (first + 0.5) * step; s < end && s <= mid + radius; s += step) {
        const { at } = road.at(s);
        const owner = tiles.findIndex(t => owns(t.bounds, at));
        if (owner < 0 || !built(at[0], at[1]) || !taken.free(at[0], at[1], 24)) continue;
        taken.circle(at, 0);
        result[owner].lamps.push({ at: [at[0], at[1], height(at[0], at[1]) + (major ? 7 : 6)],
          material: major ? 'avenueLed' : 'lampSodium' });
      }
      start = end;
    }
  }
  return result;
}
