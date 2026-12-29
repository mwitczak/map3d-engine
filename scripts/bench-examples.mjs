import { createServer } from 'node:http';
import { spawn, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { homedir, tmpdir, cpus, totalmem, platform, arch } from 'node:os';
import { dirname, extname, join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { stripTypeScriptTypes } from 'node:module';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PACKAGES = ['kit', 'city', 'osm', 'buildings-pl', 'roads-pl'];
const EXAMPLES = [
  'viewer', 'city', 'island', 'lake-island', 'village', 'sea',
  'vehicle-interior', 'buildings', 'mountains', 'osm-live', 'web',
];
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.jpg': 'image/jpeg',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
};

const { values: args } = parseArgs({
  options: {
    cpu: { type: 'boolean', default: false },
    gpu: { type: 'boolean', default: false },
    demo: { type: 'string' },
    frames: { type: 'string', default: '60' },
    warmup: { type: 'string', default: '15' },
    timeout: { type: 'string', default: '90' },
    chrome: { type: 'string' },
    out: { type: 'string' },
    compare: { type: 'string' },
  },
});

const runCpu = args.cpu || !args.gpu;
const runGpu = args.gpu || !args.cpu;
const measuredFrames = Number(args.frames);
const warmupFrames = Number(args.warmup);
const timeoutSec = Number(args.timeout);
const demoFilter = args.demo ? new Set(args.demo.split(',').map(s => s.trim()).filter(Boolean)) : null;

if (!Number.isInteger(measuredFrames) || measuredFrames < 1) throw new RangeError('Expected positive integer --frames');
if (!Number.isInteger(warmupFrames) || warmupFrames < 0) throw new RangeError('Expected non-negative integer --warmup');
if (!Number.isFinite(timeoutSec) || timeoutSec <= 0) throw new RangeError('Expected positive --timeout');

const selected = name => !demoFilter || demoFilter.has(name);

function dist(values) {
  const s = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!s.length) return null;
  const sum = s.reduce((a, b) => a + b, 0);
  const at = p => Number(s[Math.ceil(s.length * p) - 1].toFixed(3));
  return { n: s.length, mean: Number((sum / s.length).toFixed(3)), p50: at(0.5), p95: at(0.95), max: Number(s.at(-1).toFixed(3)) };
}

function tileStats(tiles) {
  let meshes = 0, verts = 0, indices = 0, instances = 0, lamps = 0;
  for (const t of tiles) {
    meshes += t.meshes?.length ?? 0;
    for (const m of t.meshes ?? []) {
      verts += m.vertices?.length ?? 0;
      indices += m.indices?.length ?? 0;
    }
    instances += t.instances?.length ?? 0;
    lamps += t.lamps?.length ?? 0;
  }
  return { tiles: tiles.length, meshes, verts, tris: Math.round(indices / 3), instances, lamps };
}

function benchFrames(fn, count = 120) {
  const times = [];
  for (let i = 0; i < count; i++) {
    const t0 = performance.now();
    fn(i);
    times.push(performance.now() - t0);
  }
  return {
    firstFrameAtMs: Number(times[0].toFixed(3)),
    steady: dist(times.slice(1)),
  };
}

function benchPack(packTile, tiles) {
  let totalBytes = 0;
  const t0 = performance.now();
  for (const t of tiles) totalBytes += packTile(t).byteLength;
  return {
    packMs: Number((performance.now() - t0).toFixed(1)),
    packedMiB: Number((totalBytes / 1048576).toFixed(2)),
  };
}

