import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import * as sdk from '../sdk/index.js';
import { canvasLimiter } from '../sdk/tiers.js';

const {
  QUALITY_TIERS, listTiers, getTier, resolveTier, pickTier, recommendTierShift,
  tierRendererOptions, tierStreamerOptions, tierCanvasSize, limitFrame,
} = sdk;
const NAMES = ['low', 'medium', 'high', 'ultra'];
const pairs = NAMES.slice(1).map((name, i) => [getTier(NAMES[i]), getTier(name)]);
const read = file => JSON.parse(readFileSync(new URL(file, import.meta.url), 'utf8'));

function frozen(value, path) {
  assert.ok(Object.isFrozen(value), `${path} is frozen`);
  for (const [key, inner] of Object.entries(value))
    if (inner && typeof inner === 'object') frozen(inner, `${path}.${key}`);
}

test('four profiles come in a fixed order with the same fields', () => {
  assert.deepEqual(Object.keys(QUALITY_TIERS), NAMES);
  assert.deepEqual(listTiers().map(tier => tier.name), NAMES);
  assert.equal(listTiers()[2], getTier('high'));
  for (const tier of listTiers()) {
    assert.deepEqual(Object.keys(tier), ['name', 'renderer', 'effects', 'streaming', 'frameBudget']);
    for (const section of Object.keys(tier).slice(1))
      assert.deepEqual(Object.keys(tier[section]), Object.keys(QUALITY_TIERS.low[section]));
    assert.ok(tier.frameBudget.hardware.length > 0);
    assert.ok(tier.frameBudget.budgetMs <= 1000 / tier.frameBudget.targetFps);
    assert.ok(tier.streaming.uploadBudgetMs < tier.frameBudget.budgetMs / 2);
  }
});

test('only the ultra output cap falls, while sampling and scene costs rise', () => {
  for (const [lower, higher] of pairs) {
    let raised = 0;
    const compare = (a, b, name) => {
      assert.ok(Number(b) >= Number(a), `${name} from ${lower.name} to ${higher.name}`);
      if (Number(b) > Number(a)) raised++;
    };
    for (const section of ['renderer', 'effects'])
      for (const key of Object.keys(lower[section])) {
        if (higher.name === 'ultra' && key === 'maxPixels') assert.equal(higher.renderer.maxPixels, 1920 * 1080);
        else if (key === 'cityLights') compare(NAMES.indexOf(lower.effects.cityLights), NAMES.indexOf(higher.effects.cityLights), key);
        else compare(lower[section][key], higher[section][key], key);
      }
    for (const key of ['radius', 'memoryBudgetBytes', 'vertexLimit', 'maxConcurrent', 'uploadBudgetMs'])
      compare(lower.streaming[key], higher.streaming[key], key);
    lower.streaming.levels.forEach((level, i) => {
      assert.equal(level.name, higher.streaming.levels[i].name);
      compare(level.maxDistance, higher.streaming.levels[i].maxDistance, level.name);
    });
    assert.ok(higher.streaming.hysteresis <= lower.streaming.hysteresis);
    assert.ok(higher.frameBudget.targetFps >= lower.frameBudget.targetFps);
    assert.ok(raised >= 8, `${raised} costs rise from ${lower.name}`);
  }
});

test('the lowest tier has no pass that draws the scene again or marches through it', () => {
  const { effects } = getTier('low');
  for (const name of ['indirectLight', 'reflections', 'mirror', 'wetMirror', 'depthOfField', 'autoExposure', 'bloom', 'volumetrics', 'giProbes', 'surfaceDetail', 'wireAa'])
    assert.equal(effects[name], false, name);
  assert.deepEqual([effects.nearShadowRange, effects.weatherShelter], [0, 0]);
  const allowed = name => NAMES.filter(tier => getTier(tier).effects[name]);
  for (const name of ['autoExposure', 'surfaceDetail']) assert.deepEqual(allowed(name), ['medium', 'high', 'ultra'], name);
  for (const name of ['wetMirror', 'depthOfField', 'volumetrics', 'sunVeil']) assert.deepEqual(allowed(name), ['high', 'ultra'], name);
  assert.deepEqual(allowed('giProbes'), ['ultra']);
});

