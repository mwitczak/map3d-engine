import init, {
  open, bake as compileScene, decision as choose, read_pack, validate_frame,
} from './wasm/map3d_engine.js';

let ready;
const canvases = new WeakSet();
const FRAME_KEYS = new Set(['tick', 'seconds', 'camera', 'actors']);
const CAMERA_KEYS = new Set(['eye', 'target', 'up', 'fovY', 'near', 'far', 'focus', 'blur', 'cutaway']);
const CUTAWAY_KEYS = new Set(['center', 'radius']);
const ACTOR_KEYS = new Set(['id', 'model', 'at', 'yaw', 'scale', 'tint']);
const TILE_KEYS = new Set(['id', 'meshes', 'instances']);
const MESH_KEYS = new Set(['id', 'material', 'vertices', 'indices']);

function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  if (typeof value.toJSON !== 'undefined') return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function hasOnlyKeys(obj, allowed) {
  const keys = Object.keys(obj);
  for (let i = 0; i < keys.length; i++) {
    if (!allowed.has(keys[i])) return false;
  }
  return true;
}

function isVec3(v) {
  return Array.isArray(v) && v.length === 3
    && typeof v[0] === 'number' && Number.isFinite(v[0])
    && typeof v[1] === 'number' && Number.isFinite(v[1])
    && typeof v[2] === 'number' && Number.isFinite(v[2]);
}

