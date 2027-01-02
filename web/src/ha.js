// house3d: Home Assistant adapter. Replaces House Control's native (Swift) device layer.
//
// The page runs inside Home Assistant (a "Webpage" dashboard or an iframe card on the same
// origin), so it borrows the frontend's live `hass` object from the parent window: no token,
// and state updates arrive through the frontend's own websocket subscription.
// Ported from core/Sources/HouseCore/HomeAssistantService.swift (reading / calls).
import { connectRemote, haOrigin } from './ha-remote.js';
import { trackVacuum } from './vacuum-position.js';

const LINK = 'homeassistant';
const REMOTE_KEY = 'house3d:ha-connection';
let remote = null;

function parentHA() {
  try {
    return window.parent !== window && window.parent.document.querySelector('home-assistant');
  } catch { return null; }
}

export const isEmbeddedHA = () => Boolean(parentHA());
export const canConnectStandalone = () => window.parent === window && !window.__HASS__;
export const standaloneInfo = () => remote?.info;

function savedConnection() {
  try { return JSON.parse(localStorage.getItem(REMOTE_KEY)); } catch { return null; }
}

export const savedHAAddress = () => savedConnection()?.origin;

export async function connectStandalone(address, accessToken, remember = true) {
  if (!canConnectStandalone()) throw new Error('Standalone connection is unavailable in this frame.');
  const origin = haOrigin(address, location.protocol);
  const token = accessToken.trim();
  if (!token) throw new Error('Enter a Home Assistant access token.');
  const hass = await connectRemote(origin, token);
  const info = { connected: true, name: 'Home Assistant', url: origin, remembered: true };
  if (remember) {
    try { localStorage.setItem(REMOTE_KEY, JSON.stringify({ origin, token })); }
    catch { info.remembered = false; }
  }
  remote?.hass.close();
  remote = { hass, info };
  return info;
}

// Remove the credential before making requests, without adding a history entry
// or rewriting unrelated fragment fields.
function takeFragmentToken() {
  if (!location.hash) return '';
  const parts = location.hash.slice(1).split('&');
  const kept = [];
  let token;
  for (const part of parts) {
    const field = new URLSearchParams(part);
    if (field.has('token')) token ??= field.get('token');
    else kept.push(part);
  }
  if (token === undefined) return '';
  const url = new URL(location.href);
  url.hash = kept.join('&');
  history.replaceState(history.state, '', url);
  return token.trim();
}

export async function restoreStandalone() {
  try {
    const token = takeFragmentToken();
    if (!canConnectStandalone()) return;
    if (token) {
      // A link must never silently send its credential to an older saved host.
      await connectStandalone(location.origin, token);
      return;
    }
    const saved = savedConnection();
    if (saved) await connectStandalone(saved.origin, saved.token, false);
  } catch { /* The editor remains available to reconnect or forget the saved credentials. */ }
}

export function disconnectStandalone() {
  localStorage.removeItem(REMOTE_KEY);
  remote?.hass.close();
  remote = null;
}

/** The injected demo, the parent HA frontend, or the authenticated standalone adapter. */
export function getHass() {
  if (window.__HASS__) return window.__HASS__;
  return parentHA()?.hass || remote?.hass || null;
}

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const hex = (r, g, b) => '#' + [r, g, b].map((c) => Math.round(clamp(c, 0, 255)).toString(16).padStart(2, '0')).join('');
const rgbOf = (h) => {
  const m = /^#?([0-9a-f]{6})$/i.exec(h || '');
  if (!m) return null;
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
};
const offline = (s) => !s || s.state === 'unavailable' || s.state === 'unknown';

// The panel's AC modes -> the climate entity's names for them.
function modeTable(hvacModes = []) {
  const out = {};
  for (const [panel, names] of [['cool', ['cool']], ['heat', ['heat']], ['dry', ['dry']],
    ['fan', ['fan_only']], ['auto', ['auto', 'heat_cool']]]) {
    const name = names.find((n) => hvacModes.includes(n));
    if (name) out[panel] = name;
  }
  return out;
}

const fanModes = (a) => Array.isArray(a.fan_modes) ? a.fan_modes : [];
const swingModes = (a) => Array.isArray(a.swing_modes) ? a.swing_modes : [];
const horizontalSwingModes = (a) => Array.isArray(a.swing_horizontal_modes) ? a.swing_horizontal_modes : [];

