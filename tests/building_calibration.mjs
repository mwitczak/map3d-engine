import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { collect, compare, calibrate } from '../scripts/buildings/calibration.mjs';
import { manifest, PRESETS } from '../buildings-pl/index.js';

const dir = fileURLToPath(new URL('../buildings-pl/', import.meta.url));
const read = file => JSON.parse(readFileSync(dir + file + '.json', 'utf8'));
const recipe = read('recipes/calibration'), train = read('survey/train');
const tables = () => ({ catalogue: read('recipes/archetypes'), palettes: read('recipes/palettes') });

test('independent yard footprints reduce incorrect pairings without increasing unassigned cases', () => {
  const { osm, yardRule, samples } = read('survey/yards');
  const rule = JSON.parse(manifest('rural').rules).groups.find(g => g.id === 'yard');
  assert.equal(createHash('sha256').update(JSON.stringify(rule)).digest('hex'), yardRule);
  assert.deepEqual(samples.map(s => s.name), Object.keys(read('survey/yard-areas')));
  for (const data of [osm, ...samples]) {
    assert.match(data.digest, /^[0-9a-f]{64}$/);
    assert(Number.isFinite(Date.parse(data.time)));
  }
  for (const { baseline, plots, pairs, mapped, yards } of samples) {
    assert(yards <= mapped && yards <= pairs);
    for (const { correct, wrong, missing } of [baseline, plots]) assert.equal(correct + wrong + missing, pairs);
  }
  const total = f => samples.reduce((n, s) => n + f(s), 0);
  assert.equal(total(s => s.pairs), 213);
  assert(total(s => s.plots.wrong) < total(s => s.baseline.wrong));
  assert(total(s => s.plots.missing) <= total(s => s.baseline.missing));
});

test('whole held-out cities improve the multiclass Brier score for both architecture and palettes', () => {
  const report = compare(dir);
  const mean = (list, key, weighted) => list.reduce((n, r) => n + (weighted ? r.test : 1) * r[key], 0) /
    list.reduce((n, r) => n + (weighted ? r.test : 1), 0);
  assert(report.every(r => r.train > 0 && r.test > 0));
  for (const [family, n] of [['roofs', 2509], ['palettes', 641]]) {
    const group = report.filter(r => r.family === family);
    assert.equal(group.reduce((sum, r) => sum + r.test, 0), n);
    for (const weighted of [true, false]) assert(mean(group, 'after', weighted) < mean(group, 'before', weighted));
  }
  // An average improvement does not imply a gain for each architectural type.
  assert(report.some(r => r.after > r.before));
});

test('the published priors derive only from capped training counts and preserve random keys', () => {
  const data = tables(), originals = tables();
  const metrics = calibrate(data, recipe, train);
  for (const key of PRESETS) {
    const { rules, packId } = manifest(key);
    const { palettes, templates } = JSON.parse(rules);
    for (const { task } of metrics) {
      const values = obj => task.table === 'roofs' ? obj.catalogue[task.id].roofs : obj.palettes[task.id];
      const actual = task.table === 'roofs' ? templates[task.id].roofs : palettes[packId + '.palette.' + task.id];
      assert.deepEqual(actual.map(a => a.randomKey), values(originals).map(row => row[2]));
      assert.deepEqual(actual.map(a => a.weight), values(data).map(row => row[1]));
    }
  }
  const inflated = structuredClone(train);
  for (const rows of Object.values(inflated.counts)) for (const row of rows)
    if (row.reduce((n, c) => n + c, 0) >= recipe.areaCap) row.forEach((v, i) => { row[i] = v * 20; });
  const result = tables();
  calibrate(result, recipe, inflated);
  assert.deepEqual(result, data);
  delete inflated.counts[recipe.tasks[0].id];
  assert.throws(() => calibrate(tables(), recipe, inflated), /Malformed/);
});

test('the observation reducer excludes missing values, out-of-area centres, duplicates and partial responses', () => {
  const row = { id: 1, center: { lat: 1, lon: 2 }, type: 'way', tags: { building: 'garage', 'roof:shape': 'flat', 'roof:colour': '#787878' } };
  const raw = { osm3s: { timestamp_osm_base: '2026-01-01' }, elements: [row, row,
    { ...row, id: 2, tags: { building: 'garage' } }, { ...row, id: 3, center: { lat: 9, lon: 9 } }] };
  const run = value => collect(JSON.stringify(value), { first: [0, 0, 3, 3] }, recipe);
  const result = run(raw);
  assert.deepEqual(result.counts['garage.single'], [[1, 0, 0]]);
  assert.deepEqual(result.counts.flatRoof, [[0, 1, 0]]);
  assert.deepEqual(result.records, [2]);
  assert.throws(() => run({ ...raw, remark: 'timeout' }), /Incomplete/);
});