async function runCpuSuite() {
  const { localImports } = await import('./local-imports.mjs');
  localImports('engine', 'kit', 'city', 'osm', 'buildings-pl', 'roads-pl');
  const { initialize, packTile } = await import('../sdk/index.js');
  const wasmPath = join(ROOT, 'sdk', 'wasm', 'map3d_engine_bg.wasm');
  await initialize(readFileSync(wasmPath));

  const results = {};

  if (selected('city')) {
    const t0 = performance.now();
    const data = JSON.parse(readFileSync(join(ROOT, 'examples/city/city.json'), 'utf8'));
    const tParse = performance.now();
    const { createCity } = await import('../examples/city/city.js');
    const { district } = await import('../examples/city/architecture.js');
    const { prepare } = await import('../examples/buildings/prepare.js');
    const { pack } = await import('../examples/city/pack.js');
    const { frameAt } = await import('../examples/city/film.js');
    const tBuild0 = performance.now();
    const city = createCity(data);
    const tBuild1 = performance.now();
    const site = await district(data, city.ground);
    const tDistrict = performance.now();
    const arch = await prepare(site, pack, { preset: 'urban', ground: city.ground });
    const tPrepare = performance.now();
    const frames = benchFrames(i => frameAt(city, i * 0.6, 16 / 9));
    results.city = {
      parseJsonMs: Number((tParse - t0).toFixed(1)),
      buildMs: Number((tBuild1 - tBuild0).toFixed(1)),
      districtMs: Number((tDistrict - tBuild1).toFixed(1)),
      prepareBuildingsMs: Number((tPrepare - tDistrict).toFixed(1)),
      buildingPlans: arch.plans.length,
      ...frames,
      ...benchPack(packTile, city.tiles),
      ...tileStats(city.tiles),
    };
  }

  if (selected('island')) {
    const { createIsland } = await import('../examples/island/island.js');
    const { frameAt } = await import('../examples/island/cycle.js');
    const t0 = performance.now();
    const island = createIsland(7);
    const buildMs = performance.now() - t0;
    const frames = benchFrames(i => frameAt(island, i * 0.5, 16 / 9, { turn: 0, pitch: 0, zoom: 1 }));
    results.island = {
      buildMs: Number(buildMs.toFixed(1)),
      ...frames,
      ...benchPack(packTile, island.tiles),
      ...tileStats(island.tiles),
    };
  }

  if (selected('lake-island')) {
    const t0 = performance.now();
    const data = JSON.parse(readFileSync(join(ROOT, 'examples/lake-island/lake-island.json'), 'utf8'));
    const tParse = performance.now();
    const { createLandscape } = await import('../examples/lake-island/landscape.js');
    const { frameAt } = await import('../examples/lake-island/film.js');
    const tBuild0 = performance.now();
    const land = createLandscape(data);
    const tBuild1 = performance.now();
    const frames = benchFrames(i => frameAt(land, i * 0.5, 16 / 9));
    results['lake-island'] = {
      parseJsonMs: Number((tParse - t0).toFixed(1)),
      buildMs: Number((tBuild1 - tBuild0).toFixed(1)),
      ...frames,
      ...benchPack(packTile, land.tiles),
      ...tileStats(land.tiles),
    };
  }

  if (selected('village')) {
    const { createLand } = await import('../examples/village/land.js');
    const { frameAt } = await import('../examples/village/film.js');
    const t0 = performance.now();
    const land = createLand('summer');
    const buildMs = performance.now() - t0;
    const world = { season: 'summer', show() {} };
    const frames = benchFrames(i => frameAt(world, i * 0.5, 16 / 9));
    results.village = {
      buildMs: Number(buildMs.toFixed(1)),
      ...frames,
      ...benchPack(packTile, land.tiles),
      ...tileStats(land.tiles),
    };
  }

  if (selected('village-drive')) {
    const { place } = await import('../examples/village/valley.js');
    const t0 = performance.now();
    const app = place('lowlands');
    const buildMs = performance.now() - t0;
    const frames = benchFrames(i => app.frame({
      camera: { eye: [0, -10, 5], target: [25, 0, 2] },
      time: i * 0.05,
      choice: { season: 'summer', hour: 9.1, weather: 'clear' },
      aspect: 16 / 9,
    }));
    results['village-drive'] = {
      buildMs: Number(buildMs.toFixed(1)),
      ...frames,
      ...benchPack(packTile, app.tiles),
      ...tileStats(app.tiles),
    };
  }

  if (selected('sea')) {
    const { coastScene, frameAt } = await import('../examples/sea/scene.js');
    const { moorings } = await import('../examples/sea/local-harbour.js');
    const t0 = performance.now();
    const sc = coastScene();
    const buildMs = performance.now() - t0;
    const t1 = performance.now();
    const sh = moorings(sc.tiles);
    const mooringsMs = performance.now() - t1;
    const baseState = { view: 'beach', height: 58, heading: 285, tilt: 24, fov: 53, hour: 12, bft: 5, quality: 'balanced', time: 11.2, sky: 'auto' };
    const frames = benchFrames(i => frameAt({ ...baseState, time: 11.2 + i * 0.033 }, 16 / 9));
    results.sea = {
      buildMs: Number(buildMs.toFixed(1)),
      mooringsMs: Number(mooringsMs.toFixed(1)),
      mooringCount: sh.length,
      ...frames,
      ...benchPack(packTile, sc.tiles),
      ...tileStats(sc.tiles),
    };
  }

  if (selected('vehicle-interior')) {
    const { scene, frameAt } = await import('../examples/vehicle-interior/scene.js');
    const t0 = performance.now();
    const sc = scene('ride');
    const buildMs = performance.now() - t0;
    const frames = benchFrames(i => frameAt(i * 0.1, 'ride'));
    results['vehicle-interior'] = {
      buildMs: Number(buildMs.toFixed(1)),
      ...frames,
      ...benchPack(packTile, sc.tiles),
      ...tileStats(sc.tiles),
    };
  }

  return results;
}

