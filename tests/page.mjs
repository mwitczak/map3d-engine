import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { getTier, limitFrame, loadScene, packSource, packTile, pageCapabilities, pickTier, runPage, tierCanvasSize, tierRendererOptions } from '../sdk/index.js';
import { startPage } from '../sdk/page.js';
import { framePacer, pageQuality } from '../sdk/automatic.js';
import { queueBehind } from '../sdk/completion.js';

const tile = id => ({ id, meshes: [], instances: [] });
const pack = { id: 'plain', version: '1.0.0', format: 1, models: {}, materials: {} };

test('load a pack and sea floor, pulling each tile only after the previous upload', async () => {
  const events = [], progress = [], { signal } = new AbortController();
  const seaFloor = { origin: [0, 0], columnStep: [1, 0], columns: 2, rows: 2, depth: [0, 1, 2, 1] };
  async function* tiles() {
    for (const id of ['a', 'b']) {
      events.push('read ' + id);
      yield tile(id);
    }
  }
  const renderer = {
    load(scene) { this.scene = scene; events.push('load'); },
    async addTile(input, options) {
      assert.equal(options.signal, signal);
      assert.deepEqual(input.packed, packTile(tile(input.id)));
      await setImmediate();
      events.push('uploaded ' + input.id);
    },
  };
  await loadScene(renderer, { pack, seed: 8, tiles: tiles(), seaFloor, signal, onProgress: p => progress.push(p) });
  assert.deepEqual(renderer.scene, { format: 1, generator: 1, seed: 8, packs: [await packSource(JSON.stringify(pack))],
    materials: {}, models: {}, seaFloor, tiles: [] });
  assert.deepEqual(events, ['load', 'read a', 'uploaded a', 'read b', 'uploaded b']);
  assert.deepEqual(progress.map(p => [p.completed, p.total]), [[0, undefined], [1, undefined], [2, undefined]]);
});

test('groups pack lazily under one renderer budget and later edits keep the header', async () => {
  const prepared = await packSource(JSON.stringify({ ...pack, id: 'second' }), 3);
  const packed = [], progress = [], { signal } = new AbortController();
  const group = ['x', 'y'].map(id => ({ id, get meshes() { packed.push(id); return []; }, instances: [] }));
  const renderer = {
    loads: 0,
    load(scene) { this.loads++; this.scene = scene; },
    async replaceTiles(ids, build, options) {
      assert.deepEqual(ids, ['x', 'y']);
      assert.deepEqual(options.add, ids);
      assert.equal(options.signal, signal);
      assert.deepEqual(packed, []);
      assert.equal(build('x').id, 'x');
      await setImmediate();
      assert.deepEqual(packed, ['x']);
      assert.equal(build('y').id, 'y');
    },
    async addTile(input) { this.added = input.id; },
    async replaceTile(input) { this.replaced = input.id; },
  };
  await loadScene(renderer, { packs: [pack, prepared], tiles: [group, tile('z')], signal, onProgress: p => progress.push(p) });
  assert.equal(renderer.scene.packs[1], prepared);
  assert.deepEqual(packed, ['x', 'y']);
  assert.deepEqual(progress.map(p => [p.completed, p.total]), [[0, 3], [2, 3], [3, 3]]);
  assert.equal(renderer.added, 'z');
  await loadScene(renderer, { mode: 'add', tiles: [tile('extra')] });
  await loadScene(renderer, { mode: 'replace', tiles: [tile('x')] });
  assert.deepEqual([renderer.loads, renderer.added, renderer.replaced], [1, 'extra', 'x']);
});

function recordAdditions() {
  const edits = [];
  return {
    edits,
    load() {},
    async addTile({ id }) { edits.push([id]); },
    async replaceTiles(ids, build, { add }) {
      assert.deepEqual(add, ids);
      edits.push(ids.map(id => build(id).id));
    },
  };
}

test('flat arrays report each committed tile and allow cancellation between tiles', async () => {
  const controller = new AbortController(), renderer = recordAdditions(), progress = [];
  await assert.rejects(loadScene(renderer, {
    tiles: [tile('a'), tile('b'), tile('c')], signal: controller.signal,
    onProgress({ completed, total }) {
      progress.push([completed, total, renderer.edits.length]);
      if (completed === 2) controller.abort();
    },
  }), { name: 'AbortError' });
  assert.deepEqual(progress, [[0, 3, 0], [1, 3, 1], [2, 3, 2]]);
  assert.deepEqual(renderer.edits, [['a'], ['b']]);
});

test('an invalid tile in a flat array leaves earlier commits in place', async () => {
  const renderer = recordAdditions();
  const bad = { ...tile('b'), meshes: [{ id: 'wall', material: 'brick', vertices: [[NaN, 0, 0]], indices: [] }] };
  await assert.rejects(loadScene(renderer, { mode: 'add', tiles: [tile('a'), bad, tile('c')] }), /Invalid position in wall/);
  assert.deepEqual(renderer.edits, [['a']]);
});

