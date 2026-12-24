import { clamp, part } from './shape.js';

/**
 * Street or park lamp grounded at `z = 0`. For `style: 'road'` and `'wall'`,
 * the bracket and luminaire reach along `+X`.
 */
export function streetLamp({
  style = 'road',
  pole,
  housing = pole,
  bulb,
  height,
  arm = 1.45,
}) {
  if (style === 'park') {
    const h = height ?? 4.2;
    const shaftH = Math.max(0.8, h - 0.18);
    return {
      parts: [
        part('frustum', pole, [0, 0, 0.25], [0.22, 0.22, 0.5], { taper: 0.78 }),
        part('frustum', pole, [0, 0, 0.5 + (shaftH - 0.5) / 2], [0.15, 0.15, shaftH - 0.5], { taper: 0.72 }),
        part('taperedBox', bulb, [0, 0, h - 0.04], [0.38, 0.38, 0.34], { taper: 1.18, fixedColor: true }),
        part('taperedBox', housing, [0, 0, h + 0.17], [0.5, 0.5, 0.11], { taper: 0.45 }),
      ],
    };
  }
  if (style === 'wall') {
    const h = height ?? 4.2;
    return {
      parts: [
        part('box', housing, [0.22, 0, h], [0.52, 0.1, 0.09]),
        part('box', bulb, [0.42, 0, h - 0.1], [0.36, 0.26, 0.14], { fixedColor: true }),
        part('box', housing, [0.42, 0, h + 0.04], [0.44, 0.34, 0.08]),
      ],
    };
  }
  const h = height ?? 6.2;
  const collarH = Math.min(0.6, h * 0.12);
  const shaftH = Math.max(0.6, h - collarH);
  return {
    parts: [
      part('frustum', pole, [0, 0, collarH / 2], [0.22, 0.22, collarH], { taper: 0.78 }),
      part('frustum', pole, [0, 0, collarH + shaftH / 2], [0.15, 0.15, shaftH], { taper: 0.7 }),
      part('box', pole, [arm * 0.5, 0, h - 0.08], [arm + 0.1, 0.09, 0.1]),
      part('taperedBox', housing, [arm, 0, h - 0.08], [0.62, 0.32, 0.13], { taper: 0.86 }),
      part('box', bulb, [arm, 0, h - 0.17], [0.5, 0.24, 0.06], { fixedColor: true }),
    ],
  };
}

/**
 * Traffic signal mast with optional cantilever arm reaching along `+X` and
 * signal heads facing `-Y`.
 */
export function trafficSignal({
  pole,
  housing,
  trim = housing,
  active,
  height = 4.6,
  arm = 1.85,
  cantilever = true,
}) {
  const parts = [
    part('frustum', pole, [0, 0, height / 2], [0.16, 0.16, height], { taper: 0.8 }),
  ];
  if (cantilever) {
    parts.push(
      part('box', pole, [arm * 0.52, 0, height - 0.16], [arm + 0.18, 0.13, 0.13]),
      part('box', trim, [arm, 0.04, height - 0.9], [0.46, 0.08, 1.06]),
      part('box', housing, [arm, 0, height - 0.9], [0.32, 0.28, 0.94]),
      part('box', active, [arm, -0.08, height - 1.12], [0.22, 0.18, 0.2], { fixedColor: true }),
    );
  }
  const rx = cantilever ? 0.2 : 0;
  parts.push(
    part('box', housing, [rx, 0, 2.45], [0.26, 0.26, 0.72]),
    part('box', active, [rx, -0.08, 2.28], [0.18, 0.16, 0.18], { fixedColor: true }),
  );
  return { parts };
}

/**
 * Public transit shelter or open stop post, grounded at `z = 0`. Shelters stand
 * along `X` with their open side facing `-Y`.
 */
export function transitShelter({
  frame,
  glass,
  roof,
  bench,
  accent = frame,
  sign = glass,
  length = 4.2,
  depth = 1.5,
  height = 2.45,
  open = false,
}) {
  if (open) {
    return {
      parts: [
        part('frustum', frame, [0, 0, 1.45], [0.1, 0.1, 2.9], { taper: 0.9 }),
        part('box', sign, [0, 0, 2.52], [0.54, 0.08, 0.54]),
        part('box', accent, [0, 0, 2.1], [0.5, 0.09, 0.22]),
      ],
    };
  }
  const backY = depth * 0.44;
  const parts = [];
  for (const s of [-length * 0.45, 0, length * 0.45]) {
    parts.push(part('box', frame, [s, backY, height / 2], [0.1, 0.1, height]));
  }
  parts.push(
    part('box', glass, [0, backY, height * 0.5 + 0.06], [length - 0.2, 0.05, height - 0.28]),
    part('box', roof, [0, 0.04, height + 0.06], [length + 0.4, depth, 0.11]),
    part('box', frame, [length * 0.46, 0.05, 1.1], [0.18, depth * 0.68, 1.55]),
    part('box', accent, [length * 0.46, 0.05, 1.72], [0.2, depth * 0.64, 0.2]),
  );
  const benchMat = bench ?? frame;
  parts.push(part('box', benchMat, [-length * 0.06, backY - 0.34, 0.46], [length * 0.62, 0.42, 0.08]));
  for (const sx of [-length * 0.3, length * 0.18]) {
    parts.push(part('box', frame, [sx, backY - 0.34, 0.22], [0.09, 0.38, 0.44]));
  }
  const poleX = -length * 0.58;
  parts.push(
    part('frustum', frame, [poleX, 0.08, 1.45], [0.1, 0.1, 2.9], { taper: 0.9 }),
    part('box', sign, [poleX, 0.08, 2.52], [0.54, 0.08, 0.54]),
    part('box', accent, [poleX, 0.08, 2.1], [0.5, 0.09, 0.22]),
  );
  return { parts };
}

