/**
 * A gabled building of `w` by `d` metres in a local frame, with its ridge along
 * X. `pitch` is the rise of the roof per metre. Leave out a material to leave
 * out what it is for.
 */
export function house(out, place, { w, d, tall, pitch, wall, roof, trim, plinth, window, chimney, canopy }) {
  const rise = d / 2 * pitch, e = 0.55, drop = e * pitch;
  if (plinth) out.box(plinth, place, [0, 0, 0.1], [w + 0.12, d + 0.12, 1.1]);
  // Without a plinth the walls reach into the ground.
  const top = 0.4 + tall, foot = plinth ? 0.4 : -0.4;
  out.box(wall, place, [0, 0, (top + foot) / 2], [w, d, top - foot]);
  for (const k of [-1, 1]) {
    const [a, b] = [-w / 2 - e, w / 2 + e], edge = k * (d / 2 + e);
    out.facing(roof, [place(a, edge, top - drop), place(b, edge, top - drop), place(b, 0, top + rise), place(a, 0, top + rise)], place(0, 0, top - 2));
    if (trim) {
      out.facing(trim, [place(a, edge, top - drop - 0.18), place(b, edge, top - drop - 0.18), place(b, 0, top + rise - 0.18), place(a, 0, top + rise - 0.18)], place(0, 0, top + rise + 4));
      out.facing(trim, [place(a, edge, top - drop - 0.18), place(b, edge, top - drop - 0.18), place(b, edge, top - drop), place(a, edge, top - drop)], place(0, 0, top));
    }
    out.facing(wall, [place(k * w / 2, -d / 2, top), place(k * w / 2, d / 2, top), place(k * w / 2, 0, top + rise)], place(0, 0, top));
    if (window) {
      for (let z = 1.75; z < tall; z += 2.6) for (let x = -w / 2 + 1.5; x < w / 2 - 0.9; x += 2.5) out.box(window, place, [x, k * d / 2, z], [1.05, 0.08, 1.35]);
      for (const y of [-d / 4, d / 4]) out.box(window, place, [k * w / 2, y, 1.75], [0.08, 1.05, 1.35]);
      if (rise * 0.64 > 0.6 + 0.5 * pitch) out.box(window, place, [k * w / 2, 0, top + rise * 0.36], [0.08, 1, 1.15]);
    }
  }
  if (chimney) out.box(chimney, place, [w * 0.18, d * 0.07, top + rise * 0.95], [0.75, 0.6, 1.7]);
  if (canopy && w >= 4) {
    const cap = typeof canopy === 'string' ? canopy : roof;
    const stepMat = trim ?? plinth ?? wall;
    out.box(cap, place, [0, d / 2 + 0.44, Math.min(2.68, top - 0.15)], [1.7, 0.9, 0.13]);
    out.box(stepMat, place, [0, d / 2 + 0.25, plinth ? 0.56 : 0.16], [1.4, 0.52, 0.16]);
  }
}
