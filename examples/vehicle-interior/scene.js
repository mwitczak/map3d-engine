import { packSource } from '@map3d/engine';
import { Shapes, attach, axle, frame, model, part, stageFrame, step } from '@map3d/kit';

export const duration = 5;
export const moments = {
  ride: { label: 'Ride', time: 0 },
  frame: { label: 'Window frame', time: 0.88 },
  pane: { label: 'Through the pane', time: 0.94 },
  rail: { label: 'Grab rail', time: 1 },
  outside: { label: 'Behind the body', time: 1 },
  kerb: { label: 'From the kerb', time: 1 },
  shadow: { label: 'Seat shadow', time: 0.96 },
  floor: { label: 'Shaded floor', time: 0.96 },
  tunnel: { label: 'Tunnel entry', time: 3 },
  repairs: { label: 'Road and wall repairs', time: 1.65 },
  signs: { label: 'Signs at 1 km', time: 0 },
  offset: { label: 'Cabin at 8,192 m', time: 1 },
};

const speed = 8, half = 3.2;
const passenger = [-0.52, 0.3, 1.64];
const sides = [-1, 1];
const origin = view => view === 'offset' ? 8192 : 0;
const paint = (color, roughness = 0.78, metallic = 0) => ({ color, roughness, metallic });
const materials = {
  body: paint([0.03, 0.46, 0.49], 0.35, 0.18),
  enamel: paint([0.95, 0.9, 0.77], 0.42),
  steel: paint([0.42, 0.52, 0.55], 0.4, 0.6),
  rubber: paint([0.1, 0.13, 0.17]),
  rail: paint([1, 0.72, 0.05], 0.36),
  post: paint([0.96, 0.13, 0.08]),
  road: paint([0.31, 0.34, 0.4]),
  stone: paint([0.67, 0.68, 0.67]),
  brick: paint([0.76, 0.46, 0.33]),
  slate: paint([0.21, 0.32, 0.44]),
  leaf: paint([0.32, 0.55, 0.33]),
};
const interior = { cushion: paint([0.31, 0.64, 0.8]), floor: paint([0.26, 0.3, 0.36]) };
const [roof, glazing] = await Promise.all([
  packSource(JSON.stringify({
    format: 1, id: 'interior', version: '1', models: {}, materials: interior,
    skyVisibility: { cushion: 0.55, floor: 0.25 },
  })),
  packSource(JSON.stringify({
    format: 1, id: 'glazing', version: '1', models: {},
    materials: { pane: paint([0.84, 0.95, 1], 0.08) }, glass: { pane: 0.94 },
  })),
]);

const box = (material, center, size) => part('box', material, center, size);
const jambs = [-2.92, -0.59, 1.19, 2.92];

function pane(center, width, height, across = false) {
  const corner = (u, z) => across ? [u, 0, z] : [0, u, z];
  const a = corner(-0.5, -0.5), b = corner(0.5, -0.5), c = corner(0.5, 0.5), d = corner(-0.5, 0.5);
  return part('facets', 'pane', center, across ? [width, 1, height] : [1, width, height],
    { triangles: [[a, b, c], [a, c, d]] });
}

function seat(x, y) {
  return [
    box('steel', [x, y, 0.61], [0.12, 0.46, 0.38]),
    box('cushion', [x, y, 0.83], [0.74, 0.72, 0.12]),
    box('cushion', [x, y - 0.35, 1.13], [0.74, 0.1, 0.68]),
    box('enamel', [x, y - 0.35, 1.47], [0.74, 0.11, 0.07]),
  ];
}

