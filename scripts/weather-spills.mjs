// Offline only. Mesa's native identifiers have no implied WGSL entry point.
// Run separately per backend with unfiltered INTEL_DEBUG=vs,fs,cs output.
//   node scripts/weather-spills.mjs --inventory > native.map.json
//   node scripts/weather-spills.mjs --scan native.mesa
//   node scripts/weather-spills.mjs --check native.map.json native.mesa
// Fill in backend (native or chromium), provenance and the reviewed receiver
// inventory. Add target-specific lens, shadow and override configurations.
// For each stage, list scan IDs in variants and cite the trace or isolated
// compilation in evidence. The tool cannot independently verify attribution.
// Exit 1 flags SIMD8 spills or fills, 2 includes incomplete or scan-only
// results. Exit 0 on --check applies only to the declared scope.
import { createReadStream } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';

export function inventory() {
  const stages = [];
  function pipeline(id, entry, vertex) {
    const add = (stage, name) => stages.push({ pipeline: id, stage, entry: name, variants: [], evidence: '' });
    if (vertex) add('vertex', vertex);
    add(vertex ? 'fragment' : 'compute', entry);
  }
  for (const name of [
    'transmittance', 'multiScatter', 'skyView', 'aerialPerspective',
    'bakeNoise', 'bakeField', 'mipNoise', 'mipField',
    'projectFast', 'projectNear', 'projectFar', 'fastEnvironment', 'environment',
    'mipEnvironment', 'fastIrradiance', 'integrateIrradiance',
  ]) pipeline('optics/' + name, name);
  for (const path of ['volume1', 'volume4', 'photo']) {
    const add = (name, vertex) => pipeline(path + '/' + name, name, vertex);
    if (path === 'photo') add('resolvePhoto', 'horizon');
    else {
      add('classifyHits', 'horizon');
      for (const name of ['integrateFog', 'traceLow', 'reconstructLow']) add(name);
      add(path === 'volume1' ? 'resolveOne' : 'resolveFour', 'horizon');
    }
    add('airWire', 'vsWire');
    add('airParticle', 'vsParticle');
    add('airDrop', 'fall');
  }
  pipeline('capture/accumulate', 'accumulate');
  pipeline('capture/resolveMean', 'resolveMean', 'triangle');
  for (const samples of [1, 4]) {
    const add = (name, vertex) => pipeline('legacy' + samples + '/' + name, name, vertex);
    for (const name of ['lightAir', 'lightClouds', 'composeAir']) add(name, 'horizon');
  }
  // Minimum receiver matrix. Additional overrides and output formats must
  // come from the operator's pipeline inventory for this build and backend.
  for (const n of [1, 4]) {
    for (const split of ['', 'Split']) {
      const soft = n === 4 ? 'Soft' : '';
      const add = (name, vertex, entry) => pipeline(`receiver/${n}/${split || 'direct'}/${name}`, entry, vertex);
      for (const cut of ['', 'Cut']) {
        for (const [kind, vertex] of [['mesh', 'vs'], ['ground', 'vs'], ['model', 'vsModel']])
          add(kind + cut, vertex, 'shade' + split + cut);
        add('wire' + cut, 'vsWire', 'shade' + split + 'Wire' + cut);
        add('blades' + cut, 'vsBlades', 'shade' + split + 'Blades' + cut);
      }
      for (const part of ['Leaves', 'Spray', 'Picture', 'Wood', 'Canopy']) {
        const coverage = ['Wood', 'Canopy'].includes(part) ? '' : soft;
        add(part, 'vs' + part, 'shade' + split + coverage + part);
      }
      add('deep', 'vsPicture', 'shadeDeep' + split + soft + 'Picture');
      add('sky', 'horizon', 'sky' + (split || 'Color'));
      add('drop', 'fall', 'drop' + (split || 'Color'));
      add('particle', 'vsParticle', 'particle' + (split || 'Color'));
      add('decal', 'vsDecal', 'decal' + (split || 'Color'));
    }
    for (const pass of ['prepare', 'compose', 'gather'])
      pipeline(`receiver/${n}/indirect/${pass}`, pass, 'fullscreen');
    for (const pass of ['prepare', 'compose'])
      pipeline(`receiver/${n}/probed/${pass}`, pass, 'fullscreen');
  }
  for (const name of ['light', 'trace']) pipeline('receiver/gi/' + name, name);
  // A cast shadow can use a different vertex program from its visible surface.
  pipeline('caster/Leaves', 'leafShadow', 'shadowLeaves');
  for (const part of ['Wood', 'Spray', 'Picture', 'Canopy'])
    pipeline('caster/' + part, part.toLowerCase() + 'Shadow', 'shadow' + part);
  for (const entry of ['shadow', 'shadowModel', 'solidCanopy'])
    stages.push({ pipeline: 'caster/' + entry, stage: 'vertex', entry, variants: [], evidence: '' });
  return { backend: '', adapter: '', mesa: '', build: '', receiverInventory: '', stages };
}

const header = /^Native code for .*?\b(vertex|fragment|compute) shader\b.*?\(src_hash (0x[\da-f]+)\) \(blake3 ([\da-f]{64})\)\s*$/i;
const summary = /^SIMD(8|16|32) shader: (\d+) instructions\. \d+ loops\. \d+ cycles\. (\d+):(\d+) spills:fills, \d+ sends\b/;

