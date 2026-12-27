import { ways } from './map.js';
import { beach } from './local-beach.js';
import { harbour } from './local-harbour.js';
import { canopy, terrain as measured, terrainWeight } from './survey.js';

// Local metres along the spit towards Hel, then across it towards the open sea.
export const along = [3 / Math.sqrt(13), -2 / Math.sqrt(13)];
export const offshore = [-along[1], along[0]];
export const place = (s, t) => [along[0] * s + offshore[0] * t, along[1] * s + offshore[1] * t];
const section = ([x, y]) => [x * along[0] + y * along[1], x * offshore[0] + y * offshore[1]];
const curvature = (x, y) => (x * x + y * y) / (2 * 6371000);
const ramp = (a, b, x) => {
  const u = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return u * u * (3 - 2 * u);
};

export const seam = -18800;
// The OSM isthmus relation follows the oriented coastline around Cape Hel.
// Its first and last points shared with the dock and breakwaters bound the quays.
const spit = ways.find(w => w.tags.natural === 'isthmus').line;
const portNodes = new Set(ways.filter(({ tags }) => tags.waterway === 'dock' ||
  (tags.man_made === 'breakwater' && tags.area === 'yes')).flatMap(w => w.line.map(String)));
const touchesPort = p => portNodes.has(String(p));
const west = spit.findIndex(touchesPort), east = spit.findLastIndex(touchesPort);

function edges(line) {
  return line.slice(1).map((p, i) => {
    const [s, t] = section(line[i]), [u, v] = section(p);
    const at = x => t + (x - s) * (v - t) / (u - s);
    return { s, t, u, v, at, lo: Math.min(s, u), hi: Math.max(s, u), quay: line === spit && i >= west && i < east };
  });
}
const banks = edges(spit).filter(b => b.hi > seam);
const beaches = ways.filter(w => w.tags.natural === 'beach').flatMap(w => edges(w.line));

// Cross sections split at every shoreline vertex. One section can cross the
// same breakwater twice, so keep *all* its land intervals for triangulation.
const cape = Math.max(...banks.map(b => b.hi));
const samples = new Set([seam, 0, ...banks.flatMap(({ lo, hi }) => [Math.max(seam, lo), hi])]);
for (let s = seam; s < cape; s += Math.abs(s) < 1100 ? 4 : Math.abs(s) < 2000 ? 8 : Math.abs(s) < 4000 ? 26 : 140) samples.add(s);
const stations = [...samples].sort((a, b) => a - b);
const strips = stations.slice(1).map((right, i) => {
  const left = stations[i], mid = (left + right) / 2;
  const cuts = banks.filter(b => b.lo < mid && b.hi > mid).sort((a, b) => a.at(mid) - b.at(mid));
  if (!cuts.length || cuts.length % 2) throw new Error('Unpaired shores at ' + mid);
  return { left, right, cuts };
});

function stripAt(s) {
  let i = 0, end = strips.length;
  while (end - i > 1) {
    const m = (end + i) >> 1;
    if (strips[m].left <= s) i = m; else end = m;
  }
  return strips[i];
}

/** Outside coordinates of the main land mass. Both shores use the same local datum. */
export function coast(s) {
  const u = Math.max(seam, Math.min(cape, s));
  const { cuts } = stripAt(u);
  return { bay: cuts.at(-2).at(u), baltic: cuts.at(-1).at(u) };
}

function beachWidth(s, top) {
  let width = 0;
  for (const edge of beaches) {
    if (s < edge.lo || s >= edge.hi) continue;
    const d = top - edge.at(s);
    if (d < 80) width = Math.max(width, d);
  }
  return width >= 10 ? width : 36;
}

// Beyond the individual trees the terrain rises to represent the canopy.
const distantWood = s => ramp(2580, 3300, Math.abs(s));

