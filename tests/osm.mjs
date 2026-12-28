import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import test from 'node:test';
import { Buildings, Furniture, Land, Streets, Tracks } from '../city/index.js';
import {
  areaKind, createHeights, createProjection, epsg2180ToWgs84, groundFromHeights, latLonToMeters, mapBarrier, mapBuilding, mapCalming,
  mapCrossing, mapPath, mapStreet, mapTrack, mapTree, mapWaterway, metersToLatLon, osmToCity, parseAsciiGrid, parseMeasure, sampleBilinear,
  sampleNearest, structureOf, toGrid, wgs84ToEpsg2180, lonLatToEpsg2180, epsg2180ToLonLat,
} from '../osm/index.js';

const near = (actual, expected, tolerance) => {
  assert.equal(actual.length, expected.length);
  actual.forEach((v, i) => assert.ok(Math.abs(v - expected[i]) <= tolerance, `${actual} is not ${expected}`));
};

test('EPSG:2180 agrees with an independent series of a higher order', () => {
  assert.equal(toGrid, wgs84ToEpsg2180);
  assert.equal(toGrid, lonLatToEpsg2180);
  assert.equal(epsg2180ToLonLat, epsg2180ToWgs84);
  for (const [lon, lat, east, north] of [
    [16.906, 52.4158, 357632.2823, 507605.4655],
    [16.17, 53.6057, 312824.9033, 641592.7261],
    [21.0122, 52.2297, 637382.2044, 486757.2095],
    [14.12, 52.8, 171195.8181, 559431.9525],
    [24.15, 50.85, 862329.4981, 344097.3695],
    [19, 52, 500000, 459309.2094],
  ]) {
    near(toGrid(lon, lat), [east, north], 0.001);
    near(epsg2180ToWgs84(...toGrid(lon, lat)), [lon, lat], 1e-10);
  }
});

test('local metres point east and north and have the length of the ellipsoid', () => {
  const origin = { lat: 52.4158, lon: 16.906 };
  near(latLonToMeters(52.4158, 16.906, origin), [0, 0], 1e-9);
  near(latLonToMeters(52.43, 16.95, origin), [2992.7936, 1581.0211], 0.001);
  const [east] = latLonToMeters(52.4158, 16.907, origin), [, north] = latLonToMeters(52.4168, 16.906, origin);
  assert.ok(east > 67.9 && east < 68.2 && north > 111.2 && north < 111.4);
  const back = metersToLatLon(2992.7936, 1581.0211, origin);
  near([back.lat, back.lon], [52.43, 16.95], 1e-8);
  const fiji = { lat: -17, lon: 179.999 }, [x, y] = latLonToMeters(-17.001, -179.999, fiji);
  assert.ok(x > 212 && x < 214 && y < -110 && y > -111.5);
  const place = metersToLatLon(x, y, fiji);
  near([place.lat, place.lon], [-17.001, -179.999], 1e-8);
});

test('projections share an origin and differ in their axes', () => {
  const point = { lat: 52.42, lon: 16.91 };
  const local = createProjection({ lat: 52.4158, lon: 16.906 }), grid = createProjection({ lat: 52.4158, lon: 16.906, system: 'epsg2180' });
  assert.equal(local.gridOrigin, undefined);
  near(grid.gridOrigin, toGrid(16.906, 52.4158), 0);
  const [x, y] = grid.toMeters(point), [east, north] = toGrid(point.lon, point.lat);
  near([x, y], [east - grid.gridOrigin[0], north - grid.gridOrigin[1]], 0);
  const [u, v] = local.toMeters(point);
  assert.ok(Math.abs(Math.hypot(x, y) / Math.hypot(u, v) - 0.9995) < 0.0005);
  assert.ok(Math.abs(Math.atan2(y, x) - Math.atan2(v, u)) > 0.02);
  for (const p of [local, grid]) {
    const back = p.toLatLon(p.toMeters(point));
    near([back.lat, back.lon], [point.lat, point.lon], 1e-10);
  }
  assert.throws(() => createProjection({ lat: 95, lon: 0 }), /degrees/);
  assert.throws(() => createProjection({ lon: 0 }), /degrees/);
  assert.throws(() => createProjection({ lat: 0, lon: 0, system: 'utm' }), /system must be/);
});

test('a foreign origin cannot silently select the Polish height grid', () => {
  const projection = createProjection({ lat: 51.5, lon: -0.1 });
  const grid = { columns: 1, rows: 1, cell: 1, west: -0.6, south: 51, values: new Float32Array([14]) };
  assert.throws(() => createHeights(grid, { projection }), /EPSG:2180.*origin.*crs.*wgs84.*local/);
  assert.equal(createHeights(grid, { projection, crs: 'wgs84' })(0, 0), 14);
  assert.equal(createHeights(grid, { projection, crs: 'local' })(-0.1, 51.5), 14);
  assert.ok(Number.isNaN(createHeights(grid, { projection, crs: 'epsg2180' })(0, 0)));
});

const SHEET = `ncols 3
nrows 2
xllcorner 100
yllcorner 200
cellsize 10
NODATA_value -9999
1 2 3
4 5 -9999
`;

