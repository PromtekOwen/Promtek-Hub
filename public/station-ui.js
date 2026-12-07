// The workshop station: the shared tablet sign-in on the workshop PC. It shows the stock board and,
// while it's open, prints the labels anyone sends to the workshop printer: the PC's default printer,
// with Chrome started with --kiosk --kiosk-printing so they print without a dialog.

import { installScanEnter } from './scan-enter.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const call = async (path, options = {}) => {
  const res = await fetch(path, { ...options, cache: 'no-store', headers: { 'content-type': 'application/json', 'x-hub-station': '1', ...(options.headers || {}) } });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || `Something went wrong (${res.status}).`), { status: res.status });
  return data;
};

// Whether this device is the workshop PC rather than the tablet: a computer, not a phone or tablet.
// It can be set either way on the device itself (?device=station or ?device=tablet, remembered).
export function isStationDevice() {
  try {
    const q = new URLSearchParams(location.search).get('device');
    if (q === 'station' || q === 'tablet') localStorage.setItem('hub-device', q);
    const saved = localStorage.getItem('hub-device');
    if (saved) return saved === 'station';
  } catch { /* not remembered */ }
  return !/Android|iPhone|iPad|iPod|Mobile|Silk|Kindle/i.test(navigator.userAgent);
}

// ---------- printing ----------

const printer = { running: false, busy: false, last: null, error: null, printed: 0, size: null };

// One job: its labels drawn as a page at the label size, printed from a hidden frame of the hub's own.
async function printJob(job, size) {
  const { labelsHtml } = await import('./label-pdf.js');
  const frame = document.createElement('iframe');
  frame.className = 'station-print-frame';
  frame.title = 'Printing';
  try {
    await new Promise((resolve) => { frame.onload = resolve; frame.srcdoc = labelsHtml(job.labels, size); document.body.appendChild(frame); setTimeout(resolve, 4000); });
    await frame.contentDocument?.fonts?.ready;
    await sleep(300);
    frame.contentWindow.focus();
    frame.contentWindow.print();
    await sleep(1500);
  } finally {
    setTimeout(() => frame.remove(), 30_000);
  }
}

// Checks the queue every few seconds and prints whatever's in it, one at a time.
export function startPrinting(onChange = () => {}) {
  if (printer.running) return;
  printer.running = true;
  const loop = async () => {
    if (!printer.busy) {
      printer.busy = true;
      try {
        const r = await call('/api/station/claim', { method: 'POST', body: '{}' });
        printer.size = r.size;
        printer.error = null;
        for (const job of r.jobs || []) {
          try {
            await printJob(job, r.size);
            await call('/api/station/done', { method: 'POST', body: JSON.stringify({ id: job.id, ok: true }) });
            printer.last = { at: new Date(), count: job.count, from: job.from };
            printer.printed += job.count;
          } catch (err) {
            await call('/api/station/done', { method: 'POST', body: JSON.stringify({ id: job.id, ok: false, error: err.message }) }).catch(() => {});
            printer.error = err.message;
          }
          onChange();
        }
      } catch (err) { printer.error = navigator.onLine ? err.message : 'Offline'; onChange(); }
      printer.busy = false;
    }
    setTimeout(loop, document.hidden ? 8000 : 4000);
  };
  loop();
}

// ---------- the board ----------

let board = null;
let found = null;
let mode = 'board';       // the board, or the Stock tile as someone
let who = null;           // { id, name } using Stock on the station
let people = null;
let lastWho = null;       // { person, at }: who scanned last, to ask "Is it still them?" for the next scan
let lastTouch = Date.now();
let hubHelpers = null;
const IDLE_MS = 10 * 60_000;
const STILL_MS = 5 * 60_000;
let hostView = null;
let hostBand = null;
let useHub = null;

