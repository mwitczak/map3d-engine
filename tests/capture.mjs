import { createRenderer, limitFrame, tierRendererOptions } from '@map3d/engine';

function check(value, message) {
  if (!value) throw new Error(message);
}

function adapterInfo(device) {
  const { vendor, architecture, description, device: id, isFallbackAdapter } = device.adapterInfo ?? {};
  const info = { vendor, architecture, description, device: id, isFallbackAdapter };
  if (result.intel) check(vendor?.toLowerCase() === 'intel' && isFallbackAdapter !== true &&
    !/swiftshader|llvmpipe|software/i.test([architecture, description, id].join(' ')),
    'Expected Intel hardware on the renderer device, got ' + JSON.stringify(info));
  return info;
}

async function cancelled(promise) {
  try { await promise; } catch (error) {
    check(error.name === 'AbortError', 'Unexpected failure ' + error);
    return;
  }
  throw new Error('An incomplete photo must never be returned');
}

async function benchmark() {
  const { scene, frame, terrain } = await import('../examples/weather/site.js');
  const canvas = Object.assign(document.createElement('canvas'), { width: 1920, height: 1080 });
  const renderer = await createRenderer(canvas, { ...tierRendererOptions('ultra'), timings: true });
  const { device } = canvas.getContext('webgpu').getConfiguration();
  const state = limitFrame('ultra', frame('cumulus', 'volume', 0, 'valley'));
  const draw = async () => {
    check(renderer.draw(state) && renderer.samples === 4, 'Expected live ultra at 4×');
    await device.queue.onSubmittedWorkDone();
    return {
      tileBytes: renderer.tileMemory().liveBytes,
      weatherBytes: renderer.weatherMemory().allocatedBytes,
      captureBytes: renderer.captureBytes(),
    };
  };
  try {
    const info = result.adapter = adapterInfo(device);
    check(device.features.has('timestamp-query'), 'Intel GPU timestamps unavailable');
    device.pushErrorScope('validation');
    renderer.load(await scene('valley'));
    renderer.setWeatherTerrain(terrain('valley'));
    const before = await draw();
    check(canvas.width === 1920 && canvas.height === 1080 && before.captureBytes === 0, 'Invalid 1080p control');
    result.control = {
      vendor: info?.vendor, architecture: info?.architecture, device: info?.device,
      fallback: info?.isFallbackAdapter, timestamps: device.features.has('timestamp-query'), ...before,
    };
    console.log('Photo benchmark control', JSON.stringify(result.control));
    for (const samples of [16, 32, 64]) {
      let firstSampleMs;
      const liveFrames = renderer.frameLog().length;
      const { stats: { log, ...stats }, png } = await renderer.capture(state, {
        samples, seed: 0, onProgress({ completed, elapsedMs }) {
          if (completed === 1) firstSampleMs = elapsedMs;
        },
      });
      check(renderer.frameLog().length === liveFrames, 'Capture leaked into the live frame log');
      const after = await draw();
      check(canvas.getContext('webgpu').getConfiguration().device === device,
        'Renderer device changed while taking a photo');
      const postDeltaBytes = Object.keys(after).reduce((sum, key) => sum + after[key] - before[key], 0);
      const missingQueries = log.filter(entry => !Number.isFinite(entry.gpuMs) || entry.gpuMs <= 0).length;
      result.missingQueries += missingQueries;
      const trial = {
        samples, ...stats, firstSampleMs, pngBytes: png.size, postDeltaBytes,
        gpuMs: missingQueries ? null : stats.gpuMs, missingQueries,
      };
      console.log('Photo benchmark', JSON.stringify(trial));
      result.trials.push({ ...trial, log });
      check(log.every((entry, i) => entry.sample === i + 1 && (entry.gpuMs === null ||
        (Object.keys(entry.parts).length === 21 && Number.isFinite(entry.parts.accumulate) &&
          Object.values(entry.parts).every(v => Number.isFinite(v) && v >= 0)))),
        'Invalid capture timing layout');
      if (!missingQueries) check(stats.gpuMs === log.reduce((sum, entry) => sum + entry.gpuMs, 0),
        'Incorrect capture GPU total');
      check(log.length === samples && stats.peakBytes >= 1920 * 1080 * 36, 'Missing capture data');
      check(stats.postBytes === 0 && Object.keys(before).every(key => after[key] === before[key]),
        'Live payload changed after capture');
    }
    const error = await device.popErrorScope();
    check(!error, error?.message);
  } finally {
    renderer.dispose();
  }
  await device.lost;
}

