// Compare the native Building pipelines only. Attribute by the synchronous
// production pipeline creation markers, never by instruction count or order.
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { scan } from '../weather-spills.mjs';

export const matrix = [1, 4].flatMap(n => ['shade', 'shadeCut', 'shadeSplit', 'shadeSplitCut']
  .map(entry => 'main/' + n + '/' + entry)).concat('mirror/1/shade');

function requireThat(condition, message) {
  if (!condition) throw new Error(message);
}

export function productionWorld() {
  const hash = createHash('sha256');
  for (const name of ['world', 'detail', 'gi_probes', 'optics/common', 'optics/sheets', 'air/analytic'])
    hash.update(readFileSync(new URL('../../src/' + name + '.wgsl', import.meta.url)));
  return hash.digest('hex');
}

export async function inspect(log, mode, world) {
  const field = name => {
    const matches = log.split('\n').filter(line => line.includes('MAP3D-' + name + ' '));
    requireThat(matches.length === 1, 'Expected one ' + name + ' header');
    return matches[0].split('MAP3D-' + name + ' ')[1].trim();
  };
  const device = field('DEVICE'), constants = field('CONSTANTS'), source = field('WORLD');
  requireThat(field('POLICY') === mode, 'Unexpected dispatch mode');
  requireThat(/Intel.*vendor: 32902,.*Mesa [\w.-]+.*backend: Vulkan/.test(device), 'Intel Mesa Vulkan required');
  requireThat(/^[a-f0-9]{64}$/.test(source) && (!world || source === world), 'Unexpected world shader');
  requireThat(constants.includes('("wallSurfaces", true)') && constants.includes('("landSurfaces", false)'), 'Wrong specialization');
  requireThat(/^test result: ok\. 1 passed; 0 failed;/m.test(log), 'Missing fixture success');
  const results = {};
  let id, lines;
  for (const line of log.split('\n')) {
    if (line.startsWith('MAP3D-BEGIN ')) {
      requireThat(!id, 'Nested pipeline');
      id = line.slice(12).trim();
      requireThat(matrix.includes(id) && !results[id], 'Unexpected or duplicate pipeline ' + id);
      lines = [];
    } else if (line.startsWith('MAP3D-END ')) {
      requireThat(id && line.slice(10).trim() === id, 'Unmatched pipeline end');
      const { records, problems } = await scan(lines, id);
      requireThat(!problems.length, id + ' ' + problems.join(', '));
      requireThat(records.every(r => r.stage === 'fragment') &&
        new Set(records.map(r => r.width)).size === records.length, id + ' ambiguous program');
      const target = records.find(r => r.width === 8);
      requireThat(target && (mode !== 'simd8' || records.length === 1), id + ' missing or invalid SIMD8 capture');
      const stats = lines[target.line].match(/(\d+) sends,.*GRF registers: (\d+)\./);
      requireThat(stats, id + ' incomplete register statistics');
      const { binary, instructions, spills, fills } = target;
      results[id] = { binary, instructions, spills, fills, sends: Number(stats[1]), registers: Number(stats[2]),
        widths: records.map(r => r.width) };
      id = undefined;
    } else if (line.includes('Native code for') || line.includes('spills:fills') || /^SIMD\d+ shader:/.test(line)) {
      requireThat(id, 'Unattributed compiler record');
      lines.push(line);
    }
  }
  requireThat(!id && matrix.every(key => results[key]), 'Incomplete pipeline matrix');
  return { device, constants, source, mode, results };
}

export async function compare([before, forcedBefore, after, forcedAfter], world = productionWorld()) {
  const logs = await Promise.all([before, forcedBefore, after, forcedAfter]
    .map((log, i) => inspect(log, i % 2 ? 'simd8' : 'normal', i >= 2 ? world : undefined)));
  requireThat(logs.every(l => l.device === logs[0].device && l.constants === logs[0].constants), 'Hardware or specialization changed');
  requireThat(logs[0].source === logs[1].source && logs[2].source === logs[3].source, 'Inconsistent shader pair');
  for (const id of matrix) for (const i of [2, 3]) {
    const a = logs[i - 2].results[id], b = logs[i].results[id];
    requireThat(!b.spills && !b.fills, id + ' nonzero SIMD8 spills or fills');
    requireThat(b.instructions <= a.instructions && b.sends <= a.sends, id + ' instruction or send regression');
  }
  return logs;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const files = process.argv.slice(2);
  if (files.length !== 4) throw new Error('Expected base-normal base-simd8 current-normal current-simd8 logs');
  console.log(JSON.stringify(await compare(files.map(file => readFileSync(file, 'utf8'))), null, 2));
}
