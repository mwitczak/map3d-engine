import { DENSE } from './tiles.js';

function range(rings, height, { cell, west, south, columns, rows }) {
  let low = Infinity, high = -Infinity;
  function sample(x, y) {
    const z = height(x, y);
    low = Math.min(low, z);
    high = Math.max(high, z);
  }
  for (const ring of rings) for (let i = 0; i < ring.length; i++) {
    const [x, y] = ring[i], [u, v] = ring.at(i - 1);
    sample(x, y);
    const cuts = (a, b, start, count) => {
      const first = Math.max(0, Math.ceil((Math.min(a, b) - start) / cell));
      const last = Math.min(count - 1, Math.floor((Math.max(a, b) - start) / cell));
      if (a === b) return;
      for (let k = first; k <= last; k++) {
        const t = (start + k * cell - a) / (b - a);
        sample(x + t * (u - x), y + t * (v - y));
      }
    };
    cuts(x, u, west, columns);
    cuts(y, v, south, rows);
    cuts(x + y, u + v, west + south, columns + rows - 1);
  }
  return { low, high };
}

export function foundations(buildings, height, field) {
  for (const b of buildings) {
    const { low, high } = range([b.outer, ...(b.holes ?? [])], height, field);
    const lift = b.base ?? 0;
    b.evidence.baseCm = Math.ceil(high * 100);
    b.evidence.footCm = Math.floor(low * 100) - 100;
    b.base = b.evidence.baseCm / 100 + lift;
    b.foot = lift ? b.base : b.evidence.footCm / 100;
  }
}

export function terrainPose({ clearTerrain, orbitPose }, orbit, height) {
  const [x, y] = orbit.target;
  const pose = orbitPose({ ...orbit, target: [x, y, height(x, y) + 3] });
  return clearTerrain(pose, height, { clearance: 2, radius: 1 });
}

export function visibleHit(hit, { origin }, height, field) {
  if (!hit) return;
  if (!field) return hit.point[2] >= 0 ? hit : undefined;
  const [x, y, z] = origin, [u, v, w] = hit.point;
  const dx = u - x, dy = v - y, length2 = dx * dx + dy * dy;
  const gap = (a, b) => {
    const t = length2 ? ((a - x) * dx + (b - y) * dy) / length2 : 1;
    return z + (w - z) * t - height(a, b);
  };
  if (range([[[x, y], [u, v]]], gap, field).low >= -0.01) return hit;
}

function waterways(kit, ways, reach, bounds) {
  const index = new kit.SpatialIndex(64);
  for (const { line, width } of ways) for (let i = 1; i < line.length; i++) {
    const [x, y] = line[i - 1], [u, v] = line[i];
    const radius = width / 2, pad = radius + reach;
    const box = [Math.min(x, u) - pad, Math.min(y, v) - pad, Math.max(x, u) + pad, Math.max(y, v) + pad];
    if (box[2] < bounds[0] || box[3] < bounds[1] || box[0] > bounds[2] || box[1] > bounds[3]) continue;
    const dx = u - x, dy = v - y;
    if (dx || dy) index.add({ x, y, dx, dy, radius }, box);
  }
  return index;
}

function drain(values, edges) {
  const done = new Uint8Array(values.length);
  const order = [...edges.keys()].sort((a, b) => values[a] - values[b]);
  for (const start of order) {
    if (done[start]) continue;
    const stack = [start];
    while (stack.length) {
      const i = stack.pop();
      if (done[i]) continue;
      done[i] = 1;
      values[i] = values[start];
      if (edges[i]) for (const j of edges[i]) if (!done[j]) stack.push(j);
    }
  }
}

// Updates the input height field, including grid corners just beyond the shore.
export function waterField({ kit, osm }, city, elements, field) {
  const water = city.areas.filter(a => a.kind === 'water');
  if (!field || (!water.length && !city.waterways.length)) return field;
  const { columns, rows, west, south, cell } = field;
  const height = osm.terrainHeight(field, { triangles: true });
  const diagonal = cell * Math.SQRT2 + 0.001, blend = cell * 2, reach = diagonal + blend;
  const box = [west, south, west + cell * (columns - 1), south + cell * (rows - 1)];
  const lines = waterways(kit, city.waterways, reach, box);
  const banks = new kit.SpatialIndex(64);
  for (const { outer, holes = [], key } of water) {
    const rings = [outer, ...holes];
    const source = (key[0] === 'w' ? 'way/' : 'relation/') + key.slice(1).split('_')[0];
    const tags = elements.get(source)?.tags ?? {};
    const [x, y, u, v] = kit.bounds(outer);
    const flowing = tags.waterway === 'riverbank' || ['river', 'stream', 'canal', 'tidal_channel'].includes(tags.water);
    const channels = flowing ? lines.query([x, y, u, v]) : [];
    const { low } = range(rings, height, field);
    const ele = osm.parseMeasure(tags.ele);
    const level = Math.min(low, kit.lakeLevel(ele === undefined ? undefined : ele - field.level, low, undefined, 2));
    const bank = kit.lakeBank({ outline: [rings], level }, height, reach);
    if (bank) banks.add({ bank, channels, count: rings.reduce((n, ring) => n + ring.length, 0) },
      [x - reach, y - reach, u + reach, v + reach]);
  }

  const values = field.values.slice(), edges = new Array(values.length);
  const link = (a, b) => (edges[a] ??= new Set()).add(b);
  const flows = new Array(values.length);
  let work = 0;
  for (let i = 0; i < values.length; i++) {
    const x = west + i % columns * cell, y = south + Math.floor(i / columns) * cell;
    let distance = reach, level = values[i], channels;
    for (const item of banks.near(x, y)) {
      if ((work += item.count) > 40000000) throw new Error(DENSE);
      const d = item.bank.distance(x, y);
      if (d >= reach) continue;
      if (d < distance) {
        distance = d;
        level = item.bank.level;
        channels = item.channels;
      }
      if (!item.channels.length && d <= diagonal) {
        item.first ??= i;
        link(item.first, i);
        link(i, item.first);
      }
    }
    const wide = channels?.length;
    const candidates = wide ? channels : lines.near(x, y);
    if ((work += candidates.length) > 40000000) throw new Error(DENSE);
    let nearest = Infinity, course;
    for (const segment of candidates) {
      const { x: a, y: b, dx, dy, radius } = segment;
      const t = kit.clamp(((x - a) * dx + (y - b) * dy) / (dx * dx + dy * dy));
      const px = a + t * dx, py = b + t * dy;
      const d = Math.hypot(x - px, y - py) - radius;
      if (d <= diagonal) (flows[i] ??= []).push(segment);
      if (d < nearest && (wide || d < distance)) {
        nearest = d;
        course = segment;
        level = Math.min(values[i], height(px, py));
      }
    }
    distance = Math.min(distance, nearest);
    if (wide && distance <= diagonal && nearest > diagonal && course) (flows[i] ??= []).push(course);
    if (distance < reach) values[i] = kit.bankHeight([{ level, distance: () => distance }], x, y, values[i], diagonal, blend);
  }
  for (let i = 0; i < flows.length; i++) if (flows[i]) {
    const join = (j, delta) => {
      if (!flows[j]) return;
      if (delta >= 0) link(i, j);
      if (delta <= 0) link(j, i);
    };
    for (const { dx, dy } of flows[i]) {
      if (i % columns) join(i - 1, -dx);
      if (i % columns < columns - 1) join(i + 1, dx);
      join(i - columns, -dy);
      join(i + columns, dy);
    }
  }
  drain(values, edges);
  return { ...field, values };
}
