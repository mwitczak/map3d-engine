import { axle, barrel, model } from './models.js';
import { part } from './shape.js';

// Vehicles head along +Y with their wheels on `z = 0`. Only the bodywork takes the tint of an actor.
const fixed = { fixedColor: true };
const box = (material, center, size) => part('box', material, center, size, fixed);
const wedge = (material, center, size, taper) => part('taperedBox', material, center, size, { ...fixed, taper });
const SIDES = [-1, 1];

const wheels = (material, rows, diameter, width, track) => rows.flatMap(y => SIDES.map(k =>
  axle(material, [k * (track - width) / 2, y, diameter / 2], diameter, width, fixed)));

/** Lamps at both ends of a body. Each kind is there only when it has a material. */
const lamps = ({ headlight, taillight, left, right }, { length, x, z, size: [w, h] }) => SIDES.flatMap(k => {
  const y = length / 2 - 0.03, turn = k < 0 ? left : right;
  return [
    headlight && box(headlight, [k * x, y, z], [w, 0.1, h]),
    taillight && box(taillight, [k * x, -y, z], [w, 0.1, h]),
    turn && SIDES.map(end => box(turn, [k * x, end * y, z - h * 0.8], [w * 0.8, 0.1, h * 0.5])),
  ];
});

/** Length, width and height, then the length, middle and taper of the cabin as shares of the car. */
const CARS = {
  hatchback: [4.05, 1.76, 1.48, 0.66, -0.13, 0.8],
  sedan: [4.7, 1.82, 1.44, 0.54, -0.05, 0.74],
  estate: [4.7, 1.82, 1.5, 0.7, -0.13, 0.84],
  suv: [4.6, 1.9, 1.72, 0.68, -0.13, 0.84],
};

/** A passenger car. */
export function car({ style = 'hatchback', body, glass, tyre, trim = tyre, length, width, height, ...lights }) {
  const shape = CARS[style];
  if (!shape) throw new RangeError('Unknown car style ' + style);
  const [L, W, H] = [length ?? shape[0], width ?? shape[1], height ?? shape[2]], [, , , cabin, middle, taper] = shape;
  const low = H * 0.13, belt = H * 0.6, roof = H * 0.045, wheel = H * 0.44;
  return model([
    part('taperedBox', body, [0, 0, (low + belt) / 2], [W, L, belt - low], { taper: 0.96 }),
    wedge(glass, [0, L * middle, (belt + H - roof) / 2], [W * 0.92, L * cabin, H - roof - belt], taper),
    part('box', body, [0, L * middle, H - roof / 2], [W * 0.92 * taper, L * cabin * taper, roof]),
    box(trim, [0, 0, low + 0.04], [W * 0.97, L + 0.05, 0.14]),
    wheels(tyre, [L * 0.31, L * -0.3], wheel, 0.21, W + 0.04),
    lamps(lights, { length: L, x: W * 0.36, z: H * 0.45, size: [W * 0.18, H * 0.09] }),
  ]);
}

/** A delivery van. With `windows` it carries people instead of goods. */
export function van({ body, glass, tyre, trim = tyre, windows = false, length = 5.6, width = 2, height = 2.45, ...lights }) {
  const [L, W, H] = [length, width, height], low = H * 0.12, nose = H * 0.5;
  return model([
    part('box', body, [0, L * -0.13, (low + H) / 2], [W, L * 0.74, H - low]),
    part('taperedBox', body, [0, L * 0.29, (low + nose) / 2], [W * 0.99, L * 0.42, nose - low], { taper: 0.94 }),
    wedge(glass, [0, L * 0.2, (nose + H * 0.94) / 2], [W * 0.95, L * 0.4, H * 0.94 - nose], 0.72),
    box(glass, [0, L * 0.15, H * 0.68], [W + 0.03, L * 0.13, H * 0.24]),
    windows && box(glass, [0, L * -0.2, H * 0.68], [W + 0.03, L * 0.5, H * 0.24]),
    box(glass, [0, L * -0.5, H * 0.7], [W * 0.72, 0.04, H * 0.22]),
    box(trim, [0, 0, low + 0.05], [W * 0.98, L + 0.05, 0.18]),
    wheels(tyre, [L * 0.33, L * -0.29], 0.7, 0.24, W + 0.04),
    lamps(lights, { length: L, x: W * 0.38, z: H * 0.38, size: [W * 0.15, H * 0.08] }),
  ]);
}

/** Doors on one side of a long body, spread over its length. */
const doors = (material, side, { length, width, low, tall, count }) => Array.from({ length: count }, (_, i) =>
  box(material, [side * width / 2, length * ((i + 0.5) / count - 0.5) * 0.86, low + tall / 2], [0.06, 1.3, tall]));

