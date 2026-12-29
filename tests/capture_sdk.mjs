import { test } from 'node:test';
import assert from 'node:assert/strict';
import { photoMode, savePicture } from '../sdk/capture.js';

function setup() {
  const canvas = { width: 400, height: 300 };
  const host = {
    samples: 0, ended: 0, bytes: 0,
    begin_capture(input, options) {
      this.frame = JSON.parse(input);
      this.options = JSON.parse(options);
      this.bytes = 128;
      this.samples = 0;
    },
    capture_sample() {
      if (++this.samples === this.options.samples) return new Uint8Array(1920 * 1080 * 4);
    },
    capture_bytes() { return this.bytes; },
    capture_timings_pending() { return false; },
    capture_log() {
      return Array.from({ length: this.samples }, (_, i) => [i + 1, 4, 2, 1]).reverse().flat();
    },
    end_capture() { this.ended++; this.bytes = 0; },
  };
  return { canvas, host, ...photoMode(() => host, canvas, ['scene', 'exposure']) };
}

test('capture snapshots before progress, joins delayed spans and retires once', async () => {
  const photo = setup();
  const frame = { seconds: 1, camera: { eye: [8192.0001, 0, 1], target: [8192.0002, 1, 1] },
    actors: [{ at: [8192.0003, 1, 1] }] };
  const updates = [];
  const result = await photo.capture(frame, {
    format: 'rgba', onProgress(event) { frame.seconds++; frame.actors[0].at[0]++; updates.push(event); },
  });
  assert.equal(photo.host.frame.seconds, 1);
  assert.equal(photo.host.frame.camera.eye[0], 8192.0001);
  assert.equal(photo.host.frame.camera.target[0], 8192.0002);
  assert.equal(photo.host.frame.actors[0].at[0], 8192.0003);
  assert.deepEqual(photo.host.options, { samples: 32, seed: 0, sensorHeightM: 0.0088, fNumber: 4 });
  assert.equal(result.stats.gpuMs, 128);
  assert.equal(result.stats.peakBytes, 128);
  assert.equal(result.stats.postBytes, 0);
  assert.deepEqual(result.stats.log[31].parts, { scene: 2, accumulate: 1 });
  assert.equal(photo.host.ended, 1);
  assert.equal(updates[0].stage, 'preparing');
  assert.equal(updates.at(-1).stage, 'ready');
  assert.equal(updates.at(-1).bytes, 0);
  assert.deepEqual(updates.filter(e => e.stage === 'accumulating').map(e => e.completed), Array.from({ length: 33 }, (_, i) => i));
});

test('reject invalid options before GPU work and keep missing GPU results null', async () => {
  const photo = setup();
  for (const options of [{ samples: 1 }, { samples: 1.5 }, { seed: -1 }, { seed: 2 ** 32 },
    { lens: { fNumber: 0 } }, { lens: { sensorHeightM: NaN } }, { onProgress: 1 }, { format: 'jpg' }, { signal: { aborted: false } }])
    await assert.rejects(photo.capture({}, options), /Expected|Invalid/);
  assert.equal(photo.host.ended, 0);
  photo.host.capture_log = () => [];
  const result = await photo.capture({}, { format: 'rgba', samples: 64 });
  assert.equal(result.stats.gpuMs, null);
  assert.equal(result.stats.log.length, 64);
});

test('wait for an independent timestamp map before draining the log once', async () => {
  const photo = setup();
  const read = photo.host.capture_log.bind(photo.host);
  let arrived = false, drains = 0;
  photo.host.capture_timings_pending = () => {
    if (!arrived) setTimeout(() => { arrived = true; }, 0);
    return !arrived;
  };
  photo.host.capture_log = () => {
    drains++;
    return arrived ? read() : [];
  };
  const { stats } = await photo.capture({}, { format: 'rgba', samples: 16 });
  assert.equal(stats.gpuMs, 64);
  assert.equal(drains, 1);
  assert.equal(photo.host.ended, 1);
});

