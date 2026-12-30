import { height as level, MARGIN } from './tiles.js';
import { roadMaterials } from '../city/paving.js';
import { paintRoads } from '../city/markings.js';
import { roadPlan } from '../city/sites.js';
import { placeSigns } from '../city/signs.js';

// Pass the entire structure before clipping. At a joint the whole end section is at grade.
export function deckProfile({ city, layer, joints = [] }, tunnel = false) {
  const tips = new Map(), joins = new Set(joints);
  for (const w of [...city.streets, ...city.tracks, ...city.paths]) {
    const { line } = w;
    for (const [at, next] of [[line[0], line[1]], [line.at(-1), line.at(-2)]]) {
      const key = at.join(',');
      const dx = next[0] - at[0], dy = next[1] - at[1], length = Math.hypot(dx, dy);
      if (!length) continue;
      const half = (w.width ?? 4) / 2 + Math.max(3, w.walks?.left ?? 0, w.walks?.right ?? 0);
      if (tips.has(key)) tips.get(key).shared = true;
      else tips.set(key, { key, at, dx: dx / length, dy: dy / length, half });
    }
  }
  const ends = [...tips.values()].filter(e => !e.shared || joins.has(e.key));
  const sign = tunnel ? -1 : 1;
  const clearance = (city.tracks.length ? 6.5 : 5.5) * Math.max(1, Math.abs(layer));
  if (!ends.length) return { height: (x, y, z) => z + sign * clearance };
  const extent = axis => {
    const points = ends.map(e => e.at[axis]);
    return Math.max(...points) - Math.min(...points);
  };
  const length = Math.hypot(extent(0), extent(1)) || 100;
  const rise = tunnel ? clearance : Math.min(clearance, 0.055 * length);
  const ramp = Math.min(0.42 * length, 9 * rise);
  const folds = ends.flatMap(({ at, dx, dy }) => [0, ramp].map(s => {
    const x = at[0] + dx * s, y = at[1] + dy * s;
    return [[x, y], [x - dy, y + dx]];
  }));
  return {
    height(x, y, z) {
      let distance = ramp;
      for (const { at, dx, dy, half } of ends) {
        const u = x - at[0], v = y - at[1];
        const beyond = Math.max(0, Math.abs(u * dy - v * dx) - half);
        distance = Math.min(distance, Math.hypot(u * dx + v * dy, beyond));
      }
      return z + sign * rise * distance / ramp;
    },
    folds,
  };
}

function tree(t, size, height) {
  const [x, y] = t.at;
  const species = { acer: 'maple', quercus: 'oak', betula: 'birch', picea: 'spruce', pinus: 'pine' };
  const kind = Object.hasOwn(species, t.genus) ? species[t.genus] : t.leaf === 'needleleaved' ? 'pine' : 'linden';
  const hash = [...t.key].reduce((n, c) => Math.imul(n ^ c.charCodeAt(0), 16777619) >>> 0, 7);
  const variant = kind === 'pine' || kind === 'spruce' ? 1 : 1 + (hash & 1);
  const tall = (t.height ?? 8 + hash % 7) / size, wide = t.crown ? t.crown / 12 : tall;
  return { id: 'tree/' + t.key, model: kind + variant, at: [x, y, height(x, y) - 0.08],
    yaw: hash * 2 ** -32 * Math.PI * 2, scale: [wide, wide, tall], variation: 0 };
}

