import { checkCity, checkDetail, checkLimit, checkName, checkOnly, checkSeed, checkStyle } from './check.js';
import { facades } from './facades.js';
import { STREET_REACH } from './frontage.js';
import { addColonnade, addEaves, addRoofDetails, addSoffit, addStationCanopy } from './relief.js';
import { chimneys, cover, inferredRoof, roofProfile, wall } from './roofs.js';
import { Near } from './near.js';
import { MAX_INDICES, hash, spend, surface } from './shape.js';

/**
 * A ring without repeated places, counter-clockwise as an exterior and clockwise
 * as a courtyard, from its least place. Empty if it encloses no area.
 */
function outline(points, exterior) {
  const ring = [];
  for (const [x, y] of points) {
    const prev = ring.at(-1);
    if (!prev || prev[0] !== x || prev[1] !== y) ring.push([x, y]);
  }
  if (ring.length < 3) return [];
  const first = ring[0], last = ring.at(-1);
  if (first[0] === last[0] && first[1] === last[1]) ring.pop();
  let area = 0, start = 0, longest = 0;
  for (let i = 0; i < ring.length; i++) {
    const [x, y] = ring[i];
    const [u, v] = ring[(i + 1) % ring.length];
    area += x * v - y * u;
    longest = Math.max(longest, Math.hypot(u - x, v - y));
    const a = ring[start];
    if (x < a[0] || (x === a[0] && y < a[1])) start = i;
  }
  if (!area || longest < 0.01) return [];
  const sorted = ring.slice(start).concat(ring.slice(0, start));
  if (area > 0 !== exterior) {
    sorted.reverse();
    sorted.unshift(sorted.pop());
  }
  return sorted;
}

/** Least x and y, then greatest x and y. */
function boxOf(places) {
  const box = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [x, y] of places) {
    box[0] = Math.min(box[0], x);
    box[1] = Math.min(box[1], y);
    box[2] = Math.max(box[2], x);
    box[3] = Math.max(box[3], y);
  }
  return box;
}

/** One entry with its clean rings, roof and box, or nothing if it encloses no area. */
function measure(entry, style) {
  const shell = outline(entry.outer, true);
  if (!shell.length) return [];
  const rings = [shell, ...(entry.holes ?? []).map(h => outline(h, false)).filter(h => h.length)];
  const roof = entry.roof ?? { shape: 'flat' };
  const height = entry.height ?? entry.wallHeight;
  const building = {
    ...entry,
    roof,
    kind: entry.kind ?? 'generic',
    levels: entry.levels ?? Math.max(1, Math.round(height / style.storeyHeight)),
  };
  const base = entry.base ?? 0, bottom = entry.foot ?? base - 1;
  return [{
    building,
    shell,
    rings,
    base,
    bottom,
    profile: roofProfile(shell, building, style, base),
    box: boxOf(shell),
  }];
}

