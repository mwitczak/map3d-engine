import { part } from './shape.js';

const TURN = Math.PI * 2;

/** One finish or card style for several materials, as entries for `Object.fromEntries`. */
export const finish = (kind, ids) => ids.map(id => [id, kind]);

/**
 * A model from parts and nested lists of parts. Empty values are left out, so
 * that an optional part can be written as `material && part(...)`.
 */
export function model(parts, { distant } = {}) {
  const list = [parts].flat(Infinity).filter(Boolean);
  if (!list.length) throw new RangeError('A model needs at least one part');
  return distant ? { parts: list, distant } : { parts: list };
}

/** The same parts moved by local metres. Rings of repeated parts are written out when they leave the axis. */
export function moved(parts, [x, y, z]) {
  return parts.flatMap(p => Array.from({ length: x || y ? p.repeat : 1 }, (_, i) => {
    // A part turns around the origin of its model, so its centre lies in the turned frame.
    const yaw = p.yaw + (x || y ? TURN * i / p.repeat : 0), c = Math.cos(yaw), s = Math.sin(yaw);
    return { ...p, yaw, repeat: x || y ? 1 : p.repeat, center: [p.center[0] + x * c + y * s, p.center[1] - x * s + y * c, p.center[2] + z] };
  }));
}

/** A round part that lies across the model, along X, such as a wheel. */
export const axle = (material, center, diameter, width, extra = {}) =>
  part('frustum', material, center, [diameter, diameter, width], { tilt: Math.PI / 2, ...extra });

/** A round part that lies along the model, along Y, such as a boiler. `size` is width, length and height. */
export const barrel = (material, [x, y, z], [w, l, h], extra = {}) =>
  part('frustum', material, [y, -x, z], [h, w, l], { yaw: Math.PI / 2, tilt: Math.PI / 2, ...extra });

/** A bird with spread wings that flies along +Y. Scale the actor in Z to flap them. */
export function bird({ body, wing = body, tip, span = 2.2, length = 0.9 }) {
  const w = span / 2;
  return model([
    part('crown', body, [0, 0, 0], [length * 0.29, length, length * 0.27]),
    [-1, 1].map(k => [
      part('box', wing, [k * w / 2, 0, w * 0.11], [w, length * 0.38, 0.04], { tilt: k * -0.22 }),
      tip && part('box', tip, [k * w * 0.97, 0, w * 0.215], [w * 0.2, length * 0.26, 0.045], { tilt: k * -0.22 }),
    ]),
  ]);
}

/** A slim mast grounded at `z = 0`, with optional arms along `+X`, stays and a lamp on top. */
export function mast({ pole, brace = pole, lamp, height = 12, width = 0.24, arm = 0, arms = 1 }) {
  return model([
    part('frustum', pole, [0, 0, height / 2], [width, width, height], { taper: 0.6 }),
    part('frustum', brace, [0, 0, 0.15], [width * 2, width * 2, 0.3], { taper: 0.8 }),
    arm > 0 && Array.from({ length: arms }, (_, i) =>
      part('box', brace, [arm / 2, 0, height * (0.96 - i * 0.1)], [arm, width * 0.45, width * 0.45])),
    lamp && part('crown', lamp, [0, 0, height + width * 0.6], [width * 1.6, width * 1.6, width * 1.6], { fixedColor: true }),
  ]);
}

/**
 * A round tower grounded at `z = 0`. `bands` are wall materials that repeat from
 * the bottom up. A `lamp` puts a lantern room below the roof.
 */
export function tower({ bands, roof, gallery = roof, lamp, height = 16, width = 4, rows = 5, taper = 0.62 }) {
  const cap = width * 0.36, room = lamp ? width * 0.32 : 0, wall = height - cap - room, row = wall / rows;
  const wide = i => width * (1 - (1 - taper) * i / rows), top = width * taper;
  return model([
    Array.from({ length: rows }, (_, i) =>
      part('frustum', bands[i % bands.length], [0, 0, row * (i + 0.5)], [wide(i), wide(i), row], { taper: wide(i + 1) / wide(i) })),
    part('frustum', gallery, [0, 0, wall - 0.12], [top * 1.3, top * 1.3, 0.24]),
    lamp && part('frustum', lamp, [0, 0, wall + room / 2], [top * 0.7, top * 0.7, room], { fixedColor: true }),
    part('frustum', roof, [0, 0, height - cap / 2], [top * 1.08, top * 1.08, cap], { taper: 0.08 }),
  ]);
}

/** A small house with a hipped roof, grounded at `z = 0`, with its door facing `-Y`. `height` includes the roof. */
export function hut({ wall, roof, door, window, chimney, width = 6, depth = 4.6, height = 4.4, pitch = 0.42 }) {
  const rise = height * pitch, tall = height - rise;
  return model([
    part('box', wall, [0, 0, tall / 2], [width, depth, tall]),
    part('taperedBox', roof, [0, 0, tall + rise / 2], [width + 0.7, depth + 0.7, rise], { taper: 0.12 }),
    door && part('box', door, [0, -depth / 2, Math.min(1, tall * 0.42)], [0.95, 0.1, Math.min(2, tall * 0.84)]),
    window && [-1, 1].flatMap(k => [
      part('box', window, [k * width * 0.31, -depth / 2, tall * 0.56], [width * 0.15, 0.08, tall * 0.38]),
      part('box', window, [k * width / 2, 0, tall * 0.56], [0.08, depth * 0.22, tall * 0.38]),
    ]),
    chimney && part('box', chimney, [width * 0.2, depth * 0.08, height - rise * 0.35], [0.55, 0.55, rise * 0.7]),
  ]);
}
