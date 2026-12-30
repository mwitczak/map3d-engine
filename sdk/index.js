import init, {
  open, bake as compileScene, compile_foliage, decision as choose, GeometryMeter, read_building_program, read_foliage, read_pack, read_region, unpack_foliage, validate_frame,
} from './wasm/map3d_engine.js';
import {
  tileRing, nearReach, selectDetail, estimateTileBytes, createTileStreamer as createStreamer,
} from './streaming.js';
import { createFrameLog } from './timing.js';
import { photoMode } from './capture.js';
import { startPage } from './page.js';
import { frameWarnings, sceneFacts } from './options.js';
import { canvasLimiter, scaleLens } from './tiers.js';
import { makeBuilder } from './building-builder.js';
import { openStream } from './building-stream.js';

export { tileRing, nearReach, selectDetail, estimateTileBytes };
export { buildingSite, buildingEntries } from './site.js';
export { buildingBudget, BuildingBudgetError } from './building-builder.js';
export { buildingDetail, buildingOverview, buildingRelease, buildingCutaway, pickBuilding, pickBuildingRay } from './building-view.js';
export { createFrameTimer } from './timing.js';
export { pageCapabilities } from './automatic.js';
export { savePicture } from './capture.js';
export {
  QUALITY_TIERS, listTiers, getTier, resolveTier, pickTier, recommendTierShift,
  tierRendererOptions, tierStreamerOptions, tierCanvasSize, limitFrame, applyLook, scaleLens,
} from './tiers.js';

export const OVERLAY_LIMITS = Object.freeze({ decals: 16_384, particles: 65_536 });

/** Check for optional engine features before using them. */
export const CAPABILITIES = Object.freeze(['foliageV1', 'weatherV2', 'photoMode', 'buildingsV1', 'oceanV1', 'atlasV1']);

let ready;
const canvases = new WeakSet();
const TILE = new Set(['id', 'meshes', 'instances', 'light', 'lamps']);
const LIGHT = new Set(['at', 'columns', 'rows', 'ground', 'walls', 'sky']);
const MESH = new Set(['id', 'material', 'vertices', 'indices', 'blend', 'creases', 'ageing', 'uv']);
const BLEND = new Set(['material', 'weights']);
const FRAME = new Set(['tick', 'seconds', 'camera', 'actors', 'dynamics']);
const CAMERA = new Set(['eye', 'target', 'up', 'fovY', 'near', 'far', 'focus', 'blur', 'cutaway']);
const ACTOR = new Set(['id', 'model', 'at', 'yaw', 'scale', 'tint']);

function record(obj, fields) {
  if (!obj || typeof obj !== 'object' || 'toJSON' in obj) return false;
  const proto = Object.getPrototypeOf(obj);
  if (proto !== Object.prototype && proto !== null) return false;
  for (const key of Object.getOwnPropertyNames(obj)) {
    if (!fields.has(key)) return false;
    const field = Object.getOwnPropertyDescriptor(obj, key);
    if (!field?.enumerable || !('value' in field)) return false;
  }
  return true;
}

function array(value) {
  return Array.isArray(value) && !('toJSON' in value);
}

function writePoint(data, offset, value) {
  if (!array(value) || value.length !== 3) return false;
  const x = value[0], y = value[1], z = value[2];
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return false;
  data[offset] = x;
  data[offset + 1] = y;
  data[offset + 2] = z;
  return true;
}

const textEncoder = new TextEncoder();

function extractSeaFloor(scene) {
  if (!scene || typeof scene !== 'object' || 'toJSON' in scene) return null;
  const sf = scene.seaFloor;
  if (!sf || typeof sf !== 'object' || 'toJSON' in sf) return null;
  const rawDepth = sf.depth, rawExposure = sf.exposure;
  const isSeq = v => Array.isArray(v) || v instanceof Float32Array;
  if (!isSeq(rawDepth) || rawDepth.length < 1024) return null;
  if (rawExposure !== undefined && !isSeq(rawExposure)) return null;
  const depth = rawDepth instanceof Float32Array ? rawDepth : new Float32Array(rawDepth.length);
  if (depth !== rawDepth) {
    for (let i = 0; i < rawDepth.length; i++) {
      const v = rawDepth[i];
      if (typeof v !== 'number' || !Number.isFinite(v)) return null;
      depth[i] = v;
    }
  } else {
    for (let i = 0; i < depth.length; i++) if (!Number.isFinite(depth[i])) return null;
  }
  let exposure;
  if (rawExposure !== undefined) {
    exposure = rawExposure instanceof Float32Array ? rawExposure : new Float32Array(rawExposure.length);
    if (exposure !== rawExposure) {
      for (let i = 0; i < rawExposure.length; i++) {
        const v = rawExposure[i];
        if (typeof v !== 'number' || !Number.isFinite(v)) return null;
        exposure[i] = v;
      }
    } else {
      for (let i = 0; i < exposure.length; i++) if (!Number.isFinite(exposure[i])) return null;
    }
  } else {
    exposure = new Float32Array(0);
  }
  return {
    json: JSON.stringify({ ...scene, seaFloor: { ...sf, depth: [], exposure: [] } }),
    depth,
    exposure,
  };
}

