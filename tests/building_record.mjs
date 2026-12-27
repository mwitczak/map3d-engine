// Browser-side, public API only. Keep the four-frame still comparison out of
// the sustained sample. Let rendering continue while a worker fills new tiles.
const next = () => new Promise(requestAnimationFrame);
const now = () => performance.now();
const sum = (list, fn) => list.reduce((s, item) => s + fn(item), 0);

// Six timestamp buffers serve the entire renderer. A saturated browser can
// submit faster than maps return. An optional queue bound keeps the same
// number of draws, includes the wait in the frame interval and leaves room
// for late maps. Schedule the next animation frame concurrently with the wait.
export function pacing(queue, bound, tick = next) {
  if (!Number.isInteger(bound) || bound < 0 || bound > 5)
    throw new RangeError('Expected 0..5 frames in flight');
  if (!bound) return tick;
  const pending = [];
  return () => {
    pending.push(queue.onSubmittedWorkDone());
    const frame = tick();
    return pending.length < bound ? frame : Promise.all([frame, pending.shift()]);
  };
}

function cameraAt(view, end, t) {
  if (!end) return view;
  const { camera } = view;
  const mix = name => camera[name].map((x, i) => x + (end[name][i] - x) * t);
  return { ...view, camera: { ...camera, eye: mix('eye'), target: mix('target') } };
}

function resident(s) {
  if (!s) return;
  if (new Set(s.picks.map(p => p.path)).size !== s.picks.length) throw new Error('Duplicate presented part');
  if (s.borrowed || s.bins.some(b => b.corners > b.capacity)) throw new Error('Exceeded bin allowance');
  return {
    picks: s.picks.length, corners: s.corners, triangles: s.corners / 3, bytes: s.bytes, peak: s.peak,
    staged: s.staged, bins: s.bins.length, other: s.other,
    contacts: sum(s.bins, b => b.contacts), poses: sum(s.bins, b => b.poses),
    panels: sum(s.owners, o => o.cost.panels), packedBytes: sum(s.owners, o => o.cost.packedBytes),
    owners: new Set(s.owners.map(o => o.owner)).size, buffers: s.owners.length,
    workers: s.owners.filter(o => o.changed).map(o => ({ id: o.id, owner: o.owner, bins: o.accounting.length, ...o.timings,
      corners: o.cost.logicalCorners, lightCached: o.lightCached })),
  };
}

export async function record({ frame, update, draw, renderer, device, world },
  { name, view, end, warm = 120, frames = 180, seconds = frames / 60, spacing = 8, maxInFlight = 0 }) {
  if (!Number.isInteger(frames) || frames < 120 || frames > 480 || !Number.isInteger(warm) || warm < 120)
    throw new RangeError('Expected 120+ warm-up and 120..480 recorded frames');
  const first = frame(view);
  const initial = resident(await update(first, view.stream));
  const started = now();
  draw(first);
  await device.queue.onSubmittedWorkDone();
  const firstFrameMs = now() - started;
  const ready = pacing(device.queue, maxInFlight);
  for (let i = 1; i < warm; ++i) { await ready(); draw(first); }
  const last = renderer.frameLog().at(-1).frame;
  const samples = [], changes = [];
  let previous = first.camera.eye, running, failure, prepared = world?.stream.preparationMs;
  function refresh(f) {
    if (!world || running || Math.hypot(...f.camera.eye.map((x, i) => x - previous[i])) < spacing) return false;
    previous = f.camera.eye;
    const began = now();
    running = update(f, view.stream).then(s => {
      changes.push({ at: samples.length, ms: now() - began, ...resident(s) });
    }).catch(error => { failure = error; }).finally(() => { running = undefined; });
    return true;
  }
  for (let i = 0; i < frames; i++) {
    await ready();
    if (failure) throw failure;
    const t = i / (frames - 1);
    const f = frame({ ...cameraAt(view, end, t), time: (view.time ?? 3) + seconds * t });
    const start = now();
    const requested = refresh(f);
    const request = now() - start;
    const total = world?.stream.preparationMs;
    const preparation = total === undefined ? undefined : total - prepared;
    prepared = total;
    draw(f);
    const ranges = renderer.drawRanges?.();
    samples.push({ requested, request, preparation, ranges });
  }
  await running;
  if (failure) throw failure;
  await device.queue.onSubmittedWorkDone();
  await next();
  const history = renderer.frameLog().filter(s => s.frame > last && s.frame <= last + frames);
  if (history.length !== frames) throw new Error('Missing frame records');
  for (const [i, record] of history.entries()) Object.assign(samples[i], record);
  const tiles = renderer.tileMemory();
  if (tiles.budgetRejections) throw new Error('Rejected tile upload');
  const trailingPreparation = world ? world.stream.preparationMs - prepared : undefined;
  return { name, view, end, warm, frames, maxInFlight, firstFrameMs, initial, changes, tiles, samples, trailingPreparation,
    heapBytes: performance.memory?.usedJSHeapSize };
}

// The cross-origin isolated trial measures the agent cluster, including the
// worker. This browser estimate excludes driver allocations and the GPU.
export async function memory() {
  if (!performance.measureUserAgentSpecificMemory) return null;
  try {
    const result = await Promise.race([performance.measureUserAgentSpecificMemory(),
      new Promise(resolve => setTimeout(resolve, 3000))]);
    return result?.bytes ?? null;
  } catch { return null; }
}
