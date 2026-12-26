import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { Buildings, GeometryLimitError } from '../city/index.js';
import { frame, house, Shapes } from '../kit/index.js';

const cityUrl = new URL('../city/index.js', import.meta.url).href;
registerHooks({ resolve: (name, context, next) => (name === '@map3d/city' ? { url: cityUrl, shortCircuit: true } : next(name, context)) });

const style = {
  wallPalette: ['cream', 'ochre'],
  facades: {
    brick: 'brick',
    cornice: 'cornice',
    railing: 'railing',
    canopy: 'canopy',
    steps: 'steps',
    awning: 'awning',
    awningAlt: 'awningAlt',
    awningTrim: 'awningTrim',
    shopLit: 'shopLit',
    hvac: 'hvac',
    soffit: 'soffit',
    platform: 'platform',
    steel: 'steel',
    safety: 'safety',
  },
  roofMaterials: { clay: 'clay', chimney: 'chimney' },
  flatRoof: 'flat',
  pitchedRoof: 'clay',
  glazing: 'glass',
  trim: 'trim',
  balconyKinds: ['apartments'],
  balconyEvery: 2,
  balconyDepth: 0.9,
  bayWidth: 3,
  storeyHeight: 3.2,
  windowWidth: 1.3,
  windowHeight: 1.5,
  sillHeight: 0.85,
  roofSlope: 0.5,
  occupied: { glazing: 'lit', fraction: 0.35 },
};

const box = (x, y, w, d) => [[x, y], [x + w, y], [x + w, y + d], [x, y + d]];
const pointIn = (x, y, ring) => {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
};
const find = (meshes, suffix) => meshes.find(m => m.id.endsWith(suffix));

test('architectural relief options are deterministic and strictly opt-in', () => {
  const plain = { key: 'plain', outer: box(0, 0, 18, 10), levels: 4, roof: { shape: 'gabled' } };
  const plainMeshes = new Buildings({ buildings: [plain] }, style).meshes('t');
  assert.equal(plainMeshes.some(m => /\/(cornice|eaves|dormers|awnings|canopy|soffit|columns|penthouses)/.test(m.id)), false);

  const detailed = {
    key: 'rich',
    outer: box(0, 0, 24, 12),
    levels: 4,
    kind: 'apartments',
    roof: { shape: 'gabled' },
    cornice: { depth: 0.3, height: 0.22, belts: true },
    eaves: 0.38,
    balconies: { style: 'railing', every: 2, depth: 0.88 },
    shopfront: { awnings: true, lit: true },
    entrance: { canopy: true, steps: true },
    roofDetails: { chimneys: true, dormers: true },
  };
  const quarter = { buildings: [detailed], streets: [{ line: [[-10, -5], [34, -5]] }] };
  const a = new Buildings(quarter, style, { seed: 5 }).meshes('t');
  const b = new Buildings(JSON.parse(JSON.stringify(quarter)), style, { seed: 5 }).meshes('t');
  assert.deepEqual(a, b);
  for (const role of ['/cornice', '/eaves', '/eaves/fascia', '/railing', '/canopy', '/steps', '/awnings', '/shopfront/lit', '/dormers', '/dormers/windows', '/chimneys', '/caps']) {
    assert.ok(find(a, role), `expected ${role} mesh`);
  }
  // Chimneys and dormers remain strictly within building outer footprint; eaves never rise above eaves height.
  for (const role of ['/dormers', '/chimneys']) {
    const m = find(a, role);
    for (const [x, y] of m.vertices) assert.ok(pointIn(x, y, detailed.outer), `${role} vertex outside footprint at ${x},${y}`);
  }
  const eavesLevel = 4 * style.storeyHeight;
  for (const role of ['/eaves', '/eaves/fascia']) {
    const m = find(a, role);
    for (const [, , z] of m.vertices) {
      assert.ok(z <= eavesLevel + 0.05, `${role} vertex rose above eaves (${z} > ${eavesLevel})`);
    }
  }
});