function encodePoses(frame, data) {
  if (!record(frame, FRAME) || !record(frame.camera, CAMERA) || !array(frame.actors)) return;
  const { camera: c, actors } = frame;
  const fovY = c.fovY, near = c.near, far = c.far, focus = c.focus, blur = c.blur;
  if (!Number.isFinite(fovY) || !Number.isFinite(near) || !Number.isFinite(far) ||
      !Number.isFinite(focus) || !Number.isFinite(blur)) return;
  const length = actors.length;
  const count = 14 + length * 10;
  if (data.length < count) data = new data.constructor(Math.max(count, data.length * 2));
  if (!writePoint(data, 0, c.eye) || !writePoint(data, 3, c.target) || !writePoint(data, 6, c.up)) return;
  data[9] = fovY;
  data[10] = near;
  data[11] = far;
  data[12] = focus;
  data[13] = blur;
  const names = new Array(length);
  for (let i = 0, offset = 14; i < length; i++, offset += 10) {
    const a = actors[i];
    if (!record(a, ACTOR) || typeof a.id !== 'string' || typeof a.model !== 'string' ||
        !Number.isFinite(a.yaw) || !writePoint(data, offset, a.at) ||
        !writePoint(data, offset + 4, a.scale) || !writePoint(data, offset + 7, a.tint)) return;
    names[i] = [a.id, a.model];
    data[offset + 3] = a.yaw;
  }
  const header = JSON.stringify({
    tick: frame.tick, seconds: frame.seconds, actors: names, cutaway: c.cutaway, dynamics: frame.dynamics,
  });
  return { header, data, count };
}

// Unpaired surrogates become U+FFFD in UTF-8 and can alias another tile ID.
function checkTileId(id) {
  if (typeof id !== 'string' || /[\uD800-\uDFFF]/u.test(id)) {
    throw new TypeError('Expected a valid tile ID');
  }
}

// Packed numeric fields use little-endian byte order on every host.
export function packTile(tile) {
  return encodeTile(tile, false);
}

const LIGHT_BYTES = [3, 12];

function lightCells({ columns, rows, ground, walls, sky }) {
  const cells = columns * rows;
  if (!Number.isInteger(cells) || ground.length !== cells || walls.length !== LIGHT_BYTES[0] * cells || sky.length !== LIGHT_BYTES[1] * cells)
    throw new TypeError('Expected the light of every cell');
  return cells;
}

function writeLight(bytes, view, offset, light, id) {
  const ground = light.ground;
  for (let j = 0; j < ground.length; j++) {
    const z = ground[j];
    if (z !== null && !Number.isFinite(Math.fround(z))) throw new RangeError('Invalid ground in the light of ' + id);
    view.setFloat32(offset, z ?? NaN, true);
    offset += 4;
  }
  const walls = light.walls;
  for (let j = 0; j < walls.length; j++) {
    const v = walls[j];
    if (!Number.isInteger(v) || v < 0 || v > 255) throw new RangeError('Invalid light in ' + id);
    bytes[offset++] = v;
  }
  const sky = light.sky;
  for (let j = 0; j < sky.length; j++) {
    const v = sky[j];
    if (!Number.isInteger(v) || v < 0 || v > 255) throw new RangeError('Invalid light in ' + id);
    bytes[offset++] = v;
  }
}

function packLight(light, id) {
  if (!light) return;
  const cells = lightCells(light);
  const bytes = new Uint8Array(19 * cells);
  writeLight(bytes, new DataView(bytes.buffer), 0, light, id);
  const { at, columns, rows } = light;
  return { at, columns, rows, bytes };
}

function validUv(value) {
  return Number.isFinite(value) && value >= 0 && value <= 1;
}

function invalidUv(mesh, vertex = null) {
  const { id: meshId, material, vertices, uv } = mesh;
  const pairs = Array.isArray(uv) ? uv.length : 0;
  const message = vertex === null ? `Expected one uv pair per vertex in ${meshId}, got ${pairs} for ${vertices.length} vertices`
    : `Expected a finite uv pair in [0, 1] at vertex ${vertex} in ${meshId}`;
  return Object.assign(new RangeError(message), {
    code: 'invalidUv', meshId, material, vertices: vertices.length, pairs, vertex,
  });
}