test('flat replacements of the same tile ID commit in order and the last one wins', async () => {
  const first = tile('a'), last = tile('a'), writes = [];
  last.meshes.push({ id: 'wall', material: 'brick', vertices: [[0, 0, 0], [1, 0, 0], [0, 0, 1]], indices: [0, 1, 2] });
  const renderer = { async replaceTile(input) { writes.push(input); }, replaceTiles: assert.fail };
  await loadScene(renderer, { mode: 'replace', tiles: [first, last] });
  assert.deepEqual(writes, [{ id: 'a', packed: packTile(first) }, { id: 'a', packed: packTile(last) }]);
});

test('a nested tile array commits as one edit', async () => {
  const renderer = recordAdditions(), progress = [];
  await loadScene(renderer, { mode: 'add', tiles: [[tile('a'), tile('b')]], onProgress: p => progress.push(p) });
  assert.deepEqual(renderer.edits, [['a', 'b']]);
  assert.deepEqual(progress, [{ completed: 0, total: 2 }, { completed: 2, total: 2 }]);
});

test('cancellation stops before the next tile and closes the iterator', async () => {
  const controller = new AbortController(), { signal } = controller;
  let closed = false, loads = 0;
  function* tiles() {
    try {
      yield tile('first');
      assert.fail('pulled after cancellation');
    } finally { closed = true; }
  }
  const renderer = { load() { loads++; }, async addTile() {} };
  await assert.rejects(loadScene(renderer, {
    tiles: tiles(), signal, onProgress({ completed }) { if (completed) controller.abort(); },
  }), { name: 'AbortError' });
  assert.ok(closed);
  await assert.rejects(loadScene(renderer, { pack, signal }), { name: 'AbortError' });
  assert.equal(loads, 1);
});

function browser() {
  const frames = new Map(), draws = [], errors = [];
  let id = 0, resize, lost;
  const win = Object.assign(new EventTarget(), {
    navigator: { gpu: {} }, devicePixelRatio: 2,
    requestAnimationFrame(fn) { frames.set(++id, fn); return id; },
    cancelAnimationFrame(key) { frames.delete(key); },
    ResizeObserver: class {
      constructor(fn) { resize = fn; }
      observe(target) { assert.equal(target, canvas); }
      disconnect() { resize = undefined; }
    },
  });
  const doc = Object.assign(new EventTarget(), { defaultView: win, hidden: false });
  const canvas = { ownerDocument: doc, clientWidth: 800, clientHeight: 450, width: 300, height: 150 };
  const renderer = {
    disposed: 0, skip: false,
    setSamples(count) { this.samples = count; },
    draw(input) { draws.push(input); return !this.skip; },
    dispose() { this.disposed++; },
  };
  const create = (target, { onDeviceLost, ...options }) => {
    assert.equal(target, canvas);
    renderer.options = options;
    renderer.samples = options.samples ?? 1;
    lost = onDeviceLost;
    return renderer;
  };
  return {
    win, canvas, renderer, frames, draws, errors,
    start(options, factory = create) {
      return startPage(canvas, { frame: () => ({}), onError: error => errors.push(error), ...options },
        factory, renderer => renderer.sceneRevision);
    },
    tick(now = 100) {
      assert.equal(frames.size, 1);
      const [[key, callback]] = frames;
      frames.delete(key);
      return callback(now);
    },
    hidden(value) { doc.hidden = value; doc.dispatchEvent(new Event('visibilitychange')); },
    hide(persisted) { win.dispatchEvent(Object.assign(new Event('pagehide'), { persisted })); },
    resize() { resize(); },
    lose(error) { lost(error); },
  };
}

test('a page look reads committed facts on each draw and adds only the supplied visible plane', async () => {
  const b = browser();
  const input = { camera: { focus: 300, blur: 1 } };
  const page = b.start({
    look: 'outdoor-v1', tier: 'high', disable: ['bloom'],
    setup({ renderer }) { renderer.facts = { lamps: true, tileLight: true }; },
    frame: () => input,
    facts(info, source) {
      assert.equal(source, input);
      return info.now === 100 ? { waterPlane: 0 } : {};
    },
    onDraw(_, frame) { assert.equal(frame, b.draws.at(-1)); },
  });
  await setImmediate();
  await b.tick();
  b.renderer.facts = { lamps: false, tileLight: false };
  await b.tick(116);
  const [first, second] = b.draws.map(f => f.dynamics.effects);
  assert.equal(first.shadowRange, 250);
  assert.equal(first.mirror, 0);
  assert.ok(first.wallBounce && first.cityLights && !first.bloom);
  assert.ok(!second.wallBounce && !second.cityLights && !('mirror' in second));
  assert.equal(input.dynamics, undefined);
  assert.deepEqual(b.errors, []);
  page.dispose();
});

