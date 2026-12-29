import { checkLimit, checkSeed } from './check.js';
import { Near } from './near.js';
import { MAX_INDICES, hash, surface } from './shape.js';

const cross = (a, b, p) => (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);
const length = (a, b) => Math.hypot(b[0] - a[0], b[1] - a[1]);
const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);
const tops = /(?:^|\/)(asphalt|sidewalk|path)$/;
const MAX_DECALS = 128;
const largest = cells => [...cells.values()].sort((a, b) => b.rank - a.rank || a.key - b.key);
const sequence = seed => () => {
  seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
  return seed / 2 ** 32;
};

function faces(meshes) {
  const result = [];
  for (const mesh of meshes) {
    const { indices, vertices } = mesh;
    for (let i = 0; i < indices.length; i += 3) {
      const a = vertices[indices[i]], b = vertices[indices[i + 1]], c = vertices[indices[i + 2]];
      if (cross(a, b, c) <= 0) continue;
      const box = [Math.min(a[0], b[0], c[0]), Math.min(a[1], b[1], c[1]),
        Math.max(a[0], b[0], c[0]), Math.max(a[1], b[1], c[1])];
      result.push({ mesh, i, a, b, c, box });
    }
  }
  return result;
}

function touches({ a, b, c }, p, radius = 0) {
  if (!radius) return cross(a, b, p) >= 0 && cross(b, c, p) >= 0 && cross(c, a, p) >= 0;
  return cross(a, b, p) >= -radius * length(a, b) && cross(b, c, p) >= -radius * length(b, c) &&
    cross(c, a, p) >= -radius * length(c, a);
}

function border(face, ground, streets, protectedFaces) {
  let best;
  const fa = face.a, fb = face.b, fc = face.c;
  for (let i = 0; i < 3; ++i) {
    const a = i === 0 ? fa : i === 1 ? fb : fc;
    const b = i === 0 ? fb : i === 1 ? fc : fa;
    const c = i === 0 ? fc : i === 1 ? fa : fb;
    const span = length(a, b), height = cross(a, b, c) / span;
    if (span < (best?.span ?? 0.9) || height < 0.16) continue;
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const ox = 0.04 * dy / span, oy = -0.04 * dx / span;
    const outside = t => {
      const at = [a[0] + dx * t + ox, a[1] + dy * t + oy];
      const land = ground.at(at, touches);
      if (land && !streets.at(at, touches)) return land.mesh.material;
    };
    const material = outside(0.5);
    if (!material || material === face.mesh.material || outside(0.08) !== material || outside(0.92) !== material) continue;
    let depth = 0.44;
    const box = [a[0] < b[0] ? a[0] : b[0], a[1] < b[1] ? a[1] : b[1], a[0] > b[0] ? a[0] : b[0], a[1] > b[1] ? a[1] : b[1]];
    const nearby = protectedFaces.around(box, depth);
    const invSpan = 1 / span;
    for (let k = 0; k < nearby.length; k++) {
      const f = nearby[k];
      const d0 = cross(a, b, f.a) * invSpan;
      const d1 = cross(a, b, f.b) * invSpan;
      const d2 = cross(a, b, f.c) * invSpan;
      const maxD = d0 > d1 ? (d0 > d2 ? d0 : d2) : (d1 > d2 ? d1 : d2);
      if (maxD > -0.02) {
        const minD = (d0 < d1 ? (d0 < d2 ? d0 : d2) : (d1 < d2 ? d1 : d2)) - 0.03;
        if (minD < depth) depth = minD;
      }
    }
    if (depth > 0.08) best = { a, b, c, span, height, depth, material };
  }
  return best;
}