const COLOR_MODES = ['hs', 'xy', 'rgb', 'rgbw', 'rgbww'];

/** The colour-temperature range a light reports; 2200-6500 K for one that says nothing. */
function kelvinRange(a = {}) {
  const min = Number.isFinite(a.min_color_temp_kelvin) ? a.min_color_temp_kelvin : 2200;
  const max = Number.isFinite(a.max_color_temp_kelvin) ? a.max_color_temp_kelvin : 6500;
  return { min: Math.min(min, max), max: Math.max(min, max) };
}

/**
 * What a light can do right now, from Home Assistant's attributes. A plan's `capabilities` are a
 * snapshot taken when the device was linked; the live entity wins where it says more.
 * `modes` is null when the entity does not report them.
 */
export function lightAbilities(s) {
  const a = s?.attributes || {};
  const modes = Array.isArray(a.supported_color_modes) && a.supported_color_modes.length
    ? [...a.supported_color_modes] : null;
  return { modes, ...kelvinRange(a) };
}

/** HA state object -> House Control light patch ({ on, brightness, temp, color }). */
export function lightReading(s) {
  if (offline(s)) return null;
  const a = s.attributes || {};
  if (s.entity_id?.startsWith('media_player.') || s.entity_id?.startsWith('camera.')) {
    return { on: !['off', 'standby'].includes(s.state) }; // on, idle, playing, streaming, recording…
  }
  if (s.entity_id?.startsWith('cover.')) {
    const out = { on: ['open', 'opening'].includes(s.state) };
    if (Number.isFinite(a.current_position)) {
      out.position = clamp(a.current_position / 100, 0, 1);
      out.on = out.position > 0 || out.on;
    }
    return out;
  }
  const light = { on: s.state === 'on' };
  if (s.state === 'on' && Number.isFinite(a.brightness)) light.brightness = clamp(a.brightness / 255, 0.05, 1);
  if (a.color_mode === 'color_temp' && Number.isFinite(a.color_temp_kelvin)) {
    const { min, max } = kelvinRange(a);
    light.temp = clamp(a.color_temp_kelvin, min, max);
    light.color = null;
  } else if (COLOR_MODES.includes(a.color_mode) && Array.isArray(a.rgb_color)) {
    light.color = hex(...a.rgb_color);
  }
  return light;
}

/** HA climate state -> { ac patch, features }. */
export function acReading(s) {
  if (offline(s)) return null;
  const a = s.attributes || {};
  const modes = modeTable(a.hvac_modes);
  const ac = { on: s.state !== 'off' };
  ac.idle = s.state !== 'off' && (a.hvac_action === 'idle' || a.hvac_action === 'off');
  const mode = Object.entries(modes).find(([, n]) => n === s.state)?.[0];
  if (mode) ac.mode = mode;
  if (Number.isFinite(a.temperature)) ac.target = a.temperature;
  else if (Number.isFinite(a.target_temp_low) && Number.isFinite(a.target_temp_high)) {
    ac.target = Math.round((a.target_temp_low + a.target_temp_high) / 2);
  }
  if (Number.isFinite(a.current_temperature)) ac.roomTemp = a.current_temperature;
  ac.fan = a.fan_mode ?? null;
  ac.swing = a.swing_mode ?? null;
  ac.swingHorizontal = a.swing_horizontal_mode ?? null;
  const presets = a.preset_modes || [];
  if (presets.includes('sleep')) ac.sleep = a.preset_mode === 'sleep';
  if (presets.includes('eco')) ac.eco = a.preset_mode === 'eco';
  const features = {
    modes: ['cool', 'heat', 'dry', 'fan', 'auto'].filter((m) => modes[m]),
    fans: fanModes(a),
    swings: swingModes(a),
    horizontalSwings: horizontalSwingModes(a),
    sleep: presets.includes('sleep'),
    eco: presets.includes('eco'),
  };
  return { ac, features };
}

/** A temperature sensor's reading in °C, or null. */
function temperature(s) {
  if (offline(s)) return null;
  const t = Number(s.state);
  if (!Number.isFinite(t)) return null;
  return s.attributes?.unit_of_measurement === '°F' ? (t - 32) * 5 / 9 : t;
}