test('a still retries a skipped draw, coalesces requests, resizes and survives the page cache', async () => {
  const b = browser(), input = {}, sizes = [];
  let cleanup = 0, shown = 0;
  const page = b.start({
    continuous: false, pixelRatio: 1.5,
    setup: () => () => { cleanup++; },
    frame({ aspect, requested }) { assert.ok(requested); sizes.push(aspect); return input; },
    onDraw(info, result) { assert.equal(result, input); shown++; },
  });
  await setImmediate();
  assert.deepEqual([b.canvas.width, b.canvas.height], [1200, 675]);
  b.renderer.skip = true;
  await b.tick();
  assert.equal(shown, 0);
  b.renderer.skip = false;
  await b.tick();
  assert.equal(b.draws[0], input);
  assert.equal(shown, 1);
  assert.equal(b.frames.size, 0);
  page.request();
  page.request();
  b.canvas.clientWidth = 0;
  await b.tick();
  assert.equal(b.frames.size, 0);
  b.canvas.clientWidth = 600;
  b.resize();
  await b.tick();
  assert.deepEqual(sizes, [16 / 9, 16 / 9, 4 / 3]);
  b.hidden(true);
  page.request();
  b.hide(true);
  assert.equal(b.frames.size, 0);
  assert.equal(b.renderer.disposed, 0);
  b.hidden(false);
  assert.equal(b.frames.size, 1);
  b.hide(false);
  page.dispose();
  page.request();
  b.win.dispatchEvent(new Event('resize'));
  assert.ok(page.signal.aborted);
  assert.deepEqual([cleanup, b.renderer.disposed, b.frames.size], [1, 1, 0]);
  assert.deepEqual(b.errors, []);
});

test('continuous rendering respects a pixel budget and waits for submitted work', async () => {
  const b = browser(), intervals = [];
  let release, playing = true;
  const page = b.start({
    continuous: () => playing, maxPixels: 400 * 225,
    frame({ interval }) { intervals.push(interval); return {}; },
    onDraw: () => new Promise(resolve => { release = resolve; }),
  });
  await setImmediate();
  assert.deepEqual([b.canvas.width, b.canvas.height], [400, 225]);
  const pending = b.tick();
  page.request();
  assert.equal(b.frames.size, 0);
  release();
  await pending;
  b.hidden(true);
  assert.equal(b.frames.size, 0);
  b.hidden(false);
  const resumed = b.tick(5000);
  playing = false;
  release();
  await resumed;
  assert.equal(intervals[1], 0);
  assert.equal(b.frames.size, 0);
  page.dispose();
});

test('tier defaults accept overrides, and device loss stops all later draws', async () => {
  const b = browser(), error = new Error('device lost');
  const page = b.start({ tier: 'medium', rendererOptions: { samples: 4, closeView: true } });
  await setImmediate();
  const { width, height } = tierCanvasSize('medium', 800, 450, 2);
  assert.deepEqual([b.canvas.width, b.canvas.height], [width, height]);
  assert.deepEqual(b.renderer.options, { ...tierRendererOptions('medium'), samples: 4, closeView: true });
  await b.tick();
  assert.equal(b.frames.size, 1);
  b.lose(error);
  b.lose(error);
  page.request();
  assert.deepEqual(b.errors, [error]);
  assert.deepEqual([b.renderer.disposed, b.frames.size], [1, 0]);
});

test('tier pages limit once in effect and report exactly what they draw', async () => {
  const input = { camera: { focus: 300, blur: 4 }, dynamics: { version: 1, signals: {}, effects: { bloom: 1 } } };
  const limited = limitFrame('low', input);
  for (const [value, options, expected] of [[input, {}, limited], [limited, {}, limited], [input, { limitFrames: false }, input]]) {
    const b = browser();
    let seen;
    const page = b.start({ tier: 'low', ...options, frame: () => value, onDraw(info, output) { seen = output; } });
    await setImmediate();
    await b.tick();
    assert.equal(seen, b.draws[0]);
    assert.deepEqual(seen, expected);
    page.dispose();
  }
  assert.equal(input.dynamics.effects.bloom, 1);
});

test('startup and frame errors go to the caller, including a missing WebGPU API', async () => {
  const b = browser();
  delete b.win.navigator.gpu;
  runPage(b.canvas, { frame: assert.fail, onError: error => b.errors.push(error) });
  await setImmediate();
  assert.match(b.errors[0].message, /WebGPU.*HTTPS/);
  assert.match(b.errors[0].message, /iOS 26/);
  const c = browser();
  c.start({ frame() { throw new Error('bad input'); } });
  await setImmediate();
  await c.tick();
  assert.match(c.errors[0].message, /bad input/);
  assert.deepEqual([c.renderer.disposed, c.frames.size], [1, 0]);
});

test('pagehide during creation disposes a late renderer before setup', async () => {
  const b = browser();
  let resolve;
  b.start({ setup: assert.fail }, () => new Promise(done => { resolve = done; }));
  b.hide(false);
  resolve(b.renderer);
  await setImmediate();
  assert.equal(b.renderer.disposed, 1);
  assert.equal(b.frames.size, 0);
  assert.deepEqual(b.errors, []);
});

function phone() {
  const b = browser();
  Object.assign(b.win.navigator, { userAgent: 'Mozilla/5.0 (iPhone) Safari', maxTouchPoints: 5, hardwareConcurrency: 6 });
  Object.assign(b.win, { screen: { width: 390, height: 844 }, devicePixelRatio: 3 });
  Object.assign(b.canvas, { clientWidth: 390, clientHeight: 844 });
  return b;
}

