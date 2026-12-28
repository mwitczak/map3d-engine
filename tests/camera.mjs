import assert from 'node:assert/strict';
import test from 'node:test';
import * as kit from '../kit/index.js';

const DEG = Math.PI / 180;
const near = (actual, expected, slack = 1e-9, note) => {
  const a = [actual].flat(), b = [expected].flat();
  assert.equal(a.length, b.length, note);
  a.forEach((v, i) => assert.ok(Math.abs(v - b[i]) <= slack, `${note ?? 'value'}: ${a} is not near ${b}`));
};
const sub = (a, b) => a.map((v, i) => v - b[i]);
const dot = (a, b) => a.reduce((s, v, i) => s + v * b[i], 0);
const viewport = { width: 1600, height: 900 };

test('focal lengths and angles of view convert both ways', () => {
  near(kit.focalToFov(35) / DEG, 37.85, 0.01);
  near(kit.focalToFov(35, kit.FILM.width) / DEG, 54.43, 0.01);
  near(kit.fovToFocal(kit.focalToFov(50)), 50);
  near(kit.horizontalFov(kit.focalToFov(35), 36 / 24), kit.focalToFov(35, 36));
  near(kit.verticalFov(kit.horizontalFov(0.8, 1.7), 1.7), 0.8);
  near(kit.zoomFov(kit.focalToFov(35), 2), kit.focalToFov(70));
});

test('framing distance keeps a subject the same size through a lens change', () => {
  for (const focal of [19, 35, 85]) {
    const fovY = kit.focalToFov(focal);
    const camera = kit.cameraFrom({ eye: [-kit.framingDistance(fovY, 6), 0, 0], target: [0, 0, 0] }, { fovY });
    near(kit.worldToScreen(camera, viewport, [0, 0, 3]).y, 0, 1e-6);
    near(kit.worldToScreen(camera, viewport, [0, 0, -3]).y, 900, 1e-6);
  }
});

test('one zoom control joins distance, pitch and lens', () => {
  const close = { distance: 10, pitch: 0.2, fovY: 1 }, wide = { distance: 1000, pitch: 1.2, fovY: 0.4 };
  near(Object.values(kit.zoomRange(close, wide, -1)), Object.values(close));
  near(Object.values(kit.zoomRange(close, wide, 2)), Object.values(wide));
  near(Object.values(kit.zoomRange(close, wide, 0.5)), [100, 0.7, 0.7]);
});

test('screen directions match the image: right is right and the top is up', () => {
  const camera = { eye: [0, -10, 0], target: [0, 0, 0], fovY: Math.PI / 2 };
  near(kit.cameraAxes(camera).right, [1, 0, 0]);
  near(kit.screenRay(camera, viewport, [800, 450]).direction, [0, 1, 0]);
  near(kit.screenRay(camera, viewport, [800, 0]).direction, [0, Math.SQRT1_2, Math.SQRT1_2]);
  const east = kit.worldToScreen(camera, viewport, [5, 0, 0]);
  near([east.x, east.y, east.depth], [800 + 225, 450, 10]);
  assert.throws(() => kit.cameraAxes({ eye: [1, 1, 1], target: [1, 1, 1] }), /Invalid camera target/);
  assert.throws(() => kit.cameraAxes({ eye: [0, 0, 5], target: [0, 0, 0] }), /Invalid camera up/);
});

test('projection equals an independent view and perspective matrix', () => {
  const camera = kit.cameraFrom({ eye: [30, -42, 25], target: [4, 6, 2] }, { fovY: 0.7, near: 1, far: 500 });
  const f = 1 / Math.tan(0.35), aspect = 16 / 9;
  const z = sub(camera.eye, camera.target).map((v, _, all) => v / Math.hypot(...all));
  const flat = Math.hypot(z[0], z[1]);
  const x = [-z[1] / flat, z[0] / flat, 0];
  const y = [-z[2] * x[1], z[2] * x[0], z[0] * x[1] - z[1] * x[0]];
  for (const point of [[0, 0, 0], [10, 3, 8], [-5, 20, 1]]) {
    const v = sub(point, camera.eye);
    const w = -dot(v, z);
    const clip = [f / aspect * dot(v, x) / w, f * dot(v, y) / w];
    const seen = kit.worldToScreen(camera, viewport, point);
    near([seen.x, seen.y, seen.depth], [(clip[0] + 1) * 800, (1 - clip[1]) * 450, w], 1e-8);
  }
});

