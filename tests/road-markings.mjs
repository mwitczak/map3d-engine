import assert from 'node:assert/strict';
import test from 'node:test';
import { cross, triangles } from './support/triangles.mjs';
import { Buildings, flatGround, GeometryLimitError, Streets } from '../city/index.js';
import { manifest } from '../roads-pl/index.js';
import { paintRoads } from '../examples/city/markings.js';

const { patterns, rules } = manifest();
const style = {
  road: 'road', sidewalk: 'walk', kerb: 'stone', lane: 'paint', crossing: 'zebra', cycleway: 'red',
  sidewalkWidth: 2, kerbWidth: 0.15, kerbHeight: 0.12, lineWidth: 0.12, dashLength: 3, dashGap: 3.5,
  crossingWidth: rules.walkCrossing, stripeWidth: 0.5, stripeGap: 0.5, junctionClearance: 1, markings: patterns,
};
const ground = flatGround([-48, -32], [48, 32]);
const east = (paint, more) => ({ key: 'way', width: 8, line: [[-60, 0], [60, 0]], paint, ...more });
const draw = (city, options) => new Streets(city, style).meshes('test', { ground, ...options });
const role = (meshes, name) => meshes.filter(m => m.id.endsWith('/' + name));
const vertices = (meshes, name) => role(meshes, name).flatMap(m => m.indices.map(i => m.vertices[i]));
const line = (code, offset = 0) => ({ code, derived: false, offset });
const row = (code, x, direction = 1) => ({ code, derived: false, at: [x, 0], direction });
const sign = (code, offset = 0, direction = 1, phase = 0) =>
  ({ code, derived: true, offset, direction, phase, kind: 'legend', repeat: 200 });
const near = (x, y, tolerance = 0.001) => assert.ok(Math.abs(x - y) < tolerance, x + ' != ' + y);

function area(meshes, roleName) {
  let total = 0;
  for (const m of role(meshes, roleName)) for (const face of triangles(m)) total += cross(...face) / 2;
  return total;
}

function ringArea(ring) {
  return Math.abs(ring.reduce((area, p, i) => area + cross([0, 0], p, ring[(i + 1) % ring.length]), 0)) / 2;
}

test('the example keeps lane offsets, turn groups and a clipped station in way order', () => {
  const way = east(undefined, { width: 10, lanes: { forward: 2, backward: 1 } });
  const tags = { highway: 'primary', 'turn:lanes:forward': 'through;left|right', maxspeed: '80', station: 41 };
  const make = tags => paintRoads({ streets: [way], paths: [], crossings: [] }, { ways: { way: tags } }, { streets: style, rules });
  const network = make(tags);
  const { paint } = network.streets[0];
  assert.deepEqual(paint.lines.map(l => l.code), ['P-4', 'P-1a']);
  near(paint.lines[0].offset, -5 / 3);
  near(paint.lines[1].offset, 5 / 3);
  assert.equal(paint.station, 41);
  assert.deepEqual(paint.symbols.map(s => s.code.split('.')[0]), ['P-8e', 'P-8d']);
  assert(paint.symbols.every(s => s.direction === 1 && s.approach === rules.arrowRows));
  assert(area(draw(network), 'lane') > 0);
  assert.equal(way.paint, undefined);
  const veto = make({ ...tags, lane_markings: 'no' }).streets[0].paint;
  assert.deepEqual([veto.lines, veto.symbols], [[], []]);
});

test('the example puts bicycles in tagged lanes and split paths without inventing a crossing', () => {
  const street = east(undefined, { width: 9, lanes: { forward: 1, backward: 1 } });
  const path = { key: 'path', kind: 'cycleway', width: 2.2, line: [[0, -31], [0, 31]] };
  const ways = {
    way: { highway: 'secondary', width: '9', 'cycleway:right': 'lane', 'cycleway:right:width': '1.5' },
    path: { highway: 'path', bicycle: 'designated', foot: 'designated', segregated: 'yes' },
  };
  const network = paintRoads({ streets: [street], paths: [path], crossings: [] }, { ways }, { streets: style, rules });
  const { paint, bikes } = network.streets[0];
  assert.deepEqual(bikes, { right: 1.5 });
  assert.equal(paint.symbols[0].code, 'P-23');
  near(paint.symbols[0].offset, 3.75);
  const split = network.paths[0];
  assert.equal(split.width, rules.segregated);
  assert.deepEqual(split.paint.symbols.map(s => s.code), ['P-23', 'P-26', 'P-23', 'P-26']);
  assert(split.paint.symbols.every(s => s.code === 'P-23' ? s.offset > 0 : s.offset < 0));
  const meshes = draw(network);
  assert(area(meshes, 'bike-lane') > 0 && area(meshes, 'symbol') > 0);
  assert(area(meshes, 'path-mark') > 0 && area(meshes, 'path-panel') > 0);
  assert.equal(area(meshes, 'bike-crossing'), 0);
});

test('a marked point crossing can share one city with buildings', () => {
  const city = { streets: [east()], crossings: [{ at: [0, 0], width: 2 }], buildings: [] };
  new Streets(city, style);
  assert.deepEqual(new Buildings(city).meshes('walls'), []);
  assert.throws(() => new Streets(city, { ...style, markings: undefined }), /width and cycle need a line/);
});

