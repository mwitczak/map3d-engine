import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  tileRing,
  nearReach,
  selectDetail,
  estimateTileBytes,
  createTileStreamer,
} from '../sdk/index.js';

function makeTile(id, detail = 'near') {
  const packedSize = detail === 'near' ? 1000 : detail === 'far' ? 400 : 120;
  return {
    id,
    packed: new ArrayBuffer(packedSize),
  };
}

function createMockRenderer({ onDeviceLost, onAddTile, onReplaceTile, onRemoveTile } = {}) {
  const resident = new Map();
  let scene = null;
  let disposed = false;
  let lost = false;
  const ops = [];

  return {
    resident,
    ops,
    get scene() { return scene; },
    get disposed() { return disposed; },
    load(s) {
      scene = s;
      ops.push({ type: 'load', scene: s });
    },
    async addTile(tile, { signal } = {}) {
      ops.push({ type: 'addTile', id: tile.id });
      if (onAddTile) await onAddTile(tile, signal);
      if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError');
      if (disposed || lost) throw new Error('Renderer lost');
      resident.set(tile.id, tile);
    },
    async replaceTile(tile, { signal } = {}) {
      ops.push({ type: 'replaceTile', id: tile.id });
      if (onReplaceTile) await onReplaceTile(tile, signal);
      if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError');
      if (disposed || lost) throw new Error('Renderer lost');
      resident.set(tile.id, tile);
    },
    removeTile(id) {
      ops.push({ type: 'removeTile', id });
      onRemoveTile?.(id);
      return resident.delete(id);
    },
    draw() {
      return !disposed && !lost;
    },
    dispose() {
      disposed = true;
      ops.push({ type: 'dispose' });
    },
    triggerLoss(err = new Error('Simulated GPU device loss')) {
      lost = true;
      onDeviceLost?.(err);
    },
  };
}

function deferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

test('tileRing builds a sorted 3x3 window and streamer shifts tiles cleanly on camera movement', async () => {
  const ring = tileRing([10, 10], { tileSize: 256, radius: 1 });
  assert.equal(ring.length, 9);
  assert.equal(ring[0].id, '0,0');
  assert.equal(ring[0].distance, 0);
  for (let i = 1; i < ring.length; i++) {
    assert.ok(ring[i].distance >= ring[i - 1].distance);
  }

  const renderer = createMockRenderer();
  const built = [];
  const evicted = [];
  const streamer = createTileStreamer({
    renderer,
    tileSize: 256,
    radius: 1,
    levels: [{ name: 'near', maxDistance: 500 }],
    buildTile(req) {
      built.push(req.id);
      return makeTile(req.id, req.detail);
    },
    onTileEvicted(info) {
      evicted.push(info);
    },
  });

  streamer.update([10, 10]);
  await streamer.waitForIdle();
  assert.equal(built.length, 9);
  assert.equal(renderer.resident.size, 9);
  assert.equal(streamer.stats().resident, 9);

  built.length = 0;
  streamer.update([266, 10]);
  await streamer.waitForIdle();

  assert.deepEqual(
    evicted.map(e => e.id).sort(),
    ['-1,-1', '-1,0', '-1,1'],
    'trailing column is evicted when camera shifts +1 tile along X',
  );
  assert.ok(evicted.every(e => e.reason === 'out-of-range'));
  assert.deepEqual(
    built.sort(),
    ['2,-1', '2,0', '2,1'],
    'only the 3 newly entered tiles are built while the 6 overlapping tiles stay untouched',
  );
  assert.equal(renderer.resident.size, 9);
});

