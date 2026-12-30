import { applyLook, limitFrame, scaleLens, tierCanvasSize, tierRendererOptions } from './tiers.js';
import { framePacer, pageCapabilities, pageQuality } from './automatic.js';

const webgpuHelp = 'WebGPU is required. Use HTTPS or localhost and a WebGPU browser. On iPhone and iPad use iOS 26 or later.';

export function startPage(canvas, {
  look, facts, disable, tier = look === undefined ? undefined : 'medium', limitFrames = true,
  rendererOptions, pixelRatio = Infinity, maxPixels = Infinity, size, maxFps, loading,
  recoverDevice = tier === 'auto', onRecover,
  continuous = true, setup, frame, onDraw, onError = error => console.error(error),
}, createRenderer) {
  const doc = canvas.ownerDocument, win = doc.defaultView;
  const lifetime = new AbortController();
  const pacer = framePacer();
  let active, quality, recovered = false;

  function dispose() {
    if (lifetime.signal.aborted) return;
    lifetime.abort();
    active?.dispose();
  }
  function fail(error) {
    if (lifetime.signal.aborted) return;
    try { dispose(); }
    finally { onError(error); }
  }
  function lose(error) {
    if (!recoverDevice || recovered) return fail(error);
    recovered = true;
    try {
      active.dispose();
      quality.select('auto', true);
      pacer.reset();
      onRecover?.(error);
      if (!lifetime.signal.aborted) open();
    } catch (reason) { fail(reason); }
  }

  // Each renderer owns its setup work and listeners. Late callbacks from a
  // disposed device cannot stop its replacement or publish another frame.
  function open() {
    const controller = new AbortController(), { signal } = controller;
    let renderer, observer, cleanup, handle, last, presented, nextSamples, busySince;
    let ready = false, drawing = false, requested = true, resized = false, idle = true, waited = false;

    function cancel() {
      if (handle !== undefined) win.cancelAnimationFrame(handle);
      handle = undefined;
    }
    function close() {
      if (signal.aborted) return;
      controller.abort();
      cancel();
      observer?.disconnect();
      try { cleanup?.(); }
      finally { renderer?.dispose(); }
    }
    function report(error) {
      if (!signal.aborted) fail(error);
    }
    function schedule() {
      if (ready && !drawing && !signal.aborted && !doc.hidden && handle === undefined)
        handle = win.requestAnimationFrame(draw);
    }
    function request() {
      requested = true;
      schedule();
    }
    function restart() {
      last = presented = busySince = undefined;
      pacer.reset();
      quality.reset();
    }
    function retier() {
      nextSamples = quality.base?.renderer.samples;
      restart();
      request();
    }
    function resize() {
      const width = canvas.clientWidth, height = canvas.clientHeight;
      if (!width || !height) return false;
      const ratio = Math.min(win.devicePixelRatio || 1, pixelRatio, Math.sqrt(maxPixels / (width * height)));
      const base = quality.base, { scale } = quality.state;
      const custom = !recovered && size ? size({ width, height, ratio, quality: quality.state }) : undefined;
      const buffer = custom ?? (base ? tierCanvasSize(base, width, height, ratio) :
        { width: Math.max(1, Math.round(width * ratio)), height: Math.max(1, Math.round(height * ratio)) });
      if (!Number.isInteger(buffer.width) || !Number.isInteger(buffer.height) || buffer.width < 1 || buffer.height < 1)
        throw new RangeError('Expected positive integer canvas dimensions');
      const w = Math.max(1, Math.round(buffer.width * scale)), h = Math.max(1, Math.round(buffer.height * scale));
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
        resized = true;
        presented = undefined;
        quality.reset();
      }
      return true;
    }
    async function draw(now) {
      handle = undefined;
      if (signal.aborted || doc.hidden) return;
      if (!pacer.accepts(now, quality.fps)) { schedule(); return; }
      if ((idle || waited) && now - last > Math.max(100, 2000 / (quality.fps ?? 60))) {
        last = presented = undefined;
        quality.reset();
      }
      waited = false;
      drawing = true;
      let animate = false;
      try {
        if (!resize()) { restart(); return; }
        const info = { renderer, now, interval: last === undefined ? 0 : now - last,
          drawInterval: presented === undefined ? 0 : now - presented, quality: quality.state,
          aspect: canvas.width / canvas.height, resized, requested, request, signal };
        last = now;
        requested = false;
        const input = frame(info);
        if (input && !signal.aborted) {
          let output = input;
          const profile = quality.profile;
          const samples = nextSamples ?? renderer.samples;
          if (nextSamples !== undefined && nextSamples !== renderer.samples) renderer.setSamples(nextSamples);
          nextSamples = undefined;
          if (quality.smooth && (look !== undefined || limitFrames) && samples === 1 &&
              input.dynamics?.effects?.edgeAa === undefined && !disable?.includes('edgeAa')) {
            const dynamics = input.dynamics ?? { version: 1, signals: {} };
            output = { ...input, dynamics: { ...dynamics, effects: { ...dynamics.effects, edgeAa: true } } };
          }
          if (look !== undefined) {
            const extra = typeof facts === 'function' ? facts(info, input) : facts;
            output = applyLook(look, output, { tier: profile, disable, facts: extra ? { ...renderer.facts, ...extra } : renderer.facts });
          } else if (profile && limitFrames) output = limitFrame(profile, output);
          if (info.quality.scale !== 1) output = scaleLens(output, info.quality.scale);
          // Keep the entire draw inside the animation callback, including on WebKit.
          if (renderer.draw(output) && !signal.aborted) {
            const busy = loading?.() || renderer.uploading;
            // Frequent short tile edits must not discard all the observations
            // between them. A longer scene change starts a fresh window.
            if (busy) busySince ??= now;
            if (busy || resized) info.drawInterval = 0;
            if (resized || (!busy && busySince !== undefined && now - busySince > 500)) quality.reset();
            if (!busy) busySince = undefined;
            presented = busy ? undefined : now;
            resized = false;
            const pending = onDraw?.(info, output);
            if (!signal.aborted && info.quality === quality.state) quality.sample(info.drawInterval);
            if (pending && typeof pending.then === 'function') {
              // A long capture breaks observation. An immediately resolved
              // callback must preserve the pacing deadline and elapsed time.
              waited = true;
              await pending;
            }
          } else {
            requested = true;
            presented = undefined;
          }
        } else {
          presented = undefined;
          if (!signal.aborted) quality.reset();
        }
        if (!signal.aborted) animate = typeof continuous === 'function' ? continuous() : continuous;
      } catch (error) {
        report(error);
      } finally {
        drawing = false;
      }
      idle = !animate && !requested;
      if (!idle) schedule();
    }

    async function start() {
      if (!win.navigator.gpu) throw new Error(webgpuHelp);
      if (typeof frame !== 'function') throw new TypeError('Expected a frame function');
      quality ??= pageQuality(pageCapabilities(win), tier, maxFps);
      win.addEventListener('pagehide', event => { if (!event.persisted) dispose(); }, { signal });
      win.addEventListener('resize', request, { signal });
      doc.addEventListener('visibilitychange', () => {
        restart();
        if (doc.hidden) cancel();
        else request();
      }, { signal });
      resize();
      const defaults = quality.base ? tierRendererOptions(quality.base) : {};
      const options = { ...defaults, ...rendererOptions, onDeviceLost: error => { if (!signal.aborted) lose(error); } };
      if (recovered) {
        options.samples = 1;
        options.indirectLight = false;
        for (const key of ['shadowSize', 'nearShadowSize', 'spotShadowSize'])
          options[key] = Math.min(options[key] ?? defaults[key], defaults[key]);
      }
      try { renderer = await createRenderer(canvas, options); }
      catch (error) {
        if (/WebGPU canvas unavailable|no compatible GPU adapter|no canvas format/i.test(String(error)))
          throw new Error(webgpuHelp, { cause: error });
        throw error;
      }
      if (signal.aborted) return renderer.dispose();
      cleanup = await setup?.({ renderer, signal, request, fail: report, quality: quality.state });
      if (signal.aborted) return cleanup?.();
      if (win.ResizeObserver) {
        observer = new win.ResizeObserver(request);
        observer.observe(canvas);
      }
      ready = true;
      schedule();
    }
    active = { request, dispose: close, restart, retier };
    start().catch(report);
  }
  open();
  return {
    request() { active.request(); },
    setTier(value) {
      if (lifetime.signal.aborted) return;
      quality.select(value);
      active.retier();
    },
    setMaxFps(value) {
      if (lifetime.signal.aborted) return;
      quality.setMaxFps(value);
      active.restart();
      active.request();
    },
    dispose, signal: lifetime.signal,
  };
}
