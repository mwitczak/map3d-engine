import { createRenderer, limitFrame, tierCanvasSize, tierRendererOptions } from '../sdk/index.js';
import { scene, frame, terrain } from './scenes/weather.js';
import { validTimings } from './scenes/timers.js';
import { check, pixelReader, withRenderer } from './scenes/browser.js';

const params = new URL(import.meta.url).searchParams;
const benchmark = params.has('--bench');
const intel = benchmark || params.has('--intel');
const modes = ['clear', 'cumulus', 'overcast'];
const passes = ['atmosphereLut', 'cloudShadow', 'skyEnvironment', 'weatherDepth', 'fogGrid',
  'clouds', 'cloudHistory', 'weatherResolve', 'weatherOverlay'];
const next = () => new Promise(requestAnimationFrame);

function adapterInfo(info) {
  const { vendor, architecture, description, device, isFallbackAdapter } = info ?? {};
  if (intel) check(vendor?.toLowerCase() === 'intel' && isFallbackAdapter !== true &&
    !/swiftshader|llvmpipe|software/i.test([architecture, description, device].join(' ')),
    'Expected Intel hardware on the renderer device, got ' + [vendor, architecture, description, device]);
  return { vendor, architecture, description, device, isFallbackAdapter };
}

const canvas = document.createElement('canvas');
document.body.appendChild(canvas);
const context = canvas.getContext('webgpu');
check(context && navigator.gpu, 'WebGPU unavailable');
export const result = {
  browser: navigator.userAgent, intel, benchmark, trials: [], missingQueries: 0,
  setup: [], comparisons: [],
};
const world = await scene(), ground = terrain();

function memory(renderer, volume) {
  const m = renderer.weatherMemory();
  const sum = m.opticsBytes + m.terrainBytes + m.fogGridBytes + m.depthBytes +
    m.traceBytes + m.historyBytes + m.hdrBytes + m.uniformBytes;
  check(m.opticsBytes > 0 && m.allocatedBytes === sum && m.netBytes === sum - m.displacedBytes,
    'Inconsistent weather byte counts ' + JSON.stringify(m));
  if (volume) check(m.traceBytes > 0 && m.historyBytes > 0, 'Missing low-cloud trace or history');
  else check(m.traceBytes === 0 && m.historyBytes === 0 && m.fogGridBytes === 0 && m.hdrBytes === 0,
    'Fast path retained volume targets');
  return m;
}

function difference(a, b, top = 0, bottom = 1) {
  const start = Math.floor(top * canvas.height) * 4 * canvas.width;
  const end = Math.floor(bottom * canvas.height) * 4 * canvas.width;
  let sum = 0;
  for (let i = start; i < end; i += 4)
    sum += Math.abs(a[i]-b[i]) + Math.abs(a[i+1]-b[i+1]) + Math.abs(a[i+2]-b[i+2]);
  return sum * 4 / (3 * (end-start));
}

