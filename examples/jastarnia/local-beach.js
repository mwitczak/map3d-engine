import { ways } from './map.js';

const colors = {
  localLinen: [0.94, 0.89, 0.78], localAqua: [0.08, 0.53, 0.64], localNavy: [0.09, 0.23, 0.4],
  localCoral: [0.82, 0.26, 0.16], localGold: [0.96, 0.66, 0.23], localOchre: [0.48, 0.37, 0.23],
  localPath: [0.73, 0.635, 0.515], localSkin: [0.7, 0.48, 0.34],
};
const cloth = ['localAqua', 'localNavy', 'localCoral', 'localGold'];

function walker({ model, part }, jacket) {
  const limb = (x, y, z, width, length, tilt) => part('stem', 'localNavy', [x, y, z],
    [width, width, length], { sides: 5, taper: 1.15, tilt });
  return model([
    ...[-1, 1].flatMap(side => [
      limb(0.13 * side, 0.105 * side, 0.415, 0.16, 0.89, 0.18 * side),
      limb(0.234 * side, 0, 1.04, 0.105, 0.56, 0.1 * side),
    ]),
    part('frustum', jacket, [0, 0, 1.035], [0.395, 0.3, 0.64], { taper: 1.2 }),
    part('frustum', 'localSkin', [0, 0.025, 1.495], [0.233, 0.242, 0.303], { taper: 1.14 }),
    part('frustum', 'localLinen', [0, 0, 1.644], [0.342, 0.373, 0.083], { taper: 0.7 }),
  ]);
}

// Lightweight fabric panels let the windbreak follow the uneven sand.
function shelter(out, local, point, paint) {
  const stakes = [[-1.98, 0], [-1.6, 1.31], [-0.08, 1.46], [1.47, 1.38], [1.81, 0.55]];
  let prev;
  for (const [x, y] of stakes) {
    const [u, v, z] = point(x, y);
    out.box('localOchre', local, [x, y, z + 0.48], [0.059, 0.059, 1.2]);
    const edge = [0, 0.57, 0.72, 0.96].map(h => [u, v, z + h]);
    if (prev) for (let i = 0; i < 3; i++) {
      const panel = [prev[i], edge[i], edge[i + 1], prev[i + 1]];
      out.polygon(i === 1 ? 'localLinen' : paint, panel);
    }
    prev = edge;
  }
}

function parasol(out, local, z, paint) {
  out.box('localLinen', local, [0, 0, z + 1], [0.061, 0.061, 2.15]);
  const rim = i => local(1.26 * Math.cos(i * Math.PI / 6), 1.26 * Math.sin(i * Math.PI / 6), z + 1.56);
  for (let i = 0; i < 12; i++)
    out.polygon(i % 2 ? paint : 'localLinen', [local(0, 0, z + 2.12), rim(i), rim(i + 1)]);
}

