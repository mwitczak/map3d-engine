// Grows one plant from a recipe: its wood as tapered pieces and the places where its sprays sit.
import { TAU, add, angle, clamp, cos, cross, curve, dot, long, mix, random, sin, sub, unit } from './math.mjs';

const heading = (turn, rise) => [cos(turn) * cos(rise), sin(turn) * cos(rise), sin(rise)];

/** A bough in even steps. `bend` turns it upwards over its length, in turns, and `wander` tells how far it strays. */
function bough(out, a, turn, rise, length, radius, bend, steps, next, limb, wander = 1) {
  const nodes = [{ at: a, r: radius }];
  let [t, e] = [turn, rise];
  for (let i = 0; i < steps; i++) {
    t += (next() - 0.5) * 0.05 * wander;
    e += bend / steps + (next() - 0.5) * 0.03 * wander;
    e = clamp(e, -0.22, 0.24);
    const last = nodes.at(-1), r = radius * mix(1, 0.3, (i + 1) / steps);
    nodes.push({ at: add(last.at, heading(t, e), length / steps), r });
    out.push({ a: last.at, b: nodes.at(-1).at, ra: last.r, rb: r, limb });
  }
  return { nodes, turn: t, rise: e };
}
const along = ({ nodes }, t) => {
  const f = clamp(t, 0, 0.9999) * (nodes.length - 1), i = Math.floor(f);
  return { at: nodes[i].at.map((v, k) => mix(v, nodes[i + 1].at[k], f - i)), r: mix(nodes[i].r, nodes[i + 1].r, f - i), dir: unit(sub(nodes[i + 1].at, nodes[i].at)) };
};

