// Synthetic compiler output exercises the evidence reader only.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { test } from 'node:test';
import { audit, inventory, scan } from '../scripts/weather-spills.mjs';

function block(stage = 'fragment', id = 1, stats = '0:0', width = 8) {
  const key = id.toString(16);
  return [
    `Native code for unnamed ${stage} shader (null) (src_hash 0x${key}) (blake3 ${key.padStart(64, '0')})`,
    'unrelated disassembly',
    `SIMD${width} shader: 21 instructions. 0 loops. 100 cycles. ${stats} spills:fills, 2 sends, GRF registers: 128.`,
  ];
}

test('count stage, binary and width once, without an instruction threshold', async () => {
  const report = audit([await scan([
    ...block(), ...block(), ...block('vertex'), ...block('compute', 2, '0:1'),
    ...block('fragment', 1, '1:2', 16),
  ])]);
  assert.equal(report.variants.length, 4);
  assert.equal(report.variants[0].occurrences, 2);
  assert.equal(report.simd8Variants, 3);
  assert.equal(report.nonzero.length, 1);
  assert.equal(report.status, 'spills-or-fills');
});

test('reject absent, filtered, interleaved or unrecognised records', async () => {
  const [header, , summary] = block();
  for (const lines of [
    [], [header], [summary], [header, header, summary], ['[GPU] ' + header, summary],
    [header, summary.slice(0, 20)], block('compute', 1, '0:0', 16),
  ]) {
    const report = audit([await scan(lines)]);
    assert.ok(report.problems.some(p => !p.startsWith('scan only')));
  }
  const conflict = audit([await scan([...block(), ...block('fragment', 1, '2:0')])]);
  assert.ok(conflict.problems.some(p => p.includes('conflicting')));
  assert.equal(conflict.nonzero.length, 1);
});

test('a complete operator map is required, including supplements and unique attribution', async () => {
  const map = Object.assign(inventory(), {
    backend: 'native', adapter: 'Intel synthetic', mesa: 'unit test', build: 'fixture', receiverInventory: 'fixture',
  });
  assert.equal(map.stages.length, 260);
  map.stages.push({ pipeline: 'lens', stage: 'vertex', entry: 'fullscreen' },
    { pipeline: 'lens', stage: 'fragment', entry: 'linearOutput' });
  const log = await scan(map.stages.flatMap((s, i) => block(s.stage, i + 1)));
  const records = audit([log]).variants;
  map.stages.forEach((s, i) => Object.assign(s, { variants: [records[i].id], evidence: 'synthetic attribution' }));
  const result = audit([log], map);
  assert.equal(result.status, 'declared-scope-zero');
  assert.equal(result.checkedStageSlots, 262);
  assert.equal(result.checkedPipelines, 145);
  for (const change of [
    m => { m.adapter = 'Intel SwiftShader'; },
    m => { m.receiverInventory = ''; },
    m => { m.stages[0].variants = [records[1].id]; },
    m => { m.stages[0].variants = [records.at(-1).id]; },
    m => { m.stages[0].evidence = ''; },
    m => { m.stages = m.stages.filter(s => s.entry !== 'leafShadow' && s.entry !== 'shadowLeaves'); },
    m => { m.stages = m.stages.filter(s => s.entry !== 'solidCanopy'); },
    m => m.stages.shift(), m => m.stages.pop(), m => m.stages.push(m.stages[0]),
  ]) {
    const candidate = structuredClone(map);
    change(candidate);
    assert.equal(audit([log], candidate).status, 'incomplete');
  }
  assert.equal(audit([log, await scan(block('fragment', 999))], map).status, 'incomplete');
});

test('inventory references existing entry points and covers dedicated modules', () => {
  const expected = new Set(inventory().stages.map(s => s.stage + '/' + s.entry));
  const found = new Set();
  for (const path of ['src/', 'src/optics/', 'src/air/']) {
    const dir = new URL('../' + path, import.meta.url);
    for (const name of readdirSync(dir).filter(n => n.endsWith('.wgsl'))) {
      const code = readFileSync(new URL(name, dir), 'utf8');
      for (const [, stage, entry] of code.matchAll(/@(compute|fragment|vertex)(?:\s+@workgroup_size\([^)]+\))?\s+fn\s+(\w+)/g)) {
        const key = stage + '/' + entry;
        found.add(key);
        if (path !== 'src/' || ['capture.wgsl', 'volumetrics.wgsl', 'clouds.wgsl'].includes(name))
          assert.ok(expected.has(key), 'missing ' + name + ' ' + key);
      }
    }
  }
  for (const key of expected) assert.ok(found.has(key), 'stale ' + key);
});
