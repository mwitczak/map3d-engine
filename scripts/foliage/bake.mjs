// Turns recipes for plants into models for the near distances and pictures for afar. Any set of plants can use it:
//   node scripts/foliage/bake.mjs <package> [--check] [profile]
// The package holds recipes/{pack,sprays,forms,presets}.json and gets one JSON file and four assets per profile.
// The same recipes give the same bytes on every machine. With --check it only compares the hashes.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { cards, detail, grow, limbs, wall } from './graph.mjs';
import { add, angle, cos, hash, long, sin, sub } from './math.mjs';
import { byte, directions, draw, openness } from './raster.mjs';
import { spray } from './sprays.mjs';

export const sha = data => createHash('sha256').update(data).digest('hex');
/** What a renderer with one sample and one with four can afford. */
export const PROFILES = {
  medium: { n: 3, pitch: 96, columns: 5, rows: 5, mask: 128, corners: [960, 384, 144, 48],
    levels: [{ groups: 64, pairs: 16, wall: 26, sides: [10, 5, 3], limbs: [4, 13] }, { groups: 38, pairs: 2, wall: 14, caps: 1, sides: [7, 4, 3], limbs: [4, 5] }, { groups: 15, pairs: 1, wall: 9, caps: 2, sides: [6, 4, 4], limbs: [0, 0] }, { groups: 4, pairs: 1, wall: 5, sides: [4, 4, 4], limbs: [0, 0] }] },
  high: { n: 4, pitch: 128, columns: 7, rows: 6, mask: 256, corners: [1440, 576, 192, 72],
    levels: [{ groups: 96, pairs: 24, wall: 40, sides: [12, 6, 3], limbs: [4, 24] }, { groups: 56, pairs: 4, wall: 20, caps: 1, sides: [8, 5, 3], limbs: [4, 9] }, { groups: 18, pairs: 2, wall: 12, caps: 2, sides: [8, 4, 4], limbs: [0, 0] }, { groups: 6, pairs: 1, wall: 6, sides: [4, 4, 4], limbs: [0, 0] }] },
};
const GUTTER = 8, SPRAYS = 12, ROLES = ['A', 'B', 'C', 'D'];
const round = v => Math.round(v * 10000) / 10000 || 0;

/** A part between two places. Its own X axis falls with its tilt, its Y axis stays level. */
function placed(shape, material, at, yaw, tilt, size, more = {}) {
  const [c, s] = [cos(yaw / 6.283185307179586), sin(yaw / 6.283185307179586)];
  return { shape, material, center: [at[0] * c + at[1] * s, at[1] * c - at[0] * s, at[2]].map(round), size: size.map(round), yaw: round(yaw), tilt: round(tilt), repeat: 1, taper: 1, ...more };
}
function stem(w, material, sides, flare) {
  const d = sub(w.b, w.a), flat = Math.sqrt(d[0] * d[0] + d[1] * d[1]), wide = 2 * w.ra;
  const more = { taper: round(w.rb / w.ra), sides, ...(flare ? { flare } : {}) };
  return placed('stem', material, w.a.map((v, i) => (v + w.b[i]) / 2), flat ? angle(d[1], d[0]) : 0, flat ? angle(flat, d[2]) : 0, [wide, wide, long(d)], more);
}
function card(c, material) {
  // Y is (-sin yaw, cos yaw, 0) and X is (cos tilt cos yaw, cos tilt sin yaw, -sin tilt).
  return placed('card', material, c.at, angle(-c.y[0], c.y[1]), angle(-c.x[2], c.x[0] * c.y[1] - c.x[1] * c.y[0]), [...c.size, 1]);
}
const corners = parts => parts.reduce((n, p) => n + (p.shape === 'card' ? 6 : p.sides * 6 * (p.flare ? 2 : 1)), 0);

/** Share of all pictures that leaves cover, from the side and from above. */
function cover(list, scene, masks, side) {
  const views = [[1, 0, 0], [0, 1, 0], [0.7071067811865476, 0.7071067811865476, 0], [0, 0, 1]];
  let sum = 0;
  for (const dir of views) {
    const out = draw({ ...scene, list, wood: [] }, dir, 48, masks, side, 2);
    for (let i = 0; i < out.length; i += 9) sum += out[i];
  }
  return sum / views.length;
}