test('ASCII grids are read from text and bytes in any case and order', () => {
  const grid = parseAsciiGrid(SHEET);
  assert.deepEqual({ ...grid, values: [...grid.values] }, { columns: 3, rows: 2, cell: 10, west: 100, south: 200, values: [1, 2, 3, 4, 5, NaN] });
  const bytes = new TextEncoder().encode(SHEET);
  assert.deepEqual(parseAsciiGrid(bytes), grid);
  assert.deepEqual(parseAsciiGrid(bytes.buffer), grid);
  const centres = '\ufeffNROWS 2\r\nNCOLS 3\r\nCellSize 1e1\r\nXLLCENTER 105\r\nYLLCenter 205\r\nnodata_VALUE nan\r\n1 2 3 4\r\n5 nan';
  assert.deepEqual(parseAsciiGrid(centres), grid);
  const plain = parseAsciiGrid('ncols 2\nnrows 1\nxllcorner -1\nyllcenter 0\ncellsize 2\n-9999 -0.5');
  assert.deepEqual([plain.west, plain.south, ...plain.values], [-1, -1, NaN, -0.5]);
});

test('bad ASCII grids fail with the reason', () => {
  const bad = (from, to, message) => assert.throws(() => parseAsciiGrid(SHEET.replace(from, to)), message);
  bad('ncols 3', 'ncols 2.5', /ncols must be a whole number/);
  bad('ncols 3', 'ncols 9000000', /expected 18000000 values/);
  bad('nrows 2', '', /nrows must be/);
  bad('cellsize 10', 'cellsize 0', /cellsize must be a positive/);
  bad('cellsize 10', 'dx 10', /unknown header field dx/);
  bad('xllcorner 100', '', /xllcorner or xllcenter is missing/);
  bad('yllcorner 200', 'yllcorner north', /yllcorner must be a number/);
  bad('5 -9999', '5', /expected 6 values, found 5/);
  bad('5 -9999', '5 6 7', /more than 6 values/);
  bad('4 5', '4 5,5', /"5,5" in row 1, column 1/);
  assert.throws(() => parseAsciiGrid(''), /ncols must be/);
});

test('nearest and bilinear samples respect centres, edges and missing data', () => {
  const grid = parseAsciiGrid(SHEET);
  const both = (x, y) => [sampleNearest(grid, x, y), sampleBilinear(grid, x, y)];
  assert.deepEqual(both(105, 215), [1, 1]);
  assert.deepEqual(both(115, 205), [5, 5]);
  assert.deepEqual(both(108, 215), [1, 1.3]);
  assert.equal(sampleBilinear(grid, 110, 210), 3);
  near([sampleBilinear(grid, 107.5, 212.5)], [0.75 * 0.75 + 2 * 0.25 * 0.75 + 4 * 0.75 * 0.25 + 5 * 0.0625], 1e-9);
  assert.deepEqual(both(100, 220), [1, 1]);
  assert.deepEqual(both(102, 200), [4, 4]);
  assert.equal(sampleBilinear(grid, 100, 210), 2.5);
  assert.deepEqual(both(130, 220), [3, 3]);
  for (const [x, y] of [[99.99, 210], [130.01, 210], [110, 199.99], [110, 220.01], [NaN, 210]]) assert.deepEqual(both(x, y), [NaN, NaN]);
  assert.deepEqual(both(125, 205), [NaN, NaN]);
  assert.deepEqual(both(121, 209), [NaN, NaN]);
  assert.deepEqual(both(119, 205), [5, 5]);
  const [a, b] = both(119, 211);
  assert.equal(a, 2);
  near([b], [(2 * 0.6 * 0.6 + 3 * 0.4 * 0.6 + 5 * 0.6 * 0.4) / 0.84], 1e-9);
});

test('height functions work in scene metres over several grids', () => {
  const projection = createProjection({ lat: 52.4158, lon: 16.906, system: 'epsg2180' });
  const [east, north] = projection.gridOrigin;
  const sheet = (west, south, cell, values) => ({ columns: 2, rows: 2, cell, west, south, values: Float32Array.from(values) });
  const left = sheet(east - 20, north - 10, 10, [80, 82, 84, NaN]), right = sheet(east - 10, north - 10, 10, [90, 92, 94, 96]);
  const height = createHeights([left, right], { projection, level: 80 });
  near([height(-15, 5)], [0], 1e-6);
  near([height(-5, -5)], [14], 1e-6);
  near([height(-5, 5)], [2], 1e-6);
  assert.ok(Number.isNaN(height(50, 0)));
  const local = createProjection({ lat: 52.4158, lon: 16.906 });
  const place = local.toMeters(projection.toLatLon([-12, 5]));
  near([createHeights([left, right], { projection: local, level: 80 })(...place)], [height(-12, 5)], 1e-5);
  const degrees = createHeights(sheet(16.9, 52.41, 0.01, [1, 2, 3, 4]), { projection: local, crs: 'wgs84', method: 'nearest' });
  assert.equal(degrees(0, 0), 3);
  assert.equal(degrees(0, 1000), 1);
  assert.equal(createHeights(sheet(0, 0, 1, [1, 2, 3, 4]))(0.5, 1.5), 1);
  assert.throws(() => createHeights([], { crs: 'epsg2180' }), /needs a projection/);
  assert.throws(() => createHeights([], { crs: 'utm' }), /crs must be/);
  assert.throws(() => createHeights([], { method: 'cubic' }), /method must be/);

  const ground = groundFromHeights((x, y) => x + 10 * y, [[0, 0], [20, 10]], 10);
  assert.deepEqual(ground, { columns: 2, rows: 1, points: [[0, 10, 100], [10, 10, 110], [20, 10, 120], [0, 0, 0], [10, 0, 10], [20, 0, 20]] });
  assert.throws(() => groundFromHeights(() => NaN, [[0, 0], [1, 1]], 1), /no height at 0, 1/);
  assert.equal(groundFromHeights(() => NaN, [[0, 0], [1, 1]], 1, { missing: 0 }).points[0][2], 0);
  assert.throws(() => groundFromHeights(() => 0, [[1, 0], [0, 1]], 1), /south-western/);
});