test('LOD hysteresis prevents threshold flickering and handles limit-triggered degradation', async () => {
  assert.equal(nearReach(0.15, 1000), 150);
  assert.equal(nearReach(0.15, 200), 120);
  assert.equal(nearReach(0.5, 1000), 240);

  const levels = [
    { name: 'near', maxDistance: 160 },
    { name: 'far', maxDistance: 360 },
    { name: 'bare', maxDistance: Infinity },
  ];
  assert.equal(selectDetail(155, undefined, levels, 8), 'near');
  assert.equal(selectDetail(165, 'near', levels, 8), 'near');
  assert.equal(selectDetail(168, 'near', levels, 8), 'near');
  assert.equal(selectDetail(168.1, 'near', levels, 8), 'far');
  assert.equal(selectDetail(158, 'far', levels, 8), 'far');
  assert.equal(selectDetail(152.1, 'far', levels, 8), 'far');
  assert.equal(selectDetail(152, 'far', levels, 8), 'near');

  const renderer = createMockRenderer();
  const history = [];
  const streamer = createTileStreamer({
    renderer,
    tileSize: 256,
    radius: 0,
    selectTiles([fx]) {
      return [
        { id: 'focus', distance: 0 },
        { id: 'adj', distance: Math.max(0, 256 - fx) },
      ];
    },
    levels: [
      { name: 'near', maxDistance: 160 },
      { name: 'far', maxDistance: 360 },
      { name: 'bare', maxDistance: Infinity },
    ],
    hysteresis: 8,
    buildTile(req) {
      history.push(`${req.id}:${req.detail}`);
      return makeTile(req.id, req.detail);
    },
  });

  streamer.update([101, 0]);
  await streamer.waitForIdle();
  assert.deepEqual(history, ['focus:near', 'adj:near']);
  history.length = 0;

  for (const fx of [91, 98, 93, 96]) {
    streamer.update([fx, 0]);
    await streamer.waitForIdle();
  }
  assert.deepEqual(history, [], 'hysteresis prevents rebuilds across +/-8m band');

  streamer.update([86, 0]);
  await streamer.waitForIdle();
  assert.deepEqual(history, ['adj:far']);
  history.length = 0;

  streamer.update([101, 0]);
  await streamer.waitForIdle();
  assert.deepEqual(history, []);

  streamer.update([106, 0]);
  await streamer.waitForIdle();
  assert.deepEqual(history, ['adj:near']);

  const degraded = [];
  const limitRenderer = createMockRenderer({
    onAddTile(tile) {
      if (tile.id === 'adj' && tile.packed.byteLength >= 400) {
        const err = new RangeError('Tile vertex limit');
        err.name = tile.packed.byteLength >= 1000 ? 'TileVertexLimitError' : 'TileGeometryLimitError';
        throw err;
      }
    },
  });
  const limitStreamer = createTileStreamer({
    renderer: limitRenderer,
    levels,
    selectTiles: () => [
      { id: 'focus', distance: 0 },
      { id: 'adj', distance: 50 },
    ],
    buildTile: req => makeTile(req.id, req.detail),
    onTileDegraded: info => degraded.push(`${info.id}:${info.detail}`),
  });
  limitStreamer.update([0, 0]);
  await limitStreamer.waitForIdle();
  assert.deepEqual(degraded, ['adj:far', 'adj:bare']);
  const residentAdj = limitStreamer.residentTiles().find(t => t.id === 'adj');
  assert.equal(residentAdj?.detail, 'bare');
});