/** House Control patch -> list of [domain, service, data] Home Assistant service calls. */
// house3d: colour, white and brightness changes fade through the user's own script.light_soft_fade
// (HA scripts.yaml + custom_templates/hall_animations.jinja). It expands groups, walks IKEA KAJPLATS
// bulbs around the band where they show colours as green (kaj_bri / kaj_tr), and steps Tapo L530s,
// which ignore native fades. A native `transition` is never sent from here: it flashes a KAJPLATS
// green and a Tapo ignores it. Without that script: instant, as before.
const FADE_SCRIPT = 'script.light_soft_fade';
const FADE_SECONDS = 0.6;
function hsOfRgb([r, g, b]) {
  const mx = Math.max(r, g, b) / 255, mn = Math.min(r, g, b) / 255, d = mx - mn;
  const [R, G, B] = [r / 255, g / 255, b / 255];
  let h = 0;
  if (d > 0) h = mx === R ? (60 * (G - B) / d + 360) % 360 : mx === G ? 60 * (B - R) / d + 120 : 60 * (R - G) / d + 240;
  return [Math.round(h * 10) / 10, Math.round((mx > 0 ? d / mx : 0) * 1000) / 10];
}
/** The light_soft_fade target for a patch: { hs | kelvin, brightness }, or null for a lamp without colour.
 *  brightness is always sent: the script reads `to.brightness` and stops with an error without it
 *  (a temperature or colour change alone then did nothing). Unchanged = the lamp's current level. */
function fadeTarget(patch, stateObj, rgb, current) {
  const a = stateObj?.attributes || {};
  const t = {};
  if (rgb) t.hs = hsOfRgb(rgb);
  else if (Number.isFinite(patch.temp)) t.kelvin = Math.round(patch.temp);
  else if (stateObj?.state === 'on' && a.color_mode === 'color_temp' && a.color_temp_kelvin) t.kelvin = a.color_temp_kelvin;
  else if (stateObj?.state === 'on' && Array.isArray(a.hs_color) && ['hs', 'xy', 'rgb', 'rgbw', 'rgbww'].includes(a.color_mode)) t.hs = a.hs_color;
  else return null;
  const level = Number.isFinite(patch.brightness) ? patch.brightness
    : Number.isFinite(current?.brightness) ? current.brightness
    : stateObj?.state === 'on' && Number.isFinite(a.brightness) ? a.brightness / 255 : 1;
  t.brightness = Math.max(1, Math.min(255, Math.round(level * 255)));
  return t;
}

