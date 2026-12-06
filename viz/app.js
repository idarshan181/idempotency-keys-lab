// Visualiser for the idempotency keys lab. Plain JS, no build step.
// Talks to the API on the same origin (Fastify serves this folder at /).
'use strict';

const $ = (id) => document.getElementById(id);
const BACKOFF_MS = [200, 400, 800];
const MAX_GROUPS = 40;

// requestId -> lane element, so SSE events land in the lane of the attempt that caused them
const lanesById = new Map();
let keyRows = [];        // last GET /api/keys result
let keysFetchedAt = 0;   // performance.now() when keyRows arrived; lets ages tick locally
let apiDown = false;

// ---------- small helpers ----------

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') node.className = v;
    else node.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children) if (c != null) node.append(c);
  return node;
}

const short = (s, n = 8) => (s == null ? '—' : String(s).length > n ? String(s).slice(0, n) + '…' : String(s));

function fractionDigits(currency) {
  try {
    return new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits;
  } catch {
    return 2; // unknown code: assume cents/paise
  }
}

// 49900 + "inr" -> "499.00 INR"
function majorUnits(amount, currency) {
  if (!Number.isFinite(amount)) return '';
  const cur = String(currency || '').toUpperCase();
  const d = fractionDigits(cur);
  return `${(amount / 10 ** d).toFixed(d)} ${cur}`;
}

function duration(ms) {
  if (ms == null || !Number.isFinite(ms)) return '—';
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${String(s % 60).padStart(2, '0')}s`;
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`;
}

const clockTime = (iso) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleTimeString([], { hour12: false });
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function toast(message, kind = 'info', ms = 4500) {
  const close = el('button', { type: 'button', 'aria-label': 'Dismiss' }, '×');
  const node = el('div', { class: `toast toast-${kind}`, role: kind === 'error' ? 'alert' : 'status' }, el('span', {}, message), close);
  close.addEventListener('click', () => node.remove());
  $('toasts').append(node);
  setTimeout(() => node.remove(), ms);
}

// ---------- API ----------

// JSON request to the control routes. Throws Error with a readable message.
async function api(path, options = {}) {
  let res;
  try {
    res = await fetch(path, {
      ...options,
      headers: options.body ? { 'content-type': 'application/json' } : undefined,
    });
  } catch {
    markApi(false);
    throw new Error('API unreachable');
  }
  const text = await res.text();
  let body = null;
  try { body = text ? JSON.parse(text) : null; } catch { /* non-JSON body */ }
  // An error without our {"error"} JSON came from something else (proxy, static server): treat the API as down.
  markApi(res.ok || (body && body.error != null));
  if (!res.ok) throw new Error((body && body.error) || `${path} returned ${res.status}`);
  return body;
}

function markApi(up) {
  if (up) {
    apiDown = false;
    return;
  }
  if (!apiDown) toast('API unreachable. Is the server running on this origin?', 'error');
  apiDown = true;
  setConn('down', 'offline');
}

function setConn(state, label) {
  const c = $('conn');
  c.dataset.state = state;
  c.textContent = label;
}

// ---------- top bar: faults, mode, TTL ----------

function renderState(state) {
  const f = state.faults || {};
  // Switches start disabled so they never show a guessed state; the first real state unlocks them.
  for (const input of document.querySelectorAll('.switch input')) input.disabled = false;
  $('ttl').disabled = false;
  $('sw-drop').checked = !!f.dropResponse;
  $('sw-delay').checked = f.delayMs > 0;
  $('sw-crash').checked = !!f.crashAfterCharge;
  $('sw-protected').checked = !!state.protected;
  renderMode(!!state.protected);
  renderTtl(f.keyTtlSeconds);
}

function renderMode(isProtected) {
  $('sw-protected').checked = isProtected;
  $('mode-badge').hidden = isProtected;
}

function renderTtl(seconds) {
  let matched = false;
  for (const r of document.querySelectorAll('input[name="ttl"]')) {
    r.checked = Number(r.value) === seconds;
    matched ||= r.checked;
  }
  const other = $('ttl-other');
  other.hidden = matched || seconds == null;
  other.textContent = `now ${duration(seconds * 1000)}`;
}

async function loadState() {
  try {
    renderState(await api('/api/state'));
  } catch { /* markApi already told the user */ }
}