/** A cross section shared by the land intervals on both sides, even where an inlet starts. */
function profile(s, i) {
  const offset = Math.abs(s), far = offset > 3600;
  const { baltic } = coast(s), beach = beachWidth(s, baltic);
  const ts = [], surveyed = t => !far && Number.isFinite(measured(...place(s, t)));
  const front = far ? [35, 85] : [3, 10, beach - 4, beach + 3, beach + 12, beach + 21, beach + 36, beach + 56];
  if (offset < 1400) for (const d of [-11, -7, 0, 7, 16, 25, 30, 43]) if (beach + d > 9) front.push(beach + d);
  const back = far ? [35, 85] : [3, 8, 17, 33];
  for (const strip of [strips[i - 1], strips[i]]) {
    if (!strip) continue;
    const sides = strip.cuts.map(b => b.at(s));
    for (let k = 0; k < sides.length; k += 2) {
      const lo = sides[k], hi = sides[k + 1], half = (hi - lo) / 2;
      ts.push(lo, hi);
      if (half < 2) continue;
      for (const d of back) if (d < half) ts.push(lo + d);
      for (const d of front) if (d < half) ts.push(hi - d);
      if (half > 4 && !surveyed(lo + half)) ts.push(lo + half);
      if (far) continue;
      // Align neighbouring profiles through the LiDAR field. Resolve the steep
      // dunes more finely than the level ground on the sheltered side.
      for (let t = Math.ceil((lo + 12) / 10) * 10; t < hi - 12; t += 10) {
        if (hi - t > 220 && t % 20) continue;
        if (surveyed(t)) ts.push(t);
      }
      for (const d of [60, 100, 160, 230]) if (d < half && !surveyed(lo + d)) ts.push(lo + d);
      for (const d of [beach + 90, beach + 120, 200]) if (d < half && !surveyed(hi - d)) ts.push(hi - d);
    }
  }
  const banksHere = banks.filter(e => s >= e.lo - 100 && s <= e.hi + 100);
  return ts.sort((a, b) => a - b).filter((t, i) => !i || t - ts[i - 1] > 0.001).map(t => {
    let shore = 100, quay = 100;
    for (const e of banksHere) {
      const u = e.u - e.s, v = e.v - e.t;
      const k = Math.max(0, Math.min(1, ((s - e.s) * u + (t - e.t) * v) / (u * u + v * v)));
      const d = Math.hypot(s - e.s - k * u, t - e.t - k * v);
      if (e.quay) quay = Math.min(quay, d); else shore = Math.min(shore, d);
    }
    const sea = baltic - t, dune = sea - beach;
    const [x, y] = place(s, t);
    // Dry sand climbs to the foredune. A second uneven ridge gives way to level ground in town.
    const ridge = (at, width) => Math.exp(-(((dune - at) / width) ** 2));
    const hills = (4 + 1.7 * Math.sin(s / 78) + Math.cos(s / 22)) * ridge(18, 13)
      + (2.6 + Math.sin(s / 91)) * ridge(63 + 6 * Math.sin(s / 37), 33);
    const hard = (1 - ramp(10, 52, quay)) * (quay < 0.001 ? 1 : shore / (shore + quay));
    const flat = 2.85 - 1.15 * hard + distantWood(s) * (10 + 3 * Math.sin(s / 115));
    const dry = Math.min(1, ramp(-3, 18, dune) + hard);
    const bay = Math.min(2.85, 0.025 * shore + 1.5 * ramp(0, 58, shore));
    const sand = 0.045 * sea + (flat + hills - 0.045 * sea) * dry;
    let z = Math.min(sand, bay + (flat + hills - bay) * Math.max(hard, ramp(23, 80, shore), ramp(110, 75, sea)));
    // The survey and the mapped waterline are from different dates. Keep the
    // beach slopes and quay edges at the shoreline, then follow the LiDAR.
    const height = measured(x, y);
    if (Number.isFinite(height)) {
      const weight = ramp(4, 28, shore) * ramp(6, 24, quay) * terrainWeight(x, y);
      z += (Math.max(0.16, height) - z) * weight;
    }
    // Keep a level working apron along the basin, tapering into the town.
    z += (1.7 - z) * ramp(0.58, 0.89, hard);
    return { s, t, at: [x, y, z - curvature(x, y)], shore, dune, hard };
  });
}