test('balcony modes (solid, railing, bay) and disable flag behave cleanly', () => {
  const street = [{ line: [[-5, -4], [25, -4]] }];
  const solid = new Buildings({ buildings: [{ key: 's', outer: box(0, 0, 15, 9), levels: 3, balconies: { style: 'solid', every: 2, depth: 0.85 } }], streets: street }, style).meshes('t');
  assert.ok(find(solid, '/balconies') && !find(solid, '/railing') && !find(solid, '/bays'));

  const bay = new Buildings({ buildings: [{ key: 'b', outer: box(0, 0, 15, 9), levels: 3, balconies: { style: 'bay', every: 2, depth: 0.7 } }], streets: street }, style).meshes('t');
  assert.ok(find(bay, '/bays') && !find(bay, '/balconies'));

  const off = new Buildings({ buildings: [{ key: 'o', outer: box(0, 0, 15, 9), levels: 3, kind: 'apartments', balconies: false }], streets: street }, style).meshes('t');
  assert.equal(Boolean(find(off, '/balconies')), false);
});

test('chimneys and dormers of turned houses have square corners', () => {
  const turn = ([x, y]) => [x * 0.8 - y * 0.6, x * 0.6 + y * 0.8];
  const house = { key: 'turned', outer: box(0, 0, 18, 10).map(turn), levels: 4, roof: { shape: 'gabled' }, roofDetails: { chimneys: true, dormers: true } };
  const meshes = new Buildings({ buildings: [house] }, style).meshes('t');
  for (const role of ['/chimneys', '/caps', '/dormers']) {
    const { vertices } = find(meshes, role);
    for (let i = 0; i < vertices.length; i += 24) {
      const apart = (a, b) => Math.hypot(...[0, 1, 2].map(k => vertices[i + a][k] - vertices[i + b][k]));
      // The lid of a box is its fifth face.
      assert.ok(Math.abs(apart(16, 18) - apart(17, 19)) < 1e-9, `${role} ${i / 24}: ${apart(16, 18)} and ${apart(17, 19)}`);
    }
  }
});

test('flat roof penthouses, HVAC, skylights and parapet respect courtyard holes and detail levels', () => {
  const outer = box(0, 0, 32, 24), hole = box(10, 8, 12, 8);
  const b = {
    key: 'flat',
    outer,
    holes: [hole],
    levels: 5,
    roof: { shape: 'flat' },
    cornice: { depth: 0.25, parapet: 0.6 },
    roofDetails: { penthouses: true, hvac: true, skylights: true },
  };
  const near = new Buildings({ buildings: [b] }, style).meshes('t', { detail: 'near' });
  const middle = new Buildings({ buildings: [b] }, style).meshes('t', { detail: 'middle' });
  const far = new Buildings({ buildings: [b] }, style).meshes('t', { detail: 'far' });

  for (const role of ['/penthouses', '/penthouses/caps', '/hvac', '/skylights']) {
    const m = find(near, role);
    assert.ok(m, `missing ${role} in near detail`);
    for (const [x, y] of m.vertices) {
      assert.ok(pointIn(x, y, outer) && !pointIn(x, y, hole), `${role} vertex leaked into hole or outside roof: ${x},${y}`);
    }
  }
  const corniceMaxZ = Math.max(...find(near, '/cornice').vertices.map(v => v[2]));
  assert.ok(corniceMaxZ > 16.5, `flat roof parapet extends above eaves (${corniceMaxZ})`);
  assert.ok(find(middle, '/penthouses') && !find(middle, '/hvac') && !find(middle, '/skylights'));
  assert.deepEqual(far.map(m => m.id), ['t/flat/0/walls', 't/flat/0/roof']);
});

