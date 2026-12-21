import init, {
  open, bake as compileScene, decision as choose, validate_frame,
} from './wasm/microlands.js';

let ready;
const canvases = new WeakSet();

// WASM would replace an unpaired surrogate with U+FFFD, aliasing another tile.
function checkTileId(id) {
  if (typeof id !== 'string' || /[\uD800-\uDFFF]/u.test(id)) {
    throw new TypeError('Expected a valid tile ID');
  }
}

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
  const pending = new Map();
  async function update(tile, replace, { signal } = {}) {
    const current = live();
    if (signal?.aborted) throw new DOMException('Tile edit cancelled', 'AbortError');
    const id = tile.id;
    checkTileId(id);
    const ticket = {};
    pending.set(id, ticket);
    try {
      const upload = await current.prepare_tile(id, JSON.stringify(tile), replace);
      const aborted = signal?.aborted;
      if (pending.get(id) !== ticket || lost || aborted) {
        upload.free();
        live();
        if (aborted) throw new DOMException('Tile edit cancelled', 'AbortError');
        throw new Error('Tile edit superseded');
      }
      current.commit_tile(upload);
    } finally {
      if (pending.get(id) === ticket) pending.delete(id);
    }
  }
  observe();
  return {
    load(scene) {
      live().load(JSON.stringify(scene));
      pending.clear();
    },
    addTile(tile, options) { return update(tile, false, options); },
    replaceTile(tile, options) { return update(tile, true, options); },
    removeTile(id) {
      checkTileId(id);
      pending.delete(id);
      return live().remove_tile(id);
    },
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
      pending.clear();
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

export async function validateFrame(frame) {
  await initialize();
  validate_frame(JSON.stringify(frame));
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