async function setFaults(patch, input) {
  input.disabled = true;
  try {
    const faults = await api('/api/faults', { method: 'POST', body: JSON.stringify(patch) });
    renderState({ faults, protected: $('sw-protected').checked });
  } catch (err) {
    toast(`Could not change fault: ${err.message}`, 'error');
    if (input.type === 'checkbox') input.checked = !input.checked; // undo the flip if the state reload fails too
    await loadState();
  } finally {
    input.disabled = false;
  }
}

function wireTopBar() {
  for (const input of document.querySelectorAll('[data-fault]')) {
    input.addEventListener('change', () => {
      const name = input.dataset.fault;
      const value = name === 'delayMs' ? (input.checked ? 2000 : 0) : input.checked;
      setFaults({ [name]: value }, input);
    });
  }

  const prot = $('sw-protected');
  prot.addEventListener('change', async () => {
    prot.disabled = true;
    try {
      const res = await api('/api/mode', { method: 'POST', body: JSON.stringify({ protected: prot.checked }) });
      renderMode(!!res.protected);
    } catch (err) {
      toast(`Could not change mode: ${err.message}`, 'error');
      prot.checked = !prot.checked;
      await loadState();
    } finally {
      prot.disabled = false;
    }
  });

  for (const r of document.querySelectorAll('input[name="ttl"]')) {
    r.addEventListener('change', () => setFaults({ keyTtlSeconds: Number(r.value) }, r));
  }

  $('reset').addEventListener('click', async () => {
    const btn = $('reset');
    btn.disabled = true;
    try {
      await api('/api/reset', { method: 'POST' });
      clearTimeline();
      toast('Reset: charges and keys truncated, faults cleared.');
    } catch (err) {
      toast(`Reset failed: ${err.message}`, 'error');
    } finally {
      btn.disabled = false;
      loadState();
      refreshTables();
    }
  });
}

// ---------- client panel ----------

function readBody() {
  return {
    amount: Number($('amount').value),
    currency: $('currency').value.trim(),
    customer: $('customer').value.trim(),
  };
}

function renderAmountHint() {
  const { amount, currency } = readBody();
  $('amount-hint').textContent = $('amount').value === '' ? '' : `= ${majorUnits(amount, currency)}`;
}

function newKey() {
  $('key').value = crypto.randomUUID();
}

// Unlocked: a fresh key per click. Locked: send whatever is in the field (empty means no header).
function keyForClick() {
  if (!$('lock').checked) newKey();
  return $('key').value.trim();
}

function renderLockHint() {
  $('key-hint').textContent = $('lock').checked
    ? 'Locked: every click reuses this key. Clear it to send no header.'
    : 'Unlocked: each click gets a fresh key.';
}

function wireClient() {
  newKey();
  renderAmountHint();
  $('amount').addEventListener('input', renderAmountHint);
  $('currency').addEventListener('input', renderAmountHint);
  $('new-key').addEventListener('click', newKey);
  $('lock').addEventListener('change', renderLockHint);
  // Typing a key by hand means you want to use it: lock it so the next click does not replace it.
  $('key').addEventListener('input', () => {
    $('lock').checked = true;
    renderLockHint();
  });

  $('pay-form').addEventListener('submit', (e) => {
    e.preventDefault();
    fire('Pay', 1);
  });
  $('send5').addEventListener('click', () => fire('Send 5 at once', 5));
}

// One click: `parallel` requests with the same key, each running the retry policy on its own.
async function fire(label, parallel) {
  const key = keyForClick();
  const body = readBody();
  const retry = $('retry').checked;
  const group = addGroup(label, key, body, retry);
  // Buttons stay enabled on purpose: clicking Pay again mid-flight is a valid concurrency test.
  await Promise.all(Array.from({ length: parallel }, (_, i) => runWithRetry(group, key, body, retry, parallel > 1 ? i + 1 : null)));
  refreshTables();
}

// Client retry policy: retry on network error, 409 or 5xx, same key, new X-Request-Id per attempt.
async function runWithRetry(group, key, body, retry, reqNo) {
  for (let attempt = 0; ; attempt++) {
    const waited = attempt > 0 ? BACKOFF_MS[attempt - 1] : 0;
    const result = await attemptOnce(group, key, body, { reqNo, attempt: attempt + 1, waited });
    const retryable = result.network || result.status === 409 || result.status >= 500;
    if (!retry || !retryable || attempt >= BACKOFF_MS.length) return result;
    await sleep(BACKOFF_MS[attempt]);
  }
}

