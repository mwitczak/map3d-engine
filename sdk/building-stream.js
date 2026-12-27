import { buildingBudget, BuildingBudgetError, admit, sceneCheck } from './building-builder.js';
import { buildingCutaway, compare, freeze, pickBuilding, pickBuildingRay } from './building-view.js';
import { tasks } from './building-tasks.js';

const abort = () => new DOMException('Building request superseded', 'AbortError');
const check = signal => { if (signal.aborted) throw abort(); };
const sum = (list, fn) => list.reduce((n, item) => n + fn(item), 0);
const amount = (v, fallback) => {
  if (v === undefined) return fallback;
  if (!Number.isSafeInteger(v) || v < 0) throw new RangeError('Expected nonnegative whole resource limits');
  return v;
};

function settings(options) {
  const { tier = 'medium', grid = 600, namespace = 'buildings', instancing = true, concurrency = 2,
    limits = {}, overflow = {} } = options;
  if (![256, 600].includes(grid) || typeof namespace !== 'string' || !/^[a-zA-Z0-9._-]+$/.test(namespace) ||
      typeof instancing !== 'boolean' || !Number.isInteger(concurrency) || concurrency < 1 || concurrency > 16)
    throw new TypeError('Invalid building grid, namespace, instancing or concurrency');
  const budget = buildingBudget(tier);
  for (const key of ['corners', 'bytes', 'peakBytes']) budget[key] = amount(limits[key], budget[key]);
  return { tier, grid, namespace, budget, instancing, concurrency,
    binLimit: amount(limits.binCorners, 6000000), sceneCorners: amount(limits.sceneCorners, 6000000),
    sceneBytes: amount(limits.sceneBytes, Number.MAX_SAFE_INTEGER),
    overflow: { corners: amount(overflow.corners, 0), bytes: amount(overflow.bytes, 0) } };
}

function reply(job, result, meter) {
  if (result?.id !== job.id || result.owner !== job.owner || result.generation !== job.generation || JSON.stringify(result.revision) !== JSON.stringify(job.revision))
    throw new Error('Stale building worker reply for ' + job.id);
  if (!(result.packed instanceof ArrayBuffer) || !result.packed.byteLength || result.accounting?.length !== job.bins.length)
    throw new Error('Incomplete packed building result');
  const { cost, accounting } = result;
  if (meter) {
    const actual = meter.measure(result.packed);
    if (JSON.stringify(cost) !== JSON.stringify(actual)) throw new Error('Worker geometry cost mismatch');
  }
  for (const [i, bin] of job.bins.entries()) {
    const r = accounting[i];
    const keys = new Set(bin.members.map(m => m.key));
    if (r.id !== bin.id || r.detail !== bin.detail || r.capacity !== bin.capacity || r.limit !== bin.limit ||
        r.selection.length !== keys.size || r.selection.some(s => !keys.delete(s.key))) throw new Error('Worker accounting mismatch');
  }
  if (cost.logicalCorners !== sum(accounting, p => p.corners) || cost.contacts !== sum(accounting, p => p.contacts) ||
      cost.poses !== sum(accounting, p => p.poses)) throw new Error('Incorrect aggregate building cost');
  return result;
}

function waitForWorker(value, signal) {
  if (!value?.then) return value;
  return new Promise((resolve, reject) => {
    const cancel = () => reject(abort());
    signal.addEventListener('abort', cancel, { once: true });
    Promise.resolve(value).then(resolve, reject).finally(() => signal.removeEventListener('abort', cancel));
    if (signal.aborted) cancel();
  });
}

async function generate(work, build, meter, concurrency, signal, record) {
  let index = 0;
  async function next() {
    while (index < work.length) {
      check(signal);
      const task = work[index++];
      const start = performance.now();
      const pending = waitForWorker(build(task.job, signal), signal);
      record(start);
      const answer = await pending;
      const received = performance.now();
      check(signal);
      const result = reply(task.job, answer, meter);
      const previous = task.result;
      if (previous?.generation === task.job.generation) {
        // A tighter budget can require a second pass in this same request.
        // Retained results from earlier generations cost no worker time here.
        const timings = { ...result.timings };
        for (const k of ['geometry', 'lighting', 'packing']) timings[k] += previous.timings[k];
        task.result = { ...result, timings, lightCached: previous.lightCached && result.lightCached };
      } else task.result = result;
      record(received);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, work.length) }, next));
}

