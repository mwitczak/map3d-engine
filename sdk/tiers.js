import { selectDetail } from './streaming.js';

const NAMES = Object.freeze(['low', 'medium', 'high', 'ultra']);
const MIB = 1024 * 1024;
/** Profiles made here. Every other function can trust their values. */
const made = new WeakSet();

const PROFILES = {
  low: {
    renderer: {
      resolutionScale: 0.85, dprCap: 1.5, maxPixels: 1280 * 720, samples: 1,
      shadowSize: 1024, nearShadowSize: 512, spotShadowSize: 512,
    },
    effects: {
      shadowRange: 120, nearShadowRange: 0, softShadows: false, indirectLight: false,
      reflections: false, mirror: false, wetMirror: false, weatherShelter: 0,
      bokeh: false, depthOfField: false, autoExposure: false, bloom: false, sunVeil: false,
      volumetrics: false, giProbes: false, surfaceDetail: false, wireAa: false, groundCover: 0, maxLights: 32,
    },
    streaming: {
      radius: 1, levels: [['near', 48], ['middle', 160], ['far', Infinity]], hysteresis: 24,
      memoryBudgetBytes: 96 * MIB, vertexLimit: 3_000_000, maxConcurrent: 1, uploadBudgetMs: 2,
    },
    frameBudget: { targetFps: 30, budgetMs: 28, hardware: 'Phones and weak or software GPUs' },
  },
  medium: {
    renderer: {
      resolutionScale: 1, dprCap: 1.5, maxPixels: 1920 * 1080, samples: 1,
      shadowSize: 1536, nearShadowSize: 1024, spotShadowSize: 512,
    },
    effects: {
      shadowRange: 180, nearShadowRange: 30, softShadows: true, indirectLight: false,
      reflections: true, mirror: false, wetMirror: false, weatherShelter: 60,
      bokeh: true, depthOfField: false, autoExposure: true, bloom: true, sunVeil: false,
      volumetrics: false, giProbes: false, surfaceDetail: true, wireAa: true, groundCover: 0.7, maxLights: 128,
    },
    streaming: {
      radius: 1, levels: [['near', 96], ['middle', 320], ['far', Infinity]], hysteresis: 16,
      memoryBudgetBytes: 192 * MIB, vertexLimit: 6_000_000, maxConcurrent: 1, uploadBudgetMs: 2,
    },
    frameBudget: { targetFps: 60, budgetMs: 14, hardware: 'Tablets and integrated GPUs' },
  },
  high: {
    renderer: {
      resolutionScale: 1, dprCap: 2, maxPixels: 2560 * 1440, samples: 4,
      shadowSize: 2048, nearShadowSize: 2048, spotShadowSize: 1024,
    },
    effects: {
      shadowRange: 250, nearShadowRange: 40, softShadows: true, indirectLight: true,
      reflections: true, mirror: true, wetMirror: true, weatherShelter: 100,
      bokeh: true, depthOfField: true, autoExposure: true, bloom: true, sunVeil: true,
      volumetrics: true, giProbes: false, surfaceDetail: true, wireAa: true, groundCover: 1, maxLights: 512,
    },
    streaming: {
      radius: 2, levels: [['near', 160], ['middle', 480], ['far', Infinity]], hysteresis: 12,
      memoryBudgetBytes: 384 * MIB, vertexLimit: 12_000_000, maxConcurrent: 2, uploadBudgetMs: 3,
    },
    frameBudget: { targetFps: 60, budgetMs: 14, hardware: 'Apple silicon and desktop GPUs' },
  },
  ultra: {
    renderer: {
      resolutionScale: 1, dprCap: 2, maxPixels: 1920 * 1080, samples: 4,
      shadowSize: 4096, nearShadowSize: 3072, spotShadowSize: 2048,
    },
    effects: {
      shadowRange: 500, nearShadowRange: 60, softShadows: true, indirectLight: true,
      reflections: true, mirror: true, wetMirror: true, weatherShelter: 200,
      bokeh: true, depthOfField: true, autoExposure: true, bloom: true, sunVeil: true,
      volumetrics: true, giProbes: true, surfaceDetail: true, wireAa: true, groundCover: 1, maxLights: 2048,
    },
    streaming: {
      radius: 3, levels: [['near', 320], ['middle', 800], ['far', Infinity]], hysteresis: 8,
      memoryBudgetBytes: 768 * MIB, vertexLimit: 24_000_000, maxConcurrent: 3, uploadBudgetMs: 4,
    },
    frameBudget: { targetFps: 60, budgetMs: 14, hardware: 'Fast desktop GPUs and recorded film' },
  },
};