test('profiles cannot be changed', () => {
  frozen(QUALITY_TIERS, 'QUALITY_TIERS');
  frozen(listTiers(), 'listTiers()');
  frozen(resolveTier('low', { streaming: { levels: [{ name: 'only', maxDistance: 5 }], hysteresis: 9 } }), 'resolved');
  assert.throws(() => { getTier('low').renderer.samples = 4; }, TypeError);
  assert.throws(() => { getTier('low').streaming.levels.push({}); }, TypeError);
  const options = tierStreamerOptions('low');
  options.levels[0].maxDistance = 1;
  options.levels.pop();
  assert.equal(getTier('low').streaming.levels.length, 3);
  assert.equal(getTier('low').streaming.levels[0].maxDistance, 48);
});

test('getTier names the choices for an unknown tier', () => {
  for (const name of ['best', 'LOW', '', '__proto__', 'toString', undefined, null, 2, {}])
    assert.throws(() => getTier(name), error => error instanceof RangeError && /low, medium, high, ultra/.test(error.message));
  assert.throws(() => tierRendererOptions({ ...getTier('low') }), /Unknown quality tier object/);
});

test('resolveTier merges single fields into a new profile', () => {
  const overrides = {
    renderer: { samples: 4, dprCap: undefined },
    streaming: { levels: [{ name: 'near', maxDistance: 100 }, { name: 'far', maxDistance: Infinity }] },
  };
  const copy = structuredClone(overrides);
  const tier = resolveTier('medium', overrides);
  assert.deepEqual(overrides, copy);
  assert.equal(tier.name, 'medium');
  assert.deepEqual(tier.renderer, { ...QUALITY_TIERS.medium.renderer, samples: 4 });
  assert.deepEqual(tier.effects, QUALITY_TIERS.medium.effects);
  assert.deepEqual(tier.streaming.levels, overrides.streaming.levels);
  overrides.streaming.levels[0].maxDistance = 1;
  assert.equal(tier.streaming.levels[0].maxDistance, 100);
  assert.equal(QUALITY_TIERS.medium.renderer.samples, 1);
  assert.deepEqual(resolveTier('high'), QUALITY_TIERS.high);
  assert.throws(() => resolveTier('best', {}), RangeError);
});

test('resolveTier rejects wrong types, ranges and names', () => {
  for (const [section, field, value, kind] of [
    ['renderer', 'samples', 2, RangeError], ['renderer', 'samples', '4', RangeError],
    ['renderer', 'shadowSize', 511, RangeError], ['renderer', 'shadowSize', 8193, RangeError],
    ['renderer', 'shadowSize', 1000.5, RangeError], ['renderer', 'nearShadowSize', 256, RangeError],
    ['renderer', 'spotShadowSize', 8192, RangeError], ['renderer', 'resolutionScale', 0, RangeError],
    ['renderer', 'resolutionScale', NaN, RangeError], ['renderer', 'dprCap', '2', TypeError],
    ['renderer', 'maxPixels', Infinity, RangeError], ['renderer', 'msaa', 4, TypeError],
    ['effects', 'bloom', 0.5, TypeError], ['effects', 'indirectLight', 1, TypeError],
    ['effects', 'shadowRange', 0, RangeError], ['effects', 'nearShadowRange', 0.5, RangeError],
    ['effects', 'weatherShelter', 0.5, RangeError], ['effects', 'giProbes', {}, TypeError], ['effects', 'surfaceDetail', 1, TypeError],
    ['effects', 'wetMirror', 0, TypeError], ['effects', 'wireAA', true, TypeError],
    ['effects', 'maxLights', 2049, RangeError], ['effects', 'maxLights', null, TypeError],
    ['effects', 'cityLights', 'ultra', TypeError],
    ['streaming', 'radius', 1.5, RangeError], ['streaming', 'radius', -1, RangeError],
    ['streaming', 'memoryBudgetBytes', -1, RangeError], ['streaming', 'vertexLimit', 48_000_001, RangeError],
    ['streaming', 'maxConcurrent', 0, RangeError], ['streaming', 'uploadBudgetMs', -1, RangeError],
    ['streaming', 'levels', 'near', TypeError], ['streaming', 'levels', [], TypeError],
    ['streaming', 'levels', [null], TypeError],
    ['streaming', 'levels', [{ name: 'a', maxDistance: 50 }, { name: 'a', maxDistance: 90 }], Error],
    ['streaming', 'levels', [{ name: 'a', maxDistance: 50 }, { name: 'b', maxDistance: 50 }], RangeError],
    ['frameBudget', 'targetFps', 0, RangeError], ['frameBudget', 'budgetMs', 40, RangeError],
    ['frameBudget', 'hardware', '', TypeError],
  ]) assert.throws(() => resolveTier('low', { [section]: { [field]: value } }), kind, `${section}.${field} = ${value}`);
  for (const overrides of [{ quality: {} }, { name: 'x' }, { renderer: 4 }, { renderer: [] }, [], null, 'low', new Map(), JSON.parse('{"__proto__":{}}')])
    assert.throws(() => resolveTier('low', overrides), TypeError);
  assert.equal(resolveTier('low', { effects: { nearShadowRange: 0 } }).effects.nearShadowRange, 0);
});