test('the regional data is independent, metric and transferable', () => {
  const local = manifest();
  local.patterns.lines['P-1a'][0].width = 9;
  assert.equal(manifest().patterns.lines['P-1a'][0].width, 0.12);
  assert.deepEqual(JSON.parse(JSON.stringify(manifest())), manifest());
  assert.equal(new Set(Object.values(rules.arrows)).size, 9);
  for (const code of [...Object.values(rules.arrows), rules.bus, rules.bicycle, rules.pedestrians])
    assert.ok(patterns.glyphs[code]);
  for (const code of Object.values(rules.controls)) assert.ok(patterns.rows[code]);
});

test('one metre of every part of a line is accounted for, including both strokes and the warning arrow', () => {
  for (const [code, strokes] of Object.entries(patterns.lines)) {
    const city = { streets: [east({ lines: [line(code)] })] };
    const made = draw(city, { ground: flatGround([-36, -8], [36, 8]) });
    let expected = 0;
    for (const stroke of strokes) {
      const { dash, gap, width, glyph } = stroke;
      expected += 72 * width * (dash ? dash / (dash + gap) : 1);
      if (glyph) expected += 72 / (dash + gap) * ringArea(patterns.glyphs[glyph].polygons[0][0]);
    }
    near(area(made, 'lane'), expected);
    near(area(made, 'lane') + area(made, 'asphalt'), 72 * 8);
  }
  assert.deepEqual(patterns.lines['P-1a'], [{ width: 0.12, dash: 4, gap: 8 }]);
  assert.deepEqual(patterns.lines['P-1b'], [{ width: 0.12, dash: 2, gap: 4 }]);
  assert.deepEqual(patterns.lines['P-7a'], [{ width: 0.24, dash: 1, gap: 1 }]);
});

test('a warning arrow replaces every third dash with a metre clear on each side', () => {
  const street = east({ station: -60, lines: [line('P-6a')] });
  const sample = (a, b) => draw({ streets: [street] }, { ground: flatGround([a, -4], [b, 4]) });
  for (const shift of [-18, 0, 18]) {
    for (const [a, b] of [[0, 4], [12, 16]]) near(area(sample(a + shift, b + shift), 'lane'), 4 * 0.12);
    for (const [a, b] of [[4, 5], [11, 12], [16, 18]]) near(area(sample(a + shift, b + shift), 'lane'), 0);
    near(area(sample(5 + shift, 11 + shift), 'lane'), ringArea(patterns.glyphs['P-6a'].polygons[0][0]));
  }
});

test('asymmetric marks mirror with the way and dashes agree at a reversal of canonical direction', () => {
  function inspect(reverse, mirror) {
    const road = east({ lines: [{ ...line('P-3b'), mirror }] });
    if (reverse) road.line.reverse();
    const sheet = flatGround([-40, 0], [40, 8]);
    return area(draw({ streets: [road] }, { ground: sheet }), 'lane');
  }
  near(inspect(false, false), 80 * 0.12);
  near(inspect(true, false), 40 * 0.12);
  near(inspect(false, true), 40 * 0.12);
  near(inspect(true, true), 80 * 0.12);
  const city = { streets: [east({ station: 0, lines: [line('P-1b')] }, { line: [[30, 0], [11, 0], [-30, 0]] })] };
  near(area(draw(city), 'lane'), 20 * 0.12);
});

for (const detail of ['full', 'compact']) test(detail + ' glyphs have simple edges, open counters and exactly their drawn area on either heading', () => {
  const { patterns: markings } = manifest(detail);
  for (const [code, glyph] of Object.entries(markings.glyphs)) {
    assert.equal(glyph.width, patterns.glyphs[code].width);
    assert.equal(glyph.length, patterns.glyphs[code].length);
    let expected = 0;
    for (const [outline, ...holes] of glyph.polygons) {
      expected += ringArea(outline) - holes.reduce((n, r) => n + ringArea(r), 0);
      const edges = [outline, ...holes].flatMap(r => r.map((p, i) => [p, r[(i + 1) % r.length]]));
      for (const [i, [a, b]] of edges.entries()) {
        assert.notDeepEqual(a, b, code);
        for (const [c, d] of edges.slice(i + 1))
          assert.ok(cross(a, b, c) * cross(a, b, d) >= 0 || cross(c, d, a) * cross(c, d, b) >= 0, code);
      }
    }
    for (const dir of [-1, 1]) {
      const made = new Streets({ streets: [east({ symbols: [sign(code, 1.6 * dir, dir)] })] },
        { ...style, markings }).meshes('test', { ground });
      near(area(made, 'symbol'), expected);
      near(area(made, 'symbol') + area(made, 'asphalt'), 96 * 8);
      assert.ok(vertices(made, 'symbol').every(([, y]) => y * dir < 0));
    }
  }
});

