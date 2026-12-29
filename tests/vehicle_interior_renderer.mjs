import { limitFrame, packSource, tierRendererOptions } from '@map3d/engine';
import { projectPoint, viewProjection } from '@map3d/kit';
import { frameAt, moments, scene } from '../examples/vehicle-interior/scene.js';
import { check, makeCanvas, pixelReader, withRenderer } from './scenes/browser.js';
import { validTimings } from './scenes/timers.js';

const params = new URL(import.meta.url).searchParams;
const benchmark = params.has('--bench');
const viewport = { width: 1920, height: 1080 };
const world = scene('ride', { panes: false }), glazed = scene();
export const result = {
  browser: navigator.userAgent, benchmark, tier: 'medium', seed: world.seed,
  ...viewport, missingQueries: 0,
};

const mean = values => values.reduce((n, v) => n + v, 0) / values.length;
const distance = (a, b) => mean(a.map((channel, i) => Math.abs(channel - b[i])));
const difference = (a, b) => mean(a.map((rgb, i) => distance(rgb, b[i])));

function patch({ camera, pixels }, point, halfWidth, halfHeight) {
  const matrix = viewProjection(camera, viewport.width / viewport.height);
  const p = projectPoint(matrix, point, viewport);
  const colors = [];
  for (let y = -halfHeight; y < halfHeight; y++) for (let x = -halfWidth; x < halfWidth; x++) {
    const i = 4 * ((Math.round(p.y) + y) * viewport.width + Math.round(p.x) + x);
    colors.push([pixels[i], pixels[i + 1], pixels[i + 2]]);
  }
  return colors;
}

const luma = ([r, g, b]) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

function strips(image) {
  const shot = image('shadow');
  const sample = (x, y) => mean(patch(shot, [x, y, 0.89], 3, 3).map(luma));
  return [-0.15, 0, 0.15].map(dy => mean([0.47, 0.53, 0.59, 0.65, 0.71].map(x => sample(x, 8 + dy))));
}

function floorLuma(image) {
  const shot = image('floor');
  return mean(patch(shot, shot.camera.target, 6, 6).map(luma));
}

async function occlusion(renderer, image, source) {
  renderer.load(source);
  const views = ['rail', 'frame', 'outside', 'kerb', 'pane'];
  function sample() {
    const patches = {};
    for (const view of views) {
      const halfWidth = view === 'pane' ? 48 : view === 'outside' ? 3 : 7;
      patches[view] = [true, false].map(cabin => {
        const shot = image(view, cabin);
        return patch(shot, [1.38, 8, shot.camera.eye[2]], halfWidth, 10);
      });
    }
    return patches;
  }
  const red = sample();
  const withPost = strips(image), floor = floorLuma(image);
  const post = source.tiles.find(t => t.id === 'post');
  await renderer.replaceTile({ ...post, meshes: post.meshes.map(m => ({ ...m, material: 'body' })) });
  const teal = sample();
  const postColorChange = {};
  for (const view of views) {
    const [withCabin, withoutCabin] = red[view].map((colors, j) => difference(colors, teal[view][j]));
    postColorChange[view] = { withCabin, withoutCabin };
    check(withoutCabin > 12, 'Post missing from the control view ' + view + ': ' + withoutCabin);
    check(view === 'kerb' || view === 'pane' ? withCabin > 12 : withCabin < 1,
      'Unexpected post visibility in ' + view + ': ' + withCabin);
  }

  check(renderer.removeTile('post'), 'Missing post tile');
  const withoutPost = strips(image);
  const gain = withoutPost.map((v, i) => v - withPost[i]);
  check(gain[1] > 4 + Math.max(0, gain[0], gain[2]), 'Expected a local shadow on the cushion, gains ' + gain);
  const mask = red.pane[0].map((rgb, i) => distance(rgb, teal.pane[0][i]) > 12);
  const count = mask.filter(Boolean).length;
  check(count > mask.length / 4 && count < mask.length * 3 / 4, 'Expected both edges of the post, pixels ' + count);
  return { postColorChange, seatLuma: { withPost, withoutPost, gain }, floor, mask, pane: red.pane[0], rail: red.rail[0] };
}