test('ground picking and projection are inverse', () => {
  const camera = kit.cameraFrom(kit.orbitPose({ target: [120, -40, 7], yaw: 2.1, pitch: 0.7, distance: 60 }));
  near(kit.screenToGround(camera, viewport, [800, 450], 7), [120, -40, 7], 1e-9);
  for (const at of [[0, 0], [1600, 900], [333, 610]]) {
    const ground = kit.screenToGround(camera, viewport, at, 3);
    near(ground[2], 3);
    const back = kit.worldToScreen(camera, viewport, ground);
    near([back.x, back.y], at, 1e-6);
  }
});

test('rays that miss the plane and points behind the eye give nothing', () => {
  const camera = { eye: [0, 0, 5], target: [10, 0, 5], fovY: 0.8, near: 1, far: 100 };
  assert.equal(kit.screenToGround(camera, viewport, [800, 450]), undefined, 'horizon');
  assert.equal(kit.screenToGround(camera, viewport, [800, 100]), undefined, 'sky');
  assert.ok(kit.screenToGround(camera, viewport, [800, 800])[0] > 0);
  assert.equal(kit.worldToScreen(camera, viewport, [-3, 0, 5]), undefined);
  assert.equal(kit.worldToScreen(camera, viewport, [50, 0, 5]).visible, true);
  assert.equal(kit.worldToScreen(camera, viewport, [200, 0, 5]).visible, false, 'past the far plane');
  assert.equal(kit.worldToScreen(camera, viewport, [10, 40, 5]).visible, false, 'beside the image');
  near(kit.rayPlane({ origin: [0, 0, 0], direction: [1, 0, 0] }, [4, 9, 9], [-1, 0, 0]), [4, 0, 0]);
});

test('angles take the shorter way round', () => {
  near(kit.wrapAngle(3 * Math.PI / 2), -Math.PI / 2);
  near(kit.wrapAngle(-7), -7 + 2 * Math.PI);
  near(kit.wrapAngle(kit.mixAngle(170 * DEG, -170 * DEG, 0.5)), -Math.PI);
  near(kit.mixAngle(-170 * DEG, 170 * DEG, 0.5), -Math.PI);
  assert.ok(kit.dampAngle(3, -3, 5, 0.1) > 3);
  near(kit.mixPoint([0, 2, 4], [2, 2, 0], 0.25), [0.5, 2, 3]);
});

test('easing and damping are smooth and do not depend on the frame rate', () => {
  near([-1, 0, 0.5, 1, 2].map(kit.ease), [0, 0, 0.5, 1, 1]);
  assert.ok(kit.ease(0.01) < 1e-4);
  const run = (steps, advance, start) => Array.from({ length: steps }).reduce(s => advance(s, 0.5 / steps), start);
  near(run(1, (v, dt) => kit.damp(v, 10, 4, dt), 0), run(97, (v, dt) => kit.damp(v, 10, 4, dt), 0));
  near(kit.damp(3, 10, 4, 0), 3);
  near(kit.damp(3, 10, Infinity, 0.1), 10);
  const spring = (s, dt) => kit.smoothDamp(s, 10, 0.3, dt);
  const one = run(1, spring, { value: 0 }), many = run(97, spring, { value: 0 });
  near([one.value, one.velocity], [many.value, many.velocity], 1e-9);
  let state = { value: 0 }, last = 0;
  for (let i = 0; i < 300; i++) {
    state = spring(state, 1 / 60);
    assert.ok(state.value >= last && state.value <= 10 + 1e-9, 'no overshoot');
    last = state.value;
  }
  near(last, 10, 1e-6);
});

test('orbit places the eye, survives a round trip and looks straight down', () => {
  const orbit = { target: [5, 6, 7], yaw: Math.PI / 2, pitch: 0, distance: 10 };
  near(kit.orbitPose(orbit).eye, [5, 16, 7]);
  const tilted = { target: [1, 2, 3], yaw: -2, pitch: 0.4, distance: 30 };
  const back = kit.orbitFrom(kit.orbitPose(tilted));
  near([...back.target, back.yaw, back.pitch, back.distance], [1, 2, 3, -2, 0.4, 30]);
  near(kit.cameraAxes(kit.orbitPose(tilted)).right, kit.cameraAxes({ ...kit.orbitPose(tilted), up: [0, 0, 1] }).right);
  const down = kit.cameraAxes(kit.orbitPose({ ...tilted, pitch: Math.PI / 2 }));
  near(down.forward, [0, 0, -1]);
  near(down.right, kit.cameraAxes(kit.orbitPose(tilted)).right);
});