test('approach bars have the right footprint, direction and gaps, including one-way roads without a lane count', () => {
  const rows = [row('P-12', -20), row('P-13', 0, -1), row('P-14', 20)];
  const made = draw({ streets: [east({ rows })] });
  near(area(made, 'stop'), 3.6 * 0.5 + 3 * 0.75 * 0.5);
  near(area(made, 'yield'), 5 * 0.5 * 0.7 / 2);
  assert.ok(vertices(made, 'stop').every(([, y]) => y < 0));
  const left = draw({ drivingSide: 'left', streets: [east({ rows })] });
  assert.ok(vertices(left, 'stop').every(([, y]) => y > 0));
  assert.ok(vertices(left, 'yield').every(([, y]) => y < 0));
  near(area(left, 'stop'), area(made, 'stop'));
  near(area(left, 'yield'), area(made, 'yield'));
  const points = vertices(made, 'yield');
  assert.ok(points.every(([, y]) => y > 0));
  near(Math.min(...points.map(([x]) => x)), 0);
  near(Math.max(...points.map(([x]) => x)), 0.7);
  const west = draw({ streets: [east({ rows, flow: -1 })] });
  assert.equal(role(west, 'stop').length, 0);
  near(area(west, 'yield'), 10 * 0.5 * 0.7 / 2);
  const none = draw({ streets: [east({}, { line: [[-60, 0], [0, 0], [60, 0]] }),
    { key: 'side', width: 6, line: [[0, 0], [0, 30]] }] });
  assert.equal(area(none, 'yield') + area(none, 'stop'), 0);
});

test('left-hand cycle approaches respect an explicit bike direction and physical divider', () => {
  const bars = bikeFlow => vertices(draw({ drivingSide: 'left', crossings: [{ at: [0, 0] }],
    streets: [east({ divider: 1, bikeFlow }, { width: 12, bikes: { right: 2 } })] }), 'stop');
  const cycle = points => points.filter(([, y]) => y < -4);
  const inferred = cycle(bars(undefined));
  assert.ok(inferred.length && inferred.every(([x]) => x > 0));
  const explicit = cycle(bars({ right: 1 }));
  assert.ok(explicit.length && explicit.every(([x]) => x < 0));
  assert.ok(bars(undefined).some(([x, y]) => x < 0 && y < 0 && y > -1));
});

test('a zebra, a bike crossing and their shared boundary have distinct paint and two conditional rows', () => {
  const city = { streets: [east({ lines: [line('P-2a')] }, { line: [[-60, 0], [0, 0], [60, 0]] })] };
  const walk = { at: [0, 0], derived: false };
  const bike = { line: [[0, 12], [0, -12]], cycle: true, width: 3 };
  for (const [site, red, white, setback] of [[walk, 0, 16, 4], [bike, 20, 4, 3.5], [{ ...bike, combined: true }, 20, 18, 5.25]]) {
    const made = draw({ ...city, crossings: [site] });
    near(area(made, 'bike-crossing'), red);
    near(area(made, 'crossing'), white);
    near(area(made, 'stop'), 2 * 3 * 0.75 * 0.5);
    near(Math.min(...vertices(made, 'stop').map(([x]) => Math.abs(x))), setback);
    assert.ok(vertices(made, 'lane').every(([x]) => Math.abs(x) > 1.5));
  }
  const adjacent = draw({ ...city, crossings: [walk, { ...bike, line: [[3.5, 12], [3.5, -12]] }] });
  assert.ok(area(adjacent, 'bike-crossing') > 0 && area(adjacent, 'crossing') > 14);
  near(area(adjacent, 'stop'), 2 * 3 * 0.75 * 0.5);
  const veto = draw({ ...city, crossings: [bike, { ...walk, marked: false }] });
  assert.equal(area(veto, 'crossing') + area(veto, 'bike-crossing') + area(veto, 'stop'), 0);
});

test('mapped rows take precedence and unmarked paths never create an implicit crossing', () => {
  const street = east({ rows: [row('P-12', -4)] });
  const path = { key: 'path', kind: 'cycleway', line: [[0, 12], [0, -12]], width: 2, paint: {} };
  const city = { streets: [street], paths: [path] };
  assert.equal(area(draw(city), 'bike-crossing'), 0);
  near(area(draw({ ...city, crossings: [{ at: [0, 0] }] }), 'stop'), 3.6 * 0.5 + 3 * 0.75 * 0.5);
});

test('hatching clips to the surveyed polygon and paved carriageway without paint in the gaps', () => {
  for (const code of ['P-21a', 'P-21b']) for (const chevron of [true, false]) {
    const hatch = { code, derived: false, axis: [1, 0], chevron, outline: [[-10, 0], [10, 0], [10, 6], [-10, 6]] };
    const city = { streets: [east({ lines: [line('P-2a', -1)] })], hatches: [hatch] };
    const made = draw(city);
    assert.ok(area(made, 'hatch') > 0 && area(made, 'hatch-base') > 0);
    near(area(made, 'hatch') + area(made, 'hatch-base'), 80);
    near(area(made, 'lane'), 76 * 0.12);
    assert.ok(vertices(made, 'hatch').every(([x, y]) => Math.abs(x) <= 10 && y >= 0 && y <= 4));
    assert.equal(area(draw({ ...city, streets: [east({}, { paved: false })] }), 'hatch'), 0);
  }
});