const when = (iso) => (iso ? new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }) : '');
const day = (iso) => (iso ? new Date(`${String(iso).slice(0, 10)}T12:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }) : '');
const ACTIONS = { receive: 'Taken in', internal: 'Taken for our own use', release: 'Freed up', reserve: 'Held for a job', intake: 'Taken in', putaway: 'Put away', pick: 'Picked', 'bin-take': 'Taken from a bin', 'bin-return': 'Back in a bin', return: 'Returned', consume: 'Used', complete: 'Hardware complete', quarantine: 'Quarantined', relocate: 'Moved', check: 'Counted' };

function panel(title, rows, empty, cls = '') {
  return `<section class="card station-panel ${cls}"><h2>${esc(title)} <span class="station-count">${rows.length}</span></h2>${rows.length ? `<ul>${rows.slice(0, 8).join('')}</ul>${rows.length > 8 ? `<p class="muted small">and ${rows.length - 8} more</p>` : ''}` : `<p class="muted">${esc(empty)}</p>`}</section>`;
}

function printerHtml() {
  const q = board?.queue || [];
  const waiting = q.filter((j) => j.status === 'queued' || j.status === 'printing').reduce((t, j) => t + j.count, 0);
  const size = printer.size || board?.size;
  return `<div class="station-printer${printer.error ? ' bad' : ''}">
    <strong>Label printer</strong>
    <span>${printer.error ? `Problem: ${esc(printer.error)}` : waiting ? `${waiting} label${waiting === 1 ? '' : 's'} printing` : 'Ready'}</span>
    <span class="muted">${printer.last ? `Last printed ${when(printer.last.at.toISOString())}${printer.last.from ? ` for ${esc(printer.last.from)}` : ''}` : 'Nothing printed since this opened'}${size ? ` · ${size.across} × ${size.length} mm labels` : ''}</span>
    <button class="btn secondary small" data-station-test>Test label</button></div>`;
}

function foundHtml() {
  if (!found) return '';
  if (found.error) return `<section class="card station-found"><p class="bad">${esc(found.error)}</p></section>`;
  const r = found.r;
  const units = (r.units || []).map((u) => `<li><strong>${esc(u.item?.name || '')}</strong> <span class="muted">${esc(u.code || '')}${u.lot ? ` · lot ${esc(u.lot)}` : ''}</span> <span class="station-qty">${u.qty}${u.item?.unit ? ` ${esc(u.item.unit)}` : ''}</span>${u.location ? ` <span class="pill">${esc(u.location.code)}</span>` : ''}</li>`).join('');
  const head = r.type === 'location' ? `${esc(r.location.code)} <span class="muted">${esc(r.location.name || r.location.area || '')}</span>`
    : r.type === 'item' ? `${esc(r.item?.name || '')} <span class="muted">${esc(r.item?.code || '')}</span>`
      : r.type === 'unit' ? `${esc(r.item?.name || r.units?.[0]?.item?.name || '')}` : esc(found.code);
  const stock = r.stock ? (r.stock.units || r.stock || []) : [];
  const stockRows = Array.isArray(stock) ? stock.map((u) => `<li>${u.location ? `<span class="pill">${esc(u.location.code)}</span> ` : ''}${u.qty} <span class="muted">${esc(u.status || '')}</span></li>`).join('') : '';
  return `<section class="card station-found"><h2>${head}</h2>${units || stockRows ? `<ul>${units || stockRows}</ul>` : '<p class="muted">Nothing here.</p>'}<button class="linklike" data-station-clear>Clear</button></section>`;
}

function draw() {
  if (!hostView || mode !== 'board') return;
  const b = board || {};
  const orderRow = (o) => `<li><strong>${esc(o.key)}</strong> ${esc(o.summary || o.orderSummary || '')} <span class="muted">${esc(o.customer || '')}</span>${o.priority && o.priority !== 'Normal' ? ` <span class="pill">${esc(o.priority)}</span>` : ''}${o.neededBy ? ` <span class="muted small">by ${day(o.neededBy)}</span>` : ''}</li>`;
  hostBand.innerHTML = `<h1>Workshop station</h1><p class="sub">${new Date().toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' })} · <span data-station-clock>${when(new Date().toISOString())}</span></p>`;
  hostView.innerHTML = `<div class="station">
    <div class="station-top">
      <form class="station-scan" data-station-scan><input name="code" placeholder="Scan anything to take it in or out, or look it up" autocomplete="off" aria-label="Scan or type a code" autofocus><button class="btn">Go</button></form>
      <button class="btn" data-station-in>Take in</button>
      <button class="btn" data-station-out>Scan out</button>
      <button class="btn secondary" data-station-stock>Stock</button>
      <button class="btn secondary" data-station-hub>Use the hub</button>
    </div>
    ${printerHtml()}
    ${foundHtml()}
    <div class="station-grid">
      ${panel('Deliveries due', (b.deliveries || []).map((e) => `<li><strong>${esc(e.item_name)}</strong> <span class="muted">${esc(e.supplier || '')}${e.order_key ? ` · ${esc(e.order_key)}` : ''}</span> <span class="station-qty">${e.qty ?? ''}</span>${e.late ? ' <span class="pill bad">Late</span>' : ''}</li>`), 'Nothing due in.')}
      ${panel('Ready to pick', (b.ready || []).map(orderRow), 'No work orders have everything in yet.', 'good')}
      ${panel('High priority', (b.high || []).map(orderRow), 'No high-priority work orders.', 'warn')}
      ${panel('Waiting on parts', (b.toOrder || []).map(orderRow), 'No work orders waiting on parts.')}
      ${panel('Bins running low', (b.binsLow || []).map((i) => `<li><strong>${esc(i.name)}</strong> <span class="muted">${esc(i.code || '')}</span> <span class="station-qty">${i.qty} of ${i.min}</span></li>`), 'No bins below their minimum.')}
      ${panel('Picked, not used yet', (b.stuck || []).map((u) => `<li><strong>${esc(u.item?.name || '')}</strong> <span class="muted">${esc(u.orderKey || '')} · picked ${day(u.pickedAt)}</span></li>`), 'Nothing left out.')}
      ${panel('Stock checks due', (b.checksDue || []).map((p) => `<li><strong>${esc(p.name || p.area || 'Check')}</strong> <span class="muted">${esc(p.area || '')}</span></li>`), 'No stock checks due.')}
      ${panel('Recent movements', (b.moves || []).map((m) => `<li><span class="muted small">${when(m.at)}</span> ${esc(ACTIONS[m.action] || m.action)}: <strong>${esc(m.item || '')}</strong>${m.qty ? ` × ${m.qty}` : ''}${m.location ? ` <span class="pill">${esc(m.location)}</span>` : ''}${m.order_key ? ` <span class="muted">${esc(m.order_key)}</span>` : ''} <span class="muted small">${esc(m.person || '')}</span></li>`), 'Nothing moved yet today.', 'wide')}
    </div>
    <p class="muted small station-foot">Updated ${when(b.at)}. Labels sent from anyone's phone or computer print here.</p>
  </div>`;
  hostView.querySelector('[data-station-scan] input')?.focus();
}

// ---------- Stock, as whoever's using it ----------

// Who's scanning: asked after the first scan, then "Is it still them?" for a few minutes after, so
// someone doing a pile of scans only taps Yes.
function askWho({ fresh = false } = {}) {
  return new Promise((resolve) => {
    const d = document.createElement('dialog');
    d.className = 'station-who-dialog';
    document.body.appendChild(d);
    let q = '';
    let still = !fresh && lastWho && Date.now() - lastWho.at < STILL_MS ? lastWho.person : null;
    const finish = (p) => { if (p) lastWho = { person: p, at: Date.now() }; resolve(p); d.close(); };
    const draw = () => {
      if (still) {
        d.innerHTML = `<h2>Is it still ${esc(still.name)}?</h2><div class="station-who-btns"><button class="btn" data-w-yes autofocus>Yes, it's ${esc(still.name.split(' ')[0])}</button><button class="btn secondary" data-w-no>No, it's someone else</button></div>`;
        setTimeout(() => d.querySelector('[data-w-yes]')?.focus(), 20);
        return;
      }
      const list = (people || []).filter((p) => !q || p.name.toLowerCase().includes(q.toLowerCase()));
      d.innerHTML = `<div class="station-who-head"><h2>Who's scanning?</h2><button class="icon-btn" data-w-cancel aria-label="Cancel">✕</button></div>
        <input type="search" data-w-q value="${esc(q)}" placeholder="Type your name, then Enter" autocomplete="off" aria-label="Find your name">
        ${people ? `<div class="station-people">${list.map((p) => `<button class="station-person" data-w-pick="${esc(p.id)}">${esc(p.name)}</button>`).join('') || '<p class="muted">No one matches.</p>'}</div>` : '<p class="muted">Loading…</p>'}`;
      const box = d.querySelector('[data-w-q]'); box.focus(); box.setSelectionRange(q.length, q.length);
    };
    d.addEventListener('click', (e) => {
      if (e.target.closest('[data-w-yes]')) return finish(still);
      if (e.target.closest('[data-w-no]')) { still = null; return draw(); }
      if (e.target.closest('[data-w-cancel]')) return finish(null);
      const p = e.target.closest('[data-w-pick]');
      if (p) finish((people || []).find((x) => x.id === p.dataset.wPick));
    });
    d.addEventListener('input', (e) => { if (e.target.matches('[data-w-q]')) { q = e.target.value; draw(); } });
    d.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.matches('[data-w-q]')) { e.preventDefault(); d.querySelector('[data-w-pick]')?.click(); } });
    d.addEventListener('cancel', (e) => { e.preventDefault(); finish(null); });
    d.addEventListener('close', () => d.remove());
    d.showModal();
    draw();
    if (!people) call('/api/station/people').then((r) => { people = r.people; if (!still) draw(); }).catch((err) => { people = []; hubHelpers?.toast?.(err.message); draw(); });
  });
}