export function callsFor(entity, patch, current, stateObj, states = null) {
  const domain = entity.split('.')[0];
  const target = { entity_id: entity };
  const call = (service, data = {}, d = domain) => [d, service, { ...target, ...data }];

  if (domain === 'switch' || domain === 'fan' || domain === 'input_boolean' || domain === 'media_player' || domain === 'camera') {
    if (typeof patch.on !== 'boolean') return [];
    return [call(patch.on ? 'turn_on' : 'turn_off')];
  }
  if (domain === 'cover') {
    if (Number.isFinite(patch.position)) {
      const pos = Math.round(clamp(patch.position, 0, 1) * 100);
      if (pos === 0) return [call('close_cover')];
      if (pos === 100) return [call('open_cover')];
      return [call('set_cover_position', { position: pos })];
    }
    if (typeof patch.on !== 'boolean') return [];
    return [call(patch.on ? 'open_cover' : 'close_cover')];
  }
  if (domain === 'light') {
    if (patch.on === false) return [call('turn_off')];
    const data = {};
    if (Number.isFinite(patch.brightness)) data.brightness_pct = Math.round(patch.brightness * 100);
    const rgb = rgbOf(patch.color);
    if (rgb) data.rgb_color = rgb;
    // One colour at a time: Home Assistant refuses a call that asks for both, and the command queue
    // can carry both when the person goes back to white and picks a colour before the first lands.
    else if (Number.isFinite(patch.temp)) data.color_temp_kelvin = Math.round(patch.temp);
    if (!Object.keys(data).length && patch.on !== true) return [];
    // house3d: a colour / white / brightness change fades (see FADE_SCRIPT); a plain on stays instant
    const fade = Object.keys(data).length && states?.[FADE_SCRIPT] ? fadeTarget(patch, stateObj, rgb, current) : null;
    if (fade) return [['script', 'turn_on', { entity_id: FADE_SCRIPT, variables: { lights: entity, to: fade, seconds: FADE_SECONDS } }]];
    return [call('turn_on', data)];
  }
  if (domain !== 'climate') return [];

  const a = stateObj?.attributes || {};
  const modes = modeTable(a.hvac_modes);
  const out = [];
  if (patch.on === false) return [call('set_hvac_mode', { hvac_mode: 'off' })];
  if (patch.on === true || patch.mode) {
    // Off, a climate entity forgets its mode: pick heat or cool from the room temperature.
    const wasOff = !stateObj || stateObj.state === 'off';
    const guess = Number.isFinite(current?.roomTemp) && Number.isFinite(current?.target) && current.roomTemp < current.target ? 'heat' : 'cool';
    const mode = patch.mode || (wasOff ? guess : current?.mode) || guess;
    const name = modes[mode] || Object.values(modes)[0];
    if (name) out.push(call('set_hvac_mode', { hvac_mode: name }));
  }
  if (Number.isFinite(patch.target)) out.push(call('set_temperature', { temperature: patch.target }));
  if (typeof patch.fan === 'string' && fanModes(a).includes(patch.fan)) out.push(call('set_fan_mode', { fan_mode: patch.fan }));
  if (typeof patch.swing === 'string' && swingModes(a).includes(patch.swing)) out.push(call('set_swing_mode', { swing_mode: patch.swing }));
  if (typeof patch.swingHorizontal === 'string' && horizontalSwingModes(a).includes(patch.swingHorizontal)) {
    out.push(call('set_swing_horizontal_mode', { swing_horizontal_mode: patch.swingHorizontal }));
  }
  for (const preset of ['sleep', 'eco']) {
    if (typeof patch[preset] === 'boolean') out.push(call('set_preset_mode', { preset_mode: patch[preset] ? preset : 'none' }));
  }
  return out;
}

// ---------- the live link between a plan and Home Assistant ----------

const devices = new Map(); // plan device id -> { kind, entity, sensor }

export function bindPlan(config) {
  devices.clear();
  const ha = (l) => (l?.service === LINK && l.id ? l.id : null);
  for (const l of config.lights) if (ha(l.link)) devices.set(l.id, { kind: 'light', entity: l.link.id });
  for (const a of config.acs) {
    if (ha(a.link) || ha(a.sensor)) devices.set(a.id, { kind: 'ac', entity: ha(a.link), sensor: ha(a.sensor) });
  }
}

export const isLinkedHere = (id) => devices.has(id);

/** Sends one store command to Home Assistant. Rejects when HA refuses, so the store rolls back. */
export async function command({ id, patch, state }) {
  const dev = devices.get(id);
  const hass = getHass();
  if (!dev?.entity || !hass) return; // simulated device
  const calls = callsFor(dev.entity, patch, state, hass.states[dev.entity], hass.states);
  for (const [domain, service, data] of calls) {
    const { entity_id, ...rest } = data;
    await hass.callService(domain, service, rest, { entity_id });
  }
}

// house3d: devices to report again at the next poll although their state object is unchanged
// (the store asks once a command has settled, see store.onSettled).
const stale = new Set();
export const resync = (id) => { stale.add(id); };

/** Watches the linked entities and reports their changes as `applyRemote` updates. */
export function watch(apply, { interval = 250 } = {}) {
  // house3d: per plan item, not per entity: two items can share one entity (a bike and the plug
  // its charger is on); keyed by entity, only the first of them would hear of a change.
  const seen = new Map(); // item id -> { s, t }: last state objects (the frontend replaces them on change)
  let first = true;
  const tick = () => {
    const hass = getHass();
    if (!hass) return;
    const update = { lights: {}, acs: {}, features: {} };
    let any = false;
    for (const [id, dev] of devices) {
      const s = dev.entity ? hass.states[dev.entity] : null;
      const t = dev.sensor ? hass.states[dev.sensor] : null;
      const last = seen.get(id);
      const forced = stale.delete(id);
      const changed = forced || first || !last || last.s !== s || last.t !== t;
      if (!changed) continue;
      seen.set(id, { s, t });
      if (dev.kind === 'light') {
        const r = lightReading(s);
        if (r) { update.lights[id] = r; any = true; }
        // An unavailable entity reports no attributes: keep what it last said rather than falling
        // back to the plan's snapshot and the default range.
        if (s && !offline(s)) (update.abilities ||= {})[id] = lightAbilities(s);
      } else {
        const r = s ? acReading(s) : null;
        const patch = r ? { ...r.ac } : {};
        const room = temperature(t);
        if (room != null) patch.roomTemp = room;
        if (Object.keys(patch).length) { update.acs[id] = patch; any = true; }
        if (r) update.features[id] = r.features;
      }
    }
    first = false;
    if (any) apply(update);
  };
  tick();
  const timer = setInterval(tick, interval);
  return () => clearInterval(timer);
}

