import init, { open } from './wasm/microlands.js';

let ready;
export async function createRenderer(canvas) {
  await (ready ??= init());
  const renderer = await open(canvas);
  return {
    load(scene) { renderer.load(JSON.stringify(scene)); },
    draw(frame) { renderer.draw(JSON.stringify(frame)); },
    dispose() { renderer.free(); },
  };
}