// The Stock tile's code, its every call made as the person chosen.
async function stockAs(person) {
  const stock = await import('./stock-ui.js');
  const h = hubHelpers || {};
  stock.init({
    api: (path, options = {}) => h.api(path, { ...options, headers: { 'content-type': 'application/json', 'x-hub-station': '1', 'x-hub-as': person.id } }),
    esc, toast: h.toast || (() => {}), saveFile: h.saveFile, me: () => ({ jiraBaseUrl: board?.jiraBaseUrl || '' }),
    logFromStock: () => h.toast?.('Log time from your own sign-in.'),
  });
  return stock;
}

// Anything scanned on the board: who's scanning, then in or out.
async function handleScan(code) {
  const person = await askWho();
  if (!person) return;
  const stock = await stockAs(person);
  let info = null;
  try { info = await hubHelpers.api(`/api/stock/scan-info?code=${encodeURIComponent(code)}`, { headers: { 'content-type': 'application/json', 'x-hub-station': '1', 'x-hub-as': person.id } }); }
  catch (err) {
    // Not on record: it's arriving, so into Intake to take it in.
    if (err.status === 404) return openStock(person, { intake: code });
    found = { code, error: err.status === 403 ? `Stock isn't open to ${person.name}. It's opened to people in Admin → Permissions.` : err.message }; draw(); return;
  }
  // A label on stock not put away yet: Intake carries on with putting it away.
  if (info.waiting) return openStock(person, { intake: code });
  const choice = await chooseInOut(info);
  if (choice === 'in') return openStock(person, { intake: code });
  if (choice === 'out') { stock.openScanOut(code, info); return watchOut(); }
  if (choice === 'look') { try { found = { code, r: await call(`/api/station/lookup?code=${encodeURIComponent(code)}`) }; } catch (err) { found = { code, error: err.message }; } draw(); }
}