test('orbit limits and panning keep the input unchanged', () => {
  const orbit = Object.freeze({ target: Object.freeze([50, -50, 2]), yaw: 7, pitch: -1, distance: 1e6 });
  const limited = kit.limitOrbit(orbit, { minPitch: 0.1, maxDistance: 400, area: { minX: 0, minY: 0, maxX: 10, maxY: 10 } });
  near([...limited.target, limited.yaw, limited.pitch, limited.distance], [10, 0, 2, 7 - 2 * Math.PI, 0.1, 400]);
  const start = { target: [0, 0, 0], yaw: 0.8, pitch: 0.5, distance: 20 };
  const { right, forward } = kit.cameraAxes(kit.orbitPose(start));
  const moved = kit.panOrbit(start, 3, 4).target;
  near(dot(moved, right), 3);
  assert.ok(dot(moved, forward) > 0);
  near(Math.hypot(...moved), 5);
});

test('camera from a pose has every engine field', () => {
  const camera = kit.cameraFrom(kit.orbitPose({ target: [0, 0, 0], yaw: 0, pitch: 0.5, distance: 12 }), { fovY: 0.6 });
  assert.deepEqual(Object.keys(camera).sort(), ['blur', 'eye', 'far', 'focus', 'fovY', 'near', 'target', 'up']);
  near([camera.focus, camera.fovY], [12, 0.6]);
  assert.equal(kit.cameraFrom(camera, { focus: 3 }).focus, 3);
});

test('chase stands behind and above the subject', () => {
  const pose = kit.chasePose({ at: [10, 20, 1], heading: Math.PI / 2 }, { back: 6, height: 2, side: 1, ahead: 3, lift: 1 });
  near(pose.eye, [11, 14, 3]);
  near(pose.target, [10, 23, 2]);
  near(dot(pose.up, sub(pose.target, pose.eye)), 0);
  assert.ok(pose.up[2] > 0);
  const above = kit.chasePose({ at: [0, 0, 0], heading: 0 }, { back: 0, ahead: 0, height: 20 });
  near(kit.cameraAxes(above).right, [0, -1, 0]);
});

test('chase damping matches at different frame rates, also for a moving subject', () => {
  const drive = rate => {
    let state;
    for (let i = 0; i <= rate; i++) {
      const t = i / rate;
      state = kit.chaseStep(state, { at: [25 * t, -4 * t, t], heading: 3 + 0.9 * t }, 1 / rate, { follow: 6, turn: 3 });
    }
    return state;
  };
  const slow = drive(20), fast = drive(144);
  near(slow.pose.eye, fast.pose.eye, 1e-9);
  near(slow.heading, fast.heading, 1e-9);
  assert.ok(25 - slow.at[0] > 3.9 && 25 - slow.at[0] < 25 / 6, 'trails by speed over rate');
});

test('chase starts in place, settles, turns the short way and pauses', () => {
  const first = kit.chaseStep(undefined, { at: [1, 2, 3], heading: 3.1 }, 0.016);
  near(first.at, [1, 2, 3]);
  let state = first;
  let turned = 0;
  for (let i = 0; i < 600; i++) {
    const next = kit.chaseStep(state, { at: [1, 2, 3], heading: -3.1 }, 1 / 60);
    if (i) turned += Math.abs(kit.wrapAngle(next.heading - state.heading));
    state = next;
  }
  assert.ok(turned < 0.1, `turned ${turned}`);
  near(state.heading, -3.1, 1e-6);
  near(kit.chaseStep(first, { at: [9, 9, 9], heading: 0 }, 0).at, [1, 2, 3], 1e-9, 'no time passes');
  near(kit.chaseStep(first, { at: [9, 9, 9], heading: 0 }, 0.1, { follow: Infinity }).at, [9, 9, 9]);
});

test('terrain clearance only ever raises the eye', () => {
  const pose = { eye: [0, 0, 2], target: [10, 0, 0], up: [0, 0, 1] };
  assert.equal(kit.clearTerrain(pose, () => 0), pose);
  const lifted = kit.clearTerrain(pose, x => 5 + x, { clearance: 2 });
  near(lifted.eye, [0, 0, 7]);
  near(dot(lifted.up, sub(lifted.target, lifted.eye)), 0);
  near(kit.clearTerrain(pose, x => 5 + x, { clearance: 2, radius: 3 }).eye, [0, 0, 10]);
  assert.equal(kit.clearTerrain(pose, () => undefined), pose);
  assert.equal(kit.clearTerrain(pose, () => NaN), pose);
  assert.deepEqual(pose.eye, [0, 0, 2]);
});