test('the time budget follows the frame rate', () => {
  assert.equal(resolveTier('high', { frameBudget: { targetFps: 30 } }).frameBudget.budgetMs, 28);
  assert.equal(resolveTier('high', { frameBudget: { targetFps: 120 } }).frameBudget.budgetMs, 7);
  assert.equal(resolveTier('high', { frameBudget: { budgetMs: 16.7 } }).frameBudget.budgetMs, 16.7);
  assert.throws(() => resolveTier('high', { frameBudget: { targetFps: 120, budgetMs: 14 } }), /budgetMs/);
});

test('a tile can always return to the nearest level', () => {
  for (const { streaming: { levels, hysteresis } } of listTiers()) {
    assert.equal(levels.at(-1).maxDistance, Infinity);
    levels.forEach(({ name, maxDistance }, i) => {
      if (maxDistance === Infinity) return;
      assert.equal(sdk.selectDetail(maxDistance + hysteresis, name, levels, hysteresis), name);
      assert.equal(sdk.selectDetail(maxDistance + hysteresis + 1, name, levels, hysteresis), levels[i + 1].name);
      assert.equal(sdk.selectDetail(maxDistance - hysteresis, levels[i + 1].name, levels, hysteresis), name);
    });
  }
  assert.throws(() => resolveTier('low', { streaming: { hysteresis: 49 } }), /hysteresis/);
});

const strong = { vendor: 'nvidia', maxTextureDimension2D: 32768, deviceMemory: 32, hardwareConcurrency: 24, mobile: false };

test('pickTier maps classes of devices', () => {
  for (const [expected, capabilities] of [
    ['medium', undefined], ['medium', {}],
    ['low', { webgpu: false }], ['low', { ...strong, webgpu: false }], ['low', { ...strong, software: true }],
    ['low', { ...strong, maxTextureDimension2D: 4096 }], ['low', { ...strong, deviceMemory: 2 }],
    ['low', { ...strong, hardwareConcurrency: 2 }],
    ['low', { mobile: true }], ['low', { vendor: 'apple', devicePixelRatio: 3 }],
    ['medium', { mobile: true, deviceMemory: 8, hardwareConcurrency: 8 }],
    ['medium', { tablet: true, vendor: 'apple', hardwareConcurrency: 8, devicePixelRatio: 2 }],
    ['medium', { vendor: 'intel', hardwareConcurrency: 20, deviceMemory: 32 }],
    ['medium', { vendor: 'amd', hardwareConcurrency: 16, deviceMemory: 32 }],
    ['medium', { ...strong, deviceMemory: 4 }], ['medium', { ...strong, integrated: true }],
    ['high', { vendor: 'apple', hardwareConcurrency: 8, devicePixelRatio: 2 }],
    ['high', { vendor: 'Apple', mobile: false, devicePixelRatio: 3 }],
    ['high', { vendor: 'nvidia' }], ['high', { ...strong, maxTextureDimension2D: undefined }],
    ['high', { ...strong, hardwareConcurrency: 8 }],
    ['ultra', strong], ['ultra', { ...strong, vendor: 'amd', integrated: false }],
  ]) assert.equal(pickTier(capabilities), expected, JSON.stringify(capabilities));
});

