import test from 'node:test';
import assert from 'node:assert/strict';
import { Buildings } from '../city/index.js';
import { cover, roofProfile, wall } from '../city/roofs.js';
import { creased, surface } from '../city/shape.js';
import { pointInRing } from '../city/relief.js';
import { rectangle } from '../examples/buildings/catalogue.js';

const style = {
  wallPalette: ['w'], facades: {}, roofMaterials: {}, flatRoof: 'r', pitchedRoof: 'p',
  glazing: 'g', trim: 't', balconyKinds: [], balconyEvery: 1, balconyDepth: 1, bayWidth: 3,
  storeyHeight: 3, windowWidth: 1, windowHeight: 1.4, sillHeight: 0.9, roofSlope: 0.5,
};
const courtyard = [rectangle(0, 0, 24, 24), [[8, 8], [8, 16], [16, 16], [16, 8]]];
const l = [[[0, 0], [22, 0], [22, 8], [8, 8], [8, 22], [0, 22]]];
const t = [[[0, 0], [24, 0], [24, 8], [16, 8], [16, 22], [8, 22], [8, 8], [0, 8]]];
const near = (a, b) => assert(Math.abs(a - b) < 0.001, a + ' expected ' + b);
const z = (roof, p) => roof.eaves + Math.min(...roof.planes.map(f => f(p)));

function verify(rings, recipe, expectedArea) {
  const b = { key: 'id', outer: rings[0], holes: rings.slice(1), height: 10, roof: recipe };
  const profile = roofProfile(b.outer, b, style, 0);
  const mesh = surface('top', 'tile');
  cover(mesh, rings, profile);
  near(Math.max(...mesh.vertices.map(p => p[2])), 10);
  let area = 0;
  for (let i = 0; i < mesh.indices.length; i += 3) {
    const tri = mesh.indices.slice(i, i + 3).map(i => mesh.vertices[i]);
    const [[x, y], [a, b], [c, d]] = tri;
    const cross = (a - x) * (d - y) - (b - y) * (c - x);
    assert(cross > 1e-10);
    area += cross * 0.5;
    for (const p of tri) near(p[2], z(profile, p));
    const centre = tri[0].map((n, k) => (n + tri[1][k] + tri[2][k]) / 3);
    near(centre[2], z(profile, centre));
    assert(pointInRing(...centre.slice(0, 2), rings[0]));
    assert(!rings.slice(1).some(ring => pointInRing(...centre.slice(0, 2), ring)));
  }
  near(area, expectedArea);
  for (const path of rings) for (let i = 0; i < path.length; ++i) {
    const side = creased('wall', 'surface');
    wall(side, path.at(i - 1), path[i], -1, profile, { over: () => Infinity, ground: 0 });
    for (let j = 0; j < side.vertices.length; j += 4) {
      const [a, b] = side.vertices.slice(j + 2, j + 4);
      for (let u = 0; u <= 8; ++u) {
        const p = a.map((n, k) => n + (b[k] - n) * u / 8);
        near(p[2], z(profile, p));
      }
    }
  }
  return profile;
}

test('two affine slopes per side keep wall, light envelope and measured ridge together', () => {
  const outer = rectangle(0, 0, 22, 12);
  for (const shape of ['gabled', 'hipped']) {
    const roof = verify([outer], { shape, height: 4.2, break: { run: 0.2, rise: 0.68 } }, 264);
    assert.equal(roof.planes.length, shape === 'hipped' ? 8 : 4);
    near(roof.eaves, 5.8);
    near(z(roof, [11, 1.2]), 5.8 + 2.856);
    near(z(roof, [11, 6]), 10);
  }
  const cheek = verify([outer], { shape: 'halfHipped', height: 4 }, 264);
  near(z(cheek, [0, 6]), 8.2);
  for (const bend of [{ run: 0, rise: 0.3 }, { run: 0.65, rise: 0.3 }, { run: 0.3, rise: 1 }]) {
    const b = { key: 'invalid', outer, levels: 3, roof: { shape: 'hipped', break: bend } };
    assert.throws(() => new Buildings({ buildings: [b] }, style), /roof.break/);
  }
});

