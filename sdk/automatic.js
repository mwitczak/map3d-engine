import { getTier, pickTier, resolveTier, tierRendererOptions } from './tiers.js';

/** Synchronous hints for pickTier. Reading these never requests an adapter. */
export function pageCapabilities(win = globalThis) {
  const nav = win.navigator ?? {}, ua = nav.userAgent ?? '';
  const touch = nav.maxTouchPoints > 0;
  const coarse = win.matchMedia?.('(pointer: coarse)')?.matches;
  const short = Math.min(win.screen?.width || win.innerWidth || Infinity, win.screen?.height || win.innerHeight || Infinity);
  const tablet = /iPad/i.test(ua) || (touch && nav.platform === 'MacIntel' && short >= 600)
    || (/Android/i.test(ua) && !/Mobile/i.test(ua) && short >= 600);
  const mobile = !tablet && (nav.userAgentData?.mobile === true || /iPhone|iPod|Android.*Mobile/i.test(ua)
    || (touch && short < 600 && (coarse || win.devicePixelRatio >= 2.5)));
  return {
    webgpu: !!nav.gpu, mobile, tablet, devicePixelRatio: win.devicePixelRatio,
    hardwareConcurrency: nav.hardwareConcurrency, deviceMemory: nav.deviceMemory,
  };
}

// Keep fractional deadlines at 60/90/120 Hz. After a missed refresh, never
// compensate with a pair of closely spaced submissions.
export function framePacer() {
  let due, previous;
  function ready(now, fps) {
    if (!fps || due === undefined) return true;
    const period = 1000 / fps, tolerance = Math.min(2, period * 0.1);
    return now + tolerance >= due && now - previous >= period * 0.78;
  }
  return {
    ready,
    reset() { due = previous = undefined; },
    accepts(now, fps) {
      if (!fps) return true;
      if (!ready(now, fps)) return false;
      const period = 1000 / fps;
      const drift = due === undefined ? 0 : now - due;
      due = (drift > period * 0.25 ? now : now - drift) + period;
      previous = now;
      return true;
    },
  };
}

const scales = [1, 0.93, 0.86, 0.79, 0.72, 0.65];
const lastScale = scales.length - 1;
const floor = lastScale + 2;

function effectsProfile(base, step) {
  if (step === floor) return resolveTier('low', { effects: { shadowRange: 65, maxLights: 8 } });
  if (step > lastScale) return resolveTier('low', { effects: { groundCover: 0.18, wireAa: true, maxLights: 16 } });
  if (base.name === 'low') return resolveTier('low', { effects: { groundCover: 0.35, wireAa: true } });
  return base;
}

// A capped frame stream cannot prove spare GPU capacity. Probe one step
// after a long stable run, then back off if the probe immediately fails.
export function pageQuality(device, initial, maxFps) {
  let base, profile, state, fps;
  let automatic, step, elapsed, late, count, stable, warmup, probe, wait, blocked, behind;
  function reset() {
    elapsed = late = count = stable = blocked = 0;
    behind = false;
    warmup = 500;
  }
  function change(next) {
    step = next;
    profile = automatic ? effectsProfile(base, step) : base;
    state = Object.freeze({ tier: profile?.name, automatic, step, scale: scales[Math.min(step, lastScale)] });
    reset();
  }
  function setMaxFps(value) {
    if (value !== undefined && (!Number.isFinite(value) || value < 1 || value > 240))
      throw new RangeError('Expected maxFps in 1..240');
    maxFps = value;
    fps = value ?? (automatic ? (device.mobile || device.tablet ? 30 : base.frameBudget.targetFps) : undefined);
    reset();
  }
  function select(tier, recovery = false) {
    const auto = tier === 'auto';
    const choice = auto ? getTier(recovery ? 'low' : pickTier(device)) :
      typeof tier === 'string' ? getTier(tier) : tier;
    if (choice !== undefined && typeof tier !== 'string') tierRendererOptions(choice);
    automatic = auto;
    base = choice;
    setMaxFps(recovery ? Math.min(30, maxFps ?? 30) : maxFps);
    wait = 24_000;
    probe = false;
    // Pressure can already have pushed the old device below step three.
    change(recovery ? Math.min(floor, Math.max(3, step + 1)) : 0);
  }
  function sample(ms, feedback) {
    if (!automatic || (!feedback && !ms)) return;
    if (feedback?.behind) {
      behind = true;
      stable = 0;
    }
    if (warmup > 0) { warmup -= ms; return; }
    const period = 1000 / fps;
    // Clip isolated hitches. A single stall must not trigger a resize.
    elapsed += Math.min(ms, 3 * period);
    if (ms > period * 1.2) late++;
    if (feedback?.skipped) blocked++;
    count++;
    if (elapsed < 1200 || count < 10) return;
    const mean = elapsed / count;
    // Paired completions can have a healthy mean. Repeated missed submission
    // opportunities after a drain are pressure even at the target rate.
    const misses = late >= count * 0.2 && (!feedback || mean > period * 1.04);
    const saturated = blocked >= Math.max(3, count * 0.12);
    if (saturated || mean > period * 1.09 || misses) {
      if (probe) wait = Math.min(120_000, wait * 2);
      probe = false;
      stable = 0;
      if (step < floor) change(step + 1);
    } else {
      stable = !behind && !blocked && mean <= period * 1.025 && late <= count * 0.04 ? stable + elapsed : 0;
      if (stable >= 6000) probe = false;
      if (step && stable >= wait) {
        probe = true;
        change(step - 1);
      }
    }
    elapsed = late = count = blocked = 0;
    behind = false;
  }
  select(initial);
  return {
    get base() { return base; }, get profile() { return profile; },
    get state() { return state; }, get fps() { return fps; },
    get smooth() { return automatic && step < floor; },
    select, setMaxFps, reset, sample,
  };
}
