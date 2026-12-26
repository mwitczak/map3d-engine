import { mix, part, random } from './shape.js';

const TURN = Math.PI * 2;

/** One value per season. */
export const year = (spring, summer, autumn, winter) => ({ spring, summer, autumn, winter });
const even = () => [1, 1, 1];

/** Card style of a tree that takes on the `turned` colours in autumn and is bare in winter. */
export const deciduous = (turned, { turning = 0.75, shed = 0.4, spring = [1.75, 1.5, 0.75], twigs = [0.13, 0.105, 0.085] } = {}) => ({
  shape: 'spray', staggered: 1, accent: twigs, tint: year(spring, even(), even(), even()),
  turned, turning: year(0, 0, turning, 1), bare: year(0, 0, shed, 1), variation: 1,
});

/** Card style that keeps its needles and only looks colder in winter. */
export const evergreen = (winter = [0.82, 0.88, 1]) => ({ shape: 'branch', tint: year(even(), even(), even(), winter), variation: 1 });

/** Card style of upright blades that dry to `straw` and stay so until the new ones grow. */
export const reeds = (straw = [[0.46, 0.34, 0.16], [0.6, 0.48, 0.27]], plumes = [0.17, 0.1, 0.06]) => ({
  shape: 'blades', accent: plumes, turned: straw, turning: year(0.7, 0, 0.85, 1), variation: 1,
});

/** A round branch between two places. It gets thinner towards its end. */
function limb(bark, a, b, thick) {
  const [x, y, z] = b.map((v, i) => v - a[i]), [mx, my, mz] = b.map((v, i) => (v + a[i]) / 2);
  const across = Math.hypot(x, y), yaw = Math.atan2(y, x), c = Math.cos(yaw), s = Math.sin(yaw);
  return part('stem', bark, [mx * c + my * s, my * c - mx * s, mz], [thick, thick, Math.hypot(across, z)], { yaw, tilt: Math.atan2(across, z), taper: 0.25, sides: 6 });
}

/**
 * A trunk that ends in a point at `top`. Its foot spreads out, so that it does not stand on the ground like a
 * post, and goes deep enough for a slope.
 */
const trunk = (bark, thick, top) =>
  part('stem', bark, [0, 0, (top - 0.8) / 2], [thick, thick, top + 0.8], { taper: 0, sides: 12, flare: 0.4 });

/** The place on the nearest of several `[from, to, first, last]` lines, which only count between two shares of their length. */
function nearest(lines, at) {
  let best, least = Infinity;
  for (const [a, b, first, last] of lines) {
    const along = b.map((v, i) => v - a[i]), square = along.reduce((s, v) => s + v * v, 0);
    const share = Math.min(last, Math.max(first, along.reduce((s, v, i) => s + v * (at[i] - a[i]), 0) / square));
    const place = a.map((v, i) => v + along[i] * share), away = Math.hypot(...place.map((v, i) => v - at[i]));
    if (away < least) { least = away; best = place; }
  }
  return best;
}

/**
 * A deciduous tree. Its leaf sprays spread over a few overlapping globes, which
 * gives an uneven outline. `low` is the share of the height below the crown.
 * Branches lead from the trunk into the globes and every spray grows out of the wood,
 * so the tree still reads without leaves. With no `branches` the sprays stay free.
 */
