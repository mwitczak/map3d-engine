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
/** The engine never needs the kit. The kit builds plain data and borrows only types from the engine. */
function separate(root, file, text) {
  for (const name of modules(text)) {
    if (root !== 'kit' && /(?:^|[@/])kit(?:\/|$)|@map3d\/kit/.test(name)) throw new Error('kit dependency in ' + root);
    if (root === 'kit' && !/^\.\/[\w-]+\.js$/.test(name) && !(file.endsWith('.d.ts') && name === '@map3d/engine')) throw new Error('outside dependency in kit');
  }
}
for (const root of ['src', 'sdk', 'kit']) {
  for (const file of readdirSync(root, { recursive: true })) {
    if (!/\.(?:rs|wgsl|ts|js)$/.test(file)) continue;
    const text = readFileSync(root + '/' + file, 'utf8');
    independent(text);
    if (/\.(?:ts|js)$/.test(file)) separate(root, file, text);
  }
}
assert.equal(JSON.parse(readFileSync('kit/package.json', 'utf8')).version, JSON.parse(readFileSync('sdk/package.json', 'utf8')).version);
const graph = JSON.parse(execFileSync('cargo', ['metadata', '--format-version=1', '--locked'], {
  encoding: 'utf8', maxBuffer: 32 * 1024 * 1024,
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