const number = (min, max) => (value, at) => {
  if (typeof value !== 'number') throw new TypeError(`Expected ${at} to be a number`);
  if (!(value >= min && value <= max)) throw new RangeError(`Expected ${at} in ${min}..${max}`);
};
const integer = (min, max) => (value, at) => {
  number(min, max)(value, at);
  if (!Number.isInteger(value)) throw new RangeError(`Expected ${at} to be an integer`);
};
const flag = (value, at) => {
  if (typeof value !== 'boolean') throw new TypeError(`Expected ${at} to be true or false`);
};

const rangeOrNone = (value, at) => {
  if (value !== 0) number(1, 10_000)(value, at);
};

/** The ranges follow createRenderer, RenderEffects and createTileStreamer. */
const FIELDS = {
  renderer: {
    resolutionScale: number(0.25, 2), dprCap: number(0.5, 4), maxPixels: integer(65_536, 7680 * 4320),
    samples(value, at) {
      if (value !== 1 && value !== 4) throw new RangeError(`Expected ${at} to be 1 or 4`);
    },
    shadowSize: integer(512, 8192), nearShadowSize: integer(512, 8192), spotShadowSize: integer(256, 4096),
  },
  effects: {
    shadowRange: number(1, 10_000),
    nearShadowRange: rangeOrNone, softShadows: flag, indirectLight: flag,
    reflections: flag, mirror: flag, wetMirror: flag, weatherShelter: rangeOrNone,
    bokeh: flag, depthOfField: flag, autoExposure: flag, bloom: flag,
    sunVeil: flag, volumetrics: flag, giProbes: flag, surfaceDetail: flag, wireAa: flag, groundCover: number(0, 1), maxLights: integer(0, 2048),
  },
  streaming: {
    radius: integer(0, 16),
    levels(value, at) {
      if (!Array.isArray(value)) throw new TypeError(`Expected ${at} to be an array`);
    },
    hysteresis: number(0, 10_000),
    memoryBudgetBytes: integer(0, Number.MAX_SAFE_INTEGER), vertexLimit: integer(1, 48_000_000),
    maxConcurrent: integer(1, 16), uploadBudgetMs: number(0, 1000),
  },
  frameBudget: {
    targetFps: number(1, 1000), budgetMs: number(0.1, 1000),
    hardware(value, at) {
      if (typeof value !== 'string' || !value) throw new TypeError(`Expected ${at} to be a nonempty string`);
    },
  },
};

function checkRecord(value, at, fields) {
  const proto = value && typeof value === 'object' ? Object.getPrototypeOf(value) : undefined;
  if (proto !== Object.prototype && proto !== null) throw new TypeError(`Expected ${at} to be a plain object`);
  for (const key of Object.keys(value))
    if (!Object.hasOwn(fields, key)) throw new TypeError(`Unknown field ${key} in ${at}`);
}

function make(name, sections) {
  const { streaming, frameBudget } = sections;
  const { levels, hysteresis } = streaming;
  // The streamer applies its own rules for names and order.
  selectDetail(0, undefined, levels, hysteresis);
  if (levels.length > 1 && levels[0].maxDistance < hysteresis)
    throw new RangeError('Expected the first level to reach at least as far as hysteresis, or a tile never returns to it');
  // The margin accepts rounded times such as 16.7 ms at 60 frames per second.
  if (frameBudget.budgetMs > 1000 / frameBudget.targetFps + 0.05)
    throw new RangeError('Expected budgetMs within the time of one frame at targetFps');
  streaming.levels = Object.freeze(levels.map(({ name, maxDistance }) => Object.freeze({ name, maxDistance })));
  const profile = { name };
  for (const section of Object.keys(FIELDS)) profile[section] = Object.freeze(sections[section]);
  made.add(profile);
  return Object.freeze(profile);
}

