import { limitFrame, tierRendererOptions } from '@map3d/engine';
import { projectPoint, viewProjection } from '@map3d/kit';
import { frameAt, moments, scene } from '../examples/vehicle-interior/scene.js';
import { check, makeCanvas, pixelReader, withRenderer } from './scenes/browser.js';
import { validTimings } from './scenes/timers.js';

const params = new URL(import.meta.url).searchParams;
const benchmark = params.has('--bench');
const canvas = makeCanvas(1920, 1080), world = scene();
document.body.appendChild(canvas);
export const result = {
  browser: navigator.userAgent, benchmark, tier: 'medium', seed: world.seed,
  width: canvas.width, height: canvas.height, missingQueries: 0,
};

const mean = values => values.reduce((n, v) => n + v, 0) / values.length;
const distance = (a, b) => mean(a.map((channel, i) => Math.abs(channel - b[i])));
const difference = (a, b) => mean(a.map((rgb, i) => distance(rgb, b[i])));

function patch({ camera, pixels }, point, halfWidth, halfHeight) {
  const matrix = viewProjection(camera, canvas.width / canvas.height);
  const p = projectPoint(matrix, point, canvas);
  const colors = [];
  for (let y = -halfHeight; y < halfHeight; y++) for (let x = -halfWidth; x < halfWidth; x++) {
    const i = 4 * ((Math.round(p.y) + y) * canvas.width + Math.round(p.x) + x);
    colors.push([pixels[i], pixels[i + 1], pixels[i + 2]]);
  }
  return colors;
}

async function occlusion(renderer, image) {
  const views = ['rail', 'frame', 'outside', 'kerb'];
  function sample() {
    return views.map(view => [true, false].map(cabin => {
      const shot = image(view, cabin);
      return patch(shot, [1.38, 8, shot.camera.eye[2]], view === 'outside' ? 3 : 7, 10);
    }));
  }
  function strips() {
    const shot = image('shadow');
    const luma = ([r, g, b]) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
    const sample = (x, y) => mean(patch(shot, [x, y, 0.89], 3, 3).map(luma));
    return [-0.15, 0, 0.15].map(dy => mean([0.47, 0.53, 0.59, 0.65, 0.71].map(x => sample(x, 8 + dy))));
  }
  const red = sample();
  const withPost = strips();
  const post = world.tiles.find(t => t.id === 'post');
  await renderer.replaceTile({ ...post, meshes: post.meshes.map(m => ({ ...m, material: 'body' })) });
  const teal = sample();
  result.postColorChange = {};
  views.forEach((view, i) => {
    const [withCabin, withoutCabin] = red[i].map((colors, j) => difference(colors, teal[i][j]));
    result.postColorChange[view] = { withCabin, withoutCabin };
    check(withoutCabin > 12, 'Post missing from the control view ' + view + ': ' + withoutCabin);
    check(view === 'kerb' ? withCabin > 12 : withCabin < 1,
      'Unexpected post visibility in ' + view + ': ' + withCabin);
  });

  check(renderer.removeTile('post'), 'Missing post tile');
  const withoutPost = strips();
  const gain = withoutPost.map((v, i) => v - withPost[i]);
  result.seatLuma = { withPost, withoutPost, gain };
  check(gain[1] > 4 + Math.max(0, gain[0], gain[2]), 'Expected a local shadow on the cushion, gains ' + gain);
}

async function signOrder(renderer, image) {
  const tile = world.tiles.find(t => t.id === 'signs'), [near, far] = tile.meshes;
  const times = Array.from({ length: 24 }, (_, i) => i / 8);
  async function sample(...panels) {
    await renderer.replaceTile({ ...tile, meshes: panels.map((m, i) => ({ ...m, id: 'sign/' + i })) });
    return times.map(t => {
      const shot = image('signs', true, t);
      return patch(shot, shot.camera.target, 6, 3);
    });
  }
  const a = await sample(near), b = await sample(far);
  const ab = await sample(near, far), ba = await sample(far, near);
  // Flat signs share one depth, so each distance gives one verdict.
  const wrong = shots => shots.filter((colors, i) => difference(colors, b[i]) < difference(colors, a[i])).length;
  result.signs = { separationM: 0.2, distancesM: [1000 - 8 * times.at(-1), 1000], views: times.length,
    controlContrast: Math.min(...a.map((colors, i) => difference(colors, b[i]))),
    farSignInFront: { nearFirst: wrong(ab), farFirst: wrong(ba) } };
}

function railDrift(renderer, image) {
  const times = Array.from({ length: 16 }, (_, i) => 1 - i / 60);
  function centers(view) {
    const source = scene(view);
    function samples(rail) {
      renderer.load({ ...source, materials: { ...source.materials, rail } });
      return times.map(t => {
        const shot = image(view, true, t);
        return patch(shot, shot.camera.target, 96, 4);
      });
    }
    const gold = samples(source.materials.rail), blue = samples(source.materials.slate);
    return gold.map((colors, i) => {
      const xs = [];
      colors.forEach((p, j) => {
        if (distance(p, blue[i][j]) > 8) xs.push(j % 192 + 0.5 - 96);
      });
      return xs.length ? mean(xs) : null;
    });
  }
  const local = centers('rail'), offset = centers('offset');
  const shifts = local.map((x, i) => x === null || offset[i] === null ? null : offset[i] - x);
  const valid = shifts.filter(Number.isFinite);
  result.railDrift = { offsetM: 8192, times, localPx: local, offsetPx: offset, shiftPx: shifts,
    pairs: valid.length, maxAbsPx: valid.length ? Math.max(...valid.map(Math.abs)) : null,
    rmsPx: valid.length ? Math.sqrt(mean(valid.map(x => x * x))) : null };
}