test('pickTier ignores unusable values and never falls with better hardware', () => {
  const broken = { vendor: 7, maxTextureDimension2D: NaN, devicePixelRatio: '3', deviceMemory: -1, hardwareConcurrency: 0, mobile: null };
  assert.equal(pickTier(broken), 'medium');
  assert.throws(() => pickTier('phone'), TypeError);
  assert.throws(() => pickTier(null), TypeError);
  const rank = capabilities => NAMES.indexOf(pickTier(capabilities));
  for (const vendor of ['nvidia', 'apple', 'intel', ''])
    for (const mobile of [true, false, undefined])
      for (const [key, values] of [
        ['deviceMemory', [1, 2, 4, 8, 32]], ['hardwareConcurrency', [1, 2, 4, 8, 12, 32]],
        ['maxTextureDimension2D', [2048, 8192, 16384, 32768]],
      ]) {
        const ranks = values.map(value => rank({ ...strong, vendor, mobile, [key]: value }));
        assert.deepEqual(ranks, ranks.toSorted((a, b) => a - b), `${vendor} ${mobile} ${key}`);
      }
});

const stats = (cpu, gpu, interval, samples = 240) => ({
  samples, gpu,
  ...(cpu === undefined ? {} : { cpu: { last: cpu, mean: cpu, p95: cpu * 1.2, max: cpu * 2 } }),
  ...(interval === undefined ? {} : { interval: { last: interval, mean: interval, p95: interval, max: interval } }),
});
const shift = (...input) => {
  const { action, targetTier, reason } = recommendTierShift(...input);
  return `${action} ${targetTier} ${reason}`;
};

test('recommendTierShift names the cause of late frames', () => {
  assert.equal(shift('high', stats(6, 21, 22)), 'downgrade medium gpu');
  assert.equal(shift('high', stats(21, 6, 22)), 'downgrade medium cpu');
  assert.equal(shift('high', stats(6, null, 22)), 'downgrade medium interval');
  assert.equal(shift('high', stats(undefined, undefined, 22)), 'downgrade medium interval');
  assert.equal(shift('high', stats(6, 21)), 'downgrade medium gpu');
  assert.equal(shift('high', stats(6, 6, 33.3)), 'hold high elsewhere');
  assert.equal(shift('low', stats(6, 60, 60)), 'hold low range');
  const parts = { shadow: 4, probes: 0.5, mirror: 0, scene: 12, light: 3, clouds: 0, volumetrics: 0.5, bloom: 0.5, contact: 0, focus: 0, exposure: 0, photo: 0.5 };
  const advice = recommendTierShift('high', stats(6, parts, 22));
  assert.deepEqual(advice, { action: 'downgrade', targetTier: 'medium', reason: 'gpu', load: 1.5, waitMs: 0 });
  assert.ok(Object.isFrozen(advice));
  assert.equal(shift('high', stats(6, parts, 16.7)), 'hold high steady');
});

test('recommendTierShift upgrades only with room on both processors', () => {
  assert.equal(shift('medium', stats(3, 4, 16.7)), 'upgrade high headroom');
  assert.equal(shift('medium', stats(3, 4.3, 16.7)), 'hold medium steady');
  assert.equal(shift('medium', stats(3.6, 4, 16.7)), 'hold medium steady', 'slow frames count');
  assert.equal(shift('medium', stats(3, null, 16.7)), 'hold medium unmeasured');
  assert.equal(shift('medium', stats(undefined, 3, 16.7)), 'hold medium unmeasured');
  assert.equal(shift('ultra', stats(1, 1, 16.7)), 'hold ultra range');
  assert.equal(shift('low', stats(2, 8, 33.3)), 'hold low steady');
  assert.equal(shift('low', stats(2, 4, 33.3)), 'upgrade medium headroom');
});

