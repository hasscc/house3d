import assert from 'node:assert/strict';
import { test } from 'node:test';

// store.js is browser code: it reads these globals when it loads.
globalThis.location = { search: '', origin: 'http://localhost', href: 'http://localhost/' };
globalThis.innerWidth = 1200;
globalThis.window = globalThis;
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.document = { documentElement: { classList: { add() {} } }, addEventListener() {}, removeEventListener() {} };

const { createStore, lightDiff } = await import('../src/store.js');
const { callsFor, lightReading, lightAbilities, cameraSupportsPower, watchPresence } = await import('../src/ha.js');
const { normalize } = await import('../src/config.js');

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

test('a curtain linked to a cover entity opens, closes and sets position with it', () => {
  const open = { entity_id: 'cover.bedroom_curtain', state: 'open', attributes: { device_class: 'curtain', current_position: 100 } };
  const half = { ...open, attributes: { device_class: 'curtain', current_position: 45 } };
  const closed = { ...open, state: 'closed', attributes: { device_class: 'curtain', current_position: 0 } };
  assert.deepEqual(lightReading(open), { on: true, position: 1 });
  assert.deepEqual(lightReading(half), { on: true, position: 0.45 });
  assert.deepEqual(lightReading(closed), { on: false, position: 0 });
  assert.deepEqual(callsFor('cover.bedroom_curtain', { on: true }, null, closed),
    [['cover', 'open_cover', { entity_id: 'cover.bedroom_curtain' }]]);
  assert.deepEqual(callsFor('cover.bedroom_curtain', { on: false }, null, open),
    [['cover', 'close_cover', { entity_id: 'cover.bedroom_curtain' }]]);
  assert.deepEqual(callsFor('cover.bedroom_curtain', { on: true, position: 0.45 }, null, open),
    [['cover', 'set_cover_position', { entity_id: 'cover.bedroom_curtain', position: 45 }]]);
  assert.deepEqual(callsFor('cover.bedroom_curtain', { position: 1 }, null, half),
    [['cover', 'open_cover', { entity_id: 'cover.bedroom_curtain' }]]);
  assert.deepEqual(callsFor('cover.bedroom_curtain', { position: 0 }, null, half),
    [['cover', 'close_cover', { entity_id: 'cover.bedroom_curtain' }]]);
});

test('a curtain is a device with its own motor, simulated when it is not linked', (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
  const cfg = normalize({
    wallHeight: 2.6, rooms: [{ id: 'r', rect: [0, 0, 4, 3] }], acs: [], scenes: [], openings: [], furniture: [],
    lights: [
      { id: 'c', name: 'Curtain', room: 'r', type: 'curtain', pos: [2, 0], travel: 5 },
      { id: 's', name: 'Sheer', room: 'r', type: 'curtain', pos: [2, 0], sheer: true },
    ],
  });
  const [c, s] = cfg.lights;
  assert.equal(c.device, true);
  assert.equal(c.dumb, false);
  assert.deepEqual(c.capabilities, []);
  assert.equal(c.color, '#ded8cc');
  assert.equal(c.travel, 5);
  assert.equal(c.sheer, undefined);
  assert.equal(s.sheer, true);
  assert.equal(s.color, '#f7f8fa');
  const store = createStore(cfg);
  store.setLight('c', { position: 0.6 });
  assert.equal(store.state.lights.c.on, true);
  assert.equal(store.state.lights.c.position, 0.6);
  store.setLight('c', { position: 0 });
  assert.equal(store.state.lights.c.on, false);
  assert.equal(store.state.lights.c.position, 0);
});

test('a curtain hold ignores motor intermediates and lets Stop release it', (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
  const cfg = normalize({
    wallHeight: 2.6, rooms: [{ id: 'r', rect: [0, 0, 4, 3] }], acs: [], scenes: [], openings: [], furniture: [],
    lights: [{ id: 'c', name: 'Curtain', room: 'r', type: 'curtain', pos: [2, 0], travel: 10 }],
  });
  const store = createStore(cfg);
  store.setLight('c', { on: true, position: 0.5 });
  // While the motor is moving, Home Assistant reports where it is now, not the target.
  store.applyRemote({ lights: { c: { on: true, position: 0.8 } } });
  assert.equal(store.state.lights.c.position, 0.5);
  store.cancelHold('c'); // Stop: accept the next real position at once
  store.applyRemote({ lights: { c: { on: true, position: 0.82 } } });
  assert.equal(store.state.lights.c.position, 0.82);
});