// ---------- the editor: Home Assistant's entities, and where the plan is kept ----------

/** Every entity a plan item can link to, in the shape the editor's device pickers expect. */
export function listDevices({ domains } = {}) {
  const hass = getHass();
  if (!hass) return [];
  const areaOf = (eid) => {
    const e = hass.entities?.[eid];
    const area = e?.area_id || hass.devices?.[e?.device_id]?.area_id;
    return area ? hass.areas?.[area]?.name || area : null;
  };
  const out = [];
  for (const [eid, s] of Object.entries(hass.states)) {
    const reg = hass.entities?.[eid];
    if (!domains && (reg?.hidden || reg?.entity_category)) continue; // omit diagnostics from the general device list
    const domain = eid.split('.')[0];
    if (domains && !domains.includes(domain)) continue;
    const a = s.attributes || {};
    const d = { service: LINK, id: eid, name: a.friendly_name || eid, room: areaOf(eid), online: !offline(s) };
    if (domains) {
      out.push(d);
    } else if (domain === 'light') {
      const modes = a.supported_color_modes || [];
      const caps = [];
      if (modes.some((m) => m !== 'onoff')) caps.push('brightness');
      if (modes.includes('color_temp')) caps.push('temp');
      if (modes.some((m) => ['hs', 'xy', 'rgb', 'rgbw', 'rgbww'].includes(m))) caps.push('color');
      out.push({ ...d, kind: 'light', capabilities: caps, detail: `light · ${modes.join(', ') || 'on/off'}` });
    } else if (['switch', 'fan', 'input_boolean'].includes(domain)) {
      out.push({ ...d, kind: 'light', capabilities: [], detail: `${domain} · ${a.device_class || 'on/off'}` });
    } else if (domain === 'media_player') {
      out.push({ ...d, kind: 'light', capabilities: [], detail: `media player · ${a.device_class || 'on/off'}` });
    } else if (domain === 'cover') {
      out.push({ ...d, kind: 'light', capabilities: [], detail: `cover · ${a.device_class || 'curtain'}` });
    } else if (domain === 'camera') {
      out.push({ ...d, kind: 'light', capabilities: [], detail: 'camera · mjpeg' });
    } else if (domain === 'climate') {
      out.push({ ...d, kind: 'ac', min: a.min_temp, max: a.max_temp, detail: `climate · ${(a.hvac_modes || []).join(', ')}` });
    } else if (domain === 'sensor' && (a.device_class === 'temperature' || ['°C', '°F'].includes(a.unit_of_measurement))) {
      out.push({ ...d, kind: 'sensor', detail: 'temperature sensor' });
    }
  }
  // alphabetical by name (the area still shows after it in the pickers)
  return out.sort((p, q) => p.name.localeCompare(q.name, undefined, { sensitivity: 'base', numeric: true })
    || p.id.localeCompare(q.id));
}

// The plan lives in Home Assistant itself: preferentially in the House 3D integration's Store
// (via house3d/plan/*), falling back to the legacy hidden dashboard ("house3d-data") when the
// static files are deployed without the integration.
const STORE = 'house3d-data';
const PLAN_GET = 'house3d/plan/get';
const PLAN_SAVE = 'house3d/plan/save';

function resolvePlanId(planId) {
  if (typeof planId === 'string' && planId.trim()) return planId.trim();
  try {
    const q = new URLSearchParams(location.search).get('plan');
    return q && q.trim() ? q.trim() : null;
  } catch {
    return null;
  }
}