test('a stuck timestamp map leaves only the missing timings null', { timeout: 2000 }, async () => {
  const photo = setup();
  photo.host.capture_timings_pending = () => true;
  photo.host.capture_log = () => [2, 4, 2, 1];
  const { stats } = await photo.capture({}, { format: 'rgba', samples: 16 });
  assert.equal(stats.gpuMs, null);
  assert.equal(stats.log[0].gpuMs, null);
  assert.equal(stats.log[1].gpuMs, 4);
  assert.equal(photo.host.ended, 1);
});

test('stop querying a disposed host during a timestamp wait and reject malformed rows', async () => {
  const photo = setup();
  let polls = 0, drains = 0;
  photo.host.capture_timings_pending = () => {
    polls++;
    queueMicrotask(photo.cancelCapture);
    return true;
  };
  photo.host.capture_log = () => { drains++; return []; };
  await assert.rejects(photo.capture({}, { format: 'rgba' }), { name: 'AbortError' });
  assert.deepEqual([polls, drains, photo.host.ended], [1, 0, 1]);
  photo.host.capture_timings_pending = () => false;
  for (const rows of [[1, NaN, 0, 1], [1, 4, 2, 1, 1, 4, 2, 1]]) {
    photo.host.capture_log = () => rows;
    await assert.rejects(photo.capture({}, { format: 'rgba' }), /Invalid capture/);
    assert.equal(photo.captureBytes(), 0);
  }
});

test('cancel preparation, accumulation and export and recover from callback failure', async () => {
  const photo = setup();
  for (const stage of ['preparing', 'accumulating', 'developing']) {
    const controller = new AbortController();
    const events = [];
    await assert.rejects(photo.capture({}, {
      samples: 16, signal: controller.signal, onProgress(event) {
        events.push(event.stage);
        if (event.stage === stage && (stage !== 'accumulating' || event.completed === 2)) controller.abort();
      },
    }), { name: 'AbortError' });
    assert.equal(events.at(-1), 'cancelled');
    assert.equal(photo.captureBytes(), 0);
  }
  await assert.rejects(photo.capture({}, { onProgress({ completed }) { if (completed) throw Error('host failure'); } }), /host failure/);
  assert.equal(photo.captureBytes(), 0);
  assert.equal(photo.host.ended, 3);
});

test('an abort signal tears down a pending GPU map immediately and ignores its late rejection', async () => {
  const photo = setup();
  const controller = new AbortController();
  const old = new AbortController();
  await photo.capture({}, { signal: old.signal, format: 'rgba', samples: 16 });
  let reject, entered;
  const submitted = new Promise(done => { entered = done; });
  photo.host.capture_sample = () => new Promise((_, fail) => { reject = fail; entered(); });
  const result = photo.capture({}, { signal: controller.signal });
  await submitted;
  old.abort();
  assert.equal(photo.captureBytes(), 128);
  controller.abort();
  assert.equal(photo.captureBytes(), 0);
  assert.equal(photo.host.ended, 2);
  reject(new Error('map cancelled'));
  await assert.rejects(result, { name: 'AbortError' });
  assert.equal(photo.host.ended, 2);
  await assert.rejects(photo.capture({}, { signal: controller.signal }), { name: 'AbortError' });
  assert.equal(photo.host.ended, 2);
});

test('cancellation in the final callback rejects without releasing GPU resources twice', async () => {
  for (const useSignal of [false, true]) {
    const photo = setup();
    const controller = new AbortController();
    const events = [];
    await assert.rejects(photo.capture({}, {
      format: 'rgba', samples: 16, signal: controller.signal,
      onProgress({ stage }) {
        events.push(stage);
        if (stage === 'ready') {
          if (useSignal) controller.abort();
          else photo.cancelCapture();
        }
      },
    }), { name: 'AbortError' });
    assert.deepEqual(events.slice(-2), ['ready', 'cancelled']);
    assert.equal(photo.host.ended, 1);
    assert.equal(photo.captureBytes(), 0);
  }
});

