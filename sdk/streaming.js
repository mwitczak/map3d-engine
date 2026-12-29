const DEFAULT_LEVELS = Object.freeze([
  Object.freeze({ name: 'near', maxDistance: 160 }),
  Object.freeze({ name: 'far', maxDistance: Infinity }),
]);

const DEFAULT_BACKOFF_MS = Object.freeze([100, 400, 1600]);
const LIMIT_ERROR_NAMES = new Set([
  'TileVertexLimitError',
  'TileGeometryLimitError',
  'GeometryLimitError',
  'TileBudgetError',
]);
const AGGREGATE_LIMIT_NAMES = new Set([
  'TileVertexLimitError',
  'TileBudgetError',
]);
const TILE_BUDGET_MESSAGES = new Set(['tile buffer budget exceeded', 'too many plants']);

function namedError(error) {
  if (!TILE_BUDGET_MESSAGES.has(error)) return error;
  const named = new RangeError(error);
  named.name = 'TileBudgetError';
  return named;
}

function compareIds(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function nearestFirst(a, b) {
  return a.distance - b.distance || compareIds(a.id, b.id);
}

function isAbortError(error) {
  return error?.name === 'AbortError';
}

function checkFocus(focus) {
  if (!Array.isArray(focus) || (focus.length !== 2 && focus.length !== 3)) {
    throw new TypeError('Expected focus point [x, y] or [x, y, z]');
  }
  const x = focus[0], y = focus[1];
  if (!Number.isFinite(x) || !Number.isFinite(y)) {
    throw new RangeError('Expected finite focus coordinates');
  }
  return [x, y];
}

function normalizeLevels(levels = DEFAULT_LEVELS) {
  if (!Array.isArray(levels) || levels.length === 0) {
    throw new TypeError('Expected non-empty detail levels array');
  }
  const seen = new Set();
  let previousMax = -Infinity;
  return levels.map(level => {
    if (!level || typeof level !== 'object' || typeof level.name !== 'string' || !level.name) {
      throw new TypeError('Expected detail level with non-empty string name');
    }
    if (seen.has(level.name)) {
      throw new Error(`Duplicate detail level name: ${level.name}`);
    }
    seen.add(level.name);
    const { maxDistance } = level;
    if (typeof maxDistance !== 'number' || Number.isNaN(maxDistance) || maxDistance < 0) {
      throw new RangeError(`Expected non-negative maxDistance for level ${level.name}`);
    }
    if (maxDistance <= previousMax) {
      throw new RangeError('Detail level maxDistance values must strictly increase');
    }
    previousMax = maxDistance;
    return { name: level.name, maxDistance };
  });
}

function defaultSleep(ms, signal) {
  if (signal?.aborted) {
    return Promise.reject(new DOMException('Cancelled', 'AbortError'));
  }
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException('Cancelled', 'AbortError'));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function isResultWrapper(value) {
  return Boolean(
    value &&
    typeof value === 'object' &&
    Object.hasOwn(value, 'tile') &&
    !Object.hasOwn(value, 'meshes') &&
    !Object.hasOwn(value, 'instances')
  );
}

/** Orders tiles by distance to their nearest bounding box point, then by tile ID. */
export function tileRing(focus, {
  tileSize = 256,
  radius = 1,
  origin = [0, 0],
  tileId = (cx, cy) => `${cx},${cy}`,
  revision,
} = {}) {
  const [fx, fy] = checkFocus(focus);
  if (!Number.isFinite(tileSize) || tileSize <= 0) {
    throw new RangeError('Expected finite positive tileSize');
  }
  if (!Number.isInteger(radius) || radius < 0) {
    throw new RangeError('Expected non-negative integer radius');
  }
  const [ox, oy] = checkFocus(origin);
  if (typeof tileId !== 'function') {
    throw new TypeError('Expected tileId to be a function');
  }
  if (revision !== undefined && typeof revision !== 'function') {
    throw new TypeError('Expected revision to be a function');
  }
  const baseCx = Math.floor((fx - ox) / tileSize);
  const baseCy = Math.floor((fy - oy) / tileSize);
  const tiles = [];
  for (let dy = -radius; dy <= radius; dy++) {
    for (let dx = -radius; dx <= radius; dx++) {
      const cx = baseCx + dx;
      const cy = baseCy + dy;
      const minX = ox + cx * tileSize;
      const minY = oy + cy * tileSize;
      const maxX = minX + tileSize;
      const maxY = minY + tileSize;
      const distance = Math.hypot(
        Math.max(0, minX - fx, fx - maxX),
        Math.max(0, minY - fy, fy - maxY),
      );
      const id = String(tileId(cx, cy));
      const desc = {
        id,
        coords: [cx, cy],
        bounds: [minX, minY, maxX, maxY],
        center: [minX + tileSize * 0.5, minY + tileSize * 0.5],
        distance,
      };
      if (revision) desc.revision = revision(cx, cy, id);
      tiles.push(desc);
    }
  }
  tiles.sort(nearestFirst);
  return tiles;
}

/** Returns a clamped detail range in metres from feature size and focal scale. */
export function nearReach(featureSize, focalPixels, { min = 120, max = 240 } = {}) {
  if (!Number.isFinite(featureSize) || featureSize < 0) {
    throw new RangeError('Expected finite non-negative featureSize');
  }
  if (!Number.isFinite(focalPixels) || focalPixels < 0) {
    throw new RangeError('Expected finite non-negative focalPixels');
  }
  if (!Number.isFinite(min) || !Number.isFinite(max) || min < 0 || min > max) {
    throw new RangeError('Expected valid min <= max bounds');
  }
  return Math.min(max, Math.max(min, featureSize * focalPixels));
}

function selectNormalizedDetail(distance, currentDetail, normalized, hysteresis, ranks) {
  let idx = currentDetail == null ? -1 : (ranks ? (ranks.get(currentDetail) ?? -1) : normalized.findIndex(l => l.name === currentDetail));
  if (idx < 0) {
    idx = normalized.findIndex(l => distance <= l.maxDistance);
    return (idx >= 0 ? normalized[idx] : normalized[normalized.length - 1]).name;
  }
  while (idx < normalized.length - 1 && distance > normalized[idx].maxDistance + hysteresis) {
    idx++;
  }
  while (idx > 0 && distance <= normalized[idx - 1].maxDistance - hysteresis) {
    idx--;
  }
  return normalized[idx].name;
}

/** Uses symmetric hysteresis around each detail threshold. */
export function selectDetail(distance, currentDetail, levels = DEFAULT_LEVELS, hysteresis = 8) {
  if (!Number.isFinite(distance) || distance < 0) {
    throw new RangeError('Expected finite non-negative distance');
  }
  if (!Number.isFinite(hysteresis) || hysteresis < 0) {
    throw new RangeError('Expected finite non-negative hysteresis');
  }
  return selectNormalizedDetail(distance, currentDetail, normalizeLevels(levels), hysteresis);
}

const CANOPY_RELIEF_BYTES = 524160;

function hasCanopy(foliage) {
  const bytes = foliage instanceof ArrayBuffer ? new Uint8Array(foliage) : new Uint8Array(foliage.buffer, foliage.byteOffset, foliage.byteLength);
  if (bytes.length < 8 || String.fromCharCode(...bytes.subarray(0, 4)) !== 'FOL1') return false;
  const length = new DataView(bytes.buffer, bytes.byteOffset).getUint32(4, true);
  try { return JSON.parse(new TextDecoder().decode(bytes.subarray(8, 8 + length))).gridSize > 0; } catch { return false; }
}

/** Estimates tile memory in bytes for eviction budgets. */
export function estimateTileBytes(tile) {
  if (!tile || typeof tile !== 'object') {
    throw new TypeError('Expected tile input object');
  }
  if (Object.hasOwn(tile, 'foliageV1')) {
    return estimateTileBytes(tile.base) + tile.foliageV1.byteLength + (hasCanopy(tile.foliageV1) ? CANOPY_RELIEF_BYTES : 0);
  }
  if (Object.hasOwn(tile, 'packed') && tile.packed instanceof ArrayBuffer) {
    return Math.max(64, tile.packed.byteLength);
  }
  if (Object.hasOwn(tile, 'json') && typeof tile.json === 'string') {
    return Math.max(64, tile.json.length);
  }
  let bytes = 0;
  if (Array.isArray(tile.meshes)) {
    for (const mesh of tile.meshes) {
      const verts = Array.isArray(mesh?.vertices) ? mesh.vertices.length : 0;
      const idx = Array.isArray(mesh?.indices) ? mesh.indices.length : 0;
      bytes += verts * (32 + (mesh?.blend ? 4 : 0) + (mesh?.creases ? 16 : 0) + (mesh?.uv ? 8 : 0)) + idx * 4;
    }
  }
  if (Array.isArray(tile.instances)) {
    bytes += tile.instances.length * 64;
  }
  if (tile.light?.ground) bytes += tile.light.ground.length * 23;
  return Math.max(64, bytes);
}

export function createTileStreamer(options = {}) {
  const {
    renderer: initialRenderer,
    createRenderer: rendererFactory,
    scene,
    atlas,
    foliage,
    buildTile,
    selectTiles,
    tileSize = 256,
    radius = 1,
    origin = [0, 0],
    tileId = (cx, cy) => `${cx},${cy}`,
    revision: revisionFn,
    levels: initialLevels = DEFAULT_LEVELS,
    hysteresis = 8,
    memoryBudgetBytes = 0,
    maxResidentTiles = 0,
    evictOutsideRange = true,
    evictionPolicy = 'distance-lru',
    maxConcurrent = 1,
    recoveryBackoffMs = DEFAULT_BACKOFF_MS,
    minRecoveryIntervalMs = 120_000,
    maxRecoveries = Infinity,
    disposeRenderer = true,
    now = () => performance.now(),
    sleep = defaultSleep,
    onTileLoaded,
    onTileEvicted,
    onTileDegraded,
    onTileError,
    onDeviceLost,
    onRecovered,
    onRecoveryFailed,
  } = options;

  if (typeof buildTile !== 'function') {
    throw new TypeError('Expected buildTile callback function');
  }
  if (!initialRenderer && typeof rendererFactory !== 'function') {
    throw new TypeError('Expected either renderer or createRenderer');
  }
  if (foliage !== undefined && (!foliage?.manifest || typeof foliage.open !== 'function')) {
    throw new TypeError('Expected foliage as { manifest, open }');
  }
  if (selectTiles !== undefined && typeof selectTiles !== 'function') {
    throw new TypeError('Expected selectTiles to be a function');
  }
  if (!Number.isInteger(maxConcurrent) || maxConcurrent < 1) {
    throw new RangeError('Expected positive integer maxConcurrent');
  }
  if (!Number.isFinite(memoryBudgetBytes) || memoryBudgetBytes < 0) {
    throw new RangeError('Expected non-negative memoryBudgetBytes');
  }
  if (!Number.isInteger(maxResidentTiles) || maxResidentTiles < 0) {
    throw new RangeError('Expected non-negative integer maxResidentTiles');
  }
  if (evictionPolicy !== 'distance-lru' && evictionPolicy !== 'lru') {
    throw new TypeError("Expected evictionPolicy 'distance-lru' or 'lru'");
  }
  if (!Array.isArray(recoveryBackoffMs)) {
    throw new TypeError('Expected recoveryBackoffMs array');
  }

  let activeLevels = normalizeLevels(initialLevels);
  let levelRanks = new Map(activeLevels.map((l, i) => [l.name, i]));
  let renderer = initialRenderer;
  let state = renderer ? 'ready' : 'idle';
  let disposed = false;
  let recoveryEpoch = 0;
  let deviceLosses = 0;
  let recoveries = 0;
  let lastLossAt = -Infinity;
  let residentBytes = 0;
  let evictions = 0;
  let cancellations = 0;
  let lastFocus;
  let useTick = 0;
  let openPromise;
  let recoveryPromise;
  let recoveryAbort;

  const resident = new Map();
  const desired = new Map();
  const inFlight = new Map();
  const degraded = new Map();
  const failed = new Map();
  const overBudget = new Set();
  const memoryMisses = new Map();
  const idleWaiters = new Set();

  function levelIndex(name) {
    return levelRanks.get(name) ?? -1;
  }

  function resolveIdle() {
    if (inFlight.size > 0 || state === 'opening' || state === 'recovering') return;
    if (state === 'ready' && nextPending()) return;
    for (const resolve of [...idleWaiters]) {
      idleWaiters.delete(resolve);
      resolve();
    }
  }

  function abortInFlight(reason = 'Cancelled') {
    for (const job of inFlight.values()) {
      job.resume?.();
      if (!job.controller.signal.aborted) {
        cancellations++;
        job.controller.abort(new DOMException(reason, 'AbortError'));
      }
    }
  }

  function releaseRenderer() {
    const current = renderer;
    renderer = undefined;
    if (current && disposeRenderer) {
      try {
        current.dispose?.();
      } catch {
      }
    }
  }

  function removeResident(entry, reason) {
    const id = entry.descriptor.id;
    try { renderer?.removeTile?.(id); } catch {}
    resident.delete(id);
    residentBytes = Math.max(0, residentBytes - entry.bytes);
    evictions++;
    onTileEvicted?.({
      id,
      detail: entry.detail,
      bytes: entry.bytes,
      distance: entry.distance,
      reason,
    });
  }

  function retryOverBudget() {
    for (const id of overBudget) failed.delete(id);
    overBudget.clear();
  }

  function admitTargets() {
    let slots = 0, bytes = 0;
    for (const id of memoryMisses.keys()) if (!desired.has(id)) memoryMisses.delete(id);
    for (const target of [...desired.values()].sort((a, b) => nearestFirst(a.descriptor, b.descriptor))) {
      if (maxResidentTiles && slots >= maxResidentTiles) break;
      const { id } = target.descriptor;
      const old = resident.get(id);
      const miss = memoryMisses.get(id);
      if (miss && (miss.revision !== target.revision || miss.detail !== target.detail || bytes + miss.bytes <= memoryBudgetBytes)) {
        memoryMisses.delete(id);
      }
      if (!old && (failed.has(id) || memoryMisses.has(id))) continue;
      target.rank = slots++;
      bytes += old?.bytes ?? 0;
    }
  }

  function rank(id) {
    return desired.get(id)?.rank ?? Infinity;
  }

  function victimCandidates(protectId) {
    const candidates = [];
    for (const entry of resident.values()) {
      const id = entry.descriptor.id;
      if (id === protectId || inFlight.get(id)?.reservedBytes !== undefined) continue;
      const inRange = desired.has(id);
      if (inRange && rank(id) <= rank(protectId)) continue;
      candidates.push({ entry, inRange });
    }
    candidates.sort((a, b) => {
      if (a.inRange !== b.inRange) return a.inRange ? 1 : -1;
      if (a.inRange) return b.entry.distance - a.entry.distance || compareIds(b.entry.descriptor.id, a.entry.descriptor.id);
      if (evictionPolicy === 'distance-lru') {
        if (b.entry.distance !== a.entry.distance) return b.entry.distance - a.entry.distance;
      } else {
        const aFocus = a.entry.distance === 0 ? 1 : 0;
        const bFocus = b.entry.distance === 0 ? 1 : 0;
        if (aFocus !== bFocus) return aFocus - bFocus;
      }
      if (a.entry.lastUsed !== b.entry.lastUsed) return a.entry.lastUsed - b.entry.lastUsed;
      return compareIds(b.entry.descriptor.id, a.entry.descriptor.id);
    });
    return candidates.map(c => c.entry);
  }

  function resumeWaiting() {
    for (const job of inFlight.values()) job.resume?.();
  }

  function reserve(job, bytes) {
    const { id } = job.descriptor;
    const old = resident.get(id);
    let total = residentBytes - (old?.bytes ?? 0) + bytes;
    let slots = resident.size + (old ? 0 : 1);
    let uploading = false;
    for (const other of inFlight.values()) {
      const otherId = other.descriptor.id;
      if (other.reservedBytes === undefined) {
        if (memoryBudgetBytes && !other.controller.signal.aborted && rank(otherId) < rank(id)) return null;
        continue;
      }
      uploading = true;
      const current = resident.get(otherId);
      total += Math.max(0, other.reservedBytes - (current?.bytes ?? 0));
      if (!current) slots++;
    }
    const fits = () => (!memoryBudgetBytes || total <= memoryBudgetBytes) && (!maxResidentTiles || slots <= maxResidentTiles);
    const victims = [];
    if (!fits()) {
      for (const entry of victimCandidates(id)) {
        victims.push(entry);
        total -= entry.bytes;
        slots--;
        if (fits()) break;
      }
      if (!fits()) return uploading ? null : false;
    }
    job.reservedBytes = bytes;
    for (const entry of victims) removeResident(entry, 'budget');
    resumeWaiting();
    return true;
  }

  function evictOutOfRange() {
    if (!evictOutsideRange) return;
    const out = [...resident.values()].filter(entry => !desired.has(entry.descriptor.id));
    out.sort((a, b) =>
      b.distance - a.distance ||
      a.lastUsed - b.lastUsed ||
      compareIds(b.descriptor.id, a.descriptor.id),
    );
    for (const entry of out) removeResident(entry, 'out-of-range');
    if (out.length > 0) retryOverBudget();
  }

  function targetDetailFor(descriptor) {
    const id = descriptor.id;
    const prev = resident.get(id);
    const active = inFlight.get(id);
    let prevDetail;
    if (active && !active.controller.signal.aborted && active.revision === descriptor.revision) {
      prevDetail = active.detail;
    } else if (prev && prev.revision === descriptor.revision) {
      prevDetail = prev.detail;
    }
    const chosen = selectNormalizedDetail(descriptor.distance, prevDetail, activeLevels, hysteresis, levelRanks);
    let idx = levelIndex(chosen);
    const floorIdx = degraded.get(id);
    if (floorIdx !== undefined) idx = Math.max(idx, Math.min(floorIdx, activeLevels.length - 1));
    return activeLevels[idx].name;
  }

  function recomputePlan() {
    if (!lastFocus) return;
    const list = selectTiles
      ? selectTiles(lastFocus)
      : tileRing(lastFocus, { tileSize, radius, origin, tileId, revision: revisionFn });
    desired.clear();
    useTick++;
    for (const raw of list) {
      if (!raw || typeof raw.id !== 'string' || !Number.isFinite(raw.distance) || raw.distance < 0) {
        throw new TypeError('Expected valid tile descriptor { id, distance }');
      }
      const descriptor = { ...raw };
      const detail = targetDetailFor(descriptor);
      const revision = descriptor.revision;
      desired.set(descriptor.id, { descriptor, detail, revision });
      const res = resident.get(descriptor.id);
      if (res) {
        res.distance = descriptor.distance;
        res.lastUsed = useTick;
      }
      const failRev = failed.get(descriptor.id);
      if (failed.has(descriptor.id) && failRev !== revision) {
        failed.delete(descriptor.id);
        degraded.delete(descriptor.id);
      }
    }

    evictOutOfRange();
    admitTargets();
    for (const [id, job] of inFlight) {
      const target = desired.get(id);
      const obsolete = (!target && evictOutsideRange) ||
        (target && (target.rank === undefined || target.detail !== job.detail || target.revision !== job.revision));
      if (obsolete && !job.controller.signal.aborted) {
        cancellations++;
        job.controller.abort(new DOMException('Superseded tile request', 'AbortError'));
      }
    }
  }

  function matchesTarget(id, detail, revision, epoch) {
    if (disposed || state !== 'ready' || epoch !== recoveryEpoch) return false;
    const target = desired.get(id);
    if (!target) return !evictOutsideRange;
    return target.rank !== undefined && target.detail === detail && target.revision === revision;
  }

  function nextPending() {
    let next;
    for (const [id, target] of desired) {
      if (target.rank === undefined || memoryMisses.has(id) || inFlight.has(id)) continue;
      if (failed.has(id) && failed.get(id) === target.revision) continue;
      const res = resident.get(id);
      if (res && res.detail === target.detail && res.revision === target.revision) continue;
      const isDemotion = Boolean(res && levelIndex(target.detail) > levelIndex(res.detail));
      if (!next || (isDemotion !== next.isDemotion ? isDemotion : target.rank < next.target.rank)) {
        next = { id, target, isDemotion };
      }
    }
    return next;
  }

  function degradeTile(id, minNextIdx, reason) {
    const targetIdx = Math.min(minNextIdx, activeLevels.length - 1);
    const prevFloor = degraded.get(id) ?? 0;
    if (prevFloor >= activeLevels.length - 1) return false;
    const nextIdx = Math.max(prevFloor, targetIdx);
    degraded.set(id, nextIdx);
    onTileDegraded?.({ id, detail: activeLevels[nextIdx].name, reason });
    return true;
  }

  function handleLimitError(id, detail, distance, error) {
    const curIdx = levelIndex(detail);
    if (!AGGREGATE_LIMIT_NAMES.has(error?.name)) {
      return curIdx < activeLevels.length - 1 && degradeTile(id, curIdx + 1, error);
    }
    let victimId;
    let victimDist = -Infinity;
    let victimNextIdx = 0;
    const consider = (cid, cDetail, cDist) => {
      const idx = levelIndex(cDetail);
      if (idx < 0 || idx >= activeLevels.length - 1) return;
      const effectiveDist = cDist === 0 ? -1 : cDist;
      if (effectiveDist > victimDist || (effectiveDist === victimDist && (!victimId || compareIds(cid, victimId) > 0))) {
        victimId = cid;
        victimDist = effectiveDist;
        victimNextIdx = idx + 1;
      }
    };
    consider(id, detail, distance);
    for (const [cid, entry] of resident) {
      if (cid !== id && !failed.has(cid)) consider(cid, entry.detail, entry.distance);
    }
    return Boolean(victimId && degradeTile(victimId, victimNextIdx, error));
  }

  function cleanupStaleCommit(id, epoch) {
    if (disposed || epoch !== recoveryEpoch || !renderer) return;
    const entry = resident.get(id);
    if (entry) removeResident(entry, 'cancelled');
    else {
      try { renderer.removeTile?.(id); } catch {}
    }
  }

  async function runJob(job) {
    const { descriptor, detail, revision, epoch, controller } = job;
    const { id } = descriptor;
    const { signal } = controller;
    try {
      const built = await buildTile({
        ...descriptor,
        detail,
        levels: activeLevels.map(l => l.name),
      }, signal);
      if (signal.aborted || !matchesTarget(id, detail, revision, epoch)) {
        if (!signal.aborted) cancellations++;
        return;
      }
      const wrapped = isResultWrapper(built);
      const tile = wrapped ? built.tile : built;
      const bytes = wrapped && Number.isFinite(built.bytes) && built.bytes >= 0
        ? built.bytes
        : estimateTileBytes(tile);

      if (memoryBudgetBytes > 0 || maxResidentTiles > 0) {
        let ok;
        while ((ok = reserve(job, bytes)) === null) {
          await new Promise(resolve => { job.resume = resolve; });
          job.resume = undefined;
          if (signal.aborted || !matchesTarget(id, detail, revision, epoch)) return;
        }
        if (!ok) {
          if (!desired.has(id)) return;
          const curIdx = levelIndex(detail);
          if (curIdx < activeLevels.length - 1 && degradeTile(id, curIdx + 1, new RangeError('Tile memory budget exceeded'))) {
            return;
          }
          memoryMisses.set(id, { detail, revision, bytes });
          onTileError?.(id, new RangeError('Tile memory budget exceeded'));
          return;
        }
      }

      if (signal.aborted || !matchesTarget(id, detail, revision, epoch)) return;
      const existing = resident.get(id);
      const upload = existing ? renderer.replaceTile(tile, { signal }) : renderer.addTile(tile, { signal });
      await upload;

      if (signal.aborted || !matchesTarget(id, detail, revision, epoch)) {
        cleanupStaleCommit(id, epoch);
        return;
      }

      if (existing) residentBytes = Math.max(0, residentBytes - existing.bytes);
      resident.set(id, {
        descriptor,
        detail,
        revision,
        bytes,
        distance: descriptor.distance,
        lastUsed: ++useTick,
      });
      residentBytes += bytes;
      failed.delete(id);
      if (existing) retryOverBudget();
      onTileLoaded?.({ id, detail, bytes, distance: descriptor.distance, replaced: Boolean(existing) });
    } catch (reason) {
      const error = namedError(reason);
      if (signal.aborted) return;
      if (epoch !== recoveryEpoch || disposed || state !== 'ready') return;
      const noBytes = error?.name === 'TileBudgetError';
      const old = resident.get(id);
      if (noBytes && old && levelIndex(detail) > levelIndex(old.detail)) {
        removeResident(old, 'budget');
        retryOverBudget();
        return;
      }
      if (LIMIT_ERROR_NAMES.has(error?.name) && handleLimitError(id, detail, descriptor.distance, error)) {
        return;
      }
      failed.set(id, revision);
      if (noBytes) overBudget.add(id);
      else overBudget.delete(id);
      onTileError?.(id, error);
    } finally {
      if (inFlight.get(id) === job) inFlight.delete(id);
      if (!disposed && state === 'ready' && epoch === recoveryEpoch) {
        recomputePlan();
        schedule();
      }
      resolveIdle();
    }
  }

  function schedule() {
    if (disposed || state !== 'ready') return;
    resumeWaiting();
    while (inFlight.size < maxConcurrent) {
      const next = nextPending();
      if (!next) break;
      const { id, target } = next;
      const job = {
        descriptor: target.descriptor,
        detail: target.detail,
        revision: target.revision,
        epoch: recoveryEpoch,
        controller: new AbortController(),
      };
      inFlight.set(id, job);
      void runJob(job);
    }
    resolveIdle();
  }

  async function resolveScene() {
    return typeof scene === 'function' ? await scene() : scene;
  }

  async function loadScene(target, value) {
    if (value === undefined) return;
    const options = atlas === undefined ? [] : [{ atlas }];
    if (foliage) await target.loadWithFoliage(value, foliage.manifest, foliage.open, ...options);
    else await target.load?.(value, ...options);
  }

  async function open() {
    if (disposed) throw new Error('Streamer disposed');
    if (state === 'ready' && renderer) return streamer;
    if (openPromise) return openPromise;
    if (!rendererFactory) throw new Error('Cannot open without createRenderer');
    state = 'opening';
    openPromise = (async () => {
      try {
        const created = await rendererFactory(error => {
          void handleDeviceLost(error);
        });
        if (disposed) {
          if (disposeRenderer) created?.dispose?.();
          throw new Error('Streamer disposed');
        }
        renderer = created;
        await loadScene(created, await resolveScene());
        if (disposed) {
          releaseRenderer();
          throw new Error('Streamer disposed');
        }
        state = 'ready';
        if (lastFocus) {
          recomputePlan();
          schedule();
        }
        resolveIdle();
        return streamer;
      } catch (error) {
        if (!disposed && state === 'opening') {
          state = 'failed';
          releaseRenderer();
        }
        resolveIdle();
        throw error;
      }
    })().finally(() => { openPromise = undefined; });
    return openPromise;
  }

  async function handleDeviceLost(error) {
    if (disposed) return false;
    if (recoveryPromise) return recoveryPromise;

    const currentTime = now();
    const frequent = deviceLosses > 0 && currentTime - lastLossAt < minRecoveryIntervalMs;
    deviceLosses++;
    lastLossAt = currentTime;

    recoveryEpoch++;
    abortInFlight('GPU device lost');
    inFlight.clear();
    resident.clear();
    residentBytes = 0;
    desired.clear();
    degraded.clear();
    failed.clear();
    overBudget.clear();
    memoryMisses.clear();
    releaseRenderer();

    if (frequent || recoveries >= maxRecoveries || !rendererFactory) {
      state = 'failed';
      onDeviceLost?.({ error, recovering: false, losses: deviceLosses });
      onRecoveryFailed?.({ error, losses: deviceLosses });
      resolveIdle();
      return false;
    }

    state = 'recovering';
    onDeviceLost?.({ error, recovering: true, losses: deviceLosses });
    recoveryAbort = new AbortController();

    recoveryPromise = (async () => {
      let lastError = error;
      for (let attempt = 0; attempt <= recoveryBackoffMs.length; attempt++) {
        if (disposed) return false;
        if (attempt > 0) {
          try {
            await sleep(recoveryBackoffMs[attempt - 1], recoveryAbort.signal);
          } catch (sleepErr) {
            if (disposed || isAbortError(sleepErr)) return false;
          }
        }
        if (disposed) return false;
        let nextRenderer;
        try {
          nextRenderer = await rendererFactory(err => {
            void handleDeviceLost(err);
          });
          if (disposed) {
            if (disposeRenderer) nextRenderer?.dispose?.();
            return false;
          }
          await loadScene(nextRenderer, await resolveScene());
          if (disposed) {
            if (disposeRenderer) nextRenderer?.dispose?.();
            return false;
          }
          renderer = nextRenderer;
          state = 'ready';
          recoveries++;
          if (lastFocus) {
            recomputePlan();
            schedule();
          }
          onRecovered?.({
            losses: deviceLosses,
            recoveries,
            reloadedIds: [...desired.keys()],
          });
          resolveIdle();
          return true;
        } catch (err) {
          lastError = err;
          if (nextRenderer && renderer !== nextRenderer && disposeRenderer) {
            try { nextRenderer.dispose?.(); } catch {}
          }
        }
      }
      if (!disposed) {
        state = 'failed';
        onRecoveryFailed?.({ error: lastError, losses: deviceLosses });
        resolveIdle();
      }
      return false;
    })().finally(() => {
      recoveryPromise = undefined;
      recoveryAbort = undefined;
    });

    return recoveryPromise;
  }

  const streamer = {
    get state() {
      return state;
    },
    get renderer() {
      return renderer;
    },
    open,
    update(focus, { levels: overrideLevels } = {}) {
      if (disposed) throw new Error('Streamer disposed');
      lastFocus = checkFocus(focus);
      if (overrideLevels !== undefined) {
        activeLevels = normalizeLevels(overrideLevels);
        levelRanks = new Map(activeLevels.map((l, i) => [l.name, i]));
      }
      if (state === 'ready') {
        recomputePlan();
        schedule();
      }
      return this.stats();
    },
    invalidate(id) {
      if (id === undefined) {
        degraded.clear();
        failed.clear();
        memoryMisses.clear();
        abortInFlight('Invalidated');
        for (const entry of resident.values()) entry.revision = Symbol('invalidated');
      } else {
        degraded.delete(id);
        failed.delete(id);
        memoryMisses.delete(id);
        const job = inFlight.get(id);
        if (job && !job.controller.signal.aborted) {
          cancellations++;
          job.controller.abort(new DOMException('Invalidated', 'AbortError'));
        }
        const entry = resident.get(id);
        if (entry) entry.revision = Symbol('invalidated');
      }
      if (state === 'ready' && lastFocus) {
        recomputePlan();
        schedule();
      }
    },
    draw(frame) {
      if (disposed || state !== 'ready' || !renderer) return false;
      return renderer.draw(frame);
    },
    handleDeviceLost,
    waitForIdle() {
      if (disposed || (inFlight.size === 0 && state !== 'opening' && state !== 'recovering' && (state !== 'ready' || !nextPending()))) {
        return Promise.resolve();
      }
      return new Promise(resolve => idleWaiters.add(resolve));
    },
    residentTiles() {
      return [...resident.values()]
        .map(entry => ({
          id: entry.descriptor.id,
          detail: entry.detail,
          bytes: entry.bytes,
          distance: entry.distance,
          lastUsed: entry.lastUsed,
          revision: entry.revision,
        }))
        .sort(nearestFirst);
    },
    stats() {
      return {
        state,
        desired: desired.size,
        resident: resident.size,
        inFlight: inFlight.size,
        residentBytes,
        memoryBudgetBytes,
        evictions,
        cancellations,
        deviceLosses,
        recoveries,
      };
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      state = 'disposed';
      recoveryAbort?.abort(new DOMException('Disposed', 'AbortError'));
      abortInFlight('Disposed');
      inFlight.clear();
      desired.clear();
      resident.clear();
      degraded.clear();
      failed.clear();
      memoryMisses.clear();
      residentBytes = 0;
      releaseRenderer();
      resolveIdle();
    },
  };

  return streamer;
}