test('both arms of a chevron preserve normal rib widths and leave the centre gaps open', () => {
  for (const code of ['P-21a', 'P-21b']) {
    const hatch = { code, derived: false, axis: [1, 0], chevron: true, slope: 1,
      outline: [[-10, -3], [10, -3], [10, 3], [-10, 3]] };
    const points = vertices(draw({ streets: [east({})], hatches: [hatch] }), 'hatch');
    const painted = p => {
      for (let i = 0; i < points.length; i += 3) {
        const [a, b, c] = points.slice(i, i + 3);
        if ([cross(a, b, p), cross(b, c, p), cross(c, a, p)].every(n => n >= -1e-6)) return true;
      }
      return false;
    };
    const { width, gap } = patterns.hatches[code];
    const pitch = (width + gap) * Math.SQRT2;
    const half = width / Math.SQRT2;
    const centre = -13 - half + Math.round(13 / pitch) * pitch;
    for (const y of [-2, -0.5, 0, 0.5, 2]) {
      const x = centre + Math.abs(y);
      for (const sign of [-1, 1]) {
        assert.ok(painted([x + sign * (half - 0.01), y]));
        assert.ok(!painted([x + sign * (half + 0.01), y]));
        assert.ok(!painted([x + sign * pitch / 2, y]));
      }
    }
  }
});

test('the two halves of a path have their own material and height, also on an attached track', () => {
  const road = east({ bands: [{ offset: 5.4, width: 2.5, material: 'bricks' }], symbols: [sign('P-23', 5.4)] },
    { walks: { right: 4 } });
  const path = { key: 'cycle', line: [[-32, 14], [0, 14], [32, 16]], width: 5, material: 'red', kind: 'cycleway',
    paint: { bands: [{ offset: -1.5, width: 2, material: 'walk' }], lines: [line('P-2a', -0.5)],
      symbols: [sign('P-23', 1.5, 1, 12), sign('P-23', 0.3, -1, -14)] } };
  const made = draw({ streets: [road], paths: [path] });
  for (const [name, material, z] of [['side-panel', 'bricks', 0.24], ['side-mark', 'paint', 0.24],
    ['cycleway', 'red', 0.02], ['path-panel', 'walk', 0.02], ['path-mark', 'paint', 0.02]]) {
    assert.ok(area(made, name) > 0, name);
    assert.ok(role(made, name).every(m => m.material === material));
    for (const point of vertices(made, name)) near(point[2], z);
  }
});

test('four neighbouring cells and mixed detail agree with an uncut sheet, even through glyph holes', () => {
  const road = east({ lines: [line('P-1a', -2), line('P-4', 2)], symbols: [sign('P-23'), sign('P-22', 0, 1, 16)] });
  const city = { streets: [road], crossings: [{ line: [[-15, -20], [-15, 20]], cycle: true, width: 3 }] };
  const whole = draw(city);
  assert.deepEqual(draw(structuredClone(city)), whole);
  const tiles = [-48, 0].flatMap(x => [-32, 0].flatMap(y =>
    draw(city, { ground: flatGround([x, y], [x + 48, y + 32]), detail: x === y ? 'far' : 'near' })));
  for (const name of ['asphalt', 'lane', 'symbol', 'crossing', 'bike-crossing', 'stop'])
    near(area(tiles, name), area(whole, name));
});

test('coincident borders of two bike lanes never cut a hole across the carriageway', () => {
  const ground = flatGround([-200, -200], [200, 200]);
  const road = {
    key: 'main', width: 8.5, bikes: { left: 1.5, right: 1.5 },
    line: [[2.683585962241252, 40.910100000329805], [-7.176559429002326, -108.61492399976783]],
    paint: {
      station: -5900579.21544337, lines: [line('P-2b', -2.75), line('P-2b', 2.75)],
      symbols: [-1, 1].map(d => ({ ...sign('P-23', d * 3.5, d, d > 0 ? 0 : 5), repeat: 50 })),
    },
  };
  const before = draw({ streets: [{ ...road, bikes: undefined, paint: undefined }] }, { ground });
  const made = draw({ streets: [road] }, { ground });
  const sum = ['asphalt', 'bike-lane', 'lane', 'symbol'].reduce((n, role) => n + area(made, role), 0);
  assert.ok(area(made, 'symbol') > 3);
  near(sum, area(before, 'asphalt'), 0.002);
});

test('a cycle lane between motor lanes changes offset continuously and has its own conditional bar', () => {
  const arm = (key, a, b, offset) => ({
    key, width: 10, line: [[a, 0], [b, 0]],
    paint: { flow: 1, bands: [{ offset, material: 'red', width: 1.5, direction: 1 }] },
  });
  const streets = [arm('first', -60, 0, 0.5), arm('next', 0, 60, 2.5)];
  const city = { streets, crossings: [{ at: [-12, 0] }] };
  const before = structuredClone(city);
  const made = draw(city);
  const join = vertices(made, 'bike-lane').filter(([x]) => Math.abs(x) < 1e-6);
  near(Math.min(...join.map(p => -p[1])), 0.75);
  near(Math.max(...join.map(p => -p[1])), 2.25);
  const bars = vertices(made, 'stop');
  near(Math.max(...bars.map(p => p[0])), -14.5);
  assert.ok(bars.filter(([x]) => x < -15).every(([, y]) => y >= 0.25 || y <= -1.25));
  assert.deepEqual(city, before);
  assert.deepEqual(draw({ ...city, streets: [...streets].reverse() }), made);
});