test('memory budget and maxResidentTiles trigger deterministic eviction without exceeding limits', async () => {
  assert.ok(estimateTileBytes({ id: 't', meshes: [{ id: 'm', material: 'a', vertices: [[0, 0, 0]], indices: [0, 0, 0] }], instances: [] }) >= 64);

  const renderer = createMockRenderer();
  const evicted = [];
  const streamer = createTileStreamer({
    renderer,
    tileSize: 100,
    radius: 0,
    evictOutsideRange: false,
    memoryBudgetBytes: 1000,
    maxResidentTiles: 2,
    evictionPolicy: 'distance-lru',
    levels: [{ name: 'near', maxDistance: 500 }, { name: 'far', maxDistance: 1000 }],
    selectTiles([fx]) {
      if (fx === 0) return [{ id: 'a', distance: 0 }, { id: 'b', distance: 120 }];
      return [{ id: 'c', distance: 0 }, { id: 'a', distance: 90 }];
    },
    buildTile: req => ({ tile: makeTile(req.id, req.detail), bytes: 450 }),
    onTileEvicted: info => evicted.push(info),
  });

  streamer.update([0, 0]);
  await streamer.waitForIdle();
  assert.deepEqual(streamer.residentTiles().map(t => t.id), ['a', 'b']);
  assert.equal(streamer.stats().residentBytes, 900);

  streamer.update([100, 0]);
  await streamer.waitForIdle();
  assert.equal(evicted.length, 1);
  assert.equal(evicted[0].id, 'b');
  assert.equal(evicted[0].reason, 'budget');
  assert.deepEqual(streamer.residentTiles().map(t => t.id), ['c', 'a']);
  assert.ok(streamer.stats().residentBytes <= 1000);

  const evicted2 = [];
  const tightStreamer = createTileStreamer({
    renderer: createMockRenderer(),
    memoryBudgetBytes: 1000,
    levels: [{ name: 'near', maxDistance: 500 }],
    selectTiles: () => [
      { id: 'center', distance: 0 },
      { id: 'mid', distance: 50 },
      { id: 'edge', distance: 100 },
    ],
    buildTile: req => ({ tile: makeTile(req.id), bytes: 500 }),
    onTileEvicted: info => evicted2.push(info),
  });
  tightStreamer.update([0, 0]);
  await tightStreamer.waitForIdle();
  assert.deepEqual(tightStreamer.residentTiles().map(t => t.id), ['center', 'mid']);
  assert.equal(tightStreamer.stats().residentBytes, 1000);
});

function createBudgetRenderer(budget) {
  const stats = { peak: 0, rejected: 0 };
  const check = tile => {
    const total = [...renderer.resident.values()].reduce((sum, t) => sum + t.packed.byteLength, 0) + tile.packed.byteLength;
    if (total > budget) {
      stats.rejected++;
      throw 'tile buffer budget exceeded';
    }
    stats.peak = Math.max(stats.peak, total);
  };
  const renderer = createMockRenderer({ onAddTile: check, onReplaceTile: check });
  return { renderer, stats };
}
const details = streamer => streamer.residentTiles().map(t => `${t.id}:${t.detail}`);

test('LRU admits nearest tiles first, breaks ties by id and settles until demand changes', async () => {
  for (const limit of [{ maxResidentTiles: 1 }, { memoryBudgetBytes: 1000 }]) {
    const built = [];
    const streamer = createTileStreamer({
      ...limit, renderer: createMockRenderer(), evictionPolicy: 'lru',
      levels: [{ name: 'near', maxDistance: Infinity }],
      selectTiles: ([x]) => [{ id: 'b', distance: 1 }, { id: 'a', distance: x }],
      buildTile({ id }) {
        built.push(id);
        if (built.length > 6) throw new Error('Unstable admission');
        return makeTile(id);
      },
    });
    for (const x of [2, 1, 0, 2]) {
      const before = built.length;
      streamer.update([x, 0]);
      await streamer.waitForIdle();
      assert.equal(streamer.stats().desired, 2);
      assert.equal(streamer.stats().inFlight, 0);
      assert.deepEqual(details(streamer), [x > 1 ? 'b:near' : 'a:near']);
      if (x === 0) assert.equal(built.length, before);
      else assert.equal(built[before], x > 1 ? 'b' : 'a');
    }
    assert.ok(built.length <= 6);
    streamer.dispose();
  }
});

test('concurrent builds reserve uploads in distance order and share only available capacity', async () => {
  for (const limit of [{ maxResidentTiles: 2 }, { memoryBudgetBytes: 2000 }]) {
    const first = deferred(), uploads = deferred();
    const renderer = createMockRenderer({ onAddTile: () => uploads.promise });
    const streamer = createTileStreamer({
      ...limit, renderer, maxConcurrent: 3, levels: [{ name: 'near', maxDistance: Infinity }],
      selectTiles: () => ['a', 'b', 'c'].map((id, distance) => ({ id, distance })),
      buildTile: ({ id }) => id === 'a' ? first.promise : makeTile(id),
    });
    streamer.update([0, 0]);
    await Promise.resolve();
    first.resolve(makeTile('a'));
    await first.promise;
    await Promise.resolve();
    assert.deepEqual(renderer.ops.map(op => op.id).sort(), ['a', 'b']);
    uploads.resolve();
    await streamer.waitForIdle();
    assert.deepEqual(details(streamer), ['a:near', 'b:near']);
    assert.equal(streamer.stats().residentBytes, 2000);
    assert.equal(streamer.stats().evictions, 0);
  }
});