export async function loadStoredPlan(planId) {
  const hass = getHass();
  if (!hass?.callWS) return null;
  const pid = resolvePlanId(planId);
  try {
    const msg = pid ? { type: PLAN_GET, plan_id: pid } : { type: PLAN_GET };
    const res = await hass.callWS(msg);
    if (res?.plan) return res.plan;
    if (pid && pid !== 'default') return null; // new multi-plan entry not saved yet
  } catch { /* integration not installed yet; fall back to legacy storage */ }
  if (pid && pid !== 'default') return null;
  try {
    const cfg = await hass.callWS({ type: 'lovelace/config', url_path: STORE });
    return cfg?.house3d_plan || null;
  } catch {
    return null; // nothing saved yet
  }
}

export async function saveStoredPlan(plan, planId) {
  const hass = getHass();
  if (!hass?.callWS) throw new Error('Open this page from Home Assistant to save');
  if (!hass.user?.is_admin) throw new Error('Only a Home Assistant admin can change the plan');
  const pid = resolvePlanId(planId);
  try {
    const msg = pid ? { type: PLAN_SAVE, plan, plan_id: pid } : { type: PLAN_SAVE, plan };
    await hass.callWS(msg);
    return;
  } catch (err) {
    if (err?.code !== 'unknown_command') throw err;
  }
  let prev = null;
  try { prev = (await hass.callWS({ type: 'lovelace/config', url_path: STORE }))?.house3d_plan || null; } catch { /* first save */ }
  await hass.callWS({ type: 'lovelace/config/save', url_path: STORE, config: {
    views: [], house3d_plan: plan, house3d_plan_prev: prev, saved: new Date().toISOString(), by: hass.user?.name || null,
  } });
}

// ---------- groups: HA entities that list member entities (light groups, group.*) ----------

/** The plan's devices grouped the way Home Assistant groups them: [{ id, name, members }]. */
export function findGroups(config) {
  const hass = getHass();
  if (!hass) return [];
  const planOf = new Map(); // entity -> every plan item linked to it (a bike and its charger's plug share one)
  for (const l of config.lights) if (l.link?.service === LINK && l.link.id) planOf.set(l.link.id, [...(planOf.get(l.link.id) || []), l.id]);
  const expand = (eid, seen = new Set()) => {
    if (seen.has(eid)) return [];
    seen.add(eid);
    const m = hass.states[eid]?.attributes?.entity_id;
    return Array.isArray(m) ? m.flatMap((x) => expand(x, seen)) : [eid];
  };
  const out = [];
  for (const [eid, s] of Object.entries(hass.states)) {
    if (!Array.isArray(s.attributes?.entity_id)) continue;
    if (!['light', 'switch', 'group', 'fan', 'media_player'].includes(eid.split('.')[0])) continue;
    const members = [...new Set(expand(eid).flatMap((e) => planOf.get(e) || []))];
    if (members.length >= 2) out.push({ id: eid, name: s.attributes.friendly_name || eid, members });
  }
  // smaller groups first: they are the specific ones
  return out.sort((a, b) => a.members.length - b.members.length || a.name.localeCompare(b.name));
}

/** Switches a whole group in Home Assistant (members report back through watch()). */
export async function setGroup(entity, on) {
  const hass = getHass();
  if (!hass) return;
  const domain = entity.split('.')[0] === 'group' ? 'homeassistant' : entity.split('.')[0];
  await hass.callService(domain, on ? 'turn_on' : 'turn_off', {}, { entity_id: entity });
}

/** Calls back with Home Assistant's sun ({ azimuth, elevation, state }) whenever it moves. */
export function watchSun(cb, { interval = 5000 } = {}) {
  let last = null;
  const tick = () => {
    const s = getHass()?.states?.['sun.sun'];
    if (!s || s === last) return;
    last = s;
    cb({ azimuth: Number(s.attributes.azimuth), elevation: Number(s.attributes.elevation), state: s.state });
  };
  tick();
  const t = setInterval(tick, interval);
  return () => clearInterval(t);
}

