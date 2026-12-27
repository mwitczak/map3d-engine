import { height, MARGIN } from './tiles.js';

// With no elevation survey, take a shallow deck back to grade at both
// abutments. Folds keep the same section on either side of a tile boundary.
export function deckProfile({ city, layer }) {
  const ends = [...city.streets, ...city.tracks, ...city.paths].flatMap(w => [w.line[0], w.line.at(-1)]);
  const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  const opposite = a => ends.reduce((p, q) => distance(a, p) >= distance(a, q) ? p : q);
  const a = opposite(ends[0]), b = opposite(a), length = distance(a, b);
  if (!length) return { height: (x, y, z) => z + 1 };
  const dx = (b[0] - a[0]) / length, dy = (b[1] - a[1]) / length;
  const rise = Math.min(5.5 * Math.max(1, layer), 0.055 * length);
  const ramp = Math.min(0.42 * length, 9 * rise);
  const across = s => {
    const x = a[0] + s * dx, y = a[1] + s * dy;
    return [[x, y], [x - dy, y + dx]];
  };
  return {
    height(x, y, z) {
      const t = (x - a[0]) * dx + (y - a[1]) * dy;
      return z + rise * Math.max(0, Math.min(1, t / ramp, (length - t) / ramp));
    },
    folds: [0, ramp, length - ramp, length].map(across),
  };
}

function tree(t, size) {
  const [x, y] = t.at;
  const species = { acer: 'maple', quercus: 'oak', betula: 'birch', picea: 'spruce', pinus: 'pine' };
  const kind = Object.hasOwn(species, t.genus) ? species[t.genus] : t.leaf === 'needleleaved' ? 'pine' : 'linden';
  const hash = [...t.key].reduce((n, c) => Math.imul(n ^ c.charCodeAt(0), 16777619) >>> 0, 7);
  const variant = kind === 'pine' || kind === 'spruce' ? 1 : 1 + (hash & 1);
  const tall = (t.height ?? 8 + hash % 7) / size, wide = t.crown ? t.crown / 12 : tall;
  return { id: 'tree/' + t.key, model: kind + variant, at: [x, y, height(x, y) - 0.08],
    yaw: hash * 2 ** -32 * Math.PI * 2, scale: [wide, wide, tall], variation: 0 };
}

// Streets cuts junctions and paint together. Change just the road finish
// and continue the widest street's material through the junction.
function paved(meshes, streets, paving) {
  const nodes = new Map();
  for (const road of streets) for (const at of road.line) {
    const node = at.join(',');
    if (!nodes.has(node) || nodes.get(node).width < road.width) nodes.set(node, road);
  }
  for (const mesh of meshes) {
    if (mesh.material !== 'asphalt') continue;
    const match = /\/(road|node)\/([^/]+)\//.exec(mesh.id);
    if (match) {
      const key = match[1] === 'road' ? match[2] : nodes.get(match[2])?.key;
      mesh.material = paving[key] ?? mesh.material;
    }
  }
  return meshes;
}

export function surfaces({ city: { Land, Streets, Tracks, Furniture }, scene, style, kit },
  { city, trees, bridges, paving }, { id }, ground) {
  const meshes = new Land(city, style.land, { seed: scene.seed }).meshes(id + '/land', { ground, limit: 400000 });
  const instances = [];
  const occupied = new kit.Obstacles();
  for (const b of city.buildings) occupied.area([b.outer, ...(b.holes ?? [])]);
  for (const road of [...city.streets, ...city.tracks]) occupied.line(road.line, road.width ?? 3);
  const free = ([x, y], space = 0.3) => occupied.free(x, y, space);
  const piers = { free };
  const decks = [];
  const opts = { ground, margin: MARGIN };
  const joints = bridges.flatMap(b => b.joints);
  const roads = new Streets(city, style.streets).meshes(id + '/streets', { ...opts, joints, limit: 1200000 });
  meshes.push(...paved(roads, city.streets, paving));
  for (const bridge of bridges) {
    if (!bridge.city.streets.length && !bridge.city.paths.length) continue;
    const streets = new Streets(bridge.city, style.streets);
    const name = id + '/bridge/' + bridge.key;
    const raised = deckProfile(bridge);
    const deck = { ...opts, joints: bridge.joints };
    const surface = streets.bridge(name, { ...deck, ...raised, style: style.bridges, piers });
    meshes.push(...paved(surface, bridge.city.streets, paving));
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
  const furniture = new Furniture(city, style.furniture);
  meshes.push(...furniture.meshes(id + '/street', { ground, limit: 450000 }));
  instances.push(...furniture.instances(id + '/street', { ground, bridgesAbove, free: p => free(p) }));
  for (const t of trees) if (free(t.at)) instances.push(tree(t, style.tree));
  return { meshes, instances };
}
