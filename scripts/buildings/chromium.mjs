// Run one engine at a time. Use --pictures independently of --bench.
import { parseArgs } from 'node:util';
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { inBrowser } from './browser.mjs';
import { collect } from './comparison.mjs';
import { frames, recordings, options } from './views.mjs';
import { assessment, comparisons, summarize } from './metrics.mjs';

const flag = { type: 'boolean' }, value = { type: 'string' };
const { values } = parseArgs({ options: {
  intel: flag, ultra: flag, packages: value, baseline: value, pictures: value, bench: value,
  site: value, modes: value, only: value, trial: flag, inspection: value, ranges: value, 'in-flight': value,
} });
const { intel, ultra, packages, baseline, pictures, bench, trial, inspection, ranges } = values;
const tier = ultra ? 'ultra' : 'medium';
const output = pictures ?? bench ?? inspection ?? ranges;
const maxInFlight = Number(values['in-flight'] ?? 0);
if (values['in-flight'] !== undefined && (!bench || !/^[0-5]$/.test(values['in-flight'])))
  throw new Error('Use --in-flight 0..5 with --bench');
if ([pictures, bench, trial, inspection, ranges].filter(Boolean).length !== 1)
  throw new Error('Choose --pictures DIR, --bench DIR, --trial, --inspection DIR or --ranges DIR');
if (output) await mkdir(output, { recursive: true });

async function run(site, mode, selection) {
  const prior = mode === 'previous';
  const config = options(site, tier, prior ? 'legacy' : mode);
  const paths = prior ? { source: baseline } : { packages };
  const id = site + '-' + mode;
  const result = await inBrowser(async (page, device) => {
    const report = await page.evaluate(async opts => {
      const fixture = await import('/tests/building_renderer.mjs');
      window.trial = await fixture.setup(opts);
      return window.trial.report;
    }, config);
    const data = {};
    let pageBytes;
    try {
      assert.deepEqual(report.size, [1920, 1080]);
      assert.equal(report.samples, ultra ? 4 : 1);
      if (intel) assert(report.adapter.vendor === 'intel' && !report.adapter.isFallbackAdapter);
      if (pictures) {
        const compare = mode === 'regional' ? 'legacy' : mode === 'legacy' && baseline && site === 'poznan' ? 'previous' : undefined;
        Object.assign(data, await collect(page, output, site, mode, selection, compare, report, device));
      } else {
        for (const [name, request] of Object.entries(selection)) {
          const recording = await page.evaluate(opts => window.trial.measure(opts), { ...request, name, maxInFlight });
          await writeFile(join(output, id + '-' + name + '.json'), JSON.stringify(recording));
          const summary = summarize(recording, intel || ultra);
          const { interval, gpuSpan, commits, peak, passes } = summary;
          console.error(id, name, interval.p50, interval.p95, gpuSpan.p50, gpuSpan.p95, commits, peak?.corners, passes?.main.max);
          if (peak) {
            assert(peak.bytes <= (ultra ? 56 : 40) * 1024 ** 2);
            assert(peak.peak <= (ultra ? 112 : 80) * 1024 ** 2);
            assert(peak.sceneCorners <= report.options.vertexLimit);
            assert(passes.main.max <= (ultra ? 108 : 72));
            if (request.end && mode === 'regional') assert(commits >= 2, 'Expected multiple exchanges');
          }
          data[name] = summary;
        }
        pageBytes = await page.evaluate(async () => (await import('/tests/building_record.mjs')).memory());
      }
    } finally { await page.evaluate(() => window.trial.close()); }
    return { config, device, report, data, pageBytes };
  }, { intel, ...paths });
  await writeFile(join(output, id + '.json'), JSON.stringify(result, null, 2));
  return result;
}

async function releaseTrial() {
  const { exercise } = await import('./trial.mjs');
  return inBrowser(exercise, { intel, packages });
}

if (trial) console.log(JSON.stringify(await releaseTrial()));
else if (ranges) {
  const { verifyRanges } = await import('./ranges.mjs');
  await inBrowser((page, device) => verifyRanges(page, device, ranges, tier), { intel, packages });
}
else if (inspection) {
  const { inspect } = await import('./inspection.mjs');
  await inBrowser((page, device) => inspect(page, device, inspection), { intel, packages });
}
else for (const site of values.site ? [values.site] : ['poznan', 'valley']) {
  assert(Object.hasOwn(frames, site), 'Expected poznan or valley');
  const matrix = pictures ? frames[site] : recordings[site];
  const selection = {};
  for (const key of values.only?.split(',') ?? Object.keys(matrix)) {
    assert(Object.hasOwn(matrix, key), 'No view named ' + key);
    selection[key] = matrix[key];
  }
  const sets = {};
  const legacy = baseline && site === 'poznan' ? ['previous'] : [];
  const modes = values.modes?.split(',') ?? [...legacy, 'legacy', ...(bench ? ['shell'] : []), 'regional'];
  for (const mode of modes) {
    assert(['legacy', 'regional', 'shell', 'empty', ...legacy].includes(mode), 'Unknown trial variant');
    sets[mode] = (await run(site, mode, selection)).data;
  }
  if (bench) {
    await writeFile(join(output, site + '-comparison.json'), JSON.stringify(comparisons(sets), null, 2));
    await writeFile(join(output, site + '-assessment.json'), JSON.stringify(assessment(sets, tier), null, 2));
  }
}
