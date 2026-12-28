import { applyLook, limitFrame, tierCanvasSize, tierRendererOptions } from './tiers.js';

export function startPage(canvas, {
  look, facts, disable, tier = look === undefined ? undefined : 'medium', limitFrames = true,
  rendererOptions, pixelRatio = Infinity, maxPixels = Infinity, size,
  continuous = true, setup, frame, onDraw, onError = error => console.error(error),
}, createRenderer) {
  const doc = canvas.ownerDocument, win = doc.defaultView;
  const controller = new AbortController(), { signal } = controller;
  let renderer, observer, cleanup, handle, last = 0;
  let ready = false, drawing = false, requested = true, resized = false;

  function cancel() {
    if (handle !== undefined) win.cancelAnimationFrame(handle);
    handle = undefined;
  }
  function dispose() {
    if (signal.aborted) return;
    controller.abort();
    cancel();
    observer?.disconnect();
    try { cleanup?.(); }
    finally { renderer?.dispose(); }
  }
  function fail(error) {
    if (signal.aborted) return;
    try { dispose(); }
    finally { onError(error); }
  }
  function schedule() {
    if (ready && !drawing && !signal.aborted && !doc.hidden && handle === undefined)
      handle = win.requestAnimationFrame(draw);
  }
  function request() {
    requested = true;
    schedule();
  }
  function resize() {
    const width = canvas.clientWidth, height = canvas.clientHeight;
    if (!width || !height) return false;
    const ratio = Math.min(win.devicePixelRatio || 1, pixelRatio, Math.sqrt(maxPixels / (width * height)));
    const buffer = size ? size({ width, height, ratio }) : tier ? tierCanvasSize(tier, width, height, ratio) :
      { width: Math.max(1, Math.round(width * ratio)), height: Math.max(1, Math.round(height * ratio)) };
    if (!Number.isInteger(buffer.width) || !Number.isInteger(buffer.height) || buffer.width < 1 || buffer.height < 1)
      throw new RangeError('Expected positive integer canvas dimensions');
    if (canvas.width !== buffer.width || canvas.height !== buffer.height) {
      canvas.width = buffer.width;
      canvas.height = buffer.height;
      resized = true;
    }
    return true;
  }
  async function draw(now) {
    handle = undefined;
    if (signal.aborted || doc.hidden) return;
    drawing = true;
    let animate = false;
    try {
      if (!resize()) { last = undefined; return; }
      const info = { renderer, now, interval: last === undefined ? 0 : now - last,
        aspect: canvas.width / canvas.height, resized, requested, request, signal };
      last = now;
      requested = false;
      const input = frame(info);
      if (input && !signal.aborted) {
        let output = input;
        if (look !== undefined) {
          const extra = typeof facts === 'function' ? facts(info, input) : facts;
          output = applyLook(look, input, { tier, disable, facts: extra ? { ...renderer.facts, ...extra } : renderer.facts });
        } else if (tier && limitFrames) output = limitFrame(tier, input);
        if (renderer.draw(output)) {
          resized = false;
          await onDraw?.(info, output);
        } else requested = true;
      }
      if (!signal.aborted) animate = typeof continuous === 'function' ? continuous() : continuous;
    } catch (error) {
      fail(error);
    } finally {
      drawing = false;
    }
    if (requested || animate) schedule();
  }

  async function start() {
    if (!win.navigator.gpu) throw new Error('WebGPU is required. Use a recent WebGPU browser on HTTPS or localhost.');
    if (typeof frame !== 'function') throw new TypeError('Expected a frame function');
    win.addEventListener('pagehide', event => { if (!event.persisted) dispose(); }, { signal });
    win.addEventListener('resize', request, { signal });
    doc.addEventListener('visibilitychange', () => {
      last = undefined;
      if (doc.hidden) cancel();
      else request();
    }, { signal });
    resize();
    const defaults = tier ? tierRendererOptions(tier) : {};
    renderer = await createRenderer(canvas, { ...defaults, ...rendererOptions, onDeviceLost: fail });
    if (signal.aborted) return renderer.dispose();
    cleanup = await setup?.({ renderer, signal, request, fail });
    if (signal.aborted) return cleanup?.();
    if (win.ResizeObserver) {
      observer = new win.ResizeObserver(request);
      observer.observe(canvas);
    }
    ready = true;
    schedule();
  }
  start().catch(fail);
  return { request, dispose, signal };
}
