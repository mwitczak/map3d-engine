import { clamp, mix } from './shape.js';

const TURN = 2 * Math.PI;
const UP = [0, 0, 1];
const sum = (a, b, k = 1) => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
function unit(v, what) {
  const length = Math.hypot(v[0], v[1], v[2]);
  if (!(length > 1e-9) || length === Infinity) throw new RangeError('Invalid camera ' + what);
  return [v[0] / length, v[1] / length, v[2] / length];
}

// Lens

/** Size of a full 35 mm film frame in millimetres. */
export const FILM = Object.freeze({ width: 36, height: 24 });
/** Angle of view across `size` millimetres of film. The default size gives the vertical angle. */
export const focalToFov = (focal, size = FILM.height) => 2 * Math.atan(size / (2 * focal));
/** Focal length in millimetres that sees an angle across `size` millimetres of film. */
export const fovToFocal = (fov, size = FILM.height) => size / (2 * Math.tan(fov / 2));
/** Horizontal angle of view for a vertical one and the width of the image divided by its height. */
export const horizontalFov = (fovY, aspect) => 2 * Math.atan(Math.tan(fovY / 2) * aspect);
export const verticalFov = (fovX, aspect) => 2 * Math.atan(Math.tan(fovX / 2) / aspect);
/** Angle of view after enlarging the image `zoom` times from the same place. */
export const zoomFov = (fov, zoom) => 2 * Math.atan(Math.tan(fov / 2) / zoom);
/** Distance at which `height` metres fill the image. Use it to keep a subject's size when the lens changes. */
export const framingDistance = (fovY, height) => height / (2 * Math.tan(fovY / 2));
/** One zoom control for distance, pitch and lens together, from `close` at 0 to `wide` at 1. */
export function zoomRange(close, wide, t) {
  const u = clamp(t);
  return {
    distance: close.distance * (wide.distance / close.distance) ** u,
    pitch: mix(close.pitch, wide.pitch, u),
    fovY: mix(close.fovY, wide.fovY, u),
  };
}

// Projection

/** Unit vectors of a camera, matching the image that the engine draws. */
export function cameraAxes({ eye, target, up = UP }) {
  const forward = unit(sum(target, eye, -1), 'target');
  const right = unit(cross(forward, unit(up, 'up')), 'up');
  return { forward, right, up: cross(right, forward) };
}

/** Ray through a point of the image, in pixels from its top left corner. */
export function screenRay(camera, viewport, [x, y]) {
  const { forward, right, up } = cameraAxes(camera);
  const tall = Math.tan(camera.fovY / 2);
  const wide = tall * viewport.width / viewport.height;
  const direction = sum(
    sum(forward, right, (2 * x / viewport.width - 1) * wide),
    up, (1 - 2 * y / viewport.height) * tall,
  );
  return { origin: [...camera.eye], direction: unit(direction, 'ray') };
}

/** Where a ray meets a plane, or undefined if it runs along the plane or away from it. */
export function rayPlane({ origin, direction }, point = [0, 0, 0], normal = UP) {
  const slope = dot(direction, normal);
  if (Math.abs(slope) < 1e-9) return undefined;
  const reach = dot(sum(point, origin, -1), normal) / slope;
  return reach >= 0 ? sum(origin, direction, reach) : undefined;
}

/** Place on level ground under a point of the image, or undefined above the horizon. */
export const screenToGround = (camera, viewport, at, height = 0) =>
  rayPlane(screenRay(camera, viewport, at), [0, 0, height]);

/** Place of a world point in the image, or undefined if it is not in front of the eye. */
export function worldToScreen(camera, viewport, point) {
  const { forward, right, up } = cameraAxes(camera);
  const from = sum(point, camera.eye, -1);
  const depth = dot(from, forward);
  if (!(depth > 0)) return undefined;
  const tall = Math.tan(camera.fovY / 2) * depth;
  const x = (dot(from, right) / (tall * viewport.width / viewport.height) + 1) / 2 * viewport.width;
  const y = (1 - dot(from, up) / tall) / 2 * viewport.height;
  const visible = x >= 0 && x <= viewport.width && y >= 0 && y <= viewport.height &&
    depth >= (camera.near ?? 0) && depth <= (camera.far ?? Infinity);
  return { x, y, depth, visible };
}

// Motion