function encodeTile({ id, meshes, instances, light, lamps }, plain, packedLight, reportUv) {
  checkTileId(id);
  const cells = packedLight ? packedLight.columns * packedLight.rows : light ? lightCells(light) : 0;
  if (packedLight) light = packedLight;
  let points = 0, count = 0, weights = 0, edges = 0, pairs = 0;
  const entries = meshes.map(mesh => {
    const { id, material, vertices, indices, blend, creases, ageing = 0, uv } = mesh;
    if (!Number.isFinite(ageing) || ageing < 0 || ageing > 1) throw new RangeError('Invalid ageing in ' + id);
    points += vertices.length;
    count += indices.length;
    if (blend) {
      if (blend.weights.length !== vertices.length) throw new TypeError('Expected one weight per vertex in ' + id);
      weights += vertices.length;
    }
    if (creases) {
      if (creases.length !== vertices.length) throw new TypeError('Expected one crease per vertex in ' + id);
      edges += vertices.length;
    }
    if (uv !== undefined) {
      if (!reportUv && (!Array.isArray(uv) || uv.length !== vertices.length)) throw invalidUv(mesh);
      pairs += vertices.length;
    }
    return { id, material, vertices: vertices.length, indices: indices.length, blend: blend?.material,
      creases: creases ? true : undefined, ageing: ageing || undefined, uv: uv === undefined ? undefined : true };
  });
  const header = textEncoder.encode(JSON.stringify({
    id, meshes: entries, instances, lamps, light: light && { at: light.at, columns: light.columns, rows: light.rows },
  }));
  const length = Math.ceil(header.length / 4) * 4;
  if (length > 0xffffffff) throw new RangeError('Packed tile header too large');
  const buffer = new ArrayBuffer(8 + length + 12 * points + 4 * (count + weights) + 16 * edges + 8 * pairs + 4 * cells + Math.ceil(15 * cells / 4) * 4);
  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);
  bytes.set([0x4d, 0x33, 0x54, 0x31]);
  view.setUint32(4, length, true);
  bytes.set(header, 8);
  bytes.fill(0x20, 8 + header.length, 8 + length);
  let p = 8 + length, i = p + 12 * points, w = i + 4 * count, c = w + 4 * weights;
  let t = c + 16 * edges;
  for (const mesh of meshes) {
    const verts = mesh.vertices;
    for (let j = 0; j < verts.length; j++) {
      let point = verts[j];
      if (plain && !array(point)) {
        // JSON.stringify passes the array index as a string to toJSON.
        point = JSON.parse(JSON.stringify({ [j]: point }))[j];
        if (!Array.isArray(point)) throw new TypeError('Expected three coordinates');
      }
      if (point.length !== 3) throw new TypeError('Expected three coordinates');
      const x = point[0], y = point[1], z = point[2];
      if (typeof x !== 'number' || !Number.isFinite(Math.fround(x)) ||
          typeof y !== 'number' || !Number.isFinite(Math.fround(y)) ||
          typeof z !== 'number' || !Number.isFinite(Math.fround(z)))
        throw new RangeError('Invalid position in ' + mesh.id);
      view.setFloat32(p, x, true);
      view.setFloat32(p + 4, y, true);
      view.setFloat32(p + 8, z, true);
      p += 12;
    }
    const indices = mesh.indices;
    for (let j = 0; j < indices.length; j++) {
      const index = indices[j];
      if (!Number.isInteger(index) || index < 0 || index > 0xffffffff)
        throw new RangeError('Invalid index in ' + mesh.id);
      view.setUint32(i, index, true);
      i += 4;
    }
    const bw = mesh.blend?.weights;
    if (bw) {
      for (let j = 0; j < bw.length; j++) {
        const weight = bw[j];
        if (typeof weight !== 'number' || !(weight >= 0 && weight <= 1)) throw new RangeError('Invalid weight in ' + mesh.id);
        view.setFloat32(w, weight, true);
        w += 4;
      }
    }
    const creases = mesh.creases;
    if (creases) {
      for (let j = 0; j < creases.length; j++) {
        const crease = creases[j];
        if (crease?.length !== 4) throw new TypeError('Expected four distances in ' + mesh.id);
        const a = crease[0], b = crease[1], d = crease[2], e = crease[3];
        if (typeof a !== 'number' || Number.isNaN(a) ||
            typeof b !== 'number' || Number.isNaN(b) ||
            typeof d !== 'number' || Number.isNaN(d) ||
            typeof e !== 'number' || Number.isNaN(e)) throw new RangeError('Invalid crease in ' + mesh.id);
        view.setFloat32(c, a, true);
        view.setFloat32(c + 4, b, true);
        view.setFloat32(c + 8, d, true);
        view.setFloat32(c + 12, e, true);
        c += 16;
      }
    }
    if (mesh.uv !== undefined) {
      const end = t + 8 * mesh.vertices.length;
      const uv = mesh.uv;
      if (!Array.isArray(uv) || uv.length !== mesh.vertices.length) {
        if (!reportUv) throw invalidUv(mesh);
        reportUv(invalidUv(mesh));
      } else for (let j = 0; j < uv.length; j++) {
        let pair = uv[j];
        if (plain && !array(pair)) pair = JSON.parse(JSON.stringify({ [j]: pair }))[j];
        if (!Array.isArray(pair) || pair.length !== 2 || !validUv(pair[0]) || !validUv(pair[1])) {
          if (!reportUv) throw invalidUv(mesh, j);
          reportUv(invalidUv(mesh, j));
          break;
        }
        view.setFloat32(t, pair[0], true);
        view.setFloat32(t + 4, pair[1], true);
        t += 8;
      }
      t = end;
    }
  }
  if (packedLight) bytes.set(packedLight.bytes, t);
  else if (light) writeLight(bytes, view, t, light, id);
  return buffer;
}

function vegetated(id, value) {
  if (!value || typeof value !== 'object' || !Object.hasOwn(value, 'foliageV1')) return [value];
  const { base, foliageV1 } = value;
  if (value.id !== id || base?.id !== id) throw new Error('Expected the same ID for a tile and its plants');
  if (!(foliageV1 instanceof ArrayBuffer)) throw new TypeError('Expected the bytes of a planted tile');
  return [base, new Uint8Array(foliageV1)];
}

function tileData(id, value) {
  const binary = value && Object.hasOwn(value, 'packed');
  const text = value && Object.hasOwn(value, 'json');
  if (binary || text) {
    if ((binary && text) || ['meshes', 'instances', 'light', 'lamps'].some(name => Object.hasOwn(value, name)))
      throw new TypeError('Expected one tile representation');
    if (value.id !== id) throw new Error('Tile ID changed during serialization');
    if (binary) {
      const packed = value.packed;
      if (!(packed instanceof ArrayBuffer)) throw new TypeError('Expected packed tile bytes');
      return new Uint8Array(packed);
    }
    const json = value.json;
    if (typeof json !== 'string' || /[\uD800-\uDFFF]/u.test(json)) {
      throw new TypeError('Expected tile JSON text');
    }
    return json;
  }
  if (record(value, TILE) && value.id === id && array(value.instances) &&
      array(value.meshes) && value.meshes.length && (value.light === undefined || record(value.light, LIGHT))) {
    const meshes = value.meshes.slice();
    if (meshes.every(m => record(m, MESH) && array(m.vertices) && array(m.indices)
        && (m.blend === undefined || (record(m.blend, BLEND) && array(m.blend.weights)))
        && (m.creases === undefined || array(m.creases)) && (m.uv === undefined || array(m.uv)))) {
      return new Uint8Array(encodeTile({ id, meshes, instances: value.instances, light: value.light, lamps: value.lamps }, true));
    }
  }
  const json = JSON.stringify(value);
  if (typeof json !== 'string') throw new TypeError('Expected tile data');
  return json;
}

// Browsers can suspend animation frames in hidden tabs.
function nextFrame() {
  return new Promise(resolve => {
    const handle = globalThis.requestAnimationFrame?.(finish);
    const timer = setTimeout(finish, handle === undefined ? 0 : 50);
    function finish() {
      if (handle !== undefined) globalThis.cancelAnimationFrame?.(handle);
      clearTimeout(timer);
      resolve();
    }
  });
}

function checkPeak(peak) {
  if (!Number.isFinite(peak) || peak < 1 || peak > 8)
    throw new RangeError('Expected displayPeak from 1 to 8');
}

