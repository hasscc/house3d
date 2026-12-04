import assert from 'node:assert/strict';
import { test } from 'node:test';
import { trackVacuum } from '../src/vacuum-position.js';

const config = { xAttribute: 'map.x', yAttribute: 'map.y' };
const report = (state, attributes) => ({ state, attributes });

test('literal keys win, including zero and invalid values', () => {
  const track = trackVacuum(config);
  const map = { x: 8, y: -2 };
  assert.deepEqual(track(report('cleaning', { map })), [8, -2]);
  assert.deepEqual(track(report('cleaning', { map, 'map.x': 0 })), [0, -2]);
  for (const bad of [null, undefined, '', ' ', false, Infinity, NaN, 'bad']) {
    assert.equal(track(report('returning', { map, 'map.x': bad })), null);
  }
});

test('convert units, mirror Y, then rotate in plan axes', () => {
  const track = trackVacuum({ ...config, coordinateScale: 0.001, invertY: true, coordinateRotation: 90 });
  const [x, z] = track(report('returning', { map: { x: '1000', y: 2000 } }));
  assert.ok(Math.abs(x + 2) < 1e-12 && Math.abs(z + 1) < 1e-12);
});

test('pause retains a valid point, but offline clears it and docking needs no coordinates', () => {
  const track = trackVacuum(config);
  assert.equal(track(report('paused')), null);
  assert.deepEqual(track(report('cleaning', { map: { x: 1, y: 2 } })), [1, 2]);
  assert.deepEqual(track(report('paused')), [1, 2]);
  assert.equal(track(report('unavailable')), null);
  assert.equal(track(report('paused')), null);
  assert.deepEqual(track(report('docked')), [0, 0]);
});

test('other maps hide the robot and invalidate the paused position', () => {
  const track = trackVacuum({ ...config, mapAttribute: 'map.id', mapId: '7' });
  assert.deepEqual(track(report('cleaning', { map: { id: 7, x: 1, y: 2 } })), [1, 2]);
  assert.deepEqual(track(report('paused', { map: { id: 7 } })), [1, 2]);
  assert.equal(track(report('docked', { map: { id: 8 } })), null);
  assert.equal(track(report('paused', { map: { id: 7 } })), null);
  assert.equal(track(report('cleaning', { map: { x: 1, y: 2 } })), null);
  assert.deepEqual(track(report('docked')), [0, 0]);
});