export const QUALITY_TIERS = Object.freeze(Object.fromEntries(NAMES.map(name => {
  const { streaming, ...rest } = PROFILES[name];
  const levels = streaming.levels.map(([name, maxDistance]) => ({ name, maxDistance }));
  return [name, make(name, { ...rest, streaming: { ...streaming, levels } })];
})));

const ORDERED = Object.freeze(NAMES.map(name => QUALITY_TIERS[name]));

/** All profiles from `low` to `ultra`. */
export function listTiers() {
  return ORDERED;
}

export function getTier(name) {
  if (typeof name !== 'string' || !Object.hasOwn(QUALITY_TIERS, name))
    throw new RangeError(`Unknown quality tier ${typeof name === 'string' ? `"${name}"` : typeof name}. Expected ${NAMES.join(', ')}`);
  return QUALITY_TIERS[name];
}

function profileOf(tier) {
  return made.has(tier) ? tier : getTier(tier);
}

/** Change single fields of a tier. Returns a new frozen profile with the same name. */
export function resolveTier(name, overrides = {}) {
  const base = getTier(name);
  checkRecord(overrides, 'overrides', FIELDS);
  const sections = {};
  for (const [section, fields] of Object.entries(FIELDS)) {
    const changes = overrides[section] ?? {};
    checkRecord(changes, section, fields);
    const merged = { ...base[section] };
    for (const [key, check] of Object.entries(fields)) {
      if (changes[key] === undefined) continue;
      check(changes[key], `${section}.${key}`);
      merged[key] = changes[key];
    }
    sections[section] = merged;
  }
  const { targetFps, budgetMs } = overrides.frameBudget ?? {};
  if (targetFps !== undefined && budgetMs === undefined)
    sections.frameBudget.budgetMs = base.frameBudget.budgetMs * base.frameBudget.targetFps / targetFps;
  return make(name, sections);
}

/**
 * Choose the first tier for a device. Missing or unusable values are ignored,
 * but `ultra` needs all of them. More memory, cores or texture size never
 * lower the result.
 */
export function pickTier(capabilities = {}) {
  if (!capabilities || typeof capabilities !== 'object') throw new TypeError('Expected a capabilities object');
  const { webgpu, software, mobile, tablet, integrated, vendor } = capabilities;
  const known = key => {
    const value = capabilities[key];
    return typeof value === 'number' && value > 0 ? value : undefined;
  };
  const texture = known('maxTextureDimension2D'), ratio = known('devicePixelRatio');
  const memory = known('deviceMemory'), cores = known('hardwareConcurrency');
  const atLeast = (gigabytes, threads) => memory >= gigabytes && cores >= threads;

  if (webgpu === false || software === true || texture < 8192 || memory <= 2 || cores <= 2) return 'low';
  if (tablet === true) return 'medium';
  // Such a dense screen is a phone unless the caller says otherwise.
  if (mobile === true || (mobile === undefined && ratio >= 2.5)) return atLeast(8, 8) ? 'medium' : 'low';
  if (memory <= 4 || cores <= 4) return 'medium';
  const maker = typeof vendor === 'string' ? vendor.toLowerCase() : '';
  if (maker === 'apple') return 'high';
  if (integrated === true || (integrated !== false && maker !== 'nvidia')) return 'medium';
  return atLeast(8, 12) && texture >= 16_384 ? 'ultra' : 'high';
}

const ADVICE = {
  minTier: 'low', maxTier: 'ultra', minSamples: 120, sinceChangeMs: Infinity,
  downgradeCooldownMs: 5000, upgradeCooldownMs: 30_000, downgradeRatio: 1.1, upgradeRatio: 0.3,
};