function splitEdge(mesh, offset, bands, { a, b, c, span, height, depth, material }, random) {
  const t = Math.min(0.45, Math.min(depth, 0.25 + 0.19 * random()) / height);
  const u = mix(a, c, t), v = mix(b, c, t);
  const inset = Math.min(0.21, 0.14 / span);
  const points = [a, mix(a, b, inset), mix(b, a, inset), b, v, u];
  const indices = [0, 1, 5, 1, 2, 4, 1, 4, 5, 2, 3, 4];
  const rounded = [...points, c].map(p => p.map(Math.fround));
  if (cross(rounded[5], rounded[4], rounded[6]) <= 0) return false;
  for (let i = 0; i < indices.length; i += 3)
    if (cross(rounded[indices[i]], rounded[indices[i + 1]], rounded[indices[i + 2]]) <= 0) return false;
  if (!bands.has(material)) bands.set(material, {
    ...surface(mesh.id + '/verge/' + bands.size, mesh.material), blend: { material, weights: [] },
  });
  const band = bands.get(material), start = band.vertices.length;
  band.vertices.push(...points);
  band.blend.weights.push(0, 0.85 + 0.15 * random(), 0.85 + 0.15 * random(), 0, 0, 0);
  for (const i of indices) band.indices.push(start + i);
  const k = mesh.vertices.length;
  mesh.vertices.push(u, v, c);
  mesh.indices.splice(offset, 3, k, k + 1, k + 2);
  return true;
}

function drawRepair({ at, normal, radius, key }) {
  const random = sequence(key);
  const yaw = 2 * Math.PI * random(), kind = random();
  const mark = { at, normal, yaw, width: 1.15 * radius, length: 1.55 * radius };
  if (kind < 0.46) return [{ ...mark, alpha: 0.47, color: [0.095, 0.10, 0.115], softness: 0.14 }];
  if (kind < 0.78) return [{ ...mark, alpha: 0.5, color: [0.105, 0.072, 0.05], softness: 0.6, shape: 'ellipse' }];
  const [nx, ny, nz] = normal, sin = Math.sin(yaw), cos = Math.cos(yaw);
  const result = [];
  let a = 0;
  for (let i = 0; i < 4; ++i) {
    const b = (random() - 0.5) * 0.33;
    const u = (a + b) / 2, v = (i - 1.5) * 0.4;
    const x = radius * (cos * u - sin * v), y = radius * (sin * u + cos * v);
    const z = -nx * x - ny * y;
    const centre = [at[0] + x + nx * z / (1 + nz), at[1] + y + ny * z / (1 + nz), at[2] + z];
    result.push({ at: centre, normal, yaw: yaw - Math.atan2(b - a, 0.4),
      width: 0.039 + random() * 0.01, length: radius * Math.hypot(b - a, 0.4) + 0.025,
      alpha: 0.66, color: [0.05, 0.042, 0.036], softness: 0.4 });
    a = b;
  }
  return result;
}

function chooseRepairs({ a, b, c }, seed, protectedFaces, random, cells) {
  const area = cross(a, b, c);
  const ab = length(a, b), bc = length(b, c), ca = length(c, a);
  const r = area / (ab + bc + ca);
  if (r < 0.52) return;
  const centre = a.map((v, k) => (v * bc + b[k] * ca + c[k] * ab) * r / area);
  const nx = (b[1] - a[1]) * (c[2] - a[2]) - (b[2] - a[2]) * (c[1] - a[1]);
  const ny = (b[2] - a[2]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[2] - a[2]);
  const magnitude = Math.hypot(nx, ny, area);
  const normal = [nx, ny, area].map(v => v / magnitude);
  if (normal[2] < 0.9) return;
  for (let i = 0; i <= Math.min(23, area / 90); ++i) {
    const radius = Math.min(r - 0.12, 0.8 + 0.46 * random());
    let at = centre;
    if (i) {
      const sample = mix(mix(a, b, random()), c, 1 - Math.sqrt(random()));
      at = mix(centre, sample, 1 - (radius + 0.12) / r);
    }
    const [x, y] = at;
    const key = hash(`${seed}/${Math.floor(x / 18)}/${Math.floor(y / 18)}`);
    const rank = radius * (0.75 + 0.25 * random());
    if ((key >>> 8 & 3) === 0 || cells.get(key)?.rank >= rank) continue;
    if (protectedFaces.around([x, y, x, y], radius + 0.08).some(f => touches(f, at, radius + 0.08))) continue;
    cells.set(key, { key, at, normal, radius, rank });
    if (cells.size === 2 * MAX_DECALS)
      for (const old of largest(cells).slice(MAX_DECALS)) cells.delete(old.key);
  }
}