test('a cycle slot reaches the outer lane across a side road only with compatible travel', () => {
  const approach = east({ flow: 1, bands: [{ offset: 0, width: 1.5, direction: 1, material: 'red' }] },
    { key: 'middle', width: 9, line: [[-60, 0], [0, 0]] });
  const side = { key: 'side', width: 6, line: [[0, 0], [0, -30]] };
  for (const dir of [-1, 1]) {
    const lane = dir === 1 ? 'right' : 'left';
    const flow = { [lane]: dir };
    const next = east({ flow: dir, bikeFlow: flow }, {
      key: 'edge', width: 7, bikes: { [lane]: 1.5 },
      line: dir === 1 ? [[0, 0], [60, 0]] : [[60, 0], [0, 0]],
    });
    const streets = [approach, side, next];
    const made = draw({ streets });
    near(area(made, 'bike-lane'), 96 * 1.5);
    const seam = vertices(made, 'bike-lane').filter(([x]) => Math.abs(x) < 1e-6);
    near(Math.min(...seam.map(p => -p[1])), 0.625);
    near(Math.max(...seam.map(p => -p[1])), 2.125);
    assert.deepEqual(draw({ streets: [...streets].reverse() }), made);
    flow[lane] = -dir;
    const other = vertices(draw({ streets }), 'bike-lane');
    assert.ok(!other.some(([x]) => x > 0.01 && x < 3));
    assert.ok(other.filter(([x]) => Math.abs(x) < 1e-6).every(([, y]) => Math.abs(y) < 0.76));
  }
});

test('a short sample on a crossing arm cannot open a gap in the middle of a continuous cycle lane', () => {
  const lane = {
    key: 'main', line: [[-60, 0], [0, 0], [60, 0]], width: 7,
    bikes: { right: 1.5 }, paint: { bikeFlow: { right: 1 } },
  };
  const crossing = line => ({ key: 'branch', width: 12, line });
  const run = line => area(draw({ streets: [lane, crossing(line)] }), 'bike-lane');
  near(run([[0, 0], [0, -30]]), 96 * 1.5);
  near(run([[0, 0], [0, -2.5], [0, -3], [0, -30]]), 96 * 1.5);
  assert.ok(run([[0, 0], [0, -30], [20, -30], [20, 2]]) < 90 * 1.5);
});

test('a contraflow lane leaves neither short panels nor loose bend joins between junctions', () => {
  const link = east(undefined, { width: 3.5, lanes: { forward: 1 },
    line: [[-5.9, 0], [-3, 0.5], [-1, 1], [0, 1], [1, 1], [3, 0.5], [5.9, 0]] });
  const arms = [-5.9, 5.9].map(x => ({ key: 'arm' + x, width: 8, line: [[x, -24], [x, 0], [x, 24]] }));
  const ways = { way: { highway: 'residential', oneway: 'yes', cycleway: 'opposite_lane' } };
  const network = streets => paintRoads({ streets }, { ways }, { streets: style, rules });
  const open = draw(network([link]));
  assert.ok(area(open, 'bike-lane') > 0 && area(open, 'lane') > 0);
  const city = network([link, ...arms]);
  const made = draw(city);
  for (const name of ['bike-lane', 'lane', 'symbol']) assert.equal(area(made, name), 0);
  const plain = draw({ streets: city.streets.map(({ bikes, paint, ...street }) => street) });
  near(area(made, 'asphalt'), area(plain, 'asphalt'));
});

test('a cycle lane clipped at both ends can still span several short samples', () => {
  const lane = east({ bikeFlow: { right: 1 } }, { bikes: { right: 1.5 },
    line: [[-18, 0], [-1, 0], [0, 0], [1, 0], [18, 0]] });
  const arms = [-6, 6].map(x => ({ key: 'arm' + x, width: 6, line: [[x, -24], [x, 24]] }));
  const made = draw({ streets: [lane, ...arms] }, { ground: flatGround([-3, -8], [3, 8]) });
  near(area(made, 'bike-lane'), 4 * 1.5);
});

test('a clipped dash shorter than the line width disappears only from derived paint', () => {
  const arm = { key: 'arm', width: 6, line: [[-2.05, -24], [-2.05, 24]] };
  const way = derived => east({ station: -60, lines: [{ ...line('P-1b'), derived }] });
  const first = derived => Math.min(...vertices(draw({ streets: [way(derived), arm] }), 'lane')
    .map(([x]) => x).filter(x => x > 0));
  near(first(true), 6);
  near(first(false), 1.95);
  const split = { ...way(true), line: [[-60, 0], [1.95, 0], [60, 0]] };
  near(area(draw({ streets: [split] }), 'lane'), 16 * 2 * 0.12);
});

test('a junction cannot leave a dot of solid divider at an open end', () => {
  const arm = { key: 'arm', width: 6, line: [[5.95, -24], [5.95, 24]] };
  const way = east({ lines: [{ ...line('P-2a'), derived: true }] }, { line: [[1.9, 0], [60, 0]] });
  const made = draw({ streets: [way, arm] });
  near(Math.min(...vertices(made, 'lane').map(([x]) => x)), 9.95);
});