function tree(r) {
  const next = random(r.seed), H = r.height, wood = [], tips = [];
  const { base, radius, profile } = r.crown, low = base * H;
  // The trunk stands straight up to its first bend.
  const bend = [0, 0, r.trunk.bend * H], top = [r.trunk.lean * H, r.trunk.lean * 0.6 * H, r.trunk.top * H];
  const [r0, r1] = [r.trunk.radius, r.trunk.radius * mix(1, 0.25, r.trunk.bend)];
  const trunk = [{ a: [0, 0, 0], b: bend, ra: r0, rb: r1, trunk: true }, { a: bend, b: top, ra: r1, rb: r0 * 0.12, trunk: true }];
  const spine = z => { const s = z < bend[2] ? trunk[0] : trunk[1], t = clamp((z - s.a[2]) / (s.b[2] - s.a[2]), 0, 1); return { at: s.a.map((v, i) => mix(v, s.b[i], t)), r: mix(s.ra, s.rb, t) }; };
  // Sprays of a pointed crown get smaller with it.
  const slim = h => mix(1, curve(profile, h), r.tips.slim ?? 0);
  const { count, rise, bend: up, twigs, wander } = r.limbs;
  // A trunk may split into stems of its own, which carry the limbs together with it.
  const { count: split = 0, ...fork } = r.forks ?? {}, stems = [], first = next();
  for (let k = 0; k < split; k++) {
    const from = spine(H * mix(fork.from[0], fork.from[1], next())), turn = first + (k + 0.5 * next()) / split;
    const end = add(heading(turn, 0).map(v => v * radius * mix(fork.reach[0], fork.reach[1], next())), [0, 0, H * mix(fork.top[0], fork.top[1], next())]), way = sub(end, [from.at[0], from.at[1], from.at[2]]);
    stems.push(bough(wood, from.at, turn, angle(way[2], Math.sqrt(way[0] ** 2 + way[1] ** 2)) / TAU - fork.bend / 2, long(way), from.r * fork.thick, fork.bend, 4, next, 1000 + k, wander));
  }
  /** Where a limb towards some side starts: on the trunk or on the stem that leans the same way. */
  const host = (z, turn) => {
    let best = { ...spine(z), away: 0.55 };
    for (const s of stems) for (let t = 0.3; t < 1; t += 0.1) {
      const p = along(s, t), d = Math.abs(p.at[2] - z) / H * 6 + (1 - dot(unit([p.at[0], p.at[1], 0], [1, 0, 0]), heading(turn, 0))) * 0.5;
      if (d < best.away) best = { ...p, away: d };
    }
    return best;
  };
  for (let i = 0; i < count; i++) {
    const h = (i + 0.6 * next()) / count, z = mix(low, r.trunk.top * H * 0.98, h), turn = i * 0.381966 + (next() - 0.5) * 0.12, from = split ? host(z, turn) : spine(z);
    const out = split ? Math.max(0, dot(from.at, heading(turn, 0))) : 0, reach = radius * curve(profile, h) * mix(1 - r.limbs.uneven, 1, next()) - out * 0.85;
    if (reach < 0.3) continue;
    const thick = Math.min(from.r * 0.7, r.limbs.thick * (0.35 + 0.65 * reach / radius));
    const limb = bough(wood, from.at, turn, mix(rise[0], rise[1], h) + (next() - 0.5) * 0.05, reach, thick, up, 4, next, i, wander);
    for (let k = 0; k < twigs.count; k++) {
      const t = mix(twigs.from, 1, (k + next()) / twigs.count), p = along(limb, t), side = k % 2 ? 1 : -1;
      const length = twigs.length * (0.6 + 0.7 * next()) * mix(1, 0.7, h);
      const part = bough(wood, p.at, limb.turn + side * twigs.spread * (0.4 + next()) * (1.1 - 0.7 * t), limb.rise + twigs.rise + (next() - 0.4) * 0.1, length, Math.max(0.012, p.r * 0.5), twigs.bend, 3, next, i);
      for (let m = 0; m < twigs.tips; m++) {
        const q = along(part, mix(0.35, 1, (m + 1) / twigs.tips)), s = m % 2 ? 1 : -1;
        const dir = unit(add(add(q.dir, cross(q.dir, [0, 0, 1]), s * 0.5 * next()), r.tips.pull));
        tips.push({ at: q.at, dir, size: mix(r.tips.size[0], r.tips.size[1], next()) * slim(h) });
      }
    }
  }
  // The leader ends in sprays as well.
  for (let m = 0; m < 5; m++) tips.push({ at: spine(H * (r.trunk.top - 0.03 * m)).at, dir: unit(add(heading(m * 0.381966, 0.08), [0, 0, 0.8])), size: r.tips.size[0] * slim(1) });
  // Dead stubs below the crown.
  for (let i = 0; i < (r.stubs ?? 0); i++) { const s = spine(low * mix(0.62, 1, next())); bough(wood, s.at, next(), 0.02, radius * 0.22 * (0.5 + next()), 0.03, 0, 1, next, -1); }
  return { trunk, wood, tips };
}

/** A bush that grows from many stems at its foot. */
function bush(r) {
  const next = random(r.seed), H = r.height, [X, Y] = r.half, wood = [], tips = [];
  for (let i = 0; i < r.stems; i++) {
    const at = [mix(-X, X, (i + next()) / r.stems) * 0.8, (next() - 0.5) * Y * 0.7, 0];
    for (let k = 0; k < 3; k++) bough(wood, at, next(), mix(0.16, 0.23, next()), H * mix(0.6, 0.95, next()), 0.022, 0.01, 3, next, i);
  }
  for (let i = 0; i < r.spraysCount; i++) {
    // Even over the upper shell, more loosely below.
    const turn = i * 0.381966, z = (i + 0.5) / r.spraysCount, out = Math.sqrt(1 - Math.max(0, 2 * z - 1) ** 2 * r.round);
    const rag = 1 + r.ragged * (next() - 0.6), c = cos(turn), s = sin(turn), box = Math.max(Math.abs(c), Math.abs(s)) ** r.square;
    const at = [X * c / box * out * rag * 0.85, Y * s / box * out * rag * 0.8, H * mix(0.05, 0.93, z) * (z > 0.7 ? rag : 1)];
    tips.push({ at, dir: unit([c * 0.7, s * 0.9, 0.35 + 0.9 * z + 0.3 * next()]), size: mix(r.tips.size[0], r.tips.size[1], next()) });
  }
  return { trunk: [], wood, tips };
}