export async function scan(lines, file = 'input') {
  const records = [];
  const problems = [];
  let pending;
  let number = 0;
  const issue = reason => problems.push(`${file}:${number} ${reason}`);
  for await (const line of lines) {
    number++;
    const text = line.trim();
    if (text.includes('Native code for')) {
      if (pending) issue('header without a summary at line ' + pending.line);
      const match = header.exec(text);
      pending = undefined;
      if (!match) { issue('unsupported or truncated header'); continue; }
      const [, stage, source, binary] = match;
      pending = { file, line: number, stage: stage.toLowerCase(), source, binary };
    } else if (text.includes('spills:fills') || /^SIMD\d+ shader:/.test(text)) {
      const match = summary.exec(text);
      if (!pending || !match) issue('unpaired or unsupported statistics');
      else {
        const [width, instructions, spills, fills] = match.slice(1).map(Number);
        if (![instructions, spills, fills].every(Number.isSafeInteger) || !instructions) issue('invalid counts');
        else records.push({ ...pending, width, instructions, spills, fills });
      }
      pending = undefined;
    }
  }
  if (pending) issue('last header missing statistics');
  if (!records.length) issue('no Intel compiler records');
  return { records, problems };
}

const variantId = r => [r.stage, r.source, r.binary, 'SIMD' + r.width].join('/');
const slot = s => [s.pipeline, s.stage, s.entry].join('/');
const present = value => typeof value === 'string' && value.trim().length > 0;

// Never infer attribution from instruction counts, order or shader size.
// Shared binaries can be reused across pipelines with the same entry point.
export function audit(logs, manifest) {
  const problems = logs.flatMap(log => log.problems);
  const variants = new Map();
  const failures = new Set();
  for (const record of logs.flatMap(log => log.records)) {
    const id = variantId(record);
    if (record.width === 8 && (record.spills || record.fills)) failures.add(id);
    const old = variants.get(id);
    if (!old) variants.set(id, { id, ...record, occurrences: 1 });
    else {
      old.occurrences++;
      if (['instructions', 'spills', 'fills'].some(key => record[key] !== old[key]))
        problems.push('conflicting statistics for ' + id);
    }
  }
  const simd8 = [...variants.values()].filter(r => r.width === 8);
  if (!simd8.length) problems.push('no SIMD8 evidence');
  const assigned = new Map();
  const checked = new Set();
  const stages = manifest?.stages ?? [];
  const pipelines = [...new Set(stages.map(s => s.pipeline))];
  const partial = new Set();
  if (!manifest) problems.push('scan only, no reviewed attribution');
  else {
    if (!['native', 'chromium'].includes(manifest.backend) ||
        !/\bIntel\b/i.test(manifest.adapter) || /swiftshader|llvmpipe|software|fallback/i.test(manifest.adapter) ||
        ![manifest.mesa, manifest.build, manifest.receiverInventory].every(present))
      problems.push('missing hardware, build or coverage evidence');
    const slots = new Set(stages.map(slot));
    if (slots.size !== stages.length) problems.push('duplicate stage slot');
    for (const s of inventory().stages) if (!slots.has(slot(s))) problems.push('missing ' + slot(s));
    if (!stages.some(s => s.stage === 'fragment' && /^(linear|encoded)Output$/.test(s.entry)))
      problems.push('missing output lens variant');
    for (const id of pipelines) {
      const parts = stages.filter(s => s.pipeline === id);
      const pair = parts.map(s => s.stage).sort().join('/');
      const depthOnly = pair === 'vertex' && ['shadow', 'shadowModel', 'solidCanopy'].includes(parts[0].entry);
      if (!depthOnly && !['compute', 'fragment/vertex'].includes(pair)) {
        problems.push('incomplete pipeline ' + id);
        partial.add(id);
      }
    }
    for (const s of stages) {
      const key = slot(s);
      if (!present(s.pipeline) || !present(s.entry) || !present(s.evidence) ||
          !Array.isArray(s.variants) || !s.variants.length) {
        problems.push('unattributed ' + key);
        continue;
      }
      const start = problems.length;
      for (const id of s.variants) {
        const r = variants.get(id);
        if (!r || r.stage !== s.stage || r.width !== 8) problems.push('missing or incorrect SIMD8 variant for ' + key);
        else if (assigned.has(id) && assigned.get(id) !== s.entry) problems.push('ambiguous attribution for ' + id);
        else assigned.set(id, s.entry);
      }
      if (start === problems.length) checked.add(key);
    }
    for (const r of simd8) if (!assigned.has(r.id)) problems.push('unmapped ' + r.id);
  }
  const nonzero = [...failures];
  const complete = pipelines.filter(id => !partial.has(id) && stages.every(s => id !== s.pipeline || checked.has(slot(s))));
  return {
    status: nonzero.length ? 'spills-or-fills' : problems.length ? 'incomplete' : 'declared-scope-zero',
    backend: manifest?.backend, adapter: manifest?.adapter, mesa: manifest?.mesa, build: manifest?.build,
    simd8Variants: simd8.length, checkedStageSlots: checked.size,
    checkedPipelines: complete.length, declaredPipelines: pipelines.length,
    nonzero, problems, variants: [...variants.values()],
  };
}

async function main([mode, ...files]) {
  if (mode === '--inventory' && !files.length) return console.log(JSON.stringify(inventory(), null, 2));
  const manifest = mode === '--check' && files.length ? JSON.parse(await readFile(files.shift(), 'utf8')) : null;
  if (!['--check', '--scan'].includes(mode) || !files.length)
    throw new Error('Usage: weather-spills.mjs --inventory | --scan LOG... | --check MAP.json LOG...');
  const logs = [];
  for (const file of files)
    logs.push(await scan(createInterface({ input: createReadStream(file), crlfDelay: Infinity }), file));
  const result = audit(logs, manifest);
  console.log(JSON.stringify(result, null, 2));
  process.exitCode = result.status === 'declared-scope-zero' ? 0 : result.nonzero.length ? 1 : 2;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main(process.argv.slice(2)).catch(error => { console.error(error.message); process.exitCode = 2; });
