import { clamp, mix, wrap } from './shape.js';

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

/** Size of a full 35 mm film frame in millimetres. */
export const FILM = Object.freeze({ width: 36, height: 24 });
/** Field of view in radians for focal length and film size in millimetres. Defaults to vertical. */
export const focalToFov = (focal, size = FILM.height) => 2 * Math.atan(size / (2 * focal));
/** Focal length in millimetres for an angle in radians and film size in millimetres. */
export const fovToFocal = (fov, size = FILM.height) => size / (2 * Math.tan(fov / 2));
/** Angles are in radians. Aspect is width divided by height. */
export const horizontalFov = (fovY, aspect) => 2 * Math.atan(Math.tan(fovY / 2) * aspect);
export const verticalFov = (fovX, aspect) => 2 * Math.atan(Math.tan(fovX / 2) / aspect);
/** Field of view in radians for a zoom factor at a fixed position. */
export const zoomFov = (fov, zoom) => 2 * Math.atan(Math.tan(fov / 2) / zoom);
/** Distance in metres at which the subject fills the image vertically. */
export const framingDistance = (fovY, height) => height / (2 * Math.tan(fovY / 2));
/** Interpolates distance, pitch and field of view from `close` at 0 to `wide` at 1. */
export function zoomRange(close, wide, t) {
  const u = clamp(t);
  return {
    distance: close.distance * (wide.distance / close.distance) ** u,
    pitch: mix(close.pitch, wide.pitch, u),
    fovY: mix(close.fovY, wide.fovY, u),
  };
}

/** Returns orthonormal forward, right and up vectors. */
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

/** Returns undefined for a parallel ray or an intersection behind the origin. */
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

/** Equivalent angle in [−π, π). */
export function wrapAngle(angle) {
  const turned = (angle + Math.PI) % TURN;
  return (turned < 0 ? turned + TURN : turned) - Math.PI;
}
export const mixPoint = (a, b, t) => a.map((v, i) => mix(v, b[i], t));
/** Interpolates angles along the shorter arc. */
export const mixAngle = (a, b, t) => a + wrapAngle(b - a) * t;
/** Both endpoints have zero speed and acceleration. */
export function ease(t) {
  const u = clamp(t);
  return u * u * u * (u * (u * 6 - 15) + 10);
}
/** Move a value toward a goal by the share `1 - exp(-rate * dt)`. Two short steps equal one long step. */
export const damp = (value, goal, rate, dt) => mix(goal, value, Math.exp(-rate * Math.max(0, dt)));
export const dampAngle = (value, goal, rate, dt) => value + wrapAngle(goal - value) * (1 - Math.exp(-rate * Math.max(0, dt)));
/** Critically damped spring with an approximate delay of `time` seconds. */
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

function levelUp(eye, target, fallback = [0, 1, 0]) {
  const [x, y, z] = sum(target, eye, -1);
  const flat = Math.hypot(x, y);
  if (flat <= 1e-3 * Math.abs(z)) return [...fallback];
  const length = Math.hypot(flat, z);
  return [-x / flat * z / length, -y / flat * z / length, flat / length];
}

/** Focus defaults to the camera target. */
export function cameraFrom({ eye, target, up = UP }, { fovY = 0.75, near = 0.5, far = 9000, focus, blur = 0 } = {}) {
  return {
    eye: [...eye], target: [...target], up: [...up], fovY, near, far,
    focus: focus ?? Math.hypot(...sum(target, eye, -1)), blur,
  };
}

/** Yaw points from the target to the eye. Pitch is the angle above the ground. */
export function orbitPose({ target, yaw, pitch, distance }) {
  const c = Math.cos(yaw), s = Math.sin(yaw), flat = Math.cos(pitch), high = Math.sin(pitch);
  return {
    eye: sum(target, [c * flat, s * flat, high], distance),
    target: [...target],
    up: [-c * high, -s * high, flat],
  };
}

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

function gap(before, moved, rate, dt) {
  if (dt <= 0 || rate <= 0) return before + moved;
  const steady = moved / dt / rate;
  return steady + (before - steady) * Math.exp(-rate * dt);
}

/** Pass the previous result as state or omit it after a jump. Follow and turn rates are per second. */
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

/** Maintains clearance in metres at the eye and eight points at `radius`. Ignores nonfinite heights. */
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

