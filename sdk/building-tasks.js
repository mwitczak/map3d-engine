import {
  boxDistance, buildingDetail, buildingOverview, cellBox, compare, coordinate, expand, freeze, overlap, union, visible,
} from './building-view.js';

const ranks = ['near', 'middle', 'far', 'overview'];
const pair = cell => Array.isArray(cell) && cell.length === 2 && cell.every(Number.isSafeInteger);
const byId = (a, b) => compare(a.id, b.id);
const lightProxies = new WeakMap(), divisions = new WeakMap();
// The city uses a 56 m light horizon and an 8 m sampling margin. The
// occupied-cell comparison in the stream tests guards this shared halo.
const LIGHT_HALO = 64;

// Keep a single 600 m owner, request and commit for a dense district, but
// allow up to four buffers within that owner. Cut on the accounting lines
// closest to its centre. No bin gains an additional fragment or loses budget.
function denseOwners(release) {
  if (!divisions.has(release)) {
    const sizes = new Map(), cuts = new Map();
    for (const { pick: { owner } } of release.items) {
      const key = coordinate(owner);
      const size = (sizes.get(key) ?? 0) + 1;
      sizes.set(key, size);
      if (size === 128) cuts.set(key, owner.map(n => Math.round(n * 600 / 256)));
    }
    divisions.set(release, cuts);
  }
  return divisions.get(release);
}

function dependencies(release, grid, cells) {
  if (!cells.length) return;
  const { originCm } = release.revision;
  const area = union(cellBox(cells[0], grid, originCm), cellBox(cells.at(-1), grid, originCm));
  const known = new Set(cells.map(coordinate));
  for (const { extent } of release.items) {
    const [x0, y0, x1, y1] = extent.bounds;
    if (Math.max(x1 - x0, y1 - y0) < grid / 2 || !overlap(area, extent.bounds)) continue;
    const cell = grid === 256 ? extent.bin : extent.owner;
    if (!known.has(coordinate(cell))) {
      known.add(coordinate(cell));
      cells.push(cell);
    }
  }
}

function lightProxy(b) {
  // A geometry worker needs neighbouring solids, their tops and their winning
  // wall colour. Never send another owner's openings or attachment recipes.
  if (lightProxies.has(b)) return lightProxies.get(b);
  const proxy = { ...b, layout: { ...b.layout, attachments: [], faces: b.layout.faces.map(f =>
    ({ ...f, bands: [], coveredIntervals: [], obstructions: [] })) } };
  if (Object.isFrozen(b)) lightProxies.set(b, freeze(proxy));
  return proxy;
}

function cellsAround(focus, origin, grid, radius) {
  if (!Number.isInteger(radius) || radius < 0 || radius > 15) throw new RangeError('Expected owner radius 0..15');
  const bounds = cellBox([0, 0], grid, origin);
  const x = Math.floor((focus[0] - bounds[0]) / grid), y = Math.floor((focus[1] - bounds[1]) / grid);
  const cells = [];
  for (let i = -radius; i <= radius; i++) for (let j = -radius; j <= radius; j++) cells.push([x + i, y + j]);
  return cells;
}

function partition(bin, config, focus, history) {
  const distance = boxDistance(focus, bin.bounds);
  const planned = distance <= 96 ? 0 : distance <= 316 ? 1 : 2;
  let rank = 3;
  for (const piece of bin.pieces) {
    if (piece.overview) continue;
    for (const group of piece.groups) {
      group.detail = buildingDetail(boxDistance(focus, group.bounds), history.get(group.key));
      rank = Math.min(rank, ranks.indexOf(group.detail));
    }
  }
  bin.promoted = rank < planned;
  bin.detail = ranks[rank === 3 ? 3 : Math.min(rank, planned)];
  const capacity = config.budget.bins[bin.detail];
  const limit = Math.min(config.binLimit, capacity.corners);
  // Remainders go to the last owner in stable geographic order. Fragment
  // allowances always sum to the common limit, even across a four-way split.
  const pieces = bin.pieces;
  const total = pieces.reduce((n, p) => n + p.weight, 0);
  let weight = 0, spent = 0, poses = 0;
  for (const piece of pieces) {
    weight += piece.weight;
    const available = Math.floor(limit * weight / total);
    const modelCount = config.instancing ? Math.floor(capacity.poses * weight / total) : 0;
    piece.request = { id: bin.id, limit: available - spent, capacity: limit,
      poseLimit: modelCount - poses, detail: bin.detail, promoted: bin.promoted,
      members: piece.groups.map(g => g.choices[g.detail]) };
    spent = available;
    poses = modelCount;
  }
}