// Drive the RAF and the queue independently. Waiting for the queue inside
// the RAF would deadlock this clock. No wall-clock sleeps or GPU are needed.
function withQueue(service = 8, delay = 0) {
  const b = phone(), jobs = [];
  let now = 0, end = 0, peak = 0, issued = 0;
  const queue = {
    onSubmittedWorkDone() {
      const id = issued++;
      end = Math.max(end, now) + (typeof service === 'function' ? service(id) : service);
      const due = end + (typeof delay === 'function' ? delay(id) : delay);
      return new Promise((resolve, reject) => {
        jobs.push({ due, resolve, reject });
        peak = Math.max(peak, jobs.length);
      });
    },
  };
  b.win.performance = { now: () => now };
  b.canvas.getContext = () => ({ getConfiguration: () => ({ device: { queue } }) });
  async function finish(until) {
    jobs.sort((a, b) => a.due - b.due);
    while (jobs.length && jobs[0].due <= until) {
      now = jobs[0].due;
      jobs.shift().resolve();
      await Promise.resolve();
    }
    now = until;
  }
  async function tick(stamp) {
    await finish(stamp);
    await b.tick(stamp);
  }
  async function run(first, last) {
    for (let i = first; i <= last; i++) await tick(i * 1000 / 60);
  }
  return { ...b, jobs, finish, tick, run, occupy(until) { end = until; }, get peak() { return peak; } };
}

test('cold shader work releases the loader on the first fence and starts timing on the first normal one', async () => {
  const b = withQueue(id => [12_000, 4000][id] ?? 8), ready = [], recovered = [], frames = [];
  let loading = false;
  const page = b.start({
    tier: 'auto', loading: () => loading, onRecover: error => recovered.push(error),
    onFirstFrame(reason) { ready.push(reason); loading = false; },
    onDraw(info) { frames.push(info); if (!ready.length) loading = true; },
  });
  await setImmediate();
  await b.run(0, 8);
  await b.tick(11_999);
  assert(loading);
  assert.equal(b.draws.length, 2);
  assert.equal(page.frameStats().submittedFps, null);
  await b.finish(12_000);
  assert(!loading);
  assert.deepEqual(ready, ['completed']);
  assert.equal(page.frameStats().inFlight, 1);
  await b.tick(15_999);
  assert.equal(b.draws.length, 2);
  await b.tick(16_000);
  assert.equal(frames[2].interval, 0);
  assert.equal(page.frameStats().medianLatencyMs, null);
  await b.finish(16_008);
  const first = page.frameStats();
  assert.equal(first.medianLatencyMs, 8);
  assert.equal(first.submittedFps, null);
  assert.equal(first.finishedFps, null);
  assert.equal(first.lowFps, null);
  await b.run(961, 1140);
  await b.finish(19_050);
  const stats = page.frameStats();
  for (const key of ['submittedFps', 'finishedFps', 'lowFps']) assert.equal(Math.round(stats[key]), 30);
  assert.equal(stats.medianLatencyMs, 8);
  assert(frames.every(info => info.quality.step === 0));
  assert.deepEqual(ready, ['completed']);
  assert.deepEqual(recovered, []);
  assert.deepEqual(b.errors, []);
  page.dispose();
});

test('no startup samples enter either rate even without a loading callback', async () => {
  const b = withQueue(id => id === 0 ? 12_000 : id === 1 ? 4000 : 8);
  const page = b.start({ tier: 'auto' });
  await setImmediate();
  await b.run(0, 7);
  assert.equal(page.frameStats().submittedFps, null);
  await b.tick(12_100);
  await b.tick(16_000);
  const stats = page.frameStats();
  for (const key of ['submittedFps', 'finishedFps', 'lowFps', 'medianLatencyMs']) assert.equal(stats[key], null, key);
  await b.finish(16_008);
  assert.equal(page.frameStats().medianLatencyMs, 8);
  await b.run(961, 980);
  await b.finish(16_350);
  const settled = page.frameStats();
  for (const key of ['submittedFps', 'finishedFps', 'lowFps']) assert.equal(Math.round(settled[key]), 30);
  page.dispose();
});

test('scene, load and sample changes restore the longer startup grace period', async () => {
  for (const change of ['scene', 'load', 'replace', 'samples']) {
    const b = withQueue(), recovered = [], ready = [];
    let scene = 'day', loading = false, step;
    const page = b.start({
      tier: 'auto', sceneKey: () => scene, loading: () => loading,
      onFirstFrame: reason => ready.push(reason), onRecover: error => recovered.push(error),
      onDraw(info) { step = info.quality.step; },
    });
    await setImmediate();
    await b.run(0, 120);
    await b.finish(2010);
    if (change === 'scene') scene = 'night';
    if (change === 'load') loading = true;
    if (change === 'replace') b.renderer.sceneRevision = 1;
    if (change === 'samples') b.renderer.setSamples(4);
    b.occupy(26_000);
    await b.run(122, 130);
    await b.tick(24_100);
    assert.deepEqual(recovered, [], change);
    loading = false;
    await b.tick(26_050);
    await b.run(1564, 1740);
    assert.equal(step, 0);
    assert.equal(Math.round(page.frameStats().lowFps), 30);
    assert.deepEqual(ready, ['completed']);
    assert.deepEqual(b.errors, []);
    page.dispose();
  }
});

