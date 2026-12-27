import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createHash } from 'node:crypto';

const bytes = url => Buffer.from(url.slice(url.indexOf(',') + 1), 'base64');
const digest = data => createHash('sha256').update(data).digest('hex');
const plain = value => JSON.parse(JSON.stringify(value));

export function verifyReference(file, image, controls, key, view, current) {
  const previous = file.data[key];
  assert(previous, 'Reference has no matching view');
  assert.equal(previous.pngSha256, digest(image), 'Reference image has changed');
  assert.deepEqual(previous.view, plain(view), 'Reference requested a different view');
  assert.deepEqual(previous.controls, plain(controls), 'Different render settings or adapter');
  assert.deepEqual(previous.camera, plain(current.camera), 'Different evaluated camera');
  assert.equal(previous.warm, current.warm, 'Different warm-up count');
  assert.match(current.frameSha256, /^[0-9a-f]{64}$/);
  assert.equal(previous.frameSha256, current.frameSha256, 'Different scene time, traffic, weather or camera');
}

// Decode the actual PNG bytes without resampling. Leave the captures intact.
export async function difference(page, a, b, rect = [0, 0, 1920, 1080]) {
  return page.evaluate(async ([a, b, rect]) => {
    async function pixels(value) {
      const file = new Blob([Uint8Array.fromBase64(value)], { type: 'image/png' });
      const image = await createImageBitmap(file);
      if (image.width !== 1920 || image.height !== 1080) throw new Error('Bad drawing buffer size');
      const ctx = new OffscreenCanvas(image.width, image.height).getContext('2d');
      ctx.drawImage(image, 0, 0);
      image.close();
      return ctx.getImageData(...rect).data;
    }
    const p = await pixels(a), q = await pixels(b);
    let pixelsChanged = 0, large = 0, sum = 0, square = 0, darkest = 255, lightest = 0;
    for (let i = 0; i < p.length; i += 4) {
      let m = 0;
      for (let k = i; k < i + 3; ++k) {
        const d = Math.abs(p[k] - q[k]);
        sum += d;
        square += d * d;
        m = Math.max(m, d);
        darkest = Math.min(darkest, q[k]);
        lightest = Math.max(lightest, q[k]);
      }
      if (m) pixelsChanged++;
      if (m >= 8) large++;
    }
    if (lightest - darkest < 16) throw new Error('Blank or uniform readback');
    return { pixelsChanged, large, meanAbsolute: sum * 4 / (p.length * 3), rms: Math.sqrt(square * 4 / (p.length * 3)) };
  }, [a.toString('base64'), b.toString('base64'), rect]);
}

export async function collect(page, dir, site, mode, views, reference, report, device) {
  const { tier, profile, seed, size, samples } = report;
  const controls = { tier, profile, seed, size, samples, device };
  const baseline = reference && JSON.parse(await readFile(join(dir, site + '-' + reference + '.json'), 'utf8'));
  const name = key => join(dir, site + '-' + mode + '-' + key + '.png');
  const capture = async (view, shift = 0) => {
    const { png, ...metadata } = await page.evaluate(([v, x]) => window.trial.picture(v, x), [view, shift]);
    return { png: bytes(png), metadata };
  };
  const result = {};
  for (const [key, view] of Object.entries(views)) {
    const { png, metadata } = await capture(view);
    if (!reference && !Object.keys(result).length) {
      const copy = await capture(view);
      assert.equal(copy.metadata.frameSha256, metadata.frameSha256);
      const same = await difference(page, png, copy.png);
      assert.equal(same.pixelsChanged, 0, 'Identical controls differ');
      const moved = await capture(view, 0.1);
      assert(Math.abs(moved.metadata.camera.eye[0] - metadata.camera.eye[0] - 0.1) < 1e-6);
      const sensitivity = await difference(page, png, moved.png);
      assert(sensitivity.large > 0, 'Failed to detect a 10 cm camera displacement');
      metadata.calibration = { same, sensitivity };
      await writeFile(name(key + '-offset'), moved.png);
    }
    if (reference) {
      const original = join(dir, site + '-' + reference + '-' + key + '.png');
      const image = await readFile(original);
      verifyReference(baseline, image, controls, key, view, metadata);
      metadata.difference = await difference(page, image, png);
      if (mode === 'legacy' && reference === 'previous')
        assert.equal(metadata.difference.pixelsChanged, 0, 'Software change altered the legacy image');
      metadata.reference = reference;
    }
    await writeFile(name(key), png);
    result[key] = { view, controls, pngSha256: digest(png), ...metadata };
    console.error(site, mode, key, metadata.difference?.large ?? '', metadata.resident?.corners ?? '');
  }
  return result;
}