test('measures have units and structures have layers', () => {
  for (const [text, metres] of [['3.5', 3.5], ['3,5 m', 3.5], ['350 cm', 3.5], ['12\'6"', 3.81], ['10 ft', 3.048], ['4;5', 4], [7, 7], ['-1.5', -1.5]])
    assert.equal(parseMeasure(text), metres, text);
  for (const text of [undefined, '', 'wide', '3-4', '~5', '5 miles', 'constructor']) assert.equal(parseMeasure(text), undefined);
  assert.deepEqual(structureOf({}), { kind: 'ground', layer: 0 });
  assert.deepEqual(structureOf({ bridge: 'viaduct' }), { kind: 'bridge', layer: 1 });
  assert.deepEqual(structureOf({ bridge: 'yes', layer: '3' }), { kind: 'bridge', layer: 3 });
  assert.deepEqual(structureOf({ tunnel: 'yes' }), { kind: 'tunnel', layer: -1 });
  assert.deepEqual(structureOf({ bridge: 'no', tunnel: 'building_passage', layer: '-2' }), { kind: 'ground', layer: -2 });
});

test('street tags give widths, lanes, sidewalks and surfaces', () => {
  const walks = { left: 2.2, right: 2.2 };
  assert.deepEqual(mapStreet({ highway: 'residential' }), { width: 6.5, walks, lanes: { forward: 1, backward: 1 } });
  assert.deepEqual(mapStreet({ highway: 'residential' }, { sidewalk: false }), { width: 6.5, lanes: { forward: 1, backward: 1 } });
  assert.deepEqual(mapStreet({ highway: 'primary', lanes: '3', lit: 'yes' }),
    { width: 9.6, walks, lanes: { forward: 2, backward: 1 }, lit: true, lamp: 'major' });
  assert.deepEqual(mapStreet({ highway: 'service' }), { width: 4.5, lit: false });
  assert.deepEqual(mapStreet({ highway: 'track' }), { width: 3, paved: false, lit: false });
  assert.equal(mapStreet({ highway: 'track', tracktype: 'grade1' }).paved, undefined);
  assert.deepEqual(mapStreet({ highway: 'unclassified', surface: 'gravel', width: "20'" }), { width: 6.1, paved: false });
  assert.equal(mapStreet({ highway: 'residential', surface: 'sett' }).paved, undefined);
  assert.equal(mapStreet({ highway: 'residential', width: '400' }).width, 6.5);
  for (const tags of [{}, { highway: 'footway' }, { highway: 'construction' }, { highway: 'constructor' }, { highway: 'pedestrian', area: 'yes' }])
    assert.equal(mapStreet(tags), undefined);

  assert.deepEqual(mapStreet({ highway: 'primary', oneway: 'yes' }).lanes, { forward: 2, backward: 0 });
  assert.deepEqual(mapStreet({ highway: 'tertiary', oneway: '-1', lanes: '1' }).lanes, { forward: 0, backward: 1 });
  assert.deepEqual(mapStreet({ highway: 'motorway', lanes: '3' }).lanes, { forward: 3, backward: 0 });
  assert.equal(mapStreet({ highway: 'residential', lanes: '1' }).lanes, undefined);
  assert.deepEqual(mapStreet({ highway: 'secondary', lanes: '4', 'lanes:backward': '1' }).lanes, { forward: 3, backward: 1 });
  const ring = mapStreet({ highway: 'tertiary', junction: 'roundabout' });
  assert.deepEqual([ring.lanes, ring.walks, ring.width], [{ forward: 2, backward: 0 }, { right: 2.2 }, 7]);

  const walked = tags => mapStreet({ highway: 'residential', ...tags }).walks;
  assert.equal(walked({ sidewalk: 'no' }), undefined);
  assert.equal(walked({ sidewalk: 'separate' }), undefined);
  assert.deepEqual(walked({ sidewalk: 'left' }), { left: 2.2 });
  assert.deepEqual(walked({ 'sidewalk:right': 'yes', 'sidewalk:right:width': '3' }), { right: 3 });
  assert.deepEqual(walked({ 'sidewalk:both': 'yes', 'sidewalk:both:width': '1.5' }), { left: 1.5, right: 1.5 });
});

test('street tags give turns, cycle lanes and parking', () => {
  const turned = tags => mapStreet({ highway: 'primary', ...tags }).turns;
  assert.deepEqual(turned({ oneway: 'yes', lanes: '4', 'turn:lanes': 'left|through;slight_left|none|merge_to_left' }),
    { forward: ['left', 'straight-left', null, 'merge-left'] });
  assert.deepEqual(turned({ lanes: '3', 'turn:lanes:forward': 'left|through;right', 'turn:lanes:backward': '' }), { forward: ['left', 'straight-right'] });
  assert.deepEqual(turned({ oneway: '-1', lanes: '2', 'turn:lanes': 'through|right' }), { backward: ['straight', 'right'] });
  assert.equal(turned({ oneway: 'yes', lanes: '2', 'turn:lanes': 'left|through|right' }), undefined);
  assert.equal(turned({ oneway: 'yes', lanes: '2', 'turn:lanes': 'none|reverse' }), undefined);

  assert.deepEqual(mapStreet({ highway: 'secondary', cycleway: 'lane' }).bikes, { left: 1.5, right: 1.5 });
  assert.deepEqual(mapStreet({ highway: 'secondary', cycleway: 'lane', oneway: 'yes' }).bikes, { right: 1.5 });
  assert.deepEqual(mapStreet({ highway: 'secondary', 'cycleway:left': 'lane', 'cycleway:left:width': '2' }).bikes, { left: 2 });
  assert.equal(mapStreet({ highway: 'secondary', cycleway: 'track' }).bikes, undefined);
  assert.equal(mapStreet({ highway: 'residential', cycleway: 'lane', width: '4' }).bikes, undefined);

  const parked = tags => mapStreet({ highway: 'residential', ...tags }).parking;
  assert.deepEqual(parked({ 'parking:lane:both': 'parallel' }), { left: 'parallel', right: 'parallel' });
  assert.deepEqual(parked({ 'parking:right': 'lane', 'parking:right:orientation': 'diagonal', 'parking:left': 'no' }), { right: 'diagonal' });
  assert.equal(parked({ 'parking:both': 'street_side', 'parking:both:orientation': 'perpendicular' }), undefined);
});

