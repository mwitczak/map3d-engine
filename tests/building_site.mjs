import test from 'node:test';
import assert from 'node:assert/strict';
import { mapBuildingEvidence, osmToCity } from '../osm/index.js';
import { buildingSite } from '../sdk/index.js';

const projection = { toMeters: ({ lat, lon }) => [lon, lat] };
const polygon = ring => [ring.map(([lon, lat]) => ({ lon, lat }))];
const rect = (x, y, w, h) => [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];
const options = { release: 'r1', frame: 'fixed' };

test('multiple mapped subtypes survive alongside the original first-value interpretation', () => {
  const facts = mapBuildingEvidence({ building: 'Commercial; apartments ', 'building:part': 'roof;yes',
    'building:use': 'residential; retail', 'roof:shape': 'mansard;hipped' });
  assert.equal(facts.attributes.type, 'commercial');
  assert.equal(facts.attributes.typeList, 'commercial;apartments');
  assert.equal(facts.attributes.partTypeList, 'roof;yes');
  assert.equal(facts.attributes.useList, 'residential;retail');
  assert.equal(facts.attributes.roofFormList, 'mansard;hipped');
  assert.equal(facts.roof.form.value, 'mansard');
  assert.deepEqual(mapBuildingEvidence({ building: 'school' }).attributes, { type: 'school' });
});

test('source subtype, independent height facts, mapped colour and missing facts survive reduction', () => {
  const facts = mapBuildingEvidence({ building: 'school', 'roof:shape': 'mansard', 'roof:height': '2.5',
    'roof:angle': '40', 'roof:direction': 'SSE', 'building:colour': '#0099ab', height: '12.8', start_date: '1984-05' },
    { source: 'survey@2026', floors: 3, medianDm: 118, year: 2000, use: 10 });
  assert.equal(facts.attributes.type, 'school');
  assert.equal(facts.roof.form.value, 'mansard');
  assert.equal(facts.roof.directionDeg10.value, 1575);
  assert.equal(facts.roof.pitchDeg10.value, 400);
  assert.equal(facts.wall.color.value, '#0099ab');
  assert.deepEqual(facts.heightCm, { value: 1280, origin: 'mapped' });
  assert.deepEqual(facts.levels10, { value: 30, origin: 'register', source: 'survey@2026' });
  assert.equal(facts.roofMedianCm.value, 1180);
  assert.equal(facts.year.value, 1984);
  const sparse = mapBuildingEvidence({ building: 'barn', est_height: '5' });
  assert.equal(sparse.attributes.type, 'barn');
  assert.equal(sparse.heightCm.origin, 'estimated');
  for (const key of ['year', 'levels10', 'minHeightCm']) assert(!Object.hasOwn(sparse, key));
  assert.throws(() => mapBuildingEvidence({}, { year: 1975 }), /source/);
});

test('same canonical outline, holes, faces and measures after clipping, reversal, translation and rotation of indices', () => {
  const outer = rect(245, 0, 62, 20), holes = [rect(250, 1, 2, 4), rect(280, 2, 4, 4)];
  const { city } = osmToCity([{ type: 'way', id: 8, tags: { building: 'school' }, clipped: true,
    polygons: [polygon(rect(245, 0, 11, 20))], wholePolygons: [[outer, ...holes].map(ring => polygon(ring)[0])] }],
  { projection, evidence: true, bounds: [[300, 0], [320, 10]] });
  const a = buildingSite(city, options);
  assert.equal(a.buildings[0].key, 'way/8');
  assert.equal(a.buildings[0].levels10, undefined);
  assert.equal(a.buildings[0].areaDm2, 121600);
  assert.equal(a.buildings[0].longCm, 6200);
  assert.equal(a.buildings[0].perimeterCm, 19200);
  const shift = ring => [...ring.slice(1), ring[0]].reverse().map(([x, y]) => [x - 250, y]);
  const b = { ...city.buildings[0], outer: shift(outer), holes: holes.reverse().map(shift) };
  assert.deepEqual(buildingSite({ buildings: [b, b] }, { ...options, originCm: [25000, 0] }), a);
  assert.throws(() => buildingSite({ buildings: [{ ...b, clipped: true }] }, options), /whole/);
});

test('all polygons of raised parts retain the whole parent anchor and absolute height envelope', () => {
  const elements = [
    { type: 'relation', id: 4, tags: { building: 'house', height: '7' }, polygons: [polygon(rect(290, 0, 30, 20))] },
    { type: 'way', id: 4, tags: { 'building:part': 'yes', height: '12', min_height: '4' },
      polygons: [polygon(rect(310, 5, 6, 8)), polygon(rect(294, 5, 6, 8))] },
  ];
  const read = () => buildingSite(osmToCity(elements, { projection, evidence: true, ground: x => x * 0.1 }).city, options);
  const site = read();
  elements[1].polygons.reverse();
  assert.deepEqual(site, read());
  assert.equal(site.buildings.length, 3);
  assert.equal(site.buildings[0].heightCm.value, 700);
  for (const b of site.buildings.slice(1)) {
    assert.equal(b.heightCm.value, 1200);
    assert.equal(b.minHeightCm.value, 400);
    assert.deepEqual(b.ownerAnchorCm, [30500, 1000]);
    assert.equal(b.parent, 'relation/4');
    assert.equal(b.context.neighbourCount, 0);
    assert.equal(b.context.coverage1000, 15);
  }
});