function smoke(renderer, tier, reference) {
  const volume = tier === 'ultra';
  const state = (mode, k = 0, site) => limitFrame(tier, frame(mode, volume ? 'volume' : 'fast', k, site));
  const { width, height } = canvas, pixels = pixelReader(canvas);
  const image = f => {
    check(renderer.draw(f), 'Weather did not present');
    return pixels();
  };
  const clear = image(state('clear'));
  if (volume) check(renderer.drawRanges().contacts > 0, 'Missing initial ground contacts');
  check(difference(clear, image(state('clear'))) === 0, 'Clear A/A changed');
  const clouds = image(state('cumulus'));
  const bytes = memory(renderer, volume);
  const frozen = difference(clouds, image(state('cumulus')));
  check(frozen < 0.1, 'A paused sample changed by ' + frozen);
  const skyDelta = difference(clear, clouds, 0, 0.41);
  check(skyDelta > 0.5, 'Broken cloud missing in the sky');
  const motion = [];
  let previous = clouds;
  for (let k = 1; k <= 4; k++) {
    const current = image(state('cumulus', k));
    if (volume && k === 1) reference.moving = current;
    motion.push(difference(previous, current));
    previous = current;
  }
  check(Math.max(...motion) < 10, 'Unstable temporal reconstruction ' + motion);
  if (volume) {
    check(renderer.removeTile('missing') === false, 'An unknown tile should be absent');
    check(difference(previous, image(state('cumulus', motion.length))) < 0.1, 'An absent tile reset the cloud history');
    check(renderer.drawRanges().contacts === 0, 'An absent tile invalidated the contact map');
  }
  const later = image(state('cumulus', 600));
  const drift = difference(clouds, later, 0, 0.41);
  check(drift > 0.1, 'Ten seconds of integrated wind left the sky unchanged');
  const rewind = state('cumulus');
  rewind.dynamics.environment.medium.reset = true;
  const replay = difference(clouds, image(rewind));
  check(replay < 0.1, 'Cloud history survived a seek ' + replay);
  const shifted = structuredClone(rewind);
  for (const l of shifted.dynamics.environment.medium.layers) l.offsetEN = [0, 0];
  const shade = difference(clouds, image(shifted), 0.58);
  check(shade > 0.1, 'Cloud advection did not change surface lighting');
  const fog = image(state('overcast'));
  const dry = state('overcast');
  dry.dynamics.environment.medium.mist = [];
  const noMist = image(dry);
  if (volume) Object.assign(reference, { clear, clouds, fog, noMist });
  const extinction = difference(fog, noMist, 0.51, 0.73);
  check(extinction > 0.5, 'Mist did not attenuate the distant roofs');
  const bank = state('overcast');
  bank.dynamics.environment.medium.mist = [
    { baseZ: 2, scaleM: 7, sigmaPerM: 0.02, terrain: true },
  ];
  const withTerrain = image(bank);
  renderer.setWeatherTerrain({ ...ground, valid: new Uint8Array(ground.heights.length) });
  const missing = image(bank);
  renderer.setWeatherTerrain(null);
  const flat = image(bank);
  const terrainDelta = difference(withTerrain, flat, 0.5);
  check(terrainDelta > 0.01, 'Bare earth did not affect the low mist');
  check(difference(missing, noMist) < 0.1, 'No-data cells did not suppress terrain mist');
  renderer.setWeatherTerrain(ground);
  const above = structuredClone(dry);
  above.camera.eye = [0,0,800];
  above.camera.target = [0,90,800];
  above.dynamics.environment.medium.reset = true;
  const deck = image(above);
  above.dynamics.environment.medium.layers = [];
  const open = image(above);
  const up = difference(deck, open, 0, 0.35), down = difference(deck, open, 0.75);
  check(up < 0.1 && down > 0.5, 'Cloud slab altitude failed, above ' + up + ', below ' + down);
  check(difference(clear, image(state('clear'))) < 0.1, 'Previous weather survived a clear frame');
  if (volume) {
    // At 4× MSAA a triangle can cover a sample while missing the pixel centre, causing extrapolation.
    const overhead = state('clear', 12);
    overhead.camera.eye = [0,0,1580];
    overhead.camera.target = [0,90,1440];
    const distant = image(overhead);
    let black = 0;
    for (let i = 0; i < distant.length; i += 4)
      if (distant[i] + distant[i+1] + distant[i+2] === 0) black++;
    check(black === 0, 'Unlit pixels through the aerial column at 4×: ' + black);
    canvas.width = 0;
    check(!renderer.draw(state('clear')), 'Zero-size drawing should suspend');
    canvas.width = 3840;
    canvas.height = 144;
    check(renderer.draw(state('clear')) && canvas.width === 1920 && canvas.height === 72, 'Wide resize');
    canvas.width = 144;
    canvas.height = 2160;
    check(renderer.draw(state('clear')) && canvas.width === 72 && canvas.height === 1080, 'Tall resize');
    canvas.width = width;
    canvas.height = height;
    check(difference(clear, image(state('clear'))) < 0.1, 'Resize did not restore the original view');
  }
  const legacy = image(sample(tier, 'clear', false, 0));
  check(renderer.weatherMemory().allocatedBytes < 1024, 'V1 retained physical weather textures');
  check(difference(clear, legacy) > 0.1, 'V1 control did not change the sky');
  check(difference(clear, image(state('clear'))) < 0.1, 'V2 failed to resume after V1');
  return { tier, bytes, motion, frozen, skyDelta, shade, drift, replay, extinction, terrainDelta, up, down };
}