/** Place summertime details around the mapped paths down to the Baltic beach. */
export function beach(kit, tiles, { along, place, section, coast, beachWidth, ground }, clear) {
  const next = kit.random(975), noise = kit.noise(137), heading = Math.atan2(along[1], along[0]);
  const color = () => cloth[Math.floor(next() * cloth.length)];
  const sun = new kit.Obstacles(8), gates = [];
  const onSand = ([x, y], lift = 0.04) => [x, y, ground(x, y) + lift];
  const stroll = (x, y, yaw) => {
    const size = 0.94 + next() * 0.19;
    tiles.plant(next() < 0.55 ? 'localWalker' : 'localSailor', onSand([x, y], 0), yaw, [size, size, size]);
  };

  for (const { line, tags } of ways) {
    if (!/^(footway|path|steps|track)$/.test(tags.highway)) continue;
    for (const end of [line[0], line.at(-1)]) {
      const [s, t] = section(end);
      if (Math.abs(s) > 1600 || gates.some(g => Math.abs(g - s) < 25)) continue;
      const { baltic } = coast(s), inset = baltic - t;
      if (inset < 12 || inset > beachWidth(s, baltic) + 10) continue;
      gates.push(s);
      // Worn sand fans out beyond the end of the boardwalk.
      const out = tiles.at(...end);
      const bend = 5 * (next() - 0.5);
      let prev;
      for (let d = 0; d < inset - 7; d += 1.35) {
        const axis = s + bend * Math.sin(d / 17), width = 0.83 + d * 0.047 + 0.22 * next();
        const row = [-1, 0, 1].map(k => onSand(place(axis + k * width, t + d)));
        if (prev) for (let k = 0; k < 2; k++) {
          const w = 0.1 + 0.8 * d / (inset - 7);
          out.polygon('localPath', [prev[k], prev[k + 1], row[k + 1], row[k]],
            ['localSand', k ? [w, 1, 1, w] : [1, w, w, 1]]);
        }
        prev = row;
      }
    }
  }
  // The settlement and busier paths attract groups. Leave stretches of open beach.
  for (let s = -1300; s < 1300; s += 4.7) {
    const { baltic } = coast(s), width = beachWidth(s, baltic);
    const nearest = gates.reduce((d, g) => Math.min(d, Math.abs(s - g)), Infinity);
    const bustle = 0.12 + 0.32 * noise(s / 80, 5) + 0.56 * Math.exp(-nearest / 61);
    if (next() < 0.105) {
      const [x, y] = place(s, baltic - 3.5 - next() * 4);
      const yaw = heading + (next() < 0.5 ? 1 : -1) * Math.PI / 2;
      stroll(x, y, yaw);
      if (next() < 0.5) stroll(x + 0.88, y + 0.95, yaw);
    }
    if (next() > bustle || width < 18 || nearest < 4) continue;
    const [x, y] = place(s + 3 * next(), baltic - 9 - next() * (width - 13));
    if (!clear.free(x, y, 2.5) || !sun.free(x, y, 2.7)) continue;
    sun.circle([x, y], 2.7);
    const out = tiles.at(x, y), yaw = heading + (next() - 0.5) * 1.1;
    const local = kit.frame([x, y, 0], yaw), point = (a, b) => onSand(local(a, b, 0));
    for (const k of [-1, 1]) {
      const a = k * 0.62, b = 0.24 * next();
      const towel = (lo, hi) => [point(a - 0.43, lo), point(a + 0.43, lo), point(a + 0.43, hi), point(a - 0.43, hi)];
      const paint = color();
      out.polygon(paint, towel(b - 1.1, b + 0.39));
      out.polygon('localLinen', towel(b + 0.39, b + 0.55));
      out.polygon(paint, towel(b + 0.55, b + 0.77));
    }
    if (next() < 0.65) shelter(out, local, point, color());
    else if (next() < 0.68) parasol(out, local, ground(x, y), color());
    if (next() < 0.26) stroll(x + 1.6, y - 1.1, yaw);
  }

  // Broken drifts of dry seaweed trace a previous high-water mark.
  for (let s = -1400; s < 1400; s += 1.3) {
    if (noise(s / 14, 11) < next() - 0.6) continue;
    const tide = coast(s).baltic - 6 - 3.5 * noise(s / 42, 3);
    for (let i = 0; i < 3; i++) {
      const t = tide + 1.24 * (next() - 0.5), u = s + next(), r = 0.09 + next() * 0.55;
      const [x, y] = place(u, t), at = (a, b) => onSand(place(u + a, t + b), 0.023);
      tiles.at(x, y).polygon('localOchre', [at(-r, 0), at(0, -0.07), at(r, 0.07), at(0, 0.06 + next() * 0.2)],
        ['localSand', [0.55, 0.27, 0.67, 0.45]]);
    }
  }
  return {
    materials: Object.fromEntries(Object.entries(colors).map(([id, color]) => [id, { color, roughness: 0.82, metallic: 0 }])),
    finishes: { localPath: 'grain' },
    models: { localWalker: walker(kit, 'localCoral'), localSailor: walker(kit, 'localLinen') },
  };
}