// Triangulate between two irregular columns. Both triangles and height queries
// use the same diagonal. This avoids steps through roads and the skirts of dunes.
function triangulate(strip, left, right) {
  const faces = [];
  const span = (row, k) => {
    const a = strip.cuts[k].at(row[0].s), b = strip.cuts[k + 1].at(row[0].s);
    return row.filter(p => p.t >= a - 0.001 && p.t <= b + 0.001);
  };
  for (let k = 0; k < strip.cuts.length; k += 2) {
    const a = span(left, k), b = span(right, k);
    let i = 0, j = 0;
    while (i + 1 < a.length || j + 1 < b.length) {
      if (j + 1 === b.length || i + 1 < a.length && a[i + 1].t - b[j].t < b[j + 1].t - a[i].t)
        faces.push([a[i], b[j], a[++i]]);
      else faces.push([a[i], b[j], b[++j]]);
    }
  }
  return faces;
}
const rows = stations.map(profile);
strips.forEach((strip, i) => { strip.faces = triangulate(strip, rows[i], rows[i + 1]); });

function interpolate(strip, s, t) {
  const f = (s - strip.left) / (strip.right - strip.left);
  for (const [a, b, c] of strip.faces) {
    const span = c.s === a.s ? a : b;
    const u = (t - a.t - (b.t - a.t) * f) / (c.t - span.t);
    if (u < -1e-8) break; // Faces are ordered from bay to open sea.
    if (u > (span === a ? 1 - f : f) + 1e-8) continue;
    return a.at[2] + (b.at[2] - a.at[2]) * f + (c.at[2] - span.at[2]) * u;
  }
}

/** Rendered terrain height in world metres, extrapolating the shelf slopes offshore. */
export function ground(x, y) {
  const [s, t] = section([x, y]);
  if (s < seam - 1e-8 || s > cape + 1e-8) return -curvature(x, y) - 2;
  const strip = stripAt(s);
  let z = interpolate(strip, s, t);
  // At a turning point of the shoreline only the previous strip may touch land.
  if (z === undefined && s - strip.left < 1e-8) z = interpolate(stripAt(s - 1e-8), s, t);
  if (z !== undefined) return z;
  const { bay, baltic } = coast(s);
  return -curvature(x, y) - Math.max(0, (bay - t) * 0.018, (t - baltic) * 0.045);
}

const groundColors = {
  localSand: [0.87, 0.798, 0.668], localWash: [0.53, 0.44, 0.325],
  localStraw: [0.56, 0.5, 0.322], localGrass: [0.417, 0.447, 0.273], localMarsh: [0.36, 0.4, 0.21],
  localFloor: [0.285, 0.338, 0.205], localYard: [0.53, 0.51, 0.48], localWall: [0.4, 0.4, 0.37],
  localNeedles: [0.203, 0.31, 0.232], localLeaves: [0.302, 0.396, 0.238], localTrunk: [0.38, 0.26, 0.17],
  localDark: [0.16, 0.261, 0.198], localGreen: [0.268, 0.358, 0.22], localBlue: [0.153, 0.244, 0.227],
  localPale: [0.69, 0.641, 0.473], localRush: [0.452, 0.475, 0.312], localReeds: [0.618, 0.568, 0.357],
};

function vegetation({ withDistance, broadleafTree, coniferTree, grove, shrub, clump, deciduous, evergreen, reeds }) {
  const grass = (color, wide, tall) => {
    const patch = clump(color, wide, tall);
    // Let the tufts catch the light even from directly above.
    patch.parts.forEach((p, i) => { p.tilt -= 0.33 + 0.22 * i; });
    return patch;
  };
  const close = {
    localPine: coniferTree(35, { bark: 'localTrunk', needles: 'localNeedles', height: 13, width: 7.5,
      low: 0.45, whorls: 4, each: 4, round: true }),
    localBirch: broadleafTree(736, { bark: 'localTrunk', leaves: 'localLeaves', height: 11,
      width: 7, low: 0.32, sprays: 24, size: 3.8, branches: 2 }),
    localShrub: shrub(18, 'localLeaves'),
  };
  return {
    models: {
      ...withDistance(close, [{ from: 115, every: 2, grow: 1.33, trunk: true }, { from: 500, every: 5, grow: 1.86 }]),
      localGrove: grove(31, { leaves: 'localDark', count: 4, height: 14, spread: 6.7, light: true }),
      localCopse: grove(85, { leaves: 'localBlue', count: 4, height: 17, spread: 7.3, light: true }),
      localCrown: grove(15, { leaves: 'localGreen', count: 1, height: 12, spread: 0 }),
      localPinetop: grove(5, { leaves: 'localDark', count: 1, height: 13, spread: 0 }),
      localSilver: grove(92, { leaves: 'localBlue', count: 1, height: 15, spread: 0 }),
      localMarram: grass('localReeds', 2.2, 0.69),
      localTuft: grass('localPale', 1.94, 0.6),
      localSedge: grass('localRush', 2.56, 0.72),
    },
    cards: {
      localNeedles: evergreen(), localLeaves: deciduous([[0.7, 0.52, 0.1], [0.58, 0.34, 0.08]]),
      localDark: { shape: 'spray', variation: 1 }, localGreen: { shape: 'spray', variation: 1 },
      localBlue: { shape: 'spray', variation: 1 }, localReeds: reeds(), localPale: reeds(), localRush: reeds(),
    },
  };
}