// Ownership, cross-edge neighbours, grade, fragments and light coverage are
// independent of the focus while regular cells and visible parents agree.
// Retain a single schedule per stream. Always intersect the current frustum.
function schedule(release, view, config) {
  const { grid, namespace, budget } = config;
  const { originCm } = release.revision;
  const { focus = [0, 0], overview, radius = grid === 256 ? budget.radius : 1, lighting = true } = view;
  if (!Array.isArray(focus) || ![2, 3].includes(focus.length) || !focus.every(Number.isFinite) || typeof lighting !== 'boolean')
    throw new TypeError('Expected a finite focus and boolean lighting');
  const cells = view.owners ?? (overview && view.radius === undefined ? [] : cellsAround(focus, originCm, grid, radius));
  if (!Array.isArray(cells) || !cells.every(pair) || cells.length > 1024) throw new TypeError('Expected up to 1024 owner cells');
  const cacheable = Object.isFrozen(release);
  const key = cacheable && JSON.stringify([lighting, !!view.owners, !!overview, cells]);
  const last = cacheable && config.schedule;
  const same = last && last.release === release && last.key === key;
  if (same && !overview) return last;
  // An explicit owner list is exact. A generated ring also retains large
  // buildings reaching into it, with their original owners and charges.
  if (!view.owners) dependencies(release, grid, cells);
  if (cells.length > 1024) throw new RangeError('Dependencies exceed 1024 owner cells');
  const local = new Set(cells.map(coordinate));
  const cuts = grid === 600 ? denseOwners(release) : undefined;
  if (local.size !== cells.length) throw new RangeError('Duplicate requested owner');
  const owners = new Map(), bins = new Map();
  let bottom = 0, top = 0;
  if (overview) for (const { pick } of release.items) {
    bottom = Math.min(bottom, pick.bottom);
    top = Math.max(top, pick.top);
  }
  const cover = overview && buildingOverview(overview.camera, overview.aspect, {
    ground: overview.ground ?? bottom, top: Math.max(top, overview.ground ?? bottom),
    maxDistance: overview.maxDistance, originCm,
  });
  const horizon = cover ? release.items.filter(({ pick, extent }) =>
    (local.size && local.has(coordinate(grid === 256 ? pick.bin : pick.owner))) || visible(cover, extent.bounds)) : undefined;
  if (same && horizon && horizon.length === last.horizon.length && horizon.every((item, i) => item === last.horizon[i]))
    return { ...last, cover };
  config.schedule = undefined;
  const register = (cell, far, cut, quadrant) => {
    const owner = namespace + '/' + (far ? 'overview' : grid) + '/' + cell.join('/');
    const id = quadrant ? owner + '/' + quadrant.join('') : owner;
    if (!owners.has(id)) {
      const bounds = cellBox(cell, far ? 1024 : grid, originCm);
      if (cut) for (let i = 0; i < 2; ++i) bounds[quadrant[i] ? i : i + 2] = cut[i] * 256 - originCm[i] / 100;
      owners.set(id, { id, owner, overview: far, pieces: new Map(), records: [], entries: [], bounds });
    }
    return owners.get(id);
  };
  if (lighting) for (const cell of cells) {
    const cut = cuts?.get(coordinate(cell));
    if (cut) for (const q of [[0, 0], [1, 0], [0, 1], [1, 1]]) register(cell, false, cut, q);
    else register(cell, false);
  }
  for (const { entry, pick, extent } of horizon ?? release.items) {
    const cell = grid === 256 ? pick.bin : pick.owner;
    const distant = !local.size || !local.has(coordinate(cell));
    if (distant && !cover) continue;
    const cut = distant ? undefined : cuts?.get(coordinate(cell));
    const quadrant = cut?.map((value, i) => Number(pick.bin[i] >= value));
    const owner = register(distant ? pick.bin.map(n => Math.floor(n / 4)) : cell, distant, cut, quadrant);
    owner.entries.push(entry);
    const id = coordinate(pick.bin);
    if (!bins.has(id)) bins.set(id, { id, bounds: cellBox(pick.bin, 256, originCm), fragments: new Map() });
    const bin = bins.get(id);
    if (!bin.fragments.has(owner.id)) {
      const piece = { id: owner.id, overview: distant, members: new Map(), weight: 0 };
      bin.fragments.set(owner.id, piece);
      owner.pieces.set(id, piece);
    }
    const piece = bin.fragments.get(owner.id);
    const parent = entry.key;
    if (!piece.members.has(parent)) {
      const choices = {};
      for (const [rank, detail] of ['near', 'middle', 'far'].entries())
        choices[detail] = Object.freeze({ key: parent, detail, rank });
      piece.members.set(parent, { key: parent, bounds: extent.bounds, choices, detail: 'far' });
    }
    const record = { ...pick, tile: owner.id, overview: distant, path: namespace + '/' + parent + '/' + pick.part };
    owner.records.push({ record, group: piece.members.get(parent) });
    const walls = entry.outer.length + entry.holes.reduce((n, hole) => n + hole.length, 0);
    piece.weight += walls * (distant ? 1 : 1 + Math.min(entry.levels, entry.layout.maxRows));
  }
  const partitions = [];
  for (const { id, bounds, fragments } of bins.values()) {
    const pieces = [...fragments.values()].sort(byId);
    for (const piece of pieces) {
      piece.groups = [...piece.members.values()];
      piece.members = undefined;
    }
    partitions.push({ id, bounds, pieces });
  }
  const selected = [];
  for (const owner of [...owners.values()].sort(byId)) {
    const { id, overview, entries, records, bounds } = owner;
    let lightBounds = !overview && lighting ? bounds : undefined;
    const neighbours = [];
    if (!overview) {
      let reach = lightBounds && expand(bounds, LIGHT_HALO);
      for (const { record } of records) reach = reach ? union(reach, record.bounds) : record.bounds;
      const own = new Set(entries);
      let light;
      for (const item of release.items) {
        if (!overlap(reach, item.pick.box)) continue;
        if (!own.has(item.entry)) neighbours.push(lightProxy(item.entry));
        if (lightBounds && grid === 600) light = light ? union(light, item.pick.box) : item.pick.box;
      }
      // Cells beyond the light halo have no ground. Leave that empty border
      // implicit. The city still samples its full neighbourhood at each edge.
      if (light) {
        const [x0, y0, x1, y1] = expand(light, LIGHT_HALO);
        lightBounds = [Math.max(x0, bounds[0]), Math.max(y0, bounds[1]), Math.min(x1, bounds[2]), Math.min(y1, bounds[3])];
        if (lightBounds[2] - lightBounds[0] < 2.5 || lightBounds[3] - lightBounds[1] < 2.5) lightBounds = undefined;
      }
    }
    if (!entries.length && !neighbours.length) continue;
    const pieces = [...owner.pieces].sort(([x], [y]) => compare(x, y)).map(([, p]) => p);
    selected.push({ id, owner: owner.owner, overview, entries, neighbours, lightBounds, records, pieces });
  }
  const result = { release, key, selected, bins: partitions, cover, horizon };
  if (cacheable) config.schedule = result;
  return result;
}