function ledger(jobs, planning = false) {
  const bins = new Map();
  for (const task of jobs) for (const [i, p] of (planning ? task.requested : task.result.accounting).entries()) {
    if (!bins.has(p.id)) bins.set(p.id, { id: p.id, detail: p.detail, capacity: p.capacity, promoted: p.promoted,
      corners: 0, contacts: 0, bytes: 0, poses: 0, mandatory: 0, parts: [] });
    const bin = bins.get(p.id);
    for (const field of ['corners', 'contacts', 'bytes', 'poses', 'mandatory']) bin[field] += p[field];
    bin.parts.push({ i, task, p });
  }
  return [...bins.values()].sort((a, b) => compare(a.id, b.id));
}

// Reserve all shells before discretionary work, including where the mandatory
// share is split unevenly between owners. Use the original per-bin demand on
// each update so a temporary scene reservation cannot ratchet quality down.
function rebalance(jobs, config, other) {
  for (const task of jobs) task.requested ??= task.result.accounting;
  const bins = ledger(jobs, true);
  const mandatory = sum(bins, b => b.mandatory);
  const borrowed = sum(bins, b => Math.max(0, b.mandatory - b.capacity));
  const available = Math.min(config.budget.corners + borrowed, config.sceneCorners - other.corners);
  for (const b of bins) b.free = Math.max(0, Math.min(b.capacity, b.corners) - b.mandatory);
  let excess = sum(bins, b => b.free) - Math.max(0, available - mandatory);
  if (excess > 0 && available >= mandatory) {
    // Take small reductions from the richest bins before resorting to
    // entirely bare silhouettes. Keep nearby detail for as long as possible.
    const rank = { overview: 0, far: 1, middle: 2, near: 3 };
    bins.sort((a, b) => rank[a.detail] - rank[b.detail] || b.free - a.free || compare(a.id, b.id));
    // Distant facades have little besides the main windows left to give.
    const trim = (b, allowance) => {
      const saved = Math.min(excess, allowance);
      b.free -= saved;
      excess -= saved;
    };
    for (const b of bins) if (rank[b.detail] >= 2 && excess) trim(b, Math.ceil(b.free / 4));
    for (const b of bins) if (excess) trim(b, b.free);
  }
  const revised = new Map();
  for (const bin of bins) {
    const extras = bin.corners - bin.mandatory;
    if (extras <= bin.free) continue;
    for (const { i, task, p } of bin.parts) {
      if (p.corners === p.mandatory) continue;
      const limit = p.mandatory + Math.floor(bin.free * (p.corners - p.mandatory) / extras);
      if (!revised.has(task)) revised.set(task, [...task.job.bins]);
      revised.get(task)[i] = { ...task.job.bins[i], limit };
    }
  }
  for (const [task, bins] of revised) {
    const { revision } = task.job;
    task.job = freeze({ ...task.job, bins, revision: { ...revision,
      detailPlanRevision: JSON.stringify([revision.detailPlanRevision, bins.map(b => b.limit)]) } });
  }
  return jobs.filter(task => {
    const rebuild = task.result.revision.detailPlanRevision !== task.job.revision.detailPlanRevision;
    task.changed ||= rebuild;
    return rebuild;
  });
}

