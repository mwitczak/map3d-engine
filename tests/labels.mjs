import assert from 'node:assert/strict';
import test from 'node:test';
import {
  labelSegment, labelSegments, labelsOverlap, layoutLabels, projectPath, projectPoint, random, readableAngle, viewProjection,
} from '../kit/index.js';

const screen = { width: 800, height: 400 };
/** Looks along +Y from the origin. With this angle a point at distance d shows 200 / d pixels per metre. */
const camera = { eye: [0, 0, 0], target: [0, 10, 0], up: [0, 0, 1], fovY: Math.PI / 2, near: 1, far: 101 };
const ahead = viewProjection(camera, 2);
const close = (a, b, message, within = 1e-6) => assert.ok(Math.abs(a - b) < within, `${message}: ${a} is not ${b}`);
/** A line that is already on the screen, all at one distance. */
const flat = points => [points.map(([x, y], at) => ({ x, y, depth: 0.5, w: 10, at }))];

test('known points land on known pixels', () => {
  for (const [point, x, y] of [
    [[0, 10, 0], 400, 200], [[5, 10, 0], 500, 200], [[0, 10, 5], 400, 100], [[-10, 20, -10], 300, 300], [[40, 40, 0], 600, 200],
  ]) {
    const p = projectPoint(ahead, point, screen);
    close(p.x, x, `x of ${point}`);
    close(p.y, y, `y of ${point}`);
    close(p.w, point[1], `distance of ${point}`);
  }
  close(projectPoint(ahead, [0, 1, 0], screen).depth, 0, 'near');
  close(projectPoint(ahead, [0, 100.999999, 0], screen).depth, 1, 'far');
});

test('a tilted camera keeps its target in the middle and up on top', () => {
  const m = viewProjection({ eye: [130, -40, 90], target: [100, 20, 5], fovY: 0.7, near: 0.5, far: 900 }, 2);
  const p = projectPoint(m, [100, 20, 5], screen), above = projectPoint(m, [100, 20, 15], screen);
  close(p.x, 400, 'x');
  close(p.y, 200, 'y');
  close(p.w, Math.hypot(30, 60, 85), 'distance');
  close(above.x, 400, 'x above');
  assert.ok(above.y < p.y);
  // The camera looks to the north west, so its right hand is to the north east.
  assert.ok(projectPoint(m, [110, 25, 5], screen).x > 400);
});

test('points behind the camera, outside the depth range or off the screen have no place', () => {
  for (const point of [[0, -10, 0], [3, -10, 2], [0, 0, 0], [0, 0.9, 0], [0, 102, 0], [21, 10, 0], [0, 10, -11], [NaN, 10, 0]])
    assert.equal(projectPoint(ahead, point, screen), undefined, `${point}`);
  close(projectPoint(ahead, [21, 10, 0], screen, 30).x, 820, 'within the margin');
  assert.equal(projectPoint(ahead, [22, 10, 0], screen, 30), undefined);
  close(projectPoint(ahead, [500, 10, 0], screen, Infinity).x, 10400, 'any margin');
  for (const point of [[0, -10, 0], [0, 0, 0]]) assert.equal(projectPoint(ahead, point, screen, Infinity), undefined);
});

test('a line that passes the camera is cut at the near plane', () => {
  const [run, ...rest] = projectPath(ahead, [[2, -9, 0], [2, 11, 0]], screen, Infinity);
  assert.equal(rest.length, 0);
  assert.equal(run.length, 2);
  close(run[0].w, 1, 'near plane');
  close(run[0].x, 800, 'x at the near plane');
  close(run[0].at, 0.5, 'half of the segment');
  close(run[1].x, 400 + 400 / 11, 'far end');
  // The reverse line is cut in the same place.
  const [back] = projectPath(ahead, [[2, 11, 0], [2, -9, 0]], screen, Infinity);
  close(back[1].x, 800, 'reversed');
  close(back[1].at, 0.5, 'reversed place');
  assert.deepEqual(projectPath(ahead, [[2, -9, 0], [2, -1, 0]], screen, Infinity), []);
});