function chooseInOut(info) {
  return new Promise((resolve) => {
    const d = document.createElement('dialog');
    d.className = 'station-who-dialog';
    document.body.appendChild(d);
    d.innerHTML = `<h2>${esc(info.item.name)}</h2><p class="muted">${info.label ? `Label ${esc(info.label)}` : esc(info.item.code || '')}${info.location ? ` · ${esc(info.location)}` : ''} · ${info.free} ${esc(info.item.unit || '')} free</p>
      <div class="station-who-btns"><button class="btn" data-c="out" autofocus>Scan it out</button><button class="btn" data-c="in">Take more in</button><button class="btn secondary" data-c="look">Just look it up</button><button class="linklike" data-c="">Cancel</button></div>`;
    const finish = (c) => { resolve(c); d.close(); };
    d.addEventListener('click', (e) => { const b = e.target.closest('[data-c]'); if (b) finish(b.dataset.c || null); });
    d.addEventListener('cancel', (e) => { e.preventDefault(); finish(null); });
    d.addEventListener('close', () => d.remove());
    d.showModal();
  });
}

// The board catches up once the scan-out pop-up closes, and the scan box is ready for the next.
function watchOut() {
  const t = setInterval(() => {
    if (document.querySelector('dialog.st-out')) return;
    clearInterval(t);
    if (lastWho) lastWho.at = Date.now();
    if (mode === 'board') { load(); hostView.querySelector('[data-station-scan] input')?.focus(); }
  }, 500);
}

