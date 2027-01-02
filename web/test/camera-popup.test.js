import assert from 'node:assert/strict';
import { test } from 'node:test';

// config.js is browser code: it (and its imports) read these globals when they load.
globalThis.location = { search: '', origin: 'http://localhost', href: 'http://localhost/' };
globalThis.innerWidth = 1200;
globalThis.window = globalThis;
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.document = { documentElement: { classList: { add() {} } }, addEventListener() {} };
globalThis.document.removeEventListener = () => {};

const { normalize } = await import('../src/config.js');
const { createCameraPopupController } = await import('../src/camera-popup.js');

function harness() {
  const events = [];
  const timers = new Map();
  let seq = 0;
  let canOpen = true;
  let view;
  const controller = createCameraPopupController({
    show: (id, seconds, close, ready) => { view = { close, ready }; events.push(['show', id, seconds]); },
    hide: (id) => events.push(['hide', id]),
    canOpen: () => canOpen,
    later: (fn, ms) => { const n = ++seq; timers.set(n, { fn, ms }); return n; },
    cancel: (n) => { timers.delete(n); },
  });
  return {
    controller, events,
    get view() { return view; },
    block() { canOpen = false; },
    allow() { canOpen = true; },
    delays: () => [...timers.values()].map((t) => t.ms),
    expire() { const [n, t] = timers.entries().next().value; timers.delete(n); t.fn(); },
  };
}

test('only an observed off-to-on transition opens a popup, not startup or sensor recovery', () => {
  const { controller, events } = harness();
  for (const s of [true, null, true, null, false]) controller.trigger('cam', s, 5);
  assert.deepEqual(events, []);
  controller.trigger('cam', true, 5);
  assert.deepEqual(events, [['show', 'cam', 5]]);
});

test('the first frame starts the display timer; subsequent frames do not extend it', () => {
  const h = harness();
  h.controller.trigger('cam', false, 2);
  h.controller.trigger('cam', true, 2);
  assert.deepEqual(h.delays(), [10000]);
  assert.equal(h.view.ready(), true);
  assert.deepEqual(h.delays(), [2000]);
  assert.equal(h.view.ready(), false);
  h.expire();
  h.controller.trigger('cam', true, 2);
  assert.deepEqual(h.events, [['show', 'cam', 2], ['hide', 'cam']]);
});

test('a missing first frame times out; dismissing a popup does not rearm the sensor', () => {
  const h = harness();
  const edge = () => { h.controller.trigger('cam', false, 2); h.controller.trigger('cam', true, 2); };
  edge();
  h.expire();
  edge();
  h.view.close();
  h.controller.trigger('cam', true, 2);
  assert.deepEqual(h.events, [['show', 'cam', 2], ['hide', 'cam'], ['show', 'cam', 2], ['hide', 'cam']]);
  assert.deepEqual(h.delays(), []);
});

test('a newer camera replaces the old one and stale callbacks cannot affect its deadline', () => {
  const h = harness();
  h.controller.trigger('a', false, 5);
  h.controller.trigger('b', false, 8);
  h.controller.trigger('a', true, 5);
  const previous = h.view;
  h.controller.trigger('b', true, 8);
  previous.close();
  assert.equal(previous.ready(), false);
  h.view.ready();
  assert.deepEqual(h.delays(), [8000]);
  assert.deepEqual(h.events, [['show', 'a', 5], ['hide', 'a'], ['show', 'b', 8]]);
});

test('disabled durations and blocked events do not queue; visibility reset closes and rebases', () => {
  const h = harness();
  const send = (active, seconds = 5) => h.controller.trigger('cam', active, seconds);
  for (const duration of [0, -1, NaN]) { send(false); send(true, duration); }
  h.block();
  send(false); send(true);
  h.allow();
  send(true);
  assert.deepEqual(h.events, []);
  send(false); send(true);
  h.controller.reset();
  send(true);
  assert.deepEqual(h.events, [['show', 'cam', 5], ['hide', 'cam']]);
});

test('camera trigger watches motion in preference to occupancy, including motion-only cameras', async () => {
  const { watchPresence } = await import('../src/ha.js');
  const config = { lights: [
    { id: 'both', type: 'camera', popup: 5, moving: 'motion', presence: 'occupancy' },
    { id: 'motion', type: 'camera', popup: 5, moving: 'motion' },
    { id: 'occupancy', type: 'camera', popup: 5, presence: 'occupancy' },
    { id: 'bed', type: 'camera', popup: 5, inBed: 'bed' },
  ] };
  function triggers(motion, occupancy) {
    globalThis.__HASS__ = { states: { motion: { state: motion }, occupancy: { state: occupancy }, bed: { state: 'on' } } };
    const result = {};
    watchPresence(config, (id, s) => { result[id] = s.popupTrigger; })();
    return result;
  }
  try {
    assert.deepEqual(triggers('on', 'off'), { both: true, motion: true, occupancy: false, bed: null });
    assert.deepEqual(triggers('unavailable', 'on'), { both: null, motion: null, occupancy: true, bed: null });
    assert.deepEqual(triggers('off', 'on'), { both: false, motion: false, occupancy: true, bed: null });
  } finally { delete globalThis.__HASS__; }
});

test('camera popup duration is normalized and capped', () => {
  const cam = (over) => normalize({
    name: 't', rooms: [{ id: 'r', rect: [0, 0, 4, 4] }], outdoorTemp: 27, acs: [], scenes: [],
    lights: [{ id: 'cam', name: 'Cam', room: 'r', type: 'camera', pos: [1, 1], ...over }],
  }).lights[0].popup;
  assert.equal(cam({ popup: 8 }), 8);
  assert.equal(cam({ popup: 0 }), null);
  assert.equal(cam({ popup: -3 }), null);
  assert.equal(cam({ popup: 'abc' }), null);
  assert.equal(cam({ popup: 9999 }), 3600);
  assert.equal(cam({}), null);
});
