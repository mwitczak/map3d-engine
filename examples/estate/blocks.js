import { buildingEntries, buildingSite, compileBuildings, packSource, readBuildingProgram } from '@map3d/engine';
import { manifest, source } from '@map3d/buildings-pl';
import { Buildings } from '@map3d/city';
import { bounds, frame, random, Shapes, SpatialIndex } from '@map3d/kit';
import { pack } from './pack.js';
import { phoneDetail, phonePack } from './phone.js';

const plinth = 0.32, storey = 2.8, margin = 0.25;

function bay(width, role, glass, wallRole) {
  const [w, height, sill] = {
    entrance: [2.05, 2.17, 0.04], stair: [1.35, 1.94, 0.43], door: [1.02, 2.16, 0.04],
    balcony: [2.16, 2.22, 0.05], window: [1.86, 1.46, 0.84],
  }[role];
  return { width, role, wallRole, opening: { width: Math.min(width - 0.36, w), height, sill, surround: 0.06, ...glass } };
}

// Meet the nearest footpath in front of the porch, including short mapped spurs.
function approach(walks, place, count, width) {
  const centre = Math.floor(count / 2);
  let best;
  for (let j = Math.max(0, centre - 2); j <= Math.min(count - 1, centre + 2); j++) {
    const u = margin + (j + 0.5) * width;
    const start = place(u, 0, 0).slice(0, 2), [x, y] = place(u, -2.4, 0);
    const line = [start, [x, y]];
    if (j === centre && !best) best = { j, line, cost: 12 };
    for (const [[a, b], [c, d]] of walks.near(x, y, 12)) {
      const dx = c - a, dy = d - b;
      const t = Math.max(0, Math.min(1, ((x - a) * dx + (y - b) * dy) / (dx * dx + dy * dy || 1)));
      const p = a + t * dx, q = b + t * dy;
      const gap = Math.hypot(p - x, q - y), cost = gap + 0.55 * Math.abs(j - centre);
      if (cost >= (best?.cost ?? 12) || (p - start[0]) * (x - start[0]) + (q - start[1]) * (y - start[1]) < 3) continue;
      best = { j, cost, line: gap < 0.65 ? line : [...line, [p, q]] };
    }
  }
  return best;
}

function slab({ key, north, south, stairs, levels }, main, walks, add) {
  // Follow the canonical exterior from its westernmost vertex. Both banks
  // in the extract run west to east. The gallery runs in reverse.
  const outer = [...south, ...[...north].reverse()];
  if (north[0][0] < south[0][0]) outer.unshift(outer.pop());
  const panelSeed = Number(key.slice(1)), pick = random(panelSeed);
  const wallHeight = plinth + levels * storey;
  const roof = new Shapes(), faces = [];
  function instance(model, at, yaw, width = 1) {
    add.instances.push({ id: key + '/' + model + '/' + add.instances.length, model, at, yaw, scale: [width, 1, 1], variation: 0 });
  }
  for (const [edge, a] of outer.entries()) {
    const b = outer[(edge + 1) % outer.length];
    const i = north.indexOf(b), access = i >= 0 && north[i + 1] === a;
    const rear = south.includes(a) && south.includes(b);
    const bands = [];
    faces.push({ key: 'e' + edge, edge, ring: 0, role: access ? 'street' : rear ? 'rear' : 'end',
      bands, coveredIntervals: [], obstructions: [] });
    if (!access && !rear) continue;

    const dx = b[0] - a[0], dy = b[1] - a[1], yaw = Math.atan2(dy, dx);
    const place = frame([...a, 0], yaw);
    const span = Math.hypot(dx, dy) - 2 * margin, count = Math.max(1, Math.round(span / 3.2));
    const width = span / count;
    const core = access && stairs.includes(i) ? approach(walks, place, count, width) : undefined;
    const ground = [], upper = [];
    for (let j = 0; j < count; ++j) {
      const u = margin + (j + 0.5) * width;
      if (j === core?.j) {
        ground.push(bay(width, 'entrance', { glass: 'landing' }, 'harbour'));
        upper.push(bay(width, 'stair', { glass: 'landing' }, 'harbour'));
        instance('porch', place(u, 0, 0), yaw);
        add.paths.push({ key: key + '/entrance/' + i, line: core.line, kind: 'path', width: 2.6 });
        if (main) add.lamps.push({ at: place(u + 3.1, -3.2, 0).slice(0, 2), style: 'park' });
        roof.box('mist', place, [u, 4.5, wallHeight + 1.24], [5.4, 4.3, 2.5]);
        roof.box('bp.felt', place, [u, 4.5, wallHeight + 2.53], [5.68, 4.58, 0.14]);
        roof.box('railing', place, [u, 2.32, wallHeight + 1.58], [2.5, 0.1, 0.66]);
        continue;
      }
      const glass = { grid: pick() < 0.44 ? 'bp.multi' : 'plain' };
      const balcony = rear && j % 2 === 0;
      const accent = balcony && j % 6 === 2 ? 'mist' : undefined;
      ground.push(bay(width, 'window', glass, accent));
      if (access && j % 3 === 1) upper.push(bay(width, 'door', { glass: pick() < 0.28 ? 'honey' : 'bp.door' }, 'mist'));
      else upper.push(bay(width, balcony ? 'balcony' : 'window', glass, accent));
      if (balcony) for (let k = 1; k < levels; ++k) {
        const screen = main && pick() < 0.18 ? 'mist' : j % 8 === 4 ? 'harbour' : 'porcelain';
        const model = 'balcony-' + screen + (main ? '' : '-far');
        instance(model, place(u, 0, plinth + k * storey), yaw, (width - 0.36) / 3.18);
      }
      if (rear && j % 4 === 2) {
        roof.box('porcelain', place, [u, 3.6, wallHeight + 0.55], [1.6, 0.96, 1.12]);
        roof.box('steel', place, [u, 3.6, wallHeight + 1.16], [1.76, 1.1, 0.12]);
      }
    }
    const fit = { nominalBay: width, margin, repeat: 'once', align: 'center' };
    bands.push({ ...fit, floors: { first: 0, last: 0 }, pattern: ground }, { ...fit, floors: { first: 1 }, pattern: upper });
  }
  add.meshes.push(...roof.meshes(key + '/services'));
  return {
    key, outer, levels, wallHeight, roof: { shape: 'flat' },
    gallery: { side: 'street', depth: 1.55, slab: 'porcelain', rail: 'railing' },
    layout: {
      wallMaterial: 'porcelain', roofMaterial: 'bp.felt', accentMaterial: 'porcelain', seamMaterial: 'mist',
      plinth, storeyHeights: Array(levels).fill(storey), maxRows: levels, panelSeed, faces, attachments: [],
      maximumProjection: 2.4, parapet: 0.38, parapetMaterial: 'porcelain',
    },
  };
}

