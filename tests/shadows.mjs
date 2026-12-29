import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import test from 'node:test';
import { sdk } from './support/wasm.mjs';

const base = JSON.parse(readFileSync(new URL('../fixtures/dynamic.json', import.meta.url), 'utf8'));
const withEffects = effects => ({ ...base, dynamics: { ...base.dynamics, effects } });
const withLights = lights => ({ ...base, dynamics: { ...base.dynamics, lights } });
const spot = { at: [0, 0, 1], radiance: [6, 5, 4], reach: 40, kind: 'spot', direction: [0, 1, -0.1] };

function shaderFiles(dir, prefix = '') {
  const files = [];
  for (const entry of readdirSync(new URL(prefix, dir), { withFileTypes: true })) {
    const path = prefix + entry.name;
    if (entry.isDirectory()) files.push(...shaderFiles(dir, path + '/'));
    if (entry.name.endsWith('.wgsl')) {
      const source = readFileSync(new URL(path, dir), 'utf8');
      files.push([path, source.replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g, ' ')]);
    }
  }
  return files;
}

function directReads(files) {
  const camera = new Set();
  const forward = new Set(['shadowMap', 'nearShadowMap', 'spotShadowMap', 'shelterMap', 'map']);
  for (const [file, code] of files) {
    assert.doesNotMatch(code, /=\s*texture_depth_/, file);
    for (const [, name] of code.matchAll(/(\w+)\s*:\s*texture_depth_\w+/g)) {
      if (file === 'world.wgsl' && forward.has(name)) continue;
      if (file === 'camera_depth.wgsl' && name === 'image') continue;
      camera.add(name);
    }
  }
  const reads = [];
  for (const [file, code] of files) {
    for (const [, name] of code.matchAll(/\btexture(?:Load|Sample\w*|Gather\w*)\s*\(\s*(?:\(\s*)*(\w+)/g)) {
      if (camera.has(name)) reads.push([file, name]);
    }
  }
  return reads;
}

test('all camera depth reads go through cameraSample, including shaders split across files', () => {
  const sources = shaderFiles(new URL('../src/', import.meta.url));
  assert.ok(sources.some(([name]) => name === 'gpu/ocean/spray.wgsl'));
  assert.deepEqual(directReads(sources), []);
  assert.deepEqual(directReads([
    ['new.wgsl', 'var newDepth: texture_depth_multisampled_2d;'],
    ['read.wgsl', 'let d = textureLoad( \n newDepth, p, 0);'],
  ]), [['read.wgsl', 'newDepth']]);
});

test('frames without a near cascade stay valid, and the near range is a checked option', async () => {
  for (const effects of [{}, { shadowRange: 180 }, { shadowRange: 180, softShadows: 1 }, { nearShadowRange: 40 },
    { shadowRange: 180, nearShadowRange: 40 }, { shadowRange: 50, nearShadowRange: 400 }])
    await sdk.validateFrame(withEffects(effects));
  for (const nearShadowRange of [0, -5, 10_001, null, '40', NaN])
    await assert.rejects(sdk.validateFrame(withEffects({ nearShadowRange })), /invalid render effects|invalid type/, String(nearShadowRange));
});

test('a spot light can ask for a shadow and other lights cannot', async () => {
  await sdk.validateFrame(withLights([spot]));
  await sdk.validateFrame(withLights([{ ...spot, castShadow: false }, { ...spot, castShadow: true }, { ...spot, castShadow: true }]));
  const { direction, ...plain } = spot;
  for (const kind of ['point', 'downlight']) {
    await sdk.validateFrame(withLights([{ ...plain, kind, castShadow: false }]));
    await assert.rejects(sdk.validateFrame(withLights([{ ...plain, kind, castShadow: true }])), /invalid local light/);
  }
  await assert.rejects(sdk.validateFrame(withLights([{ ...spot, castShadow: 1 }])), /expected a boolean/);
  await assert.rejects(sdk.validateFrame(withLights([{ ...spot, castShadow: null }])), /expected a boolean/);
});

test('the renderer checks the size of every shadow map before it touches the canvas', async () => {
  const canvas = { getContext() { throw new Error('canvas reached'); } };
  for (const [name, bad] of [['shadowSize', [0, 511, 8193, 1024.5]], ['nearShadowSize', [0, 511, 8193, 1024.5, '1024']],
    ['spotShadowSize', [0, 255, 4097, 300.5, null]]]) {
    for (const size of bad)
      await assert.rejects(sdk.createRenderer(canvas, { [name]: size }), new RegExp(`Expected ${name} in`), `${name} ${size}`);
  }
  for (const options of [{}, { shadowSize: 4096 }, { nearShadowSize: 2048 }, { shadowSize: 512, nearShadowSize: 8192, spotShadowSize: 256 }])
    await assert.rejects(sdk.createRenderer(canvas, options), /canvas reached/);
});