export function broadleafTree(seed, { bark, leaves, height = 20, width, low, sprays, size, thick = 0.5, branches = 4 }) {
  const next = random(seed);
  const radius = width / 2, middle = height * (1 + low) / 2, tall = height * (1 - low) / 2;
  const steep = Array.from({ length: branches }, () => [next(), next()]);
  const globes = Array.from({ length: 7 }, (_, i) => {
    const yaw = i * 2.4 + next() * 0.8, out = i === 0 ? 0 : radius * (0.4 + 0.2 * next());
    return [Math.cos(yaw) * out, Math.sin(yaw) * out, i === 0 ? tall * 0.42 : tall * (0.75 * next() - 0.5), radius * (0.48 + 0.14 * next())];
  });
  const parts = [trunk(bark, thick, 0.72 * height)];
  const limbs = [];
  steep.forEach(([reach, rise], i) => {
    const [x, y, z, r] = globes[1 + i % 6], far = 1.1 + 0.2 * reach, top = middle + z + 0.15 * r;
    const start = Math.min(0.62 * height, Math.max(0.75 * low * height, 0.12 * height, top - (1.1 + 0.8 * rise) * far * Math.hypot(x, y)));
    limbs.push([[0, 0, start], [x * far, y * far, top]]);
    parts.push(limb(bark, ...limbs[i], thick * 0.3));
  });
  for (let i = 0; i < sprays; i++) {
    const [gx, gy, gz, r] = globes[i % globes.length];
    const up = 1 - 2 * ((i * 0.618 + 0.2 * next()) % 1) * 0.86, turn = i * 2.4 + next(), flat = Math.sqrt(1 - up * up);
    // One spray in four fills the middle of its globe, the others close the crown around it.
    const out = i % 8 < 2 ? 0.45 * r : 0.9 * r;
    let x = gx + Math.cos(turn) * flat * out, y = gy + Math.sin(turn) * flat * out;
    let z = middle + gz + up * out - 0.08 * r;
    const yaw = Math.atan2(y, x) + (next() - 0.5) * 1.3, c = Math.cos(yaw), s = Math.sin(yaw);
    const spread = size * (0.8 + 0.5 * next()), lean = next() - 0.5;
    // The twigs of a card start at its inner edge. They rise at the sides of the crown and lie flatter over and under it.
    const tilt = up > 0.75 ? 0.4 * lean + 0.3 : up < -0.45 ? 0.7 * lean - 0.55 : -0.95 - 0.8 * lean;
    if (branches > 0) {
      const level = Math.cos(tilt) * spread / 2, half = [c * level, s * level, -Math.sin(tilt) * spread / 2];
      // Not every spray may sit on the very tip of its branch.
      const last = 0.7 + 0.3 * ((i * 0.382) % 1);
      const foot = nearest([[[0, 0, 0], [0, 0, 0.72 * height], 0.65, last], ...limbs.map(l => [...l, 0.3, last])], [x - half[0], y - half[1], z - half[2]]);
      [x, y, z] = foot.map((v, k) => v + half[k]);
    }
    parts.push(part('card', leaves, [x * c + y * s, y * c - x * s, Math.min(z, height - spread * 0.3)], [spread, spread, 1],
      { yaw, tilt }));
  }
  return { parts };
}

/**
 * The same plant with fewer and larger cards, for the distance. Every nth card
 * keeps the outline, because the generators go round a crown in turn. `trunk`
 * keeps a solid trunk instead of two crossed cards.
 */
export function lighter(model, { every, grow, trunk = false }) {
  const [stem] = model.parts.filter(p => p.shape !== 'card'), cards = model.parts.filter(p => p.shape === 'card');
  const top = Math.max(...cards.map(p => p.center[2] + 0.3 * p.size[0]));
  const thin = stem && (trunk ? { ...stem, shape: 'stem', sides: 6, flare: 0, size: [stem.size[0] * 0.85, stem.size[1] * 0.85, stem.size[2]] }
    : part('card', stem.material, stem.center, [stem.size[2], stem.size[0] * 0.8, 1], { yaw: 0.4, tilt: TURN / 4, repeat: 2 }));
  return { parts: [
    ...(thin ? [thin] : []),
    ...cards.filter((_, i) => i % every === 0).map(p => ({ ...p,
      center: [p.center[0] * 0.92, p.center[1] * 0.92, Math.min(p.center[2], top - p.size[0] * grow * 0.22)],
      size: [p.size[0] * grow, p.size[1] * grow, 1] })),
  ] };
}

/**
 * Give trees their stand-ins for the distance. Each step names the distance in
 * metres from which it is used and how `lighter` thins the tree out for it.
 */
export function withDistance(trees, steps) {
  return Object.fromEntries(Object.entries(trees).flatMap(([id, tree]) => {
    const name = i => i === 0 ? id : `${id}/${i}`;
    return [tree, ...steps.map(step => lighter(tree, step))].map((model, i) =>
      [name(i), i < steps.length ? { ...model, distant: { model: name(i + 1), from: steps[i].from } } : model]);
  }));
}

/** Whorls of drooping branches. A `round` crown suits a pine, which keeps its branches near the top. */
export function coniferTree(seed, { bark, needles, height = 20, width, low, whorls, each, thick = 0.45, round = false }) {
  const next = random(seed);
  const parts = [trunk(bark, thick, height * 0.96)];
  for (let i = 0; i < whorls; i++) {
    const t = whorls > 1 ? i / (whorls - 1) : 0;
    const shape = round ? Math.sqrt(Math.max(0.1, 1 - (t * 1.5 - 0.55) ** 2)) : 1 - t * 0.9;
    const reach = width / 2 * shape * (0.85 + 0.3 * next());
    for (let k = 0; k < each; k++) {
      const long = reach * (0.8 + 0.4 * next()), droop = round ? -0.25 + 0.5 * next() : 0.28 + 0.25 * next();
      parts.push(part('card', needles, [long * 0.5, 0, height * mix(low, 0.97, t) + (next() - 0.5) * 0.035 * height],
        [long * 1.15, long * (round ? 1.05 : 0.85), 1], { yaw: k * TURN / each + i * 1.1 + next() * 0.5, tilt: droop }));
      if (round && k % 2 === 0) parts.push(part('card', needles, [long * 0.45, 0, height * mix(low, 0.97, t) + 0.3],
        [long * 0.8, long * 0.9, 1], { yaw: k * TURN / each + i * 1.1, tilt: 1.2 }));
    }
  }
  if (!round) for (const yaw of [0, TURN / 4]) parts.push(part('card', needles, [0, 0, height * 0.94], [2.2, 0.9, 1], { yaw, tilt: TURN / 4 }));
  return { parts };
}

