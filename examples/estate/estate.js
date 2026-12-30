import { flatGround, Furniture, Land, Streets, Tracks } from '@map3d/city';
import { bounds, mix, Obstacles, polyline, random, SpatialIndex } from '@map3d/kit';
import { furnitureStyle, land, TREE } from '../city/pack.js';
import { district } from './blocks.js';
import { broadleaf, cars, conifers, pack } from './pack.js';
import { skyline } from './skyline.js';
import { phoneInstances } from './phone.js';

const cover = {
  ...land, terrain: 'meadow',
  order: ['water', 'pavement', 'playground', 'pitch', 'parking', 'yard', 'forest', 'wetland',
    'scrub', 'garden', 'grass', 'park', 'meadow'],
  cover: { ...land.cover, playground: 'rubber', pitch: 'court', scrub: 'hedge', wetland: 'forest' },
};

function index(features) {
  const items = new SpatialIndex(100);
  for (const f of features) items.add(f, bounds(f.line ?? f.outer ?? [f.at]));
  return items;
}

function plant(data, blocks, tileAt, seed) {
  const occupied = new Obstacles(), pick = random(seed);
  for (const b of blocks.entries) occupied.area([b.outer, ...(b.holes ?? [])]);
  for (const t of data.tracks) occupied.line(t.line, 4);
  const choose = list => list[Math.floor(pick() * list.length)];
  // Only the two close shots need the densest crowns and wheels.
  const close = (x, y) => Math.min(Math.hypot(x + 370, y + 131), Math.hypot(x - 50, y + 80)) < 115;
  for (const [i, [x, y, conifer]] of data.trees.entries()) {
    const species = choose(conifer ? conifers : broadleaf);
    const suffix = close(x, y) ? '' : Math.hypot(x, y) < 510 ? '/1' : '/2';
    const h = (9 + pick() * 9) / TREE, w = h * (0.74 + pick() * 0.3);
    tileAt(x, y).instances.push({ id: 'tree/' + i, model: species + suffix, at: [x, y, 0],
      yaw: pick() * 2 * Math.PI, scale: [w, w, h], variation: 0.08 });
    occupied.circle([x, y], 0.8);
  }
  for (const [i, [x, y, yaw]] of data.cars.entries()) {
    const model = 'car-' + choose(cars) + (close(x, y) ? '' : '-far');
    tileAt(x, y).instances.push({ id: 'car/' + i, model, at: [x, y, 0], yaw, scale: [1, 1, 1], variation: 0 });
    occupied.circle([x, y], 2.2);
  }
  // The paths to individual porches are only known after fitting the bays.
  const access = new Obstacles();
  for (const p of blocks.paths) access.line(p.line, p.width);
  for (const lamp of blocks.lamps) access.circle(lamp.at, 0.55);
  const barriers = [];
  for (const [a, b] of data.hedges) {
    let clear = true;
    for (let j = 0; j <= 6; j++)
      if (!access.free(mix(a[0], b[0], j / 6), mix(a[1], b[1], j / 6), 1)) clear = false;
    if (!clear) continue;
    barriers.push({ kind: 'hedge', line: [a, b], width: 0.94, height: 0.7 + pick() * 0.28 });
    occupied.line([a, b], 1);
  }
  for (const [i, [x, y]] of data.shrubs.entries()) {
    if (!access.free(x, y, 1.25)) continue;
    const w = 0.34 + pick() * 0.1;
    tileAt(x, y).instances.push({ id: 'shrub/' + i, model: choose(['shrub1', 'shrub2']), at: [x, y, 0],
      yaw: pick() * 2 * Math.PI, scale: [w, w, w * 0.83], variation: 0.12 });
    occupied.circle([x, y], 0.9);
  }
  for (const [i, [x, y]] of data.saplings.entries()) {
    if (!access.free(x, y, 3.5)) continue;
    const model = choose(broadleaf) + (close(x, y) ? '/1' : '/2'), h = (9 + pick() * 6) / TREE;
    tileAt(x, y).instances.push({ id: 'sapling/' + i, model, at: [x, y, 0],
      yaw: pick() * 2 * Math.PI, scale: [h, h, h], variation: 0.12 });
    occupied.circle([x, y], 1);
  }
  for (const [model, sites] of [['slide', data.slides], ['swing', data.swings]]) {
    for (const [i, [x, y, yaw]] of sites.entries()) {
      tileAt(x, y).instances.push({ id: model + '/' + i, model, at: [x, y, 0], yaw, scale: [1, 1, 1], variation: 0 });
      occupied.circle([x, y], 3.4);
    }
  }
  return { barriers, free: ([x, y]) => occupied.free(x, y, 0.45) };
}

export async function estate(data, seed, compact = false, phone = compact) {
  const { half } = data, size = 2 * half / 3;
  const sheets = Array.from({ length: 9 }, (_, i) => ({
    id: 'estate/' + i, x: (i % 3 - 1) * size, y: (Math.floor(i / 3) - 1) * size,
    members: new Map(), meshes: [], instances: [],
  }));
  const cell = v => Math.max(0, Math.min(2, Math.floor((v + half) / size)));
  const tileAt = (x, y) => sheets[cell(x) + 3 * cell(y)];
  const blocks = await district(data, seed, tileAt, compact);
  const { barriers, free } = plant(data, blocks, tileAt, seed);
  const streets = index(data.streets), crossings = index(data.crossings), areas = index(data.areas);
  const paths = index(data.paths.concat(blocks.paths));
  const tracks = new Tracks({ tracks: data.tracks }, pack.rail);
  const streetFurniture = {
    lamps: data.lamps.map(at => ({ at, style: 'park' })).concat(blocks.lamps),
    benches: data.benches.map(at => ({ at })), tracks: data.tracks, barriers,
  };
  skyline(half, tileAt, seed, compact);

  function* tiles() {
    // Drop each sheet's geometry once the viewer has uploaded it.
    while (sheets.length) {
      const { id, x, y, members, meshes, instances, light } = sheets.shift();
      const r = size / 2, margin = 80;
      const ground = flatGround([x - r, y - r], [x + r, y + r]);
      const nearby = list => list.near(x, y, r + margin);
      const detail = y === 0 && x <= 0 ? 'near' : 'far';
      const terrain = new Land({ areas: areas.near(x, y, r) }, cover, { seed });
      const roads = nearby(streets);
      const network = new Streets({ streets: roads, paths: nearby(paths), crossings: nearby(crossings) }, pack.streets);
      const furniture = new Furniture({ ...streetFurniture, streets: roads }, furnitureStyle);
      meshes.push(...terrain.meshes(id + '/land', { ground }),
        ...network.meshes(id + '/roads', { ground, margin, detail }),
        ...furniture.meshes(id + '/gardens', { ground }),
        ...blocks.buildings.meshes(id + '/blocks', { members }));
      instances.push(...furniture.instances(id + '/street', { ground, free }));
      if (x <= 0) {
        meshes.push(...tracks.meshes(id + '/tram', { ground }));
        instances.push(...tracks.masts(id + '/wire', { ground, free }));
      }
      if (compact) phoneInstances(instances, phone ? id : undefined);
      if (phone) {
        for (const mesh of meshes) if (!mesh.id.startsWith(id + '/')) mesh.id = id + '/roof/' + mesh.id;
      } else instances.sort((a, b) => a.model < b.model ? -1 : a.model > b.model ? 1 : 0);
      yield { id, meshes, instances, light };
    }
  }
  const line = data.tracks[0].line;
  const route = polyline(line.slice(line.findIndex(p => p[1] < -90)));
  return { packs: blocks.packs, tiles: tiles(), route };
}