function findChrome() {
  if (args.chrome) return args.chrome;
  if (process.env.CHROMIUM && existsSync(process.env.CHROMIUM)) return process.env.CHROMIUM;
  const cacheDir = join(homedir(), 'Library', 'Caches', 'ms-playwright');
  if (existsSync(cacheDir)) {
    const revs = readdirSync(cacheDir)
      .filter(name => /^chromium-\d+$/.test(name))
      .sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1]));
    for (const rev of revs) {
      const candidate = join(cacheDir, rev, 'chrome-mac-arm64', 'Google Chrome for Testing.app', 'Contents', 'MacOS', 'Google Chrome for Testing');
      if (existsSync(candidate)) return candidate;
    }
  }
  const macChrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  if (existsSync(macChrome)) return macChrome;
  for (const bin of ['google-chrome', 'chromium']) {
    try {
      const out = execFileSync('which', [bin], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
      if (out) return out;
    } catch { /* ignore */ }
  }
  throw new Error('Could not find Chrome/Chromium binary. Pass --chrome <path> or set CHROMIUM.');
}

function resolveRoute(pathname) {
  if (pathname === '/web/hello.json') return join(ROOT, 'fixtures/hello.json');
  if (pathname === '/web/frame.json') return join(ROOT, 'fixtures/frame.json');
  if (pathname === '/web/first.js') return { tsFile: join(ROOT, 'examples/web/first.ts') };

  if (pathname.startsWith('/node_modules/@map3d/engine/')) return join(ROOT, 'sdk', pathname.slice('/node_modules/@map3d/engine/'.length));
  if (pathname.startsWith('/sdk/')) return join(ROOT, 'sdk', pathname.slice('/sdk/'.length));

  for (const pkg of PACKAGES) {
    const nm = `/node_modules/@map3d/${pkg}/`;
    if (pathname.startsWith(nm)) return join(ROOT, pkg, pathname.slice(nm.length));
  }
  for (const pkg of ['kit', 'osm']) {
    const direct = `/${pkg}/`;
    if (pathname.startsWith(direct)) return join(ROOT, pkg, pathname.slice(direct.length));
  }

  for (const ex of EXAMPLES) {
    const prefix = `/${ex}/`;
    if (pathname.startsWith(prefix)) return join(ROOT, 'examples', ex, pathname.slice(prefix.length));
  }
  return null;
}

function instrumentSdk(source) {
  let out = source.replace(
    'const warn = frameWarnings(onWarning), facts = sceneFacts();',
    'timings = true; const warn = frameWarnings(onWarning), facts = sceneFacts();',
  );
  if (out === source) throw new Error('Failed to inject timings=true into sdk/index.js');
  const prev = out;
  out = out.replace(
    'verifiedExchanges.set(api, api.replaceTiles);\n  return api;',
    'verifiedExchanges.set(api, api.replaceTiles);\n  (globalThis.__bench ??= []).push({ api, canvas, createdAt: performance.now(), opts: { samples, shadowSize, nearShadowSize, indirectLight, closeView, uploadBudgetMs, vertexLimit } });\n  return api;',
  );
  if (out === prev) throw new Error('Failed to inject __bench hook into sdk/index.js');
  return out;
}

