import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';

function independent(name) {
  if (/atelier\.dunes/i.test(name))
    throw new Error('client dependency in core');
}
for (const root of ['src', 'sdk']) {
  for (const file of readdirSync(root, { recursive: true })) {
    if (/\.(?:rs|wgsl|ts|js)$/.test(file))
      independent(readFileSync(root + '/' + file, 'utf8'));
  }
}
const graph = JSON.parse(execFileSync('cargo', ['metadata', '--format-version=1', '--locked'], {
  encoding: 'utf8', maxBuffer: 32 * 1024 * 1024,
}));
for (const pkg of graph.packages) {
  independent(pkg.name);
  if (!pkg.source && pkg.id !== graph.resolve.root)
    throw new Error('unexpected path dependency ' + pkg.name);
}
assert.throws(() => independent('use atelier.dunes;'), /client dependency in core/);
