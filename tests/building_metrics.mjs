import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { assessment, distribution, summarize, comparisons } from '../scripts/buildings/metrics.mjs';
import { verifyReference } from '../scripts/buildings/comparison.mjs';
import { drawLimit } from '../scripts/buildings/ranges.mjs';
import { pacing, record } from './building_record.mjs';

const draws = { ground: 1, building: 4, cutaway: 2, model: 1, foliage: 0 };
const recording = () => ({
  warm: 120, frames: 120, tiles: { liveBytes: 14000, budgetRejections: 0 },
  samples: Array.from({ length: 120 }, (_, frame) => ({
    frame, cpu: { draw: 0.4, upload: frame === 5 ? 2 : 0 }, interval: 16.67, requested: frame === 4,
    request: frame === 4 ? 1.4 : 0.1, preparation: frame === 4 ? 1.2 : frame === 6 ? 2.2 : 0,
    tiles: frame === 5 ? [{ type: 'commit', ms: 0.3 }] : [],
    ...(frame === 5 ? {} : { gpuSpanMs: 8, gpu: { scene: 4, shadow: 2 } }),
    ranges: {
      frame, main: draws, nearShadow: draws, farShadow: draws, spotShadow: draws, weatherShelter: draws,
      groundReflection: draws, waterReflection: draws, probes: [draws, draws, draws], contacts: 100,
    },
  })),
  changes: [{ ms: 11, workers: [{ geometry: 3, packing: 2, lighting: 4 }], picks: 2, corners: 90, triangles: 30,
    poses: 1, contacts: 16, panels: 5, packedBytes: 5600, bytes: 690, staged: 690, peak: 1120,
    other: { corners: 330, bytes: 7000, pendingBytes: 3000 } }],
});

test('a ring allowance cannot hide an excessive draw count on one tile', () => {
  const limits = (tier, grid) => [drawLimit(tier, grid, {}),
    ...['near', 'middle', 'far'].map(detail => drawLimit(tier, grid, { cell: [0, 0], detail }))];
  assert.deepEqual(limits('medium', 256), [26, 4, 2, 2]);
  assert.deepEqual(limits('ultra', 256), [126, 6, 3, 2]);
  assert.deepEqual(limits('medium', 600), [52, 8, 4, 4]);
  assert.deepEqual(limits('ultra', 600), [78, 12, 6, 6]);
});

test('nearest-rank quantiles keep missing queries distinct from zero work', () => {
  assert.deepEqual(distribution([undefined, null, NaN]), { n: 0, p50: null, p95: null, p99: null, max: null });
  assert.deepEqual(distribution(Array.from({ length: 100 }, (_, i) => 99 - i)), { n: 100, p50: 49, p95: 94, p99: 98, max: 99 });
  const result = summarize(recording());
  assert.equal(result.missingQueries, 1);
  assert.equal(result.gpuSpan.n, 119);
  assert.equal(result.coverage, 119 / 120);
  assert.equal(result.requestActive.p95, 1.4);
  assert.equal(result.requestActive.n, 1);
  assert.equal(result.preparation.p95, 0);
  assert.equal(result.preparationActive.p95, 2.2);
  assert.equal(result.preparationActive.n, 2);
  assert.equal(result.worker.p95, 9);
  assert.equal(result.commits, 1);
  assert.equal(result.upload.p95, 0);
  assert.equal(result.uploadActive.p95, 2);
  assert.equal(result.peak.sceneCorners, 420);
  assert.equal(result.peak.requestedBytes, 11120);
  assert.equal(result.passes.main.max, 6, 'The cutaway count is a subset');
  assert.equal(result.passes.probes.max, 18);
  assert.equal(result.passes.contacts.max, 100);
});

test('hardware runs require sustained GPU coverage and missing controls cannot pass a budget', () => {
  const sample = recording();
  for (const s of sample.samples.slice(0, 12)) delete s.gpu;
  const summary = summarize(sample, true);
  assert.equal(summary.coverage, 0.9);
  const result = assessment({ regional: { moving: summary } }, 'medium').moving;
  assert.equal(result.extraOverShell.pass, null);
  assert.equal(result.maximumDraws.pass, true);
  assert.equal(result.activeUploadP95.pass, false);
  assert.equal(result.requestP95.pass, true);
  assert.equal(result.activeRequestP95.pass, false);
  assert.equal(result.activePreparationP95.pass, false);
  sample.samples[12].gpuSpanMs = NaN;
  assert.throws(() => summarize(sample, true), /90%/);
});

