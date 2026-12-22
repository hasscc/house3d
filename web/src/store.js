import { post, call, canCommand } from './bridge.js';
import { hasFixedColour, ledState } from './config.js';

const STORAGE_KEY = 'house-control:state:v1';

export const AC_MODES = ['cool', 'heat', 'dry', 'fan', 'auto'];
export const AC_FANS = ['auto', 'low', 'medium', 'high', 'turbo'];
export const AC_SWINGS = ['swing', 'l1', 'l2', 'l3', 'l4', 'l5', 'off'];

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

// A lamp's colour temperature when neither the plan nor Home Assistant says otherwise.
const KELVIN = { min: 2200, max: 6500 };

/**
 * What a lamp patch actually changes, and so what is worth sending. Exported for the tests: the
 * "back to white" rule below is the whole point of it.
 */
export function lightDiff(cur, clean) {
  const diff = Object.fromEntries(Object.entries(clean).filter(([k, v]) => cur[k] !== v));
  // A coloured lamp keeps its last white temperature, so asking for that same temperature again
  // changes nothing above — but white is still what was asked for, and has to reach the device.
  if (clean.color === null && 'temp' in clean && cur.color != null) diff.temp = clean.temp;
  return diff;
}

function defaultLight(cfg) {
  const base = { on: false, brightness: 0.8, temp: 3000, color: cfg.color || null };
  if (cfg.type === 'curtain') base.position = 0;
  return base;
}

// house3d: plain lamps (not plates, not dumb devices) are what "all lights" and scenes' "*" mean.
const isLamp = (cfg) => !cfg.plate && !cfg.dumb && !cfg.device;
// house3d: "critical" devices (a fridge's or a server's plug…) are never switched in bulk.
const bulk = (cfg) => isLamp(cfg) && !cfg.critical;

function defaultAC(cfg, outdoor) {
  return {
    on: false, target: 24, mode: 'cool', fan: 'auto', swing: 'swing',
    sleep: false, eco: false, roomTemp: Math.min(outdoor - 2, 27),
    // On but not running right now (a real thermostat says so); never sent to a device.
    idle: false,
  };
}