async function pictures(renderer) {
  const read = pixelReader(canvas);
  function image(view, cabin = true, time = moments[view].time) {
    const frame = limitFrame('medium', frameAt(time, view, { cabin, autoExposure: false }));
    check(renderer.draw(frame), 'Missing picture for ' + view);
    return { camera: frame.camera, pixels: read() };
  }
  renderer.load(world);
  await occlusion(renderer, image);
  await signOrder(renderer, image);
  railDrift(renderer, image);
}

const next = () => new Promise(requestAnimationFrame);
const warm = 16, stationary = 60, moving = 240;
const timed = row => row.gpu !== null && Number.isFinite(row.gpuSpanMs) && row.gpuSpanMs > 0;
const metrics = {
  gpuSpanMs: row => timed(row) ? row.gpuSpanMs : undefined,
  ...Object.fromEntries(['shadow', 'scene', 'contact', 'exposure', 'photo'].map(key =>
    ['gpu.' + key, row => timed(row) ? row.gpu[key] : undefined])),
  'cpu.draw': row => row.cpu.draw, 'cpu.engine': row => row.cpu.engine, interval: row => row.interval,
};

function stats(values) {
  const a = values.filter(Number.isFinite).sort((a, b) => a - b), count = a.length;
  return { count, median: count ? (a[(count - 1) >> 1] + a[count >> 1]) / 2 : null,
    p95: count ? a[Math.ceil(0.95 * count) - 1] : null };
}

function summarize(rows, baseline) {
  return Object.fromEntries(Object.entries(metrics).map(([name, value]) => [name,
    stats(rows.map((row, i) => baseline ? value(row) - value(baseline[i]) : value(row)))]));
}

async function block(renderer, device, variant) {
  const previous = renderer.frameLog().at(-1)?.frame ?? 0;
  renderer.load(world);
  const count = warm + stationary + moving;
  for (let k = 0; k < count; k++) {
    if (k) await next();
    const t = Math.max(0, k + 1 - warm - stationary) / 60;
    const pose = frameAt(t, 'ride', { cabin: variant === 'B' });
    const frame = limitFrame('medium', { ...pose, seconds: k / 60, tick: k });
    check(renderer.draw(frame), 'Missing draw in ' + variant + ' at ' + k);
    if (!k) await device.queue.onSubmittedWorkDone();
  }
  await device.queue.onSubmittedWorkDone();
  let rows;
  for (let i = 0; i < 8; i++) {
    rows = renderer.frameLog().filter(r => r.frame > previous);
    if (rows.every(r => r.gpu !== null)) break;
    await next();
  }
  check(rows.length === count && rows.every((r, i) => r.frame === previous + i + 1), 'Incomplete frame log');
  check(rows.every(r => !r.gpu || validTimings(r.gpu)), 'Unexpected timer layout');
  check(canvas.width === 1920 && canvas.height === 1080 && renderer.samples === 1 &&
    canvas.getContext('webgpu').getConfiguration().device === device, 'Benchmark configuration changed');
  const samples = rows.slice(warm);
  result.missingQueries += samples.filter(r => !timed(r)).length;
  return { stationary: samples.slice(0, stationary), moving: samples.slice(stationary) };
}

function compare([first, ab, ba, last]) {
  const a = first.concat(last), b = ab.concat(ba);
  const before = stats(first.map(metrics.gpuSpanMs)).median, after = stats(last.map(metrics.gpuSpanMs)).median;
  const driftPercent = before && after ? 100 * (after / before - 1) : null;
  return {
    A: summarize(a), B: summarize(b), pairedBMinusA: summarize(b, a), lastAMinusFirstA: summarize(last, first),
    control: { firstMedianMs: before, lastMedianMs: after, driftPercent,
      driftFlag: driftPercent === null ? null : Math.abs(driftPercent) > 5 },
  };
}

async function measure(renderer, device) {
  const repeats = params.has('--long') ? 3 : 1;
  result.protocol = { order: 'ABBA', repeats, warm, stationary, moving, stepSeconds: 1 / 60, unit: 'ms' };
  result.comparisons = [];
  const { vendor, architecture, description, device: id, isFallbackAdapter } = result.adapter;
  if (!result.timestamps || vendor?.toLowerCase() !== 'intel' || isFallbackAdapter ||
      /swiftshader|llvmpipe|software/i.test([architecture, description, id].join(' '))) return;
  for (let i = 0; i < repeats; i++) {
    const blocks = [];
    for (const variant of result.protocol.order) blocks.push(await block(renderer, device, variant));
    result.comparisons.push({ stationary: compare(blocks.map(b => b.stationary)), moving: compare(blocks.map(b => b.moving)) });
  }
}

await withRenderer(canvas, { ...tierRendererOptions('medium'), timings: benchmark }, async (renderer, device) => {
  const { vendor, architecture, description, device: id, isFallbackAdapter } = device.adapterInfo ?? {};
  result.adapter = { vendor, architecture, description, device: id, isFallbackAdapter };
  result.timestamps = device.features.has('timestamp-query');
  result.samples = renderer.samples;
  const errors = [];
  device.addEventListener('uncapturederror', event => errors.push(event.error.message));
  device.pushErrorScope('validation');
  if (benchmark) await measure(renderer, device);
  else await pictures(renderer);
  await device.queue.onSubmittedWorkDone();
  const error = await device.popErrorScope();
  check(!error && !errors.length, 'WebGPU validation failed ' + (error?.message ?? errors.join(', ')));
});
