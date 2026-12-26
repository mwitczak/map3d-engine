import { checkCity, checkDetail, checkLight, checkLimit, checkName, checkOnly, checkSeed, checkStyle } from './check.js';
import { facades } from './facades.js';
import { STREET_REACH } from './frontage.js';
import { LIGHT_REACH, PLAIN, cellsOf, fits, lightAround } from './light.js';
import { addColonnade, addEaves, addRoofDetails, addSoffit, addStationCanopy } from './relief.js';
import { chimneys, cover, inferredRoof, roofProfile, wall } from './roofs.js';
import { Near } from './near.js';
import { MAX_INDICES, creased, hash, hollows, spend, surface } from './shape.js';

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

/** An overhang of this depth in metres shades a wall as `creases` expect. Shorter ones seem farther up. */
const FULL_OVERHANG = 0.35;

/** Height of the ground around the walls of one entry and, for each wall, that of a cornice or eaves above it. */
function shelters(b, profile, base, bottom, wallBottom, facadeBase) {
  const under = (z, depth) => z + 1.5 * Math.max(0, FULL_OVERHANG - depth);
  // On a slope the ground meets the walls between the floor and the lowest place around them.
  let cornice = Infinity, eaves = Infinity;
  const ground = wallBottom > base ? -Infinity : (base + Math.min(base, bottom + 1)) / 2;
  if (b.cornice) {
    const { depth = 0.28, height = 0.22 } = b.cornice === true ? {} : b.cornice;
    cornice = under(profile.eaves - Math.min(height, (profile.eaves - facadeBase) * 0.35), depth);
  }
  if (b.eaves && profile.planes.length) eaves = under(profile.eaves - 0.14, b.eaves === true ? 0.36 : b.eaves);
  // A gable rises past the eaves, so only a cornice runs along it.
  const rises = p => Math.min(...profile.planes.map(f => f(p))) > 0.08;
  const over = (p, q) => profile.planes.length && [p, q, [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2]].some(rises)
    ? cornice : Math.min(cornice, eaves);
  return { ground, over };
}

const entry = (map, name) => (name !== undefined && Object.hasOwn(map, name) ? map[name] : undefined);

/** Material of the walls of an entry. */
function wallMaterial(b, style, seed) {
  const key = hash(JSON.stringify([1, seed, b.key, 'facade']));
  return entry(style.facades, b.facade) ?? style.wallPalette[key % style.wallPalette.length];
}

/** Adds the meshes of one measured entry. `context` is missing when facades are left out. */
function block(meshes, id, { building, shell, rings, profile, base, bottom }, style, budget, seed, context, detail) {
  const b = building;
  const near = detail === 'near';
  if (b.canopy) {
    addStationCanopy(meshes, id, rings, shell, profile, base, bottom, b.canopy, style, detail, budget);
    return;
  }
  const palette = inferredRoof(b, style)?.palette;
  let finish = entry(style.roofMaterials, b.roof.material);
  if (!finish && palette && profile.planes.length)
    finish = palette[hash(JSON.stringify([1, seed, b.roof.group ?? b.key, 'roof'])) % palette.length];
  const wallMat = wallMaterial(b, style, seed);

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
  const walls = creased(id + '/walls', wallMat);
  const around = shelters(b, profile, base, bottom, wallBottom, facadeBase);
  for (const ring of rings) {
    const inner = hollows(ring);
    for (let i = 0; i < ring.length; i++) {
      const j = (i + 1) % ring.length;
      wall(walls, ring[i], ring[j], wallBottom, profile, { ...around, left: inner[i], right: inner[j] });
    }
  }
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
    facades(meshes, rings, id, b, facadeBase, facadeHeight, style, budget, seed, context, near, walls.material, !profile.planes.length, around);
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

  /** The light that these buildings and their neighbours leave on a tile, for its `light`. Nothing if none is near. */
  light(bounds, options = {}) {
    const { materials = {}, solids = [] } = options;
    checkLight(bounds, materials, solids);
    const cells = cellsOf(bounds);
    if (!fits(cells)) throw new RangeError('A tile of light has 1 to 1024 cells of 2.5 m to a side');
    const extra = solids.flatMap(({ outer, holes = [], base, top, color = PLAIN }) => {
      const shell = outline(outer, true);
      return shell.length ? [{ rings: [shell, ...holes], box: boxOf(shell), base, top: () => top, color }] : [];
    });
    const reach = LIGHT_REACH + 8;
    const near = this.#near.around(bounds, reach).filter(({ building }) => !building.canopy).map(({ building, rings, box, base, profile }) => {
      const { planes, eaves } = profile;
      const top = planes.length ? p => eaves + Math.max(0, Math.min(...planes.map(f => f(p)))) : () => eaves;
      return { rings, box, base, top, color: entry(materials, wallMaterial(building, this.#style, this.#seed))?.color ?? PLAIN };
    });
    const [x0, y0, x1, y1] = bounds;
    const touches = ({ box }) => box[0] <= x1 + reach && box[2] >= x0 - reach && box[1] <= y1 + reach && box[3] >= y0 - reach;
    const all = [...near, ...extra.filter(touches)];
    return all.length ? lightAround(cells, all) : undefined;
  }
}