test('car fixtures preserve valid model styles and default unknown ones to su7', () => {
  const cfg = normalize({
    wallHeight: 2.6, rooms: [{ id: 'r', rect: [0, 0, 6, 6] }], acs: [], scenes: [], openings: [], furniture: [],
    lights: [
      { id: 'c1', name: 'SU7', room: 'r', type: 'car', pos: [2, 2], model: 'su7' },
      { id: 'c2', name: 'LiONE', room: 'r', type: 'car', pos: [4, 2], model: 'li-one' },
      { id: 'c3', name: 'MPV', room: 'r', type: 'car', pos: [4, 2], model: 'mpv' },
      { id: 'c4', name: 'Mini', room: 'r', type: 'car', pos: [2, 4], model: 'mini' },
      { id: 'c5', name: 'Unknown', room: 'r', type: 'car', pos: [4, 4], model: 'spaceship' },
    ],
  });
  assert.equal(cfg.lights[0].model, 'su7');
  assert.equal(cfg.lights[1].model, 'li-one');
  assert.equal(cfg.lights[2].model, 'mpv');
  assert.equal(cfg.lights[3].model, 'mini');
  assert.equal(cfg.lights[4].model, 'su7');
});

test('plan weather field accepts weather.* entity or empty, ignores invalid domains unless strict', () => {
  const base = { wallHeight: 2.6, rooms: [{ id: 'r', rect: [0, 0, 4, 4] }], acs: [], scenes: [], openings: [], furniture: [], lights: [] };
  assert.equal(normalize(base).weather, null);
  assert.equal(normalize({ ...base, weather: '' }).weather, null);
  assert.equal(normalize({ ...base, weather: 'weather.home' }).weather, 'weather.home');
  assert.equal(normalize({ ...base, weather: 'sensor.temp' }).weather, null);
  assert.throws(() => normalize({ ...base, weather: 'sensor.temp' }, { strict: true }));
});

test('normalize skips unknown device types and broken items instead of failing the whole plan', () => {
  const cfg = normalize({
    wallHeight: 2.6,
    rooms: [
      { id: 'r', rect: [0, 0, 4, 4] },
      { id: 'bad_room', rect: [0, 0, 0, 4] },
    ],
    openings: [
      { type: 'door', from: [0, 1], to: [0, 2] },
      { type: 'door', from: [0, 1], to: [1, 2] }, // diagonal: invalid
    ],
    furniture: [
      { type: 'sofa', pos: [2, 2] },
      { type: 'sofa', pos: [1, 1], level: 'missing_floor' },
    ],
    lights: [
      { id: 'r.main', room: 'r', type: 'ceiling', pos: [2, 2] },
      { id: 'entry_outside.camera', room: 'r', type: 'camera', pos: [1, 1] },
      { id: 'r.holo', room: 'r', type: 'hologram', pos: [1, 1] },
      { id: 'r.orphan', room: 'missing', type: 'ceiling', pos: [2, 2] },
      { id: 'r.tv', room: 'r', type: 'tv', pos: [2, 1], poweredBy: 'r.holo' },
    ],
    acs: [
      { id: 'r.ac', room: 'r', pos: [2, 0], wall: 'north' },
      { id: 'r.bad_ac', room: 'r', pos: [2, 0] }, // missing wall
    ],
    scenes: [
      { id: 'cozy', name: 'Cozy' },
      { name: 'Missing id' },
    ],
  });
  assert.deepEqual(cfg.rooms.map((r) => r.id), ['r']);
  assert.equal(cfg.openings.length, 1);
  assert.equal(cfg.furniture.length, 1);
  assert.deepEqual(cfg.lights.map((l) => l.id), ['r.main', 'entry_outside.camera', 'r.tv']);
  assert.equal(cfg.lights[2].poweredBy, null);
  assert.deepEqual(cfg.acs.map((a) => a.id), ['r.ac']);
  assert.deepEqual(cfg.scenes.map((s) => s.id), ['cozy']);
  assert.ok(cfg.warnings.length >= 6);
  assert.throws(() => normalize({
    rooms: [{ id: 'r', rect: [0, 0, 4, 4] }],
    lights: [{ id: 'r.holo', room: 'r', type: 'hologram', pos: [1, 1] }],
  }, { strict: true }), /unknown type "hologram"/);
});