function admission(config, jobs, previous, retired, other) {
  const { budget } = config;
  const bins = ledger(jobs).map(({ parts, ...bin }) => {
    const max = budget.bins[bin.detail];
    admit('contacts', bin.contacts, max.contacts, bin.id);
    admit('poses', bin.poses, max.poses, bin.id);
    return { ...bin, fragments: parts.length, borrowed: Math.max(0, bin.corners - bin.capacity) };
  });
  const borrowed = sum(bins, b => b.borrowed);
  const pool = Math.min(config.overflow.corners, Math.floor(config.overflow.bytes / 28),
    Math.floor(Math.min(budget.corners, sum(bins, b => b.capacity)) / 10));
  if (borrowed > pool) {
    const bin = bins.find(b => b.borrowed);
    throw new BuildingBudgetError('mandatory shell corners', bin.corners, bin.capacity + pool, bin.id);
  }
  const corners = sum(jobs, t => t.result.cost.logicalCorners);
  const bytes = sum(jobs, t => t.result.cost.gpuBytes);
  const staged = sum(jobs.filter(t => t.changed), t => t.result.cost.gpuBytes) + 4 * retired.length;
  const peak = previous.bytes + staged;
  admit('resident corners', corners, budget.corners + borrowed, 'resident');
  admit('resident bytes', bytes, budget.bytes + borrowed * 28, 'resident');
  admit('replacement bytes', peak, budget.peakBytes + 28 * (previous.borrowed + borrowed), 'replacement');
  admit('scene corners', corners + other.corners, config.sceneCorners, 'scene');
  admit('scene peak bytes', peak + other.bytes + other.pendingBytes, config.sceneBytes, 'scene');
  return { bins, corners, bytes, staged, peak, borrowed, other };
}

const empty = () => freeze({ generation: 0, owners: [], picks: [], bins: [], corners: 0, bytes: 0, peak: 0, staged: 0, borrowed: 0 });

/** A single writer for a reserved namespace. Worker work may overlap. Only one
 * replacement enters the renderer at a time, with its cancellation signal. */