function milliseconds(value, at) {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'number' || !(value >= 0 && value < Infinity))
    throw new RangeError(`Expected ${at} in nonnegative milliseconds`);
  return value;
}

function gpuTime(gpu) {
  if (!gpu || typeof gpu !== 'object') return milliseconds(gpu, 'gpu');
  return Object.entries(gpu).reduce((sum, [part, ms]) => sum + (milliseconds(ms, `gpu.${part}`) ?? 0), 0);
}

/**
 * Advise on a change of tier from measured frame times. Keeps no state and
 * changes nothing: the application passes the time since its last change and
 * decides what to do with the result.
 */
export function recommendTierShift(currentTier, frameStats, options = {}) {
  const current = profileOf(currentTier);
  checkRecord(options, 'options', ADVICE);
  const settings = { ...ADVICE };
  for (const key of Object.keys(ADVICE)) {
    if (options[key] === undefined) continue;
    if (key !== 'minTier' && key !== 'maxTier') number(0, Infinity)(options[key], key);
    settings[key] = options[key];
  }
  const { minSamples, sinceChangeMs, downgradeCooldownMs, upgradeCooldownMs, downgradeRatio, upgradeRatio } = settings;
  const rank = NAMES.indexOf(current.name);
  const lowest = NAMES.indexOf(getTier(settings.minTier).name), highest = NAMES.indexOf(getTier(settings.maxTier).name);
  if (lowest > highest) throw new RangeError('Expected minTier no higher than maxTier');
  if (downgradeRatio < 1) throw new RangeError('Expected downgradeRatio of 1 or more');
  if (upgradeRatio >= 1) throw new RangeError('Expected upgradeRatio below 1');
  if (!frameStats || typeof frameStats !== 'object') throw new TypeError('Expected frame statistics');

  const { samples } = frameStats;
  if (!Number.isInteger(samples) || samples < 0) throw new RangeError('Expected samples to be a nonnegative integer');
  const cpu = milliseconds(frameStats.cpu?.mean, 'cpu.mean');
  const slowCpu = milliseconds(frameStats.cpu?.p95, 'cpu.p95') ?? cpu;
  const interval = milliseconds(frameStats.interval?.mean, 'interval.mean');
  const gpu = gpuTime(frameStats.gpu);

  const { targetFps, budgetMs } = current.frameBudget;
  const busy = Math.max(cpu ?? 0, gpu ?? 0);
  const load = cpu === undefined && gpu === undefined ? null : busy / budgetMs;
  const advise = (action, target, reason, waitMs = 0) =>
    Object.freeze({ action, targetTier: NAMES[target], reason, load, waitMs });
  const hold = (reason, waitMs) => advise('hold', rank, reason, waitMs);

  if (rank > highest) return advise('downgrade', highest, 'range');
  if (rank < lowest) return advise('upgrade', lowest, 'range');
  if (samples < Math.max(1, minSamples)) return hold('samples');
  if (load === null && interval === undefined) return hold('unmeasured');

  // Passes can overlap on the GPU, so their sum alone does not prove a late frame.
  const late = interval === undefined ? load > downgradeRatio : interval > 1000 / targetFps * downgradeRatio;
  if (late) {
    // The host limits the frame rate, or something outside the renderer is slow.
    if (gpu !== undefined && cpu !== undefined && load <= 1) return hold('elsewhere');
    if (rank === lowest) return hold('range');
    if (sinceChangeMs < downgradeCooldownMs) return hold('cooldown', downgradeCooldownMs - sinceChangeMs);
    return advise('downgrade', rank - 1, load === null || load <= 1 ? 'interval' : gpu === busy ? 'gpu' : 'cpu');
  }
  // Without GPU time a display that waits for its refresh looks the same at any load.
  if (gpu === undefined || cpu === undefined) return hold('unmeasured');
  const next = ORDERED[Math.min(rank + 1, NAMES.length - 1)];
  const room = upgradeRatio * Math.min(budgetMs, next.frameBudget.budgetMs);
  if (gpu > room || slowCpu > room) return hold('steady');
  if (rank === highest) return hold('range');
  if (sinceChangeMs < upgradeCooldownMs) return hold('cooldown', upgradeCooldownMs - sinceChangeMs);
  return advise('upgrade', rank + 1, 'headroom');
}

