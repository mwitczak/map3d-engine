import { createRenderer } from '@map3d/engine';

export function check(value, message) {
  if (!value) throw new Error(message);
}

export const makeCanvas = (width, height) => Object.assign(document.createElement('canvas'), { width, height });

export function readPixels(canvas, context = new OffscreenCanvas(canvas.width, canvas.height).getContext('2d')) {
  context.drawImage(canvas, 0, 0);
  return context.getImageData(0, 0, context.canvas.width, context.canvas.height).data;
}

export function pixelReader(canvas) {
  const copy = makeCanvas(canvas.width, canvas.height).getContext('2d', { willReadFrequently: true });
  return () => readPixels(canvas, copy);
}

export async function withRenderer(canvas, options, run) {
  const renderer = await createRenderer(canvas, options);
  const { device } = canvas.getContext('webgpu').getConfiguration();
  try { await run(renderer, device); }
  finally { renderer.dispose(); await device.lost; }
}