test('lines are cut at the sides of the screen and split into runs', () => {
  const [run] = projectPath(ahead, [[-100, 10, 0], [100, 10, 0]], screen);
  close(run[0].x, 0, 'left');
  close(run[1].x, 800, 'right');
  close(run[0].at, 0.4, 'left place');
  const [wide] = projectPath(ahead, [[-100, 10, 0], [100, 10, 0]], screen, 50);
  close(wide[0].x, -50, 'left margin');
  close(wide[1].x, 850, 'right margin');
  // Out on the right and back in again.
  const runs = projectPath(ahead, [[0, 10, 0], [10, 10, 0], [40, 10, 0], [40, 10, 2], [10, 10, 2], [0, 10, 2]], screen);
  assert.deepEqual(runs.map(r => r.length), [3, 3]);
  close(runs[0].at(-1).x, 800, 'leaves');
  close(runs[1][0].x, 800, 'returns');
  // Both ends are off the screen but the middle is not.
  assert.equal(projectPath(ahead, [[-30, 10, 0], [30, 10, 0]], screen).length, 1);
  // Both ends are off different sides and the line misses the corner.
  assert.deepEqual(projectPath(ahead, [[-30, 10, 0], [0, 10, 30]], screen), []);
  // A broken point leaves a gap.
  assert.equal(projectPath(ahead, [[0, 10, 0], [1, 10, 0], [NaN, 10, 0], [2, 10, 0], [3, 10, 0]], screen).length, 2);
  assert.deepEqual(projectPath(ahead, [], screen), []);
  assert.deepEqual(projectPath(ahead, [[0, 10, 0]], screen), []);
});

test('every point of a cut line lies on the screen and on the line', () => {
  const next = random(5), matrix = viewProjection({ eye: [0, -30, 25], target: [0, 20, 0], fovY: 0.9, near: 0.5, far: 200 }, 2);
  let cuts = 0;
  for (let n = 0; n < 300; n++) {
    const line = Array.from({ length: 5 }, () => [(next() - 0.5) * 200, (next() - 0.5) * 200, (next() - 0.5) * 40]);
    for (const run of projectPath(matrix, line, screen)) for (const p of run) {
      assert.ok(p.x > -1e-6 && p.x < 800 + 1e-6 && p.y > -1e-6 && p.y < 400 + 1e-6 && p.depth > -1e-6 && p.depth < 1 + 1e-6);
      const i = Math.min(3, Math.floor(p.at)), t = p.at - i;
      const back = projectPoint(matrix, line[i].map((v, k) => v + (line[i + 1][k] - v) * t), screen, 1);
      close(back.x, p.x, 'x', 1e-4);
      close(back.y, p.y, 'y', 1e-4);
      if (t > 0 && t < 1) cuts++;
    }
  }
  assert.ok(cuts > 100);
});

test('angles never turn text upside down', () => {
  const half = Math.PI / 2;
  assert.equal(readableAngle(half), half);
  assert.equal(readableAngle(-half), half);
  close(readableAngle(Math.PI), 0, 'half a turn');
  close(readableAngle(3), 3 - Math.PI, 'to the left');
  for (let a = -10; a <= 10; a += 0.01) {
    const r = readableAngle(a);
    assert.ok(r > -half && r <= half, `${a} gives ${r}`);
    close(Math.abs(Math.sin(a - r)), 0, `same slope for ${a}`);
  }
});