function startStaticServer() {
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://127.0.0.1');
      let pathname = url.pathname;
      if (pathname.endsWith('/')) pathname += 'index.html';
      const target = resolveRoute(pathname);
      if (!target) {
        if (pathname !== '/favicon.ico') console.error(`[http] 404 ${pathname}`);
        res.writeHead(404);
        res.end();
        return;
      }

      if (typeof target === 'object' && target.tsFile) {
        const ts = await readFile(target.tsFile, 'utf8');
        const js = stripTypeScriptTypes(ts, { mode: 'strip', sourceUrl: target.tsFile });
        res.writeHead(200, { 'Content-Type': MIME['.js'], 'Cache-Control': 'no-store' });
        res.end(js);
        return;
      }

      const resolved = resolve(target);
      if (!resolved.startsWith(ROOT)) { res.writeHead(403); res.end(); return; }
      let data = await readFile(resolved);
      if (pathname === '/node_modules/@map3d/engine/index.js' || pathname === '/sdk/index.js') {
        data = Buffer.from(instrumentSdk(data.toString('utf8')), 'utf8');
      }
      res.writeHead(200, {
        'Content-Type': MIME[extname(resolved)] ?? 'application/octet-stream',
        'Cache-Control': 'no-store',
      });
      res.end(data);
    } catch {
      if (req.url && !req.url.endsWith('/favicon.ico')) console.error(`[http] 404 ${req.url}`);
      res.writeHead(404);
      res.end();
    }
  });
  return new Promise((res, rej) => {
    server.on('error', rej);
    server.listen(0, '127.0.0.1', () => res({ server, port: server.address().port }));
  });
}