test('path, crossing, calming and track tags', () => {
  assert.deepEqual(mapPath({ highway: 'footway' }), { width: 2, kind: 'path' });
  assert.deepEqual(mapPath({ highway: 'footway', footway: 'sidewalk', width: '1.8' }), { width: 1.8, kind: 'sidewalk' });
  assert.deepEqual(mapPath({ highway: 'path', bicycle: 'designated' }), { width: 2.2, kind: 'cycleway' });
  assert.deepEqual(mapPath({ highway: 'steps', handrail: 'no' }), { width: 2.4, kind: 'steps', handrail: false });
  assert.deepEqual(mapPath({ highway: 'steps', 'handrail:left': 'yes' }), { width: 2.4, kind: 'steps', handrail: 'left' });
  for (const tags of [{ highway: 'residential' }, { highway: 'footway', area: 'yes' }, { highway: 'footway', footway: 'crossing' }]) assert.equal(mapPath(tags), undefined);
  assert.deepEqual(mapCrossing({ highway: 'crossing' }), {});
  assert.deepEqual(mapCrossing({ highway: 'crossing', crossing: 'unmarked' }), { marked: false });
  assert.deepEqual(mapCrossing({ highway: 'cycleway', cycleway: 'crossing', width: '3' }), { width: 3, cycle: true });
  assert.equal(mapCrossing({ highway: 'crossing', crossing: 'no' }), undefined);
  assert.equal(mapCrossing({ highway: 'footway' }), undefined);
  assert.deepEqual(mapCalming({ traffic_calming: 'rumble_strip' }), { kind: 'rumble' });
  assert.equal(mapCalming({ traffic_calming: 'chicane' }), undefined);
  assert.deepEqual(mapTrack({ railway: 'tram', gauge: '1000' }), { gauge: 1, wire: true });
  assert.deepEqual(mapTrack({ railway: 'rail', gauge: '1435;1520', electrified: 'contact_line' }), { gauge: 1.435, wire: true });
  assert.deepEqual(mapTrack({ railway: 'rail' }), { wire: false });
  assert.deepEqual(mapTrack({ railway: 'light_rail', electrified: 'rail' }), { wire: false });
  assert.equal(mapTrack({ railway: 'abandoned' }), undefined);
});

test('building tags give sizes, use, walls and roofs', () => {
  assert.deepEqual(mapBuilding({ building: 'yes' }), { levels: 2, roof: { shape: 'pitched', assumed: true } });
  assert.deepEqual(mapBuilding({
    building: 'apartments', 'building:levels': '4', height: '17,5 m', 'building:material': 'brick',
    'roof:shape': 'gabled', 'roof:height': '3', 'roof:direction': 'SE', 'roof:material': 'roof_tiles',
  }), { levels: 4, height: 17.5, kind: 'apartments', facade: 'brick', roof: { shape: 'gabled', height: 3, direction: 2.3562, material: 'clay' } });
  assert.deepEqual(mapBuilding({ building: 'yes', shop: 'florist', 'building:levels': '7', 'building:colour': '#e8c070' }), { levels: 7, kind: 'retail', facade: 'ochre' });
  assert.deepEqual(mapBuilding({ building: 'garage' }), { levels: 1, windows: false });
  assert.deepEqual(mapBuilding({ 'building:part': 'yes', height: '30', min_height: '12', 'roof:shape': 'flat' }), { base: 12, height: 18, roof: { shape: 'flat' } });
  assert.deepEqual(mapBuilding({ 'building:part': 'yes', 'building:levels': '6', 'building:min_level': '2', 'roof:shape': 'dome' }), { base: 6, levels: 4, roof: { shape: 'dome' } });
  const roof = tags => mapBuilding({ building: 'house', ...tags }).roof;
  assert.deepEqual(roof({ 'roof:shape': 'half-hipped', 'roof:orientation': 'across', 'roof:angle': '45', 'roof:colour': '#444' }),
    { shape: 'hipped', slope: 1, orientation: 'across', material: 'slate' });
  assert.deepEqual(roof({ 'roof:shape': 'skillion', 'roof:direction': '90' }), { shape: 'skillion', direction: 1.5708 });
  assert.deepEqual(roof({ 'roof:shape': 'flat', 'roof:material': 'Gravel' }), { shape: 'flat', material: 'gravel' });
  assert.equal(mapBuilding({ building: 'church' }).roof.shape, 'gabled');
  for (const [colour, facade] of [['white', 'cream'], ['#fff', 'cream'], ['lightgrey', 'stone'], ['#808080', 'stone'], ['#a03020', 'terracotta'], ['sage green', 'sage'], ['?', undefined]])
    assert.equal(mapBuilding({ building: 'yes', 'building:colour': colour }).facade, facade, colour);
  for (const tags of [{}, { building: 'no' }, { building: 'roof' }, { building: 'construction' }]) assert.equal(mapBuilding(tags), undefined);
});

