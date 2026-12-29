import { savePicture } from '@map3d/engine';
import { attachOrbit, orbitFrom, orbitPose } from '@map3d/kit';
import { catalogue } from './catalogue.js';
import { studio } from './studio.js';

const labels = [
  'Street tenement', 'Courtyard wing', 'Brick tenement', 'Low slab', 'Tall slab', 'Point tower', 'New apartments',
  'Cube house', 'Extended house', 'Hipped house', 'Residential barn', 'Terrace unit', 'Village house', 'Renewed farmhouse',
  'Threshing barn', 'Cowshed', 'Farm shed', 'Single garage', 'Garage row', 'Retail pavilion', 'Supermarket',
  'School wing', 'Sports hall', 'Workshop', 'Warehouse', 'Office', 'Public building', 'Unclassified',
];
const modal = document.querySelector('dialog'), canvas = modal.querySelector('canvas');
const status = document.querySelector('#status'), list = document.querySelector('section');

function view(entry, width, depth) {
  const height = entry.height ?? entry.wallHeight + entry.roof.height;
  const [x, y] = entry.outer[0];
  const target = [x + width / 2, y + depth / 2, height * 0.43];
  const d = Math.max(0.94 * width + 0.5 * depth, 1.72 * height + 0.76 * depth, 12);
  return orbitFrom({ target, eye: [target[0] - 0.48 * d, target[1] - d, target[2] + 0.67 * d] });
}

async function start() {
  const { buildings, plans, draw, dispose } = await studio(canvas);
  addEventListener('pagehide', e => { if (!e.persisted) dispose(); });
  let orbit, selected, pendingFrame;
  function show(value) {
    orbit = value;
    draw(orbitPose(orbit));
  }
  function scheduleShow(value) {
    orbit = value;
    if (pendingFrame !== undefined) return;
    pendingFrame = requestAnimationFrame(() => {
      pendingFrame = undefined;
      draw(orbitPose(orbit));
    });
  }

  attachOrbit(canvas, { read: () => orbit, write: scheduleShow, limits: { minDistance: 1.5, maxDistance: 160 } });
  document.querySelector('#close').onclick = () => modal.close();
  document.querySelector('#save').onclick = () => {
    show(orbit);
    savePicture(selected + '.png', { canvas }).catch(error => { status.textContent = error.message; });
  };
  // Canvas pixels must be copied before the browser releases the presentation texture.
  const cards = document.createDocumentFragment();
  for (const [i, entry] of buildings.entries()) {
    const [family, , width, depth] = catalogue[i], plan = plans[i];
    if (family !== plan.archetype) throw new Error('Unexpected family for ' + entry.key);
    const card = document.createElement('button');
    const picture = Object.assign(document.createElement('canvas'), { width: canvas.width, height: canvas.height });
    const number = document.createElement('small'), name = document.createElement('strong');
    number.textContent = String(i + 1).padStart(2, '0');
    name.textContent = labels[i];
    card.value = family;
    card.append(picture, number, name);
    cards.append(card);
    const initial = view(entry, width, depth);
    show(initial);
    picture.getContext('2d').drawImage(canvas, 0, 0);
    card.onclick = () => {
      selected = family;
      document.querySelector('#name').textContent = labels[i] + ' · ' + family;
      document.querySelector('#spec').textContent = [width + ' × ' + depth + ' m', plan.levels + (plan.levels === 1 ? ' floor' : ' floors'),
        plan.roof.shape, plan.wallMaterial, plan.roofMaterial].join(' · ');
      modal.showModal();
      show(initial);
    };
  }
  canvas.width = 1920;
  canvas.height = 1080;
  status.textContent = buildings.length + ' families · Lowlands · Summer daylight · Select a building to inspect it';
  list.append(cards);
}

start().catch(e => { status.textContent = e.message || String(e); });