/** Keep holes in OSM woodland open and keep trunks out of buildings, tracks and streets. */
function cover({ SpatialIndex, Obstacles, bounds, insideArea }) {
  const land = new SpatialIndex(100), clear = new Obstacles(20), paths = new Obstacles(20);
  for (const { line, tags, holes } of ways) {
    const rings = [line, ...holes];
    const kind = tags.natural === 'wood' || tags.landuse === 'forest' ? 'wood'
      : tags.harbour === 'yes' ? 'quay' : tags.natural;
    if (['wood', 'quay', 'beach', 'scrub', 'wetland'].includes(kind)) land.add({ kind, rings }, bounds(line));
    if (tags.building || tags['building:part'] || tags.leisure === 'pitch' ||
      tags.amenity === 'parking' || tags.railway === 'platform') clear.area(rings);
    if (tags.railway === 'rail') clear.line(line, 6);
    if (tags.highway) clear.line(line, +tags.width || (/^(footway|path|cycleway|track)$/.test(tags.highway) ? 2 : 7));
    if (/^(footway|path|track|steps)$/.test(tags.highway)) paths.line(line, 2);
  }
  return {
    clear, paths,
    at: (x, y) => land.near(x, y).find(w => insideArea(w.rings, x, y))?.kind,
  };
}

// The windward edge goes from open sand to dry grass to forest floor.
// The two soft transitions share a band of grass where their weights meet.
function terrainFace(groups, tri) {
  const [a, b, c] = tri.map(p => p.cover);
  let first = b === c ? b : a;
  let other = a !== first ? a : b !== first ? b : c;
  let field;
  if (tri.every(p => p.drift !== undefined) && tri.some(p => p.drift > 0 && p.drift < 2)) {
    if (tri[0].drift + tri[1].drift + tri[2].drift < 3) {
      first = 'localSand'; other = 'localStraw'; field = 'dunes';
    } else {
      first = 'localStraw'; other = 'localFloor'; field = 'pines';
    }
  } else if (a === 'localSand' && a === b && b === c && tri.some(p => p.wet > 0)) {
    other = 'localWash'; field = 'wet';
  } else if (tri.every(p => p.cover === 'localFloor' || p.cover === 'localGrass')) {
    first = 'localFloor'; other = 'localGrass'; field = 'grass';
  }
  const key = first === other ? first : first + '>' + other;
  if (!groups.has(key)) {
    const mesh = { material: first, vertices: [], indices: [] };
    if (first !== other) mesh.blend = { material: other, weights: [] };
    groups.set(key, { mesh, index: new Map() });
  }
  const { mesh, index } = groups.get(key);
  for (const p of tri) {
    if (!index.has(p)) {
      index.set(p, mesh.vertices.push(p.at) - 1);
      if (mesh.blend) mesh.blend.weights.push(field ? p[field] : +(p.cover === other));
    }
    mesh.indices.push(index.get(p));
  }
}

const duneEdge = (d, broad, fine) => d + 13 * broad + 11 * fine;