test('land, water, barrier and tree tags', () => {
  for (const [tags, kind] of [
    [{ landuse: 'forest' }, 'forest'], [{ natural: 'wood' }, 'forest'], [{ leisure: 'park' }, 'park'], [{ landuse: 'meadow' }, 'meadow'],
    [{ landuse: 'grass' }, 'grass'], [{ landuse: 'farmland' }, 'farmland'], [{ natural: 'water', landuse: 'forest' }, 'water'], [{ landuse: 'residential' }, 'urban'],
    [{ amenity: 'parking' }, 'parking'], [{ amenity: 'parking', parking: 'underground' }, undefined], [{ highway: 'pedestrian', area: 'yes' }, 'pavement'],
    [{ highway: 'residential' }, undefined], [{ landuse: 'constructor' }, undefined], [{}, undefined],
  ]) assert.equal(areaKind(tags), kind, JSON.stringify(tags));
  assert.deepEqual(mapWaterway({ waterway: 'river' }), { width: 14 });
  assert.deepEqual(mapWaterway({ waterway: 'stream', width: '1.5' }), { width: 1.5 });
  assert.equal(mapWaterway({ waterway: 'weir' }), undefined);
  assert.deepEqual(mapBarrier({ barrier: 'fence', height: '2 m' }), { kind: 'fence', height: 2 });
  assert.deepEqual(mapBarrier({ barrier: 'hedge', width: '0.8', height: '100' }), { kind: 'hedge', width: 0.8 });
  for (const kind of ['wall', 'retaining_wall', 'city_wall', 'guard_rail']) assert.deepEqual(mapBarrier({ barrier: kind }), { kind });
  assert.equal(mapBarrier({ barrier: 'handrail' }).kind, 'fence');
  assert.equal(mapBarrier({ barrier: 'gate' }), undefined);
  assert.deepEqual(mapTree({ natural: 'tree', species: 'Pinus sylvestris', height: '18', diameter_crown: '6' }), { height: 18, crown: 6, genus: 'pinus', leaf: 'needleleaved' });
  assert.deepEqual(mapTree({ natural: 'tree' }), {});
  assert.equal(mapTree({ natural: 'wood' }), undefined);
});

const projection = createProjection({ lat: 52.4158, lon: 16.906, system: 'epsg2180' });

class Extract {
  elements = [];
  #nodes = new Map();
  node(place, tags) {
    const name = place.join();
    let node = this.#nodes.get(name);
    if (!node) {
      this.#nodes.set(name, (node = { type: 'node', id: 1000 + this.#nodes.size, ...projection.toLatLon(place) }));
      this.elements.push(node);
    }
    if (tags) node.tags = tags;
    return node.id;
  }
  way(id, line, tags) {
    this.elements.push({ type: 'way', id, nodes: line.map(p => this.node(p)), ...(tags ? { tags } : {}) });
    return this;
  }
  relation(id, members, tags) {
    this.elements.push({ type: 'relation', id, tags, members: members.map(([ref, role]) => ({ type: 'way', ref, role })) });
    return this;
  }
  city(options) {
    return osmToCity(this, { projection, ...options });
  }
}
const box = (x, y, w, d) => [[x, y], [x + w, y], [x + w, y + d], [x, y + d], [x, y]];

test('shared nodes stay shared and close ones that nobody shares go', () => {
  const { city } = new Extract()
    .way(1, [[0, 0], [10, 0], [10.1, 0], [20, 0]], { highway: 'residential' })
    .way(2, [[10.1, 0], [10.1, 20]], { highway: 'residential' })
    .way(3, [[0, 50], [10, 50], [10.1, 50], [20, 50]], { highway: 'footway' })
    .city();
  assert.deepEqual(city.streets.map(s => s.line), [[[0, 0], [10, 0], [10.1, 0], [20, 0]], [[10.1, 0], [10.1, 20]]]);
  assert.deepEqual(city.paths[0].line, [[0, 50], [10, 50], [20, 50]]);
});

test('lines with gaps or repeated pieces are divided, and other geometry works too', () => {
  const at = place => projection.toLatLon(place);
  const { city } = osmToCity([
    { type: 'way', id: 1, tags: { highway: 'residential' }, geometry: [at([0, 0]), at([10, 0]), null, at([30, 0]), at([40, 0])] },
    { type: 'way', id: 2, tags: { highway: 'residential' }, geometry: [[0, 20], [10, 20], [20, 20], [10, 20], [10, 40]].map(at) },
    { type: 'way', id: 3, tags: { landuse: 'grass' }, geometry: [...box(0, 60, 9, 9).slice(0, 3).map(at), null, at([0, 60])] },
    { type: 'way', id: 4, tags: { landuse: 'grass', barrier: 'hedge' }, polygons: [[box(0, 80, 20, 20).map(at), box(5, 85, 5, 5).map(at)], [box(40, 80, 9, 9).map(at)]] },
    { type: 'way', id: 5, tags: { highway: 'residential' }, nodes: [77, 78] },
  ], { projection });
  assert.deepEqual(city.streets.map(s => [s.key, s.line]), [
    ['w1', [[0, 0], [10, 0]]], ['w1_1', [[30, 0], [40, 0]]],
    ['w2', [[0, 20], [10, 20], [20, 20]]], ['w2_1', [[10, 20], [10, 40]]],
  ]);
  assert.deepEqual(city.areas.map(a => [a.key, a.outer.length, a.holes?.length]), [['w4', 4, 1], ['w4_1', 4, undefined]]);
  assert.deepEqual(city.barriers.map(b => [b.key, b.line.length]), [['w4', 5], ['w4_1', 5]]);
  assert.throws(() => osmToCity({}, { projection }), /elements must be a list/);
  assert.throws(() => osmToCity([]), /projection is missing/);
});

