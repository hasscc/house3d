import assert from 'node:assert/strict';
import { test } from 'node:test';
import { normalize } from '../src/config.js';

const plan = (ac) => ({
  rooms: [{ id: 'living', rect: [0, 0, 4, 4] }],
  acs: [{ id: 'living.ac', room: 'living', pos: [1, 1], ...ac }],
});

test('a cabinet AC needs no wall, stands on the floor, and retains its climate binding', () => {
  const link = { service: 'ha', id: 'climate.living' };
  const [ac] = normalize(plan({ type: 'cabinet', y: 2.2, rot: -45, link, min: 18, max: 28 })).acs;
  assert.equal(ac.type, 'cabinet');
  assert.equal(ac.y, 0);
  assert.equal(ac.rot, -45);
  assert.deepEqual(ac.link, link);
  assert.deepEqual([ac.min, ac.max], [18, 28]);
  assert.equal(normalize(plan({ type: 'cabinet' })).acs[0].rot, 0);
});

test('legacy climate fixtures still use wall placement and their existing default heights', () => {
  assert.throws(() => normalize(plan({}), { strict: true }), /needs "wall"/);
  assert.equal(normalize(plan({})).acs.length, 0);
  const [wall] = normalize(plan({ wall: 'north' })).acs;
  assert.equal(wall.type, 'ac');
  assert.equal(wall.y, 2.2);
  const [stat] = normalize(plan({ type: 'thermostat', wall: 'east' })).acs;
  assert.equal(stat.type, 'thermostat');
  assert.equal(stat.y, 1.5);
});