function comparePanes(open, closed) {
  const edges = open.mask.filter((v, i) => v !== closed.mask[i]).length;
  const post = sample => sample.pane.filter((_, i) => open.mask[i]);
  const tint = difference(post(open), post(closed)), rail = difference(open.rail, closed.rail);
  const seat = Math.max(...['withPost', 'withoutPost'].flatMap(key =>
    open.seatLuma[key].map((v, i) => Math.abs(v - closed.seatLuma[key][i]))));
  const floor = Math.abs(open.floor - closed.floor);
  const changes = { tint, rail, seat, floor, changedMaskPixels: edges };
  check(tint > 1 && Math.max(rail, seat, floor) < 1 && edges <= 20, 'Unexpected pane changes ' + JSON.stringify(changes));
  return changes;
}

function compareFill(renderer, image, closed) {
  const shaded = { floor: closed.floor, shadow: closed.seatLuma.withPost[1], sun: closed.seatLuma.withoutPost[1] };
  renderer.load(scene('ride', { shade: false }));
  const floor = floorLuma(image), shadow = strips(image)[1];
  check(renderer.removeTile('post'), 'Missing post for full sky fill');
  const full = { floor, shadow, sun: strips(image)[1] };
  const light = { shaded, full };
  check(full.floor - shaded.floor > 6 && full.shadow - shaded.shadow > 8 && full.sun > full.shadow + 4 &&
    shaded.sun > 0.9 * full.sun && shaded.sun < full.sun + 1, 'Unexpected cabin light ' + JSON.stringify(light));
  return light;
}

async function twoPanes(renderer, read) {
  const pane = glazed.models.front.parts.find(p => p.material === 'pane' && p.center[0] > 0);
  const panel = material => ({ parts: [{ ...pane, material, center: [0, 0, 0] }] });
  const tint = color => ({ color, roughness: 0.08, metallic: 0 });
  const pack = await packSource(JSON.stringify({
    format: 1, id: 'panes', version: '1', models: { amber: panel('amber'), blue: panel('blue') },
    materials: { amber: tint([1, 0.6, 0.15]), blue: tint([0.15, 0.6, 1]) },
    glass: { amber: 0.55, blue: 0.55 },
  }));
  renderer.load({ ...world, packs: [pack], materials: {}, models: {}, tiles: [] });
  function sample(side, left, right) {
    const frame = frameAt(0, 'ride', { cabin: false, autoExposure: false });
    frame.camera.eye = [2 * side, 0, 1.64];
    frame.camera.target = [0, 0, 1.64];
    frame.dynamics.environment.sunAzimuth = 0;
    for (const [i, model] of [left, right].entries()) if (model) {
      frame.actors.push({ id: 'pane/' + i, model, at: [i - 0.5, 0, 1.64], yaw: 0, scale: [1, 1, 1], tint: [1, 1, 1] });
    }
    check(renderer.draw(limitFrame('medium', frame)), 'Missing pane picture');
    return patch({ camera: frame.camera, pixels: read() }, frame.camera.target, 8, 8);
  }
  const sky = sample(-1), amber = sample(-1, 'amber'), blue = sample(-1, null, 'blue');
  const pair = sample(-1, 'amber', 'blue'), same = sample(-1, 'amber', 'amber');
  const changes = {
    first: difference(sky, amber), second: difference(amber, same),
    tint: difference(amber, blue), stackedTint: difference(same, pair),
    addBlue: difference(amber, pair), addAmber: difference(blue, pair),
    opposite: difference(same, sample(1, 'amber', 'amber')),
    mirrored: difference(pair, sample(1, 'blue', 'amber')),
  };
  check(Math.min(changes.first, changes.second, changes.tint, changes.stackedTint, changes.addBlue, changes.addAmber) > 2 &&
    Math.max(changes.opposite, changes.mirrored) < 1, 'Unexpected pane blend ' + JSON.stringify(changes));
  return changes;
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
  const contrast = a.map((colors, i) => difference(colors, b[i]));
  const controlContrast = Math.min(...contrast);
  check(controlContrast > 8, 'Indistinguishable signs, contrast ' + controlContrast);
  let ambiguous = 0;
  const wrong = shots => shots.filter((colors, i) => {
    const toNear = difference(colors, a[i]), toFar = difference(colors, b[i]);
    if (Math.min(toNear, toFar) < contrast[i] / 2) return toFar < toNear;
    ambiguous++;
    return false;
  }).length;
  const farSignInFront = { nearFirst: wrong(ab), farFirst: wrong(ba) };
  return { separationM: 0.2, distancesM: [1000 - 8 * times.at(-1), 1000], views: times.length,
    verdicts: ab.length + ba.length, controlContrast, farSignInFront, ambiguous };
}