test('a still can leave the loader without another RAF or a working queue', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const reason of ['unavailable', 'timeout', 'completed']) {
    const b = reason === 'unavailable' ? phone() : withQueue(8);
    const ready = [];
    const page = b.start({ continuous: false, tier: 'auto', onFirstFrame: value => ready.push(value) });
    await setImmediate();
    await b.tick(0);
    assert.equal(b.frames.size, 0);
    if (reason === 'completed') await b.finish(8);
    if (reason === 'timeout') assert.deepEqual(ready, []);
    t.mock.timers.tick(30_001);
    assert.deepEqual(ready, [reason]);
    if (reason === 'timeout') await b.finish(8);
    assert.deepEqual(ready, [reason]);
    page.dispose();
  }
});

test('a fixed desktop page can observe readiness without probing every draw', async () => {
  const b = withQueue(500), ready = [];
  Object.assign(b.win.navigator, { userAgent: '', maxTouchPoints: 0 });
  const page = b.start({ tier: 'medium', onFirstFrame: result => ready.push(result) });
  await setImmediate();
  await b.run(0, 12);
  assert.equal(b.draws.length, 13);
  assert.equal(b.jobs.length, 1);
  await b.finish(500);
  assert.deepEqual(ready, ['completed']);
  assert.equal(page.frameStats().supported, false);
  page.dispose();
});

test('a fast queue with a constant notification delay keeps its cadence and quality', async () => {
  const b = withQueue(8, 28);
  let step;
  const page = b.start({ tier: 'auto', onDraw(info) { step = info.quality.step; } });
  await setImmediate();
  await b.run(0, 360);
  assert.equal(b.draws.length, 181);
  assert.equal(b.peak, 2);
  assert.equal(step, 0);
  await b.finish(6050);
  const stats = page.frameStats();
  assert.equal(stats.inFlight, 0);
  assert(!stats.behind);
  assert.equal(Math.round(stats.medianLatencyMs), 36);
  for (const key of ['submittedFps', 'finishedFps', 'lowFps']) assert.equal(Math.round(stats[key]), 30);
  page.dispose();
});

test('paired completion notifications count both frames without a false slowdown', async () => {
  const b = withQueue(8, id => id % 2 ? 0 : 1000 / 30), steps = [];
  const page = b.start({ tier: 'auto', onDraw(info) { steps.push(info.quality.step); } });
  await setImmediate();
  await b.run(0, 358);
  await b.finish(6040);
  const stats = page.frameStats();
  assert.equal(steps.length, 180);
  assert(steps.every(step => step === 0));
  assert.equal(Math.round(stats.finishedFps), 30);
  assert.equal(Math.round(stats.lowFps), 15);
  assert.equal(stats.inFlight, 0);
  page.dispose();
});

test('rising latency can request a drain before reaching the absolute limit', async () => {
  const b = withQueue(8, id => id < 6 ? 0 : 49), draws = [];
  const page = b.start({ tier: 'auto', onDraw(info) { draws.push(info); } });
  await setImmediate();
  await b.run(0, 180);
  assert(draws.some(info => info.interval > 50));
  assert(draws.every(info => info.quality.step === 0));
  assert.equal(b.peak, 2);
  page.dispose();
});

test('a late completion affects the slowest percent even when submissions stay regular', async () => {
  const b = withQueue(6, id => id === 10 ? 25 : 0);
  const page = b.start({ tier: 'low', maxFps: 30 });
  await setImmediate();
  await b.run(0, 200);
  await b.finish(3350);
  const stats = page.frameStats();
  assert.equal(Math.round(stats.submittedFps), 30);
  assert.equal(Math.round(stats.finishedFps), 30);
  assert.equal(Math.round(stats.lowFps), Math.round(1000 / (1000 / 30 + 25)));
  page.dispose();
});

test('steady animation callbacks cannot build a queue on a persistently slow GPU', async () => {
  const b = withQueue(56), steps = [];
  let elapsed = 0, last;
  const page = b.start({ tier: 'auto', frame({ interval, now, quality }) {
    last = now;
    elapsed += interval;
    steps.push(quality.step);
    return {};
  } });
  await setImmediate();
  await b.run(0, 360);
  assert.equal(b.peak, 2);
  assert(b.draws.length < 120);
  assert(steps.at(-1) > 0);
  assert(page.frameStats().finishedFps < 22);
  assert.equal(Math.round(elapsed), Math.round(last));
  assert.deepEqual(b.errors, []);
  page.dispose();
});