async function checkCloseWeather(options, reference) {
  await withRenderer(canvas, { ...options, closeView: true }, async (renderer, device) => {
    const info = adapterInfo(device.adapterInfo);
    check(JSON.stringify(info) === JSON.stringify(result.adapter), 'Different adapters between camera modes');
    device.pushErrorScope('validation');
    renderer.load(world);
    renderer.setWeatherTerrain(ground);
    const pixels = pixelReader(canvas);
    const state = (mode, k = 0) => limitFrame('ultra', frame(mode, 'volume', k));
    for (const samples of [4, 1]) {
      renderer.setSamples(samples);
      const label = ` with closeView at ${samples}×`;
      const image = f => {
        check(renderer.draw(f) && renderer.samples === samples, 'Missing weather frame' + label);
        return pixels();
      };
      const clear = image(state('clear'));
      const clouds = image(state('cumulus')), moving = image(state('cumulus', 1));
      const bytes = memory(renderer, true);
      check(bytes.depthBytes > 0 && bytes.fogGridBytes > 0, 'Missing volume depth or fog grid' + label);
      check(difference(clear, clouds, 0, 0.41) > 0.5, 'Missing clouds' + label);
      check(difference(clouds, moving) < 10, 'Unstable cloud history' + label);
      const rewind = state('cumulus');
      rewind.dynamics.environment.medium.reset = true;
      check(difference(clouds, image(rewind)) < 0.1, 'Cloud history survived a seek' + label);
      const dry = state('overcast'), fog = image(dry);
      dry.dynamics.environment.medium.mist = [];
      const noMist = image(dry);
      check(difference(fog, noMist, 0.51, 0.73) > 0.5, 'Missing mist over roofs' + label);
      dry.dynamics.particles = [{ at: [0, 5, 13.8], size: 1.5, color: [6, 0, 0], blend: 'additive' }];
      check(difference(noMist, image(dry)) > 0.1, 'Missing foreground particle' + label);
      if (samples === 4) for (const [name, data] of Object.entries({ clear, clouds, moving, fog, noMist })) {
        const delta = difference(reference[name], data);
        check(delta < 0.5, `${name} differs from forward depth by ${delta}${label}`);
      }
      const metered = (k, compensation, reset) => {
        const f = state('clear', k);
        f.dynamics.effects.autoExposure = { minEv: -8, maxEv: 8, compensation };
        f.dynamics.environment.medium.reset = reset;
        return image(f);
      };
      const dim = metered(0, -3, true), held = metered(0, 0, false);
      const adapting = metered(1, 0, false), fresh = metered(1, 0, true);
      check(difference(dim, held) < 0.1 && difference(held, fresh) > 1 &&
        difference(held, adapting) < difference(adapting, fresh), 'Expected gradual adaptation until a reset' + label);
    }
    const error = await device.popErrorScope();
    check(!error, error?.message);
  });
}

function stats(values) {
  const a = values.filter(Number.isFinite).sort((a,b) => a-b), n = a.length;
  if (!n) return { count: 0 };
  return {
    count: n, median: (a[(n-1)>>1] + a[n>>1]) / 2,
    p95: a[Math.ceil(0.95*n)-1], p99: a[Math.ceil(0.99*n)-1], worst: a[n-1],
  };
}

function hasSpan(r) {
  return r.gpu !== null && Number.isFinite(r.gpuSpanMs) && r.gpuSpanMs > 0;
}

function summary(rows) {
  const timed = rows.filter(hasSpan);
  const parts = Object.fromEntries(passes.map(p => [p, stats(timed.map(r => r.gpu[p]))]));
  const spans = timed.map(r => r.gpuSpanMs);
  const gpu = stats(spans);
  const distinct = [...new Set(spans.map(ms => Math.round(ms * 1e6)))].sort((a,b) => a-b);
  const missing = rows.length - timed.length;
  return { gpu, missing, missingShare: missing / rows.length,
    cpuDraw: stats(rows.map(r => r.cpu.draw)), cpuEngine: stats(rows.map(r => r.cpu.engine)),
    interval: stats(rows.map(r => r.interval)), upload: stats(rows.map(r => r.cpu.upload)),
    weatherPasses: parts,
    nonzeroSpans: Object.fromEntries(['cloudShadow', 'probes', 'rootMap'].map(name =>
      [name, timed.filter(r => r.gpu[name] > 0).length])),
    distinctSpans: distinct.length,
    smallestGapNs: distinct.length > 1 ? Math.min(...distinct.slice(1).map((ns,i) => ns - distinct[i])) : null };
}