test('bound outstanding work, reject conflicts, ignore a late completion and cancel on resize', async () => {
  const photo = setup();
  let resolve, entered;
  const submitted = new Promise(done => { entered = done; });
  photo.host.capture_sample = () => new Promise(done => { resolve = done; entered(); });
  const result = photo.capture({});
  await submitted;
  await assert.rejects(photo.capture({}), /already active/);
  photo.cancelCapture();
  photo.cancelCapture();
  assert.equal(photo.captureBytes(), 0);
  resolve();
  await assert.rejects(result, { name: 'AbortError' });
  assert.equal(photo.host.ended, 1);
  await assert.rejects(photo.capture({}, { onProgress() { photo.canvas.height++; } }), { name: 'AbortError' });
});

test('both PNG sources offer a file and retire the object URL', async t => {
  const links = [], urls = [], revoked = [], progress = [];
  const original = Object.getOwnPropertyDescriptor(globalThis, 'document');
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'document', original);
    else delete globalThis.document;
  });
  globalThis.document = {
    createElement(name) {
      assert.equal(name, 'a');
      return { click() { links.push([this.download, this.href]); } };
    },
  };
  t.mock.method(URL, 'createObjectURL', blob => 'blob:' + urls.push(blob));
  t.mock.method(URL, 'revokeObjectURL', url => revoked.push(url));
  t.mock.method(globalThis, 'setTimeout', fn => fn());
  const frame = {}, { signal } = new AbortController();
  const result = { png: new Blob(['photo']), stats: { peakBytes: 120 } };
  const renderer = {
    async capture(input, options) {
      assert.equal(input, frame);
      assert.equal(options.signal, signal);
      assert.deepEqual([options.format, options.samples, options.seed], ['png', 16, 5]);
      options.onProgress({ stage: 'accumulating', completed: 3, total: 16 });
      return result;
    },
  };
  const onProgress = p => progress.push(p.stage);
  assert.equal(await savePicture('photo.png', { renderer, frame, signal, samples: 16, seed: 5, onProgress }), result);
  const png = new Blob(['canvas']);
  let encoded = false;
  const canvas = { toBlob(done, type) { assert.equal(type, 'image/png'); encoded = true; done(png); } };
  const pending = savePicture('canvas.png', { canvas, signal, onProgress });
  assert.ok(encoded, 'reads the canvas before yielding to the browser');
  assert.equal((await pending).png, png);
  assert.deepEqual(progress, ['accumulating', 'developing', 'ready']);
  assert.deepEqual(urls, [result.png, png]);
  assert.deepEqual(links, [['photo.png', 'blob:1'], ['canvas.png', 'blob:2']]);
  assert.deepEqual(revoked, ['blob:1', 'blob:2']);
});

test('a cancelled capture or failed canvas encoder offers no file', async t => {
  t.mock.method(URL, 'createObjectURL', assert.fail);
  const controller = new AbortController(), { signal } = controller;
  const events = [];
  let finish;
  const pending = savePicture('still.png', {
    canvas: { toBlob(done) { finish = done; } }, signal, onProgress: p => events.push(p.stage),
  });
  controller.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  finish(new Blob());
  assert.deepEqual(events, ['developing', 'cancelled']);
  await assert.rejects(savePicture('still.png', { canvas: { toBlob: assert.fail }, signal }), { name: 'AbortError' });
  await assert.rejects(savePicture('still.png', { canvas: { toBlob(done) { done(null); } } }), /PNG export failed/);
  const photo = new AbortController();
  const renderer = { async capture() { photo.abort(); return { png: new Blob() }; } };
  await assert.rejects(savePicture('photo.png', { renderer, frame: {}, signal: photo.signal }), { name: 'AbortError' });
});