const query = new URL(import.meta.url).searchParams;
const bench = query.has('bench') || query.has('--bench');
export const result = { browser: navigator.userAgent, benchmark: bench, intel: bench || query.has('--intel'),
  missingQueries: 0, trials: [] };
if (result.benchmark) await benchmark();
else result.trials.push(await smoke());

async function smoke() {
  const scene = await (await fetch('./hello.json')).json();
  const frame = await (await fetch('./dynamic.json')).json();
  // Keep the small packaged fixture and exercise a real volume and history
  // on every live, captured, cancelled and resumed frame.
  frame.camera.target[2] = 4;
  frame.camera.far = 6000;
  const { rain, snow, ...environment } = frame.dynamics.environment;
  frame.dynamics.version = 2;
  frame.dynamics.environment = { ...environment, medium: {
    quality: 'volume', seed: 45, timeS: frame.seconds, sampleIndex: frame.tick,
    layers: [{ kind: 'cumulus', baseZ: 720, topZ: 1600, cover: 0.53, tau: 6, offsetEN: [-527,1254] }],
    mist: [{ baseZ: 0, scaleM: 90, sigmaPerM: 0.001 }],
  } };
  frame.dynamics.effects = { sky: 1 };
  const canvas = Object.assign(document.createElement('canvas'), { width: 640, height: 360 });
  const renderer = await createRenderer(canvas, { samples: 4, timings: true, shadowSize: 512 });
  const context = canvas.getContext('webgpu');
  const { device } = context.getConfiguration();
  const destroyed = new Map();
  const mapAsync = GPUBuffer.prototype.mapAsync;
  const destroy = GPUBuffer.prototype.destroy;
  const destroyImage = GPUTexture.prototype.destroy;
  let images = 0;
  GPUTexture.prototype.destroy = function () {
    if (this.label === 'capture image') images++;
    return destroyImage.call(this);
  };
  GPUBuffer.prototype.destroy = function () {
    if (this.label?.startsWith('capture ')) destroyed.set(this.label, 1 + (destroyed.get(this.label) ?? 0));
    return destroy.call(this);
  };
  try {
    result.adapter = adapterInfo(device);
    device.pushErrorScope('validation');
    renderer.load(scene);
    const copy = document.createElement('canvas');
    copy.width = canvas.width;
    copy.height = canvas.height;
    const pixels = copy.getContext('2d', { willReadFrequently: true });
    const present = () => {
      check(renderer.samples === 4 && renderer.draw(frame), 'Expected a live 4× draw');
      pixels.drawImage(canvas, 0, 0);
      return pixels.getImageData(0, 0, copy.width, copy.height).data;
    };
    const live = present();
    check(live.some((v, i) => i % 4 === 0 && v !== live[0]), 'Empty real-time control');
    const tiles = renderer.tileMemory().liveBytes;
    const weather = renderer.weatherMemory();
    check(weather.historyBytes > 0 && weather.traceBytes > 0, 'Missing live volume resources');
    const verify = count => {
      check(renderer.captureBytes() === 0, 'Capture resources remain resident');
      check(renderer.tileMemory().liveBytes === tiles, 'Scene was copied or discarded');
      check(images === count, 'Missing output texture teardown');
      for (const label of ['capture mean and M2', 'capture counter', 'capture readback'])
        check(destroyed.get(label) === count, 'Missing teardown of ' + label);
      check(context.getConfiguration().device === device, 'Lost the original live device');
      check(present().every((v, i) => v === live[i]), 'First resumed 4× frame changed');
      check(renderer.frameLog().length === count + 1, 'Photo altered live frame numbering');
      check(renderer.weatherMemory().allocatedBytes === weather.allocatedBytes, 'Live weather memory changed');
    };
    const options = { samples: 16, seed: 351 };
    const photo = structuredClone(frame);
    photo.dynamics.effects = { sky: 1, autoExposure: {}, depthOfField: {}, giProbes: true, bloom: 0.1 };
    const snapshot = structuredClone(photo);
    const completed = [];
    // A rejected timestamp read must leave its slot reusable. Keep the
    // missing sample visible in the log while collecting later samples.
    let failedMap, recovered = false;
    GPUBuffer.prototype.mapAsync = function (...args) {
      if (this.label === 'timings read') {
        if (!failedMap) {
          failedMap = this;
          return Promise.reject(new Error('Simulated timing map failure'));
        }
        if (this === failedMap) recovered = true;
      }
      return mapAsync.apply(this, args);
    };
    const still = await renderer.capture(photo, { ...options, onProgress(event) {
      if (event.stage === 'accumulating') completed.push(event.completed);
      if (event.completed === 1) {
        photo.camera.eye[0] += 7;
        photo.dynamics.environment.medium.layers[0].offsetEN[0] += 300;
      }
      check(renderer.frameLog().length === 1, 'Photo leaked into the live frame log');
    } });
    GPUBuffer.prototype.mapAsync = mapAsync;
    if (device.features.has('timestamp-query')) {
      check(failedMap && recovered, 'A rejected timestamp map lost its slot');
      check(still.stats.gpuMs === null && still.stats.log[0].gpuMs === null, 'A missing query became a time');
    }
    check(completed.length === 17 && completed.every((n, i) => n === i), 'Non-monotone sample count');
    check(still.stats.peakBytes >= 1920 * 1080 * 36 && still.stats.postBytes === 0, 'Missing capture allocation accounting');
    check(still.stats.log.length === 16 && still.rgba.length === 1920 * 1080 * 4, 'Expected a completed full-size still');
    const image = await createImageBitmap(still.png);
    check(image.width === 1920 && image.height === 1080, 'Wrong PNG dimensions');
    image.close();
    check(still.rgba[3] === 255 && still.rgba.some((v, i) => (i % 4 === 0) && v !== still.rgba[0]), 'Empty capture');
    verify(1);
    const stop = new AbortController();
    const progress = [];
    await cancelled(renderer.capture(frame, { ...options, signal: stop.signal, onProgress(event) {
      progress.push(event);
      if (event.stage === 'accumulating' && event.completed === 2) stop.abort();
    } }));
    const last = progress.at(-1);
    check(last.stage === 'cancelled' && last.completed === 2 && last.bytes === 0 &&
      !progress.some(event => event.completed > 2 || event.stage === 'ready'), 'Incorrect cancellation progress');
    verify(2);
    const replay = await renderer.capture(snapshot, { ...options, format: 'rgba' });
    check(replay.rgba.every((v, i) => v === still.rgba[i]), 'Frozen scene and sampling sequence must replay');
    verify(3);
    // Cancel with an actual asynchronous map outstanding, not just at a
    // progress boundary. Defer until the call into WASM has returned.
    let pending = false;
    GPUBuffer.prototype.mapAsync = function (...args) {
      const result = mapAsync.apply(this, args);
      if (this.label === 'capture readback' && !pending) {
        pending = true;
        queueMicrotask(() => renderer.cancelCapture());
      }
      return result;
    };
    await cancelled(renderer.capture(frame, options));
    check(pending, 'Missing pending capture map');
    verify(4);
    // Abort after the map fulfils and before wgpu observes that fulfilment.
    // The completed mapping now belongs to a destroyed readback buffer.
    const late = new AbortController();
    GPUBuffer.prototype.mapAsync = function (...args) {
      const result = mapAsync.apply(this, args);
      if (this.label === 'capture readback') return result.then(() => late.abort());
      return result;
    };
    await cancelled(renderer.capture(frame, { ...options, signal: late.signal }));
    check(late.signal.aborted, 'Missing completed capture map');
    verify(5);
    await device.queue.onSubmittedWorkDone();
    const error = await device.popErrorScope();
    check(!error, error?.message);
  } finally {
    GPUBuffer.prototype.mapAsync = mapAsync;
    GPUBuffer.prototype.destroy = destroy;
    GPUTexture.prototype.destroy = destroyImage;
    renderer.dispose();
  }
  await device.lost;
  console.log('Photo Mode lifecycle OK');
  return { weatherVersion: 2, samples: 16, captures: 2, cancelled: 3, resumedSamples: 4, imagesRetired: images };
}