test('paired legends cannot leave a lone pedestrian or bicycle at a short end', () => {
  const pair = [sign('P-23', 0, 1, 0), sign('P-26', 0, 1, 3)].map(s => ({ ...s, group: 2 }));
  const drawPair = end => draw({ paths: [{ key: 'shared', kind: 'cycleway', width: 3,
    line: [[-10, 0], [end, 0]], paint: { symbols: pair } }] });
  assert.equal(area(drawPair(2), 'path-mark'), 0);
  assert.ok(area(drawPair(9), 'path-mark') > 1);
});

test('a bus lane carries turns between its legends, independent of symbol order', () => {
  const label = { ...sign('P-22', 1.6), repeat: 50 };
  const turn = { ...sign('P-8a', 1.6), repeat: 15, kind: 'turn' };
  for (const symbols of [[turn, label], [label, turn]]) {
    const made = draw({ streets: [east({ symbols })] });
    const xs = vertices(made, 'turn-arrow').map(([x]) => Math.abs(x));
    near(Math.min(...xs), 12.5);
    near(area(made, 'turn-arrow'), 6 * ringArea(patterns.glyphs['P-8a'].polygons[0][0]));
    assert.ok(area(made, 'symbol') > 0);
  }
});

test('a short cycling pocket fits the arrow and bicycle as one centred group', () => {
  const pair = { group: 4, repeat: 15 };
  for (const dir of [-1, 1]) {
    const symbols = [
      { ...sign('P-8e', 0, dir), ...pair, kind: 'turn', scale: 0.5 },
      { ...sign('P-23', 0, dir, -dir * 2.4), ...pair, scale: 0.65 },
    ];
    const bands = [{ offset: 0, width: 1.5, material: 'red', direction: dir }];
    const make = d => draw({ streets: [east({ symbols, bands, station: 2 }, { line: [[-d, 0], [d, 0]] })] });
    const made = make(4.5);
    const front = vertices(made, 'turn-arrow').map(([x]) => x * dir);
    const rear = vertices(made, 'symbol').map(([x]) => x * dir);
    assert.ok(front.length && rear.length);
    near(area(made, 'bike-lane') + area(made, 'symbol') + area(made, 'turn-arrow'), 9 * 1.5);
    near(Math.min(...front) - Math.max(...rear), 0.5);
    near(Math.max(...front), -Math.min(...rear));
    const short = make(1.9);
    near(area(short, 'symbol') + area(short, 'turn-arrow'), 0);
  }
});

test('invalid styles, unknown codes and excessive repetitions fail before exhausting geometry', () => {
  const city = { streets: [east({ lines: [line('P-1b')] })] };
  const bad = structuredClone(style);
  bad.markings.lines['P-1b'][0].gap = 0;
  assert.throws(() => new Streets(city, bad), /P-1b/);
  assert.throws(() => draw({ streets: [east({ lines: [line('unknown')] })] }), /paint on way/);
  assert.throws(() => draw({ streets: [east({ rows: [row('P-12', NaN)] })] }), /paint on way/);
  assert.throws(() => draw({ streets: [east({ lines: [{ ...line('P-1c'), connection: 'L|T' }] })] }), /paint on way/);
  const invalid = item => draw({ streets: [east({ symbols: [{ ...sign('P-22'), ...item }] })] });
  assert.throws(() => invalid({ ends: { inset: 5, reach: 4, spacing: 12 } }), /paint on way/);
  assert.throws(() => invalid({ kind: 'turn', approach: Infinity }), /paint on way/);
  assert.throws(() => draw({ streets: [east({ symbols: [{ ...sign('P-23'), repeat: 0.001 }] })] }), GeometryLimitError);
  assert.throws(() => draw(city, { limit: 6 }), GeometryLimitError);
});

test('skewed crossing marks follow the mapped axis with the stop line clear of the nearest corner', () => {
  const bike = { line: [[-3, 12], [3, -12]], cycle: true, width: 3 };
  const made = draw({ streets: [east({})], crossings: [bike] });
  const red = vertices(made, 'bike-crossing');
  const half = 1.5 * Math.hypot(1, 0.25);
  near(Math.max(...red.map(([x, y]) => Math.abs(x + 0.25 * y))), half);
  near(area(made, 'crossing'), 4);
  near(Math.min(...vertices(made, 'stop').map(([x]) => Math.abs(x))), half + 1 + 2);
});