test('street names follow the street and read the same in both directions', () => {
  for (let degrees = 0; degrees < 360; degrees += 15) {
    const a = degrees * Math.PI / 180, at = s => [400 + s * Math.cos(a), 200 + s * Math.sin(a)];
    const p = labelSegment(flat([at(-100), at(0), at(100)]), { width: 80, height: 12 });
    assert.ok(p.angle > -Math.PI / 2 && p.angle <= Math.PI / 2, `${degrees}`);
    close(Math.abs(Math.sin(p.angle - a)), 0, `slope at ${degrees}`);
    close(p.x, 400, 'middle');
    close(p.y, 200, 'middle');
    close(p.at, 1, 'place on the line');
  }
});

test('the text goes on a straight part that is long enough', () => {
  // A zigzag, a straight part of just over the width of the text, and another zigzag.
  const line = [[0, 100], [30, 140], [60, 100], [90, 140], [120, 100], [222, 100], [252, 140], [282, 100], [312, 140], [342, 100]];
  const p = labelSegment(flat(line), { width: 100, height: 12 });
  close(p.angle, 0, 'level', 0.1);
  close(p.x, 171, 'on the straight part', 4);
  assert.ok(p.at > 4 && p.at < 5 && p.bend <= 6);
  assert.equal(labelSegment(flat(line), { width: 160, height: 12 }), undefined, 'no part is long enough');
  assert.equal(labelSegment(flat([[0, 0], [99, 0]]), { width: 100, height: 12 }), undefined, 'shorter than the text');
  assert.ok(labelSegment(flat([[0, 0], [100, 0]]), { width: 100, height: 12 }), 'exactly as long as the text');
  // There and back is long enough only along the line.
  assert.equal(labelSegment(flat([[0, 0], [60, 0], [0, 0]]), { width: 100, height: 12 }), undefined);
  assert.equal(labelSegment(flat([[5, 5], [5, 5]]), { width: 10, height: 5 }), undefined);
  assert.deepEqual(labelSegments([], { width: 10, height: 5 }), []);
  assert.throws(() => labelSegment([], { width: 0, height: 5 }), RangeError);
});

test('a gentle curve carries text through its middle and a sharp one does not', () => {
  const arc = radius => flat(Array.from({ length: 41 }, (_, i) => {
    const a = -Math.PI / 2 + (i - 20) / 20 * 60 / radius;
    return [400 + radius * Math.cos(a), 200 + radius + radius * Math.sin(a)];
  }));
  const p = labelSegment(arc(300), { width: 100, height: 14 });
  close(p.angle, 0, 'level at the top', 1e-6);
  close(p.x, 400, 'top');
  // The rise of the arc over the text is shared between both sides.
  const rise = 300 * (1 - Math.cos(50 / 300));
  close(p.y, 200 + rise / 2, 'between top and ends', 0.05);
  close(p.bend, rise / 2, 'bend', 0.05);
  assert.equal(labelSegment(arc(60), { width: 100, height: 14 }), undefined);
});

test('slope and focus steer the choice and places keep apart', () => {
  const corner = flat([[100, 390], [100, 100], [390, 100]]);
  close(labelSegment(corner, { width: 80, height: 12 }).angle, 0, 'level text wins');
  close(labelSegment(corner, { width: 80, height: 12, focus: [100, 300] }).angle, Math.PI / 2, 'focus wins');
  close(labelSegment(corner, { width: 80, height: 12, focus: [100, 300], slope: 1 }).angle, 0, 'too steep');
  const places = labelSegments(flat([[0, 50], [700, 50]]), { width: 100, height: 12, limit: 5 });
  assert.equal(places.length, 5);
  places.forEach((a, i) => places.slice(i + 1).forEach(b => assert.ok(Math.abs(a.x - b.x) >= 50)));
  assert.ok(places.every((p, i) => i === 0 || p.cost >= places[i - 1].cost));
});

