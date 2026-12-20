import init, { open, bake as compileScene, decision as choose } from './wasm/microlands.js';

let ready;
const canvases = new WeakSet();
export async function createRenderer(canvas, { onDeviceLost } = {}) {
  await initialize();
  const context = canvas.getContext('webgpu');
  if (!context) throw new Error('WebGPU canvas unavailable');
  if (canvases.has(canvas) || context.getConfiguration?.()) throw new Error('GPU canvas in use');
  canvases.add(canvas);
  let renderer;
  try {
    renderer = await open(canvas);
  } catch (error) {
    canvases.delete(canvas);
    throw error;
  }
  let device;
  let lost;

  // Observe the actual device bound by wgpu. A zero-sized canvas binds it on resume.
  function observe() {
    if (device) return;
    device = context.getConfiguration?.()?.device;
    device?.lost.then(info => {
      if (!renderer) return;
      lost = new Error(`GPU device lost (${info.reason}): ${info.message}. Dispose and recreate the renderer.`);
      onDeviceLost?.(lost);
    });
  }
  function live() {
    if (!renderer) throw new Error('Renderer disposed');
    if (lost) throw lost;
    return renderer;
  }
  observe();
  return {
    load(scene) { live().load(JSON.stringify(scene)); },
    draw(frame) {
      const current = live();
      // The WebGPU backend unwraps getCurrentTexture, so restore an unconfigured
      // canvas before entering wgpu. Do not take a different renderer's device.
      const config = context.getConfiguration?.();
      if (config && config.device !== device) throw new Error('GPU canvas in use');
      try {
        return current.draw(JSON.stringify(frame), config === null);
      } finally {
        observe();
      }
    },
    dispose() {
      if (!renderer) return;
      const current = renderer;
      renderer = undefined;
      canvases.delete(canvas);
      try {
        if (!context.getConfiguration || (device && context.getConfiguration()?.device === device)) {
          context.unconfigure();
        }
      } finally {
        current.free();
      }
    },
  };
}

export async function packSource(text, priority = 0) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  const sha256 = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
  return { text, priority, sha256 };
}

export async function bake(scene) {
  await initialize();
  return compileScene(JSON.stringify(scene));
}

export async function decision(seed, feature, domain, draw = 0) {
  for (const n of [seed, draw]) {
    if (!Number.isInteger(n) || n < 0 || n > 0xffffffff) throw new RangeError("expected u32");
  }
  await initialize();
  return choose(seed, feature, domain, draw);
}

// Browsers resolve the sibling WASM automatically. Offline tools can supply its bytes.
export async function initialize(bytes) {
  ready ??= (bytes ? init({ module_or_path: bytes }) : init()).catch(error => {
    ready = undefined;
    throw error;
  });
  await ready;
}