/** Adds the meshes of one measured entry. `context` is missing when facades are left out. */
function block(meshes, id, { building, shell, rings, profile, base, bottom }, style, budget, seed, context, detail) {
  const b = building;
  const near = detail === 'near';
  if (b.canopy) {
    addStationCanopy(meshes, id, rings, shell, profile, base, bottom, b.canopy, style, detail, budget);
    return;
  }
  const entry = (map, name) => (name !== undefined && Object.hasOwn(map, name) ? map[name] : undefined);
  const palette = inferredRoof(b, style)?.palette;
  let finish = entry(style.roofMaterials, b.roof.material);
  if (!finish && palette && profile.planes.length)
    finish = palette[hash(JSON.stringify([1, seed, b.roof.group ?? b.key, 'roof'])) % palette.length];
  const wallKey = hash(JSON.stringify([1, seed, b.key, 'facade']));
  const wallMat = entry(style.facades, b.facade) ?? style.wallPalette[wallKey % style.wallPalette.length];

  let wallBottom = bottom;
  let facadeBase = base;
  if (b.minHeight > 0 && base + b.minHeight < profile.eaves) {
    wallBottom = base + b.minHeight;
    facadeBase = wallBottom;
  } else if (b.openGround) {
    const cfg = b.openGround === true ? {} : b.openGround;
    const openH = Math.min(cfg.height ?? style.storeyHeight, Math.max(0, profile.eaves - base - 2.2));
    if (openH >= 2.0) {
      addColonnade(meshes, id, rings, base, bottom, openH, cfg, wallMat, style.trim, budget, near);
      wallBottom = base + openH;
      facadeBase = wallBottom;
    }
  }

  const roof = surface(id + '/roof', finish ?? (profile.planes.length ? style.pitchedRoof : style.flatRoof));
  cover(roof, rings, profile);
  if (!roof.indices.length) return;
  const walls = surface(id + '/walls', wallMat);
  for (const ring of rings)
    for (let i = 0; i < ring.length; i++) wall(walls, ring[i], ring[(i + 1) % ring.length], wallBottom, profile);
  if (!walls.indices.length) return;
  spend(budget, walls.indices.length + roof.indices.length);
  meshes.push(walls, roof);

  if (b.minHeight > 0 && wallBottom === base + b.minHeight) {
    const soffit = surface(id + '/soffit', entry(style.facades, 'soffit') ?? style.trim);
    addSoffit(soffit, rings, wallBottom, budget);
    if (soffit.indices.length) meshes.push(soffit);
  }

  if (detail !== 'far' && b.eaves) {
    const overhang = b.eaves === true ? 0.36 : b.eaves;
    if (overhang > 0) addEaves(meshes, id, shell, profile, overhang, roof.material, style.trim, context, budget);
  }

  const facadeHeight = profile.eaves - facadeBase;
  if (context && b.windows !== false && facadeHeight > 0.2) {
    facades(meshes, rings, id, b, facadeBase, facadeHeight, style, budget, seed, context, near, walls.material, !profile.planes.length);
  }
  if (detail !== 'far' && b.roofDetails) {
    addRoofDetails(meshes, id, profile, shell, rings.slice(1), b, style, walls.material, roof.material, detail, budget);
  } else if (context && b.windows !== false) {
    const stack = entry(style.roofMaterials, 'chimney');
    // Chimneys would rise above a total height.
    if (stack && b.levels >= 2 && palette && b.height === undefined)
      chimneys(meshes, id, roof, profile, shell, stack, style.flatRoof, budget);
  }
}

/** Checks and measures the buildings of a city. Bad data fails here with the key of the building. */
export class Buildings {
  #style;
  #seed;
  #keys;
  #own;
  #near;
  #streets;

  constructor(city, style, options = {}) {
    const { seed = 0 } = options;
    checkStyle(style);
    checkSeed(seed);
    checkCity(city);
    this.#style = style;
    this.#seed = seed;
    this.#keys = new Set(city.buildings.map(b => String(b.key)));
    const measured = (list = []) => list.flatMap(entry => measure(entry, style));
    this.#own = measured(city.buildings);
    this.#near = new Near([...this.#own, ...measured(city.neighbours)]);
    this.#streets = new Near((city.streets ?? []).flatMap(({ line }) =>
      line.slice(1).map((b, i) => ({ a: [...line[i]], b: [...b], box: boxOf([line[i], b]) }))
    ));
  }

  /** The other buildings and the streets that can matter for the facades of one entry. */
  #around({ building, box }) {
    const key = String(building.key);
    return {
      buildings: this.#near.around(box, 1).filter(other => String(other.building.key) !== key),
      streets: this.#streets.around(box, STREET_REACH + 1),
    };
  }

  /** Meshes named `name/key/part/walls`, `/roof`, `/windows` and so on, for a tile. */
  meshes(name, options = {}) {
    const { only, facades: whole, detail, limit = MAX_INDICES } = options;
    checkName(name);
    checkDetail(detail, whole);
    const level = detail ?? (whole === undefined || whole ? 'near' : 'far');
    checkLimit(limit);
    checkOnly(only, this.#keys);
    const meshes = [], budget = { left: limit, where: '' };
    for (const volume of this.#own) {
      const { key, part = 0 } = volume.building;
      if (only !== undefined && String(key) !== String(only)) continue;
      budget.where = `Building ${JSON.stringify(key)}`;
      const needContext = level !== 'far' && (volume.building.windows !== false || volume.building.blindWalls || volume.building.eaves);
      const context = needContext ? this.#around(volume) : undefined;
      block(meshes, `${name}/${key}/${part}`, volume, this.#style, budget, this.#seed, context, level);
    }
    return meshes;
  }
}