function section(front, panes) {
  const end = front ? 1 : -1;
  return model([
    box('floor', [0, 0, 0.36], [2.4, 6, 0.14]),
    box('enamel', [0, 0, 2.45], [2.56, 6, 0.18]),
    box('body', [0, end * 2.95, 0.74], [2.4, 0.1, 0.62]),
    box('rubber', [0, end * 2.95, 1.06], [2.4, 0.1, 0.07]),
    panes && pane([0, end * 2.95, 1.7275], 2.4, 1.265, true),
    sides.map(k => [
      box('body', [k * 1.24, 0, 0.865], [0.08, 6, 0.37]),
      box('body', [k * 1.24, end * -0.725, 0.51], [0.08, 4.55, 0.34]),
      box('body', [k * 1.24, end * 2.665, 0.51], [0.08, 0.67, 0.34]),
      box('enamel', [k * 1.22, 0, 1.08], [0.12, 6, 0.06]),
      box('body', [k * 1.24, 0, 2.29], [0.08, 6, 0.14]),
      jambs.map(y => box('enamel', [k * 1.24, y, 1.665], [0.08, 0.14, 1.11])),
      panes && jambs.slice(1).map((y, i) => pane([k * 1.28, (jambs[i] + y) / 2, 1.665], y - jambs[i] - 0.14, 1.11)),
      axle('rubber', [k * 1.13, end * 1.94, 0.35], 0.7, 0.23),
      axle('steel', [k * 1.26, end * 1.94, 0.35], 0.36, 0.04),
      box(front ? 'enamel' : 'post', [k * 0.89, end * 3, 0.75], [0.28, 0.05, 0.14]),
      seat(k * 0.71, -1.6),
    ]),
    seat(0.65, 0.62), seat(0.65, 2.08),
    part('frustum', 'rail', [-0.17, 0.3, 1.395], [0.044, 0.044, 1.93]),
    [0.48, 2.31].map(z => part('frustum', 'steel', [-0.17, 0.3, z], [0.065, 0.065, 0.1])),
    front && [
      box('floor', [0, -half, 0.36], [2.24, 0.76, 0.14]),
      box('rubber', [0, -half, 2.42], [2.24, 0.76, 0.12]),
      sides.map(k => Array.from({ length: 7 }, (_, i) =>
        box('rubber', [k * (1.09 + i % 2 * 0.06), -half + (i - 3) * 0.11, 1.395], [0.09, 0.11, 1.93]))),
    ],
  ]);
}

function mapFace(mesh, plane, coordinate) {
  const unit = x => Math.min(1, Math.max(0, x));
  mesh.uv = mesh.vertices.map(() => [0, 0]);
  for (let i = 0; i < mesh.indices.length; i += 3) {
    const face = mesh.indices.slice(i, i + 3);
    if (face.every(j => plane(mesh.vertices[j]))) {
      for (const j of face) mesh.uv[j] = coordinate(mesh.vertices[j]).map(unit);
    }
  }
}

function street(at, repairs) {
  const shapes = new Shapes();
  const add = (material, center, size) => shapes.box(material, at, center, size);
  if (repairs) {
    add('road', [0, -40.5, -0.1], [7.2, 119, 0.2]);
    add('repair', [0, 21.5, -0.1], [7.2, 5, 0.2]);
    add('road', [0, 2962, -0.1], [7.2, 5876, 0.2]);
  } else add('road', [0, 2900, -0.1], [7.2, 6000, 0.2]);
  add('stone', [2.46, 7, 0.08], [2.26, 12, 0.16]);
  for (const k of sides) {
    add('stone', [k * 8.8, 2900, 0], [10.4, 6000, 0.28]);
    add('enamel', [k * 3.24, 2900, 0.01], [0.12, 6000, 0.02]);
    for (let i = 0; i < 6; i++) {
      const y = i * 6 - 11, height = 4.6 + i % 3 * 0.55;
      add(i % 2 ? 'brick' : 'enamel', [k * 13, y, height / 2], [4, 5.94, height]);
      add('slate', [k * 13, y, height], [4.3, 6, 0.24]);
      add('slate', [k * 10.96, y, 1.34], [0.1, 4.8, 2.4]);
      add(i % 2 ? 'body' : 'brick', [k * 10.57, y, 2.63], [1, 5.2, 0.18]);
      for (const j of [-1, 0, 1]) add('slate', [k * 10.96, y + j * 1.64, 3.67], [0.1, 1, 1.24]);
      add('brick', [k * 6, y + 2.5, 1.3], [0.25, 0.25, 2.6]);
      add('leaf', [k * 6, y + 2.5, 3.1], [2.2, 2.2, 2.3]);
    }
    add('rubber', [k * 3.96, 54, 2.3], [0.8, 60, 4.6]);
    add('rail', [k * 3.54, 54, 0.88], [0.05, 60, 0.13]);
    add(repairs && k === 1 ? 'wornWall' : 'stone', [k * 4.43, 24.5, 2.3], [1.8, 1, 4.6]);
    add('steel', [k * 8, 1100.4, 5], [0.4, 0.4, 10]);
  }
  add('rubber', [0, 54, 4.5], [7.12, 60, 0.6]);
  add('stone', [0, 24.5, 4.89], [10.66, 1, 1.4]);
  for (let y = 26; y < 84; y += 6) add('slate', [0, y, 4.1], [7.1, 0.35, 0.2]);
  const meshes = shapes.meshes('street');
  if (repairs) {
    const mesh = material => meshes.find(m => m.material === material);
    mapFace(mesh('repair'), ([,, z]) => z === 0, ([x, y]) => [x / 7.2 + 0.5, (24 - y) / 5]);
    mapFace(mesh('wornWall'), ([, y]) => y === 24, ([x,, z]) => [(x - 3.53) / 1.8, 1 - z / 4.6]);
  }
  return { id: 'street', meshes, instances: [] };
}

