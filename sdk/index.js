import init, {
  open, bake as compileScene, decision as choose, read_pack, validate_frame,
} from './wasm/map3d_engine.js';

let ready;
const canvases = new WeakSet();

// WASM would replace an unpaired surrogate with U+FFFD, aliasing another tile.
function checkTileId(id) {
  if (typeof id !== 'string' || /[\uD800-\uDFFF]/u.test(id)) {
    throw new TypeError('Expected a valid tile ID');
  }
}

// Workers can send the same Tile JSON directly to the Rust decoder. Check
// the envelope here and the ID inside the payload before staging a buffer.
function tileJSON(id, value) {
  if (value && Object.hasOwn(value, 'json') && !Object.hasOwn(value, 'meshes') &&
      !Object.hasOwn(value, 'instances')) {
    if (value.id !== id) throw new Error('Tile ID changed during serialization');
    const json = value.json;
    if (typeof json !== 'string' || /[\uD800-\uDFFF]/u.test(json)) {
      throw new TypeError('Expected tile JSON text');
    }
    return json;
  }
  const json = JSON.stringify(value);
  if (typeof json !== 'string') throw new TypeError('Expected tile data');
  return json;
}

export async function createRenderer(canvas, { onDeviceLost, samples = 1 } = {}) {
  if (samples !== 1 && samples !== 4) throw new RangeError('Expected 1 or 4 samples');
  await initialize();
  const context = canvas.getContext('webgpu');
  if (!context) throw new Error('WebGPU canvas unavailable');
  if (canvases.has(canvas) || context.getConfiguration?.()) throw new Error('GPU canvas in use');
  canvases.add(canvas);
  let renderer;
  try {
    renderer = await open(canvas, samples);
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
  async function update(labels, build, replace, { signal } = {}) {
    const current = live();
    if (signal?.aborted) throw new DOMException('Tile edit cancelled', 'AbortError');
    const ids = [...labels];
    for (const id of ids) checkTileId(id);
    function check() {
      live();
      if (signal?.aborted) throw new DOMException('Tile edit cancelled', 'AbortError');
      if (ids.some(id => pending.get(id) !== ids)) throw new Error('Tile edit superseded');
    }
    let upload = current.begin_tiles(JSON.stringify(ids), replace);
    for (const id of ids) pending.set(id, ids);
    try {
      check();
      for (const id of ids) {
        let tile = build(id);
        if (typeof tile?.then === 'function') {
          tile = await tile;
          check();
        }
        const json = tileJSON(id, tile);
        check();
        // Each WASM call takes ownership, including on failure. Only one
        // candidate is built and submitted at a time.
        const prior = upload;
        upload = undefined;
        upload = await current.prepare_tile(prior, id, json);
        check();
      }
      const ready = upload;
      upload = undefined;
      current.commit_tile(ready);
    } finally {
      upload?.free();
      for (const id of ids) if (pending.get(id) === ids) pending.delete(id);
    }
  }
  observe();
  return {
    load(scene) {
      live().load(JSON.stringify(scene));
      pending.clear();
    },
    async addTile(tile, options) { return update([tile?.id], () => tile, false, options); },
    async replaceTile(tile, options) { return update([tile?.id], () => tile, true, options); },
    replaceTiles(ids, build, options) { return update(ids, build, true, options); },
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

export async function readPack(source) {
  await initialize();
  return JSON.parse(read_pack(JSON.stringify(source)));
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
