import assert from 'node:assert/strict';
import test from 'node:test';
import * as kit from '../kit/index.js';
import { ways, nodes } from '../examples/jastarnia/map.js';
import { along, coast, ground, peninsula, place, seam } from '../examples/jastarnia/peninsula.js';
import { canopy, survey, terrain } from '../examples/jastarnia/survey.js';

const { materials, models, tiles } = peninsula(kit);
const meshes = tiles.flatMap(t => t.meshes), poses = tiles.flatMap(t => t.instances);
const land = new Set(['localYard', 'localSand', 'localStraw', 'localFloor', 'localMarsh', 'localGrass']);
const station = ([x, y]) => along[0] * x + along[1] * y;
const spit = ways.find(w => w.tags.natural === 'isthmus').line;
const elevation = ([x, y, z = ground(x, y)]) => z + (x * x + y * y) / (2 * 6_371_000);
const cross = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1]);

test('the terrain fills the OSM isthmus up to the mainland without closing the fishing harbour', () => {
  const [ring] = kit.cut(spit, p => station(p) - seam);
  const area = ring.reduce((sum, p, i) => sum + cross([0, 0], p, ring[(i + 1) % ring.length]) / 2, 0);
  let built = 0;
  for (const { material, vertices, indices } of meshes) {
    if (!land.has(material)) continue;
    for (let i = 0; i < indices.length; i += 3) {
      const a = vertices[indices[i]], b = vertices[indices[i + 1]], c = vertices[indices[i + 2]];
      built += cross(a, b, c) / 2;
      if (i % 87 !== 0) continue;
      const [x, y, z] = a.map((v, k) => (v + b[k] + c[k]) / 3);
      assert.ok(Math.abs(ground(x, y) - z) < 1e-6);
    }
  }
  assert.ok(built > 31_000_000 && Math.abs(built - Math.abs(area)) < 0.01);
  for (const p of spit.filter(p => station(p) >= seam)) {
    const z = elevation(p);
    assert.ok(Math.abs(z) < 0.001 || Math.abs(z - 1.7) < 0.001, 'bank height at ' + p);
  }
  assert.ok(ground(-380, -495) < 0 && ground(-380, -805) < 0);
  assert.ok(ground(-415.8, -806.7) > 1 && ground(-336.9, -806.6) > 1);
});

test('the town, dunes and woodland use the surveyed ground and canopy in metres', () => {
  if (survey) for (const t of [-180, -80, 0, 100, 150, 200]) {
    const p = place(0, t);
    assert.ok(Math.abs(elevation(p) - terrain(...p)) < 0.01);
  }
  const woods = ways.filter(w => w.tags.natural === 'wood' || w.tags.landuse === 'forest')
    .map(w => [w.line, ...w.holes]);
  const trees = poses.filter(p => p.model === 'localPine' || p.model === 'localBirch');
  assert.ok(trees.length > 500);
  for (const { at: [x, y, z], model, scale } of trees) {
    assert.ok(woods.some(rings => kit.insideArea(rings, x, y)));
    const base = ground(x, y);
    assert.ok(z <= base && z > base - 0.25);
    const crown = Math.max(...models[model].parts.filter(p => p.shape === 'card')
      .map(p => p.center[2] + p.size[0] * Math.abs(Math.sin(p.tilt)) / 2));
    if (survey) assert.ok(Math.abs(z + crown * scale[2] - base - canopy(x, y)) < 0.01);
    else assert.ok(crown * scale[2] > 1);
  }
});

test('shore profiles share the sea datum and the bay has a shallower shelf', () => {
  for (const s of [-2300, -900, -450, 700, 1500, 2700]) {
    const { bay, baltic } = coast(s);
    assert.ok(baltic > bay + 400);
    for (const t of [bay, baltic]) assert.ok(Math.abs(elevation(place(s, t))) < 0.001);
    assert.ok(Math.abs(elevation(place(s, bay - 30)) + 0.54) < 0.001);
    assert.ok(Math.abs(elevation(place(s, baltic + 30)) + 1.35) < 0.001);
    assert.ok(elevation(place(s, baltic - 8)) > 0.1);
  }
  assert.ok(ground(...place(seam - 1, -900)) < 0);
});