function tryEncodeTile(tile, id) {
  if (!isPlainObject(tile) || !hasOnlyKeys(tile, TILE_KEYS)) return null;
  if (tile.id !== id || !Array.isArray(tile.meshes) || tile.meshes.length === 0) return null;
  if (!Array.isArray(tile.instances)) return null;
  let totalFloats = 0;
  let totalIndices = 0;
  const metaMeshes = new Array(tile.meshes.length);
  for (let i = 0; i < tile.meshes.length; i++) {
    const m = tile.meshes[i];
    if (!isPlainObject(m) || !hasOnlyKeys(m, MESH_KEYS)) return null;
    if (typeof m.id !== 'string' || typeof m.material !== 'string') return null;
    if (!Array.isArray(m.vertices) || !Array.isArray(m.indices)) return null;
    totalFloats += m.vertices.length * 3;
    totalIndices += m.indices.length;
    metaMeshes[i] = {
      id: m.id,
      material: m.material,
      vertexCount: m.vertices.length,
      indexCount: m.indices.length,
    };
  }
  const vertBuf = new Float32Array(totalFloats);
  const idxBuf = new Uint32Array(totalIndices);
  let vo = 0;
  let io = 0;
  for (let i = 0; i < tile.meshes.length; i++) {
    const m = tile.meshes[i];
    const verts = m.vertices;
    for (let j = 0; j < verts.length; j++) {
      const p = verts[j];
      if (!isVec3(p)) return null;
      vertBuf[vo++] = p[0];
      vertBuf[vo++] = p[1];
      vertBuf[vo++] = p[2];
    }
    const idxs = m.indices;
    for (let j = 0; j < idxs.length; j++) {
      const idx = idxs[j];
      if (!Number.isInteger(idx) || idx < 0 || idx > 0xffffffff) return null;
      idxBuf[io++] = idx;
    }
  }
  let metaJson;
  try {
    metaJson = JSON.stringify({ id: tile.id, meshes: metaMeshes, instances: tile.instances });
  } catch {
    return null;
  }
  return { metaJson, vertBuf, idxBuf };
}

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
  let modelMap = new Map();
  const camBuf = new Float32Array(20);
  let actorBuf = new Float32Array(11 * 64);

  function tryEncodeFrame(frame) {
    if (!isPlainObject(frame) || frame.dynamics !== undefined || !hasOnlyKeys(frame, FRAME_KEYS)) {
      return null;
    }
    if (!Number.isInteger(frame.tick) || frame.tick < 0 || frame.tick > 0xffffffff) return null;
    if (typeof frame.seconds !== 'number' || !Number.isFinite(frame.seconds) || frame.seconds < 0) return null;
    const c = frame.camera;
    if (!isPlainObject(c) || !hasOnlyKeys(c, CAMERA_KEYS)) return null;
    if (!isVec3(c.eye) || !isVec3(c.target) || !isVec3(c.up)) return null;
    for (const v of [c.fovY, c.near, c.far, c.focus, c.blur]) {
      if (typeof v !== 'number' || !Number.isFinite(v)) return null;
    }
    if (c.cutaway !== undefined) {
      if (!isPlainObject(c.cutaway) || !hasOnlyKeys(c.cutaway, CUTAWAY_KEYS)) return null;
      if (!isVec3(c.cutaway.center) || typeof c.cutaway.radius !== 'number' || !Number.isFinite(c.cutaway.radius)) {
        return null;
      }
      camBuf[15] = 1;
      camBuf[16] = c.cutaway.center[0];
      camBuf[17] = c.cutaway.center[1];
      camBuf[18] = c.cutaway.center[2];
      camBuf[19] = c.cutaway.radius;
    } else {
      camBuf[15] = 0;
      camBuf[16] = 0;
      camBuf[17] = 0;
      camBuf[18] = 0;
      camBuf[19] = 0;
    }
    const actors = frame.actors;
    if (!Array.isArray(actors)) return null;
    const needed = actors.length * 11;
    if (needed > actorBuf.length) {
      actorBuf = new Float32Array(Math.max(needed, actorBuf.length * 2));
    }
    const seen = new Set();
    for (let i = 0; i < actors.length; i++) {
      const a = actors[i];
      if (!isPlainObject(a) || !hasOnlyKeys(a, ACTOR_KEYS)) return null;
      if (typeof a.id !== 'string' || a.id.length === 0 || seen.has(a.id)) return null;
      seen.add(a.id);
      const modelIdx = modelMap.get(a.model);
      if (modelIdx === undefined) return null;
      if (!isVec3(a.at) || typeof a.yaw !== 'number' || !Number.isFinite(a.yaw)) return null;
      if (!isVec3(a.scale) || !isVec3(a.tint)) return null;
      const o = i * 11;
      actorBuf[o] = modelIdx;
      actorBuf[o + 1] = a.at[0];
      actorBuf[o + 2] = a.at[1];
      actorBuf[o + 3] = a.at[2];
      actorBuf[o + 4] = a.yaw;
      actorBuf[o + 5] = a.scale[0];
      actorBuf[o + 6] = a.scale[1];
      actorBuf[o + 7] = a.scale[2];
      actorBuf[o + 8] = a.tint[0];
      actorBuf[o + 9] = a.tint[1];
      actorBuf[o + 10] = a.tint[2];
    }
    camBuf[0] = c.eye[0];
    camBuf[1] = c.eye[1];
    camBuf[2] = c.eye[2];
    camBuf[3] = c.target[0];
    camBuf[4] = c.target[1];
    camBuf[5] = c.target[2];
    camBuf[6] = c.up[0];
    camBuf[7] = c.up[1];
    camBuf[8] = c.up[2];
    camBuf[9] = c.fovY;
    camBuf[10] = c.near;
    camBuf[11] = c.far;
    camBuf[12] = c.focus;
    camBuf[13] = c.blur;
    camBuf[14] = frame.seconds;
    return actorBuf.subarray(0, needed);
  }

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
        const raw = build(id);
        const binary = tryEncodeTile(raw, id);
        if (binary) {
          check();
          const prior = upload;
          upload = undefined;
          upload = await current.prepare_tile_binary(prior, id, binary.metaJson, binary.vertBuf, binary.idxBuf);
          check();
          continue;
        }
        const json = JSON.stringify(raw);
        if (typeof json !== 'string') throw new TypeError('Expected tile data');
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
      const names = JSON.parse(live().model_names());
      modelMap = new Map(names.map((name, i) => [name, i]));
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
        const encoded = tryEncodeFrame(frame);
        if (encoded) {
          return current.draw_binary(camBuf, encoded, config === null);
        }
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
