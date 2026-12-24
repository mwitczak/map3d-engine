import { house } from '@map3d/kit';

const parts = { trim: 'trim', plinth: 'plinth' };

/** A village church with a square tower and a pointed spire. */
export function church(out, place) {
  house(out, (x, y, z) => place(x + 5, y, z), { w: 20, d: 10.5, tall: 8, pitch: 1.25, wall: 'white', roof: 'tiles', ...parts });
  house(out, (x, y, z) => place(x + 17, y, z), { w: 6.5, d: 7, tall: 6, pitch: 1.2, wall: 'white', roof: 'tiles', ...parts });
  for (const k of [-1, 1]) for (let i = 0; i < 4; i++) out.box('arch', place, [-0.5 + i * 4.2, k * 5.25, 5], [1.35, 0.1, 4.2]);
  out.box('white', place, [-8, 0, 9.5], [6, 6, 20]);
  out.box('trim', place, [-8, 0, 19.7], [6.7, 6.7, 0.5]);
  out.box('trim', place, [-8, 0, 12.6], [6.3, 6.3, 0.3]);
  for (const [x, y, w, d] of [[-11, 0, 0.1, 1.3], [-5, 0, 0.1, 1.3], [-8, -3, 1.3, 0.1], [-8, 3, 1.3, 0.1]]) out.box('arch', place, [x, y, 16.2], [w, d, 3.2]);
  const ring = (r, z) => [0, 1, 2, 3, 4, 5, 6, 7].map(i => place(-8 + r * Math.cos((i + 0.5) * Math.PI / 4), r * Math.sin((i + 0.5) * Math.PI / 4), z));
  for (const [r0, z0, r1, z1] of [[4.7, 19.9, 2.7, 23.2], [2.7, 23.2, 0.12, 34.5]]) {
    const [a, b] = [ring(r0, z0), ring(r1, z1)];
    for (let i = 0; i < 8; i++) out.facing('copper', [a[i], a[(i + 1) % 8], b[(i + 1) % 8], b[i]], place(-8, 0, z0));
  }
  out.box('gold', place, [-8, 0, 35.3], [0.14, 0.14, 1.9]);
  out.box('gold', place, [-8, 0, 35.6], [0.14, 0.95, 0.14]);
}