test('summer details sit on land and leave the Baltic waterline clear', () => {
  const walkers = poses.filter(p => p.model === 'localWalker' || p.model === 'localSailor');
  assert.ok(walkers.length);
  for (const { at: [x, y, z] } of walkers) {
    assert.ok(kit.inside(spit, x, y));
    assert.ok(Math.abs(ground(x, y) - z) < 0.001);
  }
  for (const cloth of ['localAqua', 'localCoral', 'localGold']) {
    const groups = meshes.filter(m => m.material === cloth);
    assert.ok(groups.length);
    for (const { vertices } of groups) assert.ok(vertices.every(p => elevation(p) > 0));
  }
});

test('the lighthouse and channel markers use mapped positions and the fleet floats clear of land', () => {
  const marks = nodes.filter(({ tags }) => ['light_major', 'buoy_lateral'].includes(tags['seamark:type']));
  for (const { at: [x, y], tags } of marks) {
    const pose = poses.find(p => p.at[0] === x && p.at[1] === y);
    assert.ok(pose);
    if (tags.man_made === 'lighthouse') {
      assert.equal(pose.model, 'localLighthouse');
      assert.ok(pose.at[2] >= ground(x, y));
    } else assert.ok(pose.model.endsWith('Buoy') && Math.abs(elevation(pose.at)) < 0.001);
  }
  const boats = poses.filter(p => /Yacht|Cruiser|Sloop|Cutter|Trawler|Runabout|Sailboat|FishingBoat/.test(p.model));
  const piers = ways.filter(w => w.tags.man_made === 'pier' && w.tags.area !== 'yes');
  assert.ok(boats.length > 80);
  for (const boat of boats) {
    assert.ok(Math.abs(elevation(boat.at)) < 0.001);
    const hull = models[boat.model].parts[0], local = kit.frame(boat.at, boat.yaw);
    const [rx, ry] = hull.size.map((m, i) => m * hull.taper * boat.scale[i] / 2);
    for (let i = 0; i < 8; i++) {
      const angle = i * Math.PI / 4;
      const [x, y] = local(rx * Math.cos(angle), ry * Math.sin(angle), 0);
      assert.ok(!kit.inside(spit, x, y), boat.id);
      assert.ok(piers.every(p => kit.toLine(x, y, p.line) > 1.125), boat.id);
    }
  }
});

test('land uses valid indexed meshes and has no collapsed triangles at GPU precision', () => {
  for (const list of [tiles, meshes, poses])
    assert.equal(new Set(list.map(item => item.id)).size, list.length);
  let corners = 0, positions = 0;
  for (const { material, vertices, indices, blend, id } of meshes) {
    assert.ok(materials[material] && vertices.every(p => p.every(Number.isFinite)));
    if (blend) {
      assert.ok(materials[blend.material]);
      assert.equal(blend.weights.length, vertices.length);
      assert.ok(blend.weights.every(w => w >= 0 && w <= 1));
    }
    if (land.has(material)) {
      corners += indices.length;
      positions += vertices.length;
    }
    const points = vertices.map(p => p.map(Math.fround));
    for (let i = 0; i < indices.length; i += 3) {
      const a = points[indices[i]], b = points[indices[i + 1]], c = points[indices[i + 2]];
      const z = cross(a, b, c);
      if (land.has(material)) assert.ok(z > 0, id);
      else {
        const x = (b[1] - a[1]) * (c[2] - a[2]) - (c[1] - a[1]) * (b[2] - a[2]);
        const y = (b[2] - a[2]) * (c[0] - a[0]) - (c[2] - a[2]) * (b[0] - a[0]);
        assert.ok(x * x + y * y + z * z > 0, id);
      }
    }
  }
  assert.ok(positions * 3 < corners);
  for (const { model, at, scale } of poses)
    assert.ok(models[model] && at.every(Number.isFinite) && scale.every(n => n > 0));
  for (const { parts, distant } of Object.values(models)) {
    assert.ok(parts.every(p => materials[p.material]));
    if (distant) assert.ok(models[distant.model]);
  }
});