async function attemptOnce(group, key, body, meta) {
  const requestId = crypto.randomUUID();
  const lane = addLane(group, requestId, meta);
  const headers = { 'content-type': 'application/json', 'x-request-id': requestId };
  if (key) headers['idempotency-key'] = key;
  const started = performance.now();
  let res;
  try {
    res = await fetch('/api/charges', { method: 'POST', headers, body: JSON.stringify(body) });
  } catch {
    finishLane(lane, { network: true, ms: performance.now() - started });
    return { network: true };
  }
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* keep text */ }
  const replayed = res.headers.get('idempotent-replayed') === 'true';
  finishLane(lane, { status: res.status, json, text, replayed, ms: performance.now() - started });
  return { status: res.status, replayed };
}

// ---------- timeline ----------

function clearTimeline() {
  lanesById.clear();
  $('lanes').replaceChildren(el('p', { class: 'empty' }, 'Timeline cleared.'));
}

function addGroup(label, key, body, retry) {
  const lanes = $('lanes');
  lanes.querySelector('.empty')?.remove();
  const head = el('div', { class: 'group-head' },
    el('b', {}, label),
    el('span', {}, 'key ', key ? el('span', { class: 'mono', title: key }, short(key, 13)) : el('em', {}, 'none')),
    el('span', {}, `${body.amount} ${body.currency} · ${body.customer}`),
    retry ? el('span', {}, 'retry ×3') : null,
    el('span', {}, new Date().toLocaleTimeString([], { hour12: false })),
  );
  const group = el('div', { class: 'group' }, head);
  lanes.prepend(group);
  // Drop the oldest groups (and their lane lookups) so a long session stays light.
  for (const old of [...lanes.querySelectorAll('.group')].slice(MAX_GROUPS)) {
    for (const lane of old.querySelectorAll('.lane')) lanesById.delete(lane.dataset.rid);
    old.remove();
  }
  return group;
}

function addLane(group, requestId, { reqNo, attempt, waited }) {
  const title = [reqNo ? `req ${reqNo}` : null, `attempt ${attempt}`].filter(Boolean).join(' · ');
  const label = el('div', { class: 'lane-label' },
    el('b', {}, title),
    waited ? el('span', {}, ` after ${waited} ms`) : null,
    el('br'),
    el('span', { class: 'mono', title: `X-Request-Id ${requestId}` }, short(requestId, 8)),
  );
  const chips = el('span', { class: 'chips' });
  const out = el('span', { class: 'chip chip-pending chip-out' }, 'sent');
  const lane = el('div', { class: 'lane', 'data-rid': requestId }, label, el('div', { class: 'track' }, chips, out));
  group.append(lane);
  lanesById.set(requestId, lane);
  return lane;
}

function finishLane(lane, r) {
  const out = lane.querySelector('.chip-out');
  const dur = el('span', { class: 'chip-dur' }, `${Math.round(r.ms)} ms`);
  if (r.network) {
    out.className = 'chip chip-bad chip-out chip-broken';
    out.textContent = 'no response';
    out.title = 'The connection closed before a response arrived (dropped response or server crash).';
  } else {
    const ok = r.status >= 200 && r.status < 300;
    const kind = r.replayed ? 'info' : ok ? 'ok' : r.status === 409 ? 'warn' : 'bad';
    out.className = `chip chip-${kind} chip-out`;
    let text = String(r.status);
    if (r.replayed) text += ' · Idempotent-Replayed';
    else if (ok && r.json && r.json.id != null) text += ` · charge #${r.json.id}`;
    out.textContent = text;
    out.title = (r.json && r.json.error) || r.text || '';
  }
  out.after(dur);
}

// Event type -> chip label and colour
const EVENT_CHIPS = {
  request_received: ['Received', ''],
  key_inserted: ['Key inserted', 'ok'],
  key_conflict: ['Conflict', 'warn'],
  takeover: ['Takeover', 'warn'],
  charge_created: ['Charge created', 'ok'],
  response_stored: ['Response stored', 'ok'],
  replayed: ['Replayed', 'info'],
};