function sample(tier, mode, enabled, k) {
  const f = limitFrame(tier, frame(mode, tier === 'ultra' ? 'volume' : 'fast', k));
  const dx = 5 * Math.sin(Math.max(0, k - 75) * 0.06);
  f.camera.eye[0] += dx;
  f.camera.target[0] += dx;
  if (!enabled) {
    const { medium, ...environment } = f.dynamics.environment;
    f.dynamics.version = 1;
    f.dynamics.environment = { ...environment, rain: 0, snow: 0,
      atmosphere: { fog: 0, wind: Math.min(1, Math.hypot(...medium.windEN) / 20), sunScale: medium.direct, snowCover: 0 } };
  } else f.dynamics.environment.medium.reset = k === 0;
  return f;
}

async function trial(renderer, device, tier, mode, variant) {
  const enabled = variant === 'B';
  const previous = renderer.frameLog().at(-1)?.frame ?? 0;
  const draw = k => check(renderer.draw(sample(tier, mode, enabled, k)), 'Draw failed at sample ' + k);
  const start = performance.now();
  draw(0);
  await device.queue.onSubmittedWorkDone();
  const firstMs = performance.now() - start;
  const bytes = enabled ? memory(renderer, tier === 'ultra') : renderer.weatherMemory();
  if (!enabled) check(bytes.allocatedBytes < 1024, 'Physical weather still allocated in V1');
  check(canvas.width === 1920 && canvas.height === 1080 && context.getConfiguration().device === device,
    'Output size or renderer device changed');
  for (let k = 1; k < 316; k++) {
    await next();
    draw(k);
  }
  await device.queue.onSubmittedWorkDone();
  let rows;
  for (let i = 0; i < 7; i++) {
    rows = renderer.frameLog().filter(r => r.frame > previous);
    if (rows.every(r => r.gpu !== null)) break;
    await next();
  }
  check(rows.length === 316 && rows.every((r,i) => r.frame === previous + 1 + i),
    'Bad frame log stride or wraparound');
  for (const r of rows) if (r.gpu)
    check(validTimings(r.gpu) && passes.every(p => p in r.gpu), 'SDK and WASM timer layouts disagree');
  const warmup = rows.splice(0,16);
  const still = summary(rows.slice(0,60)), moving = summary(rows.slice(60));
  result.missingQueries += still.missing + moving.missing;
  console.log('Weather trial', JSON.stringify({ tier, mode, variant, firstMs, bytes, still: still.gpu,
    moving: moving.gpu, missing: still.missing + moving.missing }));
  return { tier, mode, variant, firstMs, bytes, warmup, still, moving, rows };
}

