// Standalone browser adapter for the subset of the HA frontend used by House 3D.
const TIMEOUT = 8000;

export function haOrigin(address, pageProtocol) {
  let url;
  try { url = new URL(address.trim()); } catch { throw new Error('Enter a full Home Assistant URL, including http:// or https://.'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash || url.pathname !== '/') {
    throw new Error('Enter only the Home Assistant origin, without a path, credentials or URL parameters.');
  }
  if (pageProtocol === 'https:' && url.protocol !== 'https:') throw new Error('An HTTPS page requires an HTTPS Home Assistant address.');
  return url.origin;
}

function openSocket(url, token) {
  const ws = new WebSocket(url);
  const pending = new Map();
  let nextId = 0;
  let readyResolve, readyReject;
  const ready = new Promise((resolve, reject) => { readyResolve = resolve; readyReject = reject; });
  const authTimer = setTimeout(() => close(new Error('Home Assistant WebSocket authentication timed out.')), TIMEOUT);

  function close(error = new Error('Home Assistant WebSocket disconnected.')) {
    clearTimeout(authTimer);
    readyReject(error);
    for (const { finish } of pending.values()) finish(error);
    ws.close();
  }

  ws.onclose = () => close();
  ws.onerror = () => close(new Error('Could not reach the Home Assistant WebSocket.'));
  ws.onmessage = ({ data }) => {
    let message;
    try { message = JSON.parse(data); } catch { return; }
    if (message.type === 'auth_required') ws.send(JSON.stringify({ type: 'auth', access_token: token }));
    else if (message.type === 'auth_ok') { clearTimeout(authTimer); readyResolve(); }
    else if (message.type === 'auth_invalid') close(new Error('Home Assistant rejected the access token.'));
    else if (message.type === 'result') {
      pending.get(message.id)?.finish(message.success ? null : new Error(message.error?.message || 'Home Assistant command failed.'), message.result);
    }
  };

  return {
    ready, close,
    get closed() { return ws.readyState >= WebSocket.CLOSING; },
    async call(message) {
      await ready;
      if (ws.readyState !== WebSocket.OPEN) throw new Error('Home Assistant WebSocket disconnected.');
      const id = ++nextId;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => finish(new Error('Home Assistant command timed out.')), TIMEOUT);
        function finish(error, result) {
          clearTimeout(timer);
          pending.delete(id);
          if (error) reject(error);
          else resolve(result);
        }
        pending.set(id, { finish });
        try { ws.send(JSON.stringify({ ...message, id })); } catch (error) { finish(error); }
      });
    },
  };
}

const indexBy = (items, key) => Object.fromEntries(items.map((item) => [item[key], item]));

export async function connectRemote(origin, token) {
  const socketUrl = new URL('/api/websocket', origin);
  socketUrl.protocol = socketUrl.protocol === 'https:' ? 'wss:' : 'ws:';
  let socket, timer, closed = false;
  const lifetime = new AbortController();
  const callWS = async (message) => {
    if (closed) throw new Error('Home Assistant connection was closed.');
    if (!socket || socket.closed) socket = openSocket(socketUrl, token);
    return socket.call(message);
  };
  async function fetchWithAuth(path, options = {}) {
    if (closed) throw new Error('Home Assistant connection was closed.');
    const url = new URL(path, origin);
    if (url.origin !== origin) throw new Error('Refusing to send Home Assistant credentials to another origin.');
    const headers = new Headers(options.headers);
    headers.set('Authorization', `Bearer ${token}`);
    const signals = [lifetime.signal, AbortSignal.timeout(TIMEOUT), ...(options.signal ? [options.signal] : [])];
    const signal = AbortSignal.any ? AbortSignal.any(signals) : signals[1];
    const response = await fetch(url, { ...options, signal, headers, redirect: 'error', credentials: 'omit' });
    if (!response.ok) throw new Error(`Home Assistant API returned HTTP ${response.status}.`);
    return response;
  }
  const hass = {
    states: {}, entities: {}, devices: {}, areas: {},
    callWS, fetchWithAuth,
    async callService(domain, service, data = {}, target = {}) {
      const response = await fetchWithAuth(`/api/services/${encodeURIComponent(domain)}/${encodeURIComponent(service)}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...data, ...target }),
      });
      return response.json();
    },
    close() {
      closed = true;
      clearTimeout(timer);
      lifetime.abort();
      socket?.close();
    },
  };
  async function refresh() {
    const response = await fetchWithAuth('/api/states');
    hass.states = indexBy(await response.json(), 'entity_id');
  }
  try {
    [hass.user] = await Promise.all([callWS({ type: 'auth/current_user' }), refresh()]);
  } catch (error) {
    hass.close();
    throw error;
  }
  const registries = [
    ['entities', 'entity', 'entity_id'], ['devices', 'device', 'id'], ['areas', 'area', 'area_id'],
  ];
  await Promise.allSettled(registries.map(async ([field, registry, key]) => {
    hass[field] = indexBy(await callWS({ type: `config/${registry}_registry/list` }), key);
  }));
  async function poll() {
    try { await refresh(); } catch { /* keep the last snapshot until HA is reachable again */ }
    if (!closed) timer = setTimeout(poll, 3000);
  }
  timer = setTimeout(poll, 3000);
  return hass;
}
