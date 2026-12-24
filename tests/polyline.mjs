import assert from 'node:assert/strict';
import test from 'node:test';
import * as kit from '../kit/index.js';

const near = (a, b, by = 1e-9, what = '') => [a].flat().forEach((v, i) => assert.ok(Math.abs(v - [b].flat()[i]) <= by, `${what} ${a} is not ${b}`));
const gap = (a, b) => Math.hypot(...a.map((v, i) => v - b[i]));
const square = [[0, 0], [10, 0], [10, 10], [0, 10]];
const circle = (r, n = 180) => Array.from({ length: n }, (_, i) => [Math.cos(i / n * Math.PI * 2) * r, Math.sin(i / n * Math.PI * 2) * r]);

test('a line is read by its length and not by its points', () => {
  const line = kit.polyline([[0, 0], [1, 0], [1, 0], [10, 0], [10, 30, 0]]);
  assert.equal(line.length, 40);
  assert.equal(line.points.length, 4, 'doubled points are left out');
  near(line.at(5).at, [5, 0, 0]);
  near(line.at(25).at, [10, 15, 0]);
  near(line.share(0.5).at, line.at(20).at);
  assert.equal(kit.polyline([[0, 0, 0], [3, 0, 4]]).length, 5, 'length counts the rise');
});

test('yaw turns +Y into the direction of travel and pitch raises the nose', () => {
  for (const [to, yaw] of [[[0, 5], 0], [[-5, 0], Math.PI / 2], [[5, 0], -Math.PI / 2], [[3, 3], -Math.PI / 4]]) near(kit.polyline([[0, 0], to]).at(1).yaw, yaw);
  const up = kit.polyline([[0, 0, 0], [0, 3, 3]]).at(1);
  near(up.pitch, Math.PI / 4);
  near(kit.polyline([[0, 0, 3], [0, 3, 0]]).at(1).pitch, -Math.PI / 4);
  for (const end of [[2, 7, 1], [-4, -1, 3], [5, -2, -6]]) {
    const place = kit.polyline([[0, 0, 0], end]).at(1);
    near(Math.hypot(...place.tangent), 1);
    near(kit.aim(place, [0, 1, 0]), place.tangent, 1e-9, 'an actor with this yaw and pitch looks along the line');
  }
});

test('clamp stops, loop starts over and pingpong turns back', () => {
  const line = kit.polyline([[0, 0], [0, 10]]), y = (s, mode) => line.at(s, { mode }).at[1];
  assert.deepEqual([-5, 0, 4, 10, 99].map(s => y(s)), [0, 0, 4, 10, 10]);
  assert.deepEqual([-1, 4, 10, 23].map(s => y(s, 'loop')), [9, 4, 0, 3]);
  assert.deepEqual([-3, 4, 10, 13, 20, 24].map(s => y(s, 'pingpong')), [3, 4, 10, 7, 0, 4]);
  const back = line.at(13, { mode: 'pingpong' });
  assert.ok(back.reversed && !line.at(4, { mode: 'pingpong' }).reversed);
  near(back.tangent, [0, -1, 0]);
  near(Math.abs(back.yaw), Math.PI);
  const hill = kit.polyline([[0, 0, 0], [0, 4, 3]]);
  near(hill.at(6, { mode: 'pingpong' }).pitch, -hill.at(4).pitch, 1e-9, 'downhill on the way back');
});

test('a closed line joins its ends and loops by itself', () => {
  const line = kit.polyline(square, { closed: true });
  assert.equal(line.length, 40);
  near(line.at(35).at, [0, 5, 0]);
  near(line.at(45).at, line.at(5).at);
  assert.equal(kit.polyline([...square, square[0]], { closed: true }).length, 40, 'a repeated first point changes nothing');
});

test('a base turns a long vehicle smoothly through corners', () => {
  const line = kit.polyline(square, { closed: true });
  let widest = 0, jump = 0, last;
  for (let s = 0; s <= 80; s += 0.05) {
    const place = line.at(s, { base: 4 });
    if (last) {
      const turn = Math.abs(Math.atan2(Math.sin(place.yaw - last.yaw), Math.cos(place.yaw - last.yaw)));
      widest = Math.max(widest, turn);
      jump = Math.max(jump, gap(place.at, last.at));
    }
    last = place;
  }
  assert.ok(widest < 0.03, `turned ${widest} in one step`);
  assert.ok(jump <= 0.05 + 1e-9, `moved ${jump} in one step`);
  near(line.at(5, { base: 4 }).at, [5, 0, 0], 1e-9, 'straight parts are exact');
  near(kit.polyline([[0, 0], [0, 10]]).at(0, { base: 4 }).at, [0, 0, 0], 1e-9, 'the ends are exact too');
});

test('a hairpin still has a direction', () => {
  const place = kit.polyline([[0, 0], [10, 0], [0, 0]]).at(10, { base: 6 });
  near(Math.hypot(...place.tangent), 1);
  assert.ok(Number.isFinite(place.yaw));
});