function terrain(tiles, land, patches) {
  const bands = new Map();
  for (const row of rows) for (const p of row) {
    const [x, y] = p.at, kind = land.at(x, y);
    const n = patches(x / 23, y / 23), near = Math.abs(p.s) < 3600;
    const fine = patches(x / 7, y / 7);
    // Successive run-ups darken alternating hollows between beach cusps.
    const wet = 1 - ramp(0.6, Math.max(3, 7.6 + 7 * n + 4 * fine), p.shore);
    p.grass = ramp(-0.88, 0.88, n + 0.63 * fine + (!near || kind === 'wood' ? -0.5 : 0.4));
    if (p.dune < 64 && near) {
      const bare = Math.max(land.paths.distance(x, y, 7), 7 * ramp(21, 51, p.dune));
      const edge = duneEdge(p.dune, n, fine);
      p.dunes = ramp(-8, 21, edge) * ramp(-0.5, 6, bare);
      p.pines = ramp(19, 53, edge) * ramp(-1, 5, bare);
      p.drift = p.dunes + p.pines;
    }
    if (p.hard > 0.72 || kind === 'quay') p.cover = 'localYard';
    else if (p.drift !== undefined) p.cover = p.drift < 0.5 ? 'localSand' : p.drift < 1.5 ? 'localStraw' : 'localFloor';
    else if (p.dune < 1 + 3 * n || kind === 'beach' || p.shore < 9) p.cover = 'localSand';
    else if (p.dune < 27 + 8 * n) p.cover = 'localStraw';
    else if (!near || kind === 'wood') p.cover = 'localFloor';
    else if (kind === 'wetland' || kind === 'scrub') p.cover = 'localMarsh';
    else p.cover = 'localGrass';
    p.wet = p.cover === 'localSand' ? Math.max(wet, 0.07 + 0.17 * fine) : 0;
  }
  for (const [i, { faces, left, right, cuts }] of strips.entries()) {
    const band = 'peninsula/ground/' + Math.floor(left / 400);
    if (!bands.has(band)) bands.set(band, new Map());
    const groups = bands.get(band);
    for (const tri of faces) terrainFace(groups, tri);
    // A concrete quay drops vertically. A natural bank continues below the
    // moving waterline with gentler slopes on the sheltered side.
    cuts.forEach((bank, k) => {
      const sea = k === cuts.length - 1, side = k % 2 ? 1 : -1;
      const edge = (s, row) => {
        const t = bank.at(s), d = bank.quay ? 0 : sea ? 48 : 110;
        const to = t + side * d;
        const top = row.find(p => Math.abs(p.t - t) < 0.001).at;
        const foot = [...place(s, t), -curvature(s, t)];
        return [top, foot, [...place(s, to), -(sea ? 2.16 : 1.98) - curvature(s, to)]];
      };
      const [a, b, c] = edge(left, rows[i]), [d, e, f] = edge(right, rows[i + 1]);
      const face = (material, points) => tiles.at(...a).polygon(material, side === 1 ? points : points.reverse());
      if (bank.quay) face('localWall', [a, d, f, c]);
      else {
        if (a[2] - b[2] > 0.001) face('localWall', [a, e, b]);
        if (d[2] - e[2] > 0.001) face('localWall', [a, d, e]);
        face('localWash', [b, e, f, c]);
      }
    });
  }
  return Array.from(bands, ([id, groups]) => ({
    id, meshes: Array.from(groups, ([key, { mesh }]) => ({ id: id + '/' + key, ...mesh })), instances: [],
  }));
}