test('a cancelled upload holds its slot until settlement', async () => {
  const gate = deferred();
  const renderer = createMockRenderer({ onAddTile: ({ id }) => id === 'old' && gate.promise });
  const streamer = createTileStreamer({
    renderer, maxConcurrent: 2, maxResidentTiles: 1,
    selectTiles: ([x]) => [{ id: x ? 'new' : 'old', distance: 0 }],
    buildTile: ({ id }) => makeTile(id),
  });
  streamer.update([0, 0]);
  await Promise.resolve();
  streamer.update([1, 0]);
  await Promise.resolve();
  assert.deepEqual(renderer.ops.map(op => op.id), ['old']);
  gate.resolve();
  await streamer.waitForIdle();
  assert.deepEqual(details(streamer), ['new:near']);
});

test('a shrinking replacement releases bytes only on commit', async () => {
  const gate = deferred();
  const renderer = createMockRenderer({ onReplaceTile: () => gate.promise });
  const streamer = createTileStreamer({
    renderer, maxConcurrent: 2, memoryBudgetBytes: 1000,
    selectTiles: ([x]) => [{ id: 'a', revision: x, distance: 0 }, ...(x ? [{ id: 'b', distance: 1 }] : [])],
    buildTile: ({ id, revision }) => makeTile(id, revision === 0 ? 'near' : 'far'),
  });
  streamer.update([0, 0]);
  await streamer.waitForIdle();
  streamer.update([1, 0]);
  await Promise.resolve();
  assert.deepEqual(renderer.ops.map(op => op.id), ['a', 'a']);
  gate.resolve();
  await streamer.waitForIdle();
  assert.deepEqual(details(streamer), ['a:near', 'b:near']);
  assert.equal(streamer.stats().residentBytes, 800);
});

test('an upload failure releases a reservation without retrying an unsolicited abort', async () => {
  const errors = [];
  const renderer = createMockRenderer({
    onAddTile({ id }) {
      if (id === 'a' && renderer.ops.length < 4) throw new DOMException('Rejected', 'AbortError');
    },
  });
  const streamer = createTileStreamer({
    renderer, maxConcurrent: 2, memoryBudgetBytes: 1000,
    selectTiles: () => [{ id: 'a', distance: 0 }, { id: 'b', distance: 1 }],
    buildTile: ({ id }) => makeTile(id),
    onTileError: (id, error) => errors.push([id, error.name]),
  });
  streamer.update([0, 0]);
  await streamer.waitForIdle();
  assert.deepEqual(errors, [['a', 'AbortError']]);
  assert.deepEqual(details(streamer), ['b:near']);
});