/** Options for `createRenderer`. Add your own callbacks to them. */
export function tierRendererOptions(tier) {
  const { name, renderer, effects, streaming } = profileOf(tier);
  return {
    ...(name === 'ultra' && { clamp1080p: true }),
    samples: renderer.samples,
    indirectLight: effects.indirectLight,
    shadowSize: renderer.shadowSize,
    nearShadowSize: renderer.nearShadowSize,
    spotShadowSize: renderer.spotShadowSize,
    vertexLimit: streaming.vertexLimit,
    uploadBudgetMs: streaming.uploadBudgetMs,
  };
}

/** Options for `createTileStreamer`. Add `buildTile` and the renderer to them. */
export function tierStreamerOptions(tier) {
  const { radius, levels, hysteresis, memoryBudgetBytes, maxConcurrent } = profileOf(tier).streaming;
  return { radius, levels: levels.map(level => ({ ...level })), hysteresis, memoryBudgetBytes, maxConcurrent };
}

// The renderer requests a device with the default WebGPU limits.
const MAX_SIDE = 8192;

/** Size of the drawing buffer for a canvas of `width` by `height` CSS pixels. */
export function tierCanvasSize(tier, width, height, devicePixelRatio = 1) {
  const { name, renderer: { resolutionScale, dprCap, maxPixels } } = profileOf(tier);
  number(0, 1_000_000)(width, 'width');
  number(0, 1_000_000)(height, 'height');
  number(0.01, 100)(devicePixelRatio, 'devicePixelRatio');
  // Zero suspends drawing.
  if (width === 0 || height === 0) return { width: 0, height: 0, ratio: 0 };
  const ratio = Math.min(
    Math.min(devicePixelRatio, dprCap) * resolutionScale,
    Math.sqrt(maxPixels / (width * height)),
    MAX_SIDE / Math.max(width, height),
    name === 'ultra' ? Math.min(1920 / width, 1080 / height) : Infinity,
  );
  const side = length => Math.max(1, Math.floor(length * ratio + 1e-6));
  return { width: side(width), height: side(height), ratio };
}

// Keep the scale after writing back the capped size. Repeated draws must use
// the same optics, including after a resize that maps to the previous output.
export function canvasLimiter(canvas) {
  let lastWidth, lastHeight, scale;
  return () => {
    const { width, height } = canvas;
    if (!width || !height) {
      lastWidth = lastHeight = undefined;
      return 0;
    }
    if (lastWidth === width && lastHeight === height) return scale;
    const size = tierCanvasSize('ultra', width, height);
    if (size.width !== width) canvas.width = size.width;
    if (size.height !== height) canvas.height = size.height;
    lastWidth = size.width;
    lastHeight = size.height;
    scale = size.ratio;
    return scale;
  };
}

/** Convert the two pixel-space lens settings, leaving distances untouched. */
export function scaleLens(frame, ratio) {
  number(0, 8)(ratio, 'ratio');
  if (ratio === 1) return frame;
  const { camera, dynamics } = frame;
  const lens = dynamics?.effects?.depthOfField;
  const result = { ...frame };
  if (Number.isFinite(camera?.blur))
    result.camera = { ...camera, blur: Math.min(24, camera.blur * ratio) };
  if (lens && typeof lens === 'object' && !Array.isArray(lens) &&
      (lens.radius === undefined || Number.isFinite(lens.radius))) {
    const depthOfField = { ...lens, radius: Math.min(32, (lens.radius ?? 8) * ratio) };
    result.dynamics = { ...dynamics, effects: { ...dynamics.effects, depthOfField } };
  }
  return result;
}