/** A city bus. `side` is where its doors are, 1 on the right and -1 on the left. */
export function bus({
  body, glass, tyre, trim = tyre, roof = body, door, sign, accent, side = 1, length = 12, width = 2.55, height = 3.1, ...lights
}) {
  const [L, W, H] = [length, width, height], low = 0.32, sill = H * 0.4, head = H * 0.83;
  return model([
    part('box', body, [0, 0, (low + sill) / 2], [W, L, sill - low]),
    box(glass, [0, 0, (sill + head) / 2], [W * 0.985, L - 0.06, head - sill]),
    part('box', body, [0, 0, (head + H * 0.93) / 2], [W, L, H * 0.93 - head]),
    part('taperedBox', roof, [0, L * -0.05, H * 0.965], [W * 0.8, L * 0.8, H * 0.07], { taper: 0.92, fixedColor: roof !== body }),
    box(trim, [0, 0, low + 0.05], [W * 0.98, L + 0.04, 0.16]),
    accent && box(accent, [0, 0, sill - 0.14], [W + 0.02, L + 0.02, 0.18]),
    door && doors(door, side, { length: L, width: W, low, tall: head - low, count: Math.max(1, Math.round(L / 4.5)) }),
    sign && box(sign, [0, L / 2, H * 0.875], [W * 0.62, 0.06, H * 0.07]),
    wheels(tyre, [L * 0.28, L * -0.26], 0.96, 0.28, W + 0.02),
    lamps(lights, { length: L + 0.06, x: W * 0.38, z: H * 0.27, size: [W * 0.13, H * 0.06] }),
  ]);
}

const bogies = (material, length, width, wheel) => {
  const rows = length < 7 ? [0] : [length * 0.3, length * -0.3];
  return rows.map(y => [
    box(material, [0, y, wheel * 0.62], [width * 0.62, wheel * 3, wheel * 0.36]),
    wheels(material, [y + wheel * 0.95, y - wheel * 0.95], wheel, 0.14, 1.58),
  ]);
};

/** Two folded arms and a contact bar from a roof up to the wire. */
const pantograph = (material, y, from, to) => [
  box(material, [0, y, from + 0.06], [1, 1.2, 0.12]),
  SIDES.map(k => box(material, [k * 0.3, y, (from + to) / 2], [0.05, 0.05, to - from])),
  box(material, [0, y, to - 0.03], [1.6, 0.24, 0.06]),
];

const ENDS = { both: [1, -1], front: [1], rear: [-1], none: [] };
/** The ends of a rail vehicle that have a cab, as signs along Y. */
function cabs(ends) {
  if (!Object.hasOwn(ENDS, ends)) throw new RangeError('Unknown ends ' + ends);
  return ENDS[ends];
}

/** White lamps on a front cab and red ones on a rear cab. */
const railLamps = ({ headlight, taillight }, cab, { length, x, z, size }) => cab.flatMap(end => {
  const material = end > 0 ? headlight : taillight;
  return SIDES.map(k => material && box(material, [k * x, end * (length / 2 - 0.02), z], [size, 0.1, size * 0.7]));
});

/** One section of a tram. `ends` says where it has a cab, and `wire` is the height of the contact wire. */
export function tram({
  body, glass, frame, roof = frame, door, accent, sign, ends = 'both', side = 1, wire, length = 14, width = 2.4, height = 3.3,
  ...lights
}) {
  const [L, W, H] = [length, width, height], cab = cabs(ends), low = 0.28, sill = H * 0.4, head = H * 0.78;
  // Sections without a cab end in a bellows that overlaps the next one.
  const bellows = SIDES.filter(end => !cab.includes(end));
  return model([
    part('taperedBox', body, [0, 0, (low + sill) / 2], [W, L, sill - low], { taper: 0.985 }),
    box(glass, [0, 0, (sill + head) / 2], [W * 0.96, L - 0.12, head - sill]),
    part('box', body, [0, 0, (head + H * 0.9) / 2], [W * 0.985, L * 0.99, H * 0.9 - head]),
    wedge(roof, [0, 0, H * 0.95], [W * 0.7, L * 0.72, H * 0.1], 0.92),
    accent && box(accent, [0, 0, sill - 0.12], [W + 0.02, L + 0.02, 0.2]),
    door && doors(door, side, { length: L, width: W, low, tall: head - low, count: Math.max(1, Math.round(L / 5)) }),
    bellows.map(end => box(frame, [0, end * (L / 2 + 0.1), (low + H * 0.86) / 2], [W * 0.86, 0.5, H * 0.86 - low])),
    sign && cab.map(end => box(sign, [0, end * L / 2, H * 0.84], [W * 0.56, 0.06, H * 0.08])),
    bogies(frame, L, W, 0.62),
    wire > H && pantograph(frame, 0, H, wire),
    railLamps(lights, cab, { length: L, x: W * 0.34, z: H * 0.24, size: 0.26 }),
  ]);
}

