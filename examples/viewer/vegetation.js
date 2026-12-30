import { lighter, part } from '@map3d/kit';

// Keep the original material, so the same plant seed still controls leaf
// colour, autumn shedding, winter twigs and snow on every distance level.
function crown({ leaves, needles, width, low, round, height = 20 }, far) {
  const top = height * (1 - low), base = height * low;
  const card = (yaw, z, tall, wide, tilt, x = 0) => part('card', leaves ?? needles,
    [x, 0, base + z * top], [tall, wide, 1], { yaw, tilt });
  const parts = [];
  // Two crossing faces for the sides and a sloping cap for aerial shots.
  // A spruce has a second, narrower pair at the tip of its spire.
  const spire = needles && !round;
  for (const yaw of [0, Math.PI / 2]) {
    parts.push(card(yaw, spire ? 0.33 : 0.5, (spire ? 0.72 : 1.14) * top, 1.22 * width, -1.49));
    if (spire) parts.push(card(yaw + 0.4, 0.75, 0.54 * top, 0.67 * width, -1.57));
  }
  parts.push(card(0.7, spire ? 0.42 : 0.72, width, 1.13 * width, 0.28));
  if (!far) {
    for (const yaw of [1.1, 4.3]) parts.push(card(yaw, 0.47, 0.68 * top, 0.82 * width, -1.08, width * 0.22));
  }
  return parts;
}

function tree(models, id, type) {
  const original = models[id], stem = original.parts[0];
  const cards = original.parts.filter(p => p.shape === 'card');
  // Keep the branch structure on the shore and beside the avenue.
  const near = lighter(original, { every: Math.ceil(cards.length / 36), grow: cards.length > 72 ? 1.44 : 1.2 });
  const close = [...original.parts.filter(p => p.shape !== 'card'), ...near.parts.slice(1)];
  const middle = lighter(original, { every: Math.ceil(cards.length / 13), grow: cards.length > 72 ? 2.05 : 1.62 });
  const trunk = yaw => part('card', stem.material, stem.center, [stem.size[2], stem.size[0] * 0.85, 1],
    { yaw, tilt: Math.PI / 2 });
  models[id] = { parts: close, distant: { from: 65, model: id + '/1' } };
  models[id + '/1'] = { parts: [trunk(0), trunk(Math.PI / 2), ...middle.parts.slice(1)],
    distant: { from: 185, model: id + '/2' } };
  models[id + '/2'] = { parts: [trunk(0), ...crown(type, false)], distant: { from: 420, model: id + '/3' } };
  models[id + '/3'] = { parts: crown(type, true) };
}

export function forestModels(source, species) {
  const models = { ...source };
  for (const [id, model] of Object.entries(source)) {
    const type = species[id.slice(0, -1)];
    if (type && /\d$/.test(id)) tree(models, id, type);
    if (/^shrub\d$/.test(id)) {
      models[id] = { ...model, distant: { from: 85, model: id + 'Far' } };
      models[id + 'Far'] = lighter(model, { every: 5, grow: 1.75 });
    }
    if (id.startsWith('grove') && !id.endsWith('Far')) {
      // The light grove has a side and a cap per tree. Keep the centre
      // and opposite edges, spreading the crowns over the same ground.
      const light = source[id + 'Far'] ?? model;
      models[id] = { parts: light.parts.filter((_, i) => i < 2 || i >= 6).map(p => ({
        ...p, size: [p.size[0] * (p.tilt > 0 ? 1.2 : 1), p.size[1] * 1.27, 1],
      })) };
      delete models[id + 'Far'];
    }
  }
  return models;
}

// Tiles.list groups by model using a stable sort. Keep neighbouring poses
// adjacent within each run so a frustum edge cuts fewer holes in the run.
export function groupPlants(tiles) {
  const strip = p => Math.floor(p.at[1] / 32);
  for (const plants of tiles.plants.values()) {
    plants.sort((a, b) => strip(a) - strip(b) || a.at[0] - b.at[0]);
  }
}