/** What `environment.clouds` covers by default. */
const CLOUD_COVER = 0.6;

/** Effects that a tier switches off as a whole, by their names in RenderEffects. */
const SWITCHES = [
  ['softShadows', 'softShadows'], ['reflections', 'reflections'], ['mirror', 'mirror'], ['wetMirror', 'wetMirror'],
  ['depthOfField', 'depthOfField'], ['autoExposure', 'autoExposure'], ['bloom', 'bloom'],
  ['volumetrics', 'volumetrics'], ['volumetrics', 'cloudDepth'], ['giProbes', 'giProbes'],
  ['sunVeil', 'sunVeil'], ['surfaceDetail', 'surfaceDetail'],
  // Light between buildings needs maps of the city, so it goes with the detail.
  ['surfaceDetail', 'wallShelter'], ['surfaceDetail', 'wallBounce'],
];

function limitEffects(allowed, effects) {
  const result = { ...effects };
  for (const [name, field] of SWITCHES) if (!allowed[name]) delete result[field];
  for (const field of ['shadowRange', 'nearShadowRange', 'weatherShelter']) {
    if (allowed[field] === 0) delete result[field];
    else if (result[field] > allowed[field]) result[field] = allowed[field];
  }
  // The renderer steadies wires unless a frame says otherwise.
  if (!allowed.wireAa) result.wireAa = false;
  // Grass grows to its full reach by default.
  if (allowed.groundCover < 1) result.groundCover = Math.min(result.groundCover ?? 1, allowed.groundCover);
  return result;
}

function nearestLights(lights, [x, y, z], count) {
  const distance = ({ at }) => (at[0] - x) ** 2 + (at[1] - y) ** 2 + (at[2] - z) ** 2;
  const kept = lights.map((light, i) => [distance(light), i])
    .sort((a, b) => a[0] - b[0] || a[1] - b[1]).slice(0, count);
  return kept.map(([, i]) => i).sort((a, b) => a - b).map(i => lights[i]);
}

/**
 * Apply the tier's effect limits and select its V2 sampling path. An explicit
 * request for fast weather stays fast. The input is unchanged.
 */
export function limitFrame(tier, frame) {
  const { effects: allowed } = profileOf(tier);
  const result = { ...frame };
  if (!allowed.bokeh && frame.camera?.blur > 0) result.camera = { ...frame.camera, blur: 0 };
  if (frame.dynamics) {
    const { effects, environment, lights } = frame.dynamics;
    result.dynamics = { ...frame.dynamics };
    const physical = frame.dynamics.version === 2;
    if (physical) {
      for (const field of ['clouds', 'cloudDepth', 'fogGlow', 'volumetrics'])
        if (effects?.[field] !== undefined) throw new TypeError(`Legacy weather effect ${field} in dynamics V2`);
      const m = environment?.medium;
      if (!m || typeof m !== 'object' || Array.isArray(m)) throw new TypeError('Expected a V2 medium');
      if (m.quality !== undefined && !['volume', 'fast'].includes(m.quality))
        throw new TypeError('Expected fast or volume weather quality');
      const quality = allowed.volumetrics && m.quality !== 'fast' ? 'volume' : 'fast';
      result.dynamics.environment = { ...environment, medium: { ...m, quality } };
    }
    if (effects) {
      result.dynamics.effects = limitEffects(allowed, effects);
      if (physical && effects.precipitation > 1)
        result.dynamics.effects.precipitation = Math.min(effects.precipitation, allowed.volumetrics ? 2 : 1);
    }
    if (!physical && environment?.clouds && !allowed.volumetrics) {
      // The same cover as flat clouds, without the pass that marches through them.
      const { clouds, ...rest } = environment;
      result.dynamics.environment = rest;
      if (effects) result.dynamics.effects.clouds = clouds.cover ?? CLOUD_COVER;
    }
    if (lights?.length > allowed.maxLights)
      result.dynamics.lights = nearestLights(lights, frame.camera.target, allowed.maxLights);
  }
  return result;
}
