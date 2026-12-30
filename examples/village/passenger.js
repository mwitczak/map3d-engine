import { axle, car, model, part } from '@map3d/kit';

// Passenger cars with pillars, mirrors, number plates and wheel hubs.
export function passenger(style, { body, trim, plate, hub, ...parts }) {
  const hatch = style === 'hatchback', sedan = style === 'sedan';
  const w = hatch ? 1.76 : 1.82, l = hatch ? 4.05 : 4.7, h = hatch ? 1.48 : sedan ? 1.44 : 1.5;
  const fixed = { fixedColor: true };
  return model([
    car({ ...parts, style, body, trim, width: w, length: l, height: h }).parts,
    part('taperedBox', body, [0, -0.23, h * 0.78], [w * 0.94, 0.13, h * 0.365],
      { taper: hatch ? 0.8 : sedan ? 0.74 : 0.84 }),
    part('box', trim, [0, l / 2, h * 0.45], [w * 0.46, 0.055, 0.16], fixed),
    [-1, 1].map(s => [
      part('box', plate, [0, s * (l / 2 + 0.028), 0.47], [0.52, 0.04, 0.115], fixed),
      part('box', body, [s * w / 2, 0.53, h * 0.64], [0.23, 0.13, 0.11]),
      [-0.3, 0.31].map(f => axle(hub, [s * (w / 2 + 0.02), f * l, h * 0.22], h * 0.26, 0.035, fixed)),
    ]),
  ]);
}