test('union coverage, frontage, barriers and known land use the complete release', () => {
  const a = { key: 'a', outer: rect(-50, 0, 100, 50) }, b = { key: 'b', outer: rect(0, 0, 50, 50) };
  const site = buildingSite({ buildings: [a, b], streets: [{ line: [[-90, -5], [90, -5]] }] },
    { ...options, landCover: x => x > 0 ? 'dry' : undefined, barriers: [{ kind: 'canal', line: [[15, 0], [15, 100]] }] });
  const { faces, context } = site.buildings[0];
  assert.equal(faces[0].streetDistanceCm, 500);
  assert.equal(context.coverage1000, 125);
  assert.equal(context.landKnown1000, 500);
  assert.deepEqual(site.pairs[0].barriers, ['canal']);
  assert.deepEqual(buildingSite({ buildings: [a] }, { ...options, complete: false }).buildings[0].context,
    { complete: false, groups: {}, groupFacts: {}, landFractions1000: {} });
});

test('a shared union sweep clips sloping sides, crossing polygons and islands to each window', () => {
  const diamond = { key: 'a', outer: [[-150, 0], [0, -150], [150, 0], [0, 150]], holes: [rect(-40, -40, 80, 80)] };
  const diagonal = { key: 'b', outer: [[-110, -110], [110, 110], [-110, 110]] };
  const buildings = [diamond, diagonal, { ...diagonal, key: 'c' }];
  const sink = Array.from({ length: 19 }, (_, i) => ({ key: 'outside/' + i, outer: rect(500 + i * 6, 0, 6, 6) }));
  const site = buildingSite({ buildings: [...buildings, ...sink] }, options);
  assert.equal(site.buildings[0].context.coverage1000, Math.round(1000 * (40000 - 2500 - 3200) / 40000));
  assert.deepEqual(buildingSite({ buildings: [...sink, ...buildings].reverse() }, options), site);
});

test('multipart keys follow numeric coordinates under translation, input reversal and changes in digit count', () => {
  const shape = { type: 'relation', id: 22, tags: { building: 'yes' } };
  const rings = [rect(2, 0, 4, 7), rect(10, 0, 6, 8), rect(-20, 1, 4, 9)];
  const read = offset => {
    const input = [{ ...shape, polygons: rings.map(polygon) }];
    return buildingSite(osmToCity(input, { evidence: true, projection: { toMeters: ({ lat, lon }) => [lon + offset, lat] } }).city,
      { ...options, originCm: [-100 * offset, 0] });
  };
  const a = read(0);
  assert.deepEqual(a.buildings.map(b => b.outline.outer[0][0]), [-2000, 200, 1000]);
  for (const ring of rings.reverse()) ring.reverse();
  assert.deepEqual(read(20), a);
  assert.deepEqual(read(-12), a);
});

test('a low part covering a building around a centred court replaces its parent', () => {
  const court = rect(4, 4, 2, 2);
  const polygons = [[rect(0, 0, 10, 10), court].map(ring => polygon(ring)[0])];
  const { city } = osmToCity([
    { type: 'relation', id: 1, tags: { building: 'yes' }, polygons },
    { type: 'way', id: 2, tags: { 'building:part': 'yes', height: '8' }, polygons },
  ], { projection, evidence: { partCoverage: 1 } });
  assert.deepEqual(city.buildings.map(b => [b.evidence.key, b.evidence.parent, b.holes]), [['way/2', 'relation/1', [court]]]);
});

test('replacement measures the union of low parts inside the parent minus courtyards', () => {
  const read = (outline, parts, partCoverage) => {
    const whole = { type: 'relation', id: 1, polygons: [outline.map(r => polygon(r)[0])], tags: { building: 'yes' } };
    const pieces = parts.map((p, i) => ({ type: 'way', id: i + 1,
      tags: { 'building:part': 'yes', height: '8', min_height: p.elevated ? 3 : 0 }, polygons: [p.map(r => polygon(r)[0])] }));
    const result = osmToCity([whole, ...pieces], { projection, evidence: { partCoverage } });
    return result.city.buildings.some(b => b.evidence.key === 'relation/1');
  };
  const outer = rect(0, 0, 10, 10), half = rect(0, 0, 5, 10), raised = Object.assign([outer], { elevated: true });
  for (const limit of [0, -0.5, 1.1, NaN, Infinity, '0.5']) assert.throws(() => read([outer], [], limit), /partCoverage/);
  assert(read([outer], [[half], [half], raised], 0.85));
  assert(read([outer], [[rect(-2, 0, 7, 10)]], 0.6));
  const triangle = [[0, 0], [10, 10], [0, 10]];
  assert(!read([outer], [[half], [triangle]], 0.625));
  assert(read([outer], [[half], [triangle]], 0.626));
  const court = rect(6, 2, 3, 5);
  assert(!read([outer, court], [[outer, court]], 1));
  assert(!read([outer, court], [[half]], 0.58));
  assert(read([outer], [[outer, court]], 0.86));
});