/** Undergrowth without a trunk, wide and close to the ground. */
export function shrub(seed, leaves) {
  const next = random(seed), parts = [];
  for (let i = 0; i < 13; i++) {
    const yaw = i * 2.4, out = 1.9 * Math.sqrt((i + 0.3) / 13);
    parts.push(part('card', leaves, [out, 0, 0.9 + 1.7 * next() * (1 - out / 3)], [2.1, 2.1, 1], { yaw, tilt: 0.35 + 0.9 * next() }));
  }
  return { parts };
}

/** Several distant trees in one model: upright cards that cross and one lying over the top. */
export function grove(seed, { leaves, count, spread, height = 20, light = false }) {
  const next = random(seed), parts = [];
  for (let i = 0; i < count; i++) {
    const turn = i * 2.4, out = spread * Math.sqrt((i + 0.4) / count), wide = 9 + 4 * next(), tall = height * (0.68 + 0.36 * next());
    const yaw = next() * TURN, at = [Math.cos(turn) * out, Math.sin(turn) * out];
    const c = Math.cos(yaw), s = Math.sin(yaw), x = at[0] * c + at[1] * s, y = at[1] * c - at[0] * s;
    parts.push(part('card', leaves, [x, y, tall * 0.55], [tall * 0.95, wide, 1], { yaw, tilt: -TURN / 4 }));
    if (!light) parts.push(part('card', leaves, [y, -x, tall * 0.55], [tall * 0.95, wide, 1], { yaw: yaw + TURN / 4, tilt: -TURN / 4 }));
    parts.push(part('card', leaves, [x, y, tall * 0.76], [wide * 1.1, wide * 1.1, 1], { yaw, tilt: 0.25 }));
  }
  return { parts };
}

/** Crossed upright cards for reeds, tall grass or crops. */
export const clump = (material, wide, tall, count = 3) => ({ parts: Array.from({ length: count }, (_, i) =>
  part('card', material, [0, (i - (count - 1) / 2) * 0.25 * wide, tall / 2], [tall, wide, 1], { yaw: i * TURN / 6 + 0.3, tilt: TURN / 4 })) });

/** How far from the camera low plants stand, in metres. */
const REACH = 35;

/** One blade or narrow leaf. It grows from `at`, leans `over` metres towards `yaw` and is widest at `taper` times its foot. */
const blade = (material, at, yaw, over, wide, tall, taper = 0.8) => {
  const c = Math.cos(yaw), s = Math.sin(yaw);
  return part('blade', material, [at[0] * c + at[1] * s, at[1] * c - at[0] * s, at[2]], [Math.max(over, 0.001), wide, tall], { yaw, taper });
};

/**
 * A patch of grass, for the ground close to the camera. Give it the `material` of the ground with the finish `grass`,
 * so that it grows out of it in the same colour. Tufts of several blades stand over the whole patch, and between
 * them single ones. The blades sink into the ground towards `reach` metres from the camera, so patches need no other
 * model for the distance.
 */
export function turf(seed, material, { radius = 0.95, blades = 420, tall = [0.09, 0.27], wide = 0.017, reach = REACH } = {}) {
  const next = random(seed), parts = [], tufts = Math.max(1, Math.round(blades / 12));
  for (let i = 0; i < blades; i++) {
    const own = i % 12 < 9, k = own ? i % tufts : i;
    // Tufts lie on a spiral, which fills a disc evenly without rows.
    const out = radius * Math.sqrt((k + 0.5) / (own ? tufts : blades)), turn = k * 2.4 + seed, yaw = next() * TURN;
    const near = own ? 0.09 * next() : 0, high = mix(tall[0], tall[1], next() * (own ? 1 : 0.6));
    parts.push(blade(material, [Math.cos(turn) * out + Math.cos(yaw) * near, Math.sin(turn) * out + Math.sin(yaw) * near, -0.03], yaw,
      high * (0.15 + 0.7 * next()), wide * (0.7 + 0.6 * next()), high + 0.03, 0));
  }
  return { parts, reach };
}

