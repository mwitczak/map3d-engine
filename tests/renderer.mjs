// Run from the isolated example server. Use a separate canvas and device.
import { createRenderer } from '@microlands/sdk';

function check(value, message) {
  if (!value) throw new Error(message);
}

function rejects(action, expected) {
  try { action(); } catch (error) {
    check(expected.test(String(error)), String(error));
    return;
  }
  throw new Error('Expected ' + expected);
}

const scene = await (await fetch('./hello.json')).json();
const frame = await (await fetch('./frame.json')).json();
const canvas = document.createElement('canvas');
canvas.width = 0;
canvas.height = 540;
const losses = [];
const options = { onDeviceLost: error => losses.push(error) };
const renderer = await createRenderer(canvas, options);
const context = canvas.getContext('webgpu');
try {
  renderer.load(scene);
  check(renderer.draw(frame) === false && canvas.width === 0, 'Initial zero width');
  canvas.width = 961;
  check(renderer.draw(frame), 'First presentation');
  canvas.width = 640;
  check(renderer.draw(frame) && canvas.width === 640, 'Positive resize');
  canvas.height = 0;
  check(renderer.draw(frame) === false, 'Suspend without losing the scene');
  canvas.height = 540;
  check(renderer.draw(frame), 'Resume at the same size');
  await createRenderer(canvas).then(
    () => { throw new Error('Expected exclusive canvas ownership'); },
    error => check(/canvas in use/.test(String(error)), String(error)),
  );
  context.unconfigure();
  check(renderer.draw(frame), 'Recover an unconfigured surface');
  const { device } = context.getConfiguration();
  device.destroy();
  await device.lost;
  check(losses.length === 1, 'Expected one device loss notification');
  rejects(() => renderer.draw(frame), /device lost/);
  rejects(() => renderer.load(scene), /device lost/);
} finally {
  renderer.dispose();
  renderer.dispose();
}
rejects(() => renderer.draw(frame), /disposed/);
rejects(() => renderer.load(scene), /disposed/);
const replacement = await createRenderer(canvas, options);
const { device } = context.getConfiguration();
try {
  replacement.load(scene);
  check(replacement.draw(frame), 'Recreate after loss');
} finally {
  replacement.dispose();
}
await device.lost;
check(losses.length === 1 && !context.getConfiguration(), 'Intentional disposal');
console.log('Renderer lifecycle OK');