/** The sections of a tram from the front to the rear. Each one is a model of its own, so that the tram can bend. */
export function tramSections(count, options) {
  if (!Number.isInteger(count) || count < 1) throw new RangeError('A tram needs a whole number of sections');
  if (count === 1) return [tram({ ...options, ends: 'both' })];
  const middle = Math.floor((count - 1) / 2);
  return Array.from({ length: count }, (_, i) =>
    tram({ ...options, ends: i === 0 ? 'front' : i === count - 1 ? 'rear' : 'none', wire: i === middle ? options.wire : undefined }));
}

/** An electric locomotive, or a diesel one without a `wire` height. */
export function locomotive({
  body, glass, frame, roof = frame, accent, wire, length = 16, width = 2.9, height = 3.9, ...lights
}) {
  const [L, W, H] = [length, width, height], low = 0.85, sill = H * 0.6;
  return model([
    box(frame, [0, 0, low], [W * 0.92, L, 0.34]),
    part('box', body, [0, 0, (low + sill) / 2 + 0.08], [W, L * 0.985, sill - low - 0.16]),
    part('taperedBox', body, [0, 0, (sill + H * 0.93) / 2], [W, L * 0.985, H * 0.93 - sill], { taper: 0.93 }),
    wedge(roof, [0, 0, H * 0.965], [W * 0.66, L * 0.66, H * 0.07], 0.94),
    SIDES.map(end => box(glass, [0, end * L * 0.474, H * 0.73], [W * 0.8, L * 0.024, H * 0.17])),
    SIDES.map(end => box(glass, [0, end * L * 0.41, H * 0.72], [W * 0.985, L * 0.05, H * 0.14])),
    accent && box(accent, [0, 0, H * 0.42], [W + 0.03, L * 0.985 + 0.03, H * 0.07]),
    bogies(frame, L, W, 1.1),
    wire > H && pantograph(frame, L * 0.27, H, wire),
    railLamps(lights, [1, -1], { length: L, x: W * 0.34, z: H * 0.35, size: 0.3 }),
  ]);
}

/** A railway wagon for passengers or goods. `load` is the material of a tank or of what lies on a flat wagon. */
export function wagon({
  style = 'passenger', body, frame, glass, roof = frame, accent, load = body, length = 18, width = 2.8, height = 3.8, taillight,
}) {
  const [L, W, H] = [length, width, height], low = 1.02, tall = H - low, panes = Math.max(1, Math.round(L / 2.2));
  const open = style === 'flat' || style === 'tank';
  const bed = box(frame, [0, 0, low - 0.14], [open ? W : W * 0.92, L, 0.28]);
  const cover = wedge(roof, [0, 0, H * 0.96], [W, L * 0.99, H * 0.08], 0.88);
  const kinds = {
    passenger: () => [
      part('box', body, [0, 0, low + tall * 0.44], [W, L * 0.985, tall * 0.89]), cover,
      Array.from({ length: panes }, (_, i) =>
        box(glass, [0, L * 0.9 * ((i + 0.5) / panes - 0.5), low + tall * 0.55], [W + 0.03, L * 0.6 / panes, tall * 0.3])),
    ],
    box: () => [
      part('box', body, [0, 0, low + tall * 0.44], [W, L * 0.97, tall * 0.89]), cover,
      box(frame, [0, 0, low + tall * 0.44], [W + 0.05, L * 0.2, tall * 0.8]),
    ],
    flat: () => [
      part('box', load, [0, 0, low + tall / 2], [W * 0.88, L * 0.84, tall], { fixedColor: load !== body }),
      SIDES.map(end => box(frame, [0, end * L * 0.485, low + 0.3], [W * 0.9, 0.12, 0.6])),
    ],
    tank: () => [
      barrel(load, [0, 0, low + tall * 0.5], [W * 0.9, L * 0.93, tall], { fixedColor: load !== body }),
      part('frustum', frame, [0, 0, H], [0.8, 0.8, 0.24], fixed),
    ],
  };
  if (!Object.hasOwn(kinds, style)) throw new RangeError('Unknown wagon style ' + style);
  if (style === 'passenger' && !glass) throw new RangeError('A passenger wagon needs glass');
  return model([
    bed, kinds[style](),
    accent && !open && box(accent, [0, 0, low + tall * 0.2], [W + 0.02, L * 0.985 + 0.02, tall * 0.08]),
    bogies(frame, L, W, 0.92),
    taillight && railLamps({ taillight }, [-1], { length: L, x: W * 0.36, z: low + 0.1, size: 0.24 }),
  ]);
}

