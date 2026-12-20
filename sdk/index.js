import init, { open, bake as compileScene, decision as choose } from './wasm/microlands.js';

let ready;
export async function createRenderer(canvas) {
  await initialize();
  const renderer = await open(canvas);
  return {
    load(scene) { renderer.load(JSON.stringify(scene)); },
    draw(frame) { renderer.draw(JSON.stringify(frame)); },
    dispose() { renderer.free(); },
  };
}

export async function packSource(text, priority = 0) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  const sha256 = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
  return { text, priority, sha256 };
}

export async function bake(scene) {
  await initialize();
  return compileScene(JSON.stringify(scene));
}

export async function decision(seed, feature, domain, draw = 0) {
  for (const n of [seed, draw]) {
    if (!Number.isInteger(n) || n < 0 || n > 0xffffffff) throw new RangeError("expected u32");
  }
  await initialize();
  return choose(seed, feature, domain, draw);
}

// Browsers resolve the sibling WASM automatically. Offline tools can supply its bytes.
export async function initialize(bytes) {
  await (ready ??= bytes ? init({ module_or_path: bytes }) : init());
}