export function scene(view = 'ride', { panes = true, shade = true, repairs } = {}) {
  const at = frame([0, origin(view), 0], 0), post = new Shapes();
  post.box('post', at, [1.38, 8, 1.4], [0.1, 0.1, 2.8]);
  const signs = [['body', 10, 7], ['post', 16, 5]].map(([material, w, h], i) => {
    const y = 1100 + i * 0.2;
    return { id: 'sign/' + i, material, indices: [0, 1, 2, 0, 2, 3],
      vertices: [at(-w, y, 10 - h), at(w, y, 10 - h), at(w, y, 10 + h), at(-w, y, 10 + h)] };
  });
  return {
    format: 1, generator: 1, seed: 42, packs: [shade && roof, panes && glazing, repairs].filter(Boolean),
    materials: shade ? materials : { ...materials, ...interior },
    models: { front: section(true, panes), rear: section(false, panes) },
    tiles: [street(at, repairs), { id: 'post', meshes: post.meshes('post'), instances: [] },
      { id: 'signs', meshes: signs, instances: [] }],
  };
}

function actor(id, at, yaw) {
  return { id, model: id, at, yaw, scale: [1, 1, 1], tint: [1, 1, 1] };
}

function sections(seconds, offset) {
  const front = actor('front', [0, offset + speed * seconds - passenger[1], 0], 0);
  const joint = attach(front, [0, -half, 0]);
  const yaw = 0.14 * (step(0, 0.8, seconds) - 1);
  const rear = actor('rear', attach({ at: joint, yaw }, [0, -half, 0]), yaw);
  return [front, rear];
}

function camera(view, seconds, front) {
  if (view === 'repairs') return { eye: [2.4, 17.4, 2.1], target: [2.75, 22.9, 1.15] };
  if (view === 'outside') return { eye: [-7, 8, 0.78], target: [1.38, 8, 0.78] };
  if (view === 'kerb') return { eye: [6, 8, 0.78], target: [1.38, 8, 0.78] };
  if (view === 'signs') return { eye: [0, 100 + speed * seconds, 10], target: [0, 1100, 10] };
  const eye = attach(front, passenger);
  if (view === 'shadow') return { eye, target: attach(front, [0.65, 0.62, 0.89]) };
  if (view === 'floor') return { eye, target: attach(front, [0.55, 1.35, 0.43]) };
  if (view === 'pane') return { eye, target: [1.38, 8, eye[2]] };
  const turn = view === 'frame' ? Math.atan2(0.96, 1.9) : step(1, 2, seconds) * Math.PI / 2;
  return { eye, target: [eye[0] + Math.cos(turn), eye[1] + Math.sin(turn), eye[2]] };
}

export function frameAt(seconds, view = 'ride', { cabin = true, autoExposure = true } = {}) {
  const actors = sections(seconds, origin(view));
  return stageFrame({
    time: seconds, ...camera(view, seconds, actors[0]), actors: cabin ? actors : [],
    fovY: Math.PI / 3, near: 0.03, far: 6000, blur: 0,
    environment: {
      sunAzimuth: Math.PI / 2, sunElevation: 32 * Math.PI / 180,
      daylight: 1, night: 0, rain: 0, snow: 0, wetness: 0,
      atmosphere: { fog: 0, wind: 0, sunScale: 1, snowCover: 0 },
    },
    effects: { sky: 1, srgbInput: true, shadowRange: 120, nearShadowRange: 4, ...(autoExposure && { autoExposure: {} }) },
  });
}