async function launchChrome(chromePath, userDataDir) {
  const proc = spawn(chromePath, [
    '--headless=new',
    '--remote-debugging-port=0',
    '--enable-unsafe-webgpu',
    '--enable-gpu',
    '--no-first-run',
    '--disable-crash-reporter',
    '--window-size=1280,720',
    `--user-data-dir=${userDataDir}`,
    'about:blank',
  ], { stdio: ['ignore', 'pipe', 'pipe'] });

  let err = '';
  const wsUrl = await new Promise((res, rej) => {
    const timer = setTimeout(() => rej(new Error(`Chrome DevTools timeout: ${err.slice(0, 500)}`)), 15000);
    proc.once('exit', code => { clearTimeout(timer); rej(new Error(`Chrome exited early (${code}): ${err.slice(0, 500)}`)); });
    proc.stderr.on('data', chunk => {
      err += chunk;
      const m = err.match(/DevTools listening on (ws:\/\/\S+)/);
      if (m) { clearTimeout(timer); res(m[1]); }
    });
  });

  const ws = new WebSocket(wsUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let nextId = 0;
  const send = (method, params = {}, sessionId, timeoutMs = 30000) => new Promise((res, rej) => {
    const id = ++nextId;
    const timer = setTimeout(() => {
      ws.removeEventListener('message', onMessage);
      rej(new Error(`CDP timeout waiting for ${method}`));
    }, timeoutMs);
    const onMessage = event => {
      const msg = JSON.parse(event.data);
      if (msg.id !== id) return;
      clearTimeout(timer);
      ws.removeEventListener('message', onMessage);
      if (msg.error) rej(new Error(JSON.stringify(msg.error)));
      else res(msg.result);
    };
    ws.addEventListener('message', onMessage);
    ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
  });

  return { proc, ws, send };
}

const GPU_DEMOS = [
  { name: 'web', path: '/web/', mode: 'single', needDrawn: false },
  { name: 'vehicle-interior', path: '/vehicle-interior/', mode: 'animated', needDrawn: false },
  { name: 'island', path: '/island/', mode: 'animated', needDrawn: true },
  { name: 'city', path: '/city/', mode: 'animated', needDrawn: true },
  { name: 'city-night', path: '/city/?scene=5', mode: 'animated', needDrawn: true },
  { name: 'lake-island', path: '/lake-island/', mode: 'animated', needDrawn: true },
  { name: 'sea-balanced', path: '/sea/?play=1', mode: 'animated', needDrawn: true },
  { name: 'sea-ultra', path: '/sea/?quality=ultra&play=1', mode: 'animated', needDrawn: true },
  { name: 'village', path: '/village/', mode: 'animated', needDrawn: true },
  { name: 'village-drive', path: '/village/?view=farm', mode: 'single', needDrawn: true },
  { name: 'buildings-catalogue', path: '/buildings/catalogue.html', mode: 'catalogue', needDrawn: false },
];

async function runGpuSuite() {
  const skipped = {};
  if (selected('mountains') && !existsSync(join(ROOT, 'examples/mountains/data/index.json'))) {
    skipped.mountains = 'missing examples/mountains/data/index.json (run node examples/mountains/prepare.mjs --fetch)';
  }
  if (selected('osm-live')) {
    skipped['osm-live'] = 'requires external Overpass and Terrarium network endpoints';
  }

  const demos = GPU_DEMOS.filter(d => selected(d.name));
  if (!demos.length) return { browser: null, adapter: null, demos: {}, skipped };

  const chromePath = findChrome();
  const userDataDir = mkdtempSync(join(tmpdir(), 'map3d-bench-'));
  const { server, port } = await startStaticServer();
  let cdp;

  try {
    cdp = await launchChrome(chromePath, userDataDir);
    const { send, ws } = cdp;
    const browserInfo = await send('Browser.getVersion');

    // Probe WebGPU adapter from a localhost page
    console.error('[gpu] probing WebGPU adapter...');
    const { targetId: probeId } = await send('Target.createTarget', { url: 'about:blank' });
    const { sessionId: probeSid } = await send('Target.attachToTarget', { targetId: probeId, flatten: true });
    await send('Page.enable', {}, probeSid);
    await send('Runtime.enable', {}, probeSid);
    const probeLoaded = new Promise(res => {
      const timer = setTimeout(() => { ws.removeEventListener('message', h); res(); }, 15000);
      const h = e => {
        const m = JSON.parse(e.data);
        if (m.sessionId === probeSid && m.method === 'Page.loadEventFired') { clearTimeout(timer); ws.removeEventListener('message', h); res(); }
      };
      ws.addEventListener('message', h);
    });
    await send('Page.navigate', { url: `http://127.0.0.1:${port}/web/` }, probeSid);
    await probeLoaded;
    const probeRes = await send('Runtime.evaluate', {
      awaitPromise: true,
      returnByValue: true,
      expression: `(async () => {
        if (!navigator.gpu) return { error: 'no navigator.gpu' };
        const a = await navigator.gpu.requestAdapter();
        if (!a) return { error: 'no adapter' };
        return {
          vendor: a.info?.vendor ?? '',
          architecture: a.info?.architecture ?? '',
          device: a.info?.device ?? '',
          description: a.info?.description ?? '',
          isFallbackAdapter: a.info?.isFallbackAdapter ?? false,
          timestamps: a.features.has('timestamp-query'),
        };
      })()`,
    }, probeSid);
    const adapter = probeRes.result.value;
    if (!adapter || adapter.error) {
      throw new Error(`No WebGPU adapter available: ${adapter?.error ?? 'unknown error'}`);
    }
    const desc = [adapter.vendor, adapter.architecture, adapter.device, adapter.description].join(' ');
    if (adapter.isFallbackAdapter === true || /swiftshader|llvmpipe|software/i.test(desc)) {
      throw new Error(`Expected hardware GPU adapter, got software/fallback adapter: ${JSON.stringify(adapter)}`);
    }
    if (!adapter.timestamps) {
      throw new Error(`Hardware GPU adapter does not support timestamp-query: ${JSON.stringify(adapter)}`);
    }
    console.error(`[gpu] adapter: ${adapter.vendor}/${adapter.architecture} isFallbackAdapter=${adapter.isFallbackAdapter} timestamps=${adapter.timestamps}`);
    await send('Target.closeTarget', { targetId: probeId });

    const results = {};
    for (const demo of demos) {
      console.error(`[gpu] ${demo.name}...`);
      const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
      const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
      await send('Page.enable', {}, sessionId);
      await send('Runtime.enable', {}, sessionId);
      await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 720, deviceScaleFactor: 1, mobile: false }, sessionId);

      const errors = [];
      let loadedRes;
      const loaded = new Promise(r => { loadedRes = r; });
      const onMsg = e => {
        const m = JSON.parse(e.data);
        if (m.sessionId !== sessionId) return;
        if (m.method === 'Page.loadEventFired') loadedRes();
        if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails?.text ?? 'exception');
      };
      ws.addEventListener('message', onMsg);

      const navStart = performance.now();
      await send('Page.navigate', { url: `http://127.0.0.1:${port}${demo.path}` }, sessionId);
      await Promise.race([loaded, new Promise(r => setTimeout(r, 15000))]);

      const evalRes = await send('Runtime.evaluate', {
        awaitPromise: true,
        returnByValue: true,
        expression: `(async () => {
          const deadline = performance.now() + ${timeoutSec * 1000};
          const wait = ms => new Promise(r => setTimeout(r, ms));
          const mode = ${JSON.stringify(demo.mode)};
          const needDrawn = ${demo.needDrawn};
          const warmup = ${warmupFrames};
          const target = ${measuredFrames};
          let firstFrameMs = null;
          let readyMs = null;
          let readyFrameCount = null;

          while (performance.now() < deadline) {
            const b = globalThis.__bench?.[0];
            if (b) {
              const log = b.api.frameLog();
              if (log.length > 0 && firstFrameMs === null) firstFrameMs = log[0].at;
              const drawn = !needDrawn || Boolean(document.body.dataset.drawn);
              if (drawn && readyMs === null && log.length > 0) {
                readyMs = performance.now();
                readyFrameCount = log.length;
              }
              let done = false;
              if (mode === 'single') done = drawn && log.length >= 1;
              else if (mode === 'catalogue') done = log.length >= 28 && !/Preparing/.test(document.querySelector('#status')?.textContent || '');
              else done = drawn && readyFrameCount !== null && (log.length - (readyFrameCount - 1)) >= (warmup + target);

              if (done) {
                await wait(250);
                const rows = b.api.frameLog();
                const startIdx = mode === 'animated' ? Math.max(0, (readyFrameCount - 1) + warmup) : 0;
                const sample = mode === 'animated' ? rows.slice(startIdx, startIdx + target) : rows;
                const stat = arr => {
                  const s = arr.filter(Number.isFinite).sort((a, b) => a - b);
                  if (!s.length) return null;
                  const sum = s.reduce((a, b) => a + b, 0);
                  const at = p => Number(s[Math.ceil(s.length * p) - 1].toFixed(3));
                  return { n: s.length, mean: Number((sum / s.length).toFixed(3)), p50: at(0.5), p95: at(0.95), max: Number(s.at(-1).toFixed(3)) };
                };
                const gpuRows = sample.filter(r => r.gpu && r.gpuSpanMs > 0);
                const gpuPartsP50Ms = {};
                if (gpuRows.length) {
                  for (const k of Object.keys(gpuRows[0].gpu)) {
                    const st = stat(gpuRows.map(r => r.gpu[k]));
                    if (st && st.mean >= 0.02) gpuPartsP50Ms[k] = st.p50;
                  }
                }
                const tileEvents = rows.flatMap(r => r.tiles || []);
                const uploadTotalMs = Number(rows.reduce((s, r) => s + (r.cpu?.upload || 0), 0).toFixed(1));
                const dr = b.api.drawRanges();
                const sumDr = g => g ? (g.building || 0) + (g.ground || 0) + (g.model || 0) + (g.foliage || 0) + (g.cutaway || 0) : 0;
                const intervalRows = mode === 'animated' ? sample.slice(1) : rows.slice(1);
                return {
                  timeout: false,
                  canvas: [b.canvas.width, b.canvas.height],
                  opts: {
                    samples: b.opts.samples,
                    shadowSize: b.opts.shadowSize,
                    indirectLight: b.opts.indirectLight,
                    closeView: b.opts.closeView,
                    uploadBudgetMs: b.opts.uploadBudgetMs,
                  },
                  firstFrameMs: firstFrameMs === null ? null : Number(firstFrameMs.toFixed(1)),
                  readyMs: readyMs === null ? null : Number(readyMs.toFixed(1)),
                  hiddenPreReadyFrames: readyFrameCount === null ? 0 : Math.max(0, readyFrameCount - 1),
                  totalFrames: rows.length,
                  tileCorners: b.api.tileCorners(),
                  tileMemoryMiB: Number((b.api.tileMemory().liveBytes / 1048576).toFixed(2)),
                  weatherMemoryMiB: Number((b.api.weatherMemory().allocatedBytes / 1048576).toFixed(2)),
                  draws: {
                    main: sumDr(dr.main),
                    farShadow: sumDr(dr.farShadow),
                    nearShadow: sumDr(dr.nearShadow),
                    shelter: sumDr(dr.weatherShelter),
                    waterRefl: sumDr(dr.waterReflection),
                    groundRefl: sumDr(dr.groundReflection),
                    probes: (dr.probes || []).reduce((a, g) => a + sumDr(g), 0),
                  },
                  uploadTotalMs,
                  tileCommits: tileEvents.length,
                  cpuDraw: stat(sample.map(r => r.cpu.draw)),
                  cpuEngine: stat(sample.map(r => r.cpu.engine)),
                  interval: stat(intervalRows.map(r => r.interval)),
                  gpuSpanMs: stat(gpuRows.map(r => r.gpuSpanMs)),
                  gpuPartsP50Ms,
                  bodyError: document.body.dataset.error || null,
                };
              }
            }
            await wait(100);
          }

          const b = globalThis.__bench?.[0];
          const log = b?.api.frameLog() ?? [];
          return {
            timeout: true,
            firstFrameMs: firstFrameMs === null ? null : Number(firstFrameMs.toFixed(1)),
            readyMs: readyMs === null ? null : Number(readyMs.toFixed(1)),
            hiddenPreReadyFrames: readyFrameCount === null ? log.length : Math.max(0, readyFrameCount - 1),
            totalFrames: log.length,
            status: document.querySelector('output, #status')?.textContent ?? null,
            bodyError: document.body.dataset.error || null,
          };
        })()`,
      }, sessionId, (timeoutSec + 30) * 1000);

      ws.removeEventListener('message', onMsg);
      const wallMs = Number((performance.now() - navStart).toFixed(1));
      console.error(`[gpu] ${demo.name} ${evalRes.result.value.timeout ? 'TIMEOUT' : 'ok'} in ${wallMs}ms (frames=${evalRes.result.value.totalFrames}, errors=${errors.length})`);
      results[demo.name] = {
        wallMs,
        errors,
        ...evalRes.result.value,
      };
      await send('Target.closeTarget', { targetId });
    }

    return {
      browser: { product: browserInfo.product, userAgent: browserInfo.userAgent, path: chromePath },
      adapter,
      viewport: { width: 1280, height: 720, deviceScaleFactor: 1 },
      warmupFrames,
      measuredFrames,
      demos: results,
      skipped,
    };
  } finally {
    try { cdp?.ws.close(); } catch { /* ignore */ }
    if (cdp?.proc) {
      cdp.proc.stderr?.destroy();
      try { cdp.proc.kill('SIGTERM'); } catch { /* ignore */ }
      setTimeout(() => { try { cdp.proc.kill('SIGKILL'); } catch { /* ignore */ } }, 1000).unref();
      cdp.proc.unref();
    }
    try { server.closeAllConnections?.(); } catch { /* ignore */ }
    try { server.close(); } catch { /* ignore */ }
    try { rmSync(userDataDir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}

function fmt(v, digits = 1) {
  return Number.isFinite(v) ? v.toFixed(digits) : '—';
}

function delta(cur, prev) {
  if (!Number.isFinite(cur) || !Number.isFinite(prev) || prev === 0) return '—';
  const pct = 100 * (cur - prev) / prev;
  return `${pct >= 0 ? '+' : ''}${pct.toFixed(1)}%`;
}

function printSummary(report, baseline) {
  if (report.cpu && Object.keys(report.cpu).length) {
    console.log('\n=== CPU Baseline (Node ' + report.environment.node + ') ===');
    console.log('Demo              buildMs  firstAt  steadyAt  packMs  packMiB  tiles   meshes     tris   inst');
    for (const [name, r] of Object.entries(report.cpu)) {
      console.log([
        name.padEnd(16),
        fmt(r.buildMs, 1).padStart(8),
        fmt(r.firstFrameAtMs, 3).padStart(8),
        fmt(r.steady?.p50, 3).padStart(9),
        fmt(r.packMs, 1).padStart(7),
        fmt(r.packedMiB, 2).padStart(8),
        String(r.tiles).padStart(6),
        String(r.meshes).padStart(8),
        String(r.tris).padStart(8),
        String(r.instances).padStart(6),
      ].join(' '));
    }
  }

  if (report.gpu?.demos && Object.keys(report.gpu.demos).length) {
    const a = report.gpu.adapter;
    console.log(`\n=== Live WebGPU Baseline (1280×720, ${a?.vendor}/${a?.architecture}, timestamps=${a?.timestamps}) ===`);
    console.log('Demo                 readyMs   gpuP50   gpuP95   intP50  drawP50  draws(m/s/r/sh)   vramMB  commits  note');
    for (const [name, r] of Object.entries(report.gpu.demos)) {
      if (r.timeout) {
        console.log(`${name.padEnd(20)} TIMEOUT  frames=${r.totalFrames} preReady=${r.hiddenPreReadyFrames} wall=${fmt(r.wallMs)}ms status="${r.status ?? ''}"`);
        continue;
      }
      const d = r.draws;
      console.log([
        name.padEnd(20),
        fmt(r.readyMs ?? r.firstFrameMs, 0).padStart(7),
        fmt(r.gpuSpanMs?.p50, 2).padStart(8),
        fmt(r.gpuSpanMs?.p95, 2).padStart(8),
        fmt(r.interval?.p50, 1).padStart(8),
        fmt(r.cpuDraw?.p50, 2).padStart(8),
        `${d.main}/${d.farShadow + d.nearShadow}/${d.waterRefl + d.groundRefl}/${d.shelter}`.padStart(16),
        fmt(r.tileMemoryMiB, 1).padStart(8),
        String(r.tileCommits).padStart(8),
        r.hiddenPreReadyFrames ? ` pre=${r.hiddenPreReadyFrames}` : '',
      ].join(' '));
    }
    for (const [name, reason] of Object.entries(report.gpu.skipped ?? {})) {
      console.log(`  [skipped] ${name}: ${reason}`);
    }
  }

  if (baseline) {
    console.log('\n=== Comparison vs Baseline ===');
    for (const [name, r] of Object.entries(report.cpu ?? {})) {
      const b = baseline.cpu?.[name];
      if (!b) continue;
      console.log(`  CPU ${name.padEnd(16)} build: ${delta(r.buildMs, b.buildMs).padStart(7)}  frame: ${delta(r.steady?.p50, b.steady?.p50).padStart(7)}  pack: ${delta(r.packMs, b.packMs).padStart(7)}`);
    }
    for (const [name, r] of Object.entries(report.gpu?.demos ?? {})) {
      const b = baseline.gpu?.demos?.[name];
      if (!b || r.timeout || b.timeout) continue;
      console.log(`  GPU ${name.padEnd(16)} ready: ${delta(r.readyMs ?? r.firstFrameMs, b.readyMs ?? b.firstFrameMs).padStart(7)}  gpuP50: ${delta(r.gpuSpanMs?.p50, b.gpuSpanMs?.p50).padStart(7)}  cpuDraw: ${delta(r.cpuDraw?.p50, b.cpuDraw?.p50).padStart(7)}`);
    }
  }
}

const report = {
  createdAt: new Date().toISOString(),
  environment: {
    platform: platform(),
    arch: arch(),
    cpu: cpus()[0]?.model ?? 'unknown',
    cores: cpus().length,
    memoryGiB: Number((totalmem() / 1073741824).toFixed(1)),
    node: process.version,
  },
  cpu: runCpu ? await runCpuSuite() : null,
  gpu: runGpu ? await runGpuSuite() : null,
};

if (args.out) {
  const outPath = resolve(args.out);
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, JSON.stringify(report, null, 2) + '\n');
  console.log(`Saved baseline report to ${outPath}`);
}

const baseline = args.compare ? JSON.parse(readFileSync(resolve(args.compare), 'utf8')) : null;
printSummary(report, baseline);
process.exit(0);
