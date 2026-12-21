// house3d: full screen inside Home Assistant, per device.
//
// House 3D is framed by Home Assistant on the same origin, so it can reach into the frontend's
// DOM (as the HACS "kiosk-mode" plugin does) and hide the top bar and the sidebar while it is open.
// The choice is remembered in this device's storage only, so it applies on the phone or tablet
// where it was switched on and nowhere else. Leaving House 3D puts everything back.

const KEY = 'house3d:kiosk';
const STYLE_ID = 'house3d-kiosk';
const FIT_STYLE_ID = 'house3d-iframe-fit';

// Let the built-in ha-panel-iframe extend all the way to the bottom edge (House 3D handles its
// own safe-area-inset-bottom padding inside the scrollable device list and sheets).
const SUBPAGE_FIT_CSS = `
  .content {
    height: calc(100% - 1px - var(--header-height, 0px) - var(--safe-area-inset-top, 0px)) !important;
    padding-bottom: 0px !important;
  }
`;

// HA 2026.9+ reserves the sidebar with --ha-sidebar-width (56px collapsed, 256px expanded) on
// home-assistant-main's :host, used by ha-drawer's .sidebar-shell width and .app-content padding;
// older versions used --mdc-drawer-width. Both are zeroed.
const MAIN_CSS = `
  :host { --ha-sidebar-width: 0px !important; --ha-top-app-bar-width: 100% !important;
          --mdc-drawer-width: 0px !important; --mdc-top-app-bar-width: 100% !important; }
  ha-sidebar { display: none !important; }
  ha-drawer { --ha-sidebar-width: 0px !important; --mdc-drawer-width: 0px !important; }
  partial-panel-resolver { --ha-top-app-bar-width: 100% !important; --mdc-top-app-bar-width: 100% !important; }
`;
const ROOT_CSS = `
  :host { --header-height: 0px !important; }
  .header, app-header, ha-app-layout > app-header, .toolbar { display: none !important; }
  #view, hui-view-container { padding-top: 0 !important; min-height: 100vh !important; }
`;
const IFRAME_PANEL_CSS = `
  :host { --header-height: 0px !important; }
  .toolbar, app-toolbar, .header, header { display: none !important; }
  iframe { height: 100% !important; top: 0 !important; }
`;
const TOP_BAR_CSS = `
  .toolbar, header, .mdc-top-app-bar { display: none !important; }
  .mdc-top-app-bar--fixed-adjust { padding-top: 0 !important; }
  .content { height: 100% !important; padding-bottom: 0px !important; }
`;

// The shadow roots to style: home-assistant-main (sidebar) and either hui-root (Lovelace dashboard)
// or ha-panel-iframe (built-in iframe panel registered by the House 3D integration).
function roots() {
  try {
    const ha = window.parent !== window && window.parent.document.querySelector('home-assistant');
    const main = ha?.shadowRoot?.querySelector('home-assistant-main')?.shadowRoot;
    const lovelace = main?.querySelector('ha-panel-lovelace');
    const root = lovelace?.shadowRoot?.querySelector('hui-root')?.shadowRoot;
    const iframePanel = main?.querySelector('ha-panel-iframe')?.shadowRoot;
    const topBar = iframePanel?.querySelector('ha-top-app-bar-fixed, hass-subpage')?.shadowRoot;
    return { main, root, iframePanel, topBar };
  } catch {
    return {}; // not framed by Home Assistant (or another origin)
  }
}

function inject(shadow, css, id = STYLE_ID) {
  if (!shadow || shadow.getElementById(id)) return Boolean(shadow);
  const style = document.createElement('style');
  style.id = id;
  style.textContent = css;
  shadow.appendChild(style);
  return true;
}

function remove(shadow, id = STYLE_ID) {
  shadow?.getElementById(id)?.remove();
}

/** Extends HA's built-in ha-panel-iframe to the bottom edge (removes grey safe-area band). */
export function fitIframeHost() {
  const { topBar } = roots();
  return inject(topBar, SUBPAGE_FIT_CSS, FIT_STYLE_ID);
}

export function clearIframeHost() {
  const { topBar } = roots();
  remove(topBar, FIT_STYLE_ID);
}

export const kioskWanted = () => {
  try { return localStorage.getItem(KEY) === '1'; } catch { return false; }
};

/** Hides Home Assistant's bars. Returns false when they could not be found (another HA layout). */
export function applyKiosk() {
  const { main, root, iframePanel, topBar } = roots();
  const a = inject(main, MAIN_CSS);
  const b = root ? inject(root, ROOT_CSS) : inject(iframePanel, IFRAME_PANEL_CSS);
  if (topBar) inject(topBar, TOP_BAR_CSS);
  return a && b;
}

export function clearKiosk() {
  const { main, root, iframePanel, topBar } = roots();
  remove(main);
  remove(root);
  remove(iframePanel);
  remove(topBar);
}

// The app / browser full screen (status and navigation bars) needs a tap: only from the button.
function requestFull() {
  try {
    const el = window.parent.document.documentElement;
    if (!window.parent.document.fullscreenElement) el.requestFullscreen?.({ navigationUI: 'hide' })?.catch?.(() => {});
  } catch { /* not allowed here */ }
}
function exitFull() {
  try { if (window.parent.document.fullscreenElement) window.parent.document.exitFullscreen?.()?.catch?.(() => {}); } catch { /* */ }
}

/** Switches full screen on or off for this device; says whether the bars could be hidden. */
export function toggleKiosk() {
  const on = !kioskWanted();
  try { if (on) localStorage.setItem(KEY, '1'); else localStorage.removeItem(KEY); } catch { /* private mode */ }
  if (on) { requestFull(); return { on, ok: applyKiosk() }; }
  clearKiosk();
  exitFull();
  return { on, ok: true };
}

/** At start: fit the built-in iframe host to the bottom edge, re-apply Kiosk if chosen, and clean up on leave. */
export function initKiosk() {
  if (!fitIframeHost()) {
    let f = 0;
    const ft = setInterval(() => { if (fitIframeHost() || ++f > 20) clearInterval(ft); }, 250);
  }
  if (kioskWanted()) {
    // the dashboard may still be rendering: try a few times
    let n = 0;
    const t = setInterval(() => { if (applyKiosk() || ++n > 20) clearInterval(t); }, 250);
  }
  window.addEventListener('pagehide', () => { clearKiosk(); clearIframeHost(); });
}
