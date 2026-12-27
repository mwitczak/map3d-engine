// Run from a checkout after building the web library. No package installation required.
import { createServer } from 'node:http';
import { access, readFile } from 'node:fs/promises';

const root = new URL('./', import.meta.url);
const packages = new Map([['engine', 'sdk'], ['kit', 'kit'], ['city', 'city']]);
const types = { js: 'text/javascript', css: 'text/css', html: 'text/html', wasm: 'application/wasm', json: 'application/json' };
const port = Number(process.argv[2] ?? 8080);
await access(new URL('../../sdk/wasm/map3d_engine_bg.wasm', root)).catch(() => {
  throw new Error('Build the library first with bash scripts/build-wasm.sh');
});

createServer(async (req, res) => {
  try {
    const path = new URL(req.url, 'http://localhost').pathname;
    if (path === '/' || path === '/jastarnia') {
      res.writeHead(302, { Location: '/jastarnia/' + (req.url.includes('?') ? '?' + req.url.split('?')[1] : '') });
      return res.end();
    }
    const match = /^\/(?:jastarnia|node_modules\/@map3d\/(engine|kit|city))\/([\w/-]+\.(js|css|html|json|wasm))?$/.exec(path);
    if (!match) throw new Error();
    const [, pkg, name = 'index.html', type = 'html'] = match;
    const base = pkg ? new URL('../../' + packages.get(pkg) + '/', root) : root;
    const body = await readFile(new URL('./' + name, base));
    res.writeHead(200, { 'Content-Type': types[type] + (type === 'wasm' ? '' : '; charset=utf-8'), 'Cache-Control': 'no-store' });
    res.end(body);
  } catch {
    res.writeHead(404);
    res.end();
  }
}).listen(port, '127.0.0.1', () => console.log('http://127.0.0.1:' + port + '/jastarnia/'));
