const MIB = 1024 * 1024;
const MAX_SHELL_CORNERS = 6000000;
// Hash and priority together determine the winning materials and model
// parts. Snapshot them once so a later mutation of the caller's scene
// cannot change what the validated library claims to contain.
export function sceneCheck({ seed, packs }) {
  const resources = packs.map(({ sha256, priority }) => ({ sha256, priority }))
    .sort((a, b) => a.priority - b.priority || (a.sha256 < b.sha256 ? -1 : a.sha256 > b.sha256 ? 1 : 0));
  return revision => {
    if (revision.worldSeed !== seed || !resources.some(p => p.sha256 === revision.packHash) ||
        revision.colorHash && !resources.some(p => p.sha256 === revision.colorHash) ||
        revision.sources?.length !== resources.length ||
        revision.sources.some(({ sha256, priority }, i) => resources[i].sha256 !== sha256 || resources[i].priority !== priority))
      throw new Error('Architecture revision requires a matching scene load');
  };
}

const budgets = {
  medium: {
    near: [90000, 128], middle: [24000, 64], far: [9000, 0], overview: [3000, 0],
    corners: 1250000, bytes: 40 * MIB, radius: 1,
  },
  ultra: {
    near: [144000, 256], middle: [42000, 128], far: [12000, 0], overview: [6000, 0],
    corners: 1900000, bytes: 56 * MIB, radius: 3,
  },
};

export function buildingBudget(tier = 'medium') {
  if (!Object.hasOwn(budgets, tier)) throw new RangeError('Unknown building tier');
  const { corners, bytes, radius, ...levels } = budgets[tier];
  const bins = {};
  for (const [level, [limit, poses]] of Object.entries(levels)) {
    const contacts = level === 'overview' ? 0 : 2048;
    bins[level] = { corners: limit, poses, contacts, bytes: 28 * limit + 36 * contacts };
  }
  return { bins, corners, bytes, peakBytes: bytes * 2, radius };
}

export class BuildingBudgetError extends RangeError {
  constructor(resource, required, limit, id) {
    super(`Building ${resource} for ${id} requires ${required}, limit ${limit}`);
    this.name = 'BuildingBudgetError';
    Object.assign(this, { resource, required, limit, id });
  }
}

export function admit(resource, used, limit, id) {
  if (!Number.isSafeInteger(used) || used < 0 || !Number.isSafeInteger(limit) || limit < 0)
    throw new TypeError('Expected finite whole building costs and limits');
  if (used > limit) throw new BuildingBudgetError(resource, used, limit, id);
}

const totalRanges = c => c.ranges.ground + c.ranges.building + c.ranges.model + c.ranges.foliage;