/** The same angle in [-π, π). */
export function wrapAngle(angle) {
  const turned = (angle + Math.PI) % TURN;
  return (turned < 0 ? turned + TURN : turned) - Math.PI;
}
export const mixPoint = (a, b, t) => a.map((v, i) => mix(v, b[i], t));
/** Blend of two angles along the shorter way round. */
export const mixAngle = (a, b, t) => a + wrapAngle(b - a) * t;
/** Slow start and end, with no jump in speed or acceleration. */
export function ease(t) {
  const u = clamp(t);
  return u * u * u * (u * (u * 6 - 15) + 10);
}
/** Move a value toward a goal by the share `1 - exp(-rate * dt)`. Two short steps equal one long step. */
export const damp = (value, goal, rate, dt) => mix(goal, value, Math.exp(-rate * Math.max(0, dt)));
export const dampAngle = (value, goal, rate, dt) => value + wrapAngle(goal - value) * (1 - Math.exp(-rate * Math.max(0, dt)));
/**
 * Critically damped spring that starts and stops smoothly. `time` is roughly
 * the delay in seconds. The solution is exact, so the frame rate does not change it.
 */
export function smoothDamp({ value, velocity = 0 }, goal, time, dt) {
  const passed = Math.max(0, dt);
  const rate = 2 / Math.max(1e-4, time);
  const offset = value - goal;
  const drive = velocity + rate * offset;
  const left = Math.exp(-rate * passed);
  return {
    value: goal + (offset + drive * passed) * left,
    velocity: (velocity - rate * drive * passed) * left,
  };
}

// Poses

/** Up vector without roll. Keeps `fallback` for a view straight up or down. */
function levelUp(eye, target, fallback = [0, 1, 0]) {
  const [x, y, z] = sum(target, eye, -1);
  const flat = Math.hypot(x, y);
  if (flat <= 1e-3 * Math.abs(z)) return [...fallback];
  const length = Math.hypot(flat, z);
  return [-x / flat * z / length, -y / flat * z / length, flat / length];
}

/** Complete engine camera from a pose and lens. It focuses on the target unless `focus` is given. */
export function cameraFrom({ eye, target, up = UP }, { fovY = 0.75, near = 0.5, far = 9000, focus, blur = 0 } = {}) {
  return {
    eye: [...eye], target: [...target], up: [...up], fovY, near, far,
    focus: focus ?? Math.hypot(...sum(target, eye, -1)), blur,
  };
}

/** Pose of an orbit. `yaw` is the direction from the target to the eye, `pitch` its angle above the ground. */
export function orbitPose({ target, yaw, pitch, distance }) {
  const c = Math.cos(yaw), s = Math.sin(yaw), flat = Math.cos(pitch), high = Math.sin(pitch);
  return {
    eye: sum(target, [c * flat, s * flat, high], distance),
    target: [...target],
    // Perpendicular to the view, so that looking straight down keeps the yaw.
    up: [-c * high, -s * high, flat],
  };
}

/** Orbit that gives an existing pose. */
export function orbitFrom({ eye, target }) {
  const [x, y, z] = sum(eye, target, -1);
  return { target: [...target], yaw: Math.atan2(y, x), pitch: Math.atan2(z, Math.hypot(x, y)), distance: Math.hypot(x, y, z) };
}

/** Keep an orbit within its pitch, distance and optional ground area. */
export function limitOrbit({ target, yaw, pitch, distance }, {
  minPitch = 0.02, maxPitch = Math.PI / 2, minDistance = 1, maxDistance = 5000, area,
} = {}) {
  return {
    target: area
      ? [clamp(target[0], area.minX, area.maxX), clamp(target[1], area.minY, area.maxY), target[2]]
      : [...target],
    yaw: wrapAngle(yaw),
    pitch: clamp(pitch, minPitch, maxPitch),
    distance: clamp(distance, minDistance, maxDistance),
  };
}

/** Move the target over the ground in metres, to the right and away as seen in the image. */
export function panOrbit(orbit, right, away) {
  const c = Math.cos(orbit.yaw), s = Math.sin(orbit.yaw);
  return { ...orbit, target: sum(orbit.target, [-s * right - c * away, c * right - s * away, 0]) };
}

/** Pose behind a subject. A `heading` of zero faces +X and turns toward +Y. */
export function chasePose({ at, heading }, { back = 8, height = 3, side = 0, ahead = 4, lift = 1 } = {}) {
  const c = Math.cos(heading), s = Math.sin(heading);
  const eye = sum(at, [-c * back + s * side, -s * back - c * side, height]);
  const target = sum(at, [c * ahead, s * ahead, lift]);
  return { eye, target, up: levelUp(eye, target, [c, s, 0]) };
}

/** Remaining gap to a goal that moved evenly by `moved` during `dt`, for exponential damping. */
function gap(before, moved, rate, dt) {
  if (dt <= 0 || rate <= 0) return before + moved;
  const steady = moved / dt / rate;
  return steady + (before - steady) * Math.exp(-rate * dt);
}

/**
 * Advance a damped chase. Pass the returned state to the next call, and
 * undefined to start or after a jump. `follow` and `turn` are rates per second.
 */
