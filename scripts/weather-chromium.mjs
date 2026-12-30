import { fileURLToPath } from 'node:url';
import { withLocalPage } from './browser.mjs';

const args = process.argv.slice(2);
const lifecycle = args.includes('--renderer');
const benchmark = args.includes('--bench');
const flags = ['--bench', '--capture', '--intel', '--renderer'];
if (new Set(args).size !== args.length || args.some(a => !flags.includes(a)) ||
    (lifecycle && (benchmark || args.includes('--capture'))))
  throw new Error('Usage: node scripts/weather-chromium.mjs [--intel] [--renderer | [--capture] [--bench]]');
const intel = benchmark || args.includes('--intel');
const suite = lifecycle ? 'renderer' : args.includes('--capture') ? 'capture' : 'weather_renderer';
const imports = { '@map3d/engine': '/sdk/index.js', '@map3d/kit': '/kit/index.js' };

function resolve(pathname) {
  const fixture = (lifecycle || suite === 'capture') && ['/hello.json', '/frame.json', '/dynamic.json'].includes(pathname);
  if (!fixture && pathname !== '/tests/' + suite + '.mjs' &&
      !/^\/(?:tests\/scenes\/(?:weather|timers|browser)\.js|(?:kit|sdk)\/[\w-]+\.js|sdk\/wasm\/[\w-]+\.(?:js|wasm))$/.test(pathname)) return;
  return fileURLToPath(new URL((fixture ? '../fixtures' : '..') + pathname, import.meta.url));
}

await withLocalPage({ intel, imports, resolve,
  // Headless software composition can return black pixels for WebGPU to Canvas2D copies.
  args: ['--enable-unsafe-webgpu', '--disable-background-networking',
    ...(intel ? ['--enable-gpu', '--use-angle=vulkan', '--enable-features=Vulkan'] : [])],
}, async (page, chromium, errors) => {
  const query = benchmark ? '?--bench' : intel ? '?--intel' : '';
  const report = await page.evaluate(async path => (await import(path)).result, '/tests/' + suite + '.mjs' + query);
  const devices = lifecycle ? report.devices : [report.adapter];
  if (!devices.length) errors.push('No renderer device observed');
  if (intel) for (const info of devices) {
    if (info?.vendor?.toLowerCase() !== 'intel' || info.isFallbackAdapter === true ||
        /swiftshader|llvmpipe|software/i.test([info.architecture, info.description, info.device].join(' ')))
      errors.push('Expected Intel hardware, got ' + JSON.stringify(info));
    if (process.env.EXPECTED_GPU_ARCHITECTURE && info?.architecture !== process.env.EXPECTED_GPU_ARCHITECTURE)
      errors.push('Expected GPU architecture ' + process.env.EXPECTED_GPU_ARCHITECTURE + ', got ' + info?.architecture);
  }
  console.log(JSON.stringify({ suite, chromium, ...report, errors }));
  if (errors.length) throw new Error(errors.join('\n'));
  if (benchmark && report.missingQueries)
    throw new Error('GPU timing unverified. Missing ' + report.missingQueries + ' timestamp pairs, see JSON log');
});