function fragment(owner, job, bin, poseLimit) {
  const { city, mandatory } = owner;
  const overview = job.overview;
  const make = (members, limit, poses) => city.geometry(job.namespace, { members, overview, limit, poseLimit: poses, reuse: true });
  const all = (detail, reduction) => new Map(bin.members.map(m => [m.key, { detail: detail ?? m.detail, reduction }]));
  const shell = all('far', 10);
  if (overview) {
    // Spend on the outline before landmarks. Every pass is a complete
    // replacement, retaining all parents and their original pick records.
    let best;
    for (const tolerance of [0, 0.75, 1.5, 2.5, 4, 6]) {
      const geometry = city.geometry(job.namespace, { members: shell, overview, limit: MAX_SHELL_CORNERS,
        poseLimit: 0, overviewTolerance: tolerance, landmarks: tolerance === 0 });
      if (!tolerance) {
        const plain = geometry.meshes.filter(m => !m.id.endsWith('/chimneys') && !m.id.endsWith('/equipment'));
        const mandatory = plain.reduce((sum, m) => sum + m.indices.length, 0);
        if (geometry.corners <= bin.limit) return { members: shell, geometry, mandatory };
        geometry.meshes = plain;
        geometry.corners = mandatory;
      }
      if (!best || geometry.corners < best.corners) best = geometry;
      if (best.corners <= bin.limit) break;
    }
    return { members: shell, geometry: best, mandatory: best.corners };
  }
  const key = JSON.stringify([overview, ...shell.keys()]);
  let base;
  const shells = () => base ??= make(shell, MAX_SHELL_CORNERS, 0);
  if (!mandatory.has(key)) mandatory.set(key, shells().corners);
  const corners = mandatory.get(key);
  const ready = (members, geometry) => ({ members, geometry, mandatory: corners });
  // Fragments share a single absolute bin ceiling. A large mandatory piece
  // can borrow an unused share from a second owner during final admission.
  if (corners >= bin.limit) return ready(shell, shells());
  function tryBuild(members) {
    try { return ready(members, make(members, bin.limit, poseLimit)); }
    catch (error) {
      if (error?.code !== 'MAP3D_GEOMETRY_LIMIT' && error?.name !== 'GeometryLimitError') throw error;
      return undefined;
    }
  }
  // An admission failure may only remove optional work. Invalid references,
  // malformed geometry or other errors must reach the caller unmodified.
  const optional = bin.members.some(m => m.detail === 'near') ? [0, 1, 2, 3, 5, 6, 7, 8, 9] : [0, 3, 7, 8, 9];
  for (const stage of optional) {
    const result = tryBuild(all(undefined, stage));
    if (result) return result;
  }
  // A complete lower representation is preferable to a truncated roof or tile.
  // Lower the most distant group first. Keep all the parts of a parent together.
  for (const level of ['middle', 'far']) {
    const members = new Map(bin.members.map(m => [m.key, { detail: m.detail === 'far' ? 'far' : level, reduction: 9 }]));
    const result = tryBuild(members);
    if (result) return result;
  }
  // Fit as many street-facing grids as possible in deterministic priority order.
  const ordered = [...bin.members].sort((a, b) => a.rank - b.rank);
  let lo = 0, hi = ordered.length, best = ready(shell, shells());
  while (lo + 1 < hi) {
    const n = Math.floor((lo + hi) / 2);
    const members = new Map(ordered.map((m, i) => [m.key, { detail: 'far', reduction: i < n ? 9 : 10 }]));
    const result = tryBuild(members);
    if (result) { best = result; lo = n; } else hi = n;
  }
  return best;
}

function assemble(id, pieces) {
  const meshes = [], instances = [];
  for (const { geometry } of pieces) {
    for (const m of geometry.meshes) meshes.push(m);
    for (const item of geometry.instances) instances.push(item);
  }
  return { id, meshes, instances };
}

// Each worker has a single immutable material library. Cache just the packed
// light bytes and their exact structural inputs, independent of decorative
// detail, transfer ownership and the order in which requests arrive.
function lightCache(materials, pack) {
  const cache = new Map();
  let bytes = 0;
  const solid = b => [b.key, b.part, b.outer, b.holes, b.base, b.foot, b.levels,
    b.height, b.wallHeight, b.minHeight, b.roof, b.layout.wallMaterial];
  return {
    get bytes() { return bytes; },
    clear() { cache.clear(); bytes = 0; },
    read(city, { id, lightBounds, entries, neighbours }) {
      if (!lightBounds) return {};
      const key = JSON.stringify([lightBounds, entries.map(solid), neighbours.map(solid)]);
      const hit = cache.get(key);
      if (hit) {
        cache.delete(key);
        cache.set(key, hit);
        return { light: hit.light, lightCached: true };
      }
      const light = pack(city.light(lightBounds, { materials }), id);
      const size = 2 * key.length + (light?.bytes.length ?? 0);
      cache.set(key, { light, size });
      bytes += size;
      while (bytes > 12 * MIB || cache.size > 64) {
        const oldest = cache.keys().next().value;
        bytes -= cache.get(oldest).size;
        cache.delete(oldest);
      }
      return { light, lightCached: false };
    },
  };
}

/** A synchronous builder for either a worker or the application thread.
 * It knows the scene's final material bank but never needs the classification program. */
