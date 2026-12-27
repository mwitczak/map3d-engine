import assert from 'node:assert/strict';

export function distribution(values) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  const at = p => sorted.length ? Number(sorted[Math.ceil(sorted.length * p) - 1].toFixed(4)) : null;
  return { n: sorted.length, p50: at(0.5), p95: at(0.95), p99: at(0.99), max: at(1) };
}

const duration = w => w.geometry + w.lighting + w.packing;
const passes = ['main', 'nearShadow', 'farShadow', 'spotShadow', 'weatherShelter', 'groundReflection', 'waterReflection'];
const count = r => r.ground + r.building + r.model + r.foliage;

// Sum the CPU work across sibling buffers, even when generated concurrently.
// Comparing individual subtasks to a whole-owner target would understate cost.
function totals({ workers }) {
  const owners = new Map();
  for (const w of workers) {
    const id = w.owner ?? w.id;
    if (!owners.has(id)) owners.set(id, { geometry: 0, lighting: 0, packing: 0 });
    const owner = owners.get(id);
    for (const field of Object.keys(owner)) owner[field] += w[field];
  }
  return [...owners.values()];
}

export function summarize({ samples, warm, frames, initial, changes, tiles, firstFrameMs, heapBytes, trailingPreparation, maxInFlight = 0 }, requireGpu = false) {
  assert(warm >= 120 && frames >= 120 && samples.length === frames, 'Missing sustained sample');
  assert.equal(tiles.budgetRejections, 0);
  assert(samples.every((s, i) => s.frame === samples[0].frame + i), 'Lost a measured frame');
  assert(samples.every(s => !s.ranges || s.ranges.frame === s.frame), 'Draw counters from another frame');
  const all = [initial, ...changes].filter(Boolean);
  const workers = changes.flatMap(totals);
  const dist = fn => distribution(samples.map(fn));
  const valid = s => s.gpu && Number.isFinite(s.gpuSpanMs) && s.gpuSpanMs >= 0;
  const gpuSpan = dist(s => valid(s) ? s.gpuSpanMs : null);
  const coverage = gpuSpan.n / frames;
  if (requireGpu) assert(coverage >= 0.9, 'GPU timestamps cover less than 90% of recorded frames');
  const stats = {
    warm, frames, maxInFlight, tiles, firstFrameMs, heapBytes,
    interval: dist(s => s.interval), gpuSpan, coverage, missingQueries: frames - gpuSpan.n,
    gpu: Object.fromEntries(Object.keys(samples.find(valid)?.gpu ?? {}).map(k => [k, dist(s => valid(s) ? s.gpu[k] : null)])),
    draw: dist(s => s.cpu.draw), request: dist(s => s.request), upload: dist(s => s.cpu.upload),
    requestActive: dist(s => s.requested ? s.request : null),
    preparation: dist(s => s.preparation), preparationActive: dist(s => s.preparation > 0 ? s.preparation : null),
    trailingPreparation,
    uploadActive: dist(s => s.cpu.upload > 0 ? s.cpu.upload : null),
    commit: dist(s => s.tiles.filter(t => t.type === 'commit').reduce((n, t) => n + t.ms, 0)),
    worker: distribution(workers.map(duration)), geometry: distribution(workers.map(w => w.geometry)),
    exchange: distribution(changes.map(s => s.ms)), commits: samples.filter(s => s.tiles.some(t => t.type === 'commit')).length,
  };
  if (all.length) {
    stats.peak = Object.fromEntries(['picks', 'corners', 'triangles', 'poses', 'contacts', 'panels', 'packedBytes', 'bytes', 'staged', 'peak']
      .map(k => [k, Math.max(...all.map(s => s[k]))]));
    stats.peak.sceneCorners = Math.max(...all.map(s => s.corners + s.other.corners));
    stats.peak.requestedBytes = Math.max(...all.map(s => s.peak + s.other.bytes + s.other.pendingBytes));
  }
  if (samples[0].ranges) {
    stats.passes = Object.fromEntries(passes.map(k => [k, dist(s => count(s.ranges[k]))]));
    stats.passes.probes = dist(s => s.ranges.probes.reduce((n, r) => n + count(r), 0));
    stats.passes.contacts = dist(s => s.ranges.contacts);
    stats.main = Object.fromEntries(Object.keys(samples[0].ranges.main).map(k => [k, dist(s => s.ranges.main[k])]));
  }
  return stats;
}

export function comparisons(sets) {
  const results = {};
  for (const [name, s] of Object.entries(sets.regional ?? {})) {
    const deltas = {};
    for (const mode of ['shell', 'legacy', 'previous', 'empty']) {
      const control = sets[mode]?.[name];
      if (!control) continue;
      assert.equal(s.maxInFlight ?? 0, control.maxInFlight ?? 0, 'Different frame pacing in control');
      const diff = (a, b) => Number.isFinite(a) && Number.isFinite(b) ? Number((a - b).toFixed(4)) : null;
      deltas[mode] = { gpuSpan: diff(s.gpuSpan.p50, control.gpuSpan.p50), scene: diff(s.gpu.scene?.p50, control.gpu.scene?.p50),
        shadow: diff(s.gpu.shadow?.p50, control.gpu.shadow?.p50), tileBytes: s.tiles.liveBytes - control.tiles.liveBytes };
    }
    results[name] = deltas;
  }
  return results;
}

// Keep the full set of results when a timing misses its target. A null
// verdict is an absent control or sample, never a successful measurement.
export function assessment(sets, tier) {
  const ultra = tier === 'ultra', deltas = comparisons(sets);
  const check = (measured, limit) => ({
    measured: measured ?? null, limit, pass: Number.isFinite(measured) ? measured <= limit : null,
  });
  const result = {};
  for (const [view, s] of Object.entries(sets.regional ?? {})) {
    result[view] = {
      gpuMedian: check(s.gpuSpan.p50, 14),
      extraOverShell: check(deltas[view].shell?.gpuSpan, ultra ? 2.5 : 2),
      extraOverLegacy: check(deltas[view].legacy?.gpuSpan, ultra ? 1 : 0.75),
      frameP95: check(s.interval.p95, 1000 / 60),
      preparationP95: check(s.preparation?.p95, 0.4), activePreparationP95: check(s.preparationActive?.p95, 0.4),
      requestP95: check(s.request.p95, 0.4), uploadP95: check(s.upload.p95, ultra ? 1.5 : 1),
      activeRequestP95: check(s.requestActive?.p95, 0.4), activeUploadP95: check(s.uploadActive.p95, ultra ? 1.5 : 1),
      changedOwnerP95: check(s.worker.p95, ultra ? 90 : 60),
      ordinaryDraws: check(s.passes?.main.p95, ultra ? 78 : 52),
      maximumDraws: check(s.passes?.main.max, ultra ? 108 : 72),
      liveBytes: check(s.peak?.bytes, (ultra ? 56 : 40) * 1024 ** 2),
      replacementBytes: check(s.peak?.peak, (ultra ? 112 : 80) * 1024 ** 2),
    };
  }
  return result;
}