function paired(tier, mode, blocks) {
  function deltas(from, end, pairs) {
    const values = [];
    for (const [a,b] of pairs) for (let i = from; i < end; i++) {
      const first = blocks[a].rows[i], second = blocks[b].rows[i];
      if (hasSpan(first) && hasSpan(second)) values.push(second.gpuSpanMs - first.gpuSpanMs);
    }
    return stats(values);
  }
  const both = pairs => ({ combined: deltas(0,300,pairs), still: deltas(0,60,pairs), moving: deltas(60,300,pairs) });
  const weather = [...blocks[1].rows, ...blocks[2].rows];
  const control = [...blocks[0].rows, ...blocks[3].rows];
  const split = rows => ({
    still: summary(rows.filter((_,i) => i % 300 < 60)),
    moving: summary(rows.filter((_,i) => i % 300 >= 60)),
  });
  const combined = summary(weather), baseline = summary(control);
  const complete = !combined.missing && !baseline.missing;
  const delta = key => complete ? combined.gpu[key] - baseline.gpu[key] : null;
  const [v1, v2] = blocks.map(b => b.bytes);
  const allocation = { v1: v1.allocatedBytes, v2: v2.allocatedBytes,
    incrementalBytes: v2.allocatedBytes - v1.allocatedBytes, netBytes: v2.netBytes };
  const overhead = both([[0,1],[3,2]]);
  return { tier, mode, complete, weather: combined, baseline, allocation,
    enabled: split(weather), control: split(control),
    differenceOfStats: { median: delta('median'), p95: delta('p95') },
    overhead, ab: both([[0,1]]), ba: both([[3,2]]), controlDrift: both([[0,3]]),
    mediumBelow20ms: tier === 'medium' && complete ? combined.gpu.worst < 20 : null,
    mediumOverheadWithin1ms: tier === 'medium' && complete ? overhead.combined.p95 <= 1 : null,
    ultraWithin58MiB: tier === 'ultra' ? v2.netBytes <= 58 * 1024 ** 2 : null };
}

for (const tier of ['medium', 'ultra']) {
  const reference = {};
  const options = tierRendererOptions(tier);
  if (!benchmark) Object.assign(options, {
    shadowSize: 512, nearShadowSize: 512, spotShadowSize: 256, indirectLight: false,
  });
  const width = benchmark ? 1920 : tier === 'ultra' ? 640 : 384;
  const size = tierCanvasSize(tier, width, width * 9 / 16);
  canvas.width = size.width;
  canvas.height = size.height;
  const start = performance.now();
  const renderer = await createRenderer(canvas, { ...options, timings: true });
  const { device } = context.getConfiguration();
  try {
    const createMs = performance.now() - start;
    const info = adapterInfo(device.adapterInfo);
    result.adapter ??= info;
    check(JSON.stringify(info) === JSON.stringify(result.adapter), 'Different adapters between tiers');
    check(renderer.samples === options.samples, 'Unexpected MSAA sample count');
    device.pushErrorScope('validation');
    const errors = [];
    device.addEventListener('uncapturederror', event => errors.push(event.error.message));
    const loadStart = performance.now();
    renderer.load(world);
    renderer.setWeatherTerrain(ground);
    await device.queue.onSubmittedWorkDone();
    result.setup.push({ tier, info, createMs, loadMs: performance.now() - loadStart,
      size, options, tileMemory: renderer.tileMemory(), timestamps: device.features.has('timestamp-query') });
    if (benchmark) {
      check(device.features.has('timestamp-query'), 'Intel GPU timestamps unavailable');
      check(canvas.width === 1920 && canvas.height === 1080, 'Benchmark requires full 1080p');
      for (const mode of modes) {
        const blocks = [];
        for (const variant of ['A','B','B','A']) {
          const block = await trial(renderer, device, tier, mode, variant);
          blocks.push(block);
          result.trials.push({ ...block, info, samples: renderer.samples });
        }
        const comparison = paired(tier, mode, blocks);
        result.comparisons.push(comparison);
        const { weather, overhead, controlDrift } = comparison;
        console.log('Weather comparison', JSON.stringify({ tier, mode, gpu: weather.gpu, overhead, controlDrift }));
      }
    } else {
      const record = smoke(renderer, tier, reference);
      if (tier === 'medium') {
        renderer.load(await scene('meadow'));
        renderer.setWeatherTerrain(terrain('meadow'));
        check(renderer.draw(frame('clear', 'fast', 0, 'meadow')), 'Second site did not render');
      }
      result.trials.push(record);
      console.log('Weather smoke', JSON.stringify(record));
    }
    await device.queue.onSubmittedWorkDone();
    const error = await device.popErrorScope();
    check(!error && !errors.length, 'Weather validation failed ' + (error?.message ?? errors.join(', ')));
  } finally {
    renderer.dispose();
    await device.lost;
  }
  if (!benchmark && tier === 'ultra') await checkCloseWeather(options, reference);
}
canvas.remove();
if (result.missingQueries) console.warn('Incomplete GPU timings', result.missingQueries);
else console.log(benchmark ? 'Weather benchmark complete' : 'Weather renderer OK');