test('L, T and courtyard wings have valleys, continuous boundaries and no duplicate or missing area', () => {
  for (const [rings, area] of [[l, 288], [t, 304], [courtyard, 512]]) {
    for (const shape of ['hipped', 'gabled', 'halfHipped']) {
      const recipe = { shape, height: 4, wings: true };
      const roof = verify(rings, recipe, area);
      assert(roof.wings);
      near(roof.wings.height([7, 7]), 1);
      near(roof.wings.height([6, 6]), 2);
      near(roof.wings.height([8, 8]), 0);
      const angle = 0.357, c = Math.cos(angle), s = Math.sin(angle);
      const transform = ([x, y]) => [900 + c * x - s * y, -72 + s * x + c * y];
      const rotated = verify(rings.map(r => r.map(transform)), recipe, area);
      assert(rotated.wings);
      near(rotated.wings.height(transform([7, 7])), 1);
    }
  }
  const broken = verify(courtyard, { shape: 'hipped', height: 4, wings: true, break: { run: 0.2, rise: 0.68 } }, 512);
  assert(broken.wings);
  near(broken.wings.height([4, 0.8]), 2.72);
});

test('centimetre survey rounding and a tenth-degree axis retain all measured wing boundaries', () => {
  for (const degrees of [7.03, 20.48, 37.244, 139.77]) {
    const theta = degrees * Math.PI / 180, c = Math.cos(theta), s = Math.sin(theta);
    const axis = Math.round(degrees * 10) * Math.PI / 1800;
    const round = x => Math.round(x * 100) / 100;
    const transform = ([x, y]) => [round(910.52 + x * c - y * s), round(242.46 + x * s + y * c)];
    for (const shape of ['gabled', 'hipped', 'halfHipped']) for (const rings of [l, t, courtyard]) {
      const actual = rings.map(path => path.map(transform));
      const area = actual.reduce((sum, path) => sum + path.reduce((v, [x, y], i) => {
        const [u, w] = path.at(i - 1);
        return v + (u * y - w * x) / 2;
      }, 0), 0);
      const roof = verify(actual, { shape, height: 4, wings: true,
        ridge: { axis: [Math.cos(axis), Math.sin(axis)] } }, area);
      assert(roof.wings, [degrees, shape, rings[0].length].join('/'));
      assert(Math.abs(roof.wings.height(transform([7, 7])) - 1) < 0.02);
    }
  }
});

test('a slope without a rise uses the broadest wing and a total height still includes the roof', () => {
  for (const [rings, area] of [[l, 288], [t, 304], [courtyard, 512]]) {
    const roof = verify(rings, { shape: 'hipped', slope: 0.6, wings: true }, area);
    near(roof.eaves, 7.6);
    near(roof.frame.rise, 2.4);
    near(roof.wings.height([4, 1]), 0.6);
    const fixed = verify(rings, { shape: 'hipped', slope: 0.6, height: 3, wings: true }, area);
    near(fixed.eaves, 7);
  }
});

test('a fixed ridge across a row and skew walls retain the single triangulated profile', () => {
  const ordinary = { shape: 'hipped', height: 4, wings: true };
  const row = { ...ordinary, ridge: { axis: [1, 0], extent: { along: [0, 32], across: [0, 22] } } };
  const profile = roof => roofProfile(l[0], { roof, wallHeight: 3 }, style, 0);
  assert(!profile(row).wings);
  assert(!profile({ ...ordinary, direction: 0.2 }).wings);
  const skew = [...l[0]];
  skew[2] = [22, 8.2];
  assert(!roofProfile(skew, { roof: ordinary, wallHeight: 3 }, style, 0).wings);
});
