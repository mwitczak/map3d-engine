// Worker kernels on the current CPU, with the same WASM, evidence and
// terrain as the browser run. No GPU work, presentation, I/O or message
// transport inside the samples. A new scene and builder for each sample.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import './examples.mjs';
import { distribution } from './metrics.mjs';
import { initialize, createBuildingStream } from '../../sdk/index.js';
import { Buildings } from '../../city/index.js';

const { values } = parseArgs({ options: {
  ultra: { type: 'boolean' }, count: { type: 'string', default: '20' }, site: { type: 'string' },
} });
const tier = values.ultra ? 'ultra' : 'medium', profile = values.ultra ? 'high' : 'medium';
const n = Number(values.count);
assert(Number.isInteger(n) && n >= 1 && n <= 200, 'Expected 1..200 samples');
const file = path => readFileSync(new URL('../../' + path, import.meta.url));
await initialize(file('sdk/wasm/map3d_engine_bg.wasm'));
const { prepare } = await import('../../examples/buildings/prepare.js');

async function fixtures(site) {
  if (site === 'valley') {
    const { place } = await import('../../examples/buildings/place.js');
    const { site: sample, pack } = place();
    return { sample, pack, options: { colorLimit: 16, profile },
      focus: [25, -18], cells: { 256: [0, 0], 600: [0, 0] } };
  }
  assert.equal(site, 'poznan');
  const { district } = await import('../../examples/poznan/architecture.js');
  const { districtGround } = await import('../../examples/poznan/city.js');
  const { pack } = await import('../../examples/poznan/pack.js');
  const data = JSON.parse(file('examples/poznan/poznan.json'));
  const ground = districtGround(data);
  return { sample: () => district(data, ground), pack, options: { preset: 'urban', ground, profile },
    focus: [-83, -204], cells: { 256: [-1, -1], 600: [0, 0] } };
}

async function worker({ scene, release }, grid, owner, focus) {
  const renderer = {
    async replaceTiles(ids, build) { for (const id of ids) assert(build(id).packed.byteLength); },
    removeTile() {},
  };
  const stream = await createBuildingStream(renderer, { scene, Buildings, grid, tier });
  try {
    const s = await stream.update(release, { owners: [owner], focus });
    assert(s.picks.length && s.picks.some(p => p.requested === 'near'));
    assert.equal(new Set(s.owners.map(o => o.owner)).size, 1);
    assert.equal(s.borrowed, 0);
    const sum = name => s.owners.reduce((total, o) => total + o.timings[name], 0);
    const geometry = sum('geometry'), lighting = sum('lighting'), packing = sum('packing');
    return { parts: s.picks.length, corners: s.corners, bytes: s.bytes, geometry, lighting, packing,
      total: geometry + lighting + packing };
  } finally { await stream.dispose(); }
}

function summary(rows) {
  return Object.fromEntries(Object.keys(rows[0]).map(k => [k, distribution(rows.map(row => row[k]))]));
}

const results = { tier, n, node: process.version, sites: {} };
for (const name of values.site ? [values.site] : ['poznan', 'valley']) {
  const { sample, pack, options, focus, cells } = await fixtures(name);
  const rows = [];
  for (let i = 0; i < n; ++i) {
    const start = performance.now(), site = await sample(), measured = performance.now();
    const arc = await prepare(site, pack, options), ready = performance.now();
    const row = { evidence: measured - start, program: ready - measured, combined: ready - start };
    for (const grid of i % 2 ? [600, 256] : [256, 600]) row[grid] = await worker(arc, grid, cells[grid], focus);
    rows.push(row);
  }
  const startup = summary(rows.map(({ evidence, program, combined }) => ({ evidence, program, combined })));
  const bin = summary(rows.map(r => r[256])), owner = summary(rows.map(r => r[600]));
  assert.equal(bin.corners.max, bin.corners.p50);
  assert.equal(owner.corners.max, owner.corners.p50);
  results.sites[name] = { startup, bin, owner, rows };
  console.error(name, 'p95 milliseconds', 'preparation', startup.evidence.p95, 'program', startup.program.p95,
    'cold bin', bin.total.p95, 'cold owner', owner.total.p95);
}
console.log(JSON.stringify(results, null, 2));