/** A clump of uncut grass with ears that stand above it. `ears` is their material. */
export function tallGrass(seed, material, { ears = material, tall = 0.75, wide = 0.45, stems = 9, blades = 34, reach = REACH } = {}) {
  const next = random(seed), parts = [];
  for (let i = 0; i < blades; i++) {
    const yaw = i * 2.4 + next(), out = 0.3 * wide * Math.sqrt(next()), high = tall * (0.4 + 0.45 * next());
    parts.push(blade(material, [Math.cos(yaw) * out, Math.sin(yaw) * out, -0.05], yaw, high * (0.3 + 0.6 * next()), 0.014, high + 0.05));
  }
  for (let i = 0; i < stems; i++) {
    const yaw = i * 2.4 + 2 * next(), out = 0.22 * wide * Math.sqrt(next()), high = tall * (0.75 + 0.35 * next()), over = high * (0.08 + 0.16 * next());
    const [x, y] = [Math.cos(yaw) * out, Math.sin(yaw) * out];
    parts.push(blade(material, [x, y, -0.05], yaw, over, 0.007, high + 0.05, 1));
    parts.push(blade(ears, [x + Math.cos(yaw) * over * 0.8, y + Math.sin(yaw) * over * 0.8, high * 0.9], yaw, 0.05, 0.007, 0.2 * tall, 3.2));
  }
  return { parts, reach };
}

/**
 * A patch of an uncut meadow: grass in tufts, dry stalks with ears, leafy herbs, flat flower heads and upright seed spikes. Give it the
 * `material` of the ground, and mix a few of these with other counts, so that dry, green and flowering places lie side by side.
 */
export function meadow(seed, material, {
  straw = material, leaves = material, flowers = material, seeds = material,
  radius = 1.35, tall = 0.7, blades = 120, stalks = 24, herbs = 5, heads = 0, spikes = 0, reach = REACH,
} = {}) {
  const next = random(seed), parts = [], tufts = Math.max(1, Math.round(blades / 7));
  const place = (k, count) => {
    const out = radius * Math.sqrt((k + 0.2 + 0.6 * next()) / count), turn = k * 2.4 + seed + 0.6 * next();
    return [Math.cos(turn) * out, Math.sin(turn) * out];
  };
  const middles = Array.from({ length: tufts }, (_, k) => place(k, tufts));
  for (let i = 0; i < blades; i++) {
    const [x, y] = middles[i % tufts], yaw = next() * TURN, near = 0.12 * next(), high = tall * (0.3 + 0.42 * next());
    parts.push(blade(material, [x + Math.cos(yaw) * near, y + Math.sin(yaw) * near, -0.05], yaw, high * (0.12 + 0.55 * next()), 0.012 + 0.009 * next(), high + 0.05, 0));
  }
  /** A stem from the ground and the place of its top. */
  const stem = (kind, [x, y], high, lean) => {
    const yaw = next() * TURN, over = high * lean * next();
    parts.push(blade(kind, [x, y, -0.05], yaw, over, 0.009, high + 0.05, 0));
    return { x: x + Math.cos(yaw) * over, y: y + Math.sin(yaw) * over, high, yaw };
  };
  for (let i = 0; i < stalks; i++) {
    const top = stem(straw, place(i, stalks), tall * (0.75 + 0.45 * next()), 0.3), long = tall * (0.12 + 0.12 * next());
    parts.push(blade(straw, [top.x, top.y, top.high - 0.35 * long], top.yaw, 0.3 * long, 0.011, long, 0));
  }
  for (let i = 0; i < herbs; i++) {
    const { x, y, high } = stem(leaves, place(i, herbs), tall * (0.45 + 0.4 * next()), 0.15), turn = next() * TURN;
    for (let k = 0; k < 11; k++) {
      const up = (k + 0.5) / 11, long = (0.13 - 0.07 * up) * (0.8 + 0.5 * next());
      parts.push(blade(leaves, [x, y, high * up], turn + k * 2.4, long, 0.36 * long, long * (0.3 + 0.7 * up), 0));
    }
  }
  for (let i = 0; i < heads; i++) {
    const { x, y, high } = stem(leaves, place(i, heads), tall * (0.8 + 0.4 * next()), 0.2), wide = 0.032 + 0.02 * next(), turn = next() * TURN;
    for (let k = 0; k < 6; k++) parts.push(blade(flowers, [x, y, high - 0.01], turn + k * TURN / 6, wide, 1.1 * wide, 0.012 + 0.016 * next(), 0));
  }
  for (let i = 0; i < spikes; i++) {
    const { x, y, high } = stem(seeds, place(i, spikes), tall * (0.8 + 0.4 * next()), 0.1);
    for (let k = 0; k < 9; k++) parts.push(blade(seeds, [x, y, high * (0.5 + 0.055 * k)], k * 2.4, 0.045 - 0.003 * k, 0.03, 0.07, 0));
  }
  return { parts, reach };
}