test('an inherited backlog drains completely before more work, without penalising a recovered GPU', async () => {
  const b = withQueue(30), times = [];
  const page = b.start({ tier: 'auto', async onDraw(info) { times.push(info); } });
  await setImmediate();
  // Nine frames of work already on the device, at 30 completions per second.
  b.occupy(9 * 1000 / 30);
  await b.run(0, 18);
  assert.equal(b.draws.length, 2);
  assert(page.frameStats().behind);
  await b.tick(345);
  assert.equal(page.frameStats().inFlight, 1);
  assert.equal(b.draws.length, 2);
  await b.run(22, 240);
  assert(times[2].interval > 300);
  assert(times.every(i => i.quality.step === 0));
  assert(!page.frameStats().behind);
  b.occupy(4300);
  await b.run(241, 252);
  assert(page.frameStats().behind);
  await b.run(253, 420);
  assert(times.every(i => i.quality.step === 0));
  assert.equal(b.peak, 2);
  page.dispose();
});

test('a rejected completion signal returns to callback pacing', async () => {
  const b = withQueue(10), ready = [];
  const page = b.start({ tier: 'auto', onFirstFrame: result => ready.push(result) });
  await setImmediate();
  await b.tick(0);
  b.jobs.shift().reject(new Error('unavailable'));
  await Promise.resolve();
  await b.run(1, 120);
  assert.equal(b.draws.length, 61);
  const stats = page.frameStats();
  assert.equal(stats.supported, false);
  assert.equal(stats.finishedFps, null);
  assert.equal(stats.inFlight, null);
  assert.deepEqual(ready, ['unavailable']);
  assert.equal(Math.round(stats.submittedFps), 30);
  assert.deepEqual(b.errors, []);
  page.dispose();
});

test('matched input and output rates cannot qualify a deep queue for an upgrade', () => {
  const q = pageQuality({ mobile: true }, 'auto');
  for (let i = 0; i < 34; i++) q.sample(50);
  assert.equal(q.state.step, 1);
  assert(!queueBehind(2, 36, 30));
  assert(queueBehind(2, 260, 30));
  assert(queueBehind(9, 36, 30));
  for (let i = 0; i < 1200; i++) q.sample(1000 / 30, { behind: queueBehind(9, 280, 30) });
  assert.equal(q.state.step, 1);
  for (let i = 0; i < 90; i++) q.sample(1000 / 30, { skipped: i % 4 === 0 });
  assert(q.state.step > 1);
});

test('returning to the foreground drains old submissions without timing the pause', async () => {
  const b = withQueue(30), times = [];
  const page = b.start({ tier: 'auto', onDraw(info) { times.push(info); } });
  await setImmediate();
  b.occupy(1000);
  await b.run(0, 2);
  b.hidden(true);
  b.hidden(false);
  await b.tick(1040);
  assert.equal(b.draws.length, 2);
  await b.tick(1080);
  assert.equal(times.at(-1).interval, 0);
  assert.equal(page.frameStats().finishedFps, null);
  page.dispose();
});

test('one unresolved fence is covered by a later one and cannot leak unlimited observers', async () => {
  const b = withQueue(8, id => !id ? Infinity : 0);
  const page = b.start({ tier: 'auto' });
  await setImmediate();
  await b.run(0, 240);
  assert(b.peak <= 3);
  assert.equal(b.draws.length, 121);
  assert.equal(b.jobs.length, 2);
  page.dispose();
});

test('a warm queue that stops progressing has a shorter recovery deadline', async () => {
  const b = withQueue(), recovered = [];
  const page = b.start({ tier: 'auto', onRecover: error => recovered.push(error) });
  await setImmediate();
  await b.run(0, 120);
  await b.finish(2010);
  b.occupy(50_000);
  await b.run(122, 130);
  await b.tick(21_600);
  assert.deepEqual(recovered, []);
  await b.tick(22_400);
  await setImmediate();
  assert.equal(recovered.length, 1);
  page.dispose();
});

test('a wedged queue takes the single recovery path instead of submitting indefinitely', async () => {
  const b = withQueue(5, () => Infinity), recovered = [];
  const page = b.start({ tier: 'auto', onRecover(error) { recovered.push(error); b.jobs.length = 0; } });
  await setImmediate();
  await b.run(0, 179);
  assert.equal(b.draws.length, 2);
  assert.equal(b.jobs.length, 2);
  await b.tick(59_000);
  assert.deepEqual(recovered, []);
  await b.tick(60_500);
  await setImmediate();
  assert.match(recovered[0].message, /queue/);
  assert.equal(page.frameStats().inFlight, null);
  await b.run(3631, 3640);
  await b.tick(121_000);
  assert.equal(recovered.length, 1);
  assert.equal(b.errors.length, 1);
  assert(page.signal.aborted);
  assert.equal(b.draws.length, 4);
});

