import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';

function independent(name) {
  if (/atelier\.dunes/i.test(name))
    throw new Error('client dependency in core');
}
/** Every module that a script names, in any form of import. */
const modules = text => [...text.replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, '')
  .matchAll(/(?:\bfrom|\bimport|\brequire)\s*\(?\s*(['"`])(.*?)\1/g)].map(m => m[2]);
/** The optional packages build plain data and borrow only types from the engine. */
const plugins = ['kit', 'city', 'osm', 'trees-pl', 'buildings-pl', 'roads-pl'];
/** Neither the engine nor another package needs a plugin, and a plugin needs nothing outside itself. */
function separate(root, file, text) {
  for (const name of modules(text)) {
    for (const plugin of plugins)
      if (root !== plugin && new RegExp(`(?:^|[@/])${plugin}(?:\\/|$)`).test(name)) throw new Error(`${plugin} dependency in ${root}`);
    if (plugins.includes(root) && !/^\.\/[\w-]+\.js(?:on)?$/.test(name) && !(file.endsWith('.d.ts') && name === '@map3d/engine'))
      throw new Error('outside dependency in ' + root);
  }
}
/** The engine and its tools draw any plants. Names of real ones and of countries belong to a package of data. */
const taxa = /\b(?:pinus|pines?|betula|birch|sosna|brzoza|quercus|poland|polish|polska)\b/i;
for (const file of ['src/foliage.wgsl', 'sdk/index.js', 'sdk/streaming.js', ...['src/foliage', 'src/gpu', 'src/air', 'src/optics', 'scripts/foliage']
  .flatMap(root => readdirSync(root, { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile()).map(entry => entry.parentPath + '/' + entry.name))])
  assert(!taxa.test(readFileSync(file, 'utf8')), 'name of a real plant or country in ' + file);
/** That package holds data and a list of it: no shaders, no scripts for others and nothing that opens a connection. */
for (const file of JSON.parse(readFileSync('trees-pl/package.json', 'utf8')).files) assert.match(file, /^(?:index\.js|index\.d\.ts|[\w-]+\.json|assets)$/);
assert.doesNotMatch(readFileSync('trees-pl/index.js', 'utf8'), /\bfetch\b|XMLHttp|WebSocket|\bhttps?:|@fragment|@vertex/);
const regional = /(?<![\p{L}\d])(?:kamienica|oficyna|kostka|wielka[\s_-]?p[lł]yta|owt[\s_-]?67|w[\s_-]?70|szczecin|tysi[aą]clatka|stodo[lł]a|obora|osiedle)(?![\p{L}\d])/iu;
for (const fixture of ['wielka płyta', 'WielkaPlyta', 'OWT-67', 'W-70', 'typ_stodoła', 'tysiąclatka', 'osiedle.1'])
  assert.match(fixture, regional);
assert.doesNotMatch('EPSG:2180 / width70', regional);
const buildingPackage = JSON.parse(readFileSync('buildings-pl/package.json', 'utf8'));
assert.deepEqual(buildingPackage.files.sort(), ['high.json', 'index.d.ts', 'index.js', 'medium.json', 'presets.json']);
assert.deepEqual(buildingPackage.exports, { '.': { types: './index.d.ts', import: './index.js' } });
assert.deepEqual(Object.keys(buildingPackage).sort(), ['exports', 'files', 'name', 'type', 'version']);
const selector = readFileSync('buildings-pl/index.js', 'utf8');
assert.doesNotMatch(selector, /\b(?:fetch|eval|Function|XMLHttpRequest|WebSocket|Math|for|while)\b|\bhttps?:|@fragment|@vertex/);
assert.doesNotMatch(selector, regional);
for (const name of readdirSync('buildings-pl/recipes')) assert.match(name, /^[\w-]+\.json$/);
for (const root of ['src', 'sdk', ...plugins]) {
  for (const file of readdirSync(root, { recursive: true })) {
    if (!/\.(?:rs|wgsl|[cm]?[jt]s)$/.test(file)) continue;
    const text = readFileSync(root + '/' + file, 'utf8');
    independent(text);
    if (['src', 'sdk', 'city', 'osm', 'kit'].includes(root))
      assert.doesNotMatch(text, regional, 'regional architecture in ' + root + '/' + file);
    if (['src', 'sdk', 'kit'].includes(root) && /weather|medium|cloud|capture|optics|^air\//.test(file)) {
      assert.doesNotMatch(text, taxa, 'regional coupling in ' + file);
      assert.doesNotMatch(text, /\bfetch\s*\(|XMLHttp|WebSocket|\bhttps?:\/\//i, 'network adapter in ' + file);
    }
    if (/\.[cm]?[jt]s$/.test(file)) separate(root, file, text);
  }
}
const version = name => JSON.parse(readFileSync(name + '/package.json', 'utf8')).version;
for (const plugin of plugins) assert.equal(version(plugin), version('sdk'));
/** Declared packages follow the same rule as imports. */
function declared(root, { dependencies, optionalDependencies, peerDependencies = {} }) {
  const names = Object.keys({ ...dependencies, ...optionalDependencies, ...peerDependencies });
  if (names.some(name => !plugins.includes(root) || name !== '@map3d/engine' || !(name in peerDependencies)))
    throw new Error('declared dependency in ' + root);
}
for (const root of ['sdk', ...plugins]) declared(root, JSON.parse(readFileSync(root + '/package.json', 'utf8')));
const graph = JSON.parse(execFileSync('cargo', ['metadata', '--format-version=1', '--locked'], {
  stdio: ['ignore', 'pipe', 'inherit'], encoding: 'utf8', maxBuffer: 32 * 1024 * 1024,
}));
for (const pkg of graph.packages) {
  independent(pkg.name);
  if (!pkg.source && pkg.id !== graph.resolve.root)
    throw new Error('unexpected path dependency ' + pkg.name);
}
assert.throws(() => independent('use atelier.dunes;'), /client dependency in core/);
for (const text of ["import '@map3d/kit'", "import{a}from'../kit/shape.js'", 'const k = await import("@map3d/kit")'])
  assert.throws(() => separate('sdk', 'a.js', text), /kit dependency/);
for (const text of ["import '@map3d/engine'", 'import{a}from"@map3d/engine"', "export * from './../sdk/index.js'", "import ('x')", "import fs from 'node:fs'"])
  assert.throws(() => separate('kit', 'a.js', text), /outside dependency/);
separate('kit', 'a.js', "import { a } from './shape.js'");
for (const [root, text] of [['sdk', "import '@map3d/city'"], ['kit', "import { a } from '../city/shape.js'"]])
  assert.throws(() => separate(root, 'a.js', text), /city dependency/);
assert.throws(() => separate('city', 'a.js', "import '@map3d/kit'"), /kit dependency/);
assert.throws(() => separate('city', 'a.js', "import '@map3d/engine'"), /outside dependency/);
assert.throws(() => separate('sdk', 'a.js', "import '@map3d/buildings-pl'"), /buildings-pl dependency/);
assert.throws(() => separate('buildings-pl', 'index.js', "import '@map3d/city'"), /city dependency/);
separate('city', 'index.d.ts', "import type { Mesh } from '@map3d/engine'");
for (const [root, text] of [['sdk', "import '@map3d/osm'"], ['src', "import '@map3d/osm'"], ['kit', "import { a } from '../osm/index.js'"], ['city', "import '@map3d/osm'"]])
  assert.throws(() => separate(root, 'a.js', text), /osm dependency/);
assert.throws(() => separate('osm', 'a.js', "import '@map3d/city'"), /city dependency/);
assert.throws(() => separate('osm', 'a.js', "import '@map3d/engine'"), /outside dependency/);
assert.throws(() => declared('city', { dependencies: { other: '1' } }), /declared dependency/);
assert.throws(() => declared('osm', { peerDependencies: { '@map3d/city': '1' } }), /declared dependency/);
assert.throws(() => declared('sdk', { peerDependencies: { '@map3d/city': '1' } }), /declared dependency/);
const roadPackage = JSON.parse(readFileSync('roads-pl/package.json', 'utf8'));
assert.deepEqual(roadPackage.files.slice().sort(), ['compact.json', 'glyphs.json', 'index.d.ts', 'index.js', 'letters.json', 'markings.json', 'signs.json', 'sources.json']);
assert.doesNotMatch(readFileSync('roads-pl/index.js', 'utf8'), /\b(?:fetch|eval|Function|XMLHttpRequest|WebSocket|Math|for|while)\b|\bhttps?:|@fragment|@vertex/);
assert.throws(() => separate('city', 'index.js', "import '@map3d/roads-pl'"), /roads-pl dependency/);
assert.throws(() => separate('roads-pl', 'index.js', "import '@map3d/city'"), /city dependency/);