function railDrift(renderer, image, closeView) {
  const times = Array.from({ length: 16 }, (_, i) => 1 - i / 60);
  function centers(view, replay = times, json = false) {
    const source = scene(view);
    function samples(rail) {
      renderer.load({ ...source, materials: { ...source.materials, rail } });
      return replay.map(t => {
        const shot = image(view, true, t, json);
        return patch(shot, shot.camera.target, 96, 4);
      });
    }
    const gold = samples(source.materials.rail), blue = samples(source.materials.slate);
    return gold.map((colors, i) => {
      const xs = [];
      colors.forEach((p, j) => {
        if (distance(p, blue[i][j]) > 8) xs.push(j % 192 + 0.5 - 96);
      });
      check(xs.length > colors.length / 4 && xs.length < colors.length * 7 / 8,
        'Expected a distinct rail in ' + view + ' at ' + replay[i] + ', changed pixels ' + xs.length);
      return mean(xs);
    });
  }
  const local = centers('rail'), offset = centers('offset');
  const shifts = local.map((x, i) => offset[i] - x);
  const drift = { offsetM: 8192, times, localPx: local, offsetPx: offset, shiftPx: shifts,
    pairs: shifts.length, maxAbsPx: Math.max(...shifts.map(Math.abs)),
    rmsPx: Math.sqrt(mean(shifts.map(x => x * x))) };
  if (closeView) {
    check(drift.pairs === 16 && drift.maxAbsPx < 0.25, 'Rail drift ' + JSON.stringify(drift));
    const i = 12, [json] = centers('offset', [times[i]], true);
    drift.json = { time: times[i], offsetPx: json, shiftPx: json - local[i] };
    check(Math.abs(drift.json.shiftPx) < 0.25, 'JSON rail drift ' + JSON.stringify(drift.json));
  }
  return drift;
}

async function pictures({ renderer, canvas, closeView }) {
  const read = pixelReader(canvas);
  function image(view, cabin = true, time = moments[view].time, json = false) {
    const frame = limitFrame('medium', frameAt(time, view, { cabin, autoExposure: false }));
    let serialized = false;
    const input = json ? { ...frame, toJSON() { serialized = true; return frame; } } : frame;
    check(renderer.draw(input), 'Missing picture for ' + view);
    if (json) check(serialized, 'Expected JSON frame serialization for ' + view);
    return { camera: frame.camera, pixels: read() };
  }
  const closed = await occlusion(renderer, image, glazed);
  const fill = compareFill(renderer, image, closed);
  const blend = await twoPanes(renderer, read);
  const open = await occlusion(renderer, image, world);
  const glass = { postColorChange: closed.postColorChange, seatLuma: closed.seatLuma,
    changes: comparePanes(open, closed), fill, blend };
  const signs = await signOrder(renderer, image);
  if (closeView) check(signs.verdicts === 48 && !signs.ambiguous &&
    signs.farSignInFront.nearFirst === 0 && signs.farSignInFront.farFirst === 0,
    'Expected the near sign in front in both orders ' + JSON.stringify(signs));
  return { postColorChange: open.postColorChange, seatLuma: open.seatLuma,
    glass, signs, railDrift: railDrift(renderer, image, closeView) };
}

const next = () => new Promise(requestAnimationFrame);
const warm = 16, stationary = 16, moving = 120, stepSeconds = 1 / 30;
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

