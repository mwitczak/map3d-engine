import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { difference } from './comparison.mjs';

const decode = png => Buffer.from(png.split(',')[1], 'base64');

// Four silhouettes in identical light, photographed at fixed perpendicular
// setbacks. Leave the key in the JSON so the reader can identify them blind.
async function distances() {
  const { studio } = await import('/examples/buildings/studio.js');
  const board = new OffscreenCanvas(1920, 1080), ctx = board.getContext('2d');
  ctx.fillStyle = '#28302e';
  ctx.fillRect(0, 0, board.width, board.height);
  ctx.fillStyle = '#fffdf5';
  ctx.font = '500 18px sans-serif';
  ctx.textAlign = 'center';
  const canvas = Object.assign(document.createElement('canvas'), { width: 632, height: 252 });
  const scene = await studio(canvas);
  const views = [];
  try {
    for (const [col, setback] of [10, 30, 80].entries()) {
      ctx.fillText(setback + ' m', 320 + col * 640, 32);
      for (const [row, index] of [3, 7, 0, 21].entries()) {
        const { outer, height, wallHeight } = scene.buildings[index];
        const [x0, y] = outer[0], x = (x0 + outer[1][0]) / 2;
        const h = Math.min(0.45 * (height ?? wallHeight), 3.4 + setback * 0.06);
        const camera = { eye: [x + setback * 0.18, y - setback, h + setback * 0.18], target: [x, y, h] };
        scene.draw(camera);
        ctx.drawImage(canvas, 4 + col * 640, 51 + row * 257);
        views.push({ row, col, setback, camera, family: scene.plans[index].archetype });
      }
    }
    const blob = await board.convertToBlob();
    return { views, board: new Uint8Array(await blob.arrayBuffer()).toBase64() };
  } finally { scene.dispose(); }
}

// A different near plane changes depth quantization without translating the
// camera. Large clusters of changed pixels indicate nearly coincident layers.
export async function inspect(page, device, dir) {
  const { board, views } = await page.evaluate(distances);
  await writeFile(join(dir, 'distances.png'), Buffer.from(board, 'base64'));
  const config = { site: 'valley', preset: 'lowlands', tier: 'medium', samples: 4, profile: 'high', focus: [32, -25] };
  const report = await page.evaluate(async opts => {
    window.trial = await (await import('/tests/building_renderer.mjs')).setup(opts);
    return window.trial.report;
  }, config);
  const rect = [1240, 94, 40, 266], results = [];
  try {
    for (const offset of [-0.2, 0, 0.2]) {
      const camera = { eye: [644 + offset, -35, 19.5], target: [609, 20, 9.3], fovY: 0.64 };
      const picture = async near => {
        const view = { time: 3.1, choice: { hour: 9.3, season: 'summer' }, camera, cameraOptions: { near } };
        const frame = await page.evaluate(v => window.trial.picture(v), view);
        assert.equal(frame.camera.near, near);
        assert.deepEqual(frame.camera.eye, camera.eye);
        return decode(frame.png);
      };
      const first = await picture(0.27), second = await picture(1.08);
      results.push({ camera, stairs: await difference(page, first, second, rect),
        full: await difference(page, first, second) });
    }
  } finally { await page.evaluate(() => window.trial.close()); }
  const result = { device, views, config, samples: report.samples, rect, results };
  await writeFile(join(dir, 'inspection.json'), JSON.stringify(result, null, 2));
  assert.equal(views.length, 12);
  assert.equal(report.samples, 4);
  for (const { stairs } of results)
    assert(stairs.large < 0.002 * rect[2] * rect[3], 'Unstable stairs under depth quantization');
}