// A surveyed long wall can be split into several edges the width of a
// gable. Use the axis of the whole footprint to recognise those edges.
function towerWindows({ outer, layout, levels }, { attributes, axisDeg10, longCm, shortCm }) {
  if (levels < 10 || !['apartments', 'residential', 'yes'].includes(attributes.type)) return;
  const axis = axisDeg10 * Math.PI / 1800;
  for (const face of layout.faces) {
    if (face.ring || face.role === 'party') continue;
    const [x, y] = outer[face.edge], [u, v] = outer[(face.edge + 1) % outer.length];
    const along = Math.abs(Math.cos(Math.atan2(v - y, u - x) - axis));
    if (along < 0.75 && longCm > 1.6 * shortCm) continue;
    const glazed = face.bands.filter(b => b.pattern.some(p => p.opening));
    if (glazed.some(({ floors }) => floors.first <= 1 && (floors.last ?? levels) >= levels - 1)) continue;
    if (face.role === 'end') face.role = 'side';
    const ground = glazed.filter(({ floors }) => floors.first === 0 && floors.last === 0);
    face.bands = [...ground, { floors: { first: ground.length ? 1 : 0 }, margin, nominalBay: 3.2, repeat: 'fit', align: 'center',
      pattern: [bay(3.2, 'window', { grid: 'bp.multi' })] }];
  }
}

export async function district(data, seed, tileAt, compact) {
  const regional = source('medium');
  const packs = [regional, await packSource(JSON.stringify(compact ? phonePack() : pack), regional.priority + 1)];
  const site = buildingSite(data, { release: data.date, frame: 'przymorze', registerStatus: 'missing', landStatus: 'missing' });
  const evidence = new Map(site.buildings.map(b => [b.key, b]));
  // A commercial podium can carry a tower. Keep the shopfronts below
  // and use the regional office facade for an otherwise untyped high part.
  for (const b of site.buildings) {
    if (b.parent && b.attributes.type === 'commercial' && b.levels10?.value >= 100)
      b.attributes.partType ??= 'office';
  }
  const program = await readBuildingProgram(manifest('urban', 'medium'), packs);
  let entries;
  try {
    const compiled = await compileBuildings(site, program, seed);
    entries = buildingEntries(site, compiled, { ageing: () => 0.18 });
    entries.forEach((b, i) => towerWindows(b, evidence.get(compiled.plans[i].key)));
  } finally { program.dispose(); }

  const walks = new SpatialIndex();
  for (const { line, kind } of data.paths) if (kind === 'path') {
    for (let i = 1; i < line.length; ++i) {
      const segment = [line[i - 1], line[i]];
      walks.add(segment, bounds(segment));
    }
  }
  // Detail is assigned per parent, even for a tower on a low podium.
  const highest = new Map();
  for (const b of entries) {
    b.layout.maxRows = Math.max(b.levels, b.layout.maxRows);
    if (!highest.has(b.key) || highest.get(b.key).levels < b.levels) highest.set(b.key, b);
  }
  for (const b of highest.values()) {
    const [x0, y0, x1, y1] = bounds(b.outer), x = (x0 + x1) / 2, y = (y0 + y1) / 2;
    const distance = Math.max(Math.abs(x + 50) - 340, Math.abs(y + 60 - 0.27 * x));
    const detail = distance < 190 || b.levels >= 15 ? { detail: 'middle' }
      : { detail: 'far', reduction: distance < 480 || b.levels >= 5 ? 7 : 10 };
    tileAt(x, y).members.set(b.key, compact ? phoneDetail(x, y, distance, b.levels) : detail);
  }
  const paths = [], lamps = [];
  for (const [i, wave] of data.waves.entries()) {
    const [x, y] = wave.north[Math.floor(wave.north.length / 2)], tile = tileAt(x, y);
    entries.push(slab(wave, i === 0, walks, { meshes: tile.meshes, instances: tile.instances, paths, lamps }));
    tile.members.set(wave.key, compact ? { detail: 'middle', reduction: i ? 5 : 2 } : { detail: i ? 'middle' : 'near' });
  }
  const buildings = new Buildings({ buildings: entries }, undefined, { seed });
  if (!compact) tileAt(0, 0).light = buildings.light([-510, -235, 380, 240], { materials: program.materials });
  return { packs, buildings, entries, paths, lamps };
}