class Element extends EventTarget {
  style = { touchAction: 'pan-y' };
  clientHeight = 500;
  captured = new Set();
  active = 0;
  addEventListener(...args) { this.active++; super.addEventListener(...args); }
  removeEventListener(...args) { this.active--; super.removeEventListener(...args); }
  setPointerCapture(id) { this.captured.add(id); }
  hasPointerCapture(id) { return this.captured.has(id); }
  releasePointerCapture(id) { this.captured.delete(id); }
  send(type, values = {}) {
    const event = Object.assign(new Event(type, { cancelable: true }), { pointerId: 1, clientX: 0, clientY: 0, buttons: 1, ...values });
    this.dispatchEvent(event);
    return event;
  }
}
function controlled(options) {
  const element = new Element();
  const box = { orbit: { target: [0, 0, 0], yaw: 0, pitch: 0.5, distance: 100 }, writes: 0 };
  const detach = kit.attachOrbit(element, { read: () => box.orbit, write: next => { box.orbit = next; box.writes++; }, ...options });
  return { element, box, detach };
}

test('dragging turns the orbit within its limits', () => {
  const { element, box } = controlled({ limits: { maxPitch: 1 } });
  element.send('pointermove', { clientX: 50 });
  assert.equal(box.writes, 0, 'hovering does nothing');
  element.send('pointerdown', { clientX: 10, clientY: 10 });
  element.send('pointermove', { clientX: 110, clientY: 60 });
  near([box.orbit.yaw, box.orbit.pitch], [-0.6, 0.7]);
  element.send('pointermove', { clientX: 110, clientY: 900 });
  near(box.orbit.pitch, 1);
  element.send('pointerup');
  element.send('pointermove', { clientX: 0 });
  assert.equal(box.writes, 2);
});

test('wheel zoom has the same speed for pixels, lines and pages', () => {
  const { element, box } = controlled({ limits: { minDistance: 20 } });
  assert.ok(element.send('wheel', { deltaY: 160, deltaMode: 0 }).defaultPrevented);
  near(box.orbit.distance, 100 * Math.exp(0.16));
  element.send('wheel', { deltaY: -10, deltaMode: 1 });
  near(box.orbit.distance, 100);
  element.send('wheel', { deltaY: 1, deltaMode: 2 });
  near(box.orbit.distance, 100 * Math.exp(0.5));
  element.send('wheel', { deltaY: -9000, deltaMode: 0 });
  near(box.orbit.distance, 20);
});

test('two fingers zoom by their spread and move the ground', () => {
  const { element, box } = controlled({ fovY: Math.PI / 2 });
  element.send('pointerdown', { pointerId: 1, clientX: 100, clientY: 100 });
  element.send('pointerdown', { pointerId: 2, clientX: 200, clientY: 100 });
  element.send('pointermove', { pointerId: 1, clientX: 50, clientY: 100 });
  element.send('pointermove', { pointerId: 2, clientX: 250, clientY: 100 });
  near(box.orbit.distance, 50);
  near([box.orbit.yaw, box.orbit.pitch], [0, 0.5]);
  element.send('pointerup', { pointerId: 2 });
  element.send('pointermove', { pointerId: 1, clientX: 60, clientY: 100 });
  near(box.orbit.distance, 50, 1e-9, 'one finger left turns only');
  near(box.orbit.yaw, -0.06);
});

test('panning keeps the ground under the pointer', () => {
  const fovY = 0.7;
  const { element, box } = controlled({ fovY });
  const size = { width: 800, height: 500 };
  const camera = () => kit.cameraFrom(kit.orbitPose(box.orbit), { fovY });
  const held = kit.screenToGround(camera(), size, [400, 250]);
  element.send('pointerdown', { clientX: 400, clientY: 250, buttons: 2 });
  element.send('pointermove', { clientX: 440, clientY: 250, buttons: 2 });
  let seen = kit.worldToScreen(camera(), size, held);
  near([seen.x, seen.y], [440, 250], 1e-6);
  element.send('pointermove', { clientX: 440, clientY: 253, buttons: 2 });
  seen = kit.worldToScreen(camera(), size, held);
  near(seen.y, 253, 0.1);
  assert.ok(element.send('contextmenu').defaultPrevented);
  const fixed = controlled({ pan: false });
  fixed.element.send('pointerdown', { buttons: 2 });
  fixed.element.send('pointermove', { clientX: 40, buttons: 2 });
  assert.deepEqual(fixed.box.orbit.target, [0, 0, 0]);
  assert.equal(fixed.element.send('contextmenu').defaultPrevented, false);
});

