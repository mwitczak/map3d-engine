import { withLocalPage } from '../browser.mjs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../..', import.meta.url));
const modules = ['engine', 'city', 'kit', 'osm', 'buildings-pl', 'roads-pl'];
const imports = Object.fromEntries(modules.map(id => ['@map3d/' + id, '/examples/node_modules/@map3d/' + id + '/index.js']));

function resolve(path, { packages, source = root }) {
  if (/^\/tests\/scenes\/(harbour|city)\.js$/.test(path)) return join(root, path);
  const match = /^\/examples\/node_modules\/@map3d\/([\w-]+)\/((?:wasm\/)?[\w-]+\.(?:js|wasm|json))$/.exec(path);
  if (match && modules.includes(match[1])) {
    const [, name, file] = match;
    return packages ? join(packages, name, file) : join(source, name === 'engine' ? 'sdk' : name, file);
  }
  if (/^\/(?:examples\/(?:buildings|city|village|viewer)\/[\w-]+\.(?:js|css|html|json)|tests\/building_(?:renderer|record)\.mjs|fixtures\/harbour\.json)$/.test(path))
    return join(root, path);
}

export async function inBrowser(run, { intel = false, ...paths } = {}) {
  return withLocalPage({ intel, imports, isolated: true, resolve: path => resolve(path, paths),
    args: ['--enable-gpu', '--disable-background-networking', '--enable-precise-memory-info', ...(intel
      ? ['--use-angle=vulkan', '--enable-features=Vulkan,ForceEagerMeasureMemory', '--ignore-gpu-blocklist']
      : ['--enable-unsafe-webgpu'])],
  }, async (page, chromium, errors) => {
    const adapter = await page.evaluate(async () => {
      // A newly started Linux GPU process may still be opening its device.
      const adapter = await navigator.gpu?.requestAdapter() ??
        await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' });
      if (!adapter) throw new Error('No WebGPU adapter');
      const { vendor, architecture, description, isFallbackAdapter } = adapter.info;
      return { vendor, architecture, description, isFallbackAdapter };
    });
    if (intel && (adapter.vendor !== 'intel' || adapter.isFallbackAdapter)) throw new Error('Expected Intel hardware');
    const result = await run(page, { chromium, adapter });
    if (errors.length) throw new Error(errors.join('\n'));
    return result;
  });
}

export async function withTrial(page, config, run) {
  const report = await page.evaluate(async opts => {
    window.trial = await (await import('/tests/building_renderer.mjs')).setup(opts);
    return window.trial.report;
  }, config);
  try { await run(report); }
  finally { await page.evaluate(() => window.trial.close()); }
  return report;
}