test('a name stays at its place in the world while the camera moves', () => {
  const street = [[-30, 12, -3], [-5, 14, -3], [25, 18, -3], [60, 40, -3]];
  const options = { width: 90, height: 14 };
  const view = x => projectPath(viewProjection({ ...camera, eye: [x, 0, 0], target: [x, 10, 0] }, 2), street, screen);
  let previous = labelSegment(view(0), options);
  const first = previous.at;
  for (let x = 0.2; x <= 3; x += 0.2) {
    previous = labelSegment(view(x), { ...options, previous });
    close(previous.at, first, `at ${x}`, 1e-6);
  }
  // A place that has left the screen is given up.
  const gone = labelSegment(view(45), { ...options, previous });
  assert.ok(gone && Math.abs(gone.at - first) > 0.1);
});

test('turned boxes overlap only where they really meet', () => {
  const box = (x, y, angle = 0, width = 100, height = 10) => ({ x, y, angle, width, height });
  assert.ok(labelsOverlap(box(0, 0), box(99, 0)));
  assert.ok(!labelsOverlap(box(0, 0), box(100, 0)), 'touching');
  assert.ok(labelsOverlap(box(0, 0), box(101, 0), 2), 'gap');
  assert.ok(labelsOverlap(box(0, 0), box(0, 0, Math.PI / 2)), 'a cross');
  // Parallel diagonal streets: the upright boxes around them overlap, the texts do not.
  assert.ok(!labelsOverlap(box(0, 0, Math.PI / 4), box(20, 0, Math.PI / 4)));
  assert.ok(labelsOverlap(box(0, 0, Math.PI / 4), box(12, 0, Math.PI / 4)));
  // Compare with points sampled over both boxes.
  const next = random(9);
  const holds = (b, x, y) => {
    const c = Math.cos(b.angle), s = Math.sin(b.angle), dx = x - b.x, dy = y - b.y;
    return Math.abs(dx * c + dy * s) < b.width / 2 && Math.abs(dy * c - dx * s) < b.height / 2;
  };
  let met = 0;
  for (let n = 0; n < 400; n++) {
    const [a, b] = [0, 1].map(() => box(next() * 80, next() * 80, (next() - 0.5) * Math.PI, 20 + next() * 60, 8 + next() * 20));
    let shared = false;
    for (let i = 0; i <= 40 && !shared; i++) for (let j = 0; j <= 20 && !shared; j++) {
      const u = (i / 40 - 0.5) * a.width * 0.999, v = (j / 20 - 0.5) * a.height * 0.999;
      shared = holds(b, a.x + u * Math.cos(a.angle) - v * Math.sin(a.angle), a.y + u * Math.sin(a.angle) + v * Math.cos(a.angle));
    }
    if (shared) { met++; assert.ok(labelsOverlap(a, b), 'a shared point'); }
    assert.equal(labelsOverlap(a, b), labelsOverlap(b, a));
    // Boxes that reach well into each other share one of the samples.
    if (labelsOverlap(a, b, -4)) assert.ok(shared, 'a deep overlap');
  }
  assert.ok(met > 50 && met < 350);
});

const label = (id, x, y, extra) => ({ id, width: 60, height: 12, places: [{ x, y }], ...extra });

test('higher priority wins and equal priority keeps the order of the input', () => {
  const ids = (labels, options) => layoutLabels(labels, options).map(l => l.id);
  assert.deepEqual(ids([label('street', 100, 100), label('district', 110, 100, { priority: 5 }), label('point', 300, 100)]), ['district', 'point']);
  assert.deepEqual(ids([label('a', 100, 100), label('b', 110, 100)]), ['a']);
  assert.deepEqual(ids([label('b', 110, 100), label('a', 100, 100)]), ['b']);
  // The label of the last frame stays, but not against a higher priority.
  assert.deepEqual(ids([label('a', 100, 100), label('b', 110, 100)], { previous: ['b'] }), ['b']);
  assert.deepEqual(ids([label('a', 100, 100, { priority: 1 }), label('b', 110, 100)], { previous: new Set(['b']) }), ['a']);
  // One name from two tiles shows once.
  assert.deepEqual(ids([label('a', 100, 100), label('a', 300, 100)]), ['a']);
  assert.deepEqual(ids([]), []);
});