/**
 * A piece of a hedge that goes on in the next one. Leaves grow on its outside alone, since nobody sees those within. `shell`
 * gives any number of places for them, even over both sides and the top.
 */
function hedge(r) {
  const next = random(r.seed), H = r.height, [X, Y] = r.half, wood = [];
  for (let i = 0; i < r.stems; i++) {
    const at = [mix(-X, X, (i + 0.2 + 0.6 * next()) / r.stems), (next() - 0.5) * Y * 0.5, 0];
    for (let k = 0; k < 3; k++) bough(wood, at, next(), mix(0.17, 0.24, next()), H * mix(0.6, 0.86, next()), 0.013, 0.01, 3, next, i);
  }
  const shell = (count, size) => {
    const out = [], next = random(r.seed + count), side = H * r.side, round = side * 2 + Y * 1.6;
    for (let i = 0; i < count; i++) {
      // Walk up one side, over the top and down the other, while the place along the hedge jumps evenly.
      const way = (i + 0.5) / count * round, across = way < side ? -1 : way > round - side ? 1 : mix(-0.8, 0.8, (way - side) / (Y * 1.6)), top = Math.abs(across) < 1;
      const z = top ? H * r.top : H * mix(r.low, r.top, (way < side ? way : round - way) / side), x = X * (2 * ((i * 0.618034 + 0.3) % 1) - 1);
      // Pieces repeat along a row, so what sticks out does so in the middle of them as well as at their ends.
      const rag = r.ragged * (next() - 0.6), belly = 1 - r.round * Math.max(0, z / H - 0.45) ** 2 * 2, lean = (next() - 0.5) * r.stray;
      const at = [x, across * Y * belly * (1 + rag), z * (1 + (top ? rag : 0))];
      const dir = top && i % 2 ? unit([lean < 0 ? -1 : 1, across * 0.5, 0.3]) : unit([lean, across * (top ? 0.4 : r.lean), 0.9]);
      out.push({ at, dir, size: mix(size[0], size[1], next()) });
    }
    return out;
  };
  return { trunk: [], wood, tips: shell(r.spraysCount, r.tips.size), shell };
}

export function grow(recipe) { return { hedge, bush }[recipe.habit]?.(recipe) ?? tree(recipe); }

/** The nearest middle for each tip after a few rounds. Starts from the tips that lie farthest apart. */
function groups(tips, count) {
  const away = (a, b) => dot(sub(a, b), sub(a, b));
  const middles = [tips.reduce((a, b) => (b.at[2] > a.at[2] ? b : a)).at];
  while (middles.length < Math.min(count, tips.length)) {
    let best = [-1];
    for (const t of tips) { const d = Math.min(...middles.map(m => away(m, t.at))); if (d > best[0]) best = [d, t.at]; }
    middles.push(best[1]);
  }
  let sets;
  for (let round = 0; round < 8; round++) {
    sets = middles.map(() => []);
    for (const t of tips) { let k = 0; for (let i = 1; i < middles.length; i++) if (away(middles[i], t.at) < away(middles[k], t.at)) k = i; sets[k].push(t); }
    sets.forEach((set, i) => { if (set.length) middles[i] = [0, 1, 2].map(k => set.reduce((s, t) => s + t.at[k], 0) / set.length); });
  }
  return sets.filter(s => s.length);
}

/** Two ways to lay a card on a twig: along it, and upright across the view. */
export function lying(at, dir, size) {
  const flat = unit([dir[0], dir[1], 0], [1, 0, 0]);
  return { at, x: dir, y: [-flat[1], flat[0], 0], size };
}
export function standing(at, dir, size, twist, down) {
  const flat = unit([dir[0], dir[1], 0], [1, 0, 0]), yaw = [flat[0] * cos(twist) - flat[1] * sin(twist), flat[0] * sin(twist) + flat[1] * cos(twist), 0];
  const lean = down ? -1 : 1, x = unit([yaw[0] * 0.3, yaw[1] * 0.3, lean]);
  return { at, x, y: [-yaw[1], yaw[0], 0], size };
}