function form(recipe, profile, masks) {
  const plant = grow(recipe), { sprays: [first, count], leaves } = recipe, side = profile.mask;
  const paint = list => list.map((c, i) => ({ ...c, mask: first + Math.floor(hash(i, 3, recipe.seed) * count), tone: hash(i, 4, recipe.seed) }));
  const full = paint(detail(plant, recipe.dense, recipe.hang));
  // The box around everything, upright and round.
  const ends = full.flatMap(c => [add(c.at, c.x, c.size[0] * 0.45), add(c.at, c.x, -c.size[0] * 0.45), add(c.at, c.y, c.size[1] * 0.45), add(c.at, c.y, -c.size[1] * 0.45)]);
  const radius = Math.max(...ends.map(p => Math.sqrt(p[0] * p[0] + p[1] * p[1]))), top = Math.max(...ends.map(p => p[2])), low = Math.max(0, Math.min(...ends.map(p => p[2])));
  const middle = [0, 0, (low + top) / 2], outward = [radius, radius, (top - low) / 2], box = [radius * 1.02, top * 0.505];
  const scene = { box, middle, outward, open: () => 1 };
  const goal = cover(full, scene, masks, side);
  const wanted = recipe.layer === undefined ? 4 : 3;
  const models = profile.levels.slice(0, wanted).map((level, i) => {
    // Larger cards cover more than many small ones. Find the size with which each distance shows as much leaf as the pictures.
    let [a, b] = [0.4, plant.shell ? 3.2 : 1.9], list;
    for (let k = 0; k < 9; k++) {
      const s = (a + b) / 2;
      list = paint(plant.shell ? wall(plant, level.wall, recipe.tips.size, s) : cards(plant, level, s, recipe.hang));
      if (cover(list, scene, masks, side) > goal) b = s; else a = s;
    }
    const { thick, thin } = limbs(plant, level.limbs), bark = recipe.wood.material;
    // Afar only the lower part of a trunk shows, and one piece is enough for it.
    const trunk = i < 2 || !plant.trunk.length ? plant.trunk : [{ a: plant.trunk[0].a, b: plant.trunk[1].b, ra: plant.trunk[0].ra, rb: plant.trunk[1].rb }];
    const parts = [
      ...trunk.map((w, k) => stem(w, bark, k ? level.sides[1] : level.sides[0], i === 0 && k === 0 ? recipe.trunk.flare : 0)),
      ...thick.slice(0, level.limbs[0] - (trunk.length > 1 ? 1 : 0)).map(w => stem(w, bark, level.sides[1])), ...thin.map(w => stem(w, bark, level.sides[2])),
      ...list.map(c => card(c, leaves)),
    ];
    while (corners(parts) > profile.corners[i]) parts.splice(parts.findLastIndex(p => p.shape === 'stem'), 1);
    return { parts };
  });
  const names = models.map((_, i) => `${recipe.key}/${i}`);
  const entry = {
    key: recipe.key, models: names.slice(0, 3), ...(recipe.layer === undefined ? { far: names[3] } : { layer: recipe.layer }),
    size: recipe.half ? [2 * recipe.half[0], 2 * recipe.half[1], top].map(round) : [2 * box[0], 2 * box[0], 2 * box[1]].map(round), crown: [low, top, radius].map(round), leaves,
    wood: { foot: recipe.wood.foot, trunk: recipe.wood.trunk, twig: recipe.wood.twig, footHeight: recipe.wood.footHeight },
    sprays: recipe.sprays, bend: recipe.bend, transmission: recipe.transmission, ...(recipe.shrub ? { shrub: true } : {}),
  };
  // Models lead to each other as well, so that an engine without plants can draw them as ordinary instances.
  const from = [28, 80, 140];
  models.forEach((m, i) => { if (i + 1 < models.length) m.distant = { model: names[i + 1], from: from[i] }; });
  return { entry, models: Object.fromEntries(models.map((m, i) => [names[i], m])), scene: { list: full, wood: [...plant.trunk, ...plant.wood], box: [entry.size[0] / 2, entry.size[2] / 2], middle, outward, open: openness(full, box) } };
}

/**
 * Lets colours, facings and depths run into empty pixels, so that filters find no edge. Where hardly any leaf covers the wood, their
 * depth becomes that of the wood: it tells whoever looks at an angle what is in front.
 */
function spreadOut(cells, side) {
  for (const c of cells) if (c[0] < Math.min(c[1], 0.25)) c[5] = c[7];
  const at = test => cells.map((c, i) => i).filter(i => test(cells[i]));
  const known = [[at(c => c[0] > 0), [2, 3, 4, 6]], [at(c => c[1] > 0), [7]], [at(c => c[0] > 0 || c[1] > 0), [5]]];
  known.forEach(([filled, fields]) => {
    const have = new Uint8Array(cells.length);
    for (const i of filled) have[i] = 1;
    let front = filled;
    while (front.length) {
      const next = [];
      for (const i of front) for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const x = i % side + dx, y = Math.floor(i / side) + dy, j = y * side + x;
        if (x < 0 || y < 0 || x >= side || y >= side || have[j]) continue;
        have[j] = 1;
        for (const f of fields) cells[j][f] = cells[i][f];
        next.push(j);
      }
      front = next;
    }
  });
}

const toGamma = v => (v <= 0.0031308 ? v * 12.92 : 1.055 * power(v) - 0.055);
/** v to the power of 5 / 12 by Newton's method, since other functions differ between machines. */
function power(v) {
  let y = Math.sqrt(v);
  for (let i = 0; i < 12; i++) { const s = y * y, y11 = s * s * s * s * s * y; y -= (y11 * y - v * v * v * v * v) / (12 * y11); }
  return y;
}