export function createStore(config) {
  const listeners = new Set();
  const lightCfg = new Map(config.lights.map((l) => [l.id, l]));
  const acCfg = new Map(config.acs.map((a) => [a.id, a]));

  const state = { lights: {}, acs: {}, scene: null };
  for (const l of config.lights) state.lights[l.id] = defaultLight(l);
  for (const a of config.acs) state.acs[a.id] = defaultAC(a, config.outdoorTemp);
  // What each real AC can do, as reported by the native side. A simulated AC can do everything.
  const features = {};
  // What each linked lamp reports it can do right now: its colour modes and colour-temperature
  // range. The plan's capabilities only say what it could do when it was linked.
  const abilities = new Map();
  const kelvinOf = (id) => abilities.get(id) || KELVIN;

  let restored = false;
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
    if (saved && saved.home === config.name) {
      for (const [id, s] of Object.entries(saved.lights || {})) if (state.lights[id]) Object.assign(state.lights[id], s);
      for (const [id, s] of Object.entries(saved.acs || {})) if (state.acs[id]) Object.assign(state.acs[id], s);
      for (const [id, f] of Object.entries(saved.features || {})) {
        if (state.acs[id]) features[id] = acCfg.get(id).link?.service === 'homeassistant' ? { ...f, fans: [], swings: [], horizontalSwings: [] } : f;
      }
      state.scene = saved.scene || null;
      restored = true;
    }
  } catch { /* storage unavailable: start from defaults */ }

  for (const l of config.lights) if (hasFixedColour(l)) Object.assign(state.lights[l.id], ledState(l));

  let saveTimer = 0;
  function persist() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify({ home: config.name, ...state, features }));
      } catch { /* ignore */ }
    }, 200);
  }

  // A dumb device shows the on/off state of whatever powers it.
  const dumb = config.lights.filter((l) => l.dumb && l.poweredBy);
  function mirror() {
    for (const d of dumb) state.lights[d.id].on = Boolean(state.lights[d.poweredBy]?.on);
  }

  function emit(change) {
    mirror();
    for (const fn of listeners) fn(change);
    if (change.type !== 'tick') {
      persist();
      post('summary', summary());
      // The native shell passes this on to its other views of the same home (the panel
      // and the island each run their own store), which adopt it without re-sending.
      if (!change.adopted) post('state', { lights: state.lights, acs: state.acs, scene: state.scene, source: change.source ?? store.source ?? null });
    }
  }

  // One command per device is in flight at a time. Whatever changes meanwhile is merged
  // into a single follow-up, so dragging a slider costs a couple of requests (or infrared
  // key presses) instead of dozens. A change the device refuses is rolled back.
  const COOL_DOWN = { light: 300, ac: 900 };
  const outbox = new Map();

  // house3d: what this view last asked each device for. Until the device reports it (or has had
  // HOLD ms after its last command to do so), Home Assistant's older values - the previous step of
  // a slider drag, the middle of a fade - must not overwrite it, or the control snaps back. When
  // the hold ends, onSettled asks for the device's real state again: a command a cloud device
  // silently dropped then shows as not done instead of looking done forever.
  const HOLD = { light: 2500, ac: 6000 };
  const COVER_GRACE = 2500; // a slow cover keeps its hold while it is still reporting motion
  const intent = new Map(); // id -> { want: { key: value }, timer, deadline }
  // Devices report back slightly different numbers than were sent (4200 K -> 4201 K, a colour after
  // HSV rounding): close enough counts as confirmed, so the control does not jump when the hold ends.
  const rgbOfHex = (x) => (typeof x === 'string' && /^#[0-9a-f]{6}$/i.test(x) ? [1, 3, 5].map((i) => parseInt(x.slice(i, i + 2), 16)) : null);
  const same = (a, b, key) => {
    if (a === b) return true;
    if (typeof a === 'number' && typeof b === 'number') return Math.abs(a - b) < (key === 'temp' ? 60 : key === 'target' ? 0.5 : 0.015); // K, °, 0-1
    const ra = rgbOfHex(a), rb = rgbOfHex(b);
    return Boolean(ra && rb && ra.every((v, i) => Math.abs(v - rb[i]) <= 8));
  };
  const coverHoldMs = (id) => {
    const travel = lightCfg.get(id)?.travel;
    return Math.max(HOLD.light, (Number.isFinite(travel) ? travel : 5) * 1000 + 1500);
  };
  function dropIntent(id) {
    const g = intent.get(id);
    if (!g) return;
    clearTimeout(g.timer);
    intent.delete(id);
  }
  function arm(id, g, ms) {
    clearTimeout(g.timer);
    g.deadline = performance.now() + ms;
    g.timer = setTimeout(() => {
      if (intent.get(id) !== g) return;
      intent.delete(id);
      store.onSettled?.(id);
    }, ms);
  }
  function hold(id, keys) {
    const g = intent.get(id) || { want: {}, timer: 0, deadline: 0 };
    Object.assign(g.want, keys);
    clearTimeout(g.timer); g.timer = 0; g.deadline = 0; // held for as long as a command is in flight
    intent.set(id, g);
  }
  function release(kind, id) {
    const g = intent.get(id);
    if (!g) return;
    const ms = kind === 'light' && lightCfg.get(id)?.type === 'curtain' ? coverHoldMs(id) : HOLD[kind];
    arm(id, g, ms);
  }
  /** A remote patch minus the keys a local change still owns. */
  function screen(id, patch) {
    const g = intent.get(id);
    if (!g) return patch;
    const cover = lightCfg.get(id)?.type === 'curtain';
    const out = {};
    let moving = false;
    for (const [k, v] of Object.entries(patch)) {
      if (!(k in g.want)) out[k] = v;
      else if (same(v, g.want[k], k)) { delete g.want[k]; out[k] = v; } // confirmed by the device
      else if (k === 'position') moving = true;
    }
    // A slow motor can report intermediate positions long after a short hold would expire:
    // keep the optimistic target until it stops reporting motion, then resync the real position.
    if (cover && moving && g.timer) {
      const now = performance.now();
      if (now + COVER_GRACE > g.deadline) arm(id, g, COVER_GRACE);
    }
    if (!Object.keys(g.want).length) dropIntent(id);
    return out;
  }

  function transmit(kind, id, patch) {
    if (!canCommand()) return Promise.resolve();
    const current = kind === 'light' ? state.lights[id] : state.acs[id];
    const sent = call('command', { kind, id, patch, state: { ...current } });
    // Never let a lost reply block the device for good.
    return Promise.race([sent, new Promise((resolve) => setTimeout(resolve, 20000))]);
  }

  function dispatch(kind, id, patch, before) {
    const slot = outbox.get(id);
    if (slot) {
      slot.pending = { ...slot.pending, ...patch };
      slot.before = { ...before, ...slot.before }; // the oldest value is the one to return to
      return;
    }
    const entry = { pending: null, before: null };
    outbox.set(id, entry);
    run(kind, id, patch, before, entry);
  }

  function run(kind, id, patch, before, entry) {
    const started = performance.now();
    transmit(kind, id, patch)
      .catch((error) => rollback(kind, id, patch, before, entry, error))
      .then(() => setTimeout(() => {
        if (!entry.pending) { outbox.delete(id); release(kind, id); return; }
        const [next, prior] = [entry.pending, entry.before];
        entry.pending = entry.before = null;
        run(kind, id, next, prior, entry);
      }, Math.max(0, COOL_DOWN[kind] - (performance.now() - started))));
  }

  function rollback(kind, id, patch, before, entry, error) {
    const current = kind === 'light' ? state.lights[id] : state.acs[id];
    let any = false;
    for (const key of error.detail?.failed || Object.keys(patch)) {
      if (!(key in patch)) continue;
      // Changed again in the meantime: that follow-up now falls back to the last good value.
      if (entry.pending && key in entry.pending) { entry.before[key] = before[key]; continue; }
      if (current[key] !== patch[key]) continue; // a real device reported something newer
      current[key] = before[key];
      any = true;
    }
    if (any) emit({ type: kind, id, reverted: true });
    store.onDeviceError?.(id, error.message);
  }

  // `white` is the local intent "go back to white": a report that happens to carry a temperature
  // must not clear the colour, or a stale reading undoes a colour the person has just picked.
  function sanitizeLight(id, patch, white = true) {
    const cfg = lightCfg.get(id);
    const caps = cfg.capabilities;
    const out = {};
    if ('on' in patch) out.on = Boolean(patch.on);
    if (cfg.type === 'curtain') {
      if (Number.isFinite(patch.position)) {
        out.position = Math.round(clamp(patch.position, 0, 1) * 100) / 100;
        if (!('on' in out)) out.on = out.position > 0;
      } else if ('on' in out && white) {
        out.position = out.on ? 1 : 0;
      }
    }
    if ('brightness' in patch && caps.includes('brightness')) out.brightness = clamp(patch.brightness, 0.05, 1);
    if ('temp' in patch && caps.includes('temp')) {
      const { min, max } = kelvinOf(id);
      out.temp = clamp(patch.temp, min, max);
      if (white) out.color = null;
    }
    if ('color' in patch && caps.includes('color')) out.color = patch.color;
    return out;
  }

  function writeLight(id, patch, { remote = false } = {}) {
    const cur = state.lights[id];
    if (!cur) return false;
    const clean = sanitizeLight(id, patch, !remote);
    const diff = lightDiff(cur, clean);
    // Learned IR power is an estimate. Explicit room/scene commands must reach
    // the blaster even if a handheld remote changed the actual lamp meanwhile.
    if (!remote && lightCfg.get(id).tuya?.sceneSwitch && 'on' in clean) diff.on = clean.on;
    if (!Object.keys(diff).length) return false;
    const before = Object.fromEntries(Object.keys(diff).map((k) => [k, cur[k]]));
    Object.assign(cur, clean);
    if (!remote) { hold(id, diff); dispatch('light', id, diff, before); }
    return true;
  }

  function writeAC(id, patch, { remote = false } = {}) {
    const cur = state.acs[id];
    const cfg = acCfg.get(id);
    if (!cur) return false;
    const clean = { ...patch };
    if ('target' in clean) clean.target = clamp(Math.round(clean.target), cfg.min, cfg.max);
    // Switched on here: running until the thermostat says otherwise at the next poll.
    if (!remote && clean.on === true && !cur.on) clean.idle = false;
    const diff = Object.fromEntries(Object.entries(clean).filter(([k, v]) => cur[k] !== v));
    if (!Object.keys(diff).length) return false;
    const before = Object.fromEntries(Object.keys(diff).map((k) => [k, cur[k]]));
    Object.assign(cur, clean);
    const { roomTemp, idle, ...sendable } = diff;
    if (!remote && Object.keys(sendable).length) { hold(id, sendable); dispatch('ac', id, sendable, before); }
    return true;
  }

  // The devices a scene switches on: named ones, or every one when "*" turns them on.
  function sceneTargets(scene, kind = 'lights') {
    const rules = scene[kind] || {};
    const all = Object.keys(kind === 'lights' ? state.lights : state.acs);
    const star = (id) => (kind === 'lights' ? (bulk(lightCfg.get(id)) ? rules['*']?.on : undefined)
      : acCfg.get(id)?.critical ? undefined : rules['*']?.on);
    return all.filter((id) => (rules[id]?.on ?? star(id)) === true);
  }

  function summary() {
    const lights = Object.entries(state.lights).filter(([id]) => isLamp(lightCfg.get(id))).map(([, l]) => l);
    const acs = Object.entries(state.acs).filter(([, a]) => a.on);
    return {
      lightsOn: lights.filter((l) => l.on).length,
      lightsTotal: lights.length,
      acOn: acs.length,
      acTarget: acs.length ? acs[0][1].target : null,
      acMode: acs.length ? acs[0][1].mode : null,
    };
  }

  const store = {
    state,
    config,
    restored,
    lightCfg,
    acCfg,
    summary,
    /** Set by the UI: called with (device id, message) when a real device refuses a change. */
    onDeviceError: null,
    /** Who is changing things right now when it is not the person at this screen ("ChatGPT"…). */
    source: null,

    /** What the panel may offer for this AC: modes, fan speeds, and the optional extras. */
    acFeatures(id) {
      const linked = acCfg.get(id)?.link?.service === 'homeassistant';
      return features[id] || { modes: AC_MODES, fans: linked ? [] : AC_FANS, swings: linked ? [] : AC_SWINGS, horizontalSwings: [], sleep: true, eco: true };
    },

    /** What the panel may offer for this lamp: the plan's capabilities, nothing the live entity rules out. */
    /**
     * What the panel may offer a lamp. Only brightness is narrowed: an entity that reports nothing
     * but on/off cannot dim. Colour and colour temperature are left to the plan, because Home
     * Assistant converts between them before they reach the device — a colour-only lamp still takes
     * `color_temp_kelvin` (light/helper.py turns it into HS/RGBWW).
     */
    capsOf(id) {
      const caps = lightCfg.get(id)?.capabilities || [];
      const modes = abilities.get(id)?.modes;
      if (!modes || modes.some((m) => m !== 'onoff')) return caps;
      return caps.filter((c) => c !== 'brightness');
    },

    /** The colour-temperature range the lamp reports; the plan's default when it says nothing. */
    rangeOf(id) {
      const { min, max } = kelvinOf(id);
      return { min, max };
    },

    on(fn) { listeners.add(fn); return () => listeners.delete(fn); },

    /** Drop a local hold now (a cover's Stop) so the next device reading wins. */
    cancelHold(id) { dropIntent(id); store.onSettled?.(id); },

    setLight(id, patch) {
      const cfg = lightCfg.get(id);
      // A dumb device has no switch of its own: its power source is switched instead.
      if (cfg?.dumb) {
        if (cfg.poweredBy && 'on' in patch) store.setLight(cfg.poweredBy, { on: patch.on });
        return;
      }
      if (writeLight(id, patch)) { state.scene = null; emit({ type: 'light', id }); }
    },
    toggleLight(id) { store.setLight(id, { on: !state.lights[id].on }); },

    setAllLights(on) {
      let any = false;
      for (const id of Object.keys(state.lights)) if (bulk(lightCfg.get(id))) any = writeLight(id, { on }) || any;
      if (any) { state.scene = null; emit({ type: 'bulk' }); }
    },

    setAC(id, patch) {
      if (writeAC(id, patch)) emit({ type: 'ac', id });
    },

    /** True while a scene is in force: an on/off scene while any lamp or AC it turns on is on. */
    sceneActive(sceneId) {
      const scene = config.scenes.find((s) => s.id === sceneId);
      if (!scene?.toggle) return state.scene === sceneId;
      return sceneTargets(scene).some((id) => state.lights[id]?.on)
        || sceneTargets(scene, 'acs').some((id) => state.acs[id]?.on);
    },

    applyScene(sceneId) {
      const scene = config.scenes.find((s) => s.id === sceneId);
      if (!scene) return;
      // An on/off scene ("Living room") a second time turns its lamps (and ACs) off again.
      if (scene.toggle && store.sceneActive(sceneId)) {
        for (const id of sceneTargets(scene)) writeLight(id, { on: false });
        for (const id of sceneTargets(scene, 'acs')) writeAC(id, { on: false });
        if (state.scene === sceneId) state.scene = null;
        emit({ type: 'bulk' });
        return;
      }
      for (const id of Object.keys(state.lights)) {
        if (lightCfg.get(id).dumb) continue;
        const patch = { ...(bulk(lightCfg.get(id)) ? scene.lights['*'] || {} : {}), ...(scene.lights[id] || {}) };
        // A scene that sets a white temperature should not be overridden by a stale colour.
        if (!('color' in patch) && 'temp' in patch) patch.color = null;
        writeLight(id, patch);
      }
      for (const id of Object.keys(state.acs)) {
        const patch = { ...(acCfg.get(id).critical ? {} : scene.acs['*'] || {}), ...(scene.acs[id] || {}) };
        if (Object.keys(patch).length) writeAC(id, patch);
      }
      state.scene = sceneId;
      emit({ type: 'bulk', scene: sceneId });
    },

    /** Reports the state again, for a view that has only just started. */
    share() { post('state', { lights: state.lights, acs: state.acs, scene: state.scene }); },

    // The state of another view of this home (see emit). Nothing goes to the devices:
    // the view where the change was made has already sent it.
    adopt(other) {
      let any = false;
      for (const [id, s] of Object.entries(other.lights || {})) any = writeLight(id, s, { remote: true }) || any;
      for (const [id, s] of Object.entries(other.acs || {})) any = writeAC(id, s, { remote: true }) || any;
      const scene = other.scene ?? null;
      if (scene !== state.scene) { state.scene = scene; any = true; }
      if (any) emit({ type: 'bulk', remote: true, adopted: true, source: other.source || null });
    },

    // State reported by real devices (native provider). Never echoed back as a command.
    applyRemote(update) {
      let any = false;
      // What the lamps can do goes in first: a reading is clamped to the range, and the first one
      // must not be cut down by the default range it is about to replace.
      for (const [id, a] of Object.entries(update.abilities || {})) {
        if (!state.lights[id]) continue;
        const cur = abilities.get(id);
        if (cur && cur.min === a.min && cur.max === a.max && JSON.stringify(cur.modes) === JSON.stringify(a.modes)) continue;
        abilities.set(id, a);
        any = true; // the sheet's colour-temperature range may have moved
      }
      for (const [id, patch] of Object.entries(update.lights || {})) any = writeLight(id, screen(id, patch), { remote: true }) || any;
      for (const [id, patch] of Object.entries(update.acs || {})) any = writeAC(id, screen(id, patch), { remote: true }) || any;
      for (const [id, f] of Object.entries(update.features || {})) {
        if (!state.acs[id] || JSON.stringify(features[id]) === JSON.stringify(f)) continue;
        features[id] = f;
        any = true;
      }
      if (any) emit({ type: 'bulk', remote: true });
    },
  };

  // Without real sensors the room temperature is simulated: it drifts towards the
  // set-point while an AC runs and back towards the outdoor-ish ambient when it is off.
  setInterval(() => {
    let any = false;
    for (const [id, a] of Object.entries(state.acs)) {
      const cfg = acCfg.get(id);
      if (cfg.tuya?.sensorId || cfg.sensor?.id || cfg.link?.id) continue; // a real sensor or unit reports this room
      const ambient = Math.min(config.outdoorTemp - 2, 27);
      const goal = a.on && a.mode !== 'fan' ? a.target : ambient;
      const step = a.on ? 0.2 : 0.1;
      const next = Math.abs(goal - a.roomTemp) <= step ? goal : a.roomTemp + Math.sign(goal - a.roomTemp) * step;
      if (next !== a.roomTemp) { a.roomTemp = Math.round(next * 10) / 10; any = true; }
    }
    if (any) { for (const fn of listeners) fn({ type: 'tick' }); persist(); }
  }, 3000);

  return store;
}