export function makeBuilder({ Buildings, scene, meter, encodeTile, packLight }) {
  if (typeof Buildings !== 'function') throw new TypeError('Expected a building geometry constructor');
  const checkScene = sceneCheck(scene);
  const lighting = lightCache(meter.materials, packLight);
  const seed = scene.seed;
  // Keep just the last detail for each part. Several small neighbours may
  // alternate on the same worker, so retain recent owners under shared caps.
  const recent = new Map();
  let retained = 0, characters = 0;
  function take(id) {
    const stored = recent.get(id);
    if (stored) {
      recent.delete(id);
      retained -= stored.corners;
      characters -= stored.key.length;
    }
    return stored;
  }
  function remember(id, owner, corners) {
    owner.corners = corners;
    if (corners > 240000 || owner.key.length > 4 * MIB) return;
    recent.set(id, owner);
    retained += corners;
    characters += owner.key.length;
    while (retained > 240000 || characters > 4 * MIB || recent.size > 16) take(recent.keys().next().value);
  }
  let live = true;
  return {
    sharedModelBytes: meter.sharedModelBytes,
    get lightCacheBytes() { return lighting.bytes; },
    get cachedCorners() { return retained; },
    dispose() {
      live = false;
      recent.clear();
      retained = characters = 0;
      lighting.clear();
      meter.dispose();
    },
    build(job) {
      if (!live) throw new Error('Building builder disposed');
      const { id, revision, generation, bins } = job;
      checkScene(revision);
      const start = performance.now();
      const previous = !job.overview && take(id);
      // Exact content covers structured clones and changed data within a release.
      const key = job.overview ? '' : JSON.stringify([job.namespace, revision.profile, job.entries, job.neighbours]);
      const owner = previous && previous.key === key ? previous : {
        key, mandatory: new Map(),
        city: new Buildings({ buildings: job.entries, neighbours: job.neighbours }, undefined, { seed, profile: revision.profile }),
      };
      const pieces = bins.map(bin => fragment(owner, job, bin, bin.poseLimit));
      const generated = performance.now();
      const { light, lightCached } = lighting.read(owner.city, job);
      const lit = performance.now();
      function measure(parts) {
        const packed = encodeTile(assemble(id, parts), false, light);
        const { cost, parts: charges } = parts.length > 1
          ? meter.measureParts(packed, parts.map(({ geometry: g }) => [g.meshes.length, g.instances.length]))
          : { cost: meter.measure(packed) };
        const corners = parts.reduce((sum, p) => sum + p.geometry.corners, 0);
        if (cost.logicalCorners !== corners) throw new Error('Incorrect building geometry accounting in ' + id);
        return { packed, cost, charges };
      }
      let tile = measure(pieces), cacheCharge = tile.cost.logicalCorners;
      if (pieces.some(p => p.geometry.instances.length)) {
        const expanded = pieces.map((p, i) => p.geometry.instances.length ? fragment(owner, job, bins[i], 0) : p);
        const plain = measure(expanded);
        cacheCharge = Math.max(cacheCharge, plain.cost.logicalCorners);
        // Verify suitability in the actual library. Another pack may have
        // consumed the shared model allowance or changed a specialization.
        if (tile.cost.poses !== pieces.reduce((n, p) => n + p.geometry.instances.length, 0) ||
            totalRanges(tile.cost) > totalRanges(plain.cost) || tile.cost.gpuBytes >= plain.cost.gpuBytes) {
          tile = plain;
          pieces.splice(0, pieces.length, ...expanded);
        }
      }
      const accounting = pieces.map(({ geometry, mandatory, members }, i) => {
        const bin = bins[i];
        const cost = tile.charges?.[i] ?? tile.cost;
        if (cost.logicalCorners !== geometry.corners) throw new Error('Incorrect building geometry accounting in ' + bin.id);
        return { id: bin.id, detail: bin.detail, limit: bin.limit, capacity: bin.capacity, promoted: bin.promoted,
          mandatory, corners: cost.logicalCorners, contacts: cost.contacts, poses: cost.poses, bytes: cost.gpuBytes,
          selection: [...members].map(([key, value]) => ({ key, ...value })) };
      });
      if (!job.overview) remember(id, owner, cacheCharge);
      return { id, owner: job.owner, generation, revision, packed: tile.packed, cost: tile.cost, accounting, lightCached,
        timings: { geometry: generated - start, lighting: lit - generated, packing: performance.now() - lit } };
    },
  };
}
