import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as THREE from 'three';

// prefs.js and its dependants are browser code: they read these globals when they load.
const stored = new Map();
globalThis.location = { search: '', origin: 'http://localhost', href: 'http://localhost/' };
globalThis.window = globalThis;
globalThis.localStorage = {
  getItem: (k) => (stored.has(k) ? stored.get(k) : null),
  setItem: (k, v) => stored.set(k, String(v)),
  removeItem: (k) => stored.delete(k),
};
globalThis.document = { documentElement: { classList: { toggle() {}, add() {} } }, addEventListener() {} };

const prefs = await import('../src/prefs.js');
const { normalize } = await import('../src/config.js');
const { mat, toClayColor, floorMaterial } = await import('../src/three/kit.js');
const { buildHouse } = await import('../src/three/house.js');

test('the 3D theme defaults to classic, remembers gray and lets the URL win', () => {
  assert.equal(prefs.visualTheme(), 'classic');
  assert.equal(prefs.setVisualTheme('gray'), 'gray');
  assert.equal(localStorage.getItem('house3d:theme'), 'gray');
  assert.equal(prefs.visualTheme(), 'gray');
  location.search = '?theme=classic';
  assert.equal(prefs.visualTheme(), 'classic');
  location.search = '';
  prefs.setVisualTheme('classic');
  assert.equal(prefs.visualTheme(), 'classic');
});

test('in the gray theme standard materials become clay; raw and emissive keep their colour', () => {
  prefs.setVisualTheme('classic');
  const red = mat('#ff0000');
  assert.equal(`#${red.color.getHexString()}`, '#ff0000');
  prefs.setVisualTheme('gray');
  const clay = mat('#ff0000');
  assert.notEqual(`#${clay.color.getHexString()}`, '#ff0000');
  assert.ok(Math.abs(clay.roughness - 0.86) < 1e-6);
  assert.ok(Math.abs(clay.metalness - 0.02) < 1e-6);
  assert.equal(`#${mat('#ff0000', { raw: true }).color.getHexString()}`, '#ff0000');
  assert.equal(`#${mat('#ff0000', { emissive: '#ffffff' }).color.getHexString()}`, '#ff0000');
  const light = new THREE.Color(prefs.GRAY_PALETTE.furniture);
  assert.equal(toClayColor('#ffffff').getHexString(), light.getHexString());
  assert.ok(toClayColor('#000000').getHexString() !== light.getHexString());
});

test('the gray theme recolors the 3D house: solid floor, gray walls and subdued glass', () => {
  prefs.setVisualTheme('gray');
  const plan = normalize({
    wallHeight: 2.6, rooms: [{ id: 'r', rect: [0, 0, 4, 3] }],
    lights: [], acs: [], scenes: [], openings: [], furniture: [], weather: null, levels: [{ id: 'g' }],
  });
  const house = buildHouse(plan, plan.levels[0]);
  assert.equal(`#${house.glass.color.getHexString()}`, '#9ab0cc');
  const floor = floorMaterial('oak');
  assert.equal(floor.map, null);
  assert.equal(`#${floor.color.getHexString()}`, `#${new THREE.Color(prefs.GRAY_PALETTE.floor).getHexString()}`);
  let wall = null;
  house.group.traverse((o) => {
    if (!wall && Array.isArray(o.material) && o.material[0]?.isMeshStandardMaterial) wall = o.material[0];
  });
  assert.ok(wall);
  assert.equal(`#${wall.color.getHexString()}`, `#${new THREE.Color(prefs.GRAY_PALETTE.wall).getHexString()}`);
});
