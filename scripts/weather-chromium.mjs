// Run weather by default, Photo Mode with --capture or the existing lifecycle
// suite with --renderer. --intel requires hardware even during smoke tests.
// stdout contains JSON (including all frame records), diagnostics go to stderr.
import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';

const args = process.argv.slice(2);
const lifecycle = args.includes('--renderer');
if (new Set(args).size !== args.length || args.some(a => !['--bench', '--capture', '--intel', '--renderer'].includes(a)) ||
    (lifecycle && (args.includes('--bench') || args.includes('--capture'))))
  throw new Error('Usage: node scripts/weather-chromium.mjs [--intel] [--renderer | [--capture] [--bench]]');
const benchmark = args.includes('--bench');
const intel = benchmark || args.includes('--intel');
const suite = lifecycle ? 'renderer' : args.includes('--capture') ? 'capture' : 'weather_renderer';
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? 'playwright');
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM,
  ...(intel && { ignoreDefaultArgs: ['--enable-unsafe-swiftshader'] }),
  // Keep the Vulkan compositor for WebGPU -> Canvas2D copies. Headless
  // software composition can return a black readback on an Intel device.
  args: ['--enable-unsafe-webgpu', '--disable-background-networking',
    ...(intel ? ['--enable-gpu', '--use-angle=vulkan', '--enable-features=Vulkan'] : [])],
});
try {
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
  const errors = [];
  page.on('console', message => {
    console.error(message.text());
    if (message.type() === 'error') errors.push(message.text());
  });
  page.on('pageerror', error => errors.push(error.message));
  // Local routes only. Keep the SDK and its relative WASM imports together.
  await page.route('**/*', async route => {
    const { origin, pathname } = new URL(route.request().url());
    if (origin !== 'http://localhost') return route.abort();
    if (pathname === '/') return route.fulfill({ contentType: 'text/html',
      body: '<!doctype html><meta charset="utf-8"><link rel="icon" href="data:,"><style>body{margin:0}</style>' +
        '<script type="importmap">{"imports":{"@map3d/engine":"/sdk/index.js"}}</script><body>' });
    const fixture = (lifecycle || suite === 'capture') && ['/hello.json', '/frame.json', '/dynamic.json'].includes(pathname);
    if (!fixture && !/^\/(?:tests\/(?:weather_renderer|capture|renderer)\.mjs|examples\/weather\/site\.js|(?:kit|sdk)\/[\w-]+\.js|sdk\/wasm\/[\w-]+\.(?:js|wasm))$/.test(pathname))
      return route.fulfill({ status: 404 });
    const data = await readFile(new URL((fixture ? '../fixtures' : '..') + pathname, import.meta.url)).catch(error => {
      errors.push(error.message);
    });
    if (!data) return route.fulfill({ status: 404 });
    const contentType = fixture ? 'application/json' : extname(pathname) === '.wasm' ? 'application/wasm' : 'text/javascript';
    return route.fulfill({ contentType, body: data });
  });
  await page.goto('http://localhost/');
  const report = await page.evaluate(async path => (await import(path)).result,
    '/tests/' + suite + '.mjs' + (benchmark ? '?--bench' : intel ? '?--intel' : ''));
  const devices = lifecycle ? report.devices : [report.adapter];
  if (!devices.length) errors.push('No renderer device observed');
  if (intel) for (const info of devices) {
    if (info?.vendor?.toLowerCase() !== 'intel' || info.isFallbackAdapter === true ||
        /swiftshader|llvmpipe|software/i.test([info.architecture, info.description, info.device].join(' ')))
      errors.push('Expected Intel hardware, got ' + JSON.stringify(info));
    if (process.env.EXPECTED_GPU_ARCHITECTURE && info?.architecture !== process.env.EXPECTED_GPU_ARCHITECTURE)
      errors.push('Expected GPU architecture ' + process.env.EXPECTED_GPU_ARCHITECTURE + ', got ' + info?.architecture);
  }
  console.log(JSON.stringify({ suite, chromium: browser.version(), ...report, errors }));
  if (errors.length) throw new Error(errors.join('\n'));
  if (benchmark && report.missingQueries)
    throw new Error('GPU timing unverified. Missing ' + report.missingQueries + ' timestamp pairs, see JSON log');
} finally {
  await browser.close();
}