test('a label moves to its next free place or is left out', () => {
  const moved = { places: [{ x: 100, y: 100 }, { x: 110, y: 104 }, { x: 100, y: 120 }] };
  const [, second, third] = layoutLabels([label('a', 100, 100, { priority: 1 }), label('b', 0, 0, moved), label('c', 0, 0, moved)]);
  assert.deepEqual(second, { id: 'b', x: 100, y: 120, angle: 0, width: 60, height: 12, place: 2 });
  assert.equal(third, undefined);
  // Controls and the edge of the screen are kept free as well.
  const blocked = [{ x: 100, y: 100, width: 50, height: 50 }];
  assert.deepEqual(layoutLabels([label('a', 100, 100)], { blocked }), []);
  assert.deepEqual(layoutLabels([label('a', 29, 100), label('b', 200, 395), label('c', 770, 6)], { viewport: screen }).map(l => l.id), ['c']);
  assert.deepEqual(layoutLabels([label('a', NaN, 100), label('b', 100, 100)]).map(l => l.id), ['b']);
  // A place that is turned needs more room towards the edge.
  assert.deepEqual(layoutLabels([label('a', 0, 0, { places: [{ x: 400, y: 20, angle: 1.5 }] })], { viewport: screen }), []);
});

test('a crowded map gives the same layout every time and no overlaps', () => {
  const make = () => {
    const next = random(3);
    return Array.from({ length: 300 }, (_, i) => ({
      id: `n${i}`, width: 40 + next() * 80, height: 12, priority: Math.floor(next() * 3),
      places: Array.from({ length: 3 }, () => ({ x: next() * 800, y: next() * 400, angle: readableAngle(next() * 6) })),
    }));
  };
  const labels = make(), before = structuredClone(labels), options = { viewport: screen, gap: 3 };
  const placed = layoutLabels(labels, options);
  assert.deepEqual(labels, before, 'the input is left alone');
  assert.deepEqual(layoutLabels(make(), options), placed);
  assert.ok(placed.length > 20 && placed.length < 300);
  placed.forEach((a, i) => placed.slice(i + 1).forEach(b => assert.ok(!labelsOverlap(a, b, 3))));
  // Each label that is missing would meet one of at least its own priority in every place.
  const priority = new Map(labels.map(l => [l.id, l.priority])), ids = new Set(placed.map(l => l.id));
  for (const l of labels) if (!ids.has(l.id)) for (const p of l.places) {
    const box = { ...p, width: l.width, height: l.height };
    const edge = !layoutLabels([{ ...l, places: [p] }], { viewport: screen }).length;
    assert.ok(edge || placed.some(o => priority.get(o.id) >= l.priority && labelsOverlap(box, o, 3)), l.id);
  }
});

test('streets, districts and points of one scene lay out together', () => {
  const matrix = viewProjection({ eye: [0, -60, 60], target: [0, 20, 0], fovY: 0.8, near: 0.5, far: 500 }, 2);
  const main = Array.from({ length: 30 }, (_, i) => [-60 + i * 4, 10 + 3 * Math.sin(i / 6), 0]);
  const side = [[0, -100, 0], [2, 0, 0], [4, 60, 0]];
  const street = (id, line, priority) => ({
    id, priority, width: 100, height: 14, places: labelSegments(projectPath(matrix, line, screen), { width: 100, height: 14 }),
  });
  const district = projectPoint(matrix, [0, 12, 0], screen);
  const placed = layoutLabels([
    street('main', main, 1), street('side', side, 1), { id: 'district', priority: 2, width: 120, height: 20, places: [district] },
  ], { viewport: screen });
  assert.deepEqual(placed.map(l => l.id), ['district', 'main', 'side']);
  assert.ok(placed[1].place > 0, 'the street gives way to the district');
});
