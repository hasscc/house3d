import assert from 'node:assert/strict';
import { test } from 'node:test';

// store.js is browser code: it reads these globals when it loads.
globalThis.location = { search: '', origin: 'http://localhost', href: 'http://localhost/' };
globalThis.innerWidth = 1200;
globalThis.window = globalThis;
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.document = { documentElement: { classList: { add() {} } }, addEventListener() {} };

const { createStore, lightDiff } = await import('../src/store.js');
const { callsFor, lightReading, lightAbilities } = await import('../src/ha.js');

const home = (over = {}) => ({
  name: 'test', rooms: [{ id: 'r' }], outdoorTemp: 27, lights: [], acs: [], scenes: [], ...over,
});

const lamp = (over = {}) => ({
  id: 'l', name: 'L', room: 'r', type: 'ceiling', pos: [0, 0],
  capabilities: ['brightness', 'temp', 'color'], ...over,
});

test('a coloured lamp asked for white again sends its temperature', () => {
  // HA reports a colour without a temperature, so the lamp keeps the last white one (3000 K).
  const cur = { on: true, brightness: 0.8, temp: 3000, color: '#ff8800' };
  const clean = { on: true, brightness: 0.8, temp: 3000, color: null };
  assert.deepEqual(lightDiff(cur, clean), { temp: 3000, color: null });
  assert.deepEqual(callsFor('light.x', lightDiff(cur, clean), cur, null),
    [['light', 'turn_on', { entity_id: 'light.x', color_temp_kelvin: 3000 }]]);
});

test('white to white at the same temperature still sends nothing', () => {
  const cur = { on: true, brightness: 0.8, temp: 3000, color: null };
  assert.deepEqual(lightDiff(cur, { ...cur }), {});
});

test('a queued colour wins over the white temperature left in the same patch', () => {
  // Dragging back to white from a colour puts temp in the queue; picking a colour before that
  // lands merges the two (store.dispatch spreads the pending patch).
  const coloured = { on: true, brightness: 0.8, temp: 3000, color: '#ff8800' };
  const white = lightDiff(coloured, { on: true, brightness: 0.8, temp: 3000, color: null });
  assert.deepEqual(white, { temp: 3000, color: null });
  const queued = { ...white, color: '#ff0000' };
  assert.deepEqual(callsFor('light.x', queued, coloured, null),
    [['light', 'turn_on', { entity_id: 'light.x', rgb_color: [255, 0, 0] }]]);
});

test('the first reading is clamped to the range that arrives with it', (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
  const store = createStore(home({ lights: [lamp()] }));
  store.applyRemote({
    abilities: { l: { modes: ['color_temp'], min: 2200, max: 7000 } },
    lights: { l: { on: true, temp: 6535 } },
  });
  assert.equal(store.rangeOf('l').max, 7000);
  assert.equal(store.state.lights.l.temp, 6535); // not cut to the default 6500 first
});

test('an on/off scene of air conditioners only turns them off on the second tap', (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
  const store = createStore(home({
    acs: [{ id: 'a', name: 'AC', room: 'r', type: 'ac', pos: [0, 0], wall: 'north', capabilities: [] }],
    scenes: [{ id: 's', name: 'S', icon: 'sun', toggle: true, lights: {}, acs: { a: { on: true } } }],
  }));
  store.applyScene('s');
  assert.equal(store.state.acs.a.on, true);
  assert.equal(store.sceneActive('s'), true);
  store.applyScene('s');
  assert.equal(store.state.acs.a.on, false);
  assert.equal(store.sceneActive('s'), false);
});

test('the colour-temperature range follows the lamp, not the plan', (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
  const store = createStore(home({ lights: [lamp()] }));
  assert.deepEqual(store.rangeOf('l'), { min: 2200, max: 6500 });
  assert.deepEqual(store.capsOf('l'), ['brightness', 'temp', 'color']); // nothing reported yet: the plan
  store.applyRemote({ abilities: { l: { modes: ['color_temp'], min: 2700, max: 5000 } } });
  assert.deepEqual(store.rangeOf('l'), { min: 2700, max: 5000 });
  // Home Assistant converts colour temperature to HS/RGBWW, so a colour-only lamp keeps the slider.
  assert.deepEqual(store.capsOf('l'), ['brightness', 'temp', 'color']);
  store.setLight('l', { on: true, temp: 6500 });
  assert.equal(store.state.lights.l.temp, 5000); // clamped to what the lamp can do
});

test('an on/off entity loses the dimmer, and nothing else', (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
  const store = createStore(home({ lights: [lamp()] }));
  store.applyRemote({ abilities: { l: { modes: ['onoff'], min: 2200, max: 6500 } } });
  assert.deepEqual(store.capsOf('l'), ['temp', 'color']);
});

test('a stale white report does not undo a colour that is still queued', (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
  const store = createStore(home({ lights: [lamp()] }));
  store.applyRemote({ lights: { l: { on: true, brightness: 0.8, color: '#ff8800' } } });
  store.setLight('l', { on: true, temp: 3000 }); // back to white, the command is in flight
  store.setLight('l', { color: '#ff0000' });     // and then a colour
  // Home Assistant reports the white state from before the colour was picked.
  store.applyRemote({ lights: { l: { on: true, brightness: 0.8, temp: 3000, color: null } } });
  assert.equal(store.state.lights.l.color, '#ff0000');
});

test('a reading is clamped to the range the entity reports', () => {
  const s = {
    entity_id: 'light.x', state: 'on',
    attributes: { color_mode: 'color_temp', color_temp_kelvin: 6000, min_color_temp_kelvin: 2700, max_color_temp_kelvin: 5000 },
  };
  assert.equal(lightReading(s).temp, 5000);
});

test('lightAbilities takes what the entity says, and defaults when it says nothing', () => {
  assert.deepEqual(
    lightAbilities({ attributes: { supported_color_modes: ['color_temp', 'brightness'], min_color_temp_kelvin: 2700, max_color_temp_kelvin: 5000 } }),
    { modes: ['color_temp', 'brightness'], min: 2700, max: 5000 });
  assert.deepEqual(lightAbilities(null), { modes: null, min: 2200, max: 6500 });
});
