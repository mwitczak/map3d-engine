import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { createFrameLog, createFrameTimer } from '../sdk/timing.js';
import { validTimings } from './scenes/timers.js';

const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} is not near ${expected}`);

function clocked(options) {
  const clock = { time: 1000, reads: 0 };
  const timer = createFrameTimer({ now: () => { clock.reads++; return clock.time; }, ...options });
  const spend = (name, ms) => { timer.begin(name); clock.time += ms; timer.end(name); };
  return { clock, timer, spend };
}

test('weather and photo trials check every timer in engine order', () => {
  const rust = readFileSync(new URL('../src/gpu/timer.rs', import.meta.url), 'utf8');
  const fields = rust.match(/enum Part\s*\{([^}]+)\}/)[1].match(/\w+/g)
    .map(name => name[0].toLowerCase() + name.slice(1));
  assert.equal(fields.length, 22);
  for (const capture of [false, true]) {
    const entries = fields.map((name, i) => [capture && name === 'exposure' ? 'accumulate' : name, i]);
    assert.ok(validTimings(Object.fromEntries(entries), capture));
    assert.ok(!validTimings(Object.fromEntries(entries.filter(([name]) => name !== 'sunVeil')), capture));
    [entries[0], entries[1]] = [entries[1], entries[0]];
    assert.ok(!validTimings(Object.fromEntries(entries), capture));
  }
});

test('the package entry exports the timer', async () => {
  const names = ['open', 'bake', 'compile_foliage', 'decision', 'GeometryMeter', 'read_building_program',
    'read_foliage', 'read_pack', 'read_region', 'unpack_foliage', 'validate_frame'];
  const stub = `data:text/javascript,export default 0;${names.map(name => `export const ${name}=0;`).join('')}`;
  const hooks = registerHooks({
    resolve: (name, context, next) => name === './wasm/map3d_engine.js' ? { url: stub, shortCircuit: true } : next(name, context),
  });
  try {
    const sdk = await import('../sdk/index.js');
    assert.equal(sdk.createFrameTimer, createFrameTimer);
  } finally { hooks.deregister(); }
});

test('phases add up within a frame and roll over frames', () => {
  const { clock, timer, spend } = clocked({ budgetMs: 10 });
  spend('plan', 2);
  spend('plan', 1);
  spend('draw', 4);
  clock.time += 5;
  timer.frame();
  spend('draw', 8);
  timer.frame();
  const stats = timer.stats();
  assert.deepEqual(stats.phases.plan, { last: 0, mean: 1.5, p95: 3, max: 3 });
  assert.deepEqual(stats.phases.draw, { last: 8, mean: 6, p95: 8, max: 8 });
  assert.deepEqual(stats.cpu, { last: 8, mean: 7.5, p95: 8, max: 8 }, 'idle time is not CPU time');
  assert.deepEqual(stats.interval, { last: 8, mean: 8, p95: 8, max: 8 }, 'the first frame has no interval');
  assert.deepEqual([stats.frames, stats.samples, stats.overBudget], [2, 2, 0]);
});

test('p95, maximum and budget follow the window', () => {
  const { timer, spend } = clocked({ budgetMs: 95, window: 100 });
  for (let ms = 1; ms <= 100; ms++) { spend('work', ms); timer.frame(); }
  let stats = timer.stats();
  assert.deepEqual(stats.phases.work, { last: 100, mean: 50.5, p95: 95, max: 100 });
  assert.deepEqual([stats.overBudget, stats.overBudgetShare, stats.overBudgetTotal], [5, 0.05, 5]);
  for (let i = 0; i < 100; i++) { spend('work', 2); timer.frame(); }
  stats = timer.stats();
  assert.deepEqual(stats.phases.work, { last: 2, mean: 2, p95: 2, max: 2 });
  assert.deepEqual([stats.frames, stats.samples, stats.overBudget, stats.overBudgetTotal], [200, 100, 0, 5]);
});

test('nested and overlapping phases count once in the frame', () => {
  const { clock, timer, spend } = clocked();
  timer.begin('outer');
  clock.time += 1;
  spend('inner', 3);
  timer.begin('late');
  clock.time += 2;
  timer.end('outer');
  clock.time += 4;
  timer.end('late');
  timer.frame();
  const { phases, cpu } = timer.stats();
  assert.deepEqual([phases.outer.last, phases.inner.last, phases.late.last, cpu.last], [6, 3, 6, 10]);
});

test('a phase that spans frames is split between them', () => {
  const { clock, timer } = clocked();
  timer.begin('long');
  clock.time += 5;
  timer.frame();
  clock.time += 2;
  timer.end('long');
  timer.frame();
  const { phases, cpu } = timer.stats();
  assert.deepEqual([phases.long.max, phases.long.last, cpu.max, cpu.last], [5, 2, 5, 2]);
});

test('measure returns the result and closes the phase after an error', () => {
  const { clock, timer } = clocked();
  assert.equal(timer.measure('work', () => { clock.time += 3; return 'done'; }), 'done');
  assert.throws(() => timer.measure('work', () => { clock.time += 4; throw new Error('broken'); }), /broken/);
  timer.measure('other', () => timer.measure('work', () => { clock.time += 1; }));
  timer.frame();
  assert.equal(timer.stats().phases.work.last, 8);
  timer.measure('work', () => timer.reset());
  assert.equal(timer.stats().frames, 0);
});

test('time measured elsewhere joins a phase and the frame', () => {
  const { clock, timer } = clocked({ budgetMs: 5 });
  timer.add('upload', 6);
  timer.begin('work');
  timer.add('upload', 1);
  clock.time += 2;
  timer.end('work');
  timer.frame();
  const stats = timer.stats();
  assert.deepEqual([stats.phases.upload.last, stats.cpu.last, stats.overBudget], [7, 8, 1]);
  for (const ms of [-1, NaN, Infinity]) assert.throws(() => timer.add('upload', ms), RangeError);
});

test('stats fill the object of the caller again', () => {
  const { timer, spend } = clocked({ window: 4 });
  spend('work', 1);
  timer.frame();
  const out = timer.stats();
  const { cpu, interval, phases } = out, { work } = phases;
  spend('work', 9);
  timer.frame();
  assert.equal(timer.stats(out), out);
  assert.ok(out.cpu === cpu && out.interval === interval && out.phases === phases && phases.work === work);
  near(work.mean, 5);
  assert.equal(out.phases.__proto__, undefined, 'phase names cannot meet inherited fields');
});

test('an unused timer and a reset one report zeros', () => {
  const { clock, timer, spend } = clocked();
  const zero = { last: 0, mean: 0, p95: 0, max: 0 };
  assert.deepEqual({ ...timer.stats(), phases: {} }, {
    frames: 0, samples: 0, budgetMs: 1000 / 60, overBudget: 0, overBudgetShare: 0, overBudgetTotal: 0,
    cpu: zero, interval: zero, phases: {},
  });
  spend('work', 50);
  timer.frame();
  timer.begin('work');
  timer.reset();
  clock.time += 9999;
  spend('work', 1);
  timer.frame();
  const stats = timer.stats();
  assert.deepEqual([stats.frames, stats.overBudgetTotal, stats.phases.work.max, stats.interval.max], [1, 0, 1, 0]);
});

test('wrong use and options fail clearly', () => {
  const { timer } = clocked();
  assert.throws(() => timer.end('work'), /Phase not open: work/);
  timer.begin('work');
  assert.throws(() => timer.begin('work'), /Phase already open: work/);
  assert.throws(() => timer.begin(''), /phase name/);
  for (const options of [{ budgetMs: 0 }, { budgetMs: NaN }, { window: 0 }, { window: 1.5 }]) assert.throws(() => createFrameTimer(options), RangeError);
  assert.throws(() => createFrameTimer({ now: 5 }), TypeError);
});

test('the default clock measures real work', () => {
  const timer = createFrameTimer();
  timer.measure('spin', () => { const end = performance.now() + 2; while (performance.now() < end); });
  timer.frame();
  assert.ok(timer.stats().phases.spin.last >= 2);
});

test('the frame log joins gaps, tile changes and late GPU times', () => {
  let time = 100;
  const log = createFrameLog(['scene', 'photo'], { window: 3, now: () => time });
  const draw = (ms, engine) => { const at = time; time += ms; log.frame(at, engine); };
  draw(4, 3);
  time += 10;
  log.upload(6);
  const at = time;
  time += 2;
  log.tiles('commit', ['a'], at);
  log.upload(2);
  draw(5, 4);
  log.measured([1, 20, 1]);
  let [first, second] = log.records();
  assert.deepEqual([first.frame, first.interval, first.cpu, first.tiles], [1, 0, { draw: 4, engine: 3, upload: 0 }, []]);
  assert.deepEqual(first.gpu, { scene: 20, photo: 1 });
  assert.deepEqual([second.frame, second.at, second.interval, second.cpu], [2, 116, 16, { draw: 5, engine: 4, upload: 8 }]);
  assert.deepEqual([second.tiles, second.gpu], [[{ type: 'commit', ids: ['a'], at: 114, ms: 2 }], null]);
  draw(1, 1);
  draw(1, 1);
  log.measured([1, 9, 9, 2, 30, 2, 4, 40, 3]);
  const records = log.records();
  assert.deepEqual(records.map(r => [r.frame, r.gpu?.scene ?? null, r.tiles.length]), [[2, 30, 1], [3, null, 0], [4, 40, 0]]);
  assert.equal(records[0], second);
});

test('a frame log without frames ignores results', () => {
  const log = createFrameLog(['scene']);
  log.measured([1, 5]);
  assert.deepEqual(log.records(), []);
});

test('whole GPU intervals count gaps separately and reject partial records', () => {
  const log = createFrameLog(['scene', 'clouds'], { span: true });
  log.frame(0, 0);
  log.measured([1, 21, 14, 2]);
  assert.equal(log.records()[0].gpuSpanMs, 21);
  assert.deepEqual(log.records()[0].gpu, { scene: 14, clouds: 2 });
  assert.throws(() => log.measured([2, 1, 0]), /Incompatible renderer timing data/);
});