function forest(tiles, land, { random, noise }, models, patches) {
  const next = random(751), density = noise(381);
  // The tall side of an upright leaf card runs along its local X axis.
  const tip = p => p.center[2] + 0.5 * (p.shape === 'card' ? Math.abs(Math.sin(p.tilt)) * p.size[0] : p.size[2]);
  const top = Object.fromEntries(Object.entries(models).map(([id, { parts }]) => [id, Math.max(...parts.map(tip))]));
  for (let u = -3200; u < 3200; u += 10) {
    const { bay, baltic } = coast(u);
    for (let v = bay; v < baltic; v += 10) {
      const s = u + next() * 10, t = v + next() * 10;
      const [x, y] = place(s, t);
      const kind = land.at(x, y), height = ground(x, y);
      if (height + curvature(x, y) < 0.2) continue;
      const scatter = density(x / 58, y / 58);
      let model, size, tall;
      if (kind === 'wood') {
        if (next() < 0.1 - scatter * 0.22 || !land.clear.free(x, y, 2)) continue;
        const crown = canopy(x, y);
        if (crown < 1) continue;
        const near = Math.abs(s) < 820 + scatter * 300 && baltic - t < 165 + scatter * 65;
        if (crown < 4) model = 'localShrub';
        else if (near) model = next() < 0.84 ? 'localPine' : 'localBirch';
        else if (next() > 0.32 && land.clear.free(x, y, 6))
          model = density(x / 94, y / 94) < -0.07 ? 'localCopse' : 'localGrove';
        else model = 'localCrown';
        size = (0.77 + next() * 0.43 + 0.3 * scatter) * (near ? 1 : 0.91);
        // The surface model includes roofs as well as vegetation. Use its
        // height above the ground only inside mapped, unobstructed woodland.
        if (Number.isFinite(crown)) {
          tall = (crown + 0.12) / top[model];
          size *= Math.max(0.6, Math.min(1.3, Math.sqrt(tall)));
        } else tall = size * (1 - 0.88 * distantWood(s));
      } else if (kind === 'scrub' || kind === 'wetland') {
        if (next() > 0.38 || !land.clear.free(x, y, 1)) continue;
        model = kind === 'scrub' ? 'localShrub' : 'localMarram';
        size = 1.1 + next() * 1.4;
      } else continue;
      tiles.plant(model, [x, y, height - 0.12], next() * 2 * Math.PI, [size, size, tall ?? size]);
    }
  }
  // Fill the pine canopy between the trees that have individual branches.
  // Single crowns also pick up low returns at the wind-pruned forest edge.
  for (let u = -1390; u < 1390; u += 5) {
    const { baltic } = coast(u);
    for (let d = 35; d < 245; d += 5) {
      const [x, y] = place(u + 5 * next(), baltic - d - 5 * next());
      const observed = canopy(x, y);
      if (!(observed > 1) || land.at(x, y) !== 'wood' || !land.clear.free(x, y, 2)) continue;
      if (next() < ramp(940, 1450, Math.abs(u)) || next() < ramp(145, 280, d)) continue;
      const patch = density(x / 59, y / 59) + 0.34 * density(x / 17, y / 17);
      const type = next() + 0.84 * patch;
      const model = type < 0.24 ? 'localSilver' : type < 0.72 ? 'localPinetop' : 'localCrown';
      const width = (0.61 + next() * 0.52) * (0.4 + 0.6 * ramp(0, 10, observed));
      tiles.plant(model, [x, y, ground(x, y) - 0.12], next() * 2 * Math.PI, [width, width, (observed + 0.12) / top[model]]);
    }
  }
  // The sparse upper beach gives way to drifts of straw and greener marram.
  for (let u = -1450; u < 1450; u += 2.2) {
    const { baltic } = coast(u), edge = baltic - beachWidth(u, baltic);
    for (let d = -6; d < 39; d += 2.2) {
      const [x, y] = place(u + 2.2 * next(), edge - d - 2.2 * next());
      const patch = density(x / 7, y / 8), depth = duneEdge(d, patches(x / 23, y / 23), patches(x / 7, y / 7));
      if (next() > (0.6 + patch) * ramp(-3, 14, depth) || !land.clear.free(x, y, 1)) continue;
      const size = 0.66 + next() * 1.04;
      const model = depth + 24 * patch < 16 ? 'localTuft' : next() < 0.33 + patch ? 'localSedge' : 'localMarram';
      tiles.plant(model, [x, y, ground(x, y) - 0.12], next() * 2 * Math.PI, [size, size, size]);
    }
  }
}

export function peninsula(kit) {
  const land = cover(kit), tiles = new kit.Tiles(500), trees = vegetation(kit);
  const patches = kit.noise(232), surface = terrain(tiles, land, patches);
  forest(tiles, land, kit, trees.models, patches);
  const materials = Object.fromEntries(Object.entries(groundColors).map(([id, color]) =>
    [id, { color, roughness: id === 'localWash' ? 0.42 : 0.87, metallic: 0 }]));
  const finishes = {
    localSand: 'grain', localWash: 'grain', localStraw: 'meadow', localGrass: 'grass', localMarsh: 'wetland',
    localFloor: 'forestFloor', localYard: 'concrete', localWall: 'weatheredConcrete', localTrunk: 'bark',
  };
  const port = harbour(kit, tiles, ground, land.clear);
  const shore = beach(kit, tiles, { along, place, section, coast, beachWidth, ground }, land.clear);
  return {
    materials: { ...materials, ...port.materials, ...shore.materials },
    finishes: { ...finishes, ...port.finishes, ...shore.finishes },
    models: { ...trees.models, ...port.models, ...shore.models },
    cards: trees.cards, tiles: [...surface, ...tiles.list('peninsula')],
  };
}