test('a visual reference pins the actual PNG, settled frame, evaluated camera and device settings', () => {
  const image = Buffer.from([8, 4, 7]), digest = createHash('sha256').update(image).digest('hex');
  const controls = { size: [1920, 1080], device: { chromium: '1' }, samples: 1, seed: 7, tier: 'medium' };
  const current = { warm: 4, frameSha256: '1'.repeat(64), camera: { eye: [3, 5, 6] } };
  const view = { time: 12, choice: { season: 'summer' } };
  const baseline = { data: { drive: { view, controls, pngSha256: digest, ...current } } };
  const verify = ref => verifyReference(ref, image, controls, 'drive', view, current);
  verify(baseline);
  for (const change of [r => r.view.time++, r => r.pngSha256 = 'a', r => r.controls.seed++,
    r => r.controls.size[0]++, r => r.controls.samples++, r => r.controls.device.chromium = '2',
    r => r.warm++, r => r.frameSha256 = '2'.repeat(64), r => r.camera.eye[0]++]) {
    const ref = structuredClone(baseline);
    change(ref.data.drive);
    assert.throws(() => verify(ref));
  }
});

test('a short, shifted, interrupted or rejected trial fails validation', () => {
  for (const [edit, reason] of [[r => --r.warm, /sustained/], [r => r.samples.pop(), /sustained/],
    [r => r.samples[15].frame++, /Lost/], [r => r.samples[5].ranges.frame++, /counters/],
    [r => ++r.tiles.budgetRejections, /strictly equal/]]) {
    const data = recording();
    edit(data);
    assert.throws(() => summarize(data), reason);
  }
});

test('one owner pays for every changed buffer in its exchange', () => {
  const r = recording();
  const first = r.changes[0].workers[0];
  first.owner = 'owner';
  r.changes[0].workers.push({ ...first, id: 'other' }, { ...first, owner: 'second' });
  const stats = summarize(r);
  assert.equal(stats.worker.n, 2);
  assert.equal(stats.worker.p95, 18);
  assert.equal(stats.geometry.p95, 6);
});

test('shell, complete legacy and previous software comparisons use signed matched medians', () => {
  const view = summarize(recording());
  const control = p50 => ({ view: { tiles: { liveBytes: 7000 }, gpuSpan: { p50 }, gpu: { scene: { p50: 3 } } } });
  const delta = comparisons({ regional: { view }, shell: control(6.6), legacy: control(9), previous: control(null) });
  assert.deepEqual(delta.view.shell, { gpuSpan: 1.4, scene: 1, shadow: null, tileBytes: 7000 });
  assert.equal(delta.view.legacy.gpuSpan, -1);
  assert.equal(delta.view.previous.gpuSpan, null);
  assert(!delta.view.empty);
  assert.throws(() => comparisons({ regional: { view }, shell: { view: { ...view, maxInFlight: 4 } } }), /pacing/);
});

test('an animated camera refreshes settled owners and counts preparation between frames without an explicit end', async t => {
  const original = globalThis.requestAnimationFrame;
  globalThis.requestAnimationFrame = resolve => resolve();
  t.after(() => {
    if (original) globalThis.requestAnimationFrame = original;
    else delete globalThis.requestAnimationFrame;
  });
  const stream = { preparationMs: 0 }, log = [], eyes = [];
  const sample = await record({
    world: { stream }, frame: ({ time }) => ({ camera: { eye: [10 * time, 0, 5] } }),
    async update(f) {
      eyes.push(f.camera.eye[0]);
      stream.preparationMs += 0.25;
      await Promise.resolve();
      stream.preparationMs += 0.5;
    },
    draw() { log.push({ frame: log.length }); },
    renderer: { frameLog: () => log, tileMemory: () => ({ budgetRejections: 0 }) },
    device: { queue: { async onSubmittedWorkDone() {} } },
  }, { name: 'moving', view: { time: 0 }, frames: 120 });
  assert.equal(eyes.length, 3);
  assert.equal(sample.changes.length, 2);
  assert.deepEqual(sample.samples.filter(s => s.preparation).map(s => s.preparation), [0.25, 0.5, 0.25, 0.5]);
  assert.equal(sample.trailingPreparation, 0);
});

test('bounded GPU queues keep a frame interval for every request and wait for the oldest submission', async () => {
  const pending = [];
  const queue = { onSubmittedWorkDone: () => new Promise(resolve => pending.push(resolve)) };
  let ticks = 0;
  const tick = async () => ++ticks;
  assert.equal(pacing(queue, 0, tick), tick);
  assert.throws(() => pacing(queue, 6, tick), RangeError);
  const ready = pacing(queue, 2, tick);
  await ready();
  let done = false;
  const second = ready().then(() => { done = true; });
  pending[1]();
  await Promise.resolve();
  assert.equal(ticks, 2);
  assert.equal(done, false);
  pending[0]();
  await second;
  await ready();
  pending[2]();
  assert(done);
  assert.equal(ticks, 3);
});
