// Home editor (a window on the Mac, full screen on the iPhone): a top-down plan you can drag
// things around on, an inspector for the selected item, a live 3D preview and the links to
// real devices. On a phone the same pieces are laid out for a finger: the plan fills the
// screen, the inspector is a sheet from the bottom, pinch zooms and drag pans.
import './editor.css';
import { normalize, loadRawConfig, LIGHT_KINDS, FLOOR_KINDS, isLinked, levelsOf, RESTING, surfaceUnder, hasFixedColour, ledState, CAR_STYLES, DEFAULT_CAR_STYLE, CABINET_AC_RADIUS, CAMERA_POPUP_MAX } from '../config.js';
import { createWorld } from '../three/world.js';
import { FURNITURE_TYPES, footprint } from '../three/furniture.js';
import { h, clamp } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import { isNative, isPhone, call, post, haptic, incoming, canCommand } from '../bridge.js';
import { createConnections, entityPicker } from './connections.js';
import { getHass, listDevices, standaloneInfo } from '../ha.js';
import { QUALITY, pinnedQuality, pinQuality } from '../three/quality.js';
import { t, tc, tn } from '../i18n.js';

const SVG = 'http://www.w3.org/2000/svg';
const sv = (tag, attrs = {}, ...kids) => {
  const el = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) if (v != null) el.setAttribute(k, v);
  el.append(...kids.filter((k) => k != null));
  return el;
};

const KEYS = { room: 'rooms', light: 'lights', ac: 'acs', furniture: 'furniture', opening: 'openings', scene: 'scenes' };
const TITLES = {
  room: t('Rooms'), light: t('Lights'), ac: t('Air conditioners'), furniture: t('Furniture'),
  opening: t('Doors & windows'), scene: t('Scenes'),
};
const ADD_LABELS = {
  room: t('Add a room'), light: t('Add a lamp'), switch: t('Add a switch'), outlet: t('Add an outlet'),
  device: t('Add a device'), ac: t('Add an air conditioner'), door: t('Add a door'), window: t('Add a window'),
  stairs: t('Add stairs'), furniture: t('Add furniture'), opening: t('Add a door or window'), scene: t('Add a scene'),
  curtain: t('Add a curtain'), camera: t('Add a camera'),
};
// Display names only: option values and the names stored in plans stay unchanged.
const FIXTURE_LABELS = {
  ceiling: t('Ceiling light'), pendant: t('Pendant light'), spots: t('Spotlights'), floor: t('Floor lamp'),
  table: t('Table lamp'), strip: t('Light strip'), switch: t('Wall switch'), outlet: t('Outlet'),
  ceilingFan: t('Ceiling fan'), fan: t('Fan'), tv: t('TV'), soundbar: t('Soundbar'), speaker: t('Speaker'),
  appliance: t('Appliance'), washer: t('Washing machine'), dryer: t('Dryer'), fridge: t('Fridge'),
  presence: t('Presence sensor'), bike: t('Bike'), car: t('Car'), vacuum: t('Robot vacuum'), floorFan: t('Floor fan'),
  curtain: t('Curtain'), camera: t('Camera'),
};
const CAR_STYLE_LABELS = {
  'li-one': t('Li (SUV)'),
  su7: t('Xiaomi SU7'),
  mpv: t('MPV'),
  mini: t('Mini EV'),
};
const FURNITURE_LABELS = {
  rug: t('Rug'), sofa: t('Sofa'), armchair: t('Armchair'), coffeeTable: t('Coffee table'),
  tv: FIXTURE_LABELS.tv, tvStand: t('TV stand'), sideboard: t('Sideboard'), diningSet: t('Dining set'),
  island: t('Kitchen island'), kitchen: t('Kitchen cabinets'), fridge: FIXTURE_LABELS.fridge, bed: t('Bed'),
  nightstand: t('Nightstand'), dresser: t('Dresser'), plant: t('Plant'), vanity: t('Bathroom vanity'),
  bathtub: t('Bathtub'), toilet: t('Toilet'), desk: t('Desk'), wardrobe: t('Wardrobe'), bookshelf: t('Bookshelf'),
  stairs: t('Stairs'),
};
const FLOOR_LABELS = { oak: t('Oak'), walnut: t('Walnut'), tile: t('Tile'), stone: t('Stone') };
const WALL_LABELS = { north: t('North wall'), east: t('East wall'), south: t('South wall'), west: t('West wall') };
const OPENING_LABELS = { door: t('Door'), open: t('Open passage'), window: t('Window') };
const AC_LABELS = { ac: t('Wall air conditioner'), cabinet: t('Floor-standing air conditioner'), thermostat: t('Thermostat (wall screen)') };
const AC_WALL_ANGLE = { north: 0, east: -90, south: 180, west: 90 };
const SCAN_LABELS = { ...FIXTURE_LABELS, ...FURNITURE_LABELS, ...AC_LABELS, bicycle: FIXTURE_LABELS.bike };
const labelFor = (labels, id) => Object.hasOwn(labels, id) ? labels[id] : id;
const labeled = (ids, labels) => ids.map((id) => [id, labelFor(labels, id)]);
const FLOOR_FILL = { oak: '#4a3d2e', walnut: '#3c2f28', tile: '#39424b', stone: '#30353c' };
const WALLS = ['north', 'east', 'south', 'west'];
const LEVEL_NAMES = ['Ground floor', 'First floor', 'Second floor', 'Third floor', 'Fourth floor', 'Fifth floor'];
// Floors are added with one of these English names and the plan keeps it as written; this is how
// those names read in the app's language. The match is on the name alone, so a floor renamed by
// hand to one of them reads the same way.
const LEVEL_LABELS = {
  'Ground floor': t('Ground floor'), 'First floor': t('First floor'), 'Second floor': t('Second floor'),
  'Third floor': t('Third floor'), 'Fourth floor': t('Fourth floor'), 'Fifth floor': t('Fifth floor'),
  'Basement': t('Basement'),
};
const FLOOR_NUMBER = /^Floor (\d+)$/; // the name past the five above
const HANDLES = { nw: [0, 0], n: [0.5, 0], ne: [1, 0], e: [1, 0.5], se: [1, 1], s: [0.5, 1], sw: [0, 1], w: [0, 0.5] };
const MIN_ROOM = 0.6; // metres, either way
const SCENE_ICONS = [
  ['sun', t('Sun')], ['sofa', FURNITURE_LABELS.sofa], ['film', t('Film')], ['moon', t('Moon')],
  ['door', OPENING_LABELS.door], ['table', t('Table')], ['bed', FURNITURE_LABELS.bed], ['tv', FIXTURE_LABELS.tv],
  ['power', t('Power')], ['sparkles', t('Sparkles')],
];
const REGIONS = [
  ['eu', t('Central Europe')], ['eu-w', t('Western Europe')], ['us', t('Western America')], ['us-e', t('Eastern America')],
  ['cn', t('China')], ['in', t('India')], ['sg', t('Singapore')],
];

const round = (v, step = 0.05) => Math.round(v / step) * step;
const fix = (v) => Math.round(v * 1000) / 1000;
// house3d: the editor runs in the same frame as the dashboard; leaving it goes back there.
const closeEditor = () => {
  const u = new URL(location.href);
  u.searchParams.delete('mode');
  u.searchParams.delete('section');
  location.href = u.toString();
};
// house3d: plan symbols for wall plates and devices (lucide icons drawn into the SVG plan).
const GLYPH_TYPES = ['switch', 'outlet', 'ceilingFan', 'fan', 'tv', 'speaker', 'appliance', 'washer', 'dryer', 'fridge', 'presence', 'bike', 'car', 'vacuum', 'floorFan', 'camera'];
const FACING_TYPES = ['speaker', 'tv', 'fan', 'washer', 'dryer', 'fridge', 'presence', 'bike', 'car', 'vacuum', 'floorFan', 'curtain', 'camera'];
// footprint [width, depth] of devices drawn as boxes on the plan (matches three/lights.js)
const BOX_TYPES = {
  fridge: () => [0.7, 0.68], washer: () => [0.6, 0.6], dryer: () => [0.6, 0.6], bike: () => [0.62, 1.86], floorFan: () => [0.38, 0.22],
  car: (l) => {
    const s = l.scale ?? 1;
    const spec = CAR_STYLES[l.model] || CAR_STYLES[DEFAULT_CAR_STYLE];
    return [spec.width * s, spec.length * s];
  },
  vacuum: () => [0.46, 0.62],
  tv: (l) => [(l.length ?? 1.25) + 0.03, 0.1], appliance: (l) => [l.length ?? 0.4, l.length ?? 0.4], speaker: () => [0.22, 0.2],
  curtain: (l) => [l.length ?? 1.6, 0.16],
}; // drawn with an arrow on the side they face (the soundbar too)
function planGlyph(name, x, y, size, counterRot = 0) {
  // The icon's shapes are copied into a plain <g> (scaled from lucide's 24-unit box, centred on
  // x, y). A nested <svg> is placed differently by Chrome/Edge and Firefox at this tiny scale.
  const src = icon(name, 24, 2.2);
  const g = document.createElementNS(SVG, 'g');
  const k = size / 24;
  g.setAttribute('transform', `rotate(${counterRot} ${x} ${y}) translate(${x - 12 * k} ${y - 12 * k}) scale(${k})`);
  g.setAttribute('class', 'p-glyph');
  for (const [a, v] of [['fill', 'none'], ['stroke', 'currentColor'], ['stroke-width', '2.2'], ['stroke-linecap', 'round'], ['stroke-linejoin', 'round']]) g.setAttribute(a, v);
  g.append(...[...src.childNodes]);
  return g;
}

// The outline of a union of rectangles [x, z, w, d]: every edge piece not shared with another
// rectangle of the same union, as [x1, z1, x2, z2] lines.
function unionOutline(rects) {
  const out = [];
  const E = 1e-6;
  for (const [x, z, w, d] of rects) {
    const edges = [[x, z, x + w, z, 'h', -1], [x, z + d, x + w, z + d, 'h', 1], [x, z, x, z + d, 'v', -1], [x + w, z, x + w, z + d, 'v', 1]];
    for (const [ax, az, bx, bz, o, side] of edges) {
      const c = o === 'h' ? az : ax;
      let pieces = [[o === 'h' ? ax : az, o === 'h' ? bx : bz]];
      for (const [qx, qz, qw, qd] of rects) {
        // a neighbour on the other side of this edge covers part of it
        const touches = o === 'h' ? (side < 0 ? Math.abs(qz + qd - c) < E : Math.abs(qz - c) < E)
          : (side < 0 ? Math.abs(qx + qw - c) < E : Math.abs(qx - c) < E);
        if (!touches) continue;
        const [lo, hi] = o === 'h' ? [qx, qx + qw] : [qz, qz + qd];
        pieces = pieces.flatMap(([p0, p1]) => [[p0, Math.min(p1, lo)], [Math.max(p0, hi), p1]].filter(([u, v]) => v - u > E));
      }
      for (const [p0, p1] of pieces) out.push(o === 'h' ? [p0, c, p1, c] : [c, p0, c, p1]);
    }
  }
  return out;
}

// house3d: shortcut names for this computer (the handlers accept Ctrl and ⌘ alike)
const MAC = /Mac|iPhone|iPad/i.test(navigator.userAgentData?.platform || navigator.platform || navigator.userAgent);
const K = MAC
  ? { cmd: '⌘', alt: '⌥', shift: '⇧', del: '⌫', redo: '⇧⌘Z', plus: '⌘' }
  : { cmd: 'Ctrl+', alt: 'Alt', shift: 'Shift+', del: 'Delete', redo: 'Ctrl+Y', plus: 'Ctrl+' };

const slug = (t) => String(t).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'item';