/** Apply to ground-level streets after cutting paint and resolving materials. */
export function streetWear(meshes, { seed = 0, tier = 'medium', ground = [], asphalt, paving = [], limit = MAX_INDICES } = {}) {
  checkSeed(seed, 'streetWear');
  checkLimit(limit, 'streetWear');
  if (!['low', 'medium', 'high', 'ultra'].includes(tier)) throw new RangeError('Invalid streetWear tier');
  const name = id => typeof id === 'string' && id.length;
  if (!Array.isArray(paving) || !paving.every(name) || (asphalt !== undefined && !name(asphalt)))
    throw new TypeError('Expected streetWear material names');
  const decals = [];
  const eligible = m => !m.blend && !m.creases && tops.test(m.id) && (m.material === asphalt || paving.includes(m.material));
  const eligibleMeshes = new Set(meshes.filter(eligible));
  if (tier === 'low' || !eligibleMeshes.size) return { meshes, decals };
  const streets = faces(meshes);
  const protectedFaces = new Near(streets.filter(f => !eligibleMeshes.has(f.mesh)));
  const natural = new Near(faces(ground));
  const all = ground.length && new Near(streets);
  const cells = new Map(), edits = new Map();
  let left = Math.min(768, Math.floor((limit - meshes.reduce((n, m) => n + m.indices.length, 0)) / 12));
  for (let fi = 0; fi < streets.length; fi++) {
    const face = streets[fi];
    const { mesh, a, b, c, i } = face;
    if (!eligibleMeshes.has(mesh)) continue;
    const key = hash(`${seed}/${a}/${b}/${c}`);
    if (mesh.material === asphalt && mesh.id.endsWith('asphalt')) chooseRepairs(face, seed, protectedFaces, sequence(key), cells);
    if (!ground.length || left <= 0) continue;
    const edge = border(face, natural, all, protectedFaces);
    if (!edge) continue;
    if (!edits.has(mesh)) edits.set(mesh, {
      body: { ...mesh, vertices: mesh.vertices.slice(), indices: mesh.indices.slice() }, bands: new Map(),
    });
    const { body, bands } = edits.get(mesh);
    if (splitEdge(body, i, bands, edge, sequence(key))) --left;
  }
  const output = meshes.flatMap(m => {
    const edit = edits.get(m);
    return edit ? [edit.body, ...edit.bands.values()] : [m];
  });
  for (const cell of largest(cells)) {
    const marks = drawRepair(cell);
    if (decals.length + marks.length <= MAX_DECALS) decals.push(...marks);
    if (decals.length === MAX_DECALS) break;
  }
  return { meshes: output, decals };
}

/** Thin repairs fade with distance and snow cover. */
export function streetDecals(decals, { camera, dynamics }) {
  const { eye, fovY } = camera;
  const air = dynamics?.environment;
  const bare = (1 - (air?.atmosphere?.snowCover ?? air?.medium?.snowCover ?? 0)) * (1 - 0.65 * (air?.iceCover ?? 0));
  const result = [];
  const left = 16384 - (dynamics?.decals?.length ?? 0);
  if (bare <= 0 || left <= 0) return result;
  const scale = 2 * Math.tan(0.5 * fovY);
  const distance = d => Math.hypot(d.at[0] - eye[0], d.at[1] - eye[1], d.at[2] - eye[2]);
  for (const d of decals) {
    const far = Math.min(130, 1100 * d.width / scale);
    const t = Math.min(1, 2 - 2 * distance(d) / far);
    if (t > 0) result.push({ ...d, alpha: (d.alpha ?? 1) * bare * t * t * (3 - 2 * t) });
  }
  return result.length > left ? result.sort((a, b) => distance(a) - distance(b)).slice(0, left) : result;
}
