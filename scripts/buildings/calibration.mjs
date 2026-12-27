/** Offline count calibration for authored categorical priors. An observation
 * belongs to one geographic area. No point, address or contributor ID is kept. */
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const sum = a => a.reduce((x, y) => x + y, 0);
const weights = a => a.map(x => x / sum(a));
const read = file => JSON.parse(readFileSync(file, 'utf8'));

function shade(raw, colors, neutral) {
  const name = raw?.trim().toLowerCase();
  const hex = colors[name] ?? name;
  if (typeof hex !== 'string' || !/^#[0-9a-f]{6}$/.test(hex)) return;
  const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
  if (!neutral) return r >= Math.max(g, b) + 18 ? 'warm' : 'cool';
  if (Math.max(r, g, b) - Math.min(r, g, b) > 25) return;
  const value = (r + g + b) / 3;
  return value <= 80 ? 'dark' : value <= 130 ? 'middle' : 'light';
}

export function collect(raw, areas, recipe) {
  const input = JSON.parse(raw);
  if (!input.osm3s?.timestamp_osm_base || input.remark) throw new Error('Incomplete Overpass response');
  const sites = Object.entries(areas);
  const counts = Object.fromEntries(recipe.tasks.map(({ id, groups }) =>
    [id, sites.map(() => Object.keys(groups).map(() => 0))]));
  const seen = new Set(), records = sites.map(() => 0);
  for (const { id, type, tags, center } of input.elements) {
    if (type !== 'way' || !center || !tags?.building || seen.has(id)) continue;
    seen.add(id);
    const i = sites.findIndex(([, [a, b, c, d]]) => center.lat >= a && center.lat < c && center.lon >= b && center.lon < d);
    if (i < 0) continue;
    records[i]++;
    const form = Object.keys(recipe.forms).find(k => recipe.forms[k].includes(tags['roof:shape']));
    if (!form) continue;
    for (const task of recipe.tasks) {
      if (task.use && !task.use.includes(tags.building) || task.shape && !task.shape.includes(form)) continue;
      const label = task.table === 'roofs' ? form : shade(tags['roof:colour'], recipe.colors, Object.hasOwn(task.groups, 'dark'));
      const k = Object.keys(task.groups).indexOf(label);
      if (k >= 0) counts[task.id][i][k]++;
    }
  }
  return {
    source: '© OpenStreetMap contributors, ODbL 1.0, https://www.openstreetmap.org/copyright',
    timestamp: input.osm3s.timestamp_osm_base, digest: createHash('sha256').update(raw).digest('hex'),
    areas: sites.map(([key]) => key), records, counts,
  };
}

function categories(task, rows) {
  const groups = Object.values(task.groups);
  if (groups.flat().length !== rows.length || rows.some(([key]) => groups.flat().filter(x => x === key).length !== 1))
    throw new Error('Calibration groups must partition ' + task.id);
  return weights(groups.map(keys => sum(rows.filter(([key]) => keys.includes(key)).map(row => row[1]))));
}

function observations(data, task) {
  const table = data.counts[task.id];
  if (!Array.isArray(table) || table.length !== data.areas.length || !table.every(row =>
      row.length === Object.keys(task.groups).length && row.every(n => Number.isSafeInteger(n) && n >= 0)))
    throw new Error('Malformed calibration table ' + task.id);
  return table;
}

/** Posterior mean with bounded settlement influence. Preserve the author's
 * proportions inside a category and retain each choice's independent random key. */
export function calibrate(tables, recipe, train) {
  const metrics = [];
  for (const task of recipe.tasks) {
    const rows = task.table === 'roofs' ? tables.catalogue[task.id].roofs : tables.palettes[task.id];
    const prior = categories(task, rows), mass = prior.map(f => recipe.priorMass * f);
    let used = 0;
    for (const counts of observations(train, task)) {
      const n = sum(counts);
      if (n < recipe.minimum) continue;
      const effective = Math.min(n, recipe.areaCap);
      for (let k = 0; k < mass.length; k++) mass[k] += counts[k] * effective / n;
      used += n;
    }
    const posterior = weights(mass);
    const share = weights(rows.map(row => row[1]));
    if (used) for (const [j, row] of rows.entries()) {
      const k = Object.values(task.groups).findIndex(keys => keys.includes(row[0]));
      row[1] = Math.max(1, Math.round(1000 * posterior[k] * share[j] / prior[k]));
    }
    metrics.push({ task, used, prior, fitted: categories(task, rows) });
  }
  return metrics;
}

// Categorical Brier score: expected squared distance to the observed one-hot
// vector. Evaluate the actual integer weights emitted to the building program.
export function evaluate(metrics, holdout) {
  return metrics.map(({ task, used, prior, fitted }) => {
    const counts = observations(holdout, task);
    const n = sum(counts.map(sum));
    const score = p => n ? 1 + sum(p.map(f => f * f)) -
      2 * sum(counts.map(row => sum(row.map((v, i) => v * p[i])))) / n : null;
    return { task: task.id, family: task.table, train: used, test: n, prior, fitted,
      before: score(prior), after: score(fitted) };
  });
}

export function compare(directory) {
  const recipe = name => read(join(directory, 'recipes', name + '.json'));
  const load = name => read(join(directory, 'survey', name + '.json'));
  const train = load('train'), test = load('test'), areas = load('areas');
  for (const [split, data] of Object.entries({ train, test })) {
    if (JSON.stringify(data.areas) !== JSON.stringify(Object.keys(areas[split]))) throw new Error('Unknown survey areas in ' + split);
  }
  for (const [a, b, c, d] of Object.values(areas.train)) for (const [x, y, z, w] of Object.values(areas.test))
    if (a < z && c > x && b < w && d > y) throw new Error('Calibration and evaluation overlap');
  const tables = { catalogue: recipe('archetypes'), palettes: recipe('palettes') };
  const metrics = calibrate(tables, recipe('calibration'), train);
  return evaluate(metrics, test);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , dir, action, file] = process.argv;
  if (action === 'train' || action === 'test') {
    const areas = read(join(dir, 'survey', 'areas.json'))[action];
    const raw = readFileSync(file, 'utf8');
    const data = collect(raw, areas, read(join(dir, 'recipes', 'calibration.json')));
    writeFileSync(join(dir, 'survey', action + '.json'), JSON.stringify(data, null, 2) + '\n');
  } else console.log(JSON.stringify(compare(dir), null, 2));
}
