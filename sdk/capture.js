const width = 1920;
const height = 1080;
const now = () => performance.now();
const yieldTask = () => new Promise(resolve => setTimeout(resolve, 0));
const timingBudgetMs = 100;

async function encode(rgba) {
  const target = typeof OffscreenCanvas === 'function'
    ? new OffscreenCanvas(width, height)
    : Object.assign(document.createElement('canvas'), { width, height });
  const context = target.getContext('2d');
  if (!context) throw new Error('PNG export requires a 2D context');
  context.putImageData(new ImageData(new Uint8ClampedArray(rgba.buffer, rgba.byteOffset, rgba.length), width, height), 0, 0);
  if (target.convertToBlob) return target.convertToBlob({ type: 'image/png' });
  return new Promise((resolve, reject) => target.toBlob(
    blob => blob ? resolve(blob) : reject(new Error('PNG export failed')), 'image/png'));
}

function timings(log, rows, parts) {
  const stride = parts.length + 2;
  if (rows.length % stride) throw new Error('Incompatible capture timing data');
  for (let i = 0; i < rows.length; i += stride) {
    const entry = log[rows[i] - 1];
    if (!entry || entry.gpuMs !== null) throw new Error('Invalid capture sample number');
    for (let j = 1; j < stride; j++)
      if (!Number.isFinite(rows[i + j]) || rows[i + j] < 0) throw new Error('Invalid capture timing');
    entry.gpuMs = rows[i + 1];
    entry.parts = Object.fromEntries(parts.map((part, j) => [part === 'exposure' ? 'accumulate' : part, rows[i + j + 2]]));
  }
}

// A frame, its resident resources and a device are pinned from shutter release
// until teardown. Mutating the live renderer invalidates that ownership.
export function photoMode(live, canvas, parts) {
  let active;
  function cancelCapture() {
    if (!active) return;
    active.cancelled = true;
    active.release();
  }

  async function capture(frame, {
    samples = 32, seed = 0, format = 'png', signal, onProgress,
    lens: { sensorHeightM = 0.0088, fNumber = 4 } = {},
  } = {}) {
    const current = live();
    if (active) throw new Error('Capture already active');
    if (![16, 32, 64].includes(samples)) throw new RangeError('Expected 16, 32 or 64 samples');
    if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff) throw new RangeError('Expected a u32 seed');
    if (!['png', 'rgba'].includes(format)) throw new TypeError('Expected png or rgba');
    if (!Number.isFinite(sensorHeightM) || sensorHeightM < 0.001 || sensorHeightM > 0.1 ||
        !Number.isFinite(fNumber) || fNumber < 0.5 || fNumber > 128) throw new RangeError('Invalid capture lens');
    if (onProgress !== undefined && typeof onProgress !== 'function') throw new TypeError('Expected an onProgress function');
    if (signal !== undefined && (typeof signal?.aborted !== 'boolean' ||
        typeof signal.addEventListener !== 'function' || typeof signal.removeEventListener !== 'function'))
      throw new TypeError('Expected an AbortSignal');
    const start = now();
    const [w, h] = [canvas.width, canvas.height];
    const job = {
      cancelled: false, started: false,
      release() {
        if (job.started) current.end_capture();
        job.started = false;
      },
    };
    active = job;
    const abort = () => { if (active === job) cancelCapture(); };
    let completed = 0, peakBytes = 0, prepareMs = 0;
    function check() {
      if (job.cancelled || signal?.aborted || canvas.width !== w || canvas.height !== h)
        throw new DOMException('Capture cancelled', 'AbortError');
      live();
    }
    function progress(stage) {
      const elapsedMs = now() - start;
      const etaMs = completed ? Math.max(0, elapsedMs - prepareMs) * (samples - completed) / completed : null;
      const bytes = job.started ? current.capture_bytes() : 0;
      peakBytes = Math.max(peakBytes, bytes);
      onProgress?.({ stage, completed, total: samples, elapsedMs, etaMs, bytes });
    }
    try {
      check();
      signal?.addEventListener('abort', abort, { once: true });
      const snapshot = JSON.stringify(frame);
      progress('preparing');
      await yieldTask();
      check();
      job.started = true;
      await current.begin_capture(snapshot, JSON.stringify({ samples, seed, sensorHeightM, fNumber }));
      check();
      prepareMs = now() - start;
      const log = [];
      let rgba;
      progress('accumulating');
      while (completed < samples) {
        check();
        const began = now();
        // Completion is an asynchronous map on the GPU queue. Await each one
        // to bound the pending work and give the browser a chance to dispatch input.
        const image = await current.capture_sample();
        check();
        log.push({ sample: ++completed, wallMs: now() - began, gpuMs: null, parts: null });
        if (completed === samples) rgba = image;
        progress('accumulating');
      }
      check();
      const readableMs = now() - start;
      if (!(rgba instanceof Uint8Array) || rgba.length !== width * height * 4) throw new Error('Incomplete capture');
      progress('developing');
      // The GPU maps timestamps and pixels independently. Wait only for
      // outstanding maps, never for a missing query or a failed read.
      const deadline = now() + timingBudgetMs;
      do {
        await yieldTask();
        check();
      } while (now() < deadline && current.capture_timings_pending());
      timings(log, current.capture_log(), parts);
      const gpuMs = log.every(row => row.gpuMs !== null) ? log.reduce((sum, row) => sum + row.gpuMs, 0) : null;
      job.release();
      const postBytes = current.capture_bytes();
      const encodeStart = now();
      const png = format === 'png' ? await encode(rgba) : undefined;
      const encodeMs = png ? now() - encodeStart : 0;
      check();
      progress('ready');
      check();
      return { width, height, samples, seed, rgba, png,
        stats: { elapsedMs: now() - start, prepareMs, readableMs, encodeMs, gpuMs, peakBytes, postBytes, log } };
    } catch (error) {
      try { check(); } catch (reason) { error = reason; }
      job.release();
      try { progress(error?.name === 'AbortError' ? 'cancelled' : 'failed'); } catch { /* Preserve the original failure. */ }
      throw error;
    } finally {
      signal?.removeEventListener('abort', abort);
      job.release();
      active = undefined;
    }
  }

  return { capture, cancelCapture, captureBytes: () => live().capture_bytes() };
}
