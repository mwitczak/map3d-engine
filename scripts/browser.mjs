import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';

const types = { '.json': 'application/json', '.wasm': 'application/wasm', '.js': 'text/javascript',
  '.mjs': 'text/javascript', '.html': 'text/html', '.css': 'text/css' };

export async function withLocalPage({ intel, args, imports, resolve, isolated }, run) {
  const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? 'playwright');
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM, args,
    ...(intel && { ignoreDefaultArgs: ['--enable-unsafe-swiftshader'] }) });
  const errors = [];
  try {
    const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, ...(isolated && { serviceWorkers: 'block' }) });
    page.on('console', message => {
      if (message.type() === 'error') errors.push(message.text());
      console.error(message.text());
    });
    page.on('pageerror', error => errors.push(isolated ? String(error) : error.message));
    await (isolated ? page.context() : page).route('**/*', async route => {
      const { origin, pathname } = new URL(route.request().url());
      if (origin !== 'http://localhost') return route.abort();
      if (pathname === '/') return route.fulfill({ contentType: 'text/html',
        headers: isolated && { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp' },
        body: '<!doctype html><meta charset="utf-8"><link rel="icon" href="data:,">' +
          (isolated ? '' : '<style>body{margin:0}</style>') +
          '<script type="importmap">' + JSON.stringify({ imports }) + '</script>' + (isolated ? '<body style="margin:0">' : '<body>') });
      const file = resolve(pathname);
      const data = file && await readFile(file).catch(error => { errors.push(error.message); });
      if (!data) return route.fulfill({ status: 404 });
      return route.fulfill({ body: data, contentType: types[extname(pathname)],
        headers: isolated && { 'Cross-Origin-Embedder-Policy': 'require-corp', 'Cross-Origin-Resource-Policy': 'same-origin' } });
    });
    await page.goto('http://localhost/');
    return await run(page, browser.version(), errors);
  } finally { await browser.close(); }
}