test('the text of the engine for tileBudgetBytes is the one that the streamer knows', () => {
  const read = name => readFileSync(new URL(name, import.meta.url), 'utf8');
  for (const file of ['../src/gpu.rs', '../sdk/streaming.js']) assert.match(read(file), /["']tile buffer budget exceeded["']/);
});

test('a full tileBudgetBytes lowers the detail of the farthest tile', async () => {
  const { renderer, stats } = createBudgetRenderer(1500);
  const lowered = [], errors = [];
  const streamer = createTileStreamer({
    renderer,
    selectTiles: () => [{ id: 'a', distance: 0 }, { id: 'b', distance: 50 }],
    buildTile: req => makeTile(req.id, req.detail),
    onTileDegraded: info => lowered.push(info),
    onTileError: (id, error) => errors.push(error),
  });
  streamer.update([0, 0]);
  await streamer.waitForIdle();
  assert.deepEqual(details(streamer), ['a:near', 'b:far']);
  assert.deepEqual(lowered.map(l => `${l.id}:${l.detail}`), ['b:far']);
  assert.ok(lowered[0].reason instanceof RangeError);
  assert.equal(lowered[0].reason.name, 'TileBudgetError');
  assert.deepEqual(errors, []);
  assert.equal(stats.rejected, 1);
});

test('a tile gives up its finer buffer when both do not fit in tileBudgetBytes', async () => {
  for (const maxConcurrent of [1, 3]) {
    const { renderer, stats } = createBudgetRenderer(2100);
    const errors = [];
    const streamer = createTileStreamer({
      renderer,
      maxConcurrent,
      selectTiles: ([x]) => [{ id: 'a', distance: 0 }, { id: 'b', distance: 50 }, ...(x > 0 ? [{ id: 'c', distance: 100 }] : [])],
      buildTile: req => makeTile(req.id, req.detail),
      onTileError: (id, error) => errors.push(error),
    });
    streamer.update([0, 0]);
    await streamer.waitForIdle();
    assert.deepEqual(details(streamer), ['a:near', 'b:near']);
    streamer.update([1, 0]);
    await streamer.waitForIdle();
    assert.deepEqual(streamer.residentTiles().map(t => t.id), ['a', 'b', 'c']);
    assert.ok(details(streamer).includes('b:far') && details(streamer).includes('c:far'));
    assert.deepEqual(errors, []);
    assert.ok(stats.peak <= 2100);
    assert.equal(streamer.stats().residentBytes, [...renderer.resident.values()].reduce((sum, t) => sum + t.packed.byteLength, 0));
  }
});

test('a tile without room in tileBudgetBytes loads after other tiles leave', async () => {
  const { renderer, stats } = createBudgetRenderer(1100);
  const errors = [];
  const streamer = createTileStreamer({
    renderer,
    levels: [{ name: 'near', maxDistance: 500 }],
    selectTiles: ([x]) => (x < 100 ? [{ id: 'a', distance: 0 }, { id: 'b', distance: 50 }] : [{ id: 'b', distance: 0 }]),
    buildTile: req => makeTile(req.id, req.detail),
    onTileError: (id, error) => errors.push(`${id}:${error.name}`),
  });
  streamer.update([0, 0]);
  await streamer.waitForIdle();
  assert.deepEqual(details(streamer), ['a:near']);
  assert.deepEqual(errors, ['b:TileBudgetError']);
  streamer.update([10, 0]);
  await streamer.waitForIdle();
  assert.equal(stats.rejected, 1, 'nothing was freed, so there is no second try');
  streamer.update([100, 0]);
  await streamer.waitForIdle();
  assert.deepEqual(details(streamer), ['b:near']);
  assert.equal(errors.length, 1);
});

test('plants load with the scene, count towards the memory and come back after a lost device', async () => {
  const foliageV1 = new ArrayBuffer(3200), base = { id: 'a', packed: new ArrayBuffer(1000) };
  assert.equal(estimateTileBytes({ id: 'a', base, foliageV1 }), 4200);
  const canopy = gridSize => {
    const header = new TextEncoder().encode(JSON.stringify({ gridSize })), bytes = new Uint8Array(3200);
    bytes.set(new TextEncoder().encode('FOL1'));
    new DataView(bytes.buffer).setUint32(4, header.length, true);
    bytes.set(header, 8);
    return estimateTileBytes({ id: 'a', base, foliageV1: bytes.buffer });
  };
  assert.deepEqual([canopy(0), canopy(67)], [4200, 4200 + 524160]);

  const manifest = { schema: 1 }, open = async () => new ArrayBuffer(4), made = [];
  const planting = async onDeviceLost => {
    const renderer = createMockRenderer({ onDeviceLost });
    renderer.loadWithFoliage = async (...args) => { renderer.planted = args; };
    made.push(renderer);
    return renderer;
  };
  const buildTile = async ({ id }) => ({ id, base: { id, packed: new ArrayBuffer(1000) }, foliageV1 });
  const options = { createRenderer: planting, scene: { format: 1 }, buildTile, radius: 0, baseRetryDelayMs: 1 };
  assert.throws(() => createTileStreamer({ ...options, foliage: { manifest } }), /Expected foliage/);
  const streamer = createTileStreamer({ ...options, foliage: { manifest, open } });
  await streamer.open();
  streamer.update([1, 1]);
  await streamer.waitForIdle();
  assert.deepEqual(made[0].planted, [{ format: 1 }, manifest, open]);
  assert.equal(made[0].scene, null);
  assert.equal(streamer.stats().residentBytes, 4200);

  made[0].triggerLoss();
  for (let i = 0; i < 200 && !(made.length === 2 && made[1].resident.size); i++) await new Promise(done => setTimeout(done, 5));
  assert.deepEqual(made[1].planted, [{ format: 1 }, manifest, open]);
  assert.equal(made[1].resident.size, 1);
  streamer.dispose();
});

test('opening and device recovery forward the same colour pages with and without foliage', async () => {
  const scene = { format: 1 }, pages = new Map([['a'.repeat(64), new Uint8Array(256 * 256 * 4)]]);
  const foliage = { manifest: {}, open: async () => new Uint8Array(4) };
  for (const planted of [true, false]) for (const atlas of [pages, false]) {
    const calls = [];
    const streamer = createTileStreamer({
      scene: () => scene, atlas, foliage: planted ? foliage : undefined, buildTile: ({ id }) => makeTile(id),
      createRenderer: async () => ({
        ...createMockRenderer(), load: (...args) => calls.push(args), loadWithFoliage: (...args) => calls.push(args),
      }),
    });
    try {
      await streamer.open();
      assert.equal(await streamer.handleDeviceLost(new Error('Device lost')), true);
      assert.equal(calls.length, 2);
      for (const args of calls) {
        assert.deepEqual(args.slice(0, -1), planted ? [scene, foliage.manifest, foliage.open] : [scene]);
        assert.equal(args.at(-1).atlas, atlas);
      }
    } finally { streamer.dispose(); }
  }
});

test('a failed first scene load releases its canvas for the next open', async () => {
  for (const stage of ['read', 'load']) {
    const made = [];
    const streamer = createTileStreamer({
      createRenderer() {
        if (made.length && !made.at(-1).disposed) throw new Error('Canvas in use');
        const renderer = createMockRenderer();
        if (stage === 'load' && !made.length) renderer.load = async () => { throw new Error('Missing scene'); };
        made.push(renderer);
        return renderer;
      },
      scene: async () => {
        if (stage === 'read' && made.length === 1) throw new Error('Missing scene');
        return { seed: 7 };
      },
      buildTile: ({ id }) => makeTile(id),
    });
    await assert.rejects(streamer.open(), /Missing scene/);
    assert.equal(streamer.renderer, undefined);
    assert.equal(made[0].disposed, true);
    await streamer.open();
    assert.deepEqual(streamer.renderer.scene, { seed: 7 });
    streamer.dispose();
  }
});

test('a synchronous renderer factory error does not cache a failed open', async () => {
  let attempts = 0;
  const streamer = createTileStreamer({
    createRenderer() {
      if (!attempts++) throw new Error('No adapter');
      return createMockRenderer();
    },
    buildTile: ({ id }) => makeTile(id),
  });
  await assert.rejects(streamer.open(), /No adapter/);
  await streamer.open();
  assert.equal(streamer.state, 'ready');
  streamer.dispose();
});

test('a scene that fails after a lost device leaves no renderer on the canvas', async () => {
  const made = [];
  const streamer = createTileStreamer({
    createRenderer: async onDeviceLost => {
      const renderer = createMockRenderer({ onDeviceLost });
      const nth = made.push(renderer);
      renderer.loadWithFoliage = async () => { if (nth === 2) throw new Error('no plants'); };
      return renderer;
    },
    scene: { format: 1 }, foliage: { manifest: {}, open: async () => new ArrayBuffer(4) },
    buildTile: async ({ id }) => makeTile(id), radius: 0, baseRetryDelayMs: 1,
  });
  await streamer.open();
  made[0].triggerLoss();
  for (let i = 0; i < 200 && made.length < 3; i++) await new Promise(done => setTimeout(done, 5));
  assert.equal(made.length, 3);
  assert.equal(made[1].disposed, true);
  assert.equal(made[2].disposed, false);
  streamer.dispose();
});

test('the engine and the streamer agree on the text for too many plants', () => {
  assert.match(readFileSync(new URL('../src/gpu/foliage.rs', import.meta.url), 'utf8'), /"too many plants"/);
});

test('in-flight builds abort via AbortSignal and late resolutions never pollute resident state', async () => {
  const signals = new Map();
  const gates = new Map();
  const errors = [];
  const renderer = createMockRenderer();

  const streamer = createTileStreamer({
    renderer,
    maxConcurrent: 2,
    levels: [{ name: 'near', maxDistance: 500 }],
    selectTiles([fx]) {
      return fx < 100
        ? [{ id: 'slow-gone', distance: 0 }]
        : [{ id: 'fresh', distance: 0 }];
    },
    async buildTile(req, signal) {
      signals.set(req.id, signal);
      if (req.id === 'slow-gone') {
        const g = deferred();
        gates.set(req.id, g);
        await g.promise;
        return makeTile(req.id, req.detail);
      }
      return makeTile(req.id, req.detail);
    },
    onTileError: (id, err) => errors.push({ id, err }),
  });

  streamer.update([0, 0]);
  await Promise.resolve();
  assert.equal(streamer.stats().inFlight, 1);

  streamer.update([200, 0]);
  assert.equal(signals.get('slow-gone').aborted, true);
  gates.get('slow-gone').resolve();
  await streamer.waitForIdle();

  assert.equal(errors.length, 0, 'cancelled builds do not surface as errors');
  assert.deepEqual(streamer.residentTiles().map(t => t.id), ['fresh']);
  assert.equal(renderer.resident.has('slow-gone'), false);

  const addGate = deferred();
  const raceRenderer = createMockRenderer({
    async onAddTile(tile) {
      if (tile.id === 'raced') await addGate.promise;
    },
  });
  let buildCount = 0;
  let invSignal;
  const raceStreamer = createTileStreamer({
    renderer: raceRenderer,
    selectTiles: () => [{ id: 'raced', distance: 0 }],
    buildTile(req, signal) {
      buildCount++;
      invSignal = signal;
      return makeTile(req.id, 'near');
    },
  });
  raceStreamer.update([0, 0]);
  await Promise.resolve();
  raceStreamer.invalidate('raced');
  assert.equal(invSignal.aborted, true);
  addGate.resolve();
  await raceStreamer.waitForIdle();
  assert.equal(buildCount, 2, 'invalidated tile is rebuilt cleanly after previous upload resolves');
  assert.equal(raceRenderer.resident.has('raced'), true);
});

test('recovery can restart the same tile before a cancelled build or upload settles', async () => {
  for (const stage of ['build', 'upload']) {
    const old = deferred(), current = deferred();
    const first = createMockRenderer({ onAddTile: () => old.promise });
    const next = createMockRenderer({ onAddTile: () => current.promise });
    const signals = [];
    const streamer = createTileStreamer({
      renderer: first, createRenderer: async () => next, radius: 0,
      maxResidentTiles: 1, memoryBudgetBytes: 1000,
      buildTile({ id }, signal) {
        signals.push(signal);
        return stage === 'build' && signals.length === 1 ? old.promise : makeTile(id);
      },
    });
    streamer.update([0, 0]);
    await Promise.resolve();
    const idle = streamer.waitForIdle();
    assert.equal(await streamer.handleDeviceLost(new Error('Lost')), true);
    assert.equal(signals[0].aborted, true);
    assert.equal(signals.length, 2);
    assert.deepEqual(next.ops.map(op => op.id), ['0,0']);
    old.resolve(makeTile('0,0'));
    await old.promise;
    await Promise.resolve();
    assert.equal(streamer.stats().inFlight, 1);
    current.resolve();
    await idle;
    assert.deepEqual(details(streamer), ['0,0:near']);
    assert.equal(streamer.stats().residentBytes, 1000);
    streamer.dispose();
  }
});

test('device.lost triggers exponential backoff recovery, reloads all active tiles, and guards against rapid loops', async () => {
  let clock = 10_000;
  const sleepCalls = [];
  const events = [];
  const scenes = [];
  const renderers = [];
  let buildGate;
  let createCalls = 0;

  const streamer = createTileStreamer({
    scene: () => ({ seed: 7 }),
    tileSize: 256,
    radius: 1,
    maxConcurrent: 3,
    levels: [{ name: 'near', maxDistance: 600 }],
    recoveryBackoffMs: [100, 400, 1600],
    minRecoveryIntervalMs: 120_000,
    now: () => clock,
    sleep(ms, signal) {
      sleepCalls.push(ms);
      assert.equal(signal.aborted, false);
      return Promise.resolve();
    },
    async createRenderer(onLost) {
      createCalls++;
      if (createCalls === 2 || createCalls === 3) {
        throw new Error('no compatible GPU adapter');
      }
      const r = createMockRenderer({
        onDeviceLost: onLost,
        onAddTile: tile => {
          scenes.push(tile.id);
        },
      });
      renderers.push(r);
      return r;
    },
    async buildTile(req, signal) {
      if (buildGate && req.id === '0,0') {
        const currentGate = buildGate;
        buildGate = null;
        await currentGate.promise;
        if (signal.aborted) throw new DOMException('Cancelled', 'AbortError');
      }
      return makeTile(req.id, req.detail);
    },
    onDeviceLost: info => events.push({ kind: 'lost', recovering: info.recovering, losses: info.losses }),
    onRecovered: info => events.push({ kind: 'recovered', recoveries: info.recoveries, count: info.reloadedIds.length }),
    onRecoveryFailed: info => events.push({ kind: 'failed', losses: info.losses }),
  });

  await streamer.open();
  assert.equal(streamer.state, 'ready');
  streamer.update([10, 10]);
  await streamer.waitForIdle();
  assert.equal(renderers[0].resident.size, 9);

  const activeGate = deferred();
  buildGate = activeGate;
  streamer.invalidate('0,0');
  await Promise.resolve();
  assert.equal(streamer.stats().inFlight, 1);

  const recoveryDone = streamer.handleDeviceLost(new Error('WebGPU device lost'));
  activeGate.resolve();
  const ok = await recoveryDone;
  await streamer.waitForIdle();

  assert.equal(ok, true);
  assert.equal(streamer.state, 'ready');
  assert.equal(renderers[0].disposed, true);
  assert.equal(renderers.length, 2);
  assert.deepEqual(renderers[1].scene, { seed: 7 });
  assert.equal(renderers[1].resident.size, 9, 'all 9 tiles are rebuilt on the recovered renderer');
  assert.deepEqual(sleepCalls, [100, 400], 'retried twice with configured backoff delays');
  assert.deepEqual(events.slice(0, 2), [
    { kind: 'lost', recovering: true, losses: 1 },
    { kind: 'recovered', recoveries: 1, count: 9 },
  ]);

  clock += 30_000;
  const secondOk = await streamer.handleDeviceLost(new Error('Repeated loss'));
  assert.equal(secondOk, false);
  assert.equal(streamer.state, 'failed');
  assert.equal(renderers[1].disposed, true);
  assert.deepEqual(events.slice(2), [
    { kind: 'lost', recovering: false, losses: 2 },
    { kind: 'failed', losses: 2 },
  ]);

  const abortedSleeps = [];
  const slowStreamer = createTileStreamer({
    buildTile: req => makeTile(req.id),
    recoveryBackoffMs: [5000],
    async createRenderer(onLost) {
      if (abortedSleeps.length === 0 && !slowStreamerReady) {
        return createMockRenderer({ onDeviceLost: onLost });
      }
      throw new Error('still dead');
    },
    sleep(ms, signal) {
      return new Promise((_, reject) => {
        signal.addEventListener('abort', () => {
          abortedSleeps.push(ms);
          reject(new DOMException('Disposed', 'AbortError'));
        }, { once: true });
      });
    },
  });
  let slowStreamerReady = false;
  await slowStreamer.open();
  slowStreamerReady = true;
  const lossPromise = slowStreamer.handleDeviceLost(new Error('lost'));
  await Promise.resolve();
  slowStreamer.dispose();
  assert.equal(await lossPromise, false);
  assert.equal(slowStreamer.state, 'disposed');
  assert.deepEqual(abortedSleeps, [5000]);
});
