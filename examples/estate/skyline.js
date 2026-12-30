import { Horizon } from '@map3d/city';
import { bounds, boxRing, frame, noise, Obstacles, random } from '@map3d/kit';

const walls = ['sandstone', 'sage', 'mist', 'paleGrey', 'harbour'];

function batch(tile, batches) {
  return (material, ...vertices) => {
    const id = tile.id + '/skyline/' + material;
    if (!batches.has(id)) {
      const mesh = { id, material, vertices: [], indices: [] };
      batches.set(id, mesh);
      tile.meshes.push(mesh);
    }
    const mesh = batches.get(id), k = mesh.vertices.length;
    mesh.vertices.push(...vertices);
    mesh.indices.push(k, k + 1, k + 2);
    if (vertices.length > 3) mesh.indices.push(k, k + 2, k + 3);
  };
}

// Each side has one solid quad and at most one window grid. The last two
// points of the grid give the pane size and the horizontal and vertical pitch.
function block(face, ring, floors, wall, roof, rise) {
  const top = floors * 3 + 0.4;
  const eaves = ring.map(p => [...p, top]);
  if (rise) {
    const [a, b, c, d] = eaves;
    const ridge = (p, q) => [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2, top + rise];
    const l = ridge(d, a), r = ridge(b, c);
    face(roof, a, b, r, l);
    face(roof, c, d, l, r);
    face(wall, b, c, r);
    face(wall, d, a, l);
  } else face(roof, ...eaves);
  for (const [i, a] of ring.entries()) {
    const b = ring[(i + 1) % 4];
    face(wall, [...a, 0], [...b, 0], [...b, top], [...a, top]);
    if (i % 2 && floors < 10) continue;
    const dx = b[0] - a[0], dy = b[1] - a[1], length = Math.hypot(dx, dy);
    const pitch = length / Math.min(16, Math.floor(length / 3.6));
    const left = (pitch - 1.65) / 2, right = length - left, high = top - 1;
    const point = (u, z) => [a[0] + (u * dx + 0.08 * dy) / length, a[1] + (u * dy - 0.08 * dx) / length, z];
    face('bp.work/' + wall, point(left, 1), point(right, 1), point(right, high), point(left, high),
      point(left + 1.65, 2.4), point(left + pitch, 4));
  }
}

export function skyline(half, tileAt, seed, compact) {
  const pick = random(seed + 19), woods = noise(seed + 53);
  const cover = (x, y) => {
    const patch = woods(x / 460, y / 460);
    if (patch < -0.25) return 'forest';
    if (patch > -0.08 && Math.hypot(x, y) < 2800) return 'urban';
    return 'meadow';
  };
  const rim = new Horizon({
    inner: [[-half, half], [half, -half]], outer: 3600, height: () => 0, cell: compact ? 150 : 75, skirt: 0, cover,
  }, {
    terrain: 'meadow', cover: { urban: 'urban', forest: 'forest' }, canopy: 'hedge',
  }, { seed });
  for (const sector of rim.tiles('horizon', { sectors: 8 })) {
    const [x0, y0, x1, y1] = bounds(sector.meshes.flatMap(m => m.vertices));
    tileAt((x0 + x1) / 2, (y0 + y1) / 2).meshes.push(...sector.meshes);
  }

  // Neighbours tend to follow the same street, with occasional cross
  // streets and point towers. Keep space between roofs and at the map edge.
  const occupied = new Obstacles(80), batches = new Map();
  for (let i = 0; i < (compact ? 320 : 610); i++) {
    const angle = pick() * 2 * Math.PI, distance = half + 90 + pick() * 1740;
    const bearing = pick() * Math.PI;
    const place = frame([distance * Math.cos(angle), distance * Math.sin(angle), 0], bearing);
    const storeys = 3 + Math.floor(pick() * 5), count = 4 + Math.floor(pick() * 6);
    for (let j = 0; j < count; j++) {
      const [x, y] = place(260 * (pick() - 0.5), 185 * (pick() - 0.5), 0);
      if (cover(x, y) !== 'urban') continue;
      const tower = pick() < 0.13;
      const w = tower ? 18 + pick() * 10 : 24 + pick() * 44, d = 12 + pick() * 10;
      const radius = Math.hypot(w, d) / 2 + 5;
      if (Math.max(Math.abs(x), Math.abs(y)) < half + 80 + radius || !occupied.free(x, y, radius)) continue;
      const yaw = bearing + (pick() < 0.3 ? Math.PI / 2 : 0) + (pick() - 0.5) * 0.18;
      const ring = boxRing({ at: [x, y], size: [w, d], yaw });
      if (ring.some(p => cover(...p) === 'forest')) continue;
      occupied.circle([x, y], radius);
      const floors = tower ? 10 + Math.floor(pick() * 6) : storeys + Math.floor(pick() * 3) - 1;
      const rise = floors <= 4 && d < 18 && pick() < 0.55 ? d * 0.21 : 0;
      const roof = rise ? (pick() < 0.4 ? 'clayRoof' : 'slateRoof') : (pick() < 0.7 ? 'flatRoof' : 'bp.felt');
      block(batch(tileAt(x, y), batches), ring, floors, walls[Math.floor(pick() * walls.length)], roof, rise);
    }
  }
}