test('bad lines, modes and points are refused', () => {
  assert.throws(() => kit.polyline([]), /two or more places/);
  assert.throws(() => kit.polyline([[1, 1], [1, 1]], { closed: true }), /two or more places/);
  assert.throws(() => kit.polyline([[0, 0], [NaN, 1]]), /finite points/);
  assert.throws(() => kit.polyline(square).at(1, { mode: 'bounce' }), /Unknown mode bounce/);
  assert.throws(() => kit.fleet(kit.polyline(square), 0, { count: 2, speed: 1, mode: 'clamp' }), /loop or pingpong/);
});

test('a fleet keeps its spacing and its speed', () => {
  const line = kit.polyline(circle(50), { closed: true });
  for (const time of [0, 7.3, 900]) {
    const places = kit.fleet(line, time, { count: 6, speed: 8 }).map(p => p.distance);
    places.forEach((s, i) => near(kit.wrap(places[(i + 1) % 6] - s, line.length), line.length / 6, 1e-6));
  }
  const [a] = kit.fleet(line, 1, { count: 3, speed: 8 }), [b] = kit.fleet(line, 2, { count: 3, speed: 8 });
  near(b.distance - a.distance, 8);
  const both = kit.fleet(kit.polyline([[0, 0], [100, 0]]), 5, { count: 4, speed: 3, mode: 'pingpong' });
  assert.deepEqual(both.map(p => p.reversed), [false, false, true, true]);
  near(both.map(p => p.at[0]), [15, 65, 85, 35]);
});

test('coupled vehicles stay together in curves and do not turn round at the end', () => {
  const cars = [{ length: 16, base: 9 }, 12, 12], ring = kit.polyline(circle(120, 720), { closed: true });
  for (const s of [0, 333, 5000]) {
    const [a, b, c] = kit.convoy(ring, s, cars, { gap: 0.6 });
    near(gap(a.at, b.at), 14.6, 0.05);
    near(gap(b.at, c.at), 12.6, 0.05);
  }
  const track = kit.polyline([[0, 0], [0, 200]]), total = 16 + 12 + 12 + 1.2, room = 200 - total;
  const ys = (s, mode) => kit.convoy(track, s, cars, { gap: 0.6, mode }).map(p => p.at[1]);
  near(ys(0), [total - 8, 18.6, 6], 1e-9, 'the tail starts on the line');
  near(ys(1e6), [192, 177.4, 164.8], 1e-9, 'the front stops at its end');
  near(ys(room + 5, 'pingpong'), ys(room - 5), 1e-9, 'the same place on the way back');
  const back = kit.convoy(track, room + 5, cars, { gap: 0.6, mode: 'pingpong' });
  assert.ok(back.every(p => p.reversed && p.yaw === 0));
  let last;
  for (let s = 0; s < 800; s += 0.5) {
    const now = ys(s, 'pingpong');
    if (last) now.forEach((y, i) => assert.ok(Math.abs(y - last[i]) <= 0.5 + 1e-9, 'no jumps'));
    last = now;
  }
  assert.ok(kit.convoy(kit.polyline([[0, 0], [0, 10]]), 3, cars, { mode: 'pingpong' }).every(p => p.at.every(Number.isFinite)), 'a set longer than its line');
});

test('attached places follow yaw, tilt and scale in the order of the engine', () => {
  near(kit.attach({ at: [1, 2, 3], yaw: Math.PI / 2 }, [0, 2, 1]), [-1, 2, 4]);
  near(kit.attach({ at: [0, 0, 0], scale: [2, 3, 4] }, [1, 1, 1]), [2, 3, 4]);
  near(kit.attach({ at: [0, 0, 0], pitch: Math.PI / 2 }, [0, 1, 0]), [0, 0, 1]);
  near(kit.attach({ at: [0, 0, 0], tilt: [0, Math.PI / 2] }, [1, 0, 0]), [0, 0, -1]);
  near(kit.attach({ at: [0, 0, 0], tilt: [Math.PI / 2, Math.PI / 2] }, [0, 1, 0]), [1, 0, 0], 1e-9, 'X before Y');
});

test('boats sway within their limits and birds fly forwards', () => {
  for (let t = 0; t < 60; t += 0.37) {
    const { lift, tilt } = kit.sway(t, { lift: 0.1, pitch: 0.02, roll: 0.04, heel: 0.2, phase: 1 });
    assert.ok(Math.abs(lift) <= 0.1 && Math.abs(tilt[0]) <= 0.02 && Math.abs(tilt[1] - 0.2) <= 0.04 + 1e-9);
  }
  const now = kit.flock(20, { count: 5, at: [3, 4, 50], radius: 90 }), next = kit.flock(20.01, { count: 5, at: [3, 4, 50], radius: 90 });
  assert.equal(new Set(now.map(b => b.id)).size, 5);
  now.forEach((bird, i) => {
    const move = next[i].at.map((v, k) => v - bird.at[k]), [x, y] = kit.aim({ yaw: bird.yaw }, [0, 1, 0]);
    assert.ok((move[0] * x + move[1] * y) / Math.hypot(move[0], move[1]) > 0.999);
    assert.ok(bird.scale.every(v => v > 0) && bird.tint.length === 3);
  });
});