/** Focus affects detail and visibility only. Whole parent ownership is always
 * computed in the evidence frame before subtraction of the session origin. */
export function tasks(release, view, config, history, generation) {
  const { namespace } = config;
  const { bins, selected, cover } = schedule(release, view, config);
  for (const bin of bins) partition(bin, config, view.focus ?? [0, 0], history);
  const jobs = [];
  for (const { id, owner, overview, entries, neighbours, lightBounds, records, pieces } of selected) {
    const list = pieces.map(p => p.request);
    // A footprint can be closer than its accounting cell. This changes the
    // promotion diagnostic without necessarily changing any geometry.
    // Regular membership is fixed by release and buffer ID. Only a
    // frustum-dependent overview needs to include the selected keys.
    const detailPlanRevision = JSON.stringify([2, id, config.tier, lightBounds, list.map(b =>
      [b.id, b.capacity, b.limit, b.poseLimit, b.detail, overview ? b.members.map(m => m.key) : b.members.map(m => m.rank).join('')])]);
    const revision = { ...release.revision, detailPlanRevision };
    const job = freeze({ id, owner, namespace, generation, revision, entries, neighbours, bins: list, overview, lightBounds });
    // Pin the requested levels before another focus can update this schedule.
    // The survey records themselves can serve every request on the same cells.
    jobs.push({ job, records, requestedLevels: records.map(r => r.group.detail) });
  }
  return { jobs, cover };
}