export function openStream(renderer, options, builder, meter, base) {
  const config = settings(options);
  const { build = builder?.build } = options;
  if (typeof build !== 'function' || typeof renderer?.replaceTiles !== 'function' || typeof renderer?.removeTile !== 'function')
    throw new TypeError('Expected an atomic tile renderer and a building builder');
  const checkScene = sceneCheck(options.scene);
  let generation = 0, active, presented = empty(), resident = new Map(), publishing, currentRelease, closed = false;
  let preparationMs = 0;
  const record = start => { preparationMs += performance.now() - start; };
  const history = new Map();

  async function update(release, view = {}) {
    if (closed) throw new Error('Building stream disposed');
    const { revision } = release;
    checkScene(revision);
    active?.abort();
    const controller = active = new AbortController();
    const mine = ++generation, { signal } = controller;
    const cancel = () => controller.abort();
    const outside = view.signal;
    if (outside?.aborted) cancel();
    outside?.addEventListener('abort', cancel, { once: true });
    try {
      if (publishing) await publishing.catch(() => {});
      check(signal);
      let start = performance.now();
      const { jobs, cover } = tasks(release, view, config, history, mine);
      const reserved = view.reserved ?? {};
      const other = { corners: amount(reserved.corners, 0), bytes: amount(reserved.bytes, 0),
        pendingBytes: amount(reserved.pendingBytes, 0) };
      for (const task of jobs) {
        const previous = resident.get(task.job.id);
        task.changed = release !== currentRelease || previous?.signature !== task.job.revision.detailPlanRevision;
        task.signature = task.job.revision.detailPlanRevision;
        if (!task.changed) {
          task.requested = previous.requested;
          const accounting = previous.result.accounting.map((p, i) => ({ ...p, promoted: task.job.bins[i].promoted }));
          task.result = { ...previous.result, accounting };
        }
      }
      const requested = new Set(jobs.map(t => t.job.id));
      const retired = [...resident.keys()].filter(id => !requested.has(id));
      const changedJobs = jobs.filter(t => t.changed);
      record(start);
      await generate(changedJobs, build, meter, config.concurrency, signal, record);
      start = performance.now();
      const liveCorners = renderer.tileCorners?.();
      other.corners = Math.max(other.corners, liveCorners === undefined ? base.corners : amount(liveCorners) - presented.corners);
      const adjusted = rebalance(jobs, config, other);
      if (adjusted.length) {
        record(start);
        await generate(adjusted, build, meter, config.concurrency, signal, record);
        start = performance.now();
      }
      check(signal);
      const liveBytes = renderer.tileMemory?.().liveBytes;
      other.bytes = Math.max(other.bytes, liveBytes === undefined ? base.bytes : amount(liveBytes) - presented.bytes);
      if (adjusted.length && renderer.tileCorners)
        other.corners = Math.max(other.corners, amount(renderer.tileCorners()) - presented.corners);
      const cost = admission(config, jobs, presented, retired, other);
      const owners = [], picks = [], next = new Map(), tiles = new Map(), levels = new Map();
      for (const { job, signature, requested: demand, result, records, requestedLevels, changed } of jobs) {
        const { packed, ...summary } = result;
        if (changed) tiles.set(job.id, { id: job.id, packed, expectedCost: result.cost });
        next.set(job.id, { signature, requested: demand, result: summary });
        owners.push({ ...summary, changed });
        const selection = new Map();
        for (const bin of summary.accounting) for (const m of bin.selection) selection.set(m.key, m);
        for (let i = 0; i < records.length; i++) {
          const item = records[i], requested = requestedLevels[i];
          const key = job.entries[i].key;
          if (!item.record.overview) levels.set(key, requested);
          const { detail, reduction } = selection.get(key);
          const last = item.last;
          if (!last || last.requested !== requested || last.detail !== detail || last.reduction !== reduction)
            item.last = freeze({ ...item.record, requested, detail, reduction });
          picks.push(item.last);
        }
      }
      for (const id of retired) tiles.set(id, { id, meshes: [], instances: [] });
      const snapshot = freeze({ generation: mine, revision, owners, picks, cover, ...cost });
      const ids = [...tiles.keys()].sort(compare);
      const add = ids.filter(id => !resident.has(id));
      record(start);
      const publish = async () => {
        if (tiles.size) {
          // Leave room for an indivisible decode, bake or transfer within a
          // 1 ms driving slice. Initial delivery uses the renderer's budget.
          const sliceMs = currentRelease ? (config.tier === 'medium' ? 0.2 : 0.35) : undefined;
          await renderer.replaceTiles(ids, id => tiles.get(id), { signal, add, sliceMs });
        }
        // Retired IDs were part of the same exchange as incoming IDs. Their
        // placeholders are now empty and no longer own features or contacts.
        currentRelease = release;
        resident = next;
        presented = snapshot;
        history.clear();
        for (const [key, level] of levels) history.set(key, level);
        for (const id of retired) renderer.removeTile(id);
      };
      check(signal);
      const commit = publishing = publish();
      try { await commit; } finally { if (publishing === commit) publishing = undefined; }
      return snapshot;
    } catch (error) {
      const cancelled = signal.aborted;
      cancel();
      if (cancelled) throw abort();
      if (error === 'tile buffer budget exceeded') throw new BuildingBudgetError('renderer buffer bytes',
        renderer.tileMemory?.().liveBytes ?? 0, config.sceneBytes, 'renderer');
      throw error;
    } finally {
      outside?.removeEventListener('abort', cancel);
      if (active === controller) active = undefined;
    }
  }

  return {
    update,
    get preparationMs() { return preparationMs; },
    get presented() { return presented; },
    pick(point, options) { return pickBuilding(presented.picks, point, options); },
    pickRay(ray, options) { return pickBuildingRay(presented.picks, ray, options); },
    feature(id) {
      const prefix = config.namespace + '/~services/';
      const path = id.startsWith(prefix) ? config.namespace + '/' + id.slice(prefix.length) : id;
      return presented.picks.find(p => path.startsWith(p.path + '/'));
    },
    cutaway(camera) { return buildingCutaway(presented.picks, camera); },
    async clear() {
      active?.abort();
      if (publishing) await publishing.catch(() => {});
      for (const id of resident.keys()) renderer.removeTile(id);
      history.clear();
      config.schedule = undefined;
      currentRelease = undefined;
      resident = new Map();
      presented = empty();
    },
    async dispose() {
      if (closed) return;
      closed = true;
      await this.clear();
      builder?.dispose();
      meter?.dispose();
    },
  };
}