test('minHeight creates cantilevered underside soffit and openGround creates colonnade columns', () => {
  const skybridge = new Buildings({
    buildings: [{ key: 'sky', outer: box(0, 0, 12, 8), levels: 4, minHeight: 4.5, roof: { shape: 'flat' } }],
  }, style).meshes('t');
  const walls = find(skybridge, '/walls');
  const soffit = find(skybridge, '/soffit');
  assert.ok(soffit && soffit.indices.length >= 6);
  assert.ok(Math.min(...walls.vertices.map(v => v[2])) >= 4.5 - 1e-6);
  // Check -Z winding on soffit triangle
  const [a, b, c] = soffit.indices.slice(0, 3).map(i => soffit.vertices[i]);
  const nz = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  assert.ok(nz < 0, `expected downward -Z normal on soffit, got ${nz}`);

  const colonnade = new Buildings({
    buildings: [{ key: 'col', outer: box(0, 0, 18, 12), levels: 4, openGround: { height: 3.4, spacing: 4 }, roof: { shape: 'flat' } }],
  }, style).meshes('t');
  assert.ok(find(colonnade, '/columns') && find(colonnade, '/soffit') && find(colonnade, '/core'));
});

test('station canopy generates open platform, columns, canopy roof and safety line per LOD', () => {
  const stop = { key: 'st', outer: box(0, 0, 36, 6), levels: 1, canopy: { platformHeight: 0.72, roofHeight: 5.1, postSpacing: 9 } };
  const near = new Buildings({ buildings: [stop] }, style).meshes('t', { detail: 'near' });
  const far = new Buildings({ buildings: [stop] }, style).meshes('t', { detail: 'far' });
  for (const role of ['/platform', '/canopy/roof', '/canopy/soffit', '/canopy/fascia', '/canopy/safety', '/canopy/columns']) {
    assert.ok(find(near, role), `missing ${role}`);
  }
  assert.equal(find(near, '/walls'), undefined);
  assert.ok(!find(far, '/canopy/columns') && !find(far, '/canopy/safety'));
});

test('blindWalls suppresses openings and details along buried party walls', () => {
  const party = new Buildings({
    buildings: [{ key: 'left', outer: box(0, 0, 12, 10), levels: 4, blindWalls: 'auto', cornice: true, eaves: 0.35, roof: { shape: 'gabled' } }],
    neighbours: [{ key: 'right', outer: box(12, 0, 12, 10), levels: 5 }],
  }, style).meshes('t');
  const win = find(party, '/windows');
  // East party edge at x = 12 must have zero window vertices.
  assert.equal(win.vertices.some(([x]) => Math.abs(x - 12.045) < 0.01), false);
  const eaves = find(party, '/eaves');
  assert.equal(eaves.vertices.some(([x]) => x > 12.01), false);
});

test('budget limits, validation errors, and kit.house optional canopy work properly', () => {
  const b = { key: 'lim', outer: box(0, 0, 24, 12), levels: 4, cornice: { belts: true }, balconies: { style: 'railing' }, roofDetails: { dormers: true, chimneys: true } };
  const total = new Buildings({ buildings: [b] }, style).meshes('t').reduce((n, m) => n + m.indices.length, 0);
  assert.throws(() => new Buildings({ buildings: [b] }, style).meshes('t', { limit: total - 1 }), GeometryLimitError);

  assert.throws(() => new Buildings({ buildings: [{ key: 'bad', outer: box(0, 0, 8, 8), levels: 2, balconies: { style: 'invalid' } }] }, style), /balconies\.style/);
  assert.throws(() => new Buildings({ buildings: [{ key: 'bad2', outer: box(0, 0, 8, 8), levels: 2, blindWalls: 'yes' }] }, style), /blindWalls/);

  const plainOut = new Shapes();
  const canopyOut = new Shapes();
  const p = frame([0, 0, 0], 0);
  const opts = { w: 10, d: 8, tall: 3.4, pitch: 0.9, wall: 'cream', roof: 'clay', trim: 'trim', plinth: 'plinth', window: 'glass' };
  house(plainOut, p, opts);
  house(canopyOut, p, { ...opts, canopy: true });
  assert.ok(canopyOut.meshes('h').reduce((s, m) => s + m.indices.length, 0) > plainOut.meshes('h').reduce((s, m) => s + m.indices.length, 0));
});