test('multipolygons join their members and give holes to the area around them', () => {
  const { city } = new Extract()
    .way(1, [[0, 0], [100, 0], [100, 100]])
    .way(2, [[0, 0], [0, 100], [100, 100]])
    .way(3, box(200, 0, 50, 50))
    .way(4, box(210, 10, 10, 10))
    .way(5, box(20, 20, 10, 10), { natural: 'water' })
    .way(6, [[300, 0], [310, 0], [310, 10]])
    .relation(7, [[1, 'outer'], [2, 'outer'], [3, 'outer'], [4, 'inner'], [5, 'inner'], [6, 'outer']], { type: 'multipolygon', landuse: 'forest' })
    .relation(8, [[1, 'outer']], { type: 'route', landuse: 'forest' })
    .city({ covers: { water: 'pond' } });
  const [pond, ...woods] = city.areas;
  assert.equal(pond.kind, 'pond');
  assert.deepEqual(woods.map(a => a.key).sort(), ['r7', 'r7_1']);
  for (const wood of woods) {
    const left = Math.min(...wood.outer.map(p => p[0]));
    assert.deepEqual(wood.holes.map(h => Math.min(...h.map(p => p[0]))), [left ? 210 : 20]);
  }
  const none = new Extract().way(1, box(0, 0, 9, 9), { landuse: 'residential' }).city({ covers: { urban: null } });
  assert.deepEqual(none.city.areas, []);
});

test('bridges and tunnels are apart from the ground, with joints and portals', () => {
  const extract = new Extract()
    .way(1, [[-50, 0], [0, 0]], { highway: 'primary' })
    .way(2, [[0, 0], [30, 0]], { highway: 'primary', bridge: 'yes', layer: '2' })
    .way(3, [[30, 0], [60, 0]], { highway: 'primary', bridge: 'yes', layer: '2' })
    .way(4, [[60, 0], [100, 0]], { highway: 'primary' })
    .way(5, [[30, -50], [30, -10], [30, 50]], { highway: 'residential' })
    .way(6, [[0, 90], [60, 90]], { highway: 'footway', bridge: 'yes' })
    .way(7, [[100, 0], [150, 0]], { highway: 'primary', tunnel: 'yes' })
    .way(8, [[150, 0], [200, 0]], { highway: 'primary', tunnel: 'yes' })
    .way(9, [[200, 0], [200, 40]], { highway: 'primary' })
    .way(10, [[0, 200], [50, 200]], { waterway: 'stream', tunnel: 'culvert' })
    .way(11, [[0, 300], [50, 300]], { railway: 'subway', tunnel: 'yes' });
  extract.way(12, [[15, 0], [15, 40]], { highway: 'footway', footway: 'crossing' });
  extract.elements.find(e => e.id === 2).nodes.splice(1, 0, extract.node([15, 0], { highway: 'crossing' }));
  const { city, bridges, tunnels } = extract.city();
  assert.deepEqual(city.streets.map(s => s.key), ['w1', 'w4', 'w5', 'w9']);
  assert.deepEqual([city.waterways, city.tracks, city.crossings], [[], [], []]);
  assert.deepEqual(bridges.map(b => [b.key, b.layer, b.city.streets.map(s => s.key), b.city.paths.map(p => p.key), b.joints.sort()]), [
    ['w2', 2, ['w2', 'w3'], [], ['0,0', '60,0']], ['w6', 1, [], ['w6'], []],
  ]);
  assert.equal(bridges[0].city.crossings.length, 2);
  assert.deepEqual(tunnels.map(t => [t.key, t.joints.sort()]), [['w7', ['100,0', '200,0']], ['w11', []]]);
  assert.equal(tunnels[1].city.tracks[0].key, 'w11');
  assert.deepEqual(city.tunnels.map(({ at, direction }) => [at, direction]), [[[100, 0], [-1, 0]], [[200, 0], [1, 0]]]);
});

test('closed roundabouts get an island even if they consist of several ways', () => {
  const places = Array.from({ length: 25 }, (_, i) => [Math.round(1500 * Math.cos((i * Math.PI) / 12)) / 100, Math.round(1500 * Math.sin((i * Math.PI) / 12)) / 100]);
  const tags = { highway: 'tertiary', junction: 'roundabout' };
  const build = more => new Extract().way(1, places.slice(0, 13), tags).way(2, places.slice(12), { ...tags, ...more }).city().city;
  const [{ island }] = build().roundabouts;
  for (const [x, y] of island) assert.ok(Math.abs(Math.hypot(x, y) - 11.5) < 0.05);
  assert.deepEqual(build({ bridge: 'yes' }).roundabouts, []);
  assert.deepEqual(build({ width: '29' }).roundabouts, []);
});