// The Stock tile, as on any device, with every call made as the person chosen.
async function openStock(person, { intake = null } = {}) {
  who = person; mode = 'stock'; lastTouch = Date.now();
  const stock = await stockAs(person);
  stock.standalone(true);
  hostBand.innerHTML = `<div class="station-as"><div><h1>Stock</h1><p class="sub">Scanning as <strong>${esc(who.name)}</strong></p></div>
    <div class="station-as-btns"><button class="btn secondary" data-station-stock>Not ${esc(who.name.split(' ')[0])}?</button><button class="btn" data-station-board>Back to the board</button></div></div>`;
  hostView.innerHTML = '<p class="muted">Loading…</p>';
  try { hostView.innerHTML = await stock.render(); } catch (err) { hostView.innerHTML = `<p class="bad">${esc(err.message)}</p>`; }
  if (intake) await stock.intakeCode(intake);
  hostView.querySelector('[data-st-scanbox]')?.focus();
}

async function backToBoard() {
  if (mode === 'stock') (await import('./stock-ui.js')).standalone(false);
  if (lastWho && who) lastWho.at = Date.now();
  mode = 'board'; who = null;
  draw();
  load();
}

async function load() {
  try { board = await call('/api/station/board'); } catch (err) { board = board || {}; printer.error = err.message; }
  draw();
}

export function mountStation(view, band, { onUseHub, helpers = null }) {
  hostView = view; hostBand = band; useHub = onUseHub; hubHelpers = helpers;
  installScanEnter();
  document.body.classList.add('station-mode');
  draw();
  load();
  startPrinting(() => { const p = view.querySelector('.station-printer'); if (p) p.outerHTML = printerHtml(); });
  setInterval(load, 60_000);
  setInterval(() => { const c = document.querySelector('[data-station-clock]'); if (c) c.textContent = when(new Date().toISOString()); }, 20_000);
  // The page itself reloads every few hours so the station picks up hub updates.
  setTimeout(() => location.reload(), 4 * 3600_000);
  // Stock left alone for a while goes back to the board, so the next person doesn't scan as the last.
  for (const ev of ['pointerdown', 'keydown']) addEventListener(ev, () => { lastTouch = Date.now(); }, { capture: true, passive: true });
  setInterval(() => { if (mode !== 'board' && Date.now() - lastTouch > IDLE_MS) backToBoard(); }, 30_000);
  const bandClick = async (event) => {
    if (!document.body.classList.contains('station-mode')) return;
    if (event.target.closest('[data-station-board]')) { event.stopPropagation(); return backToBoard(); }
    if (event.target.closest('[data-station-stock]')) {
      event.stopPropagation();
      // "Not them?" from inside Stock always asks afresh.
      const person = await askWho({ fresh: mode === 'stock' });
      if (person) openStock(person);
      return;
    }
    if (event.target.closest('[data-station-in]')) { event.stopPropagation(); const person = await askWho(); if (person) openStock(person); return; }
    if (event.target.closest('[data-station-out]')) { event.stopPropagation(); const person = await askWho(); if (person) { (await stockAs(person)).openScanOut(); watchOut(); } return; }
  };
  band.addEventListener('click', bandClick);
  view.addEventListener('click', bandClick);
  view.addEventListener('click', async (event) => {
    if (!document.body.classList.contains('station-mode') || mode !== 'board') return;
    if (event.target.closest('[data-station-hub]')) { event.stopPropagation(); document.body.classList.remove('station-mode'); useHub?.(); return; }
    if (event.target.closest('[data-station-clear]')) { found = null; draw(); return; }
    if (event.target.closest('[data-station-test]')) {
      try { await call('/api/station/test', { method: 'POST', body: '{}' }); } catch (err) { printer.error = err.message; }
      draw();
    }
  });
  view.addEventListener('submit', async (event) => {
    if (mode !== 'board') return;
    const form = event.target.closest('[data-station-scan]');
    if (!form) return;
    event.preventDefault();
    const code = form.code.value.trim();
    if (!code) return;
    form.code.value = '';
    found = null;
    return handleScan(code);
  });
}