test('recommendTierShift holds between its limits', () => {
  const edge = 1000 / 60 * 1.1;
  assert.equal(recommendTierShift('high', stats(6, 21, edge)).action, 'hold');
  assert.equal(recommendTierShift('high', stats(6, 21, edge + 0.01)).action, 'downgrade');
  assert.equal(recommendTierShift('high', stats(6, 14 * 1.1)).action, 'hold');
  assert.equal(recommendTierShift('high', stats(6, 14 * 1.1 + 0.01)).action, 'downgrade');
  for (let gpu = 4.3; gpu <= 15; gpu += 0.1) assert.equal(recommendTierShift('high', stats(3, gpu)).action, 'hold');
  for (const [lower, higher] of pairs) {
    const { budgetMs } = higher.frameBudget;
    const after = recommendTierShift(lower.name, stats(1, budgetMs * 1.2 / 3, 1000 / lower.frameBudget.targetFps));
    assert.equal(after.action, 'hold', `${higher.name} to ${lower.name}`);
    const entered = recommendTierShift(higher.name, stats(1, budgetMs * 0.3 * 3, 1000 / 60));
    assert.equal(entered.action, 'hold', `${lower.name} to ${higher.name}`);
  }
});

test('recommendTierShift waits for samples and cooldowns', () => {
  const slow = stats(6, 21, 22), fast = stats(1, 1, 16.7);
  assert.equal(shift('high', { ...slow, samples: 119 }), 'hold high samples');
  assert.equal(shift('high', { ...slow, samples: 120 }), 'downgrade medium gpu');
  assert.equal(shift('high', { ...slow, samples: 0 }, { minSamples: 0 }), 'hold high samples');
  assert.deepEqual(recommendTierShift('high', slow, { sinceChangeMs: 4000 }),
    { action: 'hold', targetTier: 'high', reason: 'cooldown', load: 1.5, waitMs: 1000 });
  assert.equal(shift('high', slow, { sinceChangeMs: 5000 }), 'downgrade medium gpu');
  assert.equal(recommendTierShift('medium', fast, { sinceChangeMs: 29_000 }).waitMs, 1000);
  assert.equal(shift('medium', fast, { sinceChangeMs: 30_000 }), 'upgrade high headroom');
  assert.equal(shift('medium', fast, { sinceChangeMs: 10, upgradeCooldownMs: 10 }), 'upgrade high headroom');
  assert.equal(shift('high', { samples: 500 }), 'hold high unmeasured');
});

test('recommendTierShift respects the range and custom budgets', () => {
  const slow = stats(6, 21, 22), fast = stats(1, 1, 16.7);
  assert.equal(shift('medium', fast, { maxTier: 'medium' }), 'hold medium range');
  assert.equal(shift('medium', slow, { minTier: 'medium' }), 'hold medium range');
  assert.equal(shift('ultra', fast, { maxTier: 'medium', sinceChangeMs: 0 }), 'downgrade medium range');
  assert.equal(shift('low', slow, { minTier: 'high' }), 'upgrade high range');
  const calm = resolveTier('high', { frameBudget: { targetFps: 30 } });
  assert.equal(shift(calm, slow), 'hold high steady');
  const quick = resolveTier('medium', { frameBudget: { targetFps: 120 } });
  assert.equal(shift(quick, stats(2, 3, 8.3)), 'hold medium steady');
});

test('recommendTierShift is pure and rejects bad input', () => {
  const input = Object.freeze(stats(6, Object.freeze({ scene: 21 }), 22));
  const options = Object.freeze({ sinceChangeMs: 9000 });
  assert.deepEqual(recommendTierShift('high', input, options), recommendTierShift('high', input, options));
  for (const bad of [null, undefined, {}, { samples: -1 }, { samples: 1.5 }, stats(NaN), stats(-1), stats(1, Infinity), stats(1, { scene: 'x' })])
    assert.throws(() => recommendTierShift('high', bad));
  for (const bad of [
    { cooldown: 1 }, { minTier: 'best' }, { minTier: 'ultra', maxTier: 'low' }, { downgradeRatio: 0.9 },
    { upgradeRatio: 1 }, { sinceChangeMs: NaN }, { minSamples: '5' }, { sinceChangeMs: -1 },
  ]) assert.throws(() => recommendTierShift('high', stats(1, 1, 16), bad), undefined, JSON.stringify(bad));
  assert.throws(() => recommendTierShift('best', stats(1, 1, 16)), RangeError);
});

