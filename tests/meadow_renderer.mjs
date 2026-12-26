// Runs in a browser with WebGPU, on a page that maps @map3d/engine and @map3d/kit and serves the meadow example beside it.
import { createRenderer, packSource } from '@map3d/engine';
import { cameraAt, ground, land, landTiles, plainTiles, plants } from './site.js';

function check(value, message) {
  if (!value) throw new Error(message);
}

const canvas = document.createElement('canvas');
[canvas.width, canvas.height] = [640, 360];
const flat = document.createElement('canvas');
[flat.width, flat.height] = [canvas.width, canvas.height];
const reader = flat.getContext('2d', { willReadFrequently: true });

/** The box around all pixels that differ between two pictures, and how many there are. */
function difference(a, b) {
  const box = [Infinity, Infinity, -Infinity, -Infinity];
  let count = 0;
  for (let i = 0; i < a.length; i += 4) {
    if (a[i] === b[i] && a[i + 1] === b[i + 1] && a[i + 2] === b[i + 2]) continue;
    const x = i / 4 % canvas.width, y = Math.floor(i / 4 / canvas.width);
    count++;
    [box[0], box[1], box[2], box[3]] = [Math.min(box[0], x), Math.min(box[1], y), Math.max(box[2], x), Math.max(box[3], y)];
  }
  return { count, box };
}

const packs = await Promise.all([land, plants].map(pack => packSource(JSON.stringify(pack))));
const dynamics = {
  version: 1, signals: {}, effects: { sky: 1, srgbInput: true, relief: 0.8, crownShading: 0.9, shadowRange: 180, nearShadowRange: 40, groundContact: 0.7 },
  environment: { sunAzimuth: 2.4, sunElevation: 0.6, night: 0, daylight: 1, rain: 0, snow: 0, wetness: 0, seasons: { spring: 0, summer: 1, autumn: 0, winter: 0 }, atmosphere: { fog: 0.08, wind: 0.3, snowCover: 0, sunScale: 1 } },
};
const car = { id: 'car', model: 'car', at: [-60, -59, ground(-60, -59) + 0.07], yaw: -1.5, scale: [1, 1, 1], tint: [1, 1, 1] };

const pictures = {};
for (const samples of [1, 4]) {
  const renderer = await createRenderer(canvas, { samples });
  try {
    const show = (view, moved, blades) => {
      renderer.load({ format: 1, generator: 1, seed: 3, packs, materials: {}, models: {}, tiles: [...landTiles({ middle: [0, 60], reach: 320, blades }), ...plainTiles({ middle: [0, 60], moved })] });
      check(renderer.draw({ tick: 0, seconds: 3, camera: cameraAt(view), actors: [car], dynamics }), 'Draw ' + view);
      reader.drawImage(canvas, 0, 0);
      return reader.getImageData(0, 0, canvas.width, canvas.height).data;
    };
    // From the road, from the meadow at an angle and straight from above.
    for (const view of ['drive', 'edge', 'zenith']) {
      const picture = pictures[view + samples] = show(view);
      check(new Set(new Uint32Array(picture.buffer)).size > 500, `The view ${view} shows the land at ${samples}x`);
      check(difference(picture, show(view)).count === 0, `The view ${view} is the same twice at ${samples}x`);
    }
    // Blades stand by the road and are gone from afar, where the ground alone gives the colour.
    check(difference(pictures['drive' + samples], show('drive', undefined, false)).count > 4000, `Grass grows by the road at ${samples}x`);
    check(difference(pictures['zenith' + samples], show('zenith', undefined, false)).count === 0, `No blade shows from above at ${samples}x`);
    const before = show('lone'), { count, box } = difference(before, show('lone', { lone: [99, 34] }));
    check(count > 200, `A tree that moved by three metres shows at ${samples}x: ${count}`);
    // Its crown stands in the middle of the picture, and nothing far from it and its shadow changes.
    check(box[0] > 60 && box[0] < 320 && box[2] > 320 && box[2] < 460, `Only the tree and its shadow move at ${samples}x: ${box}`);
  } finally {
    const { device } = canvas.getContext('webgpu').getConfiguration();
    renderer.dispose();
    await device.lost;
  }
}
check(difference(pictures.edge1, pictures.edge4).count > 0, 'Four samples smooth edges');
console.log('Meadow OK');