function gestures(element, {
  read, write, enabled = () => true, wheelDelta, zoomSpeed, onTap,
}, motion, pan = false) {
  if (typeof read !== 'function' || typeof write !== 'function') throw new TypeError('Expected read and write functions');
  const pointers = new Map();
  let tap;
  const height = () => element.clientHeight || 800;
  const grip = () => {
    let x = 0, y = 0, spread = 0;
    for (const p of pointers.values()) { x += p.x / pointers.size; y += p.y / pointers.size; }
    for (const p of pointers.values()) spread += Math.hypot(p.x - x, p.y - y) / pointers.size;
    return { x, y, spread };
  };
  const listeners = {
    pointerdown(event) {
      if (!enabled()) return;
      tap = onTap && !pointers.size ? [event.clientX, event.clientY] : undefined;
      pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
      element.setPointerCapture?.(event.pointerId);
    },
    pointermove(event) {
      const point = pointers.get(event.pointerId);
      if (!point || !enabled()) return;
      if (tap && Math.hypot(event.clientX - tap[0], event.clientY - tap[1]) > 5) tap = undefined;
      const before = grip();
      point.x = event.clientX;
      point.y = event.clientY;
      const after = grip();
      const dx = after.x - before.x, dy = after.y - before.y;
      const multiple = pointers.size > 1;
      const zoom = before.spread > 0 && after.spread > 0 ? before.spread / after.spread : 1;
      const move = pan && (multiple || event.shiftKey || (event.buttons & 2));
      write(motion(read(), { dx, dy, zoom, multiple, move, height: height() }));
    },
    pointerup(event) {
      if (pointers.delete(event.pointerId) && tap && enabled()) onTap(event);
      tap = undefined;
    },
    pointercancel(event) { pointers.delete(event.pointerId); tap = undefined; },
    lostpointercapture(event) { pointers.delete(event.pointerId); tap = undefined; },
    wheel(event) {
      event.preventDefault();
      if (!enabled()) return;
      // Some browsers report lines or pages instead of pixels.
      const pixels = wheelDelta ? wheelDelta(event) :
        event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? height() : 1);
      write(motion(read(), { dx: 0, dy: 0, zoom: Math.exp(pixels * zoomSpeed), height: height() }));
    },
    contextmenu(event) { if (pan) event.preventDefault(); },
  };
  const { style } = element;
  const touch = style?.touchAction;
  // The browser can cancel the pointer when it starts scrolling.
  if (style) style.touchAction = 'none';
  for (const [type, listener] of Object.entries(listeners)) element.addEventListener(type, listener, { passive: false });
  let attached = true;
  return function detach() {
    if (!attached) return;
    attached = false;
    for (const [type, listener] of Object.entries(listeners)) element.removeEventListener(type, listener);
    for (const id of pointers.keys()) if (element.hasPointerCapture?.(id)) element.releasePointerCapture(id);
    pointers.clear();
    if (style && style.touchAction === 'none') style.touchAction = touch;
  };
}

/** Pointer, wheel and touch input update the caller's orbit. */
export function attachOrbit(element, {
  limits, turnSpeed = 0.006, pitchSpeed = 0.004, zoomSpeed = 0.001, pan = true, panSpeed, fovY = 0.75, ...input
}) {
  return gestures(element, { ...input, zoomSpeed }, (orbit, { dx, dy, zoom, multiple, move, height }) => {
    if (move) {
      const metres = orbit.distance * (panSpeed ?? 2 * Math.tan(fovY / 2) / height);
      const slope = panSpeed == null ? Math.max(0.2, Math.sin(orbit.pitch)) : 1;
      orbit = panOrbit(orbit, -dx * metres, dy * metres / slope);
    } else if (!multiple) {
      orbit = { ...orbit, yaw: orbit.yaw - dx * turnSpeed, pitch: orbit.pitch + dy * pitchSpeed };
    }
    return limitOrbit({ ...orbit, distance: orbit.distance * zoom }, limits);
  }, pan);
}

/**
 * Radians from a fixed eye, clockwise for heading and upward for pitch.
 * Pinching changes only the vertical field of view.
 */
export function attachLook(element, {
  limits = {}, zoomSpeed = 0.0014, anglePerPixel = (fovY, height) => 2 * Math.tan(fovY / 2) / height, ...input
}) {
  return gestures(element, { ...input, zoomSpeed }, ({ heading, pitch, fovY }, { dx, dy, zoom, multiple, height }) => {
    const { minHeading, maxHeading, minPitch = -Math.PI / 2, maxPitch = Math.PI / 2,
      minFovY = 0.01, maxFovY = Math.PI - 0.01 } = typeof limits === 'function' ? limits() : limits;
    const scale = multiple ? 0 : anglePerPixel(fovY, height);
    const turn = heading - dx * scale;
    return {
      heading: minHeading === undefined && maxHeading === undefined ? wrap(turn) :
        clamp(turn, minHeading ?? -Infinity, maxHeading ?? Infinity),
      pitch: clamp(pitch + dy * scale, minPitch, maxPitch),
      fovY: clamp(fovY * zoom, minFovY, maxFovY),
    };
  });
}