test('tierCanvasSize limits ratio, pixels and sides', () => {
  assert.deepEqual(tierCanvasSize('high', 800, 600, 3), { width: 1600, height: 1200, ratio: 2 });
  assert.deepEqual(tierCanvasSize('medium', 800, 600), { width: 800, height: 600, ratio: 1 });
  assert.deepEqual(tierCanvasSize('ultra', 1920, 1080, 2), { width: 1920, height: 1080, ratio: 1 });
  assert.deepEqual(tierCanvasSize('low', 0, 600), { width: 0, height: 0, ratio: 0 });
  for (const tier of listTiers())
    for (const [w, h] of [[390, 844], [1180, 820], [1921, 1079], [5120, 1440], [20_000, 30]]) {
      const { width, height } = tierCanvasSize(tier, w, h, 2);
      assert.ok(width * height <= tier.renderer.maxPixels && width <= 8192 && height <= 8192);
      assert.ok(Number.isInteger(width) && Number.isInteger(height) && height >= 1);
    }
  for (const bad of [[NaN, 1], [-1, 1], ['8', 1], [1, 1, 0]]) assert.throws(() => tierCanvasSize('low', ...bad));
});

const everything = () => {
  const frame = read('../fixtures/dynamic.json');
  frame.camera.blur = 4;
  frame.dynamics.effects = {
    shadowRange: 400, softShadows: 0.5, reflections: 0.6, mirror: 0, bloom: 0.2, sunVeil: 0.5,
    clouds: 0.5, cloudDepth: 0.8, saturation: 1.1, nearShadowRange: 55, wetMirror: 0, weatherShelter: 150,
    depthOfField: { radius: 6 }, autoExposure: {}, lut: 0.5, volumetrics: { density: 0.002 }, giProbes: true, surfaceDetail: true, wireAa: true,
    wallShelter: 0.9, wallBounce: 0.6,
  };
  frame.dynamics.lights = Array.from({ length: 200 }, (_, i) => ({ at: [200 - i, 0, 0], radiance: [1, 1, 1], reach: 5 }));
  frame.camera.target = [0, 0, 0];
  return frame;
};

test('city lights stay optional and tiers only lower their sampling budget', () => {
  const frame = everything();
  for (const tier of NAMES) assert.ok(!('cityLights' in limitFrame(tier, frame).dynamics.effects));
  const city = { outsideLmPerM2: 0.3, color: [1, 0.6, 0.2] };
  frame.dynamics.effects.cityLights = city;
  const limited = tier => limitFrame(tier, frame).dynamics.effects.cityLights;
  assert.deepEqual(limited('low'), { ...city, quality: 'low' });
  assert.deepEqual(limited('medium'), { ...city, quality: 'medium' });
  assert.deepEqual(limited('high'), city);
  assert.ok(!('quality' in city));
  frame.dynamics.effects.cityLights = { ...city, quality: 'low' };
  assert.equal(limited('ultra').quality, 'low');
  for (const bad of [false, null, [], { quality: 'wrong' }]) {
    frame.dynamics.effects.cityLights = bad;
    assert.throws(() => limited('medium'), TypeError);
  }
});

test('limitFrame removes costs and keeps the look', () => {
  const frame = everything(), copy = structuredClone(frame);
  const low = limitFrame('low', frame);
  assert.deepEqual(frame, copy);
  assert.equal(low.camera.blur, 0);
  assert.deepEqual(low.dynamics.effects, { shadowRange: 120, clouds: 0.5, saturation: 1.1, lut: 0.5, wireAa: false, groundCover: 0 });
  assert.deepEqual(low.dynamics.lights, frame.dynamics.lights.slice(-32), 'the closest lights in their order');
  assert.equal(low.dynamics.environment, frame.dynamics.environment);
  const medium = limitFrame('medium', frame);
  assert.deepEqual(medium.dynamics.effects, {
    shadowRange: 180, softShadows: 0.5, reflections: 0.6, bloom: 0.2, clouds: 0.5, saturation: 1.1,
    nearShadowRange: 30, weatherShelter: 60, autoExposure: {}, lut: 0.5, surfaceDetail: true, wireAa: true, groundCover: 0.7,
    wallShelter: 0.9, wallBounce: 0.6,
  });
  const { giProbes, ...rest } = frame.dynamics.effects;
  assert.deepEqual(limitFrame('high', frame).dynamics.effects, { ...rest, shadowRange: 250, nearShadowRange: 40, weatherShelter: 100 });
  assert.equal(giProbes, true);
  assert.equal(medium.camera.blur, 4);
  assert.deepEqual(limitFrame('ultra', frame), frame);
});