/** Cards for whole groups of tips. `pairs` groups get a second card across the first. */
export function cards(plant, { groups: count, pairs, caps = 0 }, grow, hang) {
  const next = random(77), sets = groups(plant.tips, count);
  sets.sort((a, b) => b.length - a.length);
  // A few groups leave a hole over the trunk. Wide sprays close it for whoever looks down.
  const high = Math.max(...plant.tips.map(t => t.at[2])), deep = Math.min(...plant.tips.map(t => t.at[2]));
  const wide = Math.sqrt(plant.tips.reduce((s, t) => s + t.at[0] * t.at[0] + t.at[1] * t.at[1], 0) / plant.tips.length);
  const level = Array.from({ length: plant.trunk.length ? caps : 0 }, (_, i) => {
    // They fall outwards like the crown, or they would be plates to whoever looks from the side.
    const dir = heading(0.1 + i / caps, -0.13), z = mix(deep, high, 0.6 + 0.2 * (i % 2));
    return lying(add([0, 0, z], dir, wide * 0.5), dir, [wide * 1.2 * grow, wide * 1.3 * grow]);
  });
  return [...level, ...sets.flatMap((set, i) => {
    const middle = [0, 1, 2].map(k => set.reduce((s, t) => s + t.at[k] + t.dir[k] * t.size * 0.4, 0) / set.length);
    const dir = unit(set.reduce((s, t) => add(s, t.dir), [0, 0, 0]));
    const wide = Math.sqrt(set.reduce((s, t) => s + dot(sub(t.at, middle), sub(t.at, middle)), 0) / set.length);
    const size = (1.5 * wide + set.reduce((s, t) => s + t.size, 0) / set.length) * grow;
    const [a, b] = [() => lying(middle, dir, [size, size * 0.92]), () => standing(middle, dir, [size * 0.95, size], (next() - 0.5) * 0.4, hang && i % 3 > 0)];
    return i < pairs ? [a(), b()] : [i % 2 ? a() : b()];
  })];
}

/** Cards for a piece of hedge: one for each place on its outside. */
export const wall = (plant, count, size, grow) => plant.shell(count, size).map(t => {
  const wide = t.size * grow;
  return lying(add(t.at, t.dir, wide * 0.06), t.dir, [wide, wide * 1.15]);
});

/** Every tip with sprays of its own, for the pictures. */
export function detail(plant, grow, hang) {
  const next = random(78);
  return plant.tips.flatMap((t, i) => {
    const middle = add(t.at, t.dir, t.size * 0.4), size = t.size * grow;
    return [lying(middle, t.dir, [size, size * 0.9]), standing(middle, t.dir, [size * 0.9, size], next() - 0.5, hang && i % 3 > 0)];
  });
}

/** Straight pieces that stand for the thickest boughs. */
export function limbs(plant, [thick, thin]) {
  const byLimb = new Map();
  for (const w of plant.wood) if (w.limb >= 0) byLimb.set(w.limb, [...byLimb.get(w.limb) ?? [], w]);
  // The first four pieces of a limb belong to its main bough. Two chords follow its bend.
  const main = [...byLimb.values()].map(list => list.slice(0, 4)).filter(l => l.length > 1).sort((a, b) => b[0].ra * long(sub(b.at(-1).b, b[0].a)) - a[0].ra * long(sub(a.at(-1).b, a[0].a)));
  const chord = (list, from, to) => ({ a: list[from].a, b: list[to].b, ra: list[from].ra, rb: list[to].rb });
  const first = main.slice(0, thick).map(l => chord(l, 0, Math.min(1, l.length - 1)));
  const rest = [...main.slice(0, thick).filter(l => l.length > 2).map(l => chord(l, 2, l.length - 1)), ...main.slice(thick).map(l => chord(l, 0, Math.min(2, l.length - 1)))];
  return { thick: first, thin: rest.slice(0, thin) };
}
