export { sceneAt, stageFrame as frame } from '@map3d/kit';

/** Birds that circle in a wedge, unless it is dark or raining hard. */
export function flock(time, now, { x = 0, y = 0, radius, height }) {
  if (now.day < 0.3 || now.environment.rain > 0.9) return [];
  return Array.from({ length: 9 }, (_, i) => {
    const a = time * 0.06 + 0.5;
    const side = (i % 2 ? 1 : -1) * Math.ceil(i / 2);
    const flap = Math.abs(1 + 2.4 * Math.sin(time * 7 + i));
    const at = [x + Math.cos(a) * radius - side * 3, y + Math.sin(a) * radius - Math.abs(side) * 3, height + Math.sin(time * 0.6 + i)];
    return { id: 'bird/' + i, model: 'bird', at, yaw: a, scale: [1.3, 1.3, Math.max(0.1, flap)], tint: [1, 1, 1] };
  });
}