test('a skewed crossing at an island junction must fit from kerb to kerb, including both edges', () => {
  const streets = [east({}, { line: [[-60, 0], [0, 0], [10, 0], [60, 0]] }),
    { key: 'branch', width: 6, line: [[10, 0], [10, -24]] }];
  const island = { key: 'refuge', island: [[1.8, -2.2], [2.7, -2.2], [2.7, -3.7], [1.8, -3.7]] };
  const walk = { line: [[-3, 12], [3, -12]], width: 3 };
  const bike = { ...walk, cycle: true };
  for (const crossing of [walk, bike, { ...bike, combined: true }]) {
    const accepted = [];
    const made = draw({ streets, roundabouts: [island], crossings: [crossing] },
      { onCrossing: site => accepted.push(site) });
    assert.deepEqual(accepted, []);
    assert.ok(area(made, 'roundabout-island') > 0);
    for (const name of ['bike-crossing', 'crossing', 'stop']) assert.equal(area(made, name), 0);
  }
  const opposite = { ...island, island: island.island.map(([x, y]) => [x, -y]) };
  const clear = { streets, roundabouts: [opposite], crossings: [bike] };
  const halves = [[-48, 0], [0, 48]].flatMap(([a, b]) =>
    draw(clear, { ground: flatGround([a, -32], [b, 32]) }));
  near(area(halves, 'bike-crossing'), 8 * 3 * Math.hypot(1, 0.25) - 4);
  near(area(halves, 'crossing'), 4);
  const y = vertices(halves, 'bike-crossing').map(p => p[1]);
  near(Math.min(...y), -4);
  near(Math.max(...y), 4);
});

test('a cycle crossing too narrow for a red centre between two block rows is omitted entirely', () => {
  for (const combined of [false, true]) {
    const crossings = [{ at: [0, 0], cycle: true, width: 0.8, combined }];
    const made = draw({ streets: [east({})], crossings }, { onCrossing: () => assert.fail('unpainted site') });
    for (const name of ['bike-crossing', 'crossing', 'stop']) assert.equal(area(made, name), 0);
  }
});

test('one surveyed arrow suppresses just the conflicting repeat, including on reversed roads', () => {
  for (const dir of [-1, 1]) {
    const way = east({
      station: -60, lines: [{ ...line('P-2a'), interval: [65, 77] }],
      symbols: [{ ...sign('P-8a', 1.5), repeat: 15, kind: 'turn' },
        { code: 'P-8d', at: [3 * dir, 0], offset: 1.5, direction: 1, kind: 'turn', derived: false }],
    });
    if (dir < 0) way.line.reverse();
    const made = draw({ streets: [way] });
    near(area(made, 'lane'), 12 * 0.12);
    near(Math.min(...vertices(made, 'lane').map(([x]) => dir * x)), 5);
    const arrows = vertices(made, 'turn-arrow').filter(([x]) => Math.abs(x) < 10);
    near(Math.min(...arrows.map(([x]) => x * dir)), 0.5);
    near(Math.max(...arrows.map(([x]) => x * dir)), 5.5);
  }
});

test('only a matching continuation carries the broken guide through a side street', () => {
  const edge = { ...line('P-2b', 2.5), guide: 'P-1e' };
  const branch = { key: 'side', width: 6, line: [[0, 0], [0, -22]] };
  const first = east({ lines: [edge] }, { line: [[-60, 0], [0, 0]] });
  const next = east({ lines: [edge] }, { line: [[0, 0], [60, 0]], key: 'next' });
  const combined = draw({ streets: [first, next, branch] });
  const mask = draw({ streets: [first, { ...next, paint: {} }, branch] });
  const cut = (meshes) => vertices(meshes, 'lane').filter(([x]) => Math.abs(x) < 3.9);
  assert.ok(cut(combined).length);
  assert.ok(!cut(mask).length);
  near(area(combined, 'lane'), 0.24 * (88 + 4));
});

test('only an unambiguous lane connection guides through a bend', () => {
  const centre = { offset: 0, code: 'P-1d', guide: 'P-1c', connection: 'L|T', derived: true };
  const arc = (key, line, change = {}, forward = 2) => ({
    key, line, width: 8, lanes: { forward }, paint: { flow: 1, station: 0, lines: [{ ...centre, ...change }] },
  });
  const a = arc('before', [[-40, 0], [0, 0]]);
  const side = { key: 'side', width: 8, line: [[0, 0], [0, -22]], paint: {} };
  const bend = [[0, 0], [39, 13]];
  const guided = (...extra) => {
    const made = draw({ streets: [side, a, ...extra] });
    return vertices(made, 'lane').filter(([x, y]) => Math.hypot(x, y) < 3);
  };
  const b = arc('after', bend);
  assert.ok(guided(b).length);
  assert.equal(guided(arc('after', bend, { connection: 'L|R' })).length, 0);
  assert.equal(guided(arc('after', bend, {}, 3)).length, 0);
  assert.equal(guided(arc('after', bend, { interval: [8, 24] })).length, 0);
  assert.equal(guided(arc('after', bend.toReversed())).length, 0);
  assert.equal(guided(b, arc('alternative', [[0, 0], [42, -12]])).length, 0);
});

test('a clipped guide never starts with a dot but can continue across a sample boundary', () => {
  const centre = { offset: 0, code: 'P-1d', guide: 'P-1c', connection: 'L|T', derived: true };
  const side = { key: 'side', width: 24, line: [[0, -28], [0, 0], [0, 28]], paint: {} };
  const guide = station => {
    const ring = east({ station, flow: 1, lines: [centre] }, {
      line: [[0, 0], [10, 0], [42, 0]], lanes: { forward: 2 },
    });
    return vertices(draw({ streets: [side, ring] }), 'lane').map(([x]) => x);
  };
  near(Math.min(...guide(0.9)), 3.1);
  const xs = guide(1.9);
  assert.ok(xs.some(x => Math.abs(x - 10.1) < 0.001));
});