/** Calls back with Home Assistant's weather entity state whenever it changes. */
export function watchWeather(entityId, cb, { interval = 5000 } = {}) {
  if (!entityId) return () => {};
  let last = undefined;
  const tick = () => {
    const s = getHass()?.states?.[entityId] || null;
    if (s === last) return;
    last = s;
    if (offline(s)) { cb(null); return; }
    const a = s.attributes || {};
    cb({
      state: String(s.state || '').toLowerCase(),
      temperature: Number.isFinite(Number(a.temperature)) ? Number(a.temperature) : null,
      windSpeed: Number.isFinite(Number(a.wind_speed)) ? Number(a.wind_speed) : null,
      windBearing: Number.isFinite(Number(a.wind_bearing)) ? Number(a.wind_bearing) : null,
      humidity: Number.isFinite(Number(a.humidity)) ? Number(a.humidity) : null,
      cloudCoverage: Number.isFinite(Number(a.cloud_coverage)) ? Number(a.cloud_coverage) : null,
    });
  };
  tick();
  const t = setInterval(tick, interval);
  return () => clearInterval(t);
}

// ---------- media players (TV / soundbar sheets) ----------

/** The live Home Assistant state of an entity, or null. */
export const entityState = (entity) => getHass()?.states?.[entity] || null;

export function tvPictureSource(entity) {
  const state = entityState(entity);
  const picture = state?.attributes?.entity_picture;
  if (offline(state) || ['off', 'standby'].includes(state.state) || typeof picture !== 'string' || !picture) return null;
  try {
    const url = new URL(picture, standaloneInfo()?.url || location.origin);
    if (['http:', 'https:'].includes(url.protocol) && !url.username && !url.password) return url.href;
  } catch { /* Invalid picture URL. */ }
  return null;
}

function cameraProxyURL(entity, kind) {
  const state = entityState(entity);
  if (offline(state) || ['off', 'standby'].includes(state.state)) return null;
  const a = state.attributes || {};
  let token = typeof a.access_token === 'string' && a.access_token ? a.access_token : '';
  if (!token && typeof a.entity_picture === 'string') {
    try { token = new URL(a.entity_picture, location.origin).searchParams.get('token') || ''; } catch { /* ignore */ }
  }
  if (!token) return null;
  const base = standaloneInfo()?.url || location.origin;
  const path = kind === 'stream' ? 'camera_proxy_stream' : 'camera_proxy';
  return `${base.replace(/\/$/, '')}/api/${path}/${encodeURIComponent(entity)}?token=${encodeURIComponent(token)}`;
}

/** Whether a Home Assistant camera.* entity advertises CameraEntityFeature.ON_OFF (bit 0 = 1). */
export function cameraSupportsPower(entity) {
  if (!entity?.startsWith('camera.')) return false;
  const sf = entityState(entity)?.attributes?.supported_features;
  return Number.isFinite(sf) && (sf & 1) !== 0;
}

/** MJPEG stream URL for a linked Home Assistant camera.* entity. */
export function cameraStreamURL(cfg) {
  if (cfg?.link?.id?.startsWith('camera.')) return cameraProxyURL(cfg.link.id, 'stream');
  return null;
}

/** Single-frame snapshot fallback URL for a linked HA camera.* entity. */
export function cameraSnapshotURL(cfg) {
  if (!cfg?.link?.id?.startsWith('camera.')) return null;
  const url = cameraProxyURL(cfg.link.id, 'snapshot');
  return url ? `${url}&_t=${Date.now()}` : null;
}

export async function loadTVPicture(source, signal) {
  const url = new URL(source);
  const origin = standaloneInfo()?.url || location.origin;
  const hass = getHass();
  // HA proxy URLs often carry their own image token. Only attach the session
  // credential to a same-origin API request that needs one.
  const response = url.origin === origin && url.pathname.startsWith('/api/') && !url.searchParams.has('token') && hass?.fetchWithAuth
    ? await hass.fetchWithAuth(url.pathname + url.search, { signal, redirect: 'error' })
    : await fetch(url, { signal, credentials: 'omit' });
  if (!response.ok) throw new Error(`TV picture: HTTP ${response.status}`);
  return response.blob();
}

/** house3d: the HA device model behind an entity ('' if unknown), e.g. to spot IKEA KAJPLATS bulbs. */
export function deviceModel(entity) {
  const hass = getHass();
  return hass?.devices?.[hass?.entities?.[entity]?.device_id]?.model || '';
}

/** Calls a media_player service on an entity (volume, mute, source, sound mode, play/pause…). */
export async function mediaCall(entity, service, data = {}) {
  const hass = getHass();
  if (!hass) throw new Error('Not connected to Home Assistant');
  await hass.callService('media_player', service, data, { entity_id: entity });
}

