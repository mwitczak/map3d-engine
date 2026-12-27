// Serve a local public-package trial entirely through Playwright. No web
// server, external requests or vendor-specific flags for the default run.
import { readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../..', import.meta.url));
const types = { '.json': 'application/json', '.wasm': 'application/wasm', '.js': 'text/javascript',
  '.mjs': 'text/javascript', '.html': 'text/html', '.css': 'text/css' };
const modules = ['engine', 'city', 'kit', 'osm', 'buildings-pl'];
const imports = Object.fromEntries(modules.map(id => ['@map3d/' + id, '/examples/node_modules/@map3d/' + id + '/index.js']));

function resolve(path, { packages, source = root }) {
  if (path === '/examples/harbour.json') return join(root, 'fixtures/harbour.json');
  const match = /^\/examples\/node_modules\/@map3d\/([\w-]+)\/((?:wasm\/)?[\w-]+\.(?:js|wasm|json))$/.exec(path);
  if (match && modules.includes(match[1])) {
    const [, name, file] = match;
    return packages ? join(packages, name, file) : join(source, name === 'engine' ? 'sdk' : name, file);
  }
  if (/^\/(?:examples\/(?:buildings|poznan|village|viewer)\/[\w-]+\.(?:js|css|html|json)|tests\/building_(?:renderer|record)\.mjs|fixtures\/harbour\.json)$/.test(path))
    return join(root, path);
}

export async function inBrowser(run, { intel = false, ...paths } = {}) {
  const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? 'playwright');
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM,
    ...(intel && { ignoreDefaultArgs: ['--enable-unsafe-swiftshader'] }),
    args: ['--enable-gpu', '--disable-background-networking', '--enable-precise-memory-info', ...(intel
      ? ['--use-angle=vulkan', '--enable-features=Vulkan,ForceEagerMeasureMemory', '--ignore-gpu-blocklist']
      : ['--enable-unsafe-webgpu'])],
  });
  const errors = [];
  try {
    const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, serviceWorkers: 'block' });
    page.on('console', message => {
      if (message.type() === 'error') errors.push(message.text());
      console.error(message.text());
    });
    page.on('pageerror', error => errors.push(String(error)));
    await page.context().route('**/*', async route => {
      const { origin, pathname } = new URL(route.request().url());
      if (origin !== 'http://localhost') return route.abort();
      if (pathname === '/') return route.fulfill({ contentType: 'text/html',
        headers: { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp' },
        body: '<!doctype html><meta charset="utf-8"><link rel="icon" href="data:,">' +
          '<script type="importmap">' + JSON.stringify({ imports }) + '</script><body style="margin:0">' });
      const file = resolve(pathname, paths);
      const data = file && await readFile(file).catch(error => { errors.push(error.message); });
      if (!data) return route.fulfill({ status: 404 });
      return route.fulfill({ body: data, contentType: types[extname(file)],
        headers: { 'Cross-Origin-Embedder-Policy': 'require-corp', 'Cross-Origin-Resource-Policy': 'same-origin' } });
    });
    await page.goto('http://localhost/');
    const adapter = await page.evaluate(async () => {
      // A newly started Linux GPU process may still be opening its device.
      const adapter = await navigator.gpu?.requestAdapter() ??
        await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' });
      if (!adapter) throw new Error('No WebGPU adapter');
      const { vendor, architecture, description, isFallbackAdapter } = adapter.info;
      return { vendor, architecture, description, isFallbackAdapter };
    });
    if (intel && (adapter.vendor !== 'intel' || adapter.isFallbackAdapter)) throw new Error('Expected Intel hardware');
    const result = await run(page, { chromium: browser.version(), adapter });
    if (errors.length) throw new Error(errors.join('\n'));
    return result;
  } finally { await browser.close(); }
}