test('junction-relative turn rows span samples at 15 m, with no row on an open road', () => {
  const side = { key: 'side', width: 7, line: [[0, -30], [0, 0], [0, 30]], paint: {} };
  const shape = patterns.glyphs['P-8a'];
  for (const dir of [-1, 1]) {
    const turn = { ...sign('P-8a', 0, dir), repeat: 15, approach: 3, kind: 'turn' };
    const points = [[-110, 0], [-37, 0], [-8, 0], [0, 0]];
    const approach = east({ flow: dir, symbols: [turn] }, { line: dir > 0 ? points : points.toReversed() });
    const straight = draw({ streets: [approach] });
    near(area(straight, 'turn-arrow'), 0);
    const made = draw({ streets: [approach, side] });
    near(area(made, 'turn-arrow'), 3 * ringArea(shape.polygons[0][0]));
    for (const row of [-45, -30, -15]) {
      const xs = vertices(made, 'turn-arrow').flatMap(([x]) => Math.abs(x - row) < 5 ? [x] : []);
      near(Math.min(...xs), row - shape.length / 2);
      near(Math.max(...xs), row + shape.length / 2);
    }
    const fixed = { code: 'P-8a', direction: dir, at: [-21, 0], kind: 'turn', offset: 0, derived: false };
    const withSurvey = { ...approach, paint: { ...approach.paint, symbols: [turn, fixed] } };
    near(area(draw({ streets: [withSurvey] }), 'turn-arrow'), ringArea(shape.polygons[0][0]));
  }
});

test('a shared legend at the lane start, on pitch and before a junction stays centred through subdivisions', () => {
  const side = { key: 'side', width: 7, line: [[42, -30], [42, 0], [42, 30]], paint: {} };
  for (const dir of [-1, 1]) {
    const bus = { ...sign('P-22', 0, dir), repeat: 50, group: 0, ends: rules.busEnds };
    const bike = { ...sign('P-23', 0, dir, 3 * dir), kind: 'cycle', repeat: 50, group: 0 };
    const points = [[-42, 0], [-27, 0], [18, 0], [42, 0]];
    const lane = east({ flow: dir, station: -42, symbols: dir > 0 ? [bus, bike] : [bike, bus] },
      { line: dir === 1 ? points : points.toReversed(), width: 3 });
    const made = draw({ streets: [lane, side] });
    const all = vertices(made, 'symbol');
    const xs = (start, end) => all.filter(([x]) => x >= start && x < end);
    const mid = xs(-10, 10);
    near(Math.min(...mid.map(p => p[0])), -0.8);
    near(Math.max(...mid.map(p => p[0])), 4);
    for (const row of [xs(-42, -10), mid, xs(10, 42)]) {
      const front = Math.min(...row.map(p => p[0]));
      const word = row.filter(([x]) => x < front + 2);
      const cycle = row.filter(([x]) => x > front + 2);
      near(Math.min(...cycle.map(p => p[0])) - Math.max(...word.map(p => p[0])), 1.2);
      for (const symbol of [word, cycle]) {
        near(Math.min(...symbol.map(p => p[1])) + Math.max(...symbol.map(p => p[1])), 0);
        assert.ok(symbol.every(([, y]) => Math.abs(y) < 0.82));
      }
    }
    const plain = draw({ streets: [east({ symbols: [sign('P-22'), { ...sign('P-23', 0, 1, 3), kind: 'cycle' }] })] });
    near(area(made, 'symbol'), 3 * area(plain, 'symbol'));
  }
});

test('a staggered companion also reserves its space against an approaching turn', () => {
  const side = { key: 'side', width: 7, line: [[20, -30], [20, 0], [20, 30]], paint: {} };
  const bus = { ...sign('P-22'), repeat: 50, group: 0 };
  const bike = { ...sign('P-23', 0, 1, 3), kind: 'cycle', repeat: 50, group: 0 };
  const turn = { ...sign('P-8a'), kind: 'turn', repeat: 15, approach: 1 };
  const make = symbols => draw({ streets: [east({ symbols, flow: 1, station: -40 },
    { line: [[-40, 0], [20, 0]] }), side] });
  assert.ok(area(make([turn, bus]), 'turn-arrow') > 0);
  near(area(make([turn, bus, bike]), 'turn-arrow'), 0);
  near(area(make([bike, bus, turn]), 'turn-arrow'), 0);
});

test('both dash fragments touching a transverse row disappear without suppressing a full dash or surveyed paint', () => {
  for (const dir of [-1, 1]) {
    const make = derived => {
      const way = east({ lines: [{ ...line('P-1b'), derived }], flow: 1, station: -58.75,
        rows: [row('P-14', 0)] });
      if (dir < 0) way.line.reverse();
      return draw({ streets: [way] });
    };
    const made = make(true);
    const xs = vertices(made, 'lane').map(([x]) => Math.abs(x));
    near(Math.min(...xs), 4.75);
    near(area(made, 'stop'), 7 * 0.75 * 0.5);
    assert.ok(vertices(make(false), 'lane').some(([x]) => Math.abs(x) < 1));
  }
});