test('limitFrame leaves unrestricted defaults alone and caps close shadows', () => {
  const { dynamics, ...still } = everything();
  assert.deepEqual(limitFrame('high', still), still);
  const bare = { ...still, dynamics: { version: 1, signals: {} } };
  assert.deepEqual(limitFrame('ultra', bare), bare);
  assert.deepEqual(limitFrame('low', { ...bare, dynamics: { ...bare.dynamics, effects: {} } }).dynamics.effects, { wireAa: false, groundCover: 0 });
  assert.deepEqual(limitFrame('medium', { ...bare, dynamics: { ...bare.dynamics, effects: {} } }).dynamics.effects, { groundCover: 0.7 });
  assert.deepEqual(limitFrame('medium', { ...bare, dynamics: { ...bare.dynamics, effects: { groundCover: 0.2 } } }).dynamics.effects, { groundCover: 0.2 });
  const near = range => ({ ...bare, dynamics: { ...dynamics, lights: [], effects: { nearShadowRange: range } } });
  assert.deepEqual(limitFrame('low', near(50)).dynamics.effects, { wireAa: false, groundCover: 0 });
  assert.deepEqual(limitFrame('high', near(50)).dynamics.effects, { nearShadowRange: 40 });
  assert.deepEqual(limitFrame('high', near(20)).dynamics.effects, { nearShadowRange: 20 });
  const tied = { ...bare, dynamics: { ...bare.dynamics, lights: [[1, 0, 0], [0, 1, 0], [-1, 0, 0]].map(at => ({ at, radiance: [1, 1, 1], reach: 5 })) } };
  const two = resolveTier('low', { effects: { maxLights: 2 } });
  assert.deepEqual(limitFrame(two, tied).dynamics.lights, tied.dynamics.lights.slice(0, 2));
});

test('limitFrame turns clouds with a volume into flat ones', () => {
  const frame = everything();
  const environment = { ...frame.dynamics.environment, clouds: { cover: 0.9, storm: 1, flash: 0.5 } };
  const stormy = { ...frame, dynamics: { ...frame.dynamics, environment } }, copy = structuredClone(stormy);
  for (const tier of ['low', 'medium']) {
    const { dynamics } = limitFrame(tier, stormy);
    assert.deepEqual(dynamics.environment, frame.dynamics.environment);
    assert.equal(dynamics.effects.clouds, 0.9);
  }
  const usual = { ...stormy, dynamics: { ...stormy.dynamics, environment: { ...environment, clouds: {} } } };
  assert.equal(limitFrame('low', usual).dynamics.effects.clouds, 0.6);
  const { effects, ...plain } = stormy.dynamics;
  for (const tier of ['low', 'medium'])
    assert.equal(limitFrame(tier, { ...stormy, dynamics: plain }).dynamics.effects.clouds, 0.9);
  assert.equal(limitFrame('high', stormy).dynamics.environment, environment);
  assert.deepEqual(stormy, copy);
  assert.equal(effects.clouds, 0.5);
});

test('implicit wire, grass and distant shadow defaults respect low, even without dynamics', () => {
  const { dynamics, ...frame } = everything();
  frame.camera.focus = 300;
  const bare = { version: 1, signals: {} };
  for (const tier of NAMES) {
    const limited = limitFrame(tier, frame);
    const explicit = limitFrame(tier, { ...frame, dynamics: { ...bare, effects: {} } });
    const absent = limitFrame(tier, { ...frame, dynamics: bare });
    assert.deepEqual(limited.dynamics?.effects ?? {}, explicit.dynamics.effects);
    assert.deepEqual(absent.dynamics.effects ?? {}, explicit.dynamics.effects);
    assert.deepEqual(limitFrame(tier, limited), limited);
    if (tier !== 'low') assert.equal(explicit.dynamics.effects.shadowRange, undefined);
  }
  assert.deepEqual(limitFrame('low', frame).dynamics, { ...bare, effects: { shadowRange: 120, wireAa: false, groundCover: 0 } });
  assert.equal(limitFrame('low', { ...frame, dynamics: { ...dynamics, effects: { shadowRange: 31 } } }).dynamics.effects.shadowRange, 31);
  assert.ok(!frame.dynamics);
});

