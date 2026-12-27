import test from 'node:test';
import assert from 'node:assert/strict';
import { compare, matrix, productionWorld } from '../scripts/buildings/spills.mjs';

const world = productionWorld();
function log(mode, hash) {
  const rows = [
    'MAP3D-POLICY ' + mode,
    'MAP3D-DEVICE AdapterInfo { name: "Intel", vendor: 32902, driver_info: "Mesa 26.0", backend: Vulkan }',
    'MAP3D-CONSTANTS [("wallSurfaces", true), ("landSurfaces", false)]',
    'MAP3D-WORLD ' + hash,
  ];
  for (const id of matrix) rows.push(
    'MAP3D-BEGIN ' + id,
    'Native code for unnamed fragment shader world (src_hash 0x12) (blake3 ' + 'a'.repeat(64) + ')',
    'SIMD8 shader: 453 instructions. 1 loops. 500 cycles. 0:0 spills:fills, 7 sends, GRF registers: 96.',
    'MAP3D-END ' + id);
  return rows.concat('test result: ok. 1 passed; 0 failed;').join('\n');
}
const logs = ['b'.repeat(64), world].flatMap(hash => ['normal', 'simd8'].map(mode => log(mode, hash)));

test('the Building matrix checks both policies, both sample counts and reflection independently', async () => {
  const rows = await compare(logs);
  assert.equal(rows.length, 4);
  for (const { results } of rows) {
    assert.equal(Object.keys(results).length, 9);
    assert.equal(results['mirror/1/shade'].registers, 96);
    assert.equal(results['main/4/shadeSplitCut'].sends, 7);
  }
  const edited = [...logs];
  edited[0] = edited[0].replace('0:0 spills', '1:2 spills');
  await compare(edited);
});

test('wrong hardware, stale output, missing entries, spills and regressions all fail closed', async () => {
  for (const [before, after, why] of [
    ['Mesa', 'Other', /Intel Mesa/],
    [world, 'c'.repeat(64), /world shader/],
    ['POLICY simd8', 'POLICY normal', /dispatch/],
    ['mirror/1/shade', 'main/1/shade', /duplicate/],
    ['END main/4/shadeSplitCut', 'END main/1/shadeSplitCut', /Unmatched/],
    ['fragment shader', 'vertex shader', /ambiguous/],
    ['SIMD8', 'SIMD16', /SIMD8/],
    ['0:0 spills', '0:1 spills', /spills or fills/],
    ['453 instructions', '454 instructions', /regression/],
    ['7 sends', '8 sends', /regression/],
    ['test result: ok', 'test result: FAILED', /fixture success/],
  ]) {
    const edited = [...logs];
    edited[3] = edited[3].replace(before, after);
    await assert.rejects(() => compare(edited), why);
  }
});