function atlas(forms, profile) {
  const { n, pitch, columns, rows } = profile, [w, h] = [columns * pitch, rows * pitch], layers = Math.max(0, ...forms.map(f => f.entry.layer ?? 0)) + 1;
  const [A, B, C] = [4, 4, 2].map(size => new Uint8Array(w * h * layers * size)), side = pitch - 2 * GUTTER;
  for (const { entry, scene } of forms) {
    if (entry.layer === undefined) continue;
    directions(n).forEach((dir, view) => {
      const flat = draw(scene, dir, side, profile.masks, profile.mask), cells = Array.from({ length: pitch * pitch }, () => new Float64Array(9));
      for (let y = 0; y < side; y++) for (let x = 0; x < side; x++) cells[(y + GUTTER) * pitch + x + GUTTER] = flat.slice(9 * (y * side + x), 9 * (y * side + x) + 9);
      spreadOut(cells, pitch);
      const [left, top] = [view % columns * pitch, Math.floor(view / columns) * pitch];
      cells.forEach((c, i) => {
        const at = ((entry.layer * h + top + Math.floor(i / pitch)) * w + left + i % pitch);
        // Tone varies from spray to spray, a little warmer where it is lighter.
        const tone = 0.36 + 0.28 * c[2];
        A.set([toGamma(tone * 1.03), toGamma(tone), toGamma(tone * 0.92), c[0]].map(byte), 4 * at);
        B.set([c[3], c[4], c[5], c[6]].map(byte), 4 * at);
        C.set([c[1], c[7]].map(byte), 2 * at);
      });
    });
  }
  const D = new Uint8Array(profile.mask ** 2 * SPRAYS * 4);
  profile.masks.forEach((m, i) => D.set(m, i * profile.mask ** 2 * 4));
  const assets = [A, B, C, D].map((bytes, i) => ({ role: ROLES[i], hash: sha(bytes), bytes: bytes.length, ...(i < 3 ? { width: w, height: h, layers } : { width: profile.mask, height: profile.mask, layers: SPRAYS }) }));
  return { atlas: { n, pitch, gutter: GUTTER, assets }, data: { A, B, C, D } };
}

/** Everything that one profile needs: the source of the pack, a manifest without rules and the bytes of the assets. */
export function bake({ pack, sprays, forms: recipes }, name) {
  if (sprays.length !== SPRAYS) throw new Error(`Expected ${SPRAYS} sprays`);
  const profile = { ...PROFILES[name], masks: sprays.map(s => spray(s, PROFILES[name].mask)) };
  const forms = recipes.map(r => form(r, profile, profile.masks));
  const text = JSON.stringify({ ...pack, models: Object.assign({}, ...forms.map(f => f.models)) });
  const registry = JSON.stringify(forms.map(f => f.entry)), registryHash = sha(registry), { atlas: pictures, data } = atlas(forms, profile);
  const lines = [`registry ${registryHash}`, ...pictures.assets.map(a => `${a.role} ${a.width}x${a.height}x${a.layers} ${a.hash}`)];
  return {
    source: { text, priority: 0, sha256: sha(text) },
    manifest: { schema: 1, requires: ['foliageV1'], minEngine: pack.minEngine, sources: [{ sha256: sha(text), priority: 0 }], registry, registryHash, atlas: pictures, bakeHash: sha(lines.join('\n') + '\n') },
    data,
  };
}
/** Presets with their rules as text and its hash. */
export const settle = presets => Object.fromEntries(Object.entries(presets).map(([name, { rules, ...rest }]) => {
  const text = JSON.stringify(rules);
  return [name, { ...rest, rules: text, rulesHash: sha(text) }];
}));
export const recipesIn = root => Object.fromEntries(['pack', 'sprays', 'forms', 'presets'].map(f => [f, JSON.parse(readFileSync(`${root}/recipes/${f}.json`, 'utf8'))]));

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2), check = args.includes('--check'), [root, only] = args.filter(a => a !== '--check');
  if (!root) throw new Error('Expected a package directory');
  if (!check) mkdirSync(root + '/assets', { recursive: true });
  const keep = (file, data) => {
    const text = JSON.stringify(data) + '\n';
    if (!check) writeFileSync(file, text);
    else if (readFileSync(file, 'utf8') !== text) throw new Error(`${file} does not follow from its recipes`);
  };
  keep(`${root}/presets.json`, settle(recipesIn(root).presets));
  for (const name of only ? [only] : Object.keys(PROFILES)) {
    const { source, manifest, data } = bake(recipesIn(root), name);
    keep(`${root}/${name}.json`, { source, manifest });
    for (const [role, bytes] of Object.entries(data)) {
      const asset = `${root}/assets/${name}-${role.toLowerCase()}.bin`;
      if (!check) writeFileSync(asset, bytes);
      else if (existsSync(asset) && sha(readFileSync(asset)) !== sha(bytes)) throw new Error(`${asset} is out of date`);
    }
    console.log(name, manifest.bakeHash, manifest.atlas.assets.map(a => a.role + ' ' + a.hash.slice(0, 12)).join('  '));
  }
}