test('late queue results on a lost device cannot update the replacement', async () => {
  const b = withQueue(40), ready = [];
  const page = b.start({ tier: 'auto', onFirstFrame: result => ready.push(result) });
  await setImmediate();
  await b.run(0, 2);
  b.lose(new Error('device lost'));
  await setImmediate();
  b.jobs.pop().reject(new Error('cancelled'));
  await b.finish(100);
  assert.deepEqual(ready, []);
  assert.equal(page.frameStats().medianLatencyMs, null);
  await b.tick(110);
  assert.equal(page.frameStats().inFlight, 1);
  await b.finish(170);
  assert.deepEqual(ready, ['completed']);
  assert.equal(page.frameStats().medianLatencyMs, 40);
  assert.deepEqual(b.errors, []);
  page.dispose();
});

test('phone selection works without Client Hints, memory, timestamps or an adapter query', () => {
  const { win } = phone();
  const device = pageCapabilities(win);
  assert.equal(device.mobile, true);
  assert.equal(pickTier(device), 'low');
  win.navigator.userAgent = '';
  win.screen = { width: 844, height: 390 };
  assert.equal(pageCapabilities(win).mobile, true);
  win.screen = { width: 1024, height: 768 };
  win.navigator.platform = 'MacIntel';
  assert.equal(pageCapabilities(win).tablet, true);
  win.navigator.maxTouchPoints = 0;
  assert.equal(pageCapabilities(win).mobile, false);
  assert.equal(pageCapabilities(win).tablet, false);
});

test('cap keeps a fractional deadline at 30, 60, 90 and 120 Hz and never draws a catch-up pair', () => {
  for (const hz of [30, 60, 90, 120]) {
    const pacer = framePacer(), draws = [];
    for (let i = 0; i <= 3 * hz; i++) {
      const time = Math.round(i * 1000 / hz);
      if (pacer.accepts(time, 30)) draws.push(time);
    }
    assert.deepEqual(draws, Array.from({ length: 91 }, (_, i) => Math.round(i * 1000 / 30)));
    assert(pacer.accepts(5010, 30));
    assert(!pacer.accepts(5027, 30));
    assert(pacer.accepts(5043, 30));
    pacer.reset();
    assert(pacer.accepts(5050, 30));
  }
});

test('Auto scales before reducing live effects and backs off after a failed increase', () => {
  const q = pageQuality({ mobile: true }, 'auto');
  const sample = (ms, count) => { for (let i = 0; i < count; i++) q.sample(ms); };
  assert.equal(q.fps, 30);
  const initial = q.profile.effects;
  assert(initial.wireAa && initial.groundCover > 0);
  assert.equal(getTier('low').effects.groundCover, 0);
  for (const scale of [0.93, 0.86, 0.79, 0.72, 0.65]) {
    sample(50, 34);
    assert.equal(q.state.scale, scale);
    assert.deepEqual(q.profile.effects, initial);
  }
  sample(50, 34);
  assert(q.profile.effects.groundCover < initial.groundCover && q.smooth);
  sample(50, 160);
  assert.equal(q.state.step, 7);
  assert.equal(q.state.scale, 0.65);
  assert.equal(q.smooth, false);
  sample(1000 / 30, 600);
  assert.equal(q.state.step, 7);
  sample(1000 / 30, 200);
  assert.equal(q.state.step, 6);
  sample(50, 45);
  assert.equal(q.state.step, 7);
  sample(1000 / 30, 900);
  assert.equal(q.state.step, 7);
  sample(1000 / 30, 630);
  assert.equal(q.state.step, 6);
  q.select('auto', true);
  assert.equal(q.state.step, 7);
  assert.equal(q.state.scale, 0.65);
});

test('30 Hz power saving and a single long stall leave the phone profile alone', () => {
  const q = pageQuality({ mobile: true }, 'auto');
  for (let i = 0; i < 900; i++) q.sample(i === 150 ? 1600 : [33, 33, 34][i % 3]);
  assert.deepEqual(q.state, { tier: 'low', automatic: true, step: 0, scale: 1 });
  assert.throws(() => q.setMaxFps(0), RangeError);
  assert.throws(() => q.setMaxFps(Infinity), RangeError);
});

test('Auto draws synchronously and advances motion by elapsed draw time at either refresh rate', async () => {
  for (const hz of [30, 120]) {
    const b = phone(), output = [], input = { camera: { focus: 50, blur: 3 } };
    const page = b.start({
      tier: 'auto', frame: () => input,
      onDraw(info, frame) { output.push({ ...info, frame }); },
    });
    await setImmediate();
    const first = b.tick(0);
    assert.equal(output.length, 1);
    await first;
    for (let i = 1; i <= hz * 2; i++) await b.tick(i * 1000 / hz);
    assert.equal(output.length, 61);
    assert.equal(Math.round(output.reduce((sum, d) => sum + d.interval, 0)), 2000);
    assert.equal(output[0].drawInterval, 0);
    assert(output.every(d => d.quality.step === 0 && d.frame.dynamics.effects.edgeAa && !d.frame.camera.blur));
    assert.equal(input.dynamics, undefined);
    assert.equal(b.renderer.options.vertexLimit, 3_000_000);
    assert.equal(b.renderer.options.samples, 1);
    assert.deepEqual(b.errors, []);
    page.dispose();
  }
});

