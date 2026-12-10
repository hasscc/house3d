import assert from 'node:assert/strict';
import { test } from 'node:test';
import { normalize, SLAB } from '../src/config.js';

const plan = (levels, furniture = []) => ({
  wallHeight: 2.6,
  rooms: [{ id: 'a', rect: [0, 0, 3, 3] }],
  lights: [], acs: [], scenes: [], openings: [], furniture, levels,
});
const two = [{ id: 'g', name: 'G' }, { id: 'f', name: 'F' }];

test('a floor gap lifts each storey above the first', () => {
  assert.equal(normalize(plan(two)).levels[1].elevation, 2.6 + SLAB);
  assert.equal(normalize(plan(two), { gap: 0.7 }).levels[1].elevation, 2.6 + SLAB + 0.7);
  assert.equal(normalize(plan(two), { gap: 0.7 }).levels[0].elevation, 0);
});

test('stairs climb the gap as well, so they reach the floor above', () => {
  const withStairs = plan(two, [{ type: 'stairs', level: 'g', pos: [1, 1] }]);
  assert.equal(normalize(withStairs, { gap: 0.7 }).furniture[0].height, 2.6 + SLAB + 0.7);
});