async function block({ renderer, device, canvas }, variant, measured) {
  const previous = renderer.frameLog().at(-1)?.frame ?? 0;
  renderer.load(variant === 'D' ? glazed : world);
  const count = warm + stationary + moving;
  for (let k = 0; k < count; k++) {
    if (k) await next();
    const t = Math.max(0, k + 1 - warm - stationary) * stepSeconds;
    const pose = frameAt(t, 'ride', { cabin: variant !== 'A' });
    const frame = limitFrame('medium', { ...pose, seconds: k * stepSeconds, tick: k });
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
  check(canvas.width === viewport.width && canvas.height === viewport.height && renderer.samples === 1 &&
    canvas.getContext('webgpu').getConfiguration().device === device, 'Benchmark configuration changed');
  const samples = rows.slice(warm);
  if (measured) result.missingQueries += samples.filter(r => !timed(r)).length;
  return { stationary: samples.slice(0, stationary), moving: samples.slice(stationary) };
}

function drift(blocks) {
  const mediansMs = blocks.map(rows => stats(rows.map(metrics.gpuSpanMs)).median);
  const firstMedianMs = mediansMs[0], lastMedianMs = mediansMs.at(-1);
  const driftPercent = firstMedianMs && lastMedianMs ? 100 * (lastMedianMs / firstMedianMs - 1) : null;
  const spreadPercent = mediansMs.every(Number.isFinite) ?
    100 * (Math.max(...mediansMs) / Math.min(...mediansMs) - 1) : null;
  return { mediansMs, firstMedianMs, lastMedianMs, driftPercent, spreadPercent,
    driftFlag: spreadPercent === null ? null : spreadPercent > 5 };
}

function compare(groups, phase) {
  const blocks = variant => groups.map(group => group[variant][phase]);
  const street = blocks('A'), cabin = blocks('B'), close = blocks('C'), glass = blocks('D');
  function paired(subject, baseline) {
    const summary = summarize(subject.flat(), baseline.flat());
    const span = metrics.gpuSpanMs;
    const blockMediansMs = subject.map((rows, j) =>
      stats(rows.map((row, i) => span(row) - span(baseline[j][i]))).median);
    summary.gpuSpanMs.blockMediansMs = blockMediansMs;
    summary.gpuSpanMs.medianOfMediansMs = stats(blockMediansMs).median;
    return summary;
  }
  return {
    A: summarize(street.flat()), B: summarize(cabin.flat()), C: summarize(close.flat()), D: summarize(glass.flat()),
    pairedBMinusA: paired(cabin, street), pairedCMinusB: paired(close, cabin), pairedCMinusA: paired(close, street),
    pairedDMinusC: paired(glass, close), pairedDMinusB: paired(glass, cabin), pairedDMinusA: paired(glass, street),
    lastAMinusFirstA: summarize(street.at(-1), street[0]),
    control: drift(street), cabin: drift(cabin), closeView: drift(close), glass: drift(glass),
  };
}

async function measure(standard, close) {
  const repeats = params.has('--long') ? 3 : 1;
  const warmup = 'ABCD', order = ['ABDC', 'BCAD', 'CDBA', 'DACB'];
  result.protocol = { A: 'street', B: 'cabin', C: 'cabin with closeView', D: 'cabin with closeView and panes',
    warmup, order, repeats, warm, stationary, moving, stepSeconds, unit: 'ms' };
  result.comparisons = [];
  const { vendor, architecture, description, device: id, isFallbackAdapter } = result.adapter;
  if (!result.timestamps || vendor?.toLowerCase() !== 'intel' || isFallbackAdapter ||
      /swiftshader|llvmpipe|software/i.test([architecture, description, id].join(' '))) return;
  function play(variant, measured) {
    const precise = variant === 'C' || variant === 'D';
    standard.canvas.hidden = precise;
    close.canvas.hidden = !precise;
    return block(precise ? close : standard, variant, measured);
  }
  for (const variant of warmup) await play(variant, false);
  for (let i = 0; i < repeats; i++) {
    const groups = [];
    for (const sequence of order) {
      const group = {};
      for (const variant of sequence) group[variant] = await play(variant, true);
      groups.push(group);
    }
    result.comparisons.push({ stationary: compare(groups, 'stationary'), moving: compare(groups, 'moving') });
  }
}

async function withVehicle(closeView, run) {
  const canvas = makeCanvas(viewport.width, viewport.height);
  document.body.appendChild(canvas);
  const options = { ...tierRendererOptions('medium'), timings: benchmark };
  if (closeView) options.closeView = true;
  await withRenderer(canvas, options, async (renderer, device) => {
    const { vendor, architecture, description, device: id, isFallbackAdapter } = device.adapterInfo ?? {};
    const adapter = { vendor, architecture, description, device: id, isFallbackAdapter };
    if (closeView) {
      result.closeViewAdapter = adapter;
      check(JSON.stringify(adapter) === JSON.stringify(result.adapter), 'Different adapters between renderers');
    } else result.adapter = adapter;
    result.timestamps = (result.timestamps ?? true) && device.features.has('timestamp-query');
    result.samples = renderer.samples;
    check(renderer.samples === 1, 'Expected one sample per pixel');
    const errors = [];
    device.addEventListener('uncapturederror', event => errors.push(event.error.message));
    device.pushErrorScope('validation');
    await run({ renderer, device, canvas, closeView });
    await device.queue.onSubmittedWorkDone();
    const error = await device.popErrorScope();
    check(!error && !errors.length, 'WebGPU validation failed ' + (error?.message ?? errors.join(', ')));
  });
  canvas.remove();
}

if (benchmark) {
  await withVehicle(false, standard => withVehicle(true, close => measure(standard, close)));
} else {
  await withVehicle(false, async target => Object.assign(result, await pictures(target)));
  await withVehicle(true, async target => { result.closeView = await pictures(target); });
}