test('a clockwise British roundabout has its inferred walk and cycle lane on the outside', () => {
  const projection = createProjection({ lat: 51.5, lon: -0.1 });
  const tags = { highway: 'tertiary', junction: 'roundabout', cycleway: 'lane' };
  const ring = Array.from({ length: 25 }, (_, i) => [20 * Math.cos(i * Math.PI / 12), -20 * Math.sin(i * Math.PI / 12)]);
  const way = (id, tags, points) => ({ type: 'way', id, tags, geometry: points.map(projection.toLatLon) });
  const elements = [way(1, tags, ring),
    way(2, { highway: 'primary', bridge: 'yes' }, [[0, 20], [0, 55]]),
    way(3, { highway: 'primary', tunnel: 'yes' }, [[0, 55], [0, 100]])];
  const left = { drivingSide: 'left' };
  const { city, bridges, tunnels } = osmToCity(elements, { projection, ...left });
  for (const data of [city, bridges[0].city, tunnels[0].city]) assert.equal(data.drivingSide, 'left');
  assert.equal(city.roundabouts.length, 1);
  assert.deepEqual(city.streets[0].walks, { left: 2.2 });
  assert.deepEqual(city.streets[0].bikes, { left: 1.5 });
  assert.deepEqual(mapStreet({ ...tags, oneway: '-1' }, left).bikes, { right: 1.5 });
  const sided = { highway: 'secondary', oneway: 'yes', 'cycleway:right': 'lane', sidewalk: 'right', 'parking:left': 'parallel' };
  assert.deepEqual(mapStreet(sided, left), mapStreet(sided));
  assert.deepEqual(osmToCity(elements, { projection, drivingSide: 'right' }), osmToCity(elements, { projection }));
  assert.throws(() => mapStreet(tags, { drivingSide: 'either' }), /drivingSide/);
});

test('building parts replace the outline that they cover', () => {
  const outline = { building: 'church', height: '20', 'building:colour': 'white' };
  const parts = (...sizes) => sizes.reduce((e, [x, w, tags], i) => e.way(10 + i, box(x, 0, w, 10), { 'building:part': 'yes', ...tags }),
    new Extract().way(1, box(0, 0, 40, 10), outline)).city({ ground: x => x / 10 }).city.buildings;
  const full = parts([0, 30, {}], [30, 10, { height: '50', 'roof:shape': 'pyramidal' }], [32, 6, { height: '60', min_height: '50' }]);
  assert.deepEqual(full.map(b => [b.key, b.part ?? 0, b.height, b.base, b.foot]), [['w1', 0, 20, 3, -1], ['w1', 1, 50, 4, 2], ['w1', 2, 10, 53.8, 53.8]]);
  assert.ok(full.every(b => b.kind === 'church' && b.facade === 'cream'));
  assert.deepEqual(parts([30, 10, { height: '50' }]).map(b => [b.part ?? 0, b.height]), [[0, 20], [1, 50]]);
  const { city } = new Extract().way(1, box(0, 0, 9, 9), { 'building:part': 'yes' }).way(2, box(50, 0, 9, 9), { building: 'yes' })
    .relation(3, [[2, 'outer']], { type: 'multipolygon', building: 'yes' }).city();
  assert.deepEqual(city.buildings.map(b => b.key), ['r3', 'w1']);
});

test('tree rows, bounds and calming', () => {
  const extract = new Extract()
    .way(1, [[0, 0], [20, 0], [20, 12]], { natural: 'tree_row', genus: 'Tilia' })
    .way(2, [[0, 50], [500, 50]], { highway: 'residential' })
    .way(3, [[300, 0], [400, 0]], { highway: 'residential' })
    .way(4, box(300, 60, 9, 9), { building: 'yes' });
  extract.node([5, 5], { natural: 'tree', height: '12' });
  extract.node([250, 50], { traffic_calming: 'table', highway: 'crossing' });
  extract.node([20, 50], { traffic_calming: 'hump' });
  const { city, trees } = extract.city({ bounds: [[-10, -10], [100, 100]] });
  assert.deepEqual(trees.map(t => t.at), [[0, 0], [8, 0], [16, 0], [20, 4], [20, 12], [5, 5]]);
  assert.deepEqual([trees[0].key, trees[0].genus, trees[5].height], ['w1_0', 'tilia', 12]);
  assert.deepEqual([city.streets.map(s => s.key), city.buildings, city.crossings, city.calming.map(c => c.kind)], [['w2'], [], [], ['hump']]);
});

const style = {
  buildings: {
    wallPalette: ['cream'], facades: { brick: 'brick' }, roofMaterials: { clay: 'clay' }, flatRoof: 'tar', pitchedRoof: 'tile', glazing: 'glass', trim: 'stone',
    balconyKinds: ['apartments'], balconyEvery: 2, balconyDepth: 0.9, bayWidth: 3, storeyHeight: 3, windowWidth: 1.2, windowHeight: 1.4, sillHeight: 0.9, roofSlope: 0.5,
  },
  streets: {
    road: 'asphalt', sidewalk: 'paving', kerb: 'kerb', lane: 'paint', crossing: 'stripes', cycleway: 'red', kerbWidth: 0.2, kerbHeight: 0.12, lineWidth: 0.16,
    dashLength: 3, dashGap: 4.5, crossingWidth: 4, stripeWidth: 0.5, stripeGap: 0.5, junctionClearance: 0.6, island: 'island', portal: 'portal', tunnel: 'dark',
  },
  tracks: { ballast: 'ballast', steel: 'steel', wire: 'wire', mast: 'mast', gauge: 1.435, railWidth: 0.07, railHeight: 0.15, wireWidth: 0.03, wireHeight: 5.5, mastOffset: 3, mastSpacing: 40, bedMargin: 0.6 },
  land: { terrain: 'earth', cover: { water: 'water', park: 'lawn', forest: 'moss' } },
  furniture: { fence: 'fence', hedge: 'hedge', wall: 'wall' },
  bridge: { slab: 'slab', parapet: 'parapet', thickness: 0.8, parapetHeight: 1 },
};