test('detach removes every listener and restores the element', () => {
  const { element, box, detach } = controlled();
  assert.equal(element.style.touchAction, 'none');
  element.send('pointerdown');
  assert.equal(element.captured.size, 1);
  detach();
  assert.equal(element.active, 0);
  assert.equal(element.captured.size, 0);
  assert.equal(element.style.touchAction, 'pan-y');
  element.send('pointermove', { clientX: 50 });
  element.send('wheel', { deltaY: 100, deltaMode: 0 });
  assert.equal(box.writes, 0);
  assert.throws(() => kit.attachOrbit(element, {}), /read and write/);
});

test('fixed pan speed uses the grip centre for Shift, right drag and two fingers', () => {
  const { element, box, detach } = controlled({
    panSpeed: 0.0012, turnSpeed: 0.005, wheelDelta: e => e.deltaY,
    limits: { area: { minX: -4, maxX: 4, minY: -8, maxY: 8 } },
  });
  element.send('pointerdown');
  element.send('pointermove', { shiftKey: true, clientX: 20, clientY: 10 });
  near(box.orbit.target, [-1.2, -2.4, 0]);
  element.send('pointermove', { buttons: 2, clientX: 40, clientY: 20 });
  near(box.orbit.target, [-2.4, -4.8, 0]);
  element.send('pointerdown', { pointerId: 2, clientX: 140, clientY: 20 });
  element.send('pointermove', { pointerId: 2, clientX: 240, clientY: 20 });
  near(box.orbit.target, [-2.4, -8, 0]);
  near(box.orbit.distance, 50);
  element.send('pointercancel', { pointerId: 2 });
  element.send('pointermove', { clientX: 140, clientY: 20 });
  near(box.orbit.yaw, -0.5);
  element.send('wheel', { deltaY: 10, deltaMode: 1 });
  near(box.orbit.distance, 50 * Math.exp(0.01));
  detach();
});

test('look controls follow the lens, wrap north, clamp pitch and ignore a second finger for turning', () => {
  const element = new Element();
  let view = { heading: 0, pitch: 0, fovY: Math.PI / 2 }, taps = 0;
  const detach = kit.attachLook(element, {
    read: () => view, write: next => { view = next; }, onTap: () => taps++,
    limits: { minPitch: -0.3, maxPitch: 0.4, minFovY: 0.2, maxFovY: Math.PI / 2 },
  });
  element.send('pointerdown');
  element.send('pointerup');
  assert.equal(taps, 1);
  element.send('pointerdown');
  element.send('pointermove', { clientX: 50, clientY: 120 });
  near([view.heading, view.pitch], [2 * Math.PI - 0.2, 0.4]);
  element.send('pointerdown', { pointerId: 2, clientX: 150, clientY: 120 });
  element.send('pointermove', { pointerId: 2, clientX: 250, clientY: 120 });
  near([view.heading, view.pitch, view.fovY], [2 * Math.PI - 0.2, 0.4, Math.PI / 4]);
  element.send('pointerup', { pointerId: 2 });
  element.send('pointerup');
  assert.equal(taps, 1, 'neither drag nor pinch is a tap');
  assert.ok(element.send('wheel', { deltaY: -1e5 }).defaultPrevented);
  near(view.fovY, 0.2);
  element.send('wheel', { deltaY: 1e5 });
  near(view.fovY, Math.PI / 2);
  detach();
  assert.equal(element.active, 0);
  assert.equal(element.style.touchAction, 'pan-y');
});

test('a changing sector can use angular drag and disable input while loading', () => {
  const element = new Element();
  let view = { heading: 1, pitch: 0, fovY: 0.5 }, enabled = false, centre = 1;
  const detach = kit.attachLook(element, {
    read: () => view, write: next => { view = next; }, enabled: () => enabled,
    limits: () => ({ minHeading: centre - 0.1, maxHeading: centre + 0.1 }),
    anglePerPixel: (fovY, height) => fovY / height,
    wheelDelta: e => kit.clamp(e.deltaY, -140, 140),
  });
  element.send('pointerdown');
  element.send('wheel', { deltaY: -10 });
  assert.equal(element.captured.size, 0);
  near(view.fovY, 0.5);
  enabled = true;
  element.send('pointerdown');
  element.send('pointermove', { clientX: 200, clientY: -50 });
  near([view.heading, view.pitch], [0.9, -0.05]);
  centre = 0.7;
  element.send('wheel', { deltaY: 1000 });
  near([view.heading, view.fovY], [0.8, 0.5 * Math.exp(140 * 0.0014)]);
  detach();
  assert.equal(element.captured.size, 0);
});
