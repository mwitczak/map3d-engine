import type { Frame, Scene } from '@microlands/sdk';

async function readJson(path: string) {
  const response = await fetch(path);
  if (!response.ok) throw new Error(`${path} returned HTTP ${response.status}`);
  return response.json();
}

const output = document.querySelector('output')!;
try {
  if (!('gpu' in navigator)) throw new Error('WebGPU is unavailable in this browser.');
  const { createRenderer } = await import('@microlands/sdk');
  const scene: Scene = await readJson('./hello.json');
  const frame: Frame = await readJson('./frame.json');
  const renderer = await createRenderer(document.querySelector('canvas')!, {
    onDeviceLost(error) { output.value = error.message; },
  });
  window.addEventListener('pagehide', event => {
    if (!event.persisted) renderer.dispose();
  });
  renderer.load(scene);
  output.value = renderer.draw(frame) ? 'WebGPU' : 'Frame skipped. Reload to retry.';
} catch (error) {
  output.value = String(error);
}
