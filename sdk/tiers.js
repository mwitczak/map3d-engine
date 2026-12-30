import { selectDetail } from './streaming.js';

const NAMES = Object.freeze(['low', 'medium', 'high', 'ultra']);
const MIB = 1024 * 1024;
const made = new WeakSet();

const PROFILES = {
  low: {
    renderer: {
      resolutionScale: 0.85, dprCap: 1.5, maxPixels: 1280 * 720, samples: 1,
      shadowSize: 1024, nearShadowSize: 512, spotShadowSize: 512,
      atlasBudgetBytes: MIB,
    },
    effects: {
      shadowRange: 120, nearShadowRange: 0, softShadows: false, indirectLight: false,
      reflections: false, mirror: false, wetMirror: false, weatherShelter: 0,
      bokeh: false, depthOfField: false, autoExposure: false, bloom: false, sunVeil: false,
      volumetrics: false, cityLights: 'low', giProbes: false, surfaceDetail: false, wireAa: false, groundCover: 0, maxLights: 32,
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
      atlasBudgetBytes: 4 * MIB,
    },
    effects: {
      shadowRange: 180, nearShadowRange: 30, softShadows: true, indirectLight: false,
      reflections: true, mirror: false, wetMirror: false, weatherShelter: 60,
      bokeh: true, depthOfField: false, autoExposure: true, bloom: true, sunVeil: false,
      volumetrics: false, cityLights: 'medium', giProbes: false, surfaceDetail: true, wireAa: true, groundCover: 0.7, maxLights: 128,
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
      atlasBudgetBytes: 8 * MIB,
    },
    effects: {
      shadowRange: 250, nearShadowRange: 40, softShadows: true, indirectLight: true,
      reflections: true, mirror: true, wetMirror: true, weatherShelter: 100,
      bokeh: true, depthOfField: true, autoExposure: true, bloom: true, sunVeil: true,
      volumetrics: true, cityLights: 'high', giProbes: false, surfaceDetail: true, wireAa: true, groundCover: 1, maxLights: 512,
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
      atlasBudgetBytes: 16 * MIB,
    },
    effects: {
      shadowRange: 500, nearShadowRange: 60, softShadows: true, indirectLight: true,
      reflections: true, mirror: true, wetMirror: true, weatherShelter: 200,
      bokeh: true, depthOfField: true, autoExposure: true, bloom: true, sunVeil: true,
      volumetrics: true, cityLights: 'high', giProbes: true, surfaceDetail: true, wireAa: true, groundCover: 1, maxLights: 2048,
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

const cityQuality = ['low', 'medium', 'high'];
function checkCityQuality(value, at) {
  if (!cityQuality.includes(value)) throw new TypeError(`Expected low, medium or high at ${at}`);
}

const FIELDS = {
  renderer: {
    resolutionScale: number(0.25, 2), dprCap: number(0.5, 4), maxPixels: integer(65_536, 7680 * 4320),
    samples(value, at) {
      if (value !== 1 && value !== 4) throw new RangeError(`Expected ${at} to be 1 or 4`);
    },
    shadowSize: integer(512, 8192), nearShadowSize: integer(512, 8192), spotShadowSize: integer(256, 4096),
    atlasBudgetBytes: integer(0, 0xffffffff),
  },
  effects: {
    shadowRange: number(1, 10_000),
    nearShadowRange: rangeOrNone, softShadows: flag, indirectLight: flag,
    reflections: flag, mirror: flag, wetMirror: flag, weatherShelter: rangeOrNone,
    bokeh: flag, depthOfField: flag, autoExposure: flag, bloom: flag,
    cityLights: checkCityQuality,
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
  selectDetail(0, undefined, levels, hysteresis);
  if (levels.length > 1 && levels[0].maxDistance < hysteresis)
    throw new RangeError('Expected the first level to reach at least as far as hysteresis, or a tile never returns to it');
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

/** Profiles in ascending order from `low` to `ultra`. */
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

/** Returns a new frozen profile with the original tier name. */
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

/** Ignores unavailable device values. Selecting `ultra` requires all of them. */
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

/** Returns advice without changing tier. Supply the time since the last change. */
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

  // GPU passes can overlap, so their summed durations may exceed the frame span.
  const late = interval === undefined ? load > downgradeRatio : interval > 1000 / targetFps * downgradeRatio;
  if (late) {
    if (gpu !== undefined && cpu !== undefined && load <= 1) return hold('elsewhere');
    if (rank === lowest) return hold('range');
    if (sinceChangeMs < downgradeCooldownMs) return hold('cooldown', downgradeCooldownMs - sinceChangeMs);
    return advise('downgrade', rank - 1, load === null || load <= 1 ? 'interval' : gpu === busy ? 'gpu' : 'cpu');
  }
  if (gpu === undefined || cpu === undefined) return hold('unmeasured');
  const next = ORDERED[Math.min(rank + 1, NAMES.length - 1)];
  const room = upgradeRatio * Math.min(budgetMs, next.frameBudget.budgetMs);
  if (gpu > room || slowCpu > room) return hold('steady');
  if (rank === highest) return hold('range');
  if (sinceChangeMs < upgradeCooldownMs) return hold('cooldown', upgradeCooldownMs - sinceChangeMs);
  return advise('upgrade', rank + 1, 'headroom');
}

export function tierRendererOptions(tier) {
  const { name, renderer, effects, streaming } = profileOf(tier);
  return {
    ...(name === 'ultra' && { clamp1080p: true }),
    samples: renderer.samples,
    indirectLight: effects.indirectLight,
    shadowSize: renderer.shadowSize,
    nearShadowSize: renderer.nearShadowSize,
    spotShadowSize: renderer.spotShadowSize,
    atlasBudgetBytes: renderer.atlasBudgetBytes,
    vertexLimit: streaming.vertexLimit,
    uploadBudgetMs: streaming.uploadBudgetMs,
  };
}

/** Supply `buildTile` and the renderer separately. */
export function tierStreamerOptions(tier) {
  const { radius, levels, hysteresis, memoryBudgetBytes, maxConcurrent } = profileOf(tier).streaming;
  return { radius, levels: levels.map(level => ({ ...level })), hysteresis, memoryBudgetBytes, maxConcurrent };
}

// WebGPU's default maximum 2D texture dimension is 8192.
const MAX_SIDE = 8192;

/** Converts CSS dimensions to drawing buffer pixels. */
export function tierCanvasSize(tier, width, height, devicePixelRatio = 1) {
  const { name, renderer: { resolutionScale, dprCap, maxPixels } } = profileOf(tier);
  number(0, 1_000_000)(width, 'width');
  number(0, 1_000_000)(height, 'height');
  number(0.01, 100)(devicePixelRatio, 'devicePixelRatio');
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

/** Scales blur and depth-of-field radius in pixels. World distances stay unchanged. */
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

const CLOUD_COVER = 0.6;

const SWITCHES = [
  ['softShadows', 'softShadows'], ['reflections', 'reflections'], ['mirror', 'mirror'], ['wetMirror', 'wetMirror'],
  ['depthOfField', 'depthOfField'], ['autoExposure', 'autoExposure'], ['bloom', 'bloom'],
  ['volumetrics', 'volumetrics'], ['volumetrics', 'cloudDepth'], ['giProbes', 'giProbes'],
  ['sunVeil', 'sunVeil'], ['surfaceDetail', 'surfaceDetail'],
  ['surfaceDetail', 'wallShelter'], ['surfaceDetail', 'wallBounce'],
];

export const tierChanges = new WeakMap();

export function shadowRadius(focus) {
  return Math.min(350, Math.max(16, 1.3 * focus));
}

const RANGE_FIELDS = ['shadowRange', 'nearShadowRange', 'weatherShelter'];
const LEGACY_WEATHER_FIELDS = ['clouds', 'cloudDepth', 'fogGlow', 'volumetrics'];
const WEATHER_QUALITIES = ['volume', 'fast'];

function limitEffects(allowed, effects, removed, mutate = false) {
  const result = mutate ? effects : { ...effects };
  for (const [name, field] of SWITCHES) if (!allowed[name]) {
    const value = effects[field];
    if (value || ((field === 'mirror' || field === 'wetMirror') && value === 0)) removed.push(field);
    delete result[field];
  }
  const city = effects.cityLights;
  if (city !== undefined) {
    if (!city || typeof city !== 'object' || Array.isArray(city)) throw new TypeError('Expected a cityLights object');
    const quality = city.quality === undefined ? 'high' : city.quality;
    checkCityQuality(quality, 'cityLights.quality');
    if (cityQuality.indexOf(quality) > cityQuality.indexOf(allowed.cityLights))
      result.cityLights = { ...city, quality: allowed.cityLights };
  }
  for (const field of RANGE_FIELDS) {
    if (allowed[field] === 0) {
      if (result[field]) removed.push(field);
      delete result[field];
    }
    else if (result[field] > allowed[field]) result[field] = allowed[field];
  }
  if (!allowed.wireAa) {
    if (effects.wireAa) removed.push('wireAa');
    result.wireAa = false;
  }
  if (allowed.groundCover < 1) {
    if (!allowed.groundCover && effects.groundCover > 0) removed.push('groundCover');
    result.groundCover = Math.min(result.groundCover ?? 1, allowed.groundCover);
  }
  return result;
}

function nearestLights(lights, [x, y, z], count) {
  const distance = ({ at }) => (at[0] - x) ** 2 + (at[1] - y) ** 2 + (at[2] - z) ** 2;
  const kept = lights.map((light, i) => [distance(light), i])
    .sort((a, b) => a[0] - b[0] || a[1] - b[1]).slice(0, count);
  return kept.map(([, i]) => i).sort((a, b) => a - b).map(i => lights[i]);
}

function limitFrameInternal(profile, frame, ownDynamics = false) {
  const { name, effects: allowed } = profile;
  const prior = tierChanges.get(frame);
  const implicitCover = prior?.implicitCover || (allowed.groundCover < 1 && frame.dynamics?.effects?.groundCover === undefined);
  const removed = prior ? prior.removed.slice() : [];
  const result = ownDynamics ? frame : { ...frame };
  if (!allowed.bokeh && frame.camera?.blur > 0) {
    removed.push('camera.blur');
    result.camera = { ...frame.camera, blur: 0 };
  }
  const capShadow = name === 'low' && frame.dynamics?.effects?.shadowRange === undefined
    && shadowRadius(frame.camera?.focus) > allowed.shadowRange;
  const needEffects = capShadow || !allowed.wireAa || allowed.groundCover < 1;
  if (frame.dynamics || needEffects) {
    const dynamics = frame.dynamics ?? { version: 1, signals: {} };
    const { effects, environment, lights } = dynamics;
    result.dynamics = ownDynamics ? dynamics : { ...dynamics };
    const physical = dynamics.version === 2;
    if (physical) {
      for (const field of LEGACY_WEATHER_FIELDS)
        if (effects?.[field] !== undefined) throw new TypeError(`Legacy weather effect ${field} in dynamics V2`);
      const m = environment?.medium;
      if (!m || typeof m !== 'object' || Array.isArray(m)) throw new TypeError('Expected a V2 medium');
      if (m.quality !== undefined && !WEATHER_QUALITIES.includes(m.quality))
        throw new TypeError('Expected fast or volume weather quality');
      const quality = allowed.volumetrics && m.quality !== 'fast' ? 'volume' : 'fast';
      if (m.quality === 'volume' && quality === 'fast') removed.push('medium.quality');
      result.dynamics.environment = { ...environment, medium: { ...m, quality } };
    }
    const flatten = !physical && environment?.clouds && !allowed.volumetrics;
    if (effects || needEffects || flatten) {
      result.dynamics.effects = limitEffects(allowed, effects ?? {}, removed, ownDynamics && !!effects);
      if (capShadow) result.dynamics.effects.shadowRange = allowed.shadowRange;
      if (physical && effects?.precipitation > 1)
        result.dynamics.effects.precipitation = Math.min(effects.precipitation, allowed.volumetrics ? 2 : 1);
    }
    if (flatten) {
      const { clouds, ...rest } = environment;
      result.dynamics.environment = rest;
      result.dynamics.effects.clouds = clouds.cover ?? CLOUD_COVER;
      removed.push('environment.clouds');
    }
    if (lights?.length > allowed.maxLights) {
      if (!allowed.maxLights) removed.push('lights');
      result.dynamics.lights = nearestLights(lights, frame.camera.target, allowed.maxLights);
    }
  }
  if (removed.length || implicitCover) tierChanges.set(result, { name, removed, implicitCover });
  return result;
}

/** Limits effects without changing the input. An explicit fast weather request stays fast. */
export function limitFrame(tier, frame) {
  return limitFrameInternal(profileOf(tier), frame, false);
}

/** Fills missing outdoor settings before applying tier limits. */
export function applyLook(look, frame, { tier = 'medium', facts = {}, disable = [] } = {}) {
  if (look !== 'outdoor-v1') throw new RangeError('Expected the outdoor-v1 look');
  const profile = profileOf(tier), { name, effects: allowed } = profile;
  const dynamics = frame.dynamics ?? { version: 1, signals: {} };
  const effects = { ...dynamics.effects };
  function fill(key, value) {
    if (effects[key] === undefined) effects[key] = value;
  }
  fill('shadowRange', shadowRadius(frame.camera.focus));
  if (dynamics.version === 1) fill('sky', 1);
  fill('crownShading', 1);
  if (facts.lamps) fill('cityLights', {});
  if (facts.blades && allowed.groundCover) fill('groundCover', allowed.groundCover);
  if (name !== 'low') {
    const night = dynamics.environment?.night ?? facts.night ?? (facts.hour < 6 || facts.hour >= 20);
    if (allowed.bloom) fill('bloom', 0.16);
    if (allowed.softShadows && night < 0.5) fill('softShadows', 0.55);
    fill('groundContact', 1);
    if (facts.finishes) {
      fill('relief', 0.5);
      fill('groundVariation', 1);
      if (allowed.surfaceDetail) fill('surfaceDetail', true);
    }
    if (facts.tileLight && allowed.surfaceDetail) {
      fill('wallShelter', 0.6);
      fill('wallBounce', 0.4);
    }
    const water = Number.isFinite(facts.waterPlane);
    if (allowed.reflections && (water || facts.waterMaterials || facts.weatherMaterials ||
        effects.mirror !== undefined || effects.wetMirror !== undefined)) fill('reflections', 1);
    if (water && allowed.mirror && (name === 'high' || name === 'ultra') &&
        effects.reflections > 0 && effects.wetMirror === undefined) fill('mirror', facts.waterPlane);
    if (name === 'ultra' && allowed.giProbes && facts.allowHistory) fill('giProbes', true);
  }
  for (const key of disable) {
    if (key === 'wireAa') effects.wireAa = false;
    else if (key === 'groundCover' || key === 'shadeTint' || key === 'waves') effects[key] = 0;
    else delete effects[key];
    if (key === 'reflections') {
      delete effects.mirror;
      delete effects.wetMirror;
    }
  }
  return limitFrameInternal(profile, { ...frame, dynamics: { ...dynamics, effects } }, true);
}
