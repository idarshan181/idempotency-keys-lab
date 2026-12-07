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
let attemptNo = 0;      // A1, A2...: every attempt since the last reset
// Run number of this worked problem; Reset starts a new one. Kept across reloads.
let runNo = Number(localStorage.getItem('lab-run')) || 1;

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

const SVG_NS = 'http://www.w3.org/2000/svg';
function icon(id) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS(SVG_NS, 'use');
  use.setAttribute('href', `#${id}`);
  svg.append(use);
  return svg;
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
  const close = el('button', { type: 'button', 'aria-label': 'Dismiss' }, icon('i-close'));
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
  $('mode-flag').hidden = isProtected;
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
      setAttempts(0);
      runNo += 1;
      localStorage.setItem('lab-run', String(runNo));
      $('run-no').textContent = String(runNo);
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
  $('clear-steps').addEventListener('click', clearTimeline);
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

function setAttempts(n) {
  attemptNo = n;
  $('n-attempts').textContent = String(n);
  $('attempts-part').hidden = n === 0;
}

async function attemptOnce(group, key, body, meta) {
  const requestId = crypto.randomUUID();
  setAttempts(attemptNo + 1);
  const lane = addLane(group, requestId, { ...meta, no: attemptNo });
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

// ---------- timeline: worked steps in fixed cells ----------

// Columns never move: every lane has these five cells, and events only fill them in.
const CELL = { received: 0, key: 1, charge: 2, response: 3, outcome: 4 };

function clearTimeline() {
  lanesById.clear();
  $('lanes').replaceChildren(el('p', { class: 'empty' }, 'Steps cleared. Press Pay to start a new worked problem.'));
}

function addGroup(label, key, body, retry) {
  const lanes = $('lanes');
  lanes.querySelector('.empty')?.remove();
  const head = el('div', { class: 'group-head' },
    el('b', {}, label),
    el('span', {}, 'key ', key ? el('span', { class: 'mono', title: key }, short(key, 13)) : el('em', {}, 'none sent')),
    el('span', {}, `${majorUnits(body.amount, body.currency)} · ${body.customer}`),
    retry ? el('span', {}, 'retry ×3') : null,
    el('span', {}, new Date().toLocaleTimeString([], { hour12: false })),
    ...faultTags(switchState()).map((f) => el('span', { class: 'fault-tag' }, f)),
  );
  const group = el('div', { class: 'group' }, head);
  // Worked steps read top to bottom, A1 first. Follow the newest unless the reader scrolled up.
  const atEnd = lanes.scrollHeight - lanes.scrollTop - lanes.clientHeight < 40;
  lanes.append(group);
  if (atEnd) requestAnimationFrame(() => { lanes.scrollTop = lanes.scrollHeight; });
  // Drop the oldest groups (and their lane lookups) so a long session stays light.
  const groups = [...lanes.querySelectorAll('.group')];
  for (const old of groups.slice(0, Math.max(0, groups.length - MAX_GROUPS))) {
    for (const lane of old.querySelectorAll('.lane')) lanesById.delete(lane.dataset.rid);
    old.remove();
  }
  return group;
}

// The switches mirror the server's last-known faults and mode (GET /api/state and each POST reply).
function switchState() {
  return { drop: $('sw-drop').checked, delay: $('sw-delay').checked, crash: $('sw-crash').checked, unprotected: !$('sw-protected').checked };
}

// The faults on when the click happened, written into the record.
const faultTags = (s) => [s.drop && 'drop response', s.delay && 'delay 2 s', s.crash && 'crash after charge', s.unprotected && 'unprotected'].filter(Boolean);

// Per lane: the switch state when the attempt was sent, and how long the server said it would hold it.
const laneInfo = new WeakMap();

function addLane(group, requestId, { reqNo, attempt, waited, no }) {
  const note = waited ? `+${waited}ms` : reqNo ? `req ${reqNo}` : '';
  const title = [reqNo ? `request ${reqNo} of 5` : null, `attempt ${attempt}`, waited ? `after ${waited} ms` : null, `X-Request-Id ${requestId}`]
    .filter(Boolean).join(' · ');
  const cells = Array.from({ length: 5 }, () => el('span', { class: 'cell' }));
  const lane = el('div', { class: 'lane', 'data-rid': requestId, title },
    el('span', { class: 'lane-no' }, `A${no}`, note ? el('small', {}, note) : null), ...cells);
  laneInfo.set(lane, { faults: switchState(), heldS: 0 });
  setCell(lane, CELL.outcome, 'sent', 'pending');
  group.append(lane);
  lanesById.set(requestId, lane);
  return lane;
}

// Replay a CSS animation: drop the class, force a reflow, add it back.
function replay(node, cls) {
  node.classList.remove(cls);
  void node.offsetWidth;
  node.classList.add(cls);
}

function setCell(lane, index, text, kind = '', title = '') {
  const cell = lane.children[index + 1]; // child 0 is the attempt number
  if (kind === 'pending') cell.className = 'cell out pending';
  else {
    cell.className = `cell${kind ? ' ' + kind : ''}${index === CELL.outcome ? ' out' : ''}`;
    replay(cell, 'filled'); // written left to right, again when a step is overwritten
  }
  cell.replaceChildren(el('span', { class: 'txt' }, text));
  cell.title = title;
  return cell;
}

const isEmpty = (lane, index) => !lane.children[index + 1].classList.contains('filled');

function finishLane(lane, r) {
  const dur = el('span', { class: 'dur' }, `${Math.round(r.ms)} ms`);
  let cell;
  if (r.network) {
    // The client only sees a closed socket; the cause comes from the faults that were on when it was sent.
    const f = laneInfo.get(lane).faults;
    const why = f.crash ? 'Server died' : f.drop ? 'Dropped' : 'No response';
    cell = setCell(lane, CELL.outcome, why, 'cut',
      'The connection closed before a response arrived (dropped response or server crash).');
    cell.prepend(icon('i-cut'));
  } else {
    const ok = r.status >= 200 && r.status < 300;
    const error = (r.json && r.json.error) || '';
    if (r.replayed) { cell = setCell(lane, CELL.outcome, `${r.status} · replay`, 'rep', 'Idempotent-Replayed: true'); flashPlate('replay'); }
    else if (ok && r.json && r.json.id != null) cell = setCell(lane, CELL.outcome, `${r.status} · C${r.json.id}`, '');
    else if (r.status === 409) cell = setCell(lane, CELL.outcome, '409 · in progress', 'warn', error);
    else if (r.status === 422) cell = setCell(lane, CELL.outcome, '422 · body differs', 'bad', error);
    else cell = setCell(lane, CELL.outcome, String(r.status), ok ? '' : 'bad', error || r.text || '');
  }
  cell.append(dur);
}

function onServerEvent(ev) {
  if (ev.type === 'key_expired') {
    toast(`Key expired: ${short(ev.key, 13)}`);
    return;
  }
  const lane = ev.requestId && lanesById.get(ev.requestId);
  if (!lane) return; // another client (curl, another tab): only the tables show it
  const d = ev.detail || {};
  const tip = [ev.type, clockTime(ev.at), Object.keys(d).length ? JSON.stringify(d) : ''].filter(Boolean).join(' · ');
  switch (ev.type) {
    case 'request_received':
      // Same X-Request-Id twice: the browser re-sent the POST itself after a dropped keep-alive socket.
      if (lane.dataset.received) setCell(lane, CELL.received, 'Resent by browser', 'warn', tip);
      else setCell(lane, CELL.received, 'Received', '', tip);
      lane.dataset.received = '1';
      // Unprotected mode never looks at the key: say so, so the double charge has a visible cause.
      if (d.protected === false) setCell(lane, CELL.key, 'Ignored', 'quiet', tip);
      break;
    case 'key_inserted':
      setCell(lane, CELL.key, 'Inserted', '', tip);
      // The server now holds this request before charging: show the hold while it happens.
      if (d.delayMs > 0) {
        laneInfo.get(lane).heldS = d.delayMs / 1000;
        setCell(lane, CELL.charge, `Holding ${d.delayMs / 1000} s`, 'held', tip);
      }
      break;
    case 'key_conflict': setCell(lane, CELL.key, 'Conflict', 'warn', `${tip} · row ${d.status === 'completed' ? 'completed' : 'in progress'}`); break;
    case 'takeover': setCell(lane, CELL.key, 'Took over', '', tip); break;
    case 'charge_created': {
      const { heldS } = laneInfo.get(lane);
      setCell(lane, CELL.charge, `C${d.chargeId ?? ''}${heldS ? ` · held ${heldS} s` : ''}`, '', tip);
      break;
    }
    case 'response_stored':
      if (d.recovered && isEmpty(lane, CELL.charge)) setCell(lane, CELL.charge, 'Found existing', 'quiet', tip);
      setCell(lane, CELL.response, d.recovered ? 'Stored · recovered' : 'Stored', '', tip);
      break;
    case 'replayed':
      if (isEmpty(lane, CELL.charge)) setCell(lane, CELL.charge, 'No new charge', 'quiet', tip);
      setCell(lane, CELL.response, 'Replayed', 'rep', tip);
      break;
    case 'rejected':
      if (isEmpty(lane, CELL.charge)) setCell(lane, CELL.charge, d.status >= 500 ? 'Failed' : 'Not charged', d.status >= 500 ? 'bad' : 'quiet', tip);
      if (d.stored) setCell(lane, CELL.response, `Stored ${d.status}`, '', tip);
      break;
    default: break;
  }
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

const emptyRow = (span, text) => el('tr', { class: 'empty-row' }, el('td', { colspan: String(span) }, text));

let shownCount = null; // last count drawn on the plate; null until the first render
function flashPlate(kind) {
  const plate = document.querySelector('.plate');
  plate.classList.remove('flash-double', 'flash-replay');
  replay(plate, `flash-${kind}`);
}

function renderCharges(charges) {
  const perKey = new Map();
  for (const c of charges) if (c.client_key != null) perKey.set(c.client_key, (perKey.get(c.client_key) || 0) + 1);
  // Only charges sent with a key can be double charges; keyless ones have nothing to repeat.
  const keyed = charges.filter((c) => c.client_key != null).length;
  const double = keyed > perKey.size;
  const count = $('n-charges');
  if (shownCount != null && charges.length !== shownCount) {
    replay(count, 'rewrite');
    if (double && charges.length > shownCount) flashPlate('double');
  }
  shownCount = charges.length;
  count.textContent = charges.length;
  $('n-keys').textContent = perKey.size;
  $('double-note').hidden = !double;
  $('double-note').textContent = double ? `Double charge: ${keyed} charges for ${perKey.size} ${perKey.size === 1 ? 'key' : 'keys'}` : '';

  if (!charges.length) return $('charges').replaceChildren(emptyRow(4, 'No charges yet: zero is correct before the first Pay.'));
  $('charges').replaceChildren(...charges.map((c) => {
    const double = c.client_key != null && perKey.get(c.client_key) > 1;
    return el('tr', { class: double ? 'double' : null, title: double ? 'Double charge: another row has the same client key' : null },
      el('td', { class: 'mono' }, `C${c.id}`, el('span', { class: 'sub' }, clockTime(c.created_at))),
      el('td', {}, String(c.amount), el('span', { class: 'sub' }, `${majorUnits(c.amount, c.currency)} · ${c.customer}`)),
      el('td', { class: 'mono', title: c.client_key ?? '' }, short(c.client_key, 6)),
      el('td', { class: 'mono', title: c.idempotency_key ?? '' }, c.idempotency_key == null ? 'null' : short(c.idempotency_key, 6)),
    );
  }));
}

function renderKeys() {
  const elapsed = performance.now() - keysFetchedAt;
  if (!keyRows.length) return $('keys').replaceChildren(emptyRow(6, 'No key rows. Protected mode writes one per new Idempotency-Key.'));
  $('keys').replaceChildren(...keyRows.map((k) => {
    const expires = k.expiresInMs == null ? null : k.expiresInMs - elapsed;
    return el('tr', {},
      el('td', { class: 'mono', title: k.key, 'data-label': 'key' }, k.key),
      el('td', { 'data-label': 'status' }, el('span', { class: `status status-${k.status}` }, k.status.replace('_', ' '))),
      el('td', { class: 'mono', title: k.request_hash, 'data-label': 'hash' }, short(k.request_hash, 10)),
      el('td', { class: 'num', 'data-label': 'code' }, k.response_code == null ? '—' : String(k.response_code)),
      el('td', { class: 'num', 'data-label': 'age' }, duration(k.ageMs == null ? null : k.ageMs + elapsed)),
      el('td', { class: expires != null && expires <= 0 ? 'num expiring' : 'num', 'data-label': 'expires in' },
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

$('run-no').textContent = String(runNo);
wireTopBar();
wireClient();
loadState();
refreshTables();
connectEvents();
setInterval(renderKeys, 1000);      // ticking age / expires-in between fetches
setInterval(refreshTables, 5000);   // backup in case an event was missed
