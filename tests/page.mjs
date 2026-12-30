import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { limitFrame, loadScene, packSource, packTile, runPage, tierCanvasSize, tierRendererOptions } from '../sdk/index.js';
import { startPage } from '../sdk/page.js';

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
    draw(input) { draws.push(input); return !this.skip; },
    dispose() { this.disposed++; },
  };
  const create = (target, { onDeviceLost, ...options }) => {
    assert.equal(target, canvas);
    renderer.options = options;
    lost = onDeviceLost;
    return renderer;
  };
  return {
    win, canvas, renderer, frames, draws, errors,
    start(options, factory = create) {
      return startPage(canvas, { frame: () => ({}), onError: error => errors.push(error), ...options }, factory);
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
