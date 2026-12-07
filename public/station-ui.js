// The workshop station: the shared tablet sign-in on the workshop PC. It shows the stock board and,
// while it's open, prints the labels anyone sends to the workshop printer: the PC's default printer,
// with Chrome started with --kiosk --kiosk-printing so they print without a dialog.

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

// One job: its labels as a PDF at the label size, printed from a hidden frame.
async function printJob(job, size) {
  const { labelsPdf } = await import('./label-pdf.js');
  const url = URL.createObjectURL(labelsPdf(job.labels, size));
  const frame = document.createElement('iframe');
  frame.className = 'station-print-frame';
  frame.title = 'Printing';
  document.body.appendChild(frame);
  try {
    await new Promise((resolve, reject) => { frame.onload = resolve; frame.onerror = reject; frame.src = url; setTimeout(resolve, 4000); });
    await sleep(600);
    frame.contentWindow.focus();
    frame.contentWindow.print();
    await sleep(2500);
  } finally {
    setTimeout(() => { frame.remove(); URL.revokeObjectURL(url); }, 30_000);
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
let hostView = null;
let hostBand = null;
let useHub = null;

const when = (iso) => (iso ? new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }) : '');
const day = (iso) => (iso ? new Date(`${String(iso).slice(0, 10)}T12:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }) : '');
const ACTIONS = { intake: 'Taken in', putaway: 'Put away', pick: 'Picked', 'bin-take': 'Taken from a bin', 'bin-return': 'Back in a bin', return: 'Returned', consume: 'Used', complete: 'Hardware complete', quarantine: 'Quarantined', relocate: 'Moved', check: 'Counted' };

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
  if (!hostView) return;
  const b = board || {};
  const orderRow = (o) => `<li><strong>${esc(o.key)}</strong> ${esc(o.summary || o.orderSummary || '')} <span class="muted">${esc(o.customer || '')}</span>${o.priority && o.priority !== 'Normal' ? ` <span class="pill">${esc(o.priority)}</span>` : ''}${o.neededBy ? ` <span class="muted small">by ${day(o.neededBy)}</span>` : ''}</li>`;
  hostBand.innerHTML = `<h1>Workshop station</h1><p class="sub">${new Date().toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' })} · <span data-station-clock>${when(new Date().toISOString())}</span></p>`;
  hostView.innerHTML = `<div class="station">
    <div class="station-top">
      <form class="station-scan" data-station-scan><input name="code" placeholder="Scan or type a code: a shelf, a bin, an item or a label" autocomplete="off" aria-label="Scan or type a code" autofocus><button class="btn">Look up</button></form>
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

async function load() {
  try { board = await call('/api/station/board'); } catch (err) { board = board || {}; printer.error = err.message; }
  draw();
}

export function mountStation(view, band, { onUseHub }) {
  hostView = view; hostBand = band; useHub = onUseHub;
  document.body.classList.add('station-mode');
  draw();
  load();
  startPrinting(() => { const p = view.querySelector('.station-printer'); if (p) p.outerHTML = printerHtml(); });
  setInterval(load, 60_000);
  setInterval(() => { const c = document.querySelector('[data-station-clock]'); if (c) c.textContent = when(new Date().toISOString()); }, 20_000);
  // The page itself reloads every few hours so the station picks up hub updates.
  setTimeout(() => location.reload(), 4 * 3600_000);
  view.addEventListener('click', async (event) => {
    if (!document.body.classList.contains('station-mode')) return;
    if (event.target.closest('[data-station-hub]')) { event.stopPropagation(); document.body.classList.remove('station-mode'); useHub?.(); return; }
    if (event.target.closest('[data-station-clear]')) { found = null; draw(); return; }
    if (event.target.closest('[data-station-test]')) {
      try { await call('/api/station/test', { method: 'POST', body: '{}' }); } catch (err) { printer.error = err.message; }
      draw();
    }
  });
  view.addEventListener('submit', async (event) => {
    const form = event.target.closest('[data-station-scan]');
    if (!form) return;
    event.preventDefault();
    const code = form.code.value.trim();
    if (!code) return;
    try { found = { code, r: await call(`/api/station/lookup?code=${encodeURIComponent(code)}`) }; } catch (err) { found = { code, error: err.message }; }
    draw();
  });
}