test('a resolved onDraw promise keeps the cap and a long capture breaks the interval', async () => {
  const b = phone(), output = [];
  const page = b.start({ tier: 'auto', async onDraw(info) { output.push(info); } });
  await setImmediate();
  for (const now of [0, 17, 33, 50, 67, 2000, 2017, 2033]) await b.tick(now);
  assert.deepEqual(output.map(info => info.now), [0, 33, 67, 2000, 2033]);
  assert.deepEqual(output.map(info => info.drawInterval), [0, 33, 34, 0, 33]);
  assert.deepEqual(output.map(info => info.interval), [0, 33, 34, 0, 33]);
  page.dispose();
});

test('loading, uploads, interrupted presentations, resize and background time are excluded', async () => {
  const b = phone();
  let loading = true, now = 0, seen;
  const page = b.start({ tier: 'auto', loading: () => loading, onDraw(info) { seen = info; } });
  await setImmediate();
  async function frames(count, each = () => {}) {
    for (let i = 0; i < count; i++) { each(); await b.tick(now += 50); }
  }
  await frames(60);
  assert.equal(seen.drawInterval, 0);
  loading = false;
  b.renderer.uploading = true;
  await frames(60);
  b.renderer.uploading = false;
  await frames(50, () => { b.canvas.clientWidth += 2; b.resize(); });
  b.renderer.skip = true;
  await frames(5);
  b.renderer.skip = false;
  await frames(1);
  assert.equal(seen.drawInterval, 0);
  b.hidden(true);
  now += 60_000;
  assert.equal(b.frames.size, 0);
  b.hidden(false);
  await frames(1);
  assert.equal(seen.interval, 0);
  assert.equal(seen.quality.step, 0);
  const before = b.canvas.width;
  await frames(36);
  assert.equal(seen.quality.step, 1);
  assert.equal(b.canvas.width, Math.round(before * 0.93));
  assert.equal(b.renderer.disposed, 0);
  page.dispose();
});

test('short streaming edits exclude both adjacent intervals but allow adaptation between edits', async () => {
  const b = phone(), output = [];
  const page = b.start({ tier: 'auto', onDraw(info) { output.push(info); } });
  await setImmediate();
  for (let i = 0; i < 50; i++) {
    b.renderer.uploading = i % 8 === 0;
    await b.tick(i * 50);
  }
  assert.equal(output.at(-1).quality.step, 1);
  assert.equal(output[8].drawInterval, 0);
  assert.equal(output[9].drawInterval, 0);
  assert.equal(output[10].drawInterval, 50);
  page.dispose();
});

test('manual tier and cap changes reuse setup, renderer and demand scheduling', async () => {
  const b = phone();
  let setups = 0, latest;
  const page = b.start({ tier: 'auto', continuous: false, setup() { setups++; }, onDraw(info) { latest = info; } });
  await setImmediate();
  await b.tick(0);
  assert.equal(b.frames.size, 0);
  page.setTier('high');
  page.setMaxFps(30);
  await b.tick(50);
  assert.equal(latest.quality.tier, 'high');
  assert.equal(latest.quality.automatic, false);
  assert.equal(b.renderer.samples, 4);
  page.request();
  await b.tick(67);
  assert.equal(b.draws.length, 2);
  await b.tick(83);
  assert.equal(b.frames.size, 0);
  page.setTier('auto');
  page.setMaxFps();
  await b.tick(150);
  assert.equal(b.renderer.samples, 1);
  assert.equal(latest.quality.automatic, true);
  assert.equal(setups, 1);
  assert.equal(b.renderer.disposed, 0);
  assert.deepEqual(b.errors, []);
  page.dispose();
});

test('one loss reopens at lower cost, isolates a late setup, and a second loss stops', async () => {
  const b = phone(), signals = [], cleaned = [], recovered = [];
  let release, step;
  const page = b.start({
    tier: 'auto', rendererOptions: { samples: 4, shadowSize: 4096 },
    onRecover: error => recovered.push(error),
    async setup({ signal, fail, quality }) {
      signals.push(signal);
      if (signals.length === 1) {
        await new Promise(resolve => { release = resolve; });
        fail(new Error('stale failure'));
      }
      step = quality.step;
      return () => cleaned.push(signal);
    },
  });
  await setImmediate();
  const first = new Error('device lost'), second = new Error('lost again');
  b.lose(first);
  await setImmediate();
  assert(signals[0].aborted && !signals[1].aborted && !page.signal.aborted);
  assert.equal(step, 3);
  assert.equal(b.renderer.options.samples, 1);
  assert.equal(b.renderer.options.shadowSize, 1024);
  release();
  await setImmediate();
  assert.deepEqual(cleaned, [signals[0]]);
  await b.tick();
  assert.deepEqual(b.errors, []);
  b.lose(second);
  assert.deepEqual(recovered, [first]);
  assert.deepEqual(b.errors, [second]);
  assert.deepEqual(cleaned, signals);
  assert(page.signal.aborted && signals[1].aborted);
  assert.equal(b.renderer.disposed, 2);
  assert.equal(b.frames.size, 0);
});