function onServerEvent(ev) {
  if (ev.type === 'key_expired') {
    toast(`Key expired: ${short(ev.key, 13)}`);
    return;
  }
  const lane = ev.requestId && lanesById.get(ev.requestId);
  if (!lane) return; // another client (curl, another tab): only the tables show it
  let label;
  let kind;
  if (ev.type === 'rejected') {
    const d = ev.detail || {};
    label = `Rejected ${d.status ?? ''}`.trim();
    kind = d.status === 409 ? 'warn' : 'bad';
  } else if (ev.type === 'request_received' && lane.dataset.received) {
    // Same X-Request-Id twice: the browser re-sent the POST itself after a dropped keep-alive socket.
    [label, kind] = ['Received again (browser resend)', 'warn'];
  } else {
    [label, kind] = EVENT_CHIPS[ev.type] || [ev.type, ''];
  }
  if (ev.type === 'request_received') lane.dataset.received = '1';
  const chip = el('span', { class: `chip${kind ? ' chip-' + kind : ''}` }, label);
  chip.title = [ev.type, clockTime(ev.at), ev.detail ? JSON.stringify(ev.detail) : ''].filter(Boolean).join(' · ');
  lane.querySelector('.chips').append(chip);
}

// ---------- ledger and keys ----------

let refreshTimer = null;
function scheduleRefresh() {
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(refreshTables, 150);
}

async function refreshTables() {
  try {
    const [charges, keys] = await Promise.all([api('/api/charges'), api('/api/keys')]);
    renderCharges(charges || []);
    keyRows = keys || [];
    keysFetchedAt = performance.now();
    renderKeys();
  } catch { /* markApi already told the user */ }
}

function renderCharges(charges) {
  const perKey = new Map();
  for (const c of charges) if (c.client_key != null) perKey.set(c.client_key, (perKey.get(c.client_key) || 0) + 1);
  $('n-charges').textContent = charges.length;
  $('n-keys').textContent = perKey.size;
  $('tally').classList.toggle('double', charges.length > perKey.size && perKey.size > 0);

  $('charges').replaceChildren(...charges.map((c) => {
    const double = c.client_key != null && perKey.get(c.client_key) > 1;
    return el('tr', { class: double ? 'double' : null, title: double ? 'Double charge: another row has the same client key' : null },
      el('td', { class: 'num' }, String(c.id)),
      el('td', { class: 'num' }, String(c.amount), el('span', { class: 'sub' }, majorUnits(c.amount, c.currency))),
      el('td', {}, c.customer),
      el('td', { class: 'mono', title: c.client_key ?? '' }, short(c.client_key, 6)),
      el('td', { class: 'mono', title: c.idempotency_key ?? '' }, c.idempotency_key == null ? 'null' : short(c.idempotency_key, 6)),
      el('td', {}, clockTime(c.created_at)),
    );
  }));
}

function renderKeys() {
  const elapsed = performance.now() - keysFetchedAt;
  $('keys').replaceChildren(...keyRows.map((k) => {
    const expires = k.expiresInMs == null ? null : k.expiresInMs - elapsed;
    return el('tr', {},
      el('td', { class: 'mono', title: k.key }, k.key),
      el('td', {}, el('span', { class: `status status-${k.status}` }, k.status)),
      el('td', { class: 'mono', title: k.request_hash }, short(k.request_hash, 10)),
      el('td', { class: 'num' }, k.response_code == null ? '—' : String(k.response_code)),
      el('td', { class: 'num' }, duration(k.ageMs == null ? null : k.ageMs + elapsed)),
      el('td', { class: expires != null && expires <= 0 ? 'num expiring' : 'num' },
        expires != null && expires <= 0 ? 'expiring…' : duration(expires)),
    );
  }));
}

// ---------- live events ----------

let source = null;
function connectEvents() {
  setConn('connecting', 'connecting');
  source = new EventSource('/api/events');
  // Every (re)connect may follow a crash, which resets faults and mode on the server.
  source.onopen = () => {
    setConn('live', 'live');
    markApi(true);
    loadState();
    refreshTables();
  };
  source.onmessage = (msg) => {
    let ev;
    try { ev = JSON.parse(msg.data); } catch { return; }
    onServerEvent(ev);
    scheduleRefresh();
  };
  source.onerror = () => {
    setConn('down', 'reconnecting');
    // EventSource retries by itself after a dropped stream, but gives up (CLOSED) on an HTTP error.
    if (source.readyState === EventSource.CLOSED) {
      source.close();
      setTimeout(connectEvents, 2000);
    }
  };
}

// ---------- boot ----------

wireTopBar();
wireClient();
loadState();
refreshTables();
connectEvents();
setInterval(renderKeys, 1000);      // ticking age / expires-in between fetches
setInterval(refreshTables, 5000);   // backup in case an event was missed
