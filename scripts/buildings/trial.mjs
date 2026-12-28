import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

async function download(page) {
  const wait = page.waitForEvent('download', { timeout: 15000 });
  await page.locator('#save').click();
  const file = await wait;
  const parts = [];
  for await (const chunk of await file.createReadStream()) parts.push(chunk);
  const bytes = Buffer.concat(parts);
  assert.equal(bytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  assert.equal(bytes.readUInt32BE(16), 1920);
  assert.equal(bytes.readUInt32BE(20), 1080);
  assert(bytes.length > 20000, 'Blank export');
  return { name: file.suggestedFilename(), bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
}

async function opened(page) {
  await page.waitForFunction(() => {
    const text = document.querySelector('output').textContent;
    return document.querySelector('#save:enabled') || text && !text.startsWith('Opening');
  }, undefined, { timeout: 30000 });
  assert(await page.locator('#save').isEnabled(), await page.locator('output').textContent());
  return page.locator('canvas').boundingBox();
}

export async function exercise(page, device) {
  const equipment = await page.evaluate(async () => (await import('/tests/building_renderer.mjs')).equipment());
  const { plain, shared, model } = equipment;
  for (const test of [plain, shared]) {
    assert.equal(test.cost.gpuBytes, test.bytes);
    assert.equal(test.cost.logicalCorners, test.corners);
  }
  assert.equal(plain.cost.poses, 0);
  assert.equal(shared.cost.poses, 35);
  assert(shared.bytes + model < plain.bytes * 0.65);
  assert.equal(shared.ranges[0].main.model, 1);
  const draws = r => r.ground + r.building + r.model + r.foliage;
  for (const [i, frame] of shared.ranges.entries()) {
    const before = plain.ranges[i];
    assert.equal(frame.contacts, before.contacts);
    for (const pass of ['main', 'nearShadow', 'farShadow', 'spotShadow', 'weatherShelter', 'groundReflection', 'waterReflection'])
      assert(draws(frame[pass]) <= draws(before[pass]), 'Extra equipment draw in ' + pass);
  }
  const requests = [];
  page.on('request', request => requests.push(new URL(request.url()).pathname));
  await page.goto('http://localhost/');
  await page.evaluate(async () => { await import('/tests/scenes/city.js'); });
  assert(!requests.some(r => r.includes('buildings-pl') || r.includes('/buildings/')), 'Comparison imported regional files');
  await page.evaluate(async () => (await import('/tests/scenes/harbour.js')).harbour());
  const box = await opened(page);
  const original = await download(page);
  const x = box.x + box.width / 2, y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 95, y + 32, { steps: 4 });
  await page.mouse.up();
  await page.mouse.wheel(0, -120);
  const moved = await download(page);
  assert.notEqual(moved.sha256, original.sha256);
  assert(!requests.some(r => /@map3d\/(osm|buildings-pl)\//.test(r)), 'Unexpected regional dependency');
  for (const stop of ['court', 'passage']) {
    await page.locator('#title').click();
    await page.locator('nav [value=' + stop + ']').click();
  }
  await page.goto('http://localhost/examples/buildings/catalogue.html');
  await page.waitForFunction(() => !document.querySelector('#status').textContent.startsWith('Preparing'));
  const cards = page.locator('section button');
  assert.equal(await cards.count(), 28, await page.locator('#status').textContent());
  const images = await page.locator('section canvas').evaluateAll(nodes => nodes.map(canvas => {
    const ctx = canvas.getContext('2d');
    const rgba = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    let min = 255, max = 0, code = 0;
    for (let i = 0; i < rgba.length; i += 4) {
      min = Math.min(min, rgba[i]);
      max = Math.max(max, rgba[i]);
      code = Math.imul(code ^ rgba[i], 16777619);
    }
    if (max - min < 20) throw new Error('Empty catalogue image');
    return code;
  }));
  assert.equal(new Set(images).size, 28);
  await page.locator('button[value="panel.low"]').click();
  const sample = await download(page);
  assert.equal(sample.name, 'panel.low.png');
  await page.keyboard.press('Escape');
  assert(!await page.locator('dialog').isVisible());
  const farm = 'http://localhost/examples/village/index.html?view=farm';
  await page.goto(farm);
  const village = await opened(page);
  await page.mouse.click(village.x + village.width * 0.495, village.y + village.height * 0.52);
  const pick = await page.locator('#building').textContent();
  assert.match(pick, /rural\.house/);
  const still = await download(page);
  const drive = page.locator('#drive');
  await drive.click();
  await page.waitForFunction(() => document.querySelector('#drive').textContent === 'Pause');
  await page.evaluate(() => new Promise(resolve => {
    let i = 12;
    const frame = () => --i ? requestAnimationFrame(frame) : resolve();
    requestAnimationFrame(frame);
  }));
  await drive.click();
  const road = await download(page);
  assert.notEqual(road.sha256, still.sha256);
  for (const stop of ['suburb', 'estate', 'square', 'flight']) {
    await page.locator('#title').click();
    await page.locator('nav [value=' + stop + ']').click();
    await page.waitForSelector('#save:enabled');
  }
  await page.locator('#more').click();
  assert.deepEqual(await page.locator('#samples option').allTextContents(), ['16', '32', '64']);
  assert.equal(await page.locator('#samples').inputValue(), '32');
  assert(await page.locator('#photo').isEnabled());
  await page.locator('#region').selectOption('foothills');
  await page.waitForURL(/region=foothills/);
  await opened(page);
  assert.equal(await page.locator('#region').inputValue(), 'foothills');
  const hills = await download(page);
  await page.goto(farm + '&sync');
  await opened(page);
  const synchronous = await download(page);
  assert.equal(synchronous.sha256, still.sha256, 'Synchronous and worker images differ');
  const street = 'http://localhost/examples/city/index.html?t=2';
  async function streetPicks(url) {
    await page.goto(url);
    await page.waitForSelector('body[data-drawn=yes]', { timeout: 45000 });
    const selection = page.locator('#building');
    const picks = [];
    for (const [x, y, key] of [[450, 500, 'w242640902'], [1200, 380, 'w534617019']]) {
      await page.mouse.click(x, y);
      const text = await selection.textContent();
      assert(text.startsWith(key + ' · '), text);
      picks.push(text);
    }
    await page.mouse.click(619, 670);
    assert.equal(await selection.textContent(), '');
    return picks;
  }
  const picks = await streetPicks(street + '&buildings=urban');
  const offset = requests.length;
  assert.deepEqual(await streetPicks(street + '&samples=1&shadow=1536&sync'), picks);
  assert(requests.slice(offset).some(r => r.includes('buildings-pl')), 'Missing default regional pack');
  assert(!requests.slice(offset).some(r => r.endsWith('/buildings/worker.js')), 'Synchronous view opened a worker');
  return { device, equipment, original, moved, families: images.length, sample, pick, still, road, hills, synchronous, picks };
}