function checkSamples(samples) {
  if (samples !== 1 && samples !== 4) throw new RangeError('Expected 1 or 4 samples');
}

// wgpu resets tone mapping to standard when it configures the canvas, including on resize.
function enableHeadroom(context) {
  try {
    const config = context.getConfiguration();
    if (config?.format !== 'rgba16float') return false;
    if (config.toneMapping?.mode !== 'extended')
      context.configure({ ...config, colorSpace: 'srgb', toneMapping: { mode: 'extended' } });
    return context.getConfiguration()?.toneMapping?.mode === 'extended';
  } catch {
    return false;
  }
}

const PARTS = [
  'atmosphereLut', 'cloudShadow', 'skyEnvironment', 'rootMap', 'shadow', 'probes', 'mirror', 'scene', 'light',
  'weatherDepth', 'fogGrid', 'clouds', 'cloudHistory', 'weatherResolve', 'weatherOverlay', 'volumetrics',
  'sunVeil', 'bloom', 'contact', 'focus', 'exposure', 'photo',
];

function checkLutSize(size) {
  if (!Number.isInteger(size) || size < 2 || size > 64) throw new RangeError('Expected a colour table size in 2..64');
}

/** The mapping function takes and returns sRGB values from 0 to 1. */
export function createLut(size = 16, map = color => color) {
  checkLutSize(size);
  if (typeof map !== 'function') throw new TypeError('Expected a colour function');
  const data = new Float32Array(4 * size ** 3);
  let at = 0;
  for (let b = 0; b < size; b++) for (let g = 0; g < size; g++) for (let r = 0; r < size; r++) {
    const color = map([r, g, b].map(v => v / (size - 1)));
    if (!array(color) || color.length !== 3 || !color.every(Number.isFinite)) throw new TypeError('Expected three colour values');
    for (const value of color) data[at++] = Math.min(1, Math.max(0, value));
    data[at++] = 1;
  }
  return { size, data };
}

function writeLut(renderer, lut) {
  if (lut === null) return renderer.clear_table();
  if (!lut || typeof lut !== 'object') throw new TypeError('Expected a colour table or null');
  const { size, data } = lut;
  checkLutSize(size);
  const bytes = data instanceof Uint8Array || data instanceof Uint8ClampedArray;
  if (!bytes && !(data instanceof Float32Array)) throw new TypeError('Expected colour table data as Uint8Array or Float32Array');
  if (data.length !== 4 * size ** 3) throw new RangeError(`Expected ${4 * size ** 3} colour table values`);
  if (bytes) renderer.set_byte_table(size, data);
  else renderer.set_float_table(size, data);
}

const verifiedExchanges = new WeakMap();

const DEFAULT_ATLAS_BUDGET = 4 * 1024 * 1024;

function atlasBudget(bytes) {
  if (!Number.isInteger(bytes) || bytes < 0 || bytes > 0xffffffff)
    throw new RangeError('Expected atlasBudgetBytes to be a nonnegative u32');
  return bytes;
}

function atlasPages(atlas) {
  if (atlas === undefined || atlas === false) return;
  const map = atlas instanceof Map;
  if (!map && (!atlas || typeof atlas !== 'object' ||
      ![null, Object.prototype].includes(Object.getPrototypeOf(atlas))))
    throw new TypeError('Expected atlas pages keyed by lowercase SHA-256, or false');
  const pages = Object.create(null);
  for (const [hash, bytes] of map ? atlas : Object.entries(atlas)) {
    if (typeof hash !== 'string' || !/^[0-9a-f]{64}$/.test(hash))
      throw new TypeError('Expected lowercase SHA-256 keys in atlas');
    pages[hash] = bytes;
  }
  return pages;
}

export class AtlasBudgetError extends RangeError {
  constructor(issue) {
    super(issue.message);
    this.name = 'AtlasBudgetError';
    Object.assign(this, issue);
  }
}

/** Call `request()` to refresh a still or `dispose()` to stop early. */
export function runPage(canvas, options) {
  return startPage(canvas, options, createRenderer, renderer => verifiedExchanges.get(renderer).sceneRevision);
}