export async function bootEditor(root) {
  let doc = structuredClone(await loadRawConfig());
  const loadedFrom = standaloneInfo();
  for (const key of Object.values(KEYS)) doc[key] ||= [];

  // "connections", "service:smartlife|homeassistant|hue|homekit": where the editor opens
  // (HOUSE_OPEN_EDITOR, or the Mac's Settings window through incoming.openSection).
  const sectionSel = (at) => (at === 'connections' ? { kind: 'connections' }
    : at.startsWith('service:') ? { kind: 'service', service: at.slice(8) }
      : at === 'tuya' ? { kind: 'service', service: 'smartlife' } : { kind: 'home' });
  let sel = sectionSel(window.__HOUSE_BOOT__?.section || new URLSearchParams(location.search).get('section') || '');
  let dirty = false;
  let world = null;
  let phone = null; // the iPhone's layout and gestures, set up by buildPhoneLayout()
  let previewLights = true;
  let level = levelsOf(doc)[0].id; // the floor being edited
  let view = null; // the part of the plan on show, a box in metres, or null to fit the floor
  const undo = [];
  const redo = [];
  const tuya = {
    info: window.__HOUSE_BOOT__?.tuya || { configured: false, accessId: '', region: 'eu' },
    account: window.__HOUSE_BOOT__?.smartLife || { connected: false, userCode: '', account: '' },
    devices: null, busy: false, error: null, qr: null,
    get linked() { return this.account.connected || this.info.configured; },
  };
  const links = createConnections({
    rerender: () => {
      renderSidebar();
      if (['connections', 'service', 'light', 'ac'].includes(sel.kind)) renderInspector();
    },
    toast,
    usedBy: () => links.usedMap(doc),
    // On the iPhone the connection screens are native ones, shown over the editor.
    onOpen: (service) => (isNative && isPhone && service ? post('openConnection', { service })
      : select(service ? { kind: 'service', service } : { kind: 'connections' })),
  });
  // house3d: a scan proposal (from the photo pipeline) to review: ?proposal=<job id>, or
  // ?proposalUrl=<json> for a local file. Nothing changes until "Apply selected".
  let proposal = null;
  (async () => {
    const q = new URLSearchParams(location.search);
    try {
      if (q.get('proposalUrl')) proposal = await (await fetch(q.get('proposalUrl'))).json();
      else if (q.get('proposal') && getHass()) {
        const cfg = await getHass().callWS({ type: 'lovelace/config', url_path: 'house3d-scans' });
        proposal = (cfg.jobs || []).find((j) => j.id === q.get('proposal'))?.proposal || null;
      }
    } catch (e) { toast(t('Could not load the scan proposal: {error}', { error: e.message || e }), true); }
    if (proposal) {
      for (const m of proposal.moves || []) m.take ??= m.views >= 2;
      for (const a of proposal.adds || []) a.take ??= false;
      select({ kind: 'proposal' });
    }
  })();

  // Smart Life signed in or out on its own screen: the overview and the pickers follow.
  const smartLifeChanged = () => links.refreshInfo().then(() => links.load({ quiet: true }));

  /* ---------- layout ---------- */

  const nameInput = h('input.title-input', { value: doc.name || t('Home'), spellcheck: 'false', 'aria-label': t('Home name') });
  nameInput.addEventListener('input', () => { snapshot('name'); doc.name = nameInput.value; touch({ inspector: sel.kind === 'home' }); });
  const status = h('div.status');
  const saveBtn = h('button.btn.primary', { onclick: save }, icon('check', 15, 2.4), t('Save & apply'));
  const hint = h('div.hint', t('Tap to select · drag what is selected · drag its round handle to turn it · pinch to zoom'));
  const levelBar = h('div.levels', { role: 'tablist', 'aria-label': t('Floors') });
  // An empty floor says how to start it.
  const emptyCard = h('div.empty-card');
  const toastEl = h('div.toast');

  const sidebar = h('aside.side');
  const plan = sv('svg', { class: 'plan', tabindex: 0, 'aria-label': t('Floor plan') });
  const inspector = h('div.inspector');
  const previewHost = h('div.preview');
  const previewToggle = h('button.chip', { onclick: () => { previewLights = !previewLights; schedulePreview(0); } });

  if (isPhone) buildPhoneLayout();
  else root.replaceChildren(h('div.editor',
    h('header.bar',
      h('div.bar-title', icon('home', 17), nameInput),
      h('div.bar-actions',
        h('button.btn', { title: t('Back to the dashboard'), onclick: () => {
          if (!dirty || confirmLeave()) closeEditor();
        } }, t('← Dashboard')),
        h('button.btn', { title: t('Undo ({shortcut})', { shortcut: `${K.cmd}Z` }), onclick: () => stepHistory(undo, redo) }, t('Undo')),
        h('button.btn', { title: t('Redo ({shortcut})', { shortcut: K.redo }), onclick: () => stepHistory(redo, undo) }, t('Redo')),
        h('button.btn', { onclick: importPlan }, t('Import…')),
        h('button.btn', { onclick: exportPlan }, t('Export…')),
        saveBtn)),
    sidebar,
    h('main.canvas', plan, levelBar, emptyCard, addBar(), zoomBar()),
    h('aside.right', h('div.preview-wrap', previewHost, previewToggle), inspector),
    h('footer.foot', status),
    toastEl));

  // Leaving with unsaved changes takes a second press within 4 s (no blocking dialogs).
  let leaveArmed = 0;
  function confirmLeave() {
    if (Date.now() - leaveArmed < 4000) return true;
    leaveArmed = Date.now();
    toast(t('Unsaved changes — press again to leave without saving'), true);
    return false;
  }

  /* ---------- history ---------- */

  let lastSnapshotKey = null;
  function snapshot(key = null) {
    if (key && key === lastSnapshotKey) return; // coalesce a drag or a burst of typing into one step
    lastSnapshotKey = key;
    undo.push(JSON.stringify(doc));
    if (undo.length > 100) undo.shift();
    redo.length = 0;
  }

  function stepHistory(from, to) {
    if (!from.length) return;
    to.push(JSON.stringify(doc));
    doc = JSON.parse(from.pop());
    lastSnapshotKey = null;
    checkLevel();
    if (sel.index != null && !doc[KEYS[sel.kind]]?.[sel.index]) sel = { kind: 'home' };
    if (sel.kind === 'level' && !levelList().some((l) => l.id === sel.id)) sel = { kind: 'home' };
    nameInput.value = doc.name || '';
    touch();
  }

  // house3d perf: while a drag is in progress only the plan follows the pointer, at most once a
  // frame. The list, the inspector, validation and the 3D preview catch up when it ends (endDrag):
  // rebuilding all of them on every pointer move cost ~11 ms a move on a desktop, ~100 on a phone.
  // Typing in the inspector (or moving one of its sliders) is treated the same way: the plan follows
  // at once, the list, validation and the preview after a short pause (flushTyping).
  let liveFrame = 0;
  let liveDirty = false;
  let typingTimer = 0;
  const livePlan = () => { if (!liveFrame) liveFrame = requestAnimationFrame(() => { liveFrame = 0; renderPlan(); }); };
  function flushTyping() {
    if (!typingTimer) return;
    clearTimeout(typingTimer);
    typingTimer = 0;
    renderSidebar();
    validate();
    schedulePreview();
  }
  function touch({ inspector: redrawInspector = true } = {}) {
    dirty = true;
    if (drag) { liveDirty = true; livePlan(); return; }
    if (!redrawInspector) {
      livePlan();
      clearTimeout(typingTimer);
      typingTimer = setTimeout(() => { typingTimer = -1; flushTyping(); }, 200);
      return;
    }
    if (liveFrame) { cancelAnimationFrame(liveFrame); liveFrame = 0; }
    clearTimeout(typingTimer);
    typingTimer = 0;
    renderSidebar();
    renderPlan();
    if (redrawInspector) renderInspector();
    validate();
    schedulePreview();
  }

  function select(next) {
    // Something on another floor (picked in the list or a scene's rules): that floor comes up.
    const item = next.index != null ? doc[KEYS[next.kind]]?.[next.index] : null;
    const on = item && levelOf(next.kind, item);
    if (on && on !== level) { level = on; view = null; world?.setLevel(level); wakePreview(); }
    sel = next;
    lastSnapshotKey = null;
    renderSidebar();
    renderPlan();
    renderInspector();
    if (isPhone) phone.selected(next);
  }

  function toast(text, bad = false) {
    toastEl.textContent = text;
    toastEl.className = `toast show${bad ? ' bad' : ''}`;
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => { toastEl.className = 'toast'; }, 2600);
  }

  /* ---------- floors ---------- */

  const levelList = () => levelsOf(doc);
  const firstLevel = () => levelList()[0].id;
  function levelLabel(l) {
    const name = l?.name || '';
    if (Object.hasOwn(LEVEL_LABELS, name)) return LEVEL_LABELS[name];
    const number = FLOOR_NUMBER.exec(name);
    return number ? t('Floor {n}', { n: number[1] }) : name || l?.id || '';
  }
  const roomLevel = (id) => doc.rooms.find((r) => r.id === id)?.level ?? firstLevel();
  const levelRooms = (id = level) => doc.rooms.filter((r) => (r.level ?? firstLevel()) === id);
  // The floor an item is on; null for a scene, which is for the whole home.
  function levelOf(kind, item) {
    if (kind === 'light' || kind === 'ac') return roomLevel(item.room);
    if (kind === 'room' || kind === 'furniture' || kind === 'opening') return item.level ?? firstLevel();
    return null;
  }
  const here = (kind, item) => { const l = levelOf(kind, item); return l == null || l === level; };
  // New things on a home with floors say which one they are on.
  const stamp = (item) => (Array.isArray(doc.levels) && doc.levels.length ? { ...item, level } : item);
  // The floor right under the one being edited, drawn faintly to line things up with.
  function below(id = level) {
    const list = levelList();
    const i = list.findIndex((l) => l.id === id);
    return i > 0 ? list[i - 1] : null;
  }
  const outline = (rooms) => rooms.length && {
    minX: Math.min(...rooms.map((r) => r.rect[0])), minZ: Math.min(...rooms.map((r) => r.rect[1])),
    maxX: Math.max(...rooms.map((r) => r.rect[0] + r.rect[2])), maxZ: Math.max(...rooms.map((r) => r.rect[1] + r.rect[3])),
  };

  function checkLevel() {
    if (!levelList().some((l) => l.id === level)) level = firstLevel();
  }

  function setLevel(id) {
    if (id === level || !levelList().some((l) => l.id === id)) return;
    level = id;
    view = null;
    const item = sel.index != null ? doc[KEYS[sel.kind]]?.[sel.index] : null;
    if (item && !here(sel.kind, item)) sel = { kind: 'home' };
    if (sel.kind === 'level') sel = { kind: 'level', id };
    lastSnapshotKey = null;
    renderSidebar();
    renderPlan();
    renderInspector();
    world?.setLevel(level); wakePreview();
    haptic('tick');
  }

  // Before the floors change, everything says which one it is on (without "levels" in the
  // plan, or "level" on an item, it is on the first floor, and the first may be about to change).
  function pinLevels() {
    const first = firstLevel();
    for (const key of ['rooms', 'furniture', 'openings']) for (const item of doc[key]) item.level ??= first;
  }

  // Back to a home on one floor: the plan looks as if it never had floors.
  function unpinLevels() {
    delete doc.levels;
    for (const key of ['rooms', 'furniture', 'openings']) for (const item of doc[key]) delete item.level;
    level = firstLevel();
  }

  function addLevel(where = 'above') {
    snapshot();
    if (!Array.isArray(doc.levels) || !doc.levels.length) {
      const name = levelList()[0].name;
      doc.levels = [{ id: 'ground', name }];
      level = 'ground';
    }
    pinLevels();
    const ids = new Set(doc.levels.map((l) => l.id));
    let n = doc.levels.length + 1;
    while (ids.has(`floor${n}`)) n++;
    const id = `floor${n}`;
    const name = where === 'below' ? 'Basement' : LEVEL_NAMES[doc.levels.length] || `Floor ${doc.levels.length + 1}`;
    const entry = { id, name };
    doc.levels.splice(where === 'below' ? 0 : doc.levels.length, 0, entry);
    level = id;
    view = null;
    sel = { kind: 'level', id };
    world?.dispose();
    world = null;
    touch();
    toast(t('{name} added', { name: levelLabel(entry) }));
  }

  function removeLevel(id) {
    if (levelList().length < 2) return;
    snapshot();
    pinLevels();
    const gone = new Set(levelRooms(id).map((r) => r.id));
    dropRooms(gone);
    doc.furniture = doc.furniture.filter((f) => f.level !== id);
    doc.openings = doc.openings.filter((o) => o.level !== id);
    const name = levelLabel(doc.levels.find((l) => l.id === id));
    doc.levels = doc.levels.filter((l) => l.id !== id);
    if (doc.levels.length === 1) unpinLevels();
    checkLevel();
    sel = { kind: 'home' };
    view = null;
    touch();
    toast(t('{name} removed · {shortcut} brings it back', { name, shortcut: isPhone ? t('Undo') : `${K.cmd}Z` }));
  }

  function moveLevel(id, step) {
    pinLevels();
    const list = doc.levels;
    const i = list.findIndex((l) => l.id === id);
    const j = i + step;
    if (i < 0 || j < 0 || j >= list.length) return;
    snapshot();
    [list[i], list[j]] = [list[j], list[i]];
    touch();
  }

  // An opening on a wall only one room of the floor has (an outside wall).
  function outside(o, rooms) {
    const mid = [(o.from[0] + o.to[0]) / 2, (o.from[1] + o.to[1]) / 2];
    const on = (r) => {
      const [x, z, w, d] = r.rect;
      const inX = mid[0] >= x - 1e-3 && mid[0] <= x + w + 1e-3;
      const inZ = mid[1] >= z - 1e-3 && mid[1] <= z + d + 1e-3;
      return inX && inZ && (Math.abs(mid[0] - x) < 1e-3 || Math.abs(mid[0] - x - w) < 1e-3
        || Math.abs(mid[1] - z) < 1e-3 || Math.abs(mid[1] - z - d) < 1e-3);
    };
    return rooms.filter(on).length < 2;
  }

  // The rooms of the floor below, copied up: the same walls, windows and inner doors.
  function copyRoomsFromBelow(id = level) {
    const from = below(id);
    if (!from) return;
    snapshot();
    pinLevels();
    const rooms = levelRooms(from.id);
    for (const r of rooms) {
      doc.rooms.push({ id: uniqueId(`${r.id}.${id}`.replace(/[^a-z0-9.]+/gi, '')), name: r.name, rect: [...r.rect], floor: r.floor, level: id });
    }
    for (const o of doc.openings.filter((x) => x.level === from.id)) {
      if (o.type === 'door' && outside(o, rooms)) continue; // the front door stays downstairs
      doc.openings.push({ ...structuredClone(o), level: id });
    }
    view = null;
    touch();
    toast(tn(rooms.length, '{n} room copied from {floor}', '{n} rooms copied from {floor}', { floor: levelLabel(from) }));
  }

  // One room as big as the floor below (or the whole home), to divide up.
  function fillLevel(id = level) {
    snapshot();
    pinLevels();
    const b = outline(below(id) ? levelRooms(below(id).id) : doc.rooms) || { minX: 0, minZ: 0, maxX: 6, maxZ: 4 };
    doc.rooms.push({
      id: uniqueId('room'), name: 'New room', rect: [b.minX, b.minZ, fix(b.maxX - b.minX), fix(b.maxZ - b.minZ)], floor: 'oak',
      ...(Array.isArray(doc.levels) ? { level: id } : {}),
    });
    sel = { kind: 'room', index: doc.rooms.length - 1 };
    view = null;
    touch();
  }

  function renderLevels() {
    const list = levelList();
    levelBar.replaceChildren(
      ...list.map((l) => {
        const name = levelLabel(l);
        return h(`button.level-tab${l.id === level ? '.active' : ''}`, {
          role: 'tab', 'aria-selected': String(l.id === level),
          title: l.id === level ? t('{name} · click for its settings', { name }) : t('Edit {name}', { name }),
          onclick: () => { if (l.id === level) select({ kind: 'level', id: l.id }); else setLevel(l.id); },
        }, name, h('span.n', levelRooms(l.id).length));
      }),
      h('button.level-add', { title: t('Add a floor'), 'aria-label': t('Add a floor'), onclick: () => addLevel() }, icon('plus', 14, 2.4), isPhone ? null : t('Floor')));
    if (renderLevels.shown !== level) { // a forced layout on every render otherwise
      renderLevels.shown = level;
      levelBar.querySelector('.active')?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    }

    const empty = !levelRooms().length;
    emptyCard.hidden = !empty;
    if (empty) {
      const under = below();
      emptyCard.replaceChildren(h('b', t('{floor} is empty', { floor: levelLabel(list.find((l) => l.id === level)) })),
        h('p', under ? t('Copy the rooms of {floor}, or start with one room as big as it and divide it up.', { floor: levelLabel(under) }) : t('Add a room to start.')),
        h('div.empty-actions',
          under ? h('button.btn.primary', { onclick: () => copyRoomsFromBelow() }, icon('copy', 14, 2.2), t('Copy {name}', { name: levelLabel(under) })) : null,
          h('button.btn', { onclick: () => fillLevel() }, icon('room', 14, 2.2), under ? t('One big room') : t('Add a room'))));
    }
  }

  /* ---------- view: what part of the plan is on show ---------- */

  function bounds() {
    const b = outline(levelRooms()) || outline(below() ? levelRooms(below().id) : []) || outline(doc.rooms);
    return b || { minX: 0, minZ: 0, maxX: 6, maxZ: 4 };
  }

  // The floor fitted into the plan's box, clear of the bars over it.
  function fitBox() {
    const b = bounds();
    const rect = plan.getBoundingClientRect();
    const W = rect.width || 390;
    const H = rect.height || 600;
    // On a phone the sides stay clear of the system's back gesture, so the handles there can be grabbed.
    const pad = isPhone ? { top: 64, side: 34, bottom: 24 } : { top: 64, side: 56, bottom: 84 };
    const scale = Math.max(1, Math.min((W - pad.side * 2) / (b.maxX - b.minX), (H - pad.top - pad.bottom) / (b.maxZ - b.minZ)));
    const w = W / scale;
    const hh = H / scale;
    const midY = pad.top + (H - pad.top - pad.bottom) / 2;
    return { x: (b.minX + b.maxX) / 2 - w / 2, y: (b.minZ + b.maxZ) / 2 - midY / scale, w, h: hh };
  }

  const box = () => view || fitBox();

  function applyView() {
    if (view) {
      // The plan's box changed shape (a sheet came up, the window was resized): keep the middle and the zoom.
      const rect = plan.getBoundingClientRect();
      const hh = rect.width ? view.w * rect.height / rect.width : view.h;
      view = { ...view, y: view.y + (view.h - hh) / 2, h: hh };
    }
    const v = box();
    plan.setAttribute('viewBox', `${v.x} ${v.y} ${v.w} ${v.h}`);
  }
  new ResizeObserver(() => applyView()).observe(plan);

  // Zooms by `factor` (above 1 is closer) keeping the plan point under (cx, cy) where it is.
  function zoomAt(factor, cx, cy) {
    const rect = plan.getBoundingClientRect();
    const v = box();
    const fit = fitBox();
    const w = clamp(v.w / factor, 1.6, Math.max(fit.w * 3, 30));
    const hh = w * rect.height / rect.width;
    const fx = (cx - rect.left) / rect.width;
    const fy = (cy - rect.top) / rect.height;
    view = { x: v.x + fx * v.w - fx * w, y: v.y + fy * v.h - fy * hh, w, h: hh };
    applyView();
  }
  function zoomBy(factor) {
    const rect = plan.getBoundingClientRect();
    zoomAt(factor, rect.left + rect.width / 2, rect.top + rect.height / 2);
  }
  // Shows the whole floor again.
  function reveal() { view = null; applyView(); }

  // How many metres a few screen pixels are: snapping reaches as far.
  const pixels = (px) => px / (plan.getScreenCTM()?.a || 60);

  function zoomBar() {
    return h('div.zoom',
      h('button', { title: t('Zoom in ({shortcut} or {gesture})', { shortcut: `${K.plus}+`, gesture: MAC ? t('pinch') : t('Ctrl+scroll') }), 'aria-label': t('Zoom in'), onclick: () => zoomBy(1.35) }, icon('zoomIn', 16, 2)),
      h('button', { title: t('Zoom out'), 'aria-label': t('Zoom out'), onclick: () => zoomBy(1 / 1.35) }, icon('zoomOut', 16, 2)),
      h('button', { title: t('Show the whole floor ({shortcut})', { shortcut: `${K.cmd}0` }), 'aria-label': t('Show the whole floor'), onclick: reveal }, icon('fit', 16, 2)));
  }

  // What can be added, for the bar under the plan (Mac) and the Add sheet (phone).
  function addable() {
    return [
      ['room', 'room', t('Room'), () => add('room')],
      ['light', 'bulb', t('Lamp'), () => add('light')],
      ['switch', 'switch', t('Switch'), () => add('light', { type: 'switch' })],
      ['outlet', 'outlet', FIXTURE_LABELS.outlet, () => add('light', { type: 'outlet' })],
      ['device', 'appliance', t('Device'), () => add('light', { type: 'ceilingFan' })],
      ['curtain', 'curtain', FIXTURE_LABELS.curtain, () => add('light', { type: 'curtain' })],
      ['camera', 'camera', FIXTURE_LABELS.camera, () => add('light', { type: 'camera' })],
      ['ac', 'ac', t('Air conditioner'), () => add('ac')],
      ['door', 'opening', OPENING_LABELS.door, () => add('opening', { type: 'door' })],
      ['window', 'window', OPENING_LABELS.window, () => add('opening', { type: 'window' })],
      ['stairs', 'stairs', FURNITURE_LABELS.stairs, () => add('furniture', { type: 'stairs' })],
      ['furniture', 'furniture', TITLES.furniture, () => add('furniture')],
    ];
  }

  function addBar() {
    return h('div.add-bar', addable().map(([key, name, label, run]) => h('button', {
      title: ADD_LABELS[key], 'data-add': key, onclick: () => { run(); },
    }, icon(name, 18, 1.9), h('span', key === 'ac' ? t('AC') : label))));
  }

  /* ---------- validation + preview ---------- */

  let valid = null;
  function validate() {
    try {
      valid = normalize(structuredClone(doc), { strict: true });
      const linked = [...doc.lights, ...doc.acs].filter(isLinked).length;
      status.className = 'status';
      const floors = levelList().length;
      const counts = [
        tn(doc.rooms.length, '{n} room', '{n} rooms'),
        tn(doc.lights.length, '{n} light', '{n} lights'),
        tn(doc.acs.length, '{n} AC', '{n} ACs'),
        tn(linked, '{n} linked to a real device', '{n} linked to real devices'),
      ];
      if (floors > 1) counts.unshift(tn(floors, '{n} floor', '{n} floors'));
      status.replaceChildren(h('span.ok', '●'), ` ${counts.join(' · ')}`, dirty ? h('span.dirty', ` · ${t('Unsaved changes')}`) : '');
    } catch (e) {
      valid = null;
      status.className = 'status bad';
      status.textContent = `⚠ ${t('Not a valid plan: {error}', { error: e.message })}`;
    }
    saveBtn.disabled = !valid;
    if (isPhone) phone.refresh();
  }

  function previewStore(cfg) {
    const state = { lights: {}, acs: {} };
    for (const l of cfg.lights) {
      state.lights[l.id] = { on: previewLights, brightness: 0.85, temp: 3200, color: l.color || null };
      if (hasFixedColour(l)) Object.assign(state.lights[l.id], ledState(l)); // house3d: its LED colour
    }
    // house3d perf: off even with "Lights on": a running AC animates its airflow every frame, so the
    // preview redrew ~136 draw calls 60 times a second for as long as the editor was open.
    for (const a of cfg.acs) state.acs[a.id] = { on: false, mode: 'cool', fan: 'auto', swing: 'swing', sleep: false, target: 23 };
    return { state, on: () => () => {} };
  }

  // house3d perf: the preview stops drawing once it has settled. With "Lights on" a fan or a washer
  // drum spins, and the whole house was redrawn 60 times a second for as long as the editor was
  // open. Pointing at it (orbit, zoom, pick), a resize or a floor change wakes it again.
  const NAP_AFTER = 2500;
  let previewNap = 0;
  function wakePreview() {
    if (!world) return;
    world.setRunning(true);
    clearTimeout(previewNap);
    previewNap = setTimeout(() => world?.setRunning(false), NAP_AFTER);
  }

  let previewTimer = 0;
  function schedulePreview(delay = 600) {
    clearTimeout(previewTimer);
    previewTimer = setTimeout(buildPreview, delay);
  }

  // house3d perf: one canvas for the editor's life. Each rebuild hands the previous world's renderer
  // (GL context, compiled shaders) to the next, which draws once before the old one is freed: no
  // shader recompiles, the bulk of a rebuild on a phone. No batching either: the preview is rebuilt
  // on every edit and merging its meshes cost half of each rebuild, while it rarely draws (it naps).
  let previewCanvas = null;
  function previewSurface() {
    if (previewCanvas) return previewCanvas;
    previewCanvas = h('canvas');
    previewHost.replaceChildren(previewCanvas);
    for (const type of ['pointerdown', 'pointermove', 'wheel']) previewCanvas.addEventListener(type, wakePreview, { passive: true });
    new ResizeObserver(() => { if (world) { world.resize(); wakePreview(); } }).observe(previewCanvas);
    return previewCanvas;
  }
  function dropPreview(content = null) {
    world?.dispose();
    world = null;
    previewCanvas = null;
    previewHost.replaceChildren(...(content ? [content] : []));
  }

  function buildPreview() {
    previewToggle.replaceChildren(icon(previewLights ? 'bright' : 'moon', 14), previewLights ? t('Lights on') : t('Lights off'));
    if (!valid) return;
    if (isPhone && !phone.show3D) { dropPreview(); return; }
    const old = world;
    old?.setRunning(false);
    const canvas = previewSurface();
    try {
      world = createWorld(canvas, valid, previewStore(valid), {
        level,
        renderer: old?.renderer,
        graphics: { batch: false },
        onHover() {},
        onPick(t) {
          if (!t) return;
          const index = doc[KEYS[t.kind]].findIndex((x) => x.id === t.id);
          if (index >= 0) select({ kind: t.kind, index });
        },
      });
      for (const item of valid.lights) if (item.type === 'vacuum') world.setVacuumPosition(item.id, [0, 0]);
      world.setInsets(isPhone ? 20 : 6, isPhone ? 20 : 6);
      // Animations jump to their end and it draws once (keeping the programs the old world shares
      // compiled), then it stays still until it is pointed at.
      world.settle();
      old?.dispose({ keepRenderer: true });
    } catch (e) {
      dropPreview(h('div.preview-error', t('3D view failed to start: {error}', { error: e.message || e })));
    }
  }

  /* ---------- sidebar ---------- */

  function rowLabel(kind, item) {
    if (kind === 'room') return [`${item.partOf ? '↳ ' : ''}${item.name || item.id}`, `${fix(item.rect[2])} × ${fix(item.rect[3])} m`];
    if (kind === 'light') return [item.name || item.id, `${roomName(item.room)} · ${labelFor(FIXTURE_LABELS, item.type)}`];
    if (kind === 'ac') return [item.name || item.id, `${roomName(item.room)} · ${labelFor(WALL_LABELS, item.wall || 'north')}`];
    if (kind === 'furniture') return [labelFor(FURNITURE_LABELS, item.type), roomName(roomAt(item.pos)?.id) || '—'];
    if (kind === 'opening') return [labelFor(OPENING_LABELS, item.type || 'door'), item.to ? `${fix(Math.hypot(item.to[0] - item.from[0], item.to[1] - item.from[1]))} m` : ''];
    return [item.name || item.id, tn(Object.keys(item.lights || {}).length, '{n} rule', '{n} rules')];
  }

  const roomName = (id) => doc.rooms.find((r) => r.id === id)?.name || id || '';
  const roomAt = ([x, z]) => levelRooms().find((r) => x >= r.rect[0] && x <= r.rect[0] + r.rect[2] && z >= r.rect[1] && z <= r.rect[1] + r.rect[3]);

  function renderSidebar() {
    const nodes = [h(`button.row.home-row${sel.kind === 'home' ? '.active' : ''}`, { onclick: () => select({ kind: 'home' }) },
      icon('home', 15), h('span.row-name', t('Home settings'))),
    links.sidebarRow(sel.kind === 'connections' || sel.kind === 'service', () => select({ kind: 'connections' }))];
    if (proposal) nodes.push(h(`button.row.home-row${sel.kind === 'proposal' ? '.active' : ''}`, { onclick: () => select({ kind: 'proposal' }) },
      icon('camera', 15), h('span.row-name', t('Scan proposal')),
      h('span.pill.on', `${(proposal.moves || []).length + (proposal.adds || []).length}`)));
    const list = levelList();
    nodes.push(h('div.group', h('span', t('Floors')), h('span.n', list.length),
      h('button.add', { title: t('Add a floor'), 'aria-label': t('Add a floor'), onclick: () => addLevel() }, icon('plus', 14, 2.4))));
    for (const l of [...list].reverse()) {
      const active = sel.kind === 'level' && sel.id === l.id;
      nodes.push(h(`div.row.level-row${active ? '.active' : ''}${l.id === level ? '.current' : ''}`, {
        role: 'button', tabindex: 0, onclick: () => { setLevel(l.id); select({ kind: 'level', id: l.id }); },
      }, icon('layers', 14, 2), h('span.row-name', levelLabel(l)), h('span.row-sub', tn(levelRooms(l.id).length, '{n} room', '{n} rooms')),
      list.length > 1 ? h('button.del', { title: t('Remove this floor'), 'aria-label': t('Remove {name}', { name: levelLabel(l) }), onclick: (e) => { e.stopPropagation(); removeLevel(l.id); } }, icon('close', 13, 2.4)) : null));
    }
    for (const kind of Object.keys(KEYS)) {
      const items = doc[KEYS[kind]];
      const shown = items.filter((item) => here(kind, item)).length;
      nodes.push(h('div.group',
        h('span', TITLES[kind]), h('span.n', shown),
        h('button.add', { title: ADD_LABELS[kind], 'aria-label': ADD_LABELS[kind], onclick: () => add(kind) }, icon('plus', 14, 2.4))));
      items.forEach((item, index) => {
        if (!here(kind, item)) return;
        const [name, sub] = rowLabel(kind, item);
        const active = sel.kind === kind && sel.index === index;
        nodes.push(h(`div.row${active ? '.active' : ''}`, { role: 'button', tabindex: 0, onclick: () => select({ kind, index }) },
          h('span.row-name', name),
          isLinked(item) ? h('span.linked', { title: t('Linked to a real device') }, icon('link', 12, 2.2)) : null,
          h('span.row-sub', sub),
          item.critical ? h('span.critical', { title: t('Critical: All on/off, scenes and groups leave it alone') }, icon('lock', 12, 2.2)) : null, // house3d
          h('button.del', { title: t('Remove'), 'aria-label': t('Remove {name}', { name }), onclick: (e) => { e.stopPropagation(); remove(kind, index); } }, icon('close', 13, 2.4))));
      });
    }
    const top = sidebar.scrollTop;
    sidebar.replaceChildren(...nodes);
    sidebar.scrollTop = top;
  }

  function uniqueId(base) {
    const ids = new Set([...doc.rooms, ...doc.lights, ...doc.acs, ...doc.scenes].map((x) => x.id));
    if (!ids.has(base)) return base;
    for (let i = 2; ; i++) if (!ids.has(`${base}${i}`)) return `${base}${i}`;
  }

  function add(kind, { type } = {}) {
    // On an empty floor the first room is as big as the floor below, ready to be divided.
    if (kind === 'room' && !levelRooms().length && below()) { fillLevel(); return; }
    snapshot();
    const rooms = levelRooms();
    const picked = sel.index != null ? doc[KEYS[sel.kind]]?.[sel.index] : null;
    const room = (sel.kind === 'room' && picked) || (picked?.room && rooms.find((r) => r.id === picked.room)) || rooms[0];
    const center = room ? [fix(room.rect[0] + room.rect[2] / 2), fix(room.rect[1] + room.rect[3] / 2)] : [1, 1];
    const list = doc[KEYS[kind]];
    if (kind === 'room') {
      const maxX = Math.max(0, ...rooms.map((r) => r.rect[0] + r.rect[2]));
      const minZ = Math.min(...rooms.map((r) => r.rect[1]), 0);
      list.push(stamp({ id: uniqueId('room'), name: 'New room', rect: [fix(maxX), fix(rooms.length ? minZ : 0), 3, 3], floor: 'oak' }));
    } else if (kind === 'light') {
      if (!room) return toast(t('Add a room first'), true);
      const fixture = type || 'ceiling';
      const names = { switch: 'Wall switch', outlet: 'Outlet', ceilingFan: 'Ceiling fan', bike: 'Bike', car: 'Car', vacuum: 'Robot vacuum', floorFan: 'Floor fan', curtain: 'Curtain', camera: 'Camera' };
      const base = fixture === 'switch' || fixture === 'outlet' ? fixture : fixture === 'ceiling' ? 'light' : 'device';
      // A plate starts on the room's north wall (it snaps to the nearest wall when moved).
      const pos = fixture === 'switch' || fixture === 'outlet' ? [center[0], room.rect[1]] : freeSpot(room, center);
      list.push({ id: uniqueId(`${room.id}.${base}`), name: names[fixture] || 'New light', room: room.id, type: fixture, pos, capabilities: [] });
    } else if (kind === 'ac') {
      if (!room) return toast(t('Add a room first'), true);
      list.push({ id: uniqueId(`${room.id}.ac`), name: `${room.name} AC`, room: room.id, wall: 'north', pos: [center[0], room.rect[1]], y: 2.2 });
    } else if (kind === 'furniture') {
      list.push(stamp(type === 'stairs' ? { type, pos: center, rot: 0, width: 1, depth: 2.8 } : { type: type || 'sofa', pos: center, rot: 0 }));
    } else if (kind === 'opening') {
      if (!room) return toast(t('Add a room first'), true);
      // A door on the near (south) wall; a window on the far (north) one, where the 3D model shows it.
      const half = type === 'window' ? 0.6 : 0.45;
      const z = type === 'window' ? room.rect[1] : room.rect[1] + room.rect[3];
      list.push(stamp({ type: type || 'door', from: [fix(center[0] - half), fix(z)], to: [fix(center[0] + half), fix(z)] }));
    } else if (kind === 'scene') {
      list.push({ id: uniqueId('scene'), name: 'New scene', icon: 'sparkles', lights: { '*': { on: false } } });
    }
    sel = { kind, index: list.length - 1 };
    if (view && !inView(list[list.length - 1])) view = null;
    touch();
    if (isPhone) phone.selected(sel);
  }

  // Whether an item's middle is in the part of the plan on show.
  function inView(item) {
    const p = item.pos || item.from || (item.rect && [item.rect[0] + item.rect[2] / 2, item.rect[1] + item.rect[3] / 2]);
    if (!p || !view) return true;
    return p[0] > view.x && p[0] < view.x + view.w && p[1] > view.y && p[1] < view.y + view.h;
  }

  // A copy of what is selected, beside it. A copied lamp or AC is not linked to the same device.
  function duplicate() {
    const kind = sel.kind;
    const item = sel.index != null ? doc[KEYS[kind]]?.[sel.index] : null;
    if (!item) return;
    snapshot();
    const copy = structuredClone(item);
    if (kind === 'room') {
      copy.id = uniqueId(item.id);
      copy.name = `${item.name || item.id} 2`;
      copy.rect[0] = fix(item.rect[0] + item.rect[2]);
    } else if (kind === 'light' || kind === 'ac') {
      copy.id = uniqueId(item.id);
      for (const key of ['tuya', 'link', 'sensor']) delete copy[key];
      if (kind === 'ac' && item.type !== 'cabinet') {
        const along = item.wall === 'north' || item.wall === 'south' ? 0 : 1;
        copy.pos[along] = fix(copy.pos[along] + 1.1);
      } else copy.pos = [fix(item.pos[0] + 0.5), fix(item.pos[1])];
    } else if (kind === 'furniture') {
      copy.pos = [fix(item.pos[0] + 0.4), fix(item.pos[1] + 0.4)];
    } else if (kind === 'opening') {
      const alongX = item.from[1] === item.to[1];
      const len = Math.abs(alongX ? item.to[0] - item.from[0] : item.to[1] - item.from[1]) + 0.3;
      const k = alongX ? 0 : 1;
      copy.from[k] = fix(copy.from[k] + len);
      copy.to[k] = fix(copy.to[k] + len);
    } else if (kind === 'scene') {
      copy.id = uniqueId(item.id);
      copy.name = `${item.name || item.id} copy`;
    }
    doc[KEYS[kind]].push(copy);
    sel = { kind, index: doc[KEYS[kind]].length - 1 };
    touch();
    toast(t('Duplicated'));
  }

  // Turns furniture or a lamp a quarter (or, with `step`, a little).
  function rotate(step = 90) {
    const item = sel.index != null ? doc[KEYS[sel.kind]]?.[sel.index] : null;
    if (!item || !['furniture', 'light'].includes(sel.kind)) return;
    snapshot(`rotate${sel.kind}${sel.index}`);
    item.rot = (((item.rot || 0) + step) % 360 + 540) % 360 - 180;
    touch();
  }

  // Splits a room across its longer side, with a door between the two halves.
  function splitRoom(index) {
    const room = doc.rooms[index];
    if (!room) return;
    const [x, z, w, d] = room.rect;
    if (Math.max(w, d) < MIN_ROOM * 2) { toast(t('Too small to split'), true); return; }
    snapshot();
    const across = w >= d;
    const cut = round((across ? w : d) / 2, 0.05);
    const next = structuredClone(room);
    next.id = uniqueId(room.id);
    next.name = `${room.name || room.id} 2`;
    if (across) {
      room.rect = [x, z, fix(cut), d];
      next.rect = [fix(x + cut), z, fix(w - cut), d];
    } else {
      room.rect = [x, z, w, fix(cut)];
      next.rect = [x, fix(z + cut), w, fix(d - cut)];
    }
    doc.rooms.push(next);
    const inNext = ([px, pz]) => px >= next.rect[0] && px <= next.rect[0] + next.rect[2] && pz >= next.rect[1] && pz <= next.rect[1] + next.rect[3];
    for (const dev of [...doc.lights, ...doc.acs]) if (dev.room === room.id && inNext(dev.pos)) dev.room = next.id;
    const mid = across ? [fix(x + cut), fix(z + d / 2)] : [fix(x + w / 2), fix(z + cut)];
    const door = across ? { from: [mid[0], fix(mid[1] - 0.45)], to: [mid[0], fix(mid[1] + 0.45)] } : { from: [fix(mid[0] - 0.45), mid[1]], to: [fix(mid[0] + 0.45), mid[1]] };
    doc.openings.push(stamp({ type: 'door', ...door, ...(room.level ? { level: room.level } : {}) }));
    sel = { kind: 'room', index: doc.rooms.length - 1 };
    touch();
    toast(t('Split in two, with a door between'));
  }

  // Moves a room, and what stands in it, to another floor.
  function moveRoomToLevel(index, id) {
    const room = doc.rooms[index];
    if (!room || id === (room.level ?? firstLevel())) return;
    pinLevels();
    const [x, z, w, d] = room.rect;
    const inside = ([px, pz]) => px >= x - 1e-6 && px <= x + w + 1e-6 && pz >= z - 1e-6 && pz <= z + d + 1e-6;
    for (const f of doc.furniture) if (f.level === room.level && Array.isArray(f.pos) && inside(f.pos)) f.level = id;
    for (const o of doc.openings) if (o.level === room.level && inside(o.from) && inside(o.to)) o.level = id;
    room.level = id;
    level = id;
    view = null;
    world?.setLevel(id); wakePreview();
  }

  // The middle of the room, or the nearest place around it no other lamp stands on.
  function freeSpot(room, center) {
    const [x, z, w, d] = room.rect;
    const taken = (p) => doc.lights.some((l) => here('light', l) && Math.hypot(l.pos[0] - p[0], l.pos[1] - p[1]) < 0.45);
    for (let ring = 0; ring < 4; ring++) {
      for (let k = 0; k < Math.max(1, ring * 6); k++) {
        const a = (k / Math.max(1, ring * 6)) * Math.PI * 2;
        const p = [fix(round(center[0] + Math.cos(a) * ring * 0.6)), fix(round(center[1] + Math.sin(a) * ring * 0.6))];
        if (p[0] > x + 0.2 && p[0] < x + w - 0.2 && p[1] > z + 0.2 && p[1] < z + d - 0.2 && !taken(p)) return p;
      }
    }
    return center;
  }

  function remove(kind, index) {
    snapshot();
    const [gone] = doc[KEYS[kind]].splice(index, 1);
    if (kind === 'room') dropRooms(new Set([gone.id]));
    else if (kind === 'light' || kind === 'ac') forgetDevices();
    sel = { kind: 'home' };
    touch();
  }

  // Devices cannot outlive their room.
  function dropRooms(ids) {
    doc.rooms = doc.rooms.filter((r) => !ids.has(r.id));
    doc.lights = doc.lights.filter((l) => !ids.has(l.room));
    doc.acs = doc.acs.filter((a) => !ids.has(a.room));
    forgetDevices();
  }

  // Scenes let go of devices that are gone.
  function forgetDevices() {
    const ids = new Set([...doc.lights, ...doc.acs].map((d) => d.id));
    for (const sc of doc.scenes) {
      for (const map of [sc.lights, sc.acs]) for (const id of Object.keys(map || {})) if (id !== '*' && !ids.has(id)) delete map[id];
    }
  }

  /* ---------- plan (SVG) ---------- */

  const isSel = (kind, index) => sel.kind === kind && sel.index === index;
  const svText = (attrs, value) => sv('text', attrs, document.createTextNode(value));

  // A flight of stairs on the plan: its treads, and an arrow up from where you step on.
  function stairsMarks(w, d, cls) {
    const steps = Math.max(3, Math.round(d / 0.28));
    const marks = [];
    for (let i = 1; i < steps; i++) {
      const y = -d / 2 + (d * i) / steps;
      marks.push(sv('line', { x1: -w / 2, x2: w / 2, y1: y, y2: y, class: `${cls}-step` }));
    }
    marks.push(sv('path', { d: `M0 ${d / 2 - 0.25}V${-d / 2 + 0.3}M-0.16 ${-d / 2 + 0.5}L0 ${-d / 2 + 0.3}L0.16 ${-d / 2 + 0.5}`, class: `${cls}-arrow` }));
    return marks;
  }

  function renderPlan() {
    applyView();
    renderLevels();
    // Fingers are bigger than a mouse pointer: on a phone small things get a wider target.
    const big = isPhone;
    const kids = [
      sv('defs', {}, sv('pattern', { id: 'grid', width: 1, height: 1, patternUnits: 'userSpaceOnUse' },
        sv('path', { d: 'M1 0H0V1', fill: 'none', stroke: 'rgba(255,255,255,0.07)', 'stroke-width': 0.015 }),
        sv('path', { d: 'M0.5 0V1M0 0.5H1', fill: 'none', stroke: 'rgba(255,255,255,0.03)', 'stroke-width': 0.01 }))),
      sv('rect', { x: -500, y: -500, width: 1000, height: 1000, fill: 'url(#grid)', 'data-kind': 'none' }),
    ];

    // The floor below, faintly, to line the walls (and the stairs coming up) up with.
    const under = below();
    const ghostStairs = sv('g', { class: 'p-ghost' });
    if (under) {
      const ghost = sv('g', { class: 'p-ghost' });
      for (const r of levelRooms(under.id)) {
        const [x, z, w, d] = r.rect;
        ghost.append(sv('rect', { x, y: z, width: w, height: d }), svText({ x: x + w / 2, y: z + d / 2, class: 'p-ghost-label' }, r.name || r.id));
      }
      kids.push(ghost);
      // The stairs coming up from below show over this floor's rooms: that is where the landing goes.
      for (const f of doc.furniture) {
        if (f.type !== 'stairs' || (f.level ?? firstLevel()) !== under.id || !Array.isArray(f.pos)) continue;
        const [w, d] = footprint(f);
        ghostStairs.append(sv('g', { transform: `translate(${f.pos[0]} ${f.pos[1]}) rotate(${-(f.rot || 0)})` },
          sv('rect', { x: -w / 2, y: -d / 2, width: w, height: d, class: 'p-ghost-stairs' }), ...stairsMarks(w, d, 'p-ghost')));
      }
    }

    // house3d: a room and its parts ("partOf") are drawn as one shape: fills without their own
    // outlines, then the outline of the union, so the seams between parts don't look like walls.
    const groupOf = (r) => r.partOf || r.id;
    const grouped = new Set(doc.rooms.filter((r) => r.partOf).flatMap((r) => [r.partOf, r.id]));
    doc.rooms.forEach((r, i) => {
      if (!here('room', r)) return;
      const [x, z, w, d] = r.rect;
      const main = doc.rooms.find((m) => m.id === groupOf(r)) || r;
      const united = grouped.has(r.id);
      kids.push(sv('g', { class: `p-room${united ? ' united' : ''}${main.active === false ? ' inactive' : ''}${isSel('room', i) ? ' sel' : ''}`, 'data-kind': 'room', 'data-index': i },
        sv('rect', { x, y: z, width: w, height: d, fill: FLOOR_FILL[main.floor] || FLOOR_FILL.oak }),
        r.partOf ? null : svText({ x: x + w / 2, y: z + d / 2 - 0.02, class: 'p-label' }, r.name || r.id),
        r.partOf ? null : svText({ x: x + w / 2, y: z + d / 2 + 0.3, class: 'p-dim' }, `${fix(w)} × ${fix(d)}`)));
    });
    for (const id of grouped) {
      if (!doc.rooms.some((r) => r.id === id && !r.partOf)) continue;
      const rects = doc.rooms.filter((r) => groupOf(r) === id && here('room', r)).map((r) => r.rect);
      for (const [x1, z1, x2, z2] of unionOutline(rects)) kids.push(sv('line', { class: 'p-union', x1, y1: z1, x2, y2: z2 }));
    }

    kids.push(ghostStairs);

    // house3d: a compass at the top right of the floor, pointing to true north
    {
      const all = levelRooms();
      if (all.length) {
        const mx = Math.max(...all.map((r) => r.rect[0] + r.rect[2])) + 0.9;
        const mz = Math.min(...all.map((r) => r.rect[1])) + 0.2;
        kids.push(sv('g', { class: 'p-compass', transform: `translate(${mx} ${mz}) rotate(${doc.north || 0})` },
          sv('circle', { r: 0.42 }),
          sv('path', { d: 'M0 -0.36L0.13 0.05L0 -0.02L-0.13 0.05Z', class: 'needle' }),
          svText({ x: 0, y: -0.48, class: 'p-compass-n' }, tc('compass', 'N'))));
      }
    }

    doc.furniture.forEach((f, i) => {
      if (!Array.isArray(f.pos) || !here('furniture', f)) return;
      const [w, d] = footprint(f);
      const stairs = f.type === 'stairs';
      kids.push(sv('g', {
        class: `p-furn${stairs ? ' stairs' : ''}${isSel('furniture', i) ? ' sel' : ''}`, 'data-kind': 'furniture', 'data-index': i,
        transform: `translate(${f.pos[0]} ${f.pos[1]}) rotate(${-(f.rot || 0)})`,
      },
        sv('rect', { x: -w / 2, y: -d / 2, width: w, height: d, rx: stairs ? 0.02 : 0.06 }),
        ...(stairs ? stairsMarks(w, d, 'p-stairs')
          // a tick marks the front of the piece
          : [sv('path', { d: `M${-w / 4} ${d / 2}H${w / 4}`, class: 'front' })])));
    });

    doc.openings.forEach((o, i) => {
      if (!here('opening', o)) return;
      if (big) kids.push(sv('line', { class: 'p-hit', 'data-kind': 'opening', 'data-index': i, x1: o.from[0], y1: o.from[1], x2: o.to[0], y2: o.to[1] }));
      kids.push(sv('line', {
        class: `p-open ${o.type || 'door'}${isSel('opening', i) ? ' sel' : ''}`, 'data-kind': 'opening', 'data-index': i,
        x1: o.from[0], y1: o.from[1], x2: o.to[0], y2: o.to[1],
      }));
    });

    doc.acs.forEach((a, i) => {
      if (!here('ac', a)) return;
      const cabinet = a.type === 'cabinet';
      const rot = -(cabinet ? a.rot || 0 : AC_WALL_ANGLE[a.wall] || 0);
      kids.push(sv('g', {
        class: `p-ac${isSel('ac', i) ? ' sel' : ''}`, 'data-kind': 'ac', 'data-index': i,
        transform: `translate(${a.pos[0]} ${a.pos[1]}) rotate(${rot})`,
      }, ...(cabinet ? [
        sv('circle', { r: Math.max(CABINET_AC_RADIUS, pixels(22)), class: 'hit' }),
        sv('circle', { r: CABINET_AC_RADIUS, class: 'cabinet-ac' }),
        sv('path', { d: `M0 ${CABINET_AC_RADIUS}v0.13m-0.065 -0.055L0 ${CABINET_AC_RADIUS + 0.13}l0.065 -0.055`, class: 'flow' }),
      ] : [big ? sv('rect', { x: -0.62, y: -0.12, width: 1.24, height: 0.74, class: 'hit' }) : null,
        ...(a.type === 'thermostat'
          // a small wall screen with a thermometer on it
          ? [sv('rect', { x: -0.2, y: 0.06, width: 0.4, height: 0.3, rx: 0.06, class: 'thermostat' }), planGlyph('thermo', 0, 0.21, 0.26, -rot)]
          : [sv('rect', { x: -0.47, y: 0.08, width: 0.94, height: 0.24, rx: 0.07 }),
            sv('path', { d: 'M-0.3 0.42v0.22M0 0.42v0.3M0.3 0.42v0.22', class: 'flow' })])])));
    });

    doc.lights.forEach((l, i) => {
      if (!here('light', l)) return;
      const g = sv('g', {
        class: `p-light ${l.type}${isSel('light', i) ? ' sel' : ''}${isLinked(l) ? ' linked' : ''}`, 'data-kind': 'light', 'data-index': i,
        transform: `translate(${l.pos[0]} ${l.pos[1]}) rotate(${-(l.rot || 0)})`,
      });
      if (big) g.append(sv('circle', { r: 0.58, class: 'hit' }));
      if (l.type === 'strip') {
        const len = l.length || 1;
        g.append(sv('rect', { x: -len / 2, y: -0.07, width: len, height: 0.14, rx: 0.07 }));
      } else if (l.type === 'soundbar') {
        const len = l.length || 1.2;
        g.append(sv('rect', { x: -len / 2, y: -0.09, width: len, height: 0.18, rx: 0.05, class: 'device' }), planGlyph('soundbar', 0, 0, 0.22, l.rot || 0),
          sv('path', { d: 'M-0.1 0.13L0 0.27L0.1 0.13Z', class: 'front-arrow' }));
      } else if (BOX_TYPES[l.type]) {
        // house3d: boxy devices are drawn at their real size and turn, like furniture
        const [w, d] = BOX_TYPES[l.type](l);
        if (big) g.append(sv('rect', { x: -w / 2 - 0.2, y: -d / 2 - 0.2, width: w + 0.4, height: d + 0.4, class: 'hit' }));
        g.append(sv('rect', { x: -w / 2, y: -d / 2, width: w, height: d, rx: Math.min(0.05, d / 3), class: 'device' }),
          planGlyph(l.type, 0, 0, Math.max(0.16, Math.min(0.42, Math.min(w, d) * 0.62)), l.rot || 0));
        if (FACING_TYPES.includes(l.type)) g.append(sv('path', { d: `M-0.09 ${d / 2 + 0.03}L0 ${d / 2 + 0.16}L0.09 ${d / 2 + 0.03}Z`, class: 'front-arrow' }));
      } else if (GLYPH_TYPES.includes(l.type)) {
        g.append(sv('circle', { r: 0.34, class: 'halo' }), sv('circle', { r: 0.22, class: 'device' }), planGlyph(l.type, 0, 0, 0.3, l.rot || 0));
        if (FACING_TYPES.includes(l.type)) g.append(sv('path', { d: 'M-0.09 0.25L0 0.38L0.09 0.25Z', class: 'front-arrow' }));
      } else {
        g.append(sv('circle', { r: 0.34, class: 'halo' }), sv('circle', { r: l.type === 'table' ? 0.13 : 0.19 }));
      }
      kids.push(g);
    });

    // Handles of what is selected, sized in screen pixels so they stay easy to grab at any zoom.
    const r = pixels(big ? 9 : 5.5);
    const reach = pixels(big ? 22 : 9);
    const room = sel.kind === 'room' && doc.rooms[sel.index];
    if (room && here('room', room)) {
      const [x, z, w, d] = room.rect;
      for (const [name, [fx, fz]] of Object.entries(HANDLES)) {
        const cx = x + w * fx;
        const cz = z + d * fz;
        const attrs = { 'data-kind': 'resize', 'data-index': sel.index, 'data-handle': name };
        kids.push(sv('circle', { cx, cy: cz, r: reach, class: `hit grab ${name}`, ...attrs }),
          sv('circle', { cx, cy: cz, r: name.length === 2 ? r : r * 0.8, class: `p-handle ${name}`, ...attrs }));
      }
    }
    const open = sel.kind === 'opening' && doc.openings[sel.index];
    if (open && here('opening', open)) {
      const alongX = open.from[1] === open.to[1];
      for (const end of ['from', 'to']) {
        const [cx, cz] = open[end];
        const attrs = { 'data-kind': 'oend', 'data-index': sel.index, 'data-handle': end };
        kids.push(sv('circle', { cx, cy: cz, r: reach, class: `hit grab ${alongX ? 'e' : 's'}`, ...attrs }),
          sv('circle', { cx, cy: cz, r: r * 0.85, class: `p-handle ${alongX ? 'e' : 's'}`, ...attrs }));
      }
    }

    // A rotate handle in front of the selected item, along +z turned by rot.
    const rk = canRotate(sel.kind, sel.index) && doc[KEYS[sel.kind]][sel.index];
    if (rk && Array.isArray(rk.pos) && here(sel.kind, rk)) {
      const half = sel.kind === 'furniture' ? Math.max(...footprint(rk)) / 2 : sel.kind === 'ac' ? CABINET_AC_RADIUS : 0.15;
      const dist = half + pixels(big ? 34 : 24);
      const t = ((rk.rot || 0) * Math.PI) / 180;
      const hx = rk.pos[0] + dist * Math.sin(t);
      const hz = rk.pos[1] + dist * Math.cos(t);
      const attrs = { 'data-kind': 'rothandle', 'data-target': sel.kind, 'data-index': sel.index };
      kids.push(sv('line', { x1: rk.pos[0], y1: rk.pos[1], x2: hx, y2: hz, class: 'p-rot-stem' }),
        sv('circle', { cx: hx, cy: hz, r: reach, class: 'hit grab rot', ...attrs }),
        sv('circle', { cx: hx, cy: hz, r: r * 1.15, class: 'p-handle rot', ...attrs }));
    }

    // Lines something being dragged has snapped to.
    for (const g of drag?.guides || []) {
      kids.push(g.axis === 'x'
        ? sv('line', { x1: g.c, x2: g.c, y1: -500, y2: 500, class: 'p-guide' })
        : sv('line', { x1: -500, x2: 500, y1: g.c, y2: g.c, class: 'p-guide' }));
    }
    plan.replaceChildren(...kids);
  }

  function planPoint(ev) {
    const pt = plan.createSVGPoint();
    pt.x = ev.clientX;
    pt.y = ev.clientY;
    const p = pt.matrixTransform(plan.getScreenCTM().inverse());
    return [p.x, p.y];
  }

  function setACType(ac, type) {
    const wasCabinet = ac.type === 'cabinet';
    if (type === 'ac') delete ac.type;
    else ac.type = type;
    if (type === 'cabinet') {
      const angle = AC_WALL_ANGLE[ac.wall] ?? 0;
      ac.rot ??= angle;
      const offset = CABINET_AC_RADIUS + 0.12; // clear the inner face of an exterior wall
      const rad = angle * Math.PI / 180;
      ac.pos = [fix(ac.pos[0] + offset * Math.sin(rad)), fix(ac.pos[1] + offset * Math.cos(rad))];
    } else if (wasCabinet) snapAC(ac, ac.pos);
  }

  // Puts an AC on the nearest wall of the room under (or nearest to) the pointer.
  function snapAC(ac, [x, z]) {
    const room = roomAt([x, z]) || doc.rooms.find((r) => r.id === ac.room);
    if (!room) return;
    const [rx, rz, rw, rd] = room.rect;
    const options = [
      ['north', Math.abs(z - rz)], ['south', Math.abs(z - (rz + rd))],
      ['west', Math.abs(x - rx)], ['east', Math.abs(x - (rx + rw))],
    ].sort((p, q) => p[1] - q[1]);
    const wall = options[0][0];
    ac.room = room.id;
    ac.wall = wall;
    const cx = fix(clamp(round(x), rx + 0.6, rx + rw - 0.6));
    const cz = fix(clamp(round(z), rz + 0.6, rz + rd - 0.6));
    ac.pos = wall === 'north' ? [cx, rz] : wall === 'south' ? [cx, fix(rz + rd)] : wall === 'west' ? [rx, cz] : [fix(rx + rw), cz];
  }

  // Every room edge on this floor: a wall running along `axis` at `c`, from `a` to `b`.
  function walls() {
    const out = [];
    for (const r of levelRooms()) {
      const [x, z, w, d] = r.rect;
      out.push({ axis: 'x', c: z, a: x, b: x + w }, { axis: 'x', c: z + d, a: x, b: x + w },
        { axis: 'z', c: x, a: z, b: z + d }, { axis: 'z', c: x + w, a: z, b: z + d });
    }
    return out;
  }

  // Lays a door or a window of length `len` on the wall nearest to the point, centred there.
  function placeOpening(o, [px, pz], len) {
    let best = null;
    for (const wall of walls()) {
      if (wall.b - wall.a < len - 1e-6) continue;
      const along = wall.axis === 'x' ? px : pz;
      const across = wall.axis === 'x' ? pz : px;
      const t = clamp(along, wall.a + len / 2, wall.b - len / 2);
      const dist = Math.hypot(along - t, across - wall.c);
      if (!best || dist < best.dist) best = { wall, t, dist };
    }
    if (!best) return;
    const { wall } = best;
    const t = clamp(round(best.t), wall.a + len / 2, wall.b - len / 2);
    const [a, b] = [fix(t - len / 2), fix(t + len / 2)];
    const c = fix(wall.c);
    if (wall.axis === 'x') { o.from = [a, c]; o.to = [b, c]; } else { o.from = [c, a]; o.to = [c, b]; }
  }

  // The room edges (on this floor, and the one under it) a moving edge can snap to.
  function edgeLines(skip) {
    const xs = [];
    const zs = [];
    const rooms = [...levelRooms(), ...(below() ? levelRooms(below().id) : [])];
    for (const r of rooms) {
      if (r === skip) continue;
      xs.push(r.rect[0], r.rect[0] + r.rect[2]);
      zs.push(r.rect[1], r.rect[1] + r.rect[3]);
    }
    return { xs, zs };
  }

  // The nearest line to any of `values` within reach: how far to move to sit on it, and where it is.
  function snapTo(values, lines) {
    let best = null;
    const reach = pixels(9);
    for (const v of values) for (const c of lines) {
      const d = c - v;
      if (Math.abs(d) <= reach && (!best || Math.abs(d) < Math.abs(best.d))) best = { d, c };
    }
    return best;
  }

  let drag = null;
  let pan = null; // dragging the plan itself around (Mac)
  const wideFingers = new Map(); // house3d: touches on the plan in the wide layout (a tablet)
  plan.addEventListener('pointerdown', (ev) => {
    if (isPhone) return;
    if (ev.pointerType === 'touch') {
      if (ev.isPrimary) wideFingers.clear(); // a gesture the system took over never ended here
      wideFingers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
      if (wideFingers.size > 1) {
        plan.setPointerCapture(ev.pointerId);
        // A second finger while the first holds a rotatable item: twist it.
        if (wideFingers.size === 2 && drag && canRotate(drag.kind, drag.index)) {
          const [a, b] = [...wideFingers.values()];
          startTwist(a, b);
        }
        return;
      }
    }
    plan.focus({ preventScroll: true });
    const el = ev.target.closest('[data-kind]');
    const kind = el?.dataset.kind;
    plan.setPointerCapture(ev.pointerId);
      // house3d: the rotate handle (one finger or the mouse): turns the item around its centre
      if (kind === 'rothandle') {
        const target = el.dataset.target;
        const index = Number(el.dataset.index);
        const item = doc[KEYS[target]][index];
        const [px, pz] = planPoint(ev);
        drag = { kind: 'rotate', target, index, moved: false, rot0: item.rot || 0, a0: Math.atan2(pz - item.pos[1], px - item.pos[0]) };
        return;
      }
    // The right button turns a rotatable item around its centre.
    if (ev.button === 2 && canRotate(kind, Number(el?.dataset.index))) {
      const index = Number(el.dataset.index);
      if (!isSel(kind, index)) select({ kind, index });
      const item = doc[KEYS[kind]][index];
      const [px, pz] = planPoint(ev);
      // the starting angle is taken once the pointer is clear of the centre (it is ambiguous there)
      const far = Math.hypot(px - item.pos[0], pz - item.pos[1]) >= 0.15;
      drag = { kind: 'rotate', target: kind, index, moved: false, rot0: item.rot || 0,
        a0: far ? Math.atan2(pz - item.pos[1], px - item.pos[0]) : null };
      return;
    }
    // The empty plan, the middle button or the space bar held: the plan moves.
    if (!kind || kind === 'none' || ev.button === 1 || spaceHeld) {
      pan = { x: ev.clientX, y: ev.clientY, v0: box(), moved: false, empty: !kind || kind === 'none' };
      plan.classList.add('panning');
      return;
    }
    startDrag(kind, Number(el.dataset.index), ev, el.dataset.handle);
  });

  // Picks up an item (or a handle of one) under the pointer.
  function startDrag(kind, index, ev, handle) {
    const start = planPoint(ev);
    if (kind === 'resize') {
      drag = { kind, index, start, handle, rect: [...doc.rooms[index].rect] };
      return;
    }
    if (kind === 'oend') {
      const o = doc.openings[index];
      drag = { kind, index, start, handle, from: [...o.from], to: [...o.to] };
      return;
    }
    if (!isSel(kind, index)) select({ kind, index });
    const item = doc[KEYS[kind]][index];
    drag = { kind, index, start, moved: false };
    if (kind === 'room') {
      const [x, z, w, d] = item.rect;
      const inside = ([px, pz]) => px >= x - 1e-6 && px <= x + w + 1e-6 && pz >= z - 1e-6 && pz <= z + d + 1e-6;
      drag.rect = [...item.rect];
      // Everything standing in the room travels with it.
      drag.riders = [
        ...doc.lights.filter((l) => l.room === item.id).map((o) => ({ o, pos: [...o.pos] })),
        ...doc.acs.filter((a) => a.room === item.id).map((o) => ({ o, pos: [...o.pos] })),
        ...doc.furniture.filter((f) => Array.isArray(f.pos) && here('furniture', f) && inside(f.pos)).map((o) => ({ o, pos: [...o.pos] })),
      ];
      drag.openings = doc.openings.filter((o) => here('opening', o) && inside(o.from) && inside(o.to)).map((o) => ({ o, from: [...o.from], to: [...o.to] }));
      drag.lines = edgeLines(item);
    } else if (kind === 'opening') {
      drag.from = [...item.from];
      drag.to = [...item.to];
    } else {
      drag.pos = [...item.pos];
    }
  }

  plan.addEventListener('pointermove', (ev) => {
    if (isPhone) return;
    if (wideFingers.has(ev.pointerId)) wideFingers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
    if (drag?.kind === 'twist') {
      if (wideFingers.size === 2) { const [a, b] = [...wideFingers.values()]; moveTwist(a, b); }
      return;
    }
    if (wideFingers.size > 1) return; // other two-finger touches do nothing here
    if (pan) {
      const dx = ev.clientX - pan.x;
      const dy = ev.clientY - pan.y;
      if (!pan.moved && Math.hypot(dx, dy) < 4) return;
      pan.moved = true;
      const rect = plan.getBoundingClientRect();
      view = { ...pan.v0, x: pan.v0.x - dx * pan.v0.w / rect.width, y: pan.v0.y - dy * pan.v0.h / rect.height };
      applyView();
      return;
    }
    moveDrag(ev);
  });

  // house3d: two fingers twist an item (touch's right-drag): the first finger on it, the second
  // anywhere; the line between them turns it. Snaps to 15° when within 4° of a step, else 1°.
  function canRotate(kind, index) {
    return kind === 'furniture' || kind === 'light' || (kind === 'ac' && doc.acs[index]?.type === 'cabinet');
  }
  function startTwist(a, b) {
    const { kind: target, index } = drag;
    const item = doc[KEYS[target]][index];
    if (drag.moved && drag.pos) { item.pos = [...drag.pos]; touch(); } // the first finger's nudge does not count
    drag = { kind: 'twist', target, index, moved: false, rot0: item.rot || 0, a0: Math.atan2(b.y - a.y, b.x - a.x) };
    haptic('light');
  }
  function moveTwist(a, b) {
    const item = doc[KEYS[drag.target]][drag.index];
    // screen y and plan z both grow downwards, so this turns the same way as a right-drag
    let rot = drag.rot0 - ((Math.atan2(b.y - a.y, b.x - a.x) - drag.a0) * 180) / Math.PI;
    const step = Math.round(rot / 15) * 15;
    if (Math.abs(rot - step) <= 4) rot = step;
    rot = ((Math.round(rot) % 360) + 540) % 360 - 180;
    if (rot === (item.rot || 0)) return;
    if (!drag.moved) { drag.moved = true; snapshot(); }
    item.rot = rot;
    if (rot % 15 === 0) haptic('tick');
    touch();
  }

  function moveDrag(ev) {
    if (!drag || drag.kind === 'twist') return;
    const [px, pz] = planPoint(ev);
    if (drag.kind === 'rotate') {
      const item = doc[KEYS[drag.target]][drag.index];
      if (drag.a0 === null) {
        if (Math.hypot(px - item.pos[0], pz - item.pos[1]) < 0.15) return;
        drag.a0 = Math.atan2(pz - item.pos[1], px - item.pos[0]);
        return;
      }
      // On the plan z grows downwards, so turning the pointer clockwise lowers "rot".
      const delta = ((Math.atan2(pz - item.pos[1], px - item.pos[0]) - drag.a0) * 180) / Math.PI;
      let rot = drag.rot0 - delta;
      if (!ev.altKey) rot = Math.round(rot / 15) * 15; // 15° steps; ⌥ / Alt held: free
      rot = ((Math.round(rot) % 360) + 540) % 360 - 180;
      if (rot === (item.rot || 0)) return;
      if (!drag.moved) { drag.moved = true; snapshot(); }
      item.rot = rot;
      touch();
      return;
    }
    const dx = round(px - drag.start[0]);
    const dz = round(pz - drag.start[1]);
    if (!drag.moved && !dx && !dz) return;
    if (!drag.moved) { drag.moved = true; snapshot(); haptic('tick'); }
    const free = ev.altKey; // ⌥ held: no snapping to other rooms
    drag.guides = [];

    if (drag.kind === 'resize') {
      const item = doc.rooms[drag.index];
      const [x, z, w, d] = drag.rect;
      const lines = edgeLines(item);
      let [x0, z0, x1, z1] = [x, z, x + w, z + d];
      const hd = drag.handle;
      const edge = (v, list, axis) => {
        const s = !free && snapTo([v], list);
        if (s) { drag.guides.push({ axis, c: s.c }); return s.c; }
        return round(v);
      };
      if (hd.includes('w')) x0 = Math.min(edge(x + px - drag.start[0], lines.xs, 'x'), x1 - MIN_ROOM);
      if (hd.includes('e')) x1 = Math.max(edge(x + w + px - drag.start[0], lines.xs, 'x'), x0 + MIN_ROOM);
      if (hd.includes('n')) z0 = Math.min(edge(z + pz - drag.start[1], lines.zs, 'z'), z1 - MIN_ROOM);
      if (hd.includes('s')) z1 = Math.max(edge(z + d + pz - drag.start[1], lines.zs, 'z'), z0 + MIN_ROOM);
      item.rect = [fix(x0), fix(z0), fix(x1 - x0), fix(z1 - z0)];
    } else if (drag.kind === 'oend') {
      const o = doc.openings[drag.index];
      const alongX = drag.from[1] === drag.to[1];
      const k = alongX ? 0 : 1;
      const other = drag.handle === 'from' ? drag.to : drag.from;
      const moved = round(drag[drag.handle][k] + (k ? pz - drag.start[1] : px - drag.start[0]));
      const sign = Math.sign(drag[drag.handle][k] - other[k]) || 1;
      const end = [...drag[drag.handle]];
      end[k] = fix(sign > 0 ? Math.max(moved, other[k] + 0.4) : Math.min(moved, other[k] - 0.4));
      o[drag.handle] = end;
    } else if (drag.kind === 'room') {
      const item = doc.rooms[drag.index];
      let mx = round(px - drag.start[0]);
      let mz = round(pz - drag.start[1]);
      const [x, z, w, d] = drag.rect;
      if (!free) {
        const sx = snapTo([x + mx, x + w + mx], drag.lines.xs);
        const sz = snapTo([z + mz, z + d + mz], drag.lines.zs);
        if (sx) { mx = fix(mx + sx.d); drag.guides.push({ axis: 'x', c: sx.c }); }
        if (sz) { mz = fix(mz + sz.d); drag.guides.push({ axis: 'z', c: sz.c }); }
      }
      item.rect[0] = fix(x + mx);
      item.rect[1] = fix(z + mz);
      for (const r of drag.riders) r.o.pos = [fix(r.pos[0] + mx), fix(r.pos[1] + mz)];
      for (const r of drag.openings) {
        r.o.from = [fix(r.from[0] + mx), fix(r.from[1] + mz)];
        r.o.to = [fix(r.to[0] + mx), fix(r.to[1] + mz)];
      }
    } else if (drag.kind === 'opening') {
      const item = doc.openings[drag.index];
      const len = Math.hypot(drag.to[0] - drag.from[0], drag.to[1] - drag.from[1]);
      const mid = [(drag.from[0] + drag.to[0]) / 2 + px - drag.start[0], (drag.from[1] + drag.to[1]) / 2 + pz - drag.start[1]];
      if (free) {
        item.from = [fix(drag.from[0] + dx), fix(drag.from[1] + dz)];
        item.to = [fix(drag.to[0] + dx), fix(drag.to[1] + dz)];
      } else placeOpening(item, mid, len); // doors and windows slide along the walls, and jump to the nearest one
    } else if (drag.kind === 'ac' && doc.acs[drag.index].type !== 'cabinet') {
      snapAC(doc.acs[drag.index], [px, pz]);
    } else {
      const item = doc[KEYS[drag.kind]][drag.index];
      item.pos = [fix(drag.pos[0] + dx), fix(drag.pos[1] + dz)];
      if (drag.kind === 'light' || drag.kind === 'ac') {
        const room = roomAt(item.pos);
        if (room) item.room = room.id;
      }
    }
    touch();
  }

  const endDrag = () => {
    const guides = drag?.guides?.length;
    drag = null;
    lastSnapshotKey = null;
    if (liveDirty) { liveDirty = false; touch(); } // everything else catches up with the drag now
    else if (guides) renderPlan();
  };
  const endPointer = (ev) => {
    if (isPhone) return;
    wideFingers.delete(ev.pointerId);
    if (pan) {
      if (!pan.moved && pan.empty && ev.type === 'pointerup') select({ kind: 'home' });
      pan = null;
      plan.classList.remove('panning');
    }
    endDrag();
  };
  plan.addEventListener('pointerup', endPointer);
  plan.addEventListener('pointercancel', endPointer);
  plan.addEventListener('contextmenu', (ev) => ev.preventDefault()); // the right button turns things

  // Two fingers on a trackpad scroll the plan; a pinch (or ⌘ / Ctrl and the wheel) zooms.
  plan.addEventListener('wheel', (ev) => {
    ev.preventDefault();
    if (ev.ctrlKey || ev.metaKey) {
      zoomAt(Math.exp(-ev.deltaY * (ev.deltaMode === 1 ? 0.05 : 0.0075)), ev.clientX, ev.clientY);
      return;
    }
    const rect = plan.getBoundingClientRect();
    const v = box();
    const k = ev.deltaMode === 1 ? 16 : 1;
    view = { ...v, x: v.x + ev.deltaX * k * v.w / rect.width, y: v.y + ev.deltaY * k * v.h / rect.height };
    applyView();
  }, { passive: false });
  let spaceHeld = false;
  window.addEventListener('keyup', (ev) => { if (ev.code === 'Space') { spaceHeld = false; plan.classList.remove('can-pan'); } });

  /* ---------- inspector ---------- */

  // A labelled input bound to a getter/setter; edits redraw everything except the form itself.
  function bind(label, input, { get, set, parse = (v) => v, event = 'input' }) {
    const v = get();
    if (input.type === 'checkbox') input.checked = Boolean(v);
    else input.value = v ?? '';
    input.addEventListener(event, () => {
      const raw = input.type === 'checkbox' ? input.checked : input.value;
      const next = parse(raw);
      if (next === undefined) return;
      snapshot(label + sel.kind + sel.index);
      set(next);
      // Pickers and checkboxes can change which fields exist; typing must keep its focus.
      touch({ inspector: event === 'change' });
    });
    return h('label.field', h('span', label), input);
  }

  const number = (step = 0.05) => h('input', { type: 'number', step, inputmode: 'decimal' });
  const parseNum = (v) => (v === '' || Number.isNaN(Number(v)) ? undefined : Number(v));
  const text = () => h('input', { type: 'text', spellcheck: 'false' });
  const choice = (options) => h('select', options.map(([value, label]) => h('option', { value }, label)));

  const prop = (obj, key, fallback) => ({ get: () => obj[key] ?? fallback, set: (v) => { obj[key] = v; } });
  const at = (obj, key, i) => ({ get: () => obj[key][i], set: (v) => { obj[key][i] = v; } });
  const optional = (obj, key) => ({
    get: () => obj[key] ?? '',
    set: (v) => { if (v === '' || v == null) delete obj[key]; else obj[key] = v; },
  });
  const optNum = (v) => (v === '' ? '' : Number.isNaN(Number(v)) ? undefined : Number(v));

  const row = (...fields) => h('div.fields', fields);
  const section = (title, ...nodes) => h('section.block', h('h3', title), nodes);
  // A button that asks once more before it does something big.
  function confirmButton(label, run) {
    const b = h('button.btn.wide.danger', {
      onclick: () => {
        if (b.dataset.armed) { run(); return; }
        b.dataset.armed = '1';
        b.textContent = t('Tap again to remove');
        haptic('medium');
        setTimeout(() => { delete b.dataset.armed; b.textContent = label; }, 3000);
      },
    }, label);
    return b;
  }

  // Linking to a real device: links.deviceSection / links.sensorSection (connections.js).
  const linkHooks = { snapshot: () => snapshot(), changed: (note) => { touch(); if (note) toast(note); } };

  // house3d: "ask before turning off" for any linked device; a TV / soundbar asks both ways by default.
  // house3d: a presence sensor's entities. Point it (Rotation / right-drag) the way it looks:
  // the figure stands at the measured distance in that direction.
  function presenceSection(item) {
    const hass = getHass();
    const ids = Object.keys(hass?.states || {}).sort();
    const list = (id, pred) => h('datalist', { id }, ids.filter(pred).map((e) => h('option', { value: e })));
    const field = (label, key, dl, placeholder) => bind(label, h('input', { type: 'text', spellcheck: 'false', list: dl, placeholder }), {
      get: () => item[key] || '', set: (v) => { if (v.trim()) item[key] = v.trim(); else delete item[key]; }, event: 'change',
    });
    return section(FIXTURE_LABELS.presence,
      list('dl-bin', (e) => e.startsWith('binary_sensor.')), list('dl-dist', (e) => e.startsWith('sensor.') && /distance/.test(e)),
      field(t('Someone there (occupancy)'), 'presence', 'dl-bin', 'binary_sensor.…_presence'),
      field(t('Moving (optional)'), 'moving', 'dl-bin', 'binary_sensor.…_moving_target'),
      field(t('Distance (optional)'), 'distance', 'dl-dist', 'sensor.…_detection_distance'),
      field(t('In bed (optional)'), 'inBed', 'dl-bin', 'binary_sensor.…_in_bed'),
      h('p.note', t('A glowing figure shows who the sensor sees: at the measured distance in the direction it faces (turn it with Rotation or a right-drag), swaying while moving, and lying on the nearest bed when "in bed" is on.')));
  }

  function carSection(item) {
    const entities = listDevices({ domains: ['binary_sensor', 'lock'] });
    const binary = entities.filter((d) => d.id.startsWith('binary_sensor.'));
    const field = (label, key, options = binary) => {
      const select = entityPicker([['homeassistant', options]], item[key] || '', t('Not linked'));
      return bind(label, select, {
        get: () => item[key] || '', set: (v) => { if (v) item[key] = v; else delete item[key]; }, event: 'change',
      });
    };
    return section(t('Vehicle charging'),
      field(t('Charging cable connected'), 'plugConnected'), field(t('Charging in progress'), 'charging'),
      field(t('Vehicle powered on'), 'powered', entities),
      h('p.note', t('For a lock entity, unlocked turns on the vehicle lights; locked turns them off. This does not control the lock.')),
      bind(t('Body colour'), h('input', { type: 'color' }), {
        ...prop(item, 'color', (CAR_STYLES[item.model] || CAR_STYLES[DEFAULT_CAR_STYLE]).defaultColor),
        event: 'change',
      }));
  }

  function vacuumSection(item) {
    const entities = listDevices({ domains: ['vacuum'] });
    const field = (label, key) => bind(label, text(), {
      ...optional(item, key), parse: (v) => v.trim(), event: 'change',
    });
    return section(t('Robot vacuum position'),
      bind(t('Vacuum entity'), entityPicker([['homeassistant', entities]], item.vacuumEntity || '', t('Not linked')), {
        ...optional(item, 'vacuumEntity'), event: 'change',
      }),
      row(field(t('Relative X attribute'), 'xAttribute'), field(t('Relative Y attribute'), 'yAttribute')),
      row(bind(t('Coordinate scale'), h('input', { type: 'number', step: 'any', inputmode: 'decimal' }), {
        ...prop(item, 'coordinateScale', 1), parse: (v) => v === '' ? 1 : parseNum(v), event: 'change',
      }), bind(t('Coordinate rotation, °'), number(1), {
        ...prop(item, 'coordinateRotation', 0), parse: (v) => v === '' ? 0 : parseNum(v), event: 'change',
      })),
      bind(t('Invert map Y axis'), h('input', { type: 'checkbox' }), { ...prop(item, 'invertY', false), event: 'change' }),
      row(field(t('Map ID attribute (optional)'), 'mapAttribute'), field(t('Expected map ID'), 'mapId')),
      bind(t('Open URL on click (optional)'), h('input', { type: 'text', inputmode: 'url', spellcheck: 'false', placeholder: '/vacuum-dashboard' }), {
        ...optional(item, 'url'), parse: (v) => v.trim(), event: 'change',
      }),
      h('p.note', t('Place the anchor at the centre of the robot when docked. Enter relative coordinate attribute names (for example, map_data.x_to_dock). Set both map ID fields or leave both empty. The editor preview shows the robot docked.')));
  }

  // house3d: a switch (input_boolean) that makes this lamp's colour follow something (e.g. the TV picture)
  function followSection(item) {
    if (!(item.capabilities || []).includes('color')) return null;
    const hass = getHass();
    return section(t('Colour follows'),
      h('datalist', { id: 'dl-ib' }, Object.keys(hass?.states || {}).filter((e) => e.startsWith('input_boolean.')).sort().map((e) => h('option', { value: e }))),
      bind(t('Switch (input_boolean)'), h('input', { type: 'text', spellcheck: 'false', list: 'dl-ib', placeholder: 'input_boolean.tv_backlight_follows_screen' }), {
        get: () => item.follow || '', set: (v) => { if (v.trim()) item.follow = v.trim(); else delete item.follow; }, event: 'change',
      }),
      h('p.note', t('Shows this switch in the lamp’s sheet. A Home Assistant automation does the following (e.g. the TV backlight taking the top colour of the TV picture).')));
  }

  // house3d: a TV's remote: the remote entity its keys go to, and a script for volume steps.
  function remoteSection(item) {
    if (!(['tv'].includes(item.type) || String(item.link?.id || '').startsWith('media_player.'))) return null;
    const hass = getHass();
    const list = (prefix) => h('datalist', { id: `dl-${prefix}` },
      Object.keys(hass?.states || {}).filter((e) => e.startsWith(`${prefix}.`)).sort().map((e) => h('option', { value: e })));
    const field = (label, key, prefix, placeholder) => {
      const input = h('input', { type: 'text', spellcheck: 'false', list: `dl-${prefix}`, placeholder });
      return bind(label, input, { get: () => item[key] || '', set: (v) => { if (v.trim()) item[key] = v.trim(); else delete item[key]; }, event: 'change' });
    };
    return section(t('TV remote'),
      list('remote'), list('script'),
      field(t('Remote entity (keys: arrows, OK, Back, Home)'), 'remote', 'remote', 'remote.living_room_tv'),
      field(t('Volume script (called with steps: ±1)'), 'volumeScript', 'script', 'script.soundbar_volume_step'),
      h('p.note', t('Shows a remote in its sheet. Keys go through remote.send_command (Android TV Remote names: DPAD_UP, DPAD_CENTER, BACK, HOME…). Without a volume script, its own media-player volume is used.')));
  }

  function confirmSection(item) {
    if (!isLinked(item)) return null;
    const media = ['tv', 'soundbar'].includes(item.type) || String(item.link?.id || '').startsWith('media_player.');
    const checkbox = () => h('input', { type: 'checkbox' });
    return section(t('Safety'),
      media ? bind(t('Ask before turning on or off'), checkbox(), {
        get: () => item.confirm !== false, set: (on) => { if (on) delete item.confirm; else item.confirm = false; }, event: 'change',
      }) : bind(t('Ask before turning off'), checkbox(), {
        get: () => item.confirmOff === true, set: (on) => { if (on) item.confirmOff = true; else delete item.confirmOff; }, event: 'change',
      }),
      bind(t('Critical: All on/off, scenes and groups leave it alone'), checkbox(), {
        get: () => item.critical === true, set: (on) => { if (on) item.critical = true; else delete item.critical; }, event: 'change',
      }),
      h('p.note', t('Asking: tapping it (tile, 3D or its sheet) shows a confirmation first; bulk actions never ask. Critical (a fridge, a server): bulk actions leave it alone, so it only ever changes when you switch it on purpose.')));
  }

  function renderInspector() {
    const kind = sel.kind;
    const item = sel.index != null ? doc[KEYS[kind]]?.[sel.index] : null;
    const nodes = [];
    const head = (title, sub) => nodes.push(isPhone
      ? h('div.insp-head', h('div.insp-titles', h('h2', title), sub ? h('span', sub) : null), phone.headActions())
      : h('div.insp-head', h('h2', title), sub ? h('span', sub) : null));

    if (kind === 'home') {
      head(t('Home'), t('Global settings of this plan'));
      doc.camera ||= { azimuth: 34, elevation: 47 };
      if (isPhone) nodes.push(section(t('Real devices'), links.sidebarRow(false, () => select({ kind: 'connections' }))));
      nodes.push(section(t('Building'),
        row(bind(t('Wall height, m'), number(0.1), { ...prop(doc, 'wallHeight', 2.6), parse: parseNum }),
          bind(t('Inner walls shown, m'), number(0.05), { ...prop(doc, 'interiorWallHeight', 1.25), parse: parseNum })),
        bind(t('Outdoor temperature, °C'), number(1), { ...prop(doc, 'outdoorTemp', 27), parse: parseNum })),
      section(t('Orientation'),
        bind(t('True north, ° (clockwise from the plan’s up)'), number(1), { ...prop(doc, 'north', 0), parse: parseNum }),
        h('p.note', t('Turns the sunlight: the 3D view follows Home Assistant’s sun (sun.sun) from this heading. The red compass mark on the plan and on the 3D model’s base shows it.'))),
      section(t('Weather'),
        bind(t('Weather entity'), entityPicker([['homeassistant', listDevices({ domains: ['weather'] })]], doc.weather || '', t('Not linked')), {
          ...optional(doc, 'weather'), event: 'change',
        }),
        h('p.note', t('Drives outdoor 3D weather effects (clouds, rain, snow, fog, wind) and adjusts sunlight from a Home Assistant weather entity.'))),
      section(t('Graphics on this device'),
        bind(t('Quality'), choice([
          ['auto', t('Automatic (now {quality})', { quality: QUALITY.low ? tc('graphics startup', 'low power') : tc('graphics startup', 'full') })],
          ['low', t('Low power (old tablets)')], ['high', t('Full (glow, lamp shadows)')],
        ]), {
          get: () => pinnedQuality() || 'auto', set: (v) => { pinQuality(v === 'auto' ? null : v); toast(t('Reload the dashboard on this device to apply')); }, event: 'change',
        }),
        h('p.note', t("This device's graphics chip: {gpu}. Low power draws at normal resolution without the glow effect and lamp shadows (the sun still casts them). Stored on this device only.", { gpu: QUALITY.gpu || t('GPU unknown') }))),
      section(t('Default camera'),
        row(bind(t('Azimuth, °'), number(1), { ...prop(doc.camera, 'azimuth', 34), parse: parseNum }),
          bind(t('Elevation, °'), number(1), { ...prop(doc.camera, 'elevation', 47), parse: parseNum })),
        h('p.note', t('Walls facing the camera are cut away, so the azimuth decides which side of the home is open.'))),
      isPhone ? null : section(t('Shortcuts'),
        h('dl.keys',
          h('dt', MAC ? t('Scroll · ⌘ scroll or pinch') : t('Scroll · Ctrl+scroll')), h('dd', t('Move around · zoom')),
          h('dt', t('Drag the empty plan · middle-drag · Space+drag')), h('dd', t('Move around')),
          h('dt', `${K.cmd}Z · ${K.redo}`), h('dd', t('Undo · redo')),
          h('dt', `${K.cmd}D · R · ${K.shift}R`), h('dd', t('Duplicate · turn 90° · turn 15°')),
          h('dt', t('Right-drag')), h('dd', t('Turn it (15° steps; hold {key}: free)', { key: K.alt })),
          h('dt', t('Touch: hold it + twist a second finger')), h('dd', t('Turn it (sticks at 15° steps)')),
          h('dt', t('Arrows · {modifier}arrows', { modifier: K.shift })), h('dd', t('Nudge 5 cm · 50 cm')),
          h('dt', t('{key} while dragging', { key: K.alt })), h('dd', t('No snapping')),
          h('dt', 'Page Up · Page Down'), h('dd', t('Floor above · below')),
          h('dt', `${K.cmd}0 · ${K.cmd}+ / ${K.cmd}−`), h('dd', t('Whole floor · zoom in / out')),
          h('dt', `Esc · ${K.del}`), h('dd', t('Deselect · remove')),
          h('dt', `${K.cmd}S`), h('dd', t('Save & apply')))),
      section(t('How it works'),
        h('p.note', canCommand()
          ? t('Pick anything on the plan or in the list to edit it. Saving applies the plan in Home Assistant. Coordinates are metres: x grows to the right (east), z grows downwards (south).')
          : !isNative
            ? t('Pick anything on the plan or in the list to edit it. Saving downloads the plan file. Coordinates are metres: x grows to the right (east), z grows downwards (south).')
            : isPhone
              ? t('Tap anything on the plan, or find it under Items, to edit it. “Save” keeps the plan on this iPhone and sends it to your paired computer. Coordinates are metres: x grows to the right (east), z grows downwards (south).')
              : t('Pick anything on the plan or in the list to edit it. “Save & apply” writes the plan to disk and reloads the menu bar panel. Coordinates are metres: x grows to the right (east), z grows downwards (south).'))));
    } else if (kind === 'level') {
      const l = levelList().find((x) => x.id === sel.id) || levelList().find((x) => x.id === level);
      const list = levelList();
      const i = list.indexOf(l);
      const rooms = levelRooms(l.id);
      const under = below(l.id);
      head(levelLabel(l), t('{rooms} · floor {floor} of {total}', { rooms: tn(rooms.length, '{n} room', '{n} rooms'), floor: i + 1, total: list.length }));
      const own = Array.isArray(doc.levels) ? doc.levels.find((x) => x.id === l.id) : null;
      // A home without "levels" gets them as soon as its one floor is named or given a height.
      const editable = () => {
        if (!Array.isArray(doc.levels) || !doc.levels.length) {
          doc.levels = [{ id: 'ground', name: l.name }];
          level = 'ground';
          sel = { kind: 'level', id: 'ground' };
        }
        return doc.levels.find((x) => x.id === sel.id);
      };
      nodes.push(section(t('Floor'),
        bind(t('Name'), text(), { get: () => l.name, set: (v) => { editable().name = v; } }),
        bind(t('Ceiling height, m'), number(0.1), {
          get: () => own?.wallHeight ?? '',
          set: (v) => { const x = editable(); if (v === '') delete x.wallHeight; else x.wallHeight = v; },
          parse: optNum,
        }),
        h('p.note', t('Empty: the home’s wall height ({height} m). Floors stack in this order; the 3D view shows one floor at a time, with the floors under it.', { height: doc.wallHeight ?? 2.6 }))),
      section(t('Arrange'),
        h('div.fields',
          h('button.btn', { disabled: i === list.length - 1, onclick: () => moveLevel(l.id, 1) }, icon('stairs', 14, 2.2), t('Move up')),
          h('button.btn', { disabled: i === 0, onclick: () => moveLevel(l.id, -1) }, icon('down', 14, 2.2), t('Move down'))),
        h('div.fields',
          h('button.btn', { onclick: () => addLevel('above') }, icon('plus', 14, 2.2), t('Floor above')),
          i === 0 ? h('button.btn', { onclick: () => addLevel('below') }, icon('plus', 14, 2.2), t('Basement')) : null),
        under && !rooms.length ? h('button.btn.primary.wide', { onclick: () => copyRoomsFromBelow(l.id) }, icon('copy', 14, 2.2), t('Copy the rooms of {floor}', { floor: levelLabel(under) })) : null,
        under ? h('p.note', t('{floor} shows faintly under this floor, with its stairs, so walls and stairs line up.', { floor: levelLabel(under) })) : null),
      list.length > 1 ? section(t('Remove'),
        confirmButton(t('Remove {name}', { name: levelLabel(l) }), () => removeLevel(l.id)),
        h('p.note', tn(rooms.length, 'Removes its {n} room with its lamps, ACs, furniture, doors and windows.', 'Removes its {n} rooms with their lamps, ACs, furniture, doors and windows.'))) : null);
    } else if (kind === 'connections') {
      head(t('Connections'), t('Where your real lamps and air conditioners live'));
      if (isPhone) nodes.push(h('button.back-link', { onclick: () => select({ kind: 'home' }) }, icon('back', 14, 2.2), t('Home')));
      nodes.push(...links.overview());
    } else if (kind === 'service') {
      nodes.push(h('button.back-link', { onclick: () => { links.stopPairing(); select({ kind: 'connections' }); } }, icon('back', 14, 2.2), t('Connections')));
      nodes.push(h('div.insp-head.svc-head', links.tile(sel.service, 40),
        h('div', h('h2', links.title(sel.service)), h('span', links.blurb(sel.service)))));
      nodes.push(...[links.detail(sel.service, tuyaPanel)].flat());
    } else if (kind === 'proposal' && proposal) {
      const p = proposal;
      head(t('Scan proposal'), t('{room} · {moves} · {additions}', {
        room: roomName(p.room), moves: tn(p.moves.length, '{n} move', '{n} moves'), additions: tn(p.adds.length, '{n} addition', '{n} additions'),
      }));
      const photos = (n) => tn(n, '{n} photo', '{n} photos');
      const al = p.alignment || {};
      const check = (o, label, sub) => {
        const box = h('input', { type: 'checkbox' });
        box.checked = Boolean(o.take);
        box.addEventListener('change', () => { o.take = box.checked; });
        return h('label.prop-row', box, h('span', h('b', label), h('span.row-sub', ` ${sub}`)));
      };
      nodes.push(section(t('Moves'),
        p.moves.length ? p.moves.map((m) => check(m, m.kind === 'furniture' ? labelFor(FURNITURE_LABELS, m.cat) : m.name || labelFor(SCAN_LABELS, m.cat),
          t('{distance} m · seen in {photos}', { distance: m.moved, photos: photos(m.views) })))
          : h('p.note', t('Everything already sits where the photos show it.'))),
      section(t('Found, not on the plan'),
        p.adds.length ? p.adds.map((a) => check(a, labelFor(SCAN_LABELS, a.cat), t('at {position} · {photos}', { position: a.pos.map((v) => v.toFixed(1)).join(', '), photos: photos(a.views) })))
          : h('p.note', t('Nothing new.'))),
      section(t('Apply'),
        h('button.btn.primary.wide', { onclick: applyProposal }, icon('check', 14, 2.4), t('Apply selected')),
        h('p.note', t('Ticked by default: moves seen in 2+ photos. Applying only edits the plan here; check it, then “Save & apply”. Fit to the room: {walls}% of the walls matched, {cameras}% of the camera spots inside.', {
          walls: Math.round((al.outline_covered ?? 0) * 100), cameras: Math.round((al.cameras_inside ?? 0) * 100),
        }))));
    } else if (!item) {
      head(t('Nothing selected'));
      if (isPhone) nodes.push(h('p.note', t('Tap a room, a lamp or anything else on the plan.')));
    } else if (kind === 'room') {
      head(item.name || item.id, t('id: {id}', { id: item.id }));
      const list = levelList();
      nodes.push(section(t('Room'),
        bind(t('Name'), text(), prop(item, 'name', '')),
        // house3d: a rectangle can be part of another room (an L-shaped room): no wall between them
        bind(t('Part of room'), choice([['', t('— its own room —')],
          ...doc.rooms.filter((r) => r !== item && !r.partOf && r.id !== item.id).map((r) => [r.id, r.name || r.id])]), {
          get: () => item.partOf || '',
          set: (v) => { if (v) item.partOf = v; else delete item.partOf; },
          event: 'change',
        }),
        item.partOf ? h('p.note', t('Drawn as floor of “{room}”: no wall where they touch, and its lamps count as that room’s.', { room: roomName(item.partOf) })) : null,
        item.partOf ? null : bind(t('Active (part of the smart home)'), h('input', { type: 'checkbox' }), {
          get: () => item.active !== false,
          set: (on) => { if (on) delete item.active; else item.active = false; },
          event: 'change',
        }),
        item.partOf || item.active !== false ? null : h('p.note', t('Not active: dimmed in 3D (its furniture still shows) and left out of the dashboard’s room filter.')),
        // house3d: whether presence sensors in this room draw a person in 3D
        item.partOf ? null : bind(t('Show human (presence sensors)'), h('input', { type: 'checkbox' }), {
          get: () => item.showHuman !== false,
          set: (on) => { if (on) delete item.showHuman; else item.showHuman = false; },
          event: 'change',
        }),
        row(bind(t('Flooring'), choice(labeled(FLOOR_KINDS, FLOOR_LABELS)), { ...prop(item, 'floor', 'oak'), event: 'change' }),
          list.length > 1 ? bind(t('On floor'), choice(list.map((l) => [l.id, levelLabel(l)])), {
            get: () => item.level ?? firstLevel(), set: (v) => moveRoomToLevel(sel.index, v), event: 'change',
          }) : null),
        h('div.fields',
          h('button.btn', { onclick: () => splitRoom(sel.index) }, icon('split', 14, 2.2), t('Split in two')),
          h('button.btn', { onclick: duplicate }, icon('duplicate', 14, 2.2), t('Duplicate')))),
      section(t('Position & size, m'),
        row(bind('X', number(0.1), { ...at(item, 'rect', 0), parse: parseNum }), bind('Z', number(0.1), { ...at(item, 'rect', 1), parse: parseNum })),
        row(bind(t('Width'), number(0.1), { ...at(item, 'rect', 2), parse: parseNum }), bind(t('Depth'), number(0.1), { ...at(item, 'rect', 3), parse: parseNum })),
        h('p.note', isPhone ? t('Drag the dots on its corners and sides to resize it. Rooms that share an edge get an interior wall there; add a door or an open passage to connect them.')
          : t('Drag the dots on its corners and sides to resize it; edges snap to other rooms (hold {key} not to). Rooms that share an edge get an interior wall there; add a door or an open passage to connect them.', { key: K.alt }))));
    } else if (kind === 'light') {
      head(item.name || item.id, t('id: {id}', { id: item.id }));
      item.capabilities ||= [];
      const readOnly = item.type === 'car' || item.type === 'vacuum';
      const hidePoweredBy = readOnly || item.type === 'camera' || item.type === 'presence' || item.type === 'curtain';
      const hideDeviceLink = readOnly || item.type === 'camera' || item.type === 'presence';
      const cap = (name) => ({
        get: () => item.capabilities.includes(name),
        set: (on) => { item.capabilities = item.capabilities.filter((c) => c !== name); if (on) item.capabilities.push(name); },
      });
      nodes.push(section(t('Light'),
        bind(t('Name'), text(), prop(item, 'name', '')),
        row(bind(t('Room'), choice(doc.rooms.map((r) => [r.id, r.name || r.id])), { ...prop(item, 'room'), event: 'change' }),
          bind(t('Fixture'), choice(labeled(LIGHT_KINDS, FIXTURE_LABELS)), { ...prop(item, 'type'), event: 'change' }))),
      section(t('Position, m'),
        row(bind('X', number(), { ...at(item, 'pos', 0), parse: parseNum }), bind('Z', number(), { ...at(item, 'pos', 1), parse: parseNum })),
        ...(() => {
          if (!RESTING[item.type]) return [];
          const s = surfaceUnder(item.pos, doc.furniture);
          return [
            bind(t('Sit on the furniture under it'), h('input', { type: 'checkbox' }), {
              get: () => item.ySnap !== false, set: (on) => { if (on) delete item.ySnap; else item.ySnap = false; }, event: 'change',
            }),
            h('p.note', s && item.ySnap !== false ? t('Stands on the {furniture} (top at {height} m); its height follows it.', { furniture: labelFor(FURNITURE_LABELS, s.type), height: s.top })
              : s ? t('Over {furniture}, but placed by its own height.', { furniture: labelFor(FURNITURE_LABELS, s.type) }) : t('Nothing under it: it stands at its own height.')),
          ];
        })(),
        row(bind(t('Height (auto if empty)'), number(), { ...optional(item, 'y'), parse: optNum }),
          bind(t('Rotation, °'), number(15), { ...prop(item, 'rot', 0), parse: parseNum })),
        item.type === 'strip' ? bind(t('Strip length, m'), number(0.1), { ...prop(item, 'length', 1), parse: parseNum }) : null,
        item.type === 'curtain' ? row(
          bind(t('Width, m'), number(0.1), { ...prop(item, 'length', 1.6), parse: parseNum }),
          bind(t('Travel time, s'), Object.assign(number(0.5), { min: '0.5', placeholder: '5' }), { ...optional(item, 'travel'), parse: optNum }),
          bind(t('Sheer curtain'), h('input', { type: 'checkbox' }), {
            get: () => Boolean(item.sheer),
            set: (on) => { if (on) item.sheer = true; else delete item.sheer; },
            event: 'change',
          }),
        ) : null),
      item.type === 'presence' ? presenceSection(item) : null,
      item.type === 'camera' ? section(FIXTURE_LABELS.camera,
        bind(t('Camera entity'), entityPicker([['homeassistant', listDevices({ domains: ['camera'] })]], item.link?.service === 'homeassistant' ? item.link.id : '', t('Not linked')), {
          get: () => (item.link?.service === 'homeassistant' ? item.link.id : ''),
          set: (v) => { if (v) item.link = { service: 'homeassistant', id: v }; else delete item.link; },
          event: 'change',
        }),
        bind(t('Popup duration, s'), Object.assign(number(1), { min: '0', placeholder: '0' }), {
          ...optional(item, 'popup'),
          parse: (v) => (v !== '' && Number.isFinite(Number(v)) && Number(v) > 0 ? Math.min(CAMERA_POPUP_MAX, Number(v)) : ''),
          event: 'change',
        }),
        h('p.note', t('Opening the camera shows its live MJPEG stream from Home Assistant.')),
        h('p.note', t('A duration above 0 opens the camera on movement, or on occupancy if no movement sensor is linked. The countdown starts when the picture appears.'))) : null,
      item.type === 'camera' ? presenceSection(item) : null,
      item.type === 'car' ? section(t('Vehicle size'),
        bind(t('Vehicle style'), choice(labeled(Object.keys(CAR_STYLES), CAR_STYLE_LABELS)), {
          get: () => (item.model && Object.hasOwn(CAR_STYLES, item.model) ? item.model : DEFAULT_CAR_STYLE),
          set: (v) => { if (v === DEFAULT_CAR_STYLE) delete item.model; else item.model = v; },
          event: 'change',
        }),
        bind(t('Model scale, %'), h('input', { type: 'number', min: 25, max: 200, step: 1, inputmode: 'numeric' }), {
          get: () => Math.round((item.scale ?? 1) * 100),
          set: (v) => { item.scale = v / 100; },
          parse: parseNum, event: 'change',
        })) : null,
      item.type === 'car' ? carSection(item) : null,
      item.type === 'vacuum' ? vacuumSection(item) : null,
      item.type === 'ceilingFan' ? section(FIXTURE_LABELS.ceilingFan,
        bind(t('Has a light'), h('input', { type: 'checkbox' }), {
          get: () => item.hasLight !== false, set: (on) => { if (on) delete item.hasLight; else item.hasLight = false; }, event: 'change',
        }),
        item.hasLight === false ? null : bind(t('Light pull-string'), choice([['on', t('On (light runs when powered)')], ['off', t('Off (light stays dark)')]]), {
          get: () => item.lightString || 'on', set: (v) => { if (v === 'off') item.lightString = 'off'; else delete item.lightString; }, event: 'change',
        }),
        bind(t('Fan pull-string'), choice([['on', t('On (blades turn when powered)')], ['off', t('Off (blades stay still)')]]), {
          get: () => item.fanString || 'on', set: (v) => { if (v === 'off') item.fanString = 'off'; else delete item.fanString; }, event: 'change',
        }),
        h('p.note', t('The wall switch (or smart switch) powers the whole fixture; the pull-strings decide what runs. Light on and fan off = a ceiling light that happens to be a fan.'))) : null,
      hasFixedColour(item) ? (() => {
        const kelvin = h('input', { type: 'range', min: 2200, max: 6500, step: 100 });
        const picker = h('input', { type: 'color' });
        const readout = h('span.led-readout');
        const show = () => {
          const led = ledState(item);
          readout.textContent = led.color ? led.color.toUpperCase() : `${led.temp} K`;
          readout.style.background = led.color || `hsl(${30 + (led.temp - 2200) / 4300 * 180} ${led.temp > 4500 ? 30 : 90}% 70%)`;
        };
        kelvin.value = typeof item.led === 'number' ? item.led : 3000;
        picker.value = typeof item.led === 'string' ? item.led : '#ffbd7a';
        kelvin.addEventListener('input', () => { snapshot(`led${sel.index}`); item.led = Number(kelvin.value); show(); touch({ inspector: false }); });
        picker.addEventListener('input', () => { snapshot(`led${sel.index}`); item.led = picker.value; show(); touch({ inspector: false }); });
        show();
        return section(t('LED colour'),
          h('label.field', h('span', t('Warmth (K) — 2200 candle-warm · 6500 daylight')), kelvin),
          h('label.field', h('span', t('Or a colour (a tinted bulb or shade)')), picker),
          h('div.fields', readout, h('button.btn', { onclick: () => { snapshot(); delete item.led; kelvin.value = 3000; show(); touch({ inspector: false }); } }, t('Default 3000 K'))),
          h('p.note', t('This lamp cannot change colour itself, so pick what its bulb looks like: the 3D view and its tile glow in this colour.')));
      })() : null,
      hidePoweredBy ? null : section(t('Powered by'),
        bind(t('Switch or outlet'), choice([['', t('— none / its own —')],
          ...doc.lights.filter((l) => l.id !== item.id && l.poweredBy !== item.id)
            .sort((a, b) => (['switch', 'outlet'].includes(b.type) ? 1 : 0) - (['switch', 'outlet'].includes(a.type) ? 1 : 0))
            .map((l) => [l.id, `${l.name || l.id} · ${labelFor(FIXTURE_LABELS, l.type)}`])]), {
          get: () => item.poweredBy || '',
          set: (v) => { if (v) item.poweredBy = v; else delete item.poweredBy; },
          event: 'change',
        }),
        h('p.note', ['switch', 'outlet'].includes(item.type)
          ? t('A wall plate. Link it to its Home Assistant switch below to switch it from the dashboard; unlinked, it is a plain switch that only shows which devices it powers. It snaps to the nearest wall of its room.')
          : t('Optional. A device with no smart chip of its own (a plain lamp, a fan, a washer, a fridge) can sit behind a smart plug or a switch either way: link it straight to the plug under “Real device” (its tile and a tap switch the plug), or add an Outlet / Switch item and pick it here (a tap then highlights it). With neither, it is only drawn.'))),
      ['switch', 'outlet', 'ceilingFan', 'fan', 'tv', 'soundbar', 'speaker', 'appliance', 'washer', 'dryer', 'fridge', 'presence', 'bike', 'car', 'vacuum', 'floorFan', 'curtain', 'camera'].includes(item.type) ? null : section(t('What it can do'),
        h('div.checks',
          bind(t('Dimming'), h('input', { type: 'checkbox' }), { ...cap('brightness'), event: 'change' }),
          bind(t('Colour temperature'), h('input', { type: 'checkbox' }), { ...cap('temp'), event: 'change' }),
          bind(t('Colour'), h('input', { type: 'checkbox' }), { ...cap('color'), event: 'change' })),
        h('p.note', t('Leave all three off for a lamp on a plain smart plug: it is then a simple on/off switch.'))),
      hideDeviceLink ? null : links.deviceSection(item, 'light', linkHooks),
      readOnly ? null : remoteSection(item),
      readOnly ? null : followSection(item),
      (readOnly || item.type === 'presence') ? null : confirmSection(item));
    } else if (kind === 'ac') {
      const cabinet = item.type === 'cabinet';
      head(item.name || item.id, t('id: {id}', { id: item.id }));
      nodes.push(section(item.type === 'thermostat' ? t('Thermostat') : t('Air conditioner'),
        bind(t('Name'), text(), prop(item, 'name', '')),
        bind(t('Type'), choice(Object.entries(AC_LABELS)), {
          get: () => item.type || 'ac', set: (v) => setACType(item, v), event: 'change',
        }),
        row(bind(t('Room'), choice(doc.rooms.map((r) => [r.id, r.name || r.id])), { ...prop(item, 'room'), event: 'change' }),
          cabinet ? null : bind(t('Mounted on wall'), choice(labeled(WALLS, WALL_LABELS)), { ...prop(item, 'wall', 'north'), event: 'change' }))),
      section(t('Position, m'),
        row(bind('X', number(), { ...at(item, 'pos', 0), parse: parseNum }), bind('Z', number(), { ...at(item, 'pos', 1), parse: parseNum })),
        row(cabinet ? bind(t('Rotation, °'), number(15), { ...prop(item, 'rot', 0), parse: parseNum })
          : bind(t('Height'), number(), { ...prop(item, 'y', item.type === 'thermostat' ? 1.5 : 2.2), parse: parseNum }),
          bind(t('Min / max °C'), text(), {
            get: () => `${item.min ?? 16}-${item.max ?? 30}`,
            set: ([a, b]) => { item.min = a; item.max = b; },
            parse: (v) => { const m = /^(\d+)\s*-\s*(\d+)$/.exec(v.trim()); return m && +m[1] < +m[2] ? [+m[1], +m[2]] : undefined; },
          })),
        h('p.note', cabinet ? t('Drag to place it on the floor. The arrow shows which way the vent faces.')
          : t('Dragging the unit on the plan snaps it to the nearest wall of its room.'))),
      links.deviceSection(item, 'ac', linkHooks),
      links.sensorSection(item, linkHooks),
      confirmSection(item));
    } else if (kind === 'furniture') {
      const stairs = item.type === 'stairs';
      head(labelFor(FURNITURE_LABELS, item.type), stairs ? t('Up to the floor above') : t('Decoration only'));
      nodes.push(section(TITLES.furniture,
        bind(t('Type'), choice(labeled(FURNITURE_TYPES, FURNITURE_LABELS)), { ...prop(item, 'type'), event: 'change' }),
        row(bind('X', number(), { ...at(item, 'pos', 0), parse: parseNum }), bind('Z', number(), { ...at(item, 'pos', 1), parse: parseNum })),
        row(bind(t('Rotation, °'), number(15), { ...prop(item, 'rot', 0), parse: parseNum }),
          bind(t('Width, m'), number(0.1), { ...optional(item, 'width'), parse: optNum })),
        stairs ? bind(t('Length, m'), number(0.1), { ...optional(item, 'depth'), parse: optNum }) : bind(t('Colour (hex, optional)'), text(), optional(item, 'color')),
        item.type === 'kitchen' ? row(
          bind(t('Show sink'), h('input', { type: 'checkbox' }), { ...prop(item, 'sink', true), event: 'change' }),
          bind(t('Show cooktop and hood'), h('input', { type: 'checkbox' }), { ...prop(item, 'cooktop', true), event: 'change' })) : null,
        h('div.fields',
          h('button.btn', { onclick: () => rotate(90) }, icon('rotateCw', 14, 2.2), t('Turn 90°')),
          h('button.btn', { onclick: duplicate }, icon('duplicate', 14, 2.2), t('Duplicate'))),
        h('p.note', stairs ? t('Stairs climb in the direction of the arrow and reach the floor above; the floor above shows them faintly, to line its landing up.')
          : t('The short line on the plan marks the front. Rotation 0° faces south (towards the bottom of the plan).'))));
    } else if (kind === 'opening') {
      head(labelFor(OPENING_LABELS, item.type || 'door'), t('A gap or a window in a wall'));
      nodes.push(section(t('Opening'),
        bind(t('Type'), choice(Object.entries(OPENING_LABELS)), { ...prop(item, 'type', 'door'), event: 'change' }),
        row(bind(t('From X'), number(), { ...at(item, 'from', 0), parse: parseNum }), bind(t('From Z'), number(), { ...at(item, 'from', 1), parse: parseNum })),
        row(bind(t('To X'), number(), { ...at(item, 'to', 0), parse: parseNum }), bind(t('To Z'), number(), { ...at(item, 'to', 1), parse: parseNum })),
        item.type === 'window' ? row(bind(t('Sill, m'), number(), { ...prop(item, 'sill', 0.85), parse: parseNum }),
          bind(t('Head, m'), number(), { ...prop(item, 'head', 2.1), parse: parseNum })) : null,
        h('p.note', isPhone
          ? t('Drag it along a wall. To turn it, drag it onto a wall that runs the other way: it snaps to that wall and turns with it. Drag the dots at its ends to make it wider. Windows only show on the far walls; the walls facing the camera are cut away.')
          : t('Drag it along a wall. To turn it, drag it onto a wall that runs the other way: it snaps to that wall and turns with it (hold {key} not to snap). Drag the dots at its ends to make it wider. Windows only show on the far walls; the walls facing the camera are cut away.', { key: K.alt }))));
    } else if (kind === 'scene') {
      head(item.name || item.id, t('id: {id}', { id: item.id }));
      item.lights ||= {};
      const rule = (id) => ({
        get: () => (item.lights[id]?.on === true ? 'on' : item.lights[id]?.on === false ? 'off' : ''),
        set: (v) => {
          if (v === '') delete item.lights[id];
          else item.lights[id] = { ...(item.lights[id] || {}), on: v === 'on' };
        },
      });
      const tri = () => choice([['', t('Leave as is')], ['on', t('On')], ['off', t('Off')]]);
      nodes.push(section(t('Scene'),
        row(bind(t('Name'), text(), prop(item, 'name', '')), bind(t('Icon'), choice(SCENE_ICONS), { ...prop(item, 'icon', 'sun'), event: 'change' })),
        bind(t('On/off button'), h('input', { type: 'checkbox' }), {
          get: () => item.toggle === true,
          set: (v) => { if (v) item.toggle = true; else delete item.toggle; },
          event: 'change',
        }),
        h('p.note', item.toggle
          ? t('A tap turns on the lights set to On; the next tap, while any of them is on, turns them off again.')
          : t('Tick it for a room button: one tap on, the next tap off.'))),
      section(TITLES.light,
        bind(t('All lights (default)'), tri(), { ...rule('*'), event: 'change' }),
        doc.lights.map((l) => bind(`${l.name} · ${roomName(l.room)}`, tri(), { ...rule(l.id), event: 'change' })),
        h('p.note', t('Brightness, temperature and colour per light are kept from the plan file; edit them there for fine control.'))),
      section(TITLES.ac,
        bind(t('All ACs'), choice([['', t('Leave as is')], ['off', t('Turn off')], ['on', t('Turn on')]]), {
          get: () => (item.acs?.['*']?.on === true ? 'on' : item.acs?.['*']?.on === false ? 'off' : ''),
          set: (v) => { item.acs ||= {}; if (v === '') delete item.acs['*']; else item.acs['*'] = { on: v === 'on' }; },
          event: 'change',
        })));
    }
    const key = `${sel.kind}:${sel.index ?? sel.service ?? sel.id ?? ''}`;
    const same = key === inspector.dataset.key;
    const top = same ? inspector.scrollTop : 0;
    // A refresh of the same screen (devices arriving) keeps the field being typed in.
    const fields = () => [...inspector.querySelectorAll('input, select, textarea')];
    const focused = same ? fields().indexOf(document.activeElement) : -1;
    const caret = focused >= 0 ? [document.activeElement.selectionStart, document.activeElement.selectionEnd] : null;
    inspector.dataset.key = key;
    inspector.replaceChildren(...nodes.flat(2).filter(Boolean));
    inspector.scrollTop = top;
    if (focused >= 0) {
      const el = fields()[focused];
      el?.focus();
      try { if (caret?.[0] != null) el.setSelectionRange(caret[0], caret[1]); } catch { /* not a text field */ }
    }
  }

  /* ---------- Smart Life ---------- */

  let loginTimer = 0;
  function stopLoginPolling() { clearInterval(loginTimer); loginTimer = 0; }

  async function fetchDevices() {
    tuya.busy = true; tuya.error = null;
    if (sel.kind === 'service') renderInspector();
    try {
      tuya.devices = (await call('tuya.devices')).devices;
    } catch (e) {
      tuya.error = e.message;
      tuya.devices = null;
    }
    tuya.busy = false;
    renderSidebar();
    if (sel.kind === 'service') renderInspector();
  }

  function deviceList() {
    if (tuya.busy) return h('p.note', t('Talking to Smart Life…'));
    if (tuya.error) return h('p.note.bad', t('Could not fetch devices: {error}', { error: tuya.error }));
    if (!tuya.devices) return null;
    if (!tuya.devices.length) return h('p.note.bad', t('Connected, but this account has no devices yet.'));
    const used = new Map([...doc.lights, ...doc.acs].filter((d) => d.tuya?.deviceId).map((d) => [d.tuya.deviceId, d.name]));
    return h('div.devices-list', h('h3', tn(tuya.devices.length, '{n} device in your account', '{n} devices in your account')), tuya.devices.map((d) => h('div.device',
      h(`span.dot${d.online ? '.on' : ''}`),
      h('div', h('b', d.name), h('span', `${d.product || d.category || t('Device')} · ${d.codes.join(', ') || t('No functions reported')}`)),
      used.has(d.id) ? h('span.pill.on', used.get(d.id)) : null)));
  }

  function tuyaPanel() {
    const nodes = [];
    if (!isNative) nodes.push(h('p.note.bad', t('Connecting works inside the House Control app (this is the browser preview).')));

    if (tuya.account.connected) {
      nodes.push(section(t('Smart Life account'),
        h('div.device', h('span.dot.on'), h('div', h('b', tuya.account.account || t('Signed in')), h('span', t('User Code {code}', { code: tuya.account.userCode })))),
        h('div.fields',
          h('button.btn', { onclick: fetchDevices }, t('Refresh devices')),
          h('button.btn', { onclick: async () => {
            stopLoginPolling();
            tuya.account = await call('smartlife.signOut');
            tuya.devices = null; tuya.qr = null;
            renderSidebar(); renderInspector();
            smartLifeChanged();
          } }, t('Sign out'))),
        h('p.note', t('Pick a lamp or an AC on the plan, choose its device under “Smart Life device”, then press “Save & apply”.'))),
      deviceList());
      if (!tuya.devices && !tuya.busy && !tuya.error && isNative) setTimeout(fetchDevices, 0);
    } else {
      const codeInput = text();
      codeInput.value = tuya.account.userCode || '';
      codeInput.placeholder = t('e.g. {code}', { code: 'aB12cD3' });
      const message = h('p.note');
      const qrBox = h('div.qr');
      const start = async () => {
        stopLoginPolling();
        message.className = 'note';
        message.textContent = t('Requesting a login code…');
        qrBox.replaceChildren();
        try {
          const userCode = codeInput.value.trim();
          const { token, qr } = await call('smartlife.begin', { userCode });
          qrBox.replaceChildren(h('img', { src: qr, alt: t('Smart Life login QR code'), width: 220, height: 220 }));
          message.textContent = t('Scan this code with the Smart Life app (the scan icon on the Home tab) and confirm the login. Waiting…');
          let tries = 0;
          loginTimer = setInterval(async () => {
            if (++tries > 90) { stopLoginPolling(); message.className = 'note bad'; message.textContent = t('The code expired. Press “Show QR code” again.'); return; }
            const r = await call('smartlife.poll', { token, userCode }).catch(() => null);
            if (!r?.connected) return;
            stopLoginPolling();
            tuya.account = r.info;
            renderSidebar();
            renderInspector();
            smartLifeChanged();
          }, 2000);
        } catch (e) {
          message.className = 'note bad';
          message.textContent = t('Could not request a login code: {error}', { error: e.message });
        }
      };
      nodes.push(section(t('Sign in with the Smart Life app'),
        h('ol.steps',
          h('li', t('In the Smart Life app open Me → ⚙ Settings → Account and Security and copy the User Code at the bottom.')),
          h('li', t('Type it here and press “Show QR code”.')),
          h('li', t('Scan the code with the Smart Life app and confirm.'))),
        h('label.field', h('span', t('User Code')), codeInput),
        h('button.btn.primary.wide', { onclick: start, disabled: !isNative }, t('Show QR code')),
        qrBox, message,
        h('p.note', t('Free and needs no Tuya developer account: this is the same sign-in the Home Assistant integration uses. The session is stored only on this Mac.'))));
    }

    // The developer-project route stays available for those who already have one.
    const idInput = text();
    idInput.value = tuya.info.accessId || '';
    idInput.placeholder = t('Access ID / Client ID');
    const secretInput = h('input', { type: 'password', autocomplete: 'off' });
    secretInput.placeholder = tuya.info.hasSecret ? t('•••••••• (saved — leave empty to keep)') : t('Access Secret / Client Secret');
    const region = choice(REGIONS.map(([id, label]) => [id, `${label} (${id})`]));
    region.value = tuya.info.region || 'eu';
    const saveCloud = async () => {
      try {
        tuya.info = await call('tuya.save', { accessId: idInput.value, accessSecret: secretInput.value, region: region.value });
        renderSidebar();
        smartLifeChanged();
        if (tuya.info.configured) await fetchDevices(); else renderInspector();
      } catch (e) { toast(t('Could not save Tuya Cloud settings: {error}', { error: e.message }), true); }
    };
    nodes.push(h('details.advanced', h('summary', t('Advanced: Tuya Cloud project instead')),
      h('p.note', t('Only if you already have a project on platform.tuya.com with your app account linked. The QR sign-in above takes priority when both are set.')),
      h('label.field', h('span', t('Access ID')), idInput),
      h('label.field', h('span', t('Access Secret')), secretInput),
      h('label.field', h('span', t('Data center')), region),
      h('button.btn.wide', { onclick: saveCloud, disabled: !isNative }, t('Save & fetch devices')),
      tuya.account.connected ? null : deviceList()));
    return nodes;
  }

  /* ---------- file actions ---------- */

  // house3d: turns the ticked parts of a scan proposal into plan edits.
  function applyProposal() {
    if (!proposal) return;
    snapshot();
    let n = 0;
    const r2 = (p) => p.map((v) => fix(round(v, 0.05)));
    for (const m of proposal.moves.filter((x) => x.take)) {
      const list = m.kind === 'furniture' ? doc.furniture : m.kind === 'ac' ? doc.acs : doc.lights;
      const it = m.kind === 'furniture' ? list[m.index] : list.find((x) => x.id === m.id);
      if (it) { it.pos = r2(m.to); n++; }
    }
    const LAMP = { floor: 'floor', pendant: 'pendant', table: 'table', spots: 'spots', ceilingFan: 'ceilingFan' };
    for (const a of proposal.adds.filter((x) => x.take)) {
      const pos = r2(a.pos);
      if (['switch', 'outlet', 'speaker'].includes(a.cat) || LAMP[a.cat]) {
        doc.lights.push({ id: uniqueId(`${proposal.room}.${a.cat}`), name: `New ${a.cat}`, room: proposal.room, type: LAMP[a.cat] || a.cat, pos, capabilities: [] });
      } else if (a.cat === 'thermostat') {
        doc.acs.push({ id: uniqueId(`${proposal.room}.thermostat`), name: 'Thermostat', type: 'thermostat', room: proposal.room, wall: 'north', pos, y: 1.5 });
      } else if (FURNITURE_TYPES.includes(a.cat)) {
        doc.furniture.push(stamp({ type: a.cat, pos, rot: 0 }));
      } else continue;
      n++;
    }
    for (const x of [...proposal.moves, ...proposal.adds]) x.take = false;
    touch();
    toast(tn(n, 'Applied {n} change — check the plan, then “Save & apply”', 'Applied {n} changes — check the plan, then “Save & apply”'));
  }

  async function save() {
    flushTyping();
    validate(); // validation waits for a pause in typing or the end of a drag: never save on a stale one
    if (!valid) return;
    if (standaloneInfo() && standaloneInfo() !== loadedFrom) {
      toast(t('Reopen the editor to load the connected server’s plan before saving. Export any edits you want to keep.'), true);
      return;
    }
    if (!isNative && !canCommand()) {
      download();
      toast(t('Browser preview: the plan was downloaded instead of applied'));
      return;
    }
    try {
      await call('savePlan', { config: doc });
      dirty = false;
      validate();
      haptic('success');
      toast(canCommand() ? t('Saved to Home Assistant') : isPhone ? t('Saved') : t('Saved — the menu bar panel now shows this home'));
    } catch (e) {
      toast(t('Could not save the plan: {error}', { error: e.message }), true);
    }
  }

  function download() {
    const a = h('a', { href: URL.createObjectURL(new Blob([JSON.stringify(doc, null, 2)], { type: 'application/json' })), download: `${slug(doc.name)}.json` });
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  async function exportPlan() {
    if (!isNative) { download(); return; }
    try {
      const r = await call('exportPlan', { config: doc });
      if (r.ok) toast(t('Plan exported'));
    } catch (e) { toast(t('Could not export the plan: {error}', { error: e.message }), true); }
  }

  async function importPlan() {
    const load = (json) => {
      try {
        normalize(structuredClone(json), { strict: true });
      } catch (e) {
        toast(t('Not a valid plan: {error}', { error: e.message }), true);
        return;
      }
      snapshot();
      doc = json;
      for (const key of Object.values(KEYS)) doc[key] ||= [];
      nameInput.value = doc.name || t('Home');
      sel = { kind: 'home' };
      checkLevel();
      view = null;
      touch();
      toast(t('Plan imported — review it and press “Save & apply”'));
    };
    if (isNative) {
      try {
        const r = await call('importPlan');
        if (r.config) load(r.config);
      } catch (e) { toast(t('Could not import the plan: {error}', { error: e.message }), true); }
      return;
    }
    const input = h('input', { type: 'file', accept: 'application/json,.json' });
    input.addEventListener('change', async () => {
      try { load(JSON.parse(await input.files[0].text())); } catch (e) { toast(t('Could not read the file: {error}', { error: e.message }), true); }
    });
    input.click();
  }

  /* ---------- keyboard ---------- */

  window.addEventListener('keydown', (ev) => {
    const typing = /^(INPUT|SELECT|TEXTAREA)$/.test(document.activeElement?.tagName || '');
    const cmd = ev.metaKey || ev.ctrlKey;
    const key = ev.key.toLowerCase();
    if (cmd && key === 'z' && !typing) {
      ev.preventDefault();
      if (ev.shiftKey) stepHistory(redo, undo); else stepHistory(undo, redo);
    } else if (cmd && key === 'y' && !typing) {
      ev.preventDefault();
      stepHistory(redo, undo);
    } else if (ev.key === 'Alt' && !typing) {
      ev.preventDefault(); // Windows: Alt (no snapping) must not open the browser's menu
    } else if (cmd && key === 's') {
      ev.preventDefault();
      save();
    } else if (typing) {
      // the field gets the key
    } else if (cmd && key === 'd') {
      ev.preventDefault();
      duplicate();
    } else if (cmd && (key === '0' || key === '=' || key === '+' || key === '-')) {
      ev.preventDefault();
      if (key === '0') reveal(); else zoomBy(key === '-' ? 1 / 1.35 : 1.35);
    } else if (ev.code === 'Space' && !isPhone) {
      ev.preventDefault();
      spaceHeld = true;
      plan.classList.add('can-pan');
    } else if (ev.key === 'Escape') {
      if (sel.kind !== 'home') select({ kind: 'home' });
    } else if (key === 'r' && !cmd) {
      rotate(ev.shiftKey ? 15 : 90);
    } else if (ev.key === 'PageUp' || ev.key === 'PageDown') {
      ev.preventDefault();
      const list = levelList();
      const next = list[list.findIndex((l) => l.id === level) + (ev.key === 'PageUp' ? 1 : -1)];
      if (next) setLevel(next.id);
    } else if ((ev.key === 'Backspace' || ev.key === 'Delete') && sel.index != null) {
      ev.preventDefault();
      remove(sel.kind, sel.index);
    } else if (ev.key.startsWith('Arrow') && sel.index != null) {
      const item = doc[KEYS[sel.kind]][sel.index];
      const targets = item.from ? [item.from, item.to] : [item.pos || item.rect].filter(Boolean);
      if (!targets.length) return;
      ev.preventDefault();
      const stepSize = ev.shiftKey ? 0.5 : 0.05;
      snapshot(`nudge${sel.kind}${sel.index}`);
      for (const target of targets) {
        if (ev.key === 'ArrowLeft') target[0] = fix(target[0] - stepSize);
        if (ev.key === 'ArrowRight') target[0] = fix(target[0] + stepSize);
        if (ev.key === 'ArrowUp') target[1] = fix(target[1] - stepSize);
        if (ev.key === 'ArrowDown') target[1] = fix(target[1] + stepSize);
      }
      touch();
    }
  });

  /* ---------- iPhone ---------- */

  // The plan fills the screen; a bar on top (close, name, undo, save), tools at the bottom
  // (add, items, 3D, home) and the inspector as a sheet that rises when something is picked.
  function buildPhoneLayout() {
    const canvas = h('main.canvas');
    const sheet = h('section.p-sheet', { 'aria-label': t('Details') });
    const grip = h('div.p-grip', { role: 'button', 'aria-label': t('Resize details') }, h('span'));
    const scrim = h('div.p-scrim');
    const listSheet = h('section.p-modal', { 'aria-label': t('Items') });
    const addSheet = h('section.p-modal.p-add', { 'aria-label': t('Add') });
    const confirmSheet = h('section.p-modal.p-confirm', { 'aria-label': t('Unsaved changes') });
    const undoBtn = h('button.p-icon', { 'aria-label': t('Undo'), onclick: () => { stepHistory(undo, redo); haptic('light'); } }, icon('undo', 19, 2.1));
    const redoBtn = h('button.p-icon', { 'aria-label': t('Redo'), onclick: () => { stepHistory(redo, undo); haptic('light'); } }, icon('redo', 19, 2.1));
    const doneBtn = h('button.p-save', { onclick: () => (dirty ? save() : close()) });
    const issue = h('div.p-issue');
    const fitBtn = h('button.p-float', { 'aria-label': t('Show the whole floor'), onclick: () => { reveal(); haptic('light'); } }, icon('fit', 18, 2));
    const tool = (name, label, onclick) => h('button.p-tool', { onclick }, icon(name, 22, 1.9), h('span', label));
    const view3d = tool('box', t('3D'), () => setShow3D(!ui.show3D));
    const tools = h('nav.p-tools',
      tool('plus', t('Add'), () => openModal(addSheet)),
      tool('list', t('Items'), () => openModal(listSheet)),
      view3d,
      tool('home', t('Home'), () => { select({ kind: 'home' }); setSheet('full'); }));

    nameInput.setAttribute('enterkeyhint', 'done');
    nameInput.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') nameInput.blur(); });
    sidebar.classList.add('p-list');
    listSheet.append(h('div.p-modal-head', h('b', t('Items')), h('button.p-text', { onclick: closeModals }, t('Done'))), sidebar);
    const addables = [
      ...addable(),
      ['level', 'layers', t('Floor'), () => addLevel()],
      ['scene', 'sparkles', t('Scene'), () => add('scene')],
    ];
    addSheet.append(h('div.p-modal-head', h('b', t('Add to the plan')), h('button.p-text', { onclick: closeModals }, t('Cancel'))),
      h('div.p-add-grid', addables.map(([, name, label, run]) => h('button.p-add-item', {
        onclick: () => { closeModals(); run(); haptic('light'); if (sel.kind !== 'level') setSheet('peek'); else setSheet('full'); },
      }, icon(name, 24, 1.8), h('span', label)))));
    confirmSheet.append(h('div.p-modal-head', h('b', t('Unsaved changes'))),
      h('p.note', canCommand() ? t('Save the plan to Home Assistant before closing?')
        : isNative ? t('Save them before closing? Saved plans reach your paired computer too.') : t('Download a copy of the plan before closing?')),
      h('div.p-confirm-actions',
        h('button.btn.primary.wide', { onclick: async () => { closeModals(); await save(); if (!dirty) close(); } }, t('Save and close')),
        h('button.btn.wide.danger', { onclick: () => { closeModals(); dirty = false; close(); } }, t('Discard changes')),
        h('button.btn.wide', { onclick: closeModals }, t('Keep editing'))));

    sheet.append(grip, inspector);
    canvas.append(plan, levelBar, emptyCard, h('div.p-preview', previewHost, previewToggle), issue, fitBtn, hint);
    const shell = h('div.editor.phone',
      h('header.p-bar', h('button.p-icon', { 'aria-label': t('Close'), onclick: requestClose }, icon('close', 20, 2.2)),
        nameInput, undoBtn, redoBtn, doneBtn),
      canvas, tools, scrim, sheet, listSheet, addSheet, confirmSheet, toastEl);
    root.replaceChildren(shell);

    /* sheet: closed, peek (the bottom part of the screen) or full */
    function setSheet(next) {
      ui.sheet = next;
      sheet.dataset.state = next;
      shell.dataset.sheet = next;
      sheet.style.height = '';
      document.activeElement?.blur?.();
    }
    let gripDrag = null;
    // Docked beside the plan on a wide screen (editor.css), the details have no height to drag.
    const docked = matchMedia('(min-width: 720px) and (min-aspect-ratio: 23/20)');
    const startGrip = (ev) => {
      if (docked.matches || ev.target.closest('button, input, select, textarea, a')) return;
      gripDrag = { y: ev.clientY, h: sheet.getBoundingClientRect().height, id: ev.pointerId, moved: false };
    };
    grip.addEventListener('pointerdown', startGrip);
    inspector.addEventListener('pointerdown', (ev) => { if (ev.target.closest('.insp-head')) startGrip(ev); });
    window.addEventListener('pointermove', (ev) => {
      if (!gripDrag || ev.pointerId !== gripDrag.id) return;
      const dy = ev.clientY - gripDrag.y;
      if (!gripDrag.moved && Math.abs(dy) < 6) return;
      gripDrag.moved = true;
      sheet.classList.add('dragging');
      sheet.style.height = `${Math.max(80, gripDrag.h - dy)}px`;
    });
    const endGrip = (ev) => {
      if (!gripDrag || ev.pointerId !== gripDrag.id) return;
      const { moved, h: from } = gripDrag;
      gripDrag = null;
      sheet.classList.remove('dragging');
      if (!moved) { if (ev.target.closest('.p-grip')) setSheet(ui.sheet === 'full' ? 'peek' : 'full'); return; }
      const now = sheet.getBoundingClientRect().height;
      const screen = window.innerHeight;
      if (now < Math.min(from, screen * 0.42) * 0.7) closeSheet();
      else setSheet(now > screen * 0.62 ? 'full' : 'peek');
    };
    window.addEventListener('pointerup', endGrip);
    window.addEventListener('pointercancel', endGrip);

    function closeSheet() {
      setSheet('closed');
      if (sel.kind !== 'home') { sel = { kind: 'home' }; renderSidebar(); renderPlan(); renderInspector(); }
    }

    function openModal(el) {
      closeModals();
      if (el === listSheet) renderSidebar();
      el.classList.add('open');
      scrim.classList.add('open');
      haptic('light');
    }
    function closeModals() {
      for (const el of [listSheet, addSheet, confirmSheet]) el.classList.remove('open');
      scrim.classList.remove('open');
    }
    scrim.addEventListener('click', closeModals);

    function requestClose() {
      if (dirty) openModal(confirmSheet); else close();
    }
    function close() { closeEditor(); }

    function setShow3D(on) {
      ui.show3D = on;
      canvas.classList.toggle('show-3d', on);
      view3d.replaceChildren(icon(on ? 'map' : 'box', 22, 1.9), h('span', on ? t('Plan') : t('3D')));
      schedulePreview(0);
      haptic('light');
    }

    // One finger on what is selected drags it; anywhere else it pans, and a tap picks.
    // Two fingers pinch to zoom.
    const fingers = new Map();
    let gesture = null;
    const spread = () => { const [a, b] = [...fingers.values()]; return Math.hypot(a.x - b.x, a.y - b.y); };
    const middle = () => { const [a, b] = [...fingers.values()]; return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }; };

    plan.addEventListener('pointerdown', (ev) => {
      // A first finger starts afresh: a gesture the system took over (a back swipe) never ended here.
      if (ev.isPrimary && (fingers.size || gesture)) {
        fingers.clear();
        gesture = null;
        if (drag) endDrag();
      }
      plan.setPointerCapture(ev.pointerId);
      fingers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
      if (fingers.size === 2) {
        // A second finger while the first holds a rotatable item: twist it.
        if (gesture?.type === 'drag' && drag && canRotate(drag.kind, drag.index)) {
          const [a, b] = [...fingers.values()];
          startTwist(a, b);
          gesture = { type: 'twist' };
          return;
        }
        if (drag) endDrag();
        const rect = plan.getBoundingClientRect();
        const v = box();
        const mid = middle();
        gesture = { type: 'pinch', d0: spread(), v0: v, at: { x: v.x + (mid.x - rect.left) * v.w / rect.width, y: v.y + (mid.y - rect.top) * v.h / rect.height } };
        return;
      }
      if (fingers.size > 2) return;
      const el = ev.target.closest('[data-kind]');
      const kind = el?.dataset.kind;
      const index = Number(el?.dataset.index);
      // A selected room is grabbed anywhere inside it, even over its furniture and lamps.
      const room = sel.kind === 'room' && doc.rooms[sel.index];
      const [px, pz] = planPoint(ev);
      const inRoom = room && px >= room.rect[0] && px <= room.rect[0] + room.rect[2] && pz >= room.rect[1] && pz <= room.rect[1] + room.rect[3];
      // house3d: the rotate handle (one finger or the mouse): turns the item around its centre
      if (kind === 'rothandle') {
        const target = el.dataset.target;
        const index = Number(el.dataset.index);
        const item = doc[KEYS[target]][index];
        const [px, pz] = planPoint(ev);
        drag = { kind: 'rotate', target, index, moved: false, rot0: item.rot || 0, a0: Math.atan2(pz - item.pos[1], px - item.pos[0]) };
        if (!view) view = fitBox();
        gesture = { type: 'drag' };
        return;
      }
      const handle = kind === 'resize' || kind === 'oend';
      if (handle || (kind && kind !== 'none' && isSel(kind, index)) || (inRoom && kind !== 'light' && kind !== 'ac')) {
        const what = handle || isSel(kind, index) ? [kind, index] : ['room', sel.index];
        // The view holds still while something is dragged past the plan's edge.
        if (!view) view = fitBox();
        startDrag(what[0], what[1], ev, el?.dataset.handle);
        gesture = { type: 'drag' };
        return;
      }
      gesture = { type: 'pan', x: ev.clientX, y: ev.clientY, v0: box(), moved: false, kind, index };
    });

    plan.addEventListener('pointermove', (ev) => {
      if (!fingers.has(ev.pointerId)) return;
      fingers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
      if (!gesture) return;
      if (gesture.type === 'drag') { moveDrag(ev); return; }
      if (gesture.type === 'twist') {
        if (fingers.size === 2 && drag?.kind === 'twist') { const [a, b] = [...fingers.values()]; moveTwist(a, b); }
        return;
      }
      const rect = plan.getBoundingClientRect();
      if (gesture.type === 'pinch' && fingers.size === 2) {
        const fit = fitBox();
        const w = clamp(gesture.v0.w * gesture.d0 / Math.max(1, spread()), 1.6, Math.max(fit.w * 2.5, 24));
        const hh = w * rect.height / rect.width;
        const mid = middle();
        view = { x: gesture.at.x - (mid.x - rect.left) * w / rect.width, y: gesture.at.y - (mid.y - rect.top) * hh / rect.height, w, h: hh };
        applyView();
      } else if (gesture.type === 'pan') {
        const dx = ev.clientX - gesture.x;
        const dy = ev.clientY - gesture.y;
        if (!gesture.moved && Math.hypot(dx, dy) < 8) return;
        gesture.moved = true;
        const v = gesture.v0;
        view = { ...v, x: v.x - dx * v.w / rect.width, y: v.y - dy * v.h / rect.height };
        applyView();
      }
    });

    const lift = (ev) => {
      if (!fingers.delete(ev.pointerId)) return;
      if (!gesture) return;
      if (gesture.type === 'drag') {
        // A tap on what is already selected (just added, say) brings up its details.
        const tapped = ev.type === 'pointerup' && drag && !drag.moved && drag.kind !== 'resize' && drag.kind !== 'oend';
        endDrag();
        gesture = null;
        if (tapped && ui.sheet === 'closed') { haptic('light'); setSheet('peek'); }
        return;
      }
      if (gesture.type === 'twist') {
        // the twist ends with either finger; the one left down does nothing until it lifts
        if (drag) endDrag();
        gesture = fingers.size ? { type: 'done' } : null;
        return;
      }
      if (gesture.type === 'pinch') {
        // One finger stays down: it carries on panning from here.
        const [rest] = [...fingers.values()];
        gesture = rest ? { type: 'pan', x: rest.x, y: rest.y, v0: box(), moved: true } : null;
        return;
      }
      if (gesture.type === 'pan' && !gesture.moved && ev.type === 'pointerup') {
        const { kind, index } = gesture;
        if (kind && kind !== 'none' && kind !== 'resize' && kind !== 'oend') { haptic('light'); select({ kind, index }); }
        else if (ui.sheet !== 'closed') closeSheet();
      }
      gesture = null;
    };
    plan.addEventListener('pointerup', lift);
    plan.addEventListener('pointercancel', lift);

    const ui = {
      sheet: 'closed',
      show3D: false,
      // Something was picked (on the plan, in the list, in 3D): its details come up.
      selected(next) {
        closeModals();
        if (next.kind === 'connections' || next.kind === 'service' || next.kind === 'level') setSheet('full');
        else if (next.kind !== 'home' && ui.sheet === 'closed') setSheet('peek');
      },
      headActions() {
        const nodes = [];
        if (sel.kind === 'furniture' || (sel.kind === 'light' && doc.lights[sel.index]?.type === 'strip')) {
          nodes.push(h('button.p-icon', { 'aria-label': t('Turn 90°'), onclick: () => { haptic('light'); rotate(90); } }, icon('rotateCw', 18, 2)));
        }
        if (sel.index != null) {
          nodes.push(h('button.p-icon', { 'aria-label': t('Duplicate'), onclick: () => { haptic('light'); duplicate(); } }, icon('duplicate', 18, 2)));
          nodes.push(h('button.p-icon.danger', {
            'aria-label': t('Remove'), onclick: () => { haptic('medium'); remove(sel.kind, sel.index); setSheet('closed'); },
          }, icon('trash', 18, 2)));
        }
        nodes.push(h('button.p-icon', { 'aria-label': t('Close details'), onclick: closeSheet }, icon('down', 20, 2.2)));
        return h('div.p-head-actions', nodes);
      },
      refresh() {
        doneBtn.textContent = dirty ? t('Save') : t('Done');
        doneBtn.classList.toggle('primary', dirty);
        doneBtn.disabled = dirty && !valid;
        undoBtn.disabled = !undo.length;
        redoBtn.disabled = !redo.length;
        issue.textContent = valid ? '' : status.textContent;
        issue.classList.toggle('show', !valid);
      },
    };
    setSheet(sel.kind === 'connections' || sel.kind === 'service' ? 'full' : 'closed');
    phone = ui;
  }

  renderSidebar();
  renderPlan();
  renderInspector();
  validate();
  dirty = false;
  validate();
  schedulePreview(0);
  incoming.openSection = (at) => select(sectionSel(at));
  // A plan saved on the other device (the Mac, or the paired iPhone) while this editor is open.
  incoming.planArrived = (config, from) => {
    if (dirty) {
      toast(t('{device} saved a newer plan. Saving here replaces it.', { device: from || t('Your other device') }), true);
      return;
    }
    doc = structuredClone(config);
    for (const key of Object.values(KEYS)) doc[key] ||= [];
    nameInput.value = doc.name || t('Home');
    checkLevel();
    if (sel.index != null && !doc[KEYS[sel.kind]]?.[sel.index]) sel = { kind: 'home' };
    if (sel.kind === 'level' && !levelList().some((l) => l.id === sel.id)) sel = { kind: 'home' };
    touch();
    dirty = false;
    validate();
    toast(t('Updated from {device}', { device: from || t('your other device') }));
  };

  window.__editor = { get doc() { return doc; }, select, tuya, links, phone };
  post('ready');
}