/** Any Home Assistant service on an entity (remote.send_command, script.…). */
export async function serviceCall(domain, service, data = {}, entity = null) {
  const hass = getHass();
  if (!hass) throw new Error('Not connected to Home Assistant');
  await hass.callService(domain, service, data, entity ? { entity_id: entity } : undefined);
}

/** Live presence state; popupTrigger is true, false, or null (missing/unavailable). */
export function watchPresence(config, cb, { interval = 500 } = {}) {
  const items = config.lights.filter((l) => (l.type === 'presence' || l.type === 'camera') && (l.presence || l.inBed || (l.type === 'camera' && l.popup > 0 && l.moving)));
  if (!items.length) return () => {};
  const last = new Map();
  const on = (s) => s?.state === 'on';
  const tick = () => {
    const st = getHass()?.states;
    for (const l of items) {
      const dist = st?.[l.distance];
      let m = dist ? Number(dist.state) : NaN;
      const unit = dist?.attributes?.unit_of_measurement;
      if (unit === 'cm') m /= 100; else if (unit === 'mm') m /= 1000; else if (unit === 'ft') m *= 0.3048;
      const trigger = l.type === 'camera' && l.popup > 0 ? st?.[l.moving || l.presence]?.state : null;
      const s = { present: on(st?.[l.presence]), moving: on(st?.[l.moving]), distance: Number.isFinite(m) ? Math.round(m * 20) / 20 : null,
        inBed: on(st?.[l.inBed]), popupTrigger: trigger === 'on' ? true : trigger === 'off' ? false : null };
      const key = JSON.stringify(s);
      if (last.get(l.id) !== key) { last.set(l.id, key); cb(l.id, s); }
    }
  };
  const rebase = () => { last.clear(); tick(); };
  document.addEventListener('visibilitychange', rebase);
  tick();
  const t = setInterval(tick, interval);
  return () => { clearInterval(t); document.removeEventListener('visibilitychange', rebase); };
}

/** Observe the car's state entities without exposing any commands. */
export function watchCarCharging(config, cb, { interval = 500 } = {}) {
  const cars = config.lights.filter((l) => l.type === 'car');
  if (!cars.length) return () => {};
  const last = new Map();
  const tick = () => {
    const states = getHass()?.states;
    for (const car of cars) {
      const plug = states?.[car.plugConnected]?.state;
      const charge = states?.[car.charging]?.state;
      const power = states?.[car.powered]?.state;
      const powered = power === (car.powered?.startsWith('lock.') ? 'unlocked' : 'on');
      const connected = plug === 'on';
      const charging = connected && charge === 'on';
      const known = plug === 'off' || (connected && (charge === 'on' || charge === 'off' || !car.charging));
      const key = (connected ? 1 : 0) | (charging ? 2 : 0) | (known ? 4 : 0) | (powered ? 8 : 0);
      if (last.get(car.id) === key) continue;
      last.set(car.id, key);
      cb(car.id, { connected, charging, known, powered });
    }
  };
  tick();
  const timer = setInterval(tick, interval);
  return () => clearInterval(timer);
}

export function watchVacuumPositions(config, cb, { interval = 500 } = {}) {
  const vacuums = config.lights.filter((l) => l.type === 'vacuum' && l.vacuumEntity)
    .map((l) => ({ l, track: trackVacuum(l), previous: null, cleaning: false, docked: false, offline: false }));
  if (!vacuums.length) return () => {};
  const tick = () => {
    const states = getHass()?.states;
    for (const item of vacuums) {
      const entity = states?.[item.l.vacuumEntity];
      const next = item.track(entity);
      const cleaning = next !== null && entity.state === 'cleaning';
      const docked = next !== null && entity.state === 'docked';
      const disconnected = Boolean(states) && (offline(entity) || entity.state === 'offline');
      if (next?.[0] === item.previous?.[0] && next?.[1] === item.previous?.[1] &&
          cleaning === item.cleaning && docked === item.docked && disconnected === item.offline) continue;
      item.previous = next;
      item.cleaning = cleaning;
      item.docked = docked;
      item.offline = disconnected;
      cb(item.l.id, next, { cleaning, docked, offline: disconnected });
    }
  };
  tick();
  const timer = setInterval(tick, interval);
  return () => clearInterval(timer);
}