test('the engine accepts every limited frame', async () => {
  await import('./support/wasm.mjs');
  const frame = everything(), stormy = structuredClone(frame);
  stormy.dynamics.environment.clouds = { cover: 0.9, storm: 1 };
  for (const tier of listTiers()) for (const f of [frame, stormy]) await sdk.validateFrame(limitFrame(tier, f));
});

test('createRenderer accepts the options of every tier', async () => {
  await import('./support/wasm.mjs');
  const canvas = { getContext: () => null };
  for (const tier of listTiers()) {
    const options = tierRendererOptions(tier);
    await assert.rejects(sdk.createRenderer(canvas, options), /WebGPU canvas unavailable/);
    await assert.rejects(sdk.createRenderer(canvas, { ...options, shadowSize: 1 }), /shadowSize/);
    assert.equal(options.samples, tier.renderer.samples);
    assert.equal(options.vertexLimit, tier.streaming.vertexLimit);
  }
});

test('createTileStreamer loads the whole grid of every tier', async () => {
  for (const tier of listTiers()) {
    const details = new Set(), tiles = new Set();
    const options = tierStreamerOptions(tier);
    const streamer = sdk.createTileStreamer({
      ...options,
      buildTile: ({ id, detail }) => { details.add(detail); return { id, packed: new ArrayBuffer(1000) }; },
      renderer: {
        async addTile({ id }) { tiles.add(id); }, async replaceTile() {}, removeTile: id => tiles.delete(id),
        draw: () => true, dispose() {},
      },
    });
    streamer.update([128, 128]);
    await streamer.waitForIdle();
    assert.equal(tiles.size, (2 * options.radius + 1) ** 2);
    assert.equal(streamer.stats().memoryBudgetBytes, options.memoryBudgetBytes);
    assert.ok(details.has('near') && [...details].every(name => options.levels.some(level => level.name === name)));
    streamer.dispose();
  }
});

test('ultra caps both sides even with an overridden pixel budget', () => {
  const tier = resolveTier('ultra', { renderer: { maxPixels: 7680 * 4320 } });
  assert.equal(tierRendererOptions(tier).clamp1080p, true);
  assert.equal(tierRendererOptions('high').clamp1080p, undefined);
  for (const [w, h, x, y] of [[5120, 1440, 1920, 540], [1440, 2560, 607, 1080],
      [540, 2160, 270, 1080], [5120, 1, 1920, 1], [800, 0, 0, 0], [1, 1, 1, 1]]) {
    const { width, height, ratio } = tierCanvasSize(tier, w, h);
    assert.deepEqual([width, height], [x, y]);
    assert.ok(Number.isFinite(ratio));
  }
});

test('direct canvas resize and repeated draws preserve pixel lenses and metric focus', () => {
  const canvas = { width: 3840, height: 2160 };
  const limit = canvasLimiter(canvas);
  const frame = everything();
  for (let draw = 0; draw < 2; draw++) {
    const scaled = sdk.scaleLens(frame, limit());
    assert.deepEqual(canvas, { width: 1920, height: 1080 });
    assert.equal(scaled.camera.blur, 2);
    assert.equal(scaled.camera.focus, frame.camera.focus);
    assert.equal(scaled.dynamics.effects.depthOfField.radius, 3);
  }
  canvas.width = 0;
  assert.equal(limit(), 0);
  assert.equal(canvas.height, 1080);
  canvas.width = 7680;
  frame.dynamics.effects.depthOfField = { focus: 24 };
  assert.deepEqual(sdk.scaleLens(frame, limit()).dynamics.effects.depthOfField, { radius: 2, focus: 24 });
  assert.deepEqual(canvas, { width: 1920, height: 270 });
  Object.assign(canvas, { width: 800, height: 600 });
  assert.equal(sdk.scaleLens(frame, limit()), frame);
  assert.equal(frame.camera.blur, 4);
  assert.deepEqual(frame.dynamics.effects.depthOfField, { focus: 24 });
});