/** Someone who sits in a boat, from the hips up. */
const seated = (clothes, skin, [x, y, z]) => clothes && [
  wedge(clothes, [x, y, z + 0.31], [0.42, 0.28, 0.62], 0.8),
  part('crown', skin, [x, y, z + 0.8], [0.24, 0.24, 0.3], fixed),
];

const BOATS = { sailboat: [6.6, 2.2, 0.75], motorboat: [6, 2.2, 0.8], rowboat: [3.6, 1.4, 0.45], kayak: [4.6, 0.7, 0.36] };

/**
 * A boat that floats with its waterline at `z = 0`. `height` is the freeboard.
 * `clothes` seats someone in it, and `lamp` adds a light at the highest point.
 */
export function boat({
  style = 'sailboat', hull, deck = hull, trim = deck, sail = deck, glass = trim, clothes, skin = clothes, lamp, length, width, height,
}) {
  const shape = BOATS[style];
  if (!shape) throw new RangeError('Unknown boat style ' + style);
  const [L, W, H] = [length ?? shape[0], width ?? shape[1], height ?? shape[2]];
  const light = (y, z) => lamp && part('crown', lamp, [0, y, z], [0.18, 0.18, 0.18], fixed);
  if (style === 'kayak') return model([
    part('crown', hull, [0, 0, H * 0.3], [W, L, H * 1.4]),
    seated(clothes, skin, [0, L * -0.06, H * 0.3]),
    part('box', trim, [0, L * 0.02, H + 0.45], [2.2, 0.05, 0.05], { ...fixed, tilt: 0.3 }),
    light(L * -0.35, H + 0.1),
  ]);
  const draft = H * 0.55, flare = 1.3;
  const shell = [
    part('frustum', hull, [0, 0, (H - draft) / 2], [W / flare, L / flare, H + draft], { taper: flare }),
    part('frustum', deck, [0, 0, H], [W * 0.88, L * 0.9, 0.07], fixed),
  ];
  if (style === 'rowboat') return model([
    shell, [-0.24, 0.04, 0.3].map(y => box(trim, [0, L * y, H + 0.07], [W * 0.8, 0.22, 0.06])),
    seated(clothes, skin, [0, L * 0.04, H + 0.1]), light(L * -0.4, H + 0.2),
  ]);
  if (style === 'motorboat') return model([
    shell,
    part('taperedBox', hull, [0, L * 0.12, H + 0.2], [W * 0.7, L * 0.3, 0.4], { taper: 0.8 }),
    wedge(glass, [0, L * 0.08, H + 0.58], [W * 0.6, L * 0.16, 0.42], 0.7),
    box(trim, [0, L * -0.26, H + 0.2], [W * 0.62, L * 0.12, 0.36]),
    box(trim, [0, L * -0.5, H * 0.75], [0.36, 0.4, H * 1.1]),
    seated(clothes, skin, [W * 0.12, L * -0.08, H + 0.05]), light(L * 0.08, H + 0.9),
  ]);
  const top = L * 1.42;
  return model([
    shell,
    wedge(hull, [0, L * 0.08, H + 0.22], [W * 0.52, L * 0.32, 0.42], 0.78),
    part('frustum', trim, [0, L * 0.14, (H + top) / 2], [0.12, 0.12, top - H], { ...fixed, taper: 0.6 }),
    part('taperedBox', sail, [0, L * -0.11, H + 0.55 + (top - H) * 0.42], [0.05, L * 0.47, (top - H) * 0.84], { ...fixed, taper: 0.05 }),
    part('taperedBox', sail, [0, L * 0.32, H + 0.35 + (top - H) * 0.34], [0.05, L * 0.32, (top - H) * 0.68], { ...fixed, taper: 0.05 }),
    box(trim, [0, L * -0.11, H + 0.5], [0.08, L * 0.48, 0.08]),
    seated(clothes, skin, [W * 0.14, L * -0.3, H + 0.05]), light(L * 0.14, top + 0.06),
  ]);
}

/**
 * A bar with a lens on each side for the roof of a vehicle, as an actor of its
 * own. Give `left` the `brake` trigger and `right` the `reverse` trigger, so
 * that `strobeSignals` can switch each lens in daylight and at night.
 */
export function lightbar({ base, left, right = left, width = 1.2, depth = 0.28, height = 0.13 }) {
  return model([
    box(base, [0, 0, height * 0.2], [width, depth * 0.9, height * 0.4]),
    box(base, [0, 0, height / 2], [width * 0.14, depth * 0.95, height]),
    SIDES.map(k => wedge(k < 0 ? left : right, [k * width * 0.285, 0, height * 0.68], [width * 0.42, depth, height * 0.64], 0.9)),
  ]);
}
