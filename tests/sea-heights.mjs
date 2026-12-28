import assert from 'node:assert/strict';
import test from 'node:test';
import { metersToLatLon, toGrid } from '../osm/index.js';
import '../scripts/buildings/examples.mjs';

const { canopy, survey, terrain, terrainWeight } = await import('../examples/sea/survey.js');
const { heightRows } = await import('../examples/sea/height-rows.js');

test('survey rows contain complete triples and stay within their own columns', () => {
  const { ground, tops } = heightRows(2, 2, [[1, 'AQID'], [2, '']]);
  assert.deepEqual([...ground], [0, 513, 0, 0]);
  assert.deepEqual([...tops], [0, 3, 0, 0]);
  for (const line of [[0, 'AQI='], [1, 'AQIDBAUG'], [-1, 'AQID'], [0.5, 'AQID']])
    assert.throws(() => heightRows(2, 2, [line, [2, '']]), RangeError);
  assert.throws(() => heightRows(2, 1, [[0, 'AQID'], [2, '']]), RangeError);
});

const point = (s, t) => [(3 * s + 2 * t) / Math.sqrt(13), (-2 * s + 3 * t) / Math.sqrt(13)];
const skip = survey ? false : 'local height field not prepared';
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-8, a + ' expected near ' + b);

test('the 5 m field identifies both GUGiK sheet pairs and stays in the scene coordinate system', { skip }, () => {
  assert.deepEqual(survey.origin, { lat: 54.7, lon: 18.68 });
  assert.equal(survey.date, '2022-04-20');
  assert.equal(survey.crs, 'EPSG:2180');
  assert.equal(survey.vertical, 'PL-EVRF2007-NH');
  assert.equal(survey.sources.filter(url => url.includes('/NMT/')).length, 2);
  assert.equal(survey.sources.filter(url => url.includes('/NMPT/')).length, 2);
  assert.equal(survey.cell, 5);
  assert.equal(survey.lines.length, survey.rows);
  let samples = 0;
  for (const [offset, line] of survey.lines) {
    const count = atob(line).length / 3;
    assert.ok(Number.isInteger(count) && offset >= 0 && offset + count <= survey.columns);
    samples += count;
  }
  assert.ok(samples > 200000);
});

test('bare elevations interpolate through the sheet boundary, canopy heights keep roof edges', { skip }, () => {
  near(terrain(0, 0), 2.1);
  near(terrain(...point(2.5, 2.5)), (2.1 + 1.9 + 1.9 + 2) / 4);
  assert.equal(canopy(...point(2.4, 0)), 15.5);
  assert.equal(canopy(...point(2.6, 0)), 16.5);
  near(terrain(...point(2225, 25)), 12.7);
  near(terrain(...point(2745, 335)), -0.4);
  assert.equal(canopy(...point(-660, -35)), 38.5);
  for (const s of [570, 575, 580, 585, 590]) {
    const p = point(s, 0), { lon, lat } = metersToLatLon(...p, survey.origin);
    const [east] = toGrid(lon, lat);
    if (s === 570) assert.ok(east < 479860);
    if (s === 590) assert.ok(east > 479872);
    assert.ok(terrain(...p) > 5 && terrain(...p) < 8);
    assert.ok(canopy(...p) > 0);
    assert.equal(terrainWeight(...p), 1);
  }
});

test('outside the measured area the blend ends and both fields report missing values', { skip }, () => {
  for (const p of [point(-1700, 0), point(2900, 0), point(0, -981), point(0, 481), [NaN, 0]]) {
    assert.ok(Number.isNaN(terrain(...p)) && Number.isNaN(canopy(...p)));
    assert.equal(terrainWeight(...p), 0);
  }
  const weights = [-1670, -1650, -1620, -1600, -1580].map(s => terrainWeight(...point(s, 0)));
  assert.equal(weights[0], 0);
  assert.equal(weights.at(-1), 1);
  assert.ok(weights.every((v, i) => !i || v > weights[i - 1]));
});