test('invalid poweredBy is cleared before deciding whether a device is dumb', () => {
  const cfg = normalize({
    wallHeight: 2.6,
    rooms: [{ id: 'r', rect: [0, 0, 4, 4] }],
    lights: [
      { id: 'r.lamp', room: 'r', type: 'ceiling', pos: [2, 2], poweredBy: 'missing' },
      { id: 'r.tv', room: 'r', type: 'tv', pos: [2, 1], poweredBy: 'r.tv' },
    ],
  });
  assert.equal(cfg.lights[0].poweredBy, null);
  assert.equal(cfg.lights[0].dumb, false);
  assert.equal(cfg.lights[1].poweredBy, null);
  assert.equal(cfg.lights[1].dumb, true);
});

test('lenient normalize tolerates malformed furniture when snapping devices onto surfaces', () => {
  const cfg = normalize({
    wallHeight: 2.6,
    rooms: [{ id: 'r', rect: [0, 0, 4, 4] }],
    furniture: [null, 7, { type: 'desk', pos: [2, 2] }],
    lights: [{ id: 'r.tv', room: 'r', type: 'tv', pos: [2, 2] }],
  });
  assert.equal(cfg.furniture.length, 1);
  assert.equal(cfg.lights[0].surface?.type, 'desk');
  assert.ok(cfg.warnings.length >= 2);
});

test('camera fixtures support camera.* entity calls, reading, and ON_OFF feature detection', () => {
  assert.deepEqual(lightReading({ entity_id: 'camera.front', state: 'idle', attributes: {} }), { on: true });
  assert.deepEqual(lightReading({ entity_id: 'camera.front', state: 'recording', attributes: {} }), { on: true });
  assert.deepEqual(lightReading({ entity_id: 'camera.front', state: 'off', attributes: {} }), { on: false });
  assert.deepEqual(callsFor('camera.front', { on: true }, { on: false }), [['camera', 'turn_on', { entity_id: 'camera.front' }]]);
  assert.deepEqual(callsFor('camera.front', { on: false }, { on: true }), [['camera', 'turn_off', { entity_id: 'camera.front' }]]);

  const base = { wallHeight: 2.6, rooms: [{ id: 'r', rect: [0, 0, 4, 4] }], acs: [], scenes: [], openings: [], furniture: [] };
  const cfg = normalize({
    ...base,
    lights: [{ id: 'cam1', name: 'Front', room: 'r', type: 'camera', pos: [1, 1], link: { service: 'homeassistant', id: 'camera.front' } }],
  });
  assert.equal(cfg.lights[0].device, true);
  assert.equal(cfg.lights[0].dumb, false);

  const prevHass = globalThis.window.__HASS__;
  globalThis.window.__HASS__ = {
    states: {
      'camera.with_power': { state: 'idle', attributes: { supported_features: 3 } },
      'camera.stream_only': { state: 'idle', attributes: { supported_features: 2 } },
      'camera.plain': { state: 'idle', attributes: { supported_features: 0 } },
    },
  };
  try {
    assert.equal(cameraSupportsPower('camera.with_power'), true);
    assert.equal(cameraSupportsPower('camera.stream_only'), false);
    assert.equal(cameraSupportsPower('camera.plain'), false);
    assert.equal(cameraSupportsPower('light.kitchen'), false);

    // Optional presence binding on a camera triggers watchPresence just like a presence sensor
    globalThis.window.__HASS__.states['binary_sensor.door_person'] = { state: 'on', attributes: {} };
    const camWithPresence = normalize({
      ...base,
      lights: [{ id: 'cam_p', name: 'Door Cam', room: 'r', type: 'camera', pos: [1, 1], presence: 'binary_sensor.door_person' }],
    });
    const seen = [];
    const stop = watchPresence(camWithPresence, (id, s) => seen.push([id, s]));
    stop();
    assert.equal(seen.length, 1);
    assert.equal(seen[0][0], 'cam_p');
    assert.equal(seen[0][1].present, true);
  } finally {
    globalThis.window.__HASS__ = prevHass;
  }
});
