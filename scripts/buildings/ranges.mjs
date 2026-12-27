import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { frames, options } from './views.mjs';

export function drawLimit(tier, grid, { cell, detail }) {
  const high = tier === 'ultra';
  if (!cell) return grid === 256 ? (high ? 126 : 26) : (high ? 78 : 52);
  if (grid === 600) return detail === 'near' ? (high ? 12 : 8) : (high ? 6 : 4);
  if (detail === 'near') return high ? 6 : 4;
  return high && detail === 'middle' ? 3 : 2;
}

export async function verifyRanges(page, device, output, tier) {
  const rows = [];
  // Look across the ring to include even the far 256 m cell in the image.
  const across = { ...frames.valley.low, camera: { eye: [8, -222, 360], target: [310, 16, 2], fovY: 1.07 } };
  for (const [site, names] of [['poznan', ['core', 'roof', 'wet', 'cut']], ['valley', ['estate', 'market', 'night', 'yard', 'across']]]) {
    for (const grid of [600, 256]) {
      const setup = { ...options(site, tier, 'regional'), grid, lighting: false };
      const report = await page.evaluate(async opts => {
        window.trial = await (await import('/tests/building_renderer.mjs')).setup(opts);
        return window.trial.report;
      }, setup);
      try {
        assert.deepEqual(report.size, [1920, 1080]);
        assert.equal(report.samples, tier === 'ultra' ? 4 : 1);
        for (const name of names) {
          const records = await page.evaluate(view => window.trial.ranges(view), name === 'across' ? across : frames[site][name]);
          const [ring, ...cells] = records;
          assert.equal(cells.reduce((sum, r) => sum + r.features, 0), ring.features);
          assert(cells.length > 0 && ring.main.building + ring.main.ground > 0);
          if (name === 'cut') assert(ring.main.cutaway > 0, 'No cutaway submissions in the passage');
          for (const row of records) {
            const { building, ground, model, foliage } = row.main;
            const count = building + ground + model + foliage;
            assert(row.main.cutaway >= 0 && row.main.cutaway <= count);
            rows.push({ site, grid, name, ...row, count, limit: drawLimit(tier, grid, row) });
          }
        }
      } finally { await page.evaluate(() => window.trial.close()); }
    }
  }
  await writeFile(join(output, tier + '.json'), JSON.stringify({ device, tier, rows }, null, 2));
  for (const grid of [256, 600]) for (const detail of ['near', 'middle', 'far'])
    assert(rows.some(r => r.grid === grid && r.cell && r.detail === detail && r.count > 0),
      'No visible ' + detail + ' owner on grid ' + grid);
  const failures = rows.filter(r => r.count > r.limit);
  assert.deepEqual(failures, [], 'Too many direct draw ranges in ' + JSON.stringify(failures));
  console.error('Verified', rows.length, 'ring and standalone draw counts');
}