/** Broad leaves around a few stalks, like dock and nettles by the roadside. */
export function weeds(seed, material, { tall = 0.5, wide = 0.5, stalks = 4, leaves = 9, reach = REACH } = {}) {
  const next = random(seed), parts = [];
  for (let i = 0; i < stalks; i++) {
    const turn = i * 2.4 + next(), out = 0.32 * wide * Math.sqrt((i + 0.2) / stalks), high = tall * (0.65 + 0.45 * next());
    const [x, y] = [Math.cos(turn) * out, Math.sin(turn) * out], lean = 0.12 * high;
    parts.push(blade(material, [x, y, -0.05], turn, lean, 0.014, high + 0.05, 0.9));
    for (let k = 0; k < leaves; k++) {
      // Leaves go round the stalk. The lowest are the longest and hang the most.
      const up = (k + 0.3) / leaves, long = 0.42 * wide * (1.1 - 0.75 * up) * (0.8 + 0.4 * next());
      parts.push(blade(material, [x + Math.cos(turn) * lean * up * up, y + Math.sin(turn) * lean * up * up, high * up], turn + k * 2.4 + 0.5 * next(), long, 0.2 * long, long * (0.25 + 0.5 * up), 2.1));
    }
  }
  return { parts, reach };
}

/** Fronds that rise from one root and hang over, each with leaflets on both sides. */
export function fern(seed, material, { tall = 0.55, wide = 1.1, fronds = 8, leaflets = 7, reach = REACH } = {}) {
  const next = random(seed), parts = [];
  for (let i = 0; i < fronds; i++) {
    const yaw = i * TURN / fronds + 0.5 * next(), c = Math.cos(yaw), s = Math.sin(yaw), far = 0.5 * wide * (0.75 + 0.35 * next()), high = tall * (0.75 + 0.35 * next());
    // The stalk of a frond climbs and then bends down to its tip.
    const along = t => [c * far * t, s * far * t, high * (1.9 * t - 1.25 * t * t)];
    parts.push(blade(material, [0, 0, -0.05], yaw, far * 0.5, 0.012, high * 0.66 + 0.05, 0.9));
    for (let k = 0; k < leaflets; k++) for (const side of [-1, 1]) {
      const t = 0.25 + 0.75 * k / leaflets, long = 0.34 * far * (1.12 - t) + 0.03;
      parts.push(blade(material, along(t), yaw + side * (1.25 - 0.45 * t), long, 0.34 * long, 0.12 * long + 0.004, 1.5));
    }
    parts.push(blade(material, along(0.95), yaw, 0.12 * far, 0.05 * far, 0.004, 1.4));
  }
  return { parts, reach };
}

/** A low tangle of leaves, for brambles and ivy at the foot of trees and hedges. */
export function bramble(seed, material, { tall = 0.45, wide = 1.5, leaves = 84, reach = REACH } = {}) {
  const next = random(seed), parts = [];
  for (let i = 0; i < leaves; i++) {
    const turn = i * 2.4, out = Math.sqrt((i + 0.5) / leaves), yaw = turn + (next() - 0.5) * 2.4, long = 0.1 + 0.07 * next();
    const up = tall * Math.sqrt(1 - 0.94 * out * out) * (i % 3 ? 0.75 + 0.35 * next() : 0.5 * next());
    parts.push(blade(material, [Math.cos(turn) * out * wide / 2, Math.sin(turn) * out * wide / 2, up], yaw, long, 0.42 * long, long * (0.7 * next() - 0.05) + 0.01, 1.9));
  }
  return { parts, reach };
}

/** Angles that lean a plant with the ground, for the `tilt` of an instance. `ground` gives the height of a place. */
export function leaning(ground, x, y, yaw, step = 0.5) {
  const c = Math.cos(yaw) * step, s = Math.sin(yaw) * step;
  const ahead = (ground(x + c, y + s) - ground(x - c, y - s)) / (2 * step), left = (ground(x - s, y + c) - ground(x + s, y - c)) / (2 * step);
  const over = Math.atan(ahead);
  return [Math.atan(left * Math.cos(over)), -over];
}