/**
 * Neutral geometric road sign facing `+X`, grounded at `z = 0`.
 * Supports `'circle'`, `'triangle'`, `'yield'`, `'octagon'`, `'square'`, `'diamond'`.
 */
export function trafficSign({
  shape = 'circle',
  pole,
  border,
  face = border,
  back = pole,
  height = 2.3,
  size = 0.7,
}) {
  const zc = Math.max(size * 0.7, height - size * 0.25);
  const parts = [
    part('frustum', pole, [0, 0, height / 2], [0.08, 0.08, height], { taper: 0.9 }),
  ];
  if (shape === 'circle') {
    parts.push(
      part('frustum', back, [0.04, 0, zc], [size, size, 0.025], { tilt: Math.PI / 2 }),
      part('frustum', border, [0.055, 0, zc], [size * 0.96, size * 0.96, 0.015], { tilt: Math.PI / 2 }),
    );
    if (face !== border) {
      parts.push(part('frustum', face, [0.068, 0, zc], [size * 0.72, size * 0.72, 0.012], { tilt: Math.PI / 2 }));
    }
    return { parts };
  }
  const plate = (mat, off, w, h, extra = {}) =>
    part(extra.taper ? 'taperedBox' : 'box', mat, [0, -off, zc], [w, 0.024, h], { yaw: Math.PI / 2, ...extra });

  if (shape === 'triangle' || shape === 'yield') {
    const tilt = shape === 'yield' ? Math.PI : 0;
    const h = size * 0.92;
    parts.push(
      plate(back, 0.04, size, h, { taper: 0.05, tilt }),
      plate(border, 0.055, size * 0.95, h * 0.95, { taper: 0.05, tilt }),
    );
    if (face !== border) {
      parts.push(plate(face, 0.068, size * 0.68, h * 0.68, { taper: 0.05, tilt }));
    }
  } else if (shape === 'diamond') {
    const d = size * 0.74;
    parts.push(
      plate(back, 0.04, d, d, { tilt: Math.PI / 4 }),
      plate(border, 0.055, d * 0.95, d * 0.95, { tilt: Math.PI / 4 }),
    );
    if (face !== border) {
      parts.push(plate(face, 0.068, d * 0.68, d * 0.68, { tilt: Math.PI / 4 }));
    }
  } else if (shape === 'octagon') {
    const d = size * 0.78;
    parts.push(
      plate(back, 0.04, size * 0.92, size * 0.92),
      plate(back, 0.04, d, d, { tilt: Math.PI / 4 }),
      plate(border, 0.055, size * 0.88, size * 0.88),
      plate(border, 0.055, d * 0.95, d * 0.95, { tilt: Math.PI / 4 }),
    );
    if (face !== border) {
      parts.push(plate(face, 0.068, size * 0.62, size * 0.16));
    }
  } else {
    parts.push(
      plate(back, 0.04, size, size),
      plate(border, 0.055, size * 0.95, size * 0.95),
    );
    if (face !== border) {
      parts.push(plate(face, 0.068, size * 0.7, size * 0.7));
    }
  }
  return { parts };
}

/** Park or street bench aligned along `X`, facing `-Y`, grounded at `z = 0`. */
export function bench({ wood, frame, length = 1.75, backrest = true }) {
  const parts = [
    part('box', frame, [-length * 0.38, 0, 0.22], [0.12, 0.48, 0.44]),
    part('box', frame, [length * 0.38, 0, 0.22], [0.12, 0.48, 0.44]),
    part('box', wood, [0, 0, 0.46], [length, 0.52, 0.08]),
  ];
  if (backrest) {
    parts.push(part('box', wood, [0, 0.21, 0.72], [length, 0.09, 0.38]));
  }
  return { parts };
}

/** Street bollard or post with optional contrast bands, grounded at `z = 0`. */
export function bollard({ body, band, height = 0.86, width = 0.16 }) {
  const parts = [
    part('frustum', body, [0, 0, height / 2], [width, width, height], { taper: 0.85 }),
  ];
  if (band) {
    for (const frac of [0.38, 0.72]) {
      parts.push(part('frustum', band, [0, 0, height * frac], [width * 1.08, width * 1.08, 0.11]));
    }
  }
  return { parts };
}

/** Inverted-U bicycle rack hoops along `X`, with an optional shelter roof. */
export function bicycleRack({ metal, roof, hoops = 4, covered = false }) {
  const n = clamp(Math.round(hoops), 1, 8);
  const gap = 0.7;
  const parts = [];
  for (let i = 0; i < n; i++) {
    const cx = (i - (n - 1) / 2) * gap;
    parts.push(
      part('box', metal, [cx, -0.24, 0.39], [0.05, 0.05, 0.78]),
      part('box', metal, [cx, 0.24, 0.39], [0.05, 0.05, 0.78]),
      part('box', metal, [cx, 0, 0.76], [0.05, 0.54, 0.05]),
    );
  }
  if (covered) {
    const span = (n - 1) * gap + 0.9;
    const roofMat = roof ?? metal;
    parts.push(
      part('box', metal, [-span / 2 + 0.1, 0.65, 1.1], [0.07, 0.07, 2.2]),
      part('box', metal, [span / 2 - 0.1, 0.65, 1.1], [0.07, 0.07, 2.2]),
      part('box', roofMat, [0, 0.3, 2.2], [span, 1.5, 0.06]),
    );
  }
  return { parts };
}