export function chaseStep(state, { at, heading }, dt, options = {}) {
  const { follow = 10, turn = 5 } = options;
  const next = { goal: { at: [...at], heading }, at: [...at], heading: wrapAngle(heading) };
  if (state) {
    const { goal } = state;
    next.at = at.map((v, i) => v - gap(goal.at[i] - state.at[i], v - goal.at[i], follow, dt));
    next.heading = wrapAngle(heading - gap(wrapAngle(goal.heading - state.heading), wrapAngle(heading - goal.heading), turn, dt));
  }
  return { ...next, pose: chasePose(next, options) };
}

/**
 * Raise the eye to at least `clearance` metres above the ground. `radius` also
 * checks eight places around the eye. Places without a finite height are ignored.
 */
export function clearTerrain(pose, height, { clearance = 1.5, radius = 0 } = {}) {
  const [x, y, z] = pose.eye;
  let floor = -Infinity;
  const probe = (px, py) => {
    const ground = height(px, py);
    if (Number.isFinite(ground)) floor = Math.max(floor, ground);
  };
  probe(x, y);
  if (radius > 0) for (let i = 0; i < 8; i++) probe(x + Math.cos(i * TURN / 8) * radius, y + Math.sin(i * TURN / 8) * radius);
  if (z >= floor + clearance) return pose;
  const eye = [x, y, floor + clearance];
  return { ...pose, eye, up: levelUp(eye, pose.target, pose.up) };
}

// Input

/**
 * Drive an orbit with a pointer, wheel or two fingers. The caller owns the
 * orbit: `read` returns it and `write` receives the changed one. Returns a
 * function that removes every listener.
 */
export function attachOrbit(element, {
  read, write, limits, turnSpeed = 0.006, pitchSpeed = 0.004, zoomSpeed = 0.001, pan = true, fovY = 0.75,
}) {
  if (typeof read !== 'function' || typeof write !== 'function') throw new TypeError('Expected read and write functions');
  const pointers = new Map();
  const change = orbit => write(limitOrbit(orbit, limits));
  const height = () => element.clientHeight || 800;
  /** Middle of the pointers and their distance from it. */
  const grip = () => {
    let x = 0, y = 0, spread = 0;
    for (const p of pointers.values()) { x += p.x / pointers.size; y += p.y / pointers.size; }
    for (const p of pointers.values()) spread += Math.hypot(p.x - x, p.y - y) / pointers.size;
    return { x, y, spread };
  };
  const listeners = {
    pointerdown(event) {
      pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
      element.setPointerCapture?.(event.pointerId);
    },
    pointermove(event) {
      const point = pointers.get(event.pointerId);
      if (!point) return;
      const before = grip();
      point.x = event.clientX;
      point.y = event.clientY;
      const after = grip();
      const dx = after.x - before.x, dy = after.y - before.y;
      let orbit = read();
      if (pan && (pointers.size > 1 || event.shiftKey || (event.buttons & 2))) {
        const metres = 2 * orbit.distance * Math.tan(fovY / 2) / height();
        orbit = panOrbit(orbit, -dx * metres, dy * metres / Math.max(0.2, Math.sin(orbit.pitch)));
      } else if (pointers.size === 1) {
        orbit = { ...orbit, yaw: orbit.yaw - dx * turnSpeed, pitch: orbit.pitch + dy * pitchSpeed };
      }
      if (before.spread > 0 && after.spread > 0) orbit = { ...orbit, distance: orbit.distance * before.spread / after.spread };
      change(orbit);
    },
    pointerup(event) { pointers.delete(event.pointerId); },
    pointercancel(event) { pointers.delete(event.pointerId); },
    lostpointercapture(event) { pointers.delete(event.pointerId); },
    wheel(event) {
      event.preventDefault();
      // Some browsers report lines or pages instead of pixels.
      const pixels = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? height() : 1);
      const orbit = read();
      change({ ...orbit, distance: orbit.distance * Math.exp(pixels * zoomSpeed) });
    },
    contextmenu(event) { if (pan) event.preventDefault(); },
  };
  const { style } = element;
  const touch = style?.touchAction;
  // Otherwise the browser scrolls the page and cancels the pointer.
  if (style) style.touchAction = 'none';
  for (const [type, listener] of Object.entries(listeners)) element.addEventListener(type, listener, { passive: false });
  return function detach() {
    for (const [type, listener] of Object.entries(listeners)) element.removeEventListener(type, listener);
    for (const id of pointers.keys()) if (element.hasPointerCapture?.(id)) element.releasePointerCapture(id);
    pointers.clear();
    if (style && style.touchAction === 'none') style.touchAction = touch;
  };
}