test('a small town goes from tags and an ASCII grid to meshes', () => {
  const [east, north] = projection.gridOrigin, rows = 20;
  const asc = [`ncols ${rows}`, `nrows ${rows}`, `xllcorner ${east - 200}`, `yllcorner ${north - 200}`, 'cellsize 20', 'NODATA_value -9999',
    ...Array.from({ length: rows }, (_, row) => Array(rows).fill(60 + rows - row - 0.5).join(' '))].join('\n');
  const height = createHeights(parseAsciiGrid(asc), { projection, level: 70 });
  near([height(0, 0), height(-50, 40)], [0, 2], 1e-3);
  const bounds = [[-150, -150], [150, 150]];
  const ground = groundFromHeights(height, bounds, 10);

  const extract = new Extract()
    .way(1, [[-180, 0], [0, 0], [60, 0]], { highway: 'secondary', lanes: '2', sidewalk: 'both', cycleway: 'lane' })
    .way(2, [[0, 0], [0, 180]], { highway: 'residential' })
    .way(3, [[60, 0], [100, 0]], { highway: 'secondary', bridge: 'yes', lanes: '2' })
    .way(4, [[100, 0], [180, 0]], { highway: 'secondary', lanes: '2' })
    .way(5, [[80, -180], [80, 180]], { waterway: 'river', width: '12' })
    .way(6, [[-180, -40], [60, -40]], { railway: 'tram', gauge: '1435' })
    .way(7, box(-40, 20, 24, 12), { building: 'apartments', 'building:levels': '3', 'building:material': 'brick', 'roof:shape': 'gabled', 'roof:material': 'roof_tiles' })
    .way(8, box(-120, 60, 60, 60), { leisure: 'park' })
    .way(9, box(-100, 80, 10, 10), { natural: 'water' })
    .way(10, box(-120, 60, 60, 60), { barrier: 'hedge' })
    .way(11, [[20, 60], [50, 60]], { barrier: 'wall', height: '2' })
    .way(12, [[-90, 0], [-90, 60]], { highway: 'footway' })
    .way(13, [[20, 20], [50, 20]], { natural: 'tree_row' });
  extract.elements.find(e => e.id === 1).nodes.splice(1, 0, extract.node([-90, 0], { highway: 'crossing' }));
  const { city, bridges, trees } = extract.city({ ground: height, bounds });

  const [house] = city.buildings;
  near([house.base, house.foot], [1.6, 0], 0.011);
  assert.equal(trees.length, 5);

  const roles = meshes => {
    for (const mesh of meshes) {
      assert.ok(mesh.indices.length && mesh.vertices.every(v => v.every(Number.isFinite)), mesh.id);
      assert.ok(mesh.indices.every(i => i < mesh.vertices.length), mesh.id);
    }
    return new Set(meshes.map(m => m.material));
  };
  const has = (meshes, ...names) => {
    const found = roles(meshes);
    for (const name of names) assert.ok(found.has(name), `${name} is missing in ${[...found]}`);
  };
  const walls = new Buildings(city, style.buildings).meshes('t');
  has(walls, 'brick', 'clay', 'glass');
  assert.ok(Math.min(...walls.find(m => m.id.endsWith('/walls')).vertices.map(v => v[2])) < 0.011);
  has(new Streets(city, style.streets).meshes('t', { ground, joints: bridges.flatMap(b => b.joints) }), 'asphalt', 'paving', 'paint', 'stripes', 'red');
  has(new Tracks(city, style.tracks).meshes('t', { ground }), 'ballast', 'steel', 'wire');
  has(new Land(city, style.land).meshes('t', { ground }), 'earth', 'water', 'lawn');
  has(new Furniture(city, style.furniture).meshes('t', { ground }), 'hedge', 'wall');

  assert.equal(bridges.length, 1);
  const deck = new Streets(bridges[0].city, style.streets).bridge('b', { ground, joints: bridges[0].joints, height: (x, y, z) => z + 1, style: style.bridge });
  has(deck, 'asphalt', 'slab', 'parapet');
});

test('the package has no dependencies and no other package needs it', () => {
  const root = new URL('../', import.meta.url), read = name => readFileSync(new URL(name, root), 'utf8');
  const manifest = JSON.parse(read('osm/package.json'));
  for (const name of ['dependencies', 'peerDependencies', 'optionalDependencies', 'devDependencies']) assert.equal(manifest[name], undefined);
  assert.equal(manifest.version, JSON.parse(read('sdk/package.json')).version);
  const files = readdirSync(new URL('osm/', root)).filter(name => name !== 'package.json').sort();
  assert.deepEqual([...manifest.files].sort(), files);
  const imports = text => [...text.replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, '').matchAll(/(?:\bfrom|\bimport|\brequire)\s*\(?\s*(['"`])(.*?)\1/g)].map(m => m[2]);
  for (const file of files) for (const name of imports(read('osm/' + file))) assert.match(name, /^\.\/[\w-]+\.js$/, file);
  for (const plugin of ['sdk', 'kit', 'city'])
    for (const file of readdirSync(new URL(plugin + '/', root)).filter(name => /\.[jt]s$/.test(name)))
      for (const name of imports(read(`${plugin}/${file}`))) assert.doesNotMatch(name, /(?:^|[@/])osm(?:\/|$)/, file);
});