export async function createRenderer(canvas, {
  onDeviceLost, onWarning, samples = 1, indirectLight = false, closeView = false, displayPeak = 1,
  tileBudgetBytes = 0, atlasBudgetBytes = DEFAULT_ATLAS_BUDGET, uploadBudgetMs = 0, scheduleUpload, onUploadEnd, shadowSize = 1536,
  nearShadowSize = Math.min(shadowSize, 2048), spotShadowSize = 1024,
  vertexLimit = 6_000_000, timings = false, clamp1080p = false, drawTilePrefix = '',
} = {}) {
  const warn = frameWarnings(onWarning), facts = sceneFacts();
  if (typeof clamp1080p !== 'boolean') throw new TypeError('Expected clamp1080p to be true or false');
  checkPeak(displayPeak);
  checkSamples(samples);
  if (typeof indirectLight !== 'boolean') throw new TypeError('Expected indirectLight to be true or false');
  if (typeof closeView !== 'boolean') throw new TypeError('Expected closeView to be true or false');
  if (!Number.isInteger(shadowSize) || shadowSize < 512 || shadowSize > 8192)
    throw new RangeError('Expected shadowSize in 512..8192');
  if (!Number.isInteger(nearShadowSize) || nearShadowSize < 512 || nearShadowSize > 8192)
    throw new RangeError('Expected nearShadowSize in 512..8192');
  if (!Number.isInteger(spotShadowSize) || spotShadowSize < 256 || spotShadowSize > 4096)
    throw new RangeError('Expected spotShadowSize in 256..4096');
  if (typeof timings !== 'boolean') throw new TypeError('Expected timings to be true or false');
  if (typeof drawTilePrefix !== 'string') throw new TypeError('Expected a drawTilePrefix string');
  if (!Number.isInteger(vertexLimit) || vertexLimit < 1 || vertexLimit > 48_000_000)
    throw new RangeError('Expected vertexLimit in 1..48000000');
  if (!Number.isInteger(tileBudgetBytes) || tileBudgetBytes < 0 || tileBudgetBytes > 0xffffffff)
    throw new RangeError('Expected tileBudgetBytes to be a nonnegative u32');
  atlasBudget(atlasBudgetBytes);
  if (!Number.isFinite(uploadBudgetMs) || uploadBudgetMs < 0)
    throw new RangeError('Expected a nonnegative uploadBudgetMs');
  if (scheduleUpload !== undefined && typeof scheduleUpload !== 'function')
    throw new TypeError('Expected a scheduleUpload function');
  if (onUploadEnd !== undefined && typeof onUploadEnd !== 'function')
    throw new TypeError('Expected an onUploadEnd function');
  const sliced = uploadBudgetMs > 0 || !!scheduleUpload;
  await initialize();
  const context = canvas.getContext('webgpu');
  if (!context) throw new Error('WebGPU canvas unavailable');
  if (canvases.has(canvas) || context.getConfiguration?.()) throw new Error('GPU canvas in use');
  const display = globalThis.matchMedia?.('(dynamic-range: high)');
  let activePeak = 1;
  let activeSamples = samples;
  let supported = typeof context.getConfiguration === 'function';
  const extended = () => supported && displayPeak > 1 && !!display?.matches;
  const limitCanvas = clamp1080p ? canvasLimiter(canvas) : undefined;
  limitCanvas?.();
  canvases.add(canvas);
  let renderer;
  try {
    renderer = await open(canvas, samples, indirectLight, tileBudgetBytes, extended(), shadowSize, vertexLimit, timings,
      nearShadowSize, spotShadowSize, closeView);
    if (drawTilePrefix) renderer.draw_tile_prefix(drawTilePrefix);
  } catch (error) {
    canvases.delete(canvas);
    throw error;
  }
  let device;
  let lost;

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
  const log = timings ? createFrameLog(PARTS, { span: true }) : undefined;
  const photos = photoMode(live, canvas, PARTS, frame => warn?.(frame, facts.current, true));
  const pending = new Map();
  let loads = 0;
  function install(current, scene, atlas, manifest, assets) {
    const pages = atlasPages(atlas);
    const budget = atlas === false ? undefined : atlasBudgetBytes;
    photos.cancelCapture();
    const start = performance.now();
    try {
      if (assets) current.load_with_foliage(JSON.stringify(scene), JSON.stringify(manifest), ...assets, pages, budget);
      else {
        const sea = typeof current.load_with_sea_floor === 'function' ? extractSeaFloor(scene) : null;
        if (sea) current.load_with_sea_floor(sea.json, sea.depth, sea.exposure, pages, budget);
        else current.load(JSON.stringify(scene), pages, budget);
      }
    } catch (issue) {
      if (issue?.code === 'atlasBudget' || issue?.code === 'atlasPageLimit') throw new AtlasBudgetError(issue);
      throw issue;
    }
    exchange.atlas = atlas === false ? false : undefined;
    // Both synchronous and foliage loads arrive here only after success.
    // Individual tile edits do not restart the frame timing window.
    exchange.sceneRevision++;
    facts.load(scene);
    log?.tiles('load', scene.tiles.map(tile => tile.id), start);
    pending.clear();
  }
  let poseBuffer = closeView ? new Float64Array(14) : new Float32Array(14);
  async function update(labels, build, replace, { signal, sliceMs } = {}, add) {
    const current = live();
    if (sliceMs !== undefined && (!Number.isFinite(sliceMs) || sliceMs <= 0))
      throw new RangeError('Expected a positive tile sliceMs');
    const budget = Math.min(uploadBudgetMs, sliceMs ?? uploadBudgetMs);
    if (signal?.aborted) throw new DOMException('Tile edit cancelled', 'AbortError');
    const ids = [...labels];
    const stagedFacts = [];
    for (const id of ids) checkTileId(id);
    if (add !== undefined) {
      if (!Array.isArray(add)) throw new TypeError('Expected an array of new tile IDs');
      for (const id of add) checkTileId(id);
    }
    function check() {
      live();
      if (signal?.aborted) throw new DOMException('Tile edit cancelled', 'AbortError');
      if (ids.some(id => pending.get(id) !== ids)) throw new Error('Tile edit superseded');
    }
    let spent = 0, unreported = 0;
    let upload;
    function measure(work) {
      if (!sliced && !onUploadEnd && !log) return work();
      const start = performance.now();
      try { return work(); }
      finally {
        const ms = performance.now() - start;
        spent += ms;
        log?.upload(ms);
      }
    }
    async function pause() {
      const elapsed = spent;
      spent = 0;
      if (scheduleUpload) await scheduleUpload(elapsed, signal);
      else {
        unreported += elapsed;
        await nextFrame();
      }
    }
    try {
      upload = measure(() => current.begin_tiles(JSON.stringify(ids), replace, add && JSON.stringify([...add])));
      for (const id of ids) pending.set(id, ids);
      check();
      for (const id of ids) {
        let tile = build(id);
        if (typeof tile?.then === 'function') {
          tile = await tile;
          check();
        }
        if (scheduleUpload || (sliced && spent >= budget)) await pause();
        check();
        measure(() => {
          const [base, plants] = vegetated(id, tile);
          const data = tileData(id, base);
          check();
          if (typeof data === 'string') current.prepare_tile(upload, id, data);
          else {
            let expected;
            if (base.expectedCost !== undefined) {
              const { packedBytes, ...cost } = base.expectedCost;
              if (packedBytes !== data.byteLength) throw new Error('Worker geometry cost mismatch');
              expected = JSON.stringify(cost);
            }
            current.prepare_packed_tile(upload, id, data, expected);
          }
          if (plants) current.prepare_plants(upload, plants);
          const plain = base && typeof base === 'object' && !Object.hasOwn(base, 'packed') && !Object.hasOwn(base, 'json') && array(base.instances);
          stagedFacts.push([id, facts.inspect(plain ? base : data)]);
        });

        let baked = false;
        for (;;) {
          if (sliced && spent >= budget) {
            await pause();
            check();
          }
          if (!baked) {
            baked = measure(() => current.bake_tile(upload, sliced));
            continue;
          }
          const prior = upload;
          upload = undefined;
          upload = await measure(() => current.transfer_tile(prior, sliced));
          check();
          if (!upload.more()) break;
        }
      }
      if (scheduleUpload || (sliced && spent >= budget)) await pause();
      check();
      const ready = upload;
      upload = undefined;
      measure(() => {
        const start = performance.now();
        photos.cancelCapture();
        current.commit_tile(ready);
        facts.commit(stagedFacts);
        log?.tiles('commit', ids, start);
      });
    } finally {
      if (upload) measure(() => upload.free());
      for (const id of ids) if (pending.get(id) === ids) pending.delete(id);
      if (onUploadEnd) {
        try { onUploadEnd(unreported + spent); }
        catch (error) { globalThis.reportError?.(error); }
      }
    }
  }
  observe();
  const api = {
    ...photos,
    get facts() { return facts.current; },
    get uploading() { return pending.size !== 0; },
    get samples() { return activeSamples; },
    preparePipelines({ cityLights = false, weather = false } = {}) {
      if (typeof cityLights !== 'boolean' || typeof weather !== 'boolean')
        throw new TypeError('Expected boolean cityLights and weather options');
      live().prepare_pipelines(cityLights, weather);
    },
    setSamples(count) {
      live();
      checkSamples(count);
      photos.cancelCapture();
      samples = count;
    },
    get displayPeak() { return activePeak; },
    setDisplayPeak(peak) {
      live();
      checkPeak(peak);
      photos.cancelCapture();
      displayPeak = peak;
    },
    setLut(lut) { photos.cancelCapture(); writeLut(live(), lut); facts.setLut(lut); },
    timings() {
      const times = live().timings();
      if (times && times.length !== PARTS.length) throw new Error('Incompatible renderer timing data');
      return times ? Object.fromEntries(PARTS.map((part, i) => [part, times[i]])) : null;
    },
    frameLog() {
      const current = live();
      if (!log) return [];
      log.measured(current.measured());
      return log.records();
    },
    weatherMemory() {
      const [opticsBytes, terrainBytes, fogGridBytes, depthBytes, traceBytes, historyBytes, hdrBytes,
        uniformBytes, allocatedBytes, displacedBytes] = live().weather_memory();
      return { opticsBytes, terrainBytes, fogGridBytes, depthBytes, traceBytes, historyBytes, hdrBytes,
        uniformBytes, allocatedBytes, displacedBytes, netBytes: allocatedBytes - displacedBytes };
    },
    gpuInfo() {
      const [knownBytes, maxTextureDimension2D, maxBufferSize, maxStorageBufferBindingSize] = live().gpu_info();
      return { knownBytes, maxTextureDimension2D, maxBufferSize, maxStorageBufferBindingSize };
    },
    setWeatherTerrain(field) {
      const current = live();
      if (field === null) {
        photos.cancelCapture();
        current.set_weather_terrain(new Float32Array(), new Float32Array(), new Float32Array(), new Uint8Array());
        return;
      }
      const { centerEN, spanM, datumZ = 0, heights, moisture = new Float32Array(), valid = new Uint8Array() } = field;
      if (!Array.isArray(centerEN) || centerEN.length !== 2 ||
          ![...centerEN, spanM, datumZ].every(Number.isFinite) || !(heights instanceof Float32Array) ||
          !(moisture instanceof Float32Array) || !(valid instanceof Uint8Array))
        throw new TypeError('Expected bare-earth field with a finite transform and typed arrays');
      photos.cancelCapture();
      current.set_weather_terrain(new Float32Array([...centerEN, datumZ, spanM]), heights, moisture, valid);
    },
    tileCorners() {
      return live().tile_corners();
    },
    tileMemory() {
      if (!renderer) throw new Error('Renderer disposed');
      const [liveBytes, peakBytes, budgetRejections] = renderer.tile_memory();
      return { liveBytes, peakBytes, budgetRejections };
    },
    drawRanges() {
      return JSON.parse(live().draw_ranges());
    },
    load(scene, { atlas } = {}) {
      install(live(), scene, atlas);
      loads++;
    },
    async loadWithFoliage(scene, manifest, open, { signal, atlas } = {}) {
      live();
      if (typeof open !== 'function') throw new TypeError('Expected a function that opens assets');
      const mine = ++loads;
      const check = () => {
        if (signal?.aborted) throw new DOMException('Scene cancelled', 'AbortError');
        if (mine !== loads) throw new DOMException('Another scene came first', 'AbortError');
      };
      check();
      await readFoliage(manifest);
      const assets = await Promise.all(['A', 'B', 'C', 'D'].map(async role => {
        const bytes = await open(role, manifest.atlas.assets.find(a => a.role === role));
        if (bytes instanceof ArrayBuffer) return new Uint8Array(bytes);
        if (bytes instanceof Uint8Array) return bytes;
        throw new TypeError('Expected the bytes of asset ' + role);
      }));
      const current = live();
      check();
      install(current, scene, atlas, manifest, assets);
    },
    foliageStats() {
      const values = live().foliage_stats();
      if (!values) return null;
      const [plants, full, medium, light, far, pictures, canopies, draws, otherDraws, recordBytes, textureBytes, listBytes] = values;
      return { plants, visible: { full, medium, light, far, pictures, canopies }, draws, otherDraws, recordBytes, textureBytes, listBytes };
    },
    async addTile(tile, options) { return update([tile?.id], () => tile, false, options); },
    async replaceTile(tile, options) { return update([tile?.id], () => tile, true, options); },
    replaceTiles(ids, build, options) { return update(ids, build, true, options, options?.add); },
    removeTile(id) {
      checkTileId(id);
      pending.delete(id);
      const current = live();
      photos.cancelCapture();
      const start = performance.now();
      const removed = current.remove_tile(id);
      if (removed) facts.commit([[id, null]]);
      if (removed) log?.tiles('remove', [id], start);
      return removed;
    },
    draw(frame) {
      const current = live();
      // wgpu expects a configured canvas when it acquires the current texture.
      const config = context.getConfiguration?.();
      if (config && config.device !== device) throw new Error('GPU canvas in use');
      const began = performance.now();
      const storage = poseBuffer;
      poseBuffer = undefined;
      let packed;
      try {
        const requested = frame;
        if (limitCanvas) frame = scaleLens(frame, limitCanvas());
        packed = storage && encodePoses(frame, storage);
        const json = packed ? packed.header : JSON.stringify(frame);
        live();
        photos.cancelCapture();
        const hdr = extended();
        if (!current.sync_surface(config === null, hdr, samples)) return false;
        if (hdr && !enableHeadroom(context)) {
          supported = false;
          if (!current.sync_surface(true, false, samples)) return false;
        }
        activeSamples = samples;
        activePeak = hdr && supported ? displayPeak : 1;
        const entered = performance.now();
        let drawn;
        if (packed) {
          const poses = packed.data.subarray(0, packed.count);
          drawn = closeView ? current.draw_precise(json, poses, activePeak) : current.draw_packed(json, poses, activePeak);
        } else {
          drawn = current.draw(json, activePeak);
        }
        if (drawn) log?.frame(began, performance.now() - entered);
        if (drawn) warn?.(requested, facts.current);
        return drawn;
      } finally {
        if (storage) poseBuffer = packed?.data ?? storage;
        observe();
      }
    },
    dispose() {
      if (!renderer) return;
      photos.cancelCapture();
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
  const exchange = { replaceTiles: api.replaceTiles, atlasBudgetBytes, atlas: undefined, sceneRevision: 0 };
  verifiedExchanges.set(api, exchange);
  return api;
}

export async function packSource(text, priority = 0) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  const sha256 = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
  return { text, priority, sha256 };
}

/**
 * Installs the header first.
 * Nested tile arrays are atomic edits with the same upload budget as `replaceTiles`.
 */
export async function loadScene(renderer, {
  pack, packs, seed = 0, materials = {}, models = {}, seaFloor, atlas, tiles = [], mode = 'load', signal, onProgress,
}) {
  function check() {
    if (signal?.aborted) throw new DOMException('Scene cancelled', 'AbortError');
  }
  check();
  if (mode === 'load') {
    if (pack !== undefined && packs !== undefined) throw new TypeError('Supply either pack or packs');
    const sources = [];
    for (const value of packs ?? (pack === undefined ? [] : [pack])) {
      sources.push(typeof value.text === 'string' ? value : await packSource(JSON.stringify(value)));
      check();
    }
    const scene = { format: 1, generator: 1, seed, packs: sources, materials, models, seaFloor, tiles: [] };
    if (atlas === undefined) renderer.load(scene);
    else renderer.load(scene, { atlas });
  } else if (mode !== 'add' && mode !== 'replace') {
    throw new RangeError('Expected load, add or replace');
  }

  const total = Array.isArray(tiles) ? tiles.reduce((n, item) => n + (Array.isArray(item) ? item.length : 1), 0) : undefined;
  const packed = tile => ({ id: tile.id, packed: packTile(tile) });
  const replace = mode === 'replace';
  let completed = 0;
  function report() {
    check();
    onProgress?.({ completed, total });
    check();
  }
  report();
  for await (const item of tiles) {
    check();
    if (Array.isArray(item)) {
      if (!item.length) continue;
      const byId = new Map(item.map(tile => [tile.id, tile]));
      if (byId.size !== item.length) throw new Error('Duplicate tile ID in group');
      const ids = [...byId.keys()];
      await renderer.replaceTiles(ids, id => packed(byId.get(id)), { add: replace ? [] : ids, signal });
      completed += ids.length;
    } else {
      if (replace) await renderer.replaceTile(packed(item), { signal });
      else await renderer.addTile(packed(item), { signal });
      completed++;
    }
    report();
  }
  check();
}

export async function readPack(source) {
  await initialize();
  return JSON.parse(read_pack(JSON.stringify(source)));
}

export class BuildingProgramError extends TypeError {
  constructor(error, kind) {
    super(String(error));
    this.name = 'BuildingProgramError';
    this.kind = /^(Integrity|Rules|Resources|Evidence):/.exec(this.message)?.[1] ?? kind;
  }
}

const programs = new WeakMap();

export async function readBuildingProgram(manifest, sources) {
  await initialize();
  try {
    const handle = read_building_program(JSON.stringify(manifest), JSON.stringify(sources));
    const program = Object.freeze({
      manifest: Object.freeze({ ...manifest }),
      materials: JSON.parse(handle.materials()),
      dispose() {
        if (programs.delete(program)) handle.free();
      },
    });
    programs.set(program, handle);
    return program;
  } catch (error) {
    throw new BuildingProgramError(error, 'Rules');
  }
}

export async function compileBuildings(site, program, seed = 0, { colorLimit = 0 } = {}) {
  checkSeed(seed, colorLimit);
  const handle = programs.get(program);
  if (!handle) throw new BuildingProgramError('Expected a live building program', 'Rules');
  try {
    return JSON.parse(handle.compile_buildings(JSON.stringify(site), seed, colorLimit));
  } catch (error) {
    throw new BuildingProgramError(error, 'Evidence');
  }
}

export async function readRegion(source, name) {
  if (typeof name !== 'string' || !name || /[\uD800-\uDFFF]/u.test(name))
    throw new TypeError('Expected a valid region name');
  await initialize();
  return JSON.parse(read_region(JSON.stringify(source), name));
}

export async function bake(scene) {
  await initialize();
  return compileScene(JSON.stringify(scene));
}

/** Measures renderer geometry against a validated library without requiring a GPU. */
export async function createGeometryMeter(scene, { atlasBudgetBytes = DEFAULT_ATLAS_BUDGET, atlas } = {}) {
  atlasBudget(atlasBudgetBytes);
  await initialize();
  let meter = new GeometryMeter(JSON.stringify({ ...scene, tiles: [] }), atlas === false ? undefined : atlasBudgetBytes);
  return {
    sharedModelBytes: meter.shared_model_bytes(),
    atlasBudgetBytes: atlas === false ? 0 : atlasBudgetBytes,
    atlasPages: meter.atlas_pages(),
    atlasBytes: meter.atlas_bytes(),
    materials: JSON.parse(meter.materials()),
    validate(tiles = []) {
      if (!meter) throw new Error('Geometry meter disposed');
      const reports = JSON.parse(meter.validate_models());
      let tileIndex = 0;
      for (const tile of tiles) {
        try {
          let groups;
          const packed = tile instanceof ArrayBuffer ? tile : encodeTile(tile, false, undefined, error => {
            groups ??= new Map();
            const key = (error.vertex === null ? 'count/' : 'pair/') + error.material;
            const previous = groups.get(key);
            if (previous) { previous.count++; return; }
            const issue = { ...error, severity: 'error', tileIndex, tileId: tile.id, instanceIds: [], count: 1,
              message: `tile ${tile.id}: ${error.message}` };
            groups.set(key, issue);
            reports.push(issue);
          });
          const problems = JSON.parse(meter.validate_tile(new Uint8Array(packed)));
          for (const problem of problems) reports.push({ ...problem, tileIndex });
        } catch (error) {
          if (typeof error !== 'string' && !(error instanceof TypeError || error instanceof RangeError)) throw error;
          const tileId = typeof tile?.id === 'string' ? tile.id : undefined;
          reports.push({ code: 'invalidTile', severity: 'error', tileIndex, tileId, instanceIds: [], count: 1,
            message: `tile ${tileId ?? '#' + tileIndex}: ${error}` });
        }
        tileIndex++;
      }
      return reports;
    },
    measure(tile) {
      if (!meter) throw new Error('Geometry meter disposed');
      const packed = tile instanceof ArrayBuffer ? tile : packTile(tile);
      return { ...JSON.parse(meter.measure(new Uint8Array(packed))), packedBytes: packed.byteLength };
    },
    measureParts(tile, counts) {
      if (!meter) throw new Error('Geometry meter disposed');
      const packed = tile instanceof ArrayBuffer ? tile : packTile(tile);
      const [cost, parts] = JSON.parse(meter.measure_parts(new Uint8Array(packed), JSON.stringify(counts)));
      return { cost: { ...cost, packedBytes: packed.byteLength }, parts };
    },
    dispose() {
      meter?.free();
      meter = undefined;
    },
  };
}

/** Create once per worker. Transfer `result.packed` to the renderer thread. */
export async function createBuildingBuilder(options) {
  const { scene, Buildings } = options;
  const meter = await createGeometryMeter(scene, options);
  try { return makeBuilder({ Buildings, scene, meter, encodeTile, packLight }); }
  catch (error) { meter.dispose(); throw error; }
}

export async function createBuildingStream(renderer, options) {
  const { scene, Buildings, build } = options;
  const exchange = verifiedExchanges.get(renderer);
  const native = exchange && exchange.replaceTiles === renderer.replaceTiles;
  const base = { corners: 0, bytes: 0 };
  if (native && build) return openStream(renderer, options, undefined, undefined, base);
  const meter = await createGeometryMeter(scene, native ? exchange : options);
  try {
    if (!native) for (const tile of scene.tiles ?? []) {
      const cost = meter.measure(tile);
      base.corners += cost.logicalCorners;
      base.bytes += cost.gpuBytes;
    }
    const local = build ? undefined : makeBuilder({ Buildings, scene, meter, encodeTile, packLight });
    return openStream(renderer, options, local, build ? meter : undefined, base);
  } catch (error) {
    meter.dispose();
    throw error;
  }
}

export async function validateFrame(frame) {
  await initialize();
  validate_frame(JSON.stringify(frame));
}

function checkSeed(...numbers) {
  for (const n of numbers) {
    if (!Number.isInteger(n) || n < 0 || n > 0xffffffff) throw new RangeError("expected u32");
  }
}

export async function readFoliage(manifest) {
  await initialize();
  return JSON.parse(read_foliage(JSON.stringify(manifest)));
}

export async function compileFoliage(site, manifest, seed = 0) {
  checkSeed(seed);
  await initialize();
  const planted = compile_foliage(JSON.stringify(site), JSON.stringify(manifest), seed);
  try {
    return { bytes: planted.bytes().buffer, count: planted.count(), dropped: JSON.parse(planted.dropped()) };
  } finally {
    planted.free();
  }
}

export async function unpackFoliage(bytes) {
  if (!(bytes instanceof ArrayBuffer)) throw new TypeError('Expected the bytes of a planted tile');
  await initialize();
  return JSON.parse(unpack_foliage(new Uint8Array(bytes)));
}

export async function decision(seed, feature, domain, draw = 0) {
  checkSeed(seed, draw);
  await initialize();
  return choose(seed, feature, domain, draw);
}

export function createTileStreamer(options = {}) {
  if (options?.canvas && !options.createRenderer && !options.renderer) {
    const { canvas, rendererOptions, ...rest } = options;
    return createStreamer({
      ...rest,
      createRenderer: onDeviceLost => createRenderer(canvas, { ...rendererOptions, onDeviceLost }),
    });
  }
  return createStreamer(options);
}

// Browsers resolve the adjacent WebAssembly module. Offline callers can pass its bytes.
export async function initialize(bytes) {
  ready ??= (bytes ? init({ module_or_path: bytes }) : init()).catch(error => {
    ready = undefined;
    throw error;
  });
  await ready;
}