export function surfaces({ city: { Land, Streets, Tracks, Furniture, streetWear, panelText }, scene, style, kit, height = level },
  { city, trees, bridges, tunnels = [], paving, polish, roadSurvey }, { id, bounds }, ground) {
  const profile = polish && style.roads;
  const plan = profile && roadPlan(kit, { ...city, crossings: roadSurvey?.crossings ?? city.crossings }, roadSurvey ?? {}, profile);
  const network = plan?.network ?? city;
  const streetStyle = profile?.streets ?? style.streets;
  const structure = city => new Streets(profile ? paintRoads(city, roadSurvey ?? {}, profile) : city, streetStyle);
  const meshes = new Land(city, style.land, { seed: scene.seed }).meshes(id + '/land', { ground, limit: 400000 });
  const instances = [];
  const occupied = new kit.Obstacles();
  for (const b of city.buildings) occupied.area([b.outer, ...(b.holes ?? [])]);
  for (const road of [...network.streets, ...city.tracks]) occupied.line(road.line, road.width ?? 3);
  const free = ([x, y], space = 0.3) => occupied.free(x, y, space);
  const piers = { free };
  const decks = [];
  const opts = { ground, margin: MARGIN };
  const detail = style.wear?.tier === 'low' ? 'far' : 'near';
  const joints = [...bridges, ...tunnels].flatMap(b => b.joints);
  const roads = new Streets(network, streetStyle).meshes(id + '/streets', {
    ...opts, detail, joints, limit: 1200000, onCrossing: plan?.onCrossing,
  });
  roadMaterials(network.streets, paving)(roads);
  const worn = style.wear && streetWear(roads, { ...style.wear, seed: scene.seed, limit: 1200000,
    ground: meshes.filter(m => ['park', 'meadow', 'homeLawn', 'forest', 'soil'].includes(m.material)) });
  meshes.push(...(worn?.meshes ?? roads));
  for (const bridge of bridges) {
    if (!bridge.city.streets.length && !bridge.city.paths.length) continue;
    const streets = structure(bridge.city);
    const name = id + '/bridge/' + bridge.key;
    const raised = deckProfile(bridge);
    const deck = { ...opts, joints: bridge.joints };
    const surface = streets.bridge(name, { ...deck, ...raised, style: style.bridges, piers });
    meshes.push(...roadMaterials(bridge.city.streets, paving)(surface));
    decks.push({ name, layer: bridge.layer, raised, outline: streets.outline(deck) });
  }
  const bridgesAbove = decks.flatMap(d => d.outline);
  for (const bridge of bridges) {
    if (!bridge.city.tracks.length) continue;
    const name = id + '/span/' + bridge.key;
    const tracks = new Tracks(bridge.city, style.rail);
    const same = decks.filter(d => d.layer === bridge.layer);
    // A tram can have a separate OSM way on the same road bridge.
    for (const deck of same) {
      meshes.push(...tracks.meshes(name + '/' + deck.name, { ground, raised: deck.raised, on: deck.outline }));
    }
    const off = same.flatMap(d => d.outline);
    const raised = deckProfile(bridge);
    meshes.push(...tracks.bridge(name, { ground, ...raised, style: style.bridges, piers, off }));
    instances.push(...tracks.masts(name, { ground, raised, free: p => free(p) }));
    bridgesAbove.push(...tracks.outline({ ground, off }));
  }
  if (city.tracks.length) {
    const tracks = new Tracks(city, style.rail);
    meshes.push(...tracks.meshes(id + '/rail', { ground, bridgesAbove }));
    instances.push(...tracks.masts(id + '/rail', { ground, bridgesAbove, free: p => free(p) }));
  }
  for (const tunnel of tunnels) {
    const name = id + '/tunnel/' + tunnel.key;
    const raised = deckProfile(tunnel, true);
    if (tunnel.city.streets.length || tunnel.city.paths.length) {
      const streets = structure(tunnel.city);
      meshes.push(...streets.meshes(name, { ...opts, joints: tunnel.joints, limit: 450000,
        raised: { ...raised, style: style.bridges, parapet: () => false } }));
    }
    if (tunnel.city.tracks.length) {
      const rail = new Tracks({ tracks: tunnel.city.tracks.map(t => ({ ...t, wire: false })) }, style.rail);
      meshes.push(...rail.meshes(name + '/rail', { ground, raised, limit: 450000 }));
    }
  }
  const furniture = new Furniture(network, style.furniture);
  const poles = [];
  const furnitureFree = (at, kind) => {
    if (!free(at)) return false;
    if (profile && kind === 'lamp') poles.push(at);
    return true;
  };
  meshes.push(...furniture.meshes(id + '/street', { ground, limit: 450000 }));
  const mapped = new Set(city.lamps.map(l => l.at.join(',')));
  for (const item of furniture.instances(id + '/street', { ground, bridgesAbove, free: furnitureFree })) {
    const off = style.unlit?.[item.model];
    if (off && !mapped.has(item.at.slice(0, 2).join(','))) item.model = off;
    instances.push(item);
  }
  for (const t of trees) if (free(t.at)) instances.push(tree(t, style.tree, height));
  if (plan) placeSigns(kit, panelText, plan, profile, {
    ...city, rail: style.rail, trees: roadSurvey?.trees ?? trees, poles, decks: bridgesAbove,
  }, [{ tile: { id, meshes, instances }, bounds }], height);
  return { meshes, instances, decals: worn?.decals ?? [] };
}
