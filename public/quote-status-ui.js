// The Sales tile's Quote status tab: every quote in Quoter, its status and totals, what sales expect
// of it, and the conversion figures that follow.

let H = null; // helpers from the hub: api, esc, toast, saveFile, render, me
const view = document.getElementById('view');
const WON = ['accepted', 'ordered', 'won', 'fulfilled'];
const STATUS_NAMES = { draft: 'Draft', pending: 'Pending', accepted: 'Accepted', ordered: 'Ordered', won: 'Won', fulfilled: 'Fulfilled', lost: 'Lost', expired: 'Expired', declined: 'Declined' };
const VIEWS = [['quotes', 'Quotes'], ['customers', 'Customers'], ['team', 'Sales team'], ['pipeline', 'Upcoming']];

const S = { country: 'uk', year: String(new Date().getFullYear()), status: 'all', owner: '', search: '', show: 'quotes', open: null, log: null, data: null, sort: 'created', error: null };

export function init(helpers) {
  if (H) { H = helpers; return; }
  H = helpers;
  view.addEventListener('click', (e) => { if (here()) onClick(e); });
  view.addEventListener('change', (e) => { if (here()) onChange(e); });
  view.addEventListener('input', (e) => { if (here()) onInput(e); });
}
const here = () => location.hash.startsWith('#/quotes') && view.querySelector('[data-qs-root]');
const esc = (s) => H.esc(s);
const post = (path, body) => H.api(`/api/quote-status/${path}`, { method: 'POST', body: JSON.stringify(body || {}) });

// ---------- formatting ----------
const sym = () => (S.country === 'sa' ? 'R' : '£');
const money = (v) => (v == null ? '—' : `${sym()}${Math.round(v).toLocaleString('en-GB')}`);
const money2 = (v) => (v == null ? '—' : `${sym()}${Number(v).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
const pct = (v) => (v == null || !Number.isFinite(v) ? '—' : `${Math.round(v * 100)}%`);
const dayText = (d) => (d ? new Date(`${String(d).slice(0, 10)}T12:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '—');
const monthText = (m) => (m ? new Date(`${m}-15T12:00:00Z`).toLocaleDateString('en-GB', { month: 'short', year: 'numeric' }) : '—');
const created = (r) => (r.published_at || r.created_at || '').slice(0, 10);
const isWon = (r) => WON.includes(r.status);
const statusChip = (s) => `<span class="qs-status qs-${esc(s || 'none')}">${esc(STATUS_NAMES[s] || s || '—')}</span>`;
const number = (r) => `${r.number || '—'}${r.revision > 1 && !/\bv\d+$/i.test(r.number || '') ? ` V${r.revision}` : ''}`;

// ---------- the figures ----------

// Quotes for the country, year and person chosen (drafts aside), before the status and search filters.
function base() {
  return (S.data?.rows || []).filter((r) => r.country === S.country && r.status !== 'draft'
    && (S.year === 'all' || created(r).startsWith(S.year)) && (!S.owner || r.owner_name === S.owner));
}
function shown() {
  const q = S.search.trim().toLowerCase();
  const rows = S.status === 'draft' ? (S.data?.rows || []).filter((r) => r.country === S.country && r.status === 'draft' && (!S.owner || r.owner_name === S.owner)) : base();
  return rows.filter((r) => (S.status === 'all' || S.status === 'draft' || (S.status === 'won' ? isWon(r) : r.status === S.status))
    && (!q || [r.number, r.customer, r.name, r.owner_name].some((x) => String(x || '').toLowerCase().includes(q))))
    .sort((a, b) => ({ created: () => created(b).localeCompare(created(a)), value: () => (b.one_time || 0) - (a.one_time || 0), customer: () => String(a.customer || '').localeCompare(String(b.customer || '')),
      expected: () => String(a.expected_month || '9999').localeCompare(String(b.expected_month || '9999')) }[S.sort] || (() => 0))());
}
// Each customer's conversion rate over every quote for the country, which is a quote's confidence unless one's been given.
function conversions() {
  const by = new Map();
  for (const r of (S.data?.rows || []).filter((x) => x.country === S.country && x.status !== 'draft')) {
    const k = r.customer || '';
    const c = by.get(k) || { total: 0, won: 0 };
    c.total++; if (isWon(r)) c.won++;
    by.set(k, c);
  }
  return new Map([...by].map(([k, c]) => [k, c.total ? c.won / c.total : null]));
}
const confidenceOf = (r, conv) => (r.confidence != null ? r.confidence : conv.get(r.customer || '') ?? null);

function groupBy(rows, key) {
  const m = new Map();
  for (const r of rows) { const k = key(r) || '—'; if (!m.has(k)) m.set(k, []); m.get(k).push(r); }
  return m;
}
const sum = (rows, f = (r) => r.one_time || 0) => rows.reduce((t, r) => t + f(r), 0);
const daysToWin = (r) => (r.won_date && created(r) ? Math.max(0, (new Date(r.won_date) - new Date(created(r))) / 86_400_000) : null);
const avg = (xs) => { const v = xs.filter((x) => x != null); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; };

// ---------- drawing ----------

export async function html() {
  if (!S.data) {
    try { S.data = await H.api('/api/quote-status'); S.error = null; } catch (err) { S.error = err.message; }
  }
  if (S.error) return `<div class="card"><p class="bad">${esc(S.error)}</p></div>`;
  const rows = base();
  const won = rows.filter(isWon), lost = rows.filter((r) => r.status === 'lost'), pending = rows.filter((r) => r.status === 'pending');
  const years = [...new Set((S.data.rows || []).map((r) => created(r).slice(0, 4)).filter(Boolean))].sort().reverse();
  if (!years.includes(S.year) && S.year !== 'all') years.unshift(S.year);
  const owners = [...new Set((S.data.rows || []).filter((r) => r.country === S.country).map((r) => r.owner_name).filter(Boolean))].sort();
  const countries = new Set((S.data.rows || []).map((r) => r.country));
  const cards = `<div class="qs-cards">
      ${card('Total pipeline value', money(sum(rows)), `${rows.length} ${rows.length === 1 ? 'quote' : 'quotes'}`)}
      ${card('Pending pipeline', money(sum(pending)), `${pending.length} active`)}
      ${card('Lost quotes', String(lost.length), `Lost value ${money(sum(lost))}`)}
      ${card('Conversion rate', pct(rows.length ? won.length / rows.length : null), `Won ${won.length} | Lost ${lost.length}`)}
    </div>`;
  const bar = `<div class="qs-bar">
      ${countries.size > 1 || S.country !== 'uk' ? `<span class="segment" role="group" aria-label="Country">${[['uk', 'UK'], ['sa', 'Africa']].map(([k, l]) => `<button class="seg${S.country === k ? ' on' : ''}" data-qs-country="${k}">${l}</button>`).join('')}</span>` : ''}
      <label>Created in<select data-qs-year>${[...years.map((y) => [y, y]), ['all', 'Any year']].map(([k, l]) => `<option value="${k}"${S.year === k ? ' selected' : ''}>${l}</option>`).join('')}</select></label>
      <label>Quoted by<select data-qs-owner><option value="">Everyone</option>${owners.map((o) => `<option${S.owner === o ? ' selected' : ''}>${esc(o)}</option>`).join('')}</select></label>
      <span class="segment" role="group" aria-label="View">${VIEWS.map(([k, l]) => `<button class="seg${S.show === k ? ' on' : ''}" data-qs-show="${k}">${l}</button>`).join('')}</span>
    </div>`;
  const body = { quotes: quotesHtml, customers: customersHtml, team: teamHtml, pipeline: pipelineHtml }[S.show]();
  return `<div data-qs-root>${bar}${cards}${body}</div>`;
}
const card = (label, value, sub) => `<div class="qs-card"><span>${esc(label)}</span><strong>${value}</strong><small>${esc(sub)}</small></div>`;

function quotesHtml() {
  const rows = shown();
  const conv = conversions();
  const filters = `<div class="qs-bar">
      <span class="segment" role="group" aria-label="Status">${[['all', 'All'], ['pending', 'Pending'], ['won', 'Won'], ['lost', 'Lost'], ['draft', 'Drafts']].map(([k, l]) => `<button class="seg${S.status === k ? ' on' : ''}" data-qs-status="${k}">${l}</button>`).join('')}</span>
      <input type="search" data-qs-search placeholder="Search quote, customer or name" value="${esc(S.search)}" aria-label="Search">
      <label>Sort<select data-qs-sort>${[['created', 'Newest'], ['value', 'Value'], ['customer', 'Customer'], ['expected', 'Expected month']].map(([k, l]) => `<option value="${k}"${S.sort === k ? ' selected' : ''}>${l}</option>`).join('')}</select></label>
      <button class="btn secondary" data-qs-csv>Download CSV</button>
    </div>`;
  if (!rows.length) return `${filters}<div class="card"><p class="muted" style="margin:0">${(S.data.rows || []).length ? 'No quotes match.' : 'No quotes yet. They arrive here as Quoter sends them.'}</p></div>`;
  const body = rows.slice(0, 400).map((r) => {
    const open = S.open === r.id;
    return `<tr class="qs-row${open ? ' on' : ''}" data-qs-open="${r.id}" tabindex="0">
        <td><strong>${esc(number(r))}</strong><small class="muted">${esc(r.name || '')}</small></td>
        <td>${esc(r.customer || '—')}<small class="muted">${esc(r.owner_name || '')}</small></td>
        <td>${dayText(created(r))}</td><td>${statusChip(r.status)}${r.won_date ? `<small class="muted">Won ${dayText(r.won_date)}</small>` : ''}</td>
        <td class="num">${money2(r.one_time)}${r.monthly ? `<small class="muted">+ ${money2(r.monthly)} a month</small>` : ''}</td>
        <td class="num">${pct(confidenceOf(r, conv))}${r.confidence != null ? '<small class="muted">set</small>' : ''}</td><td>${monthText(r.expected_month)}</td></tr>
      ${open ? `<tr class="qs-detail"><td colspan="7">${detailHtml(r)}</td></tr>` : ''}`;
  }).join('');
  return `${filters}<div class="card qs-table-card"><div class="table-wrap"><table class="qs-table">
      <thead><tr><th>Quote</th><th>Customer and who quoted</th><th>Created</th><th>Status</th><th class="num">Value</th><th class="num">Confidence</th><th>Expected</th></tr></thead>
      <tbody>${body}</tbody></table></div>
      <p class="help">${rows.length > 400 ? `The first 400 of ${rows.length}. ` : ''}Click a quote for its details, what's expected of it and its history. Confidence is the customer's conversion rate unless one is set.</p></div>`;
}

function detailHtml(r) {
  const f = (field, label, input) => `<label>${label}${input}</label>`;
  const val = (k) => esc(r[k] ?? '');
  const log = S.log?.id === r.id ? S.log.rows : null;
  return `<div class="qs-detail-box">
      <div class="qs-detail-head"><span class="muted">${[r.contact_name && `Contact ${esc(r.contact_name)}${r.contact_email ? ` (${esc(r.contact_email)})` : ''}`, r.expiry_date && `Expires ${dayText(r.expiry_date)}`,
        r.source === 'sheet' && !r.quoter_id ? 'From the spreadsheet, until Quoter sends it' : null].filter(Boolean).join(' · ')}</span>
        ${r.hubQuote ? `<button class="btn secondary" data-qs-hub="${r.hubQuote}">Open in the quote builder</button>` : ''}
        ${S.data.canImport ? `<button class="linklike" data-qs-hide="${r.id}">Hide this quote</button>` : ''}</div>
      <div class="qs-fields">
        ${f('expected_month', 'Expected order acceptance month', `<input type="month" data-qs-edit="expected_month" data-id="${r.id}" value="${val('expected_month')}">`)}
        ${f('confidence', 'Confidence of order acceptance (%)', `<input type="number" min="0" max="100" step="1" data-qs-edit="confidence" data-id="${r.id}" value="${r.confidence != null ? Math.round(r.confidence * 1000) / 10 : ''}" placeholder="${(() => { const c = conversions().get(r.customer || ''); return c == null ? '' : Math.round(c * 100); })()}">`)}
        ${f('milestones', 'Milestone allocation (e.g. 70/30 or 50/40/10)', `<input data-qs-edit="milestones" data-id="${r.id}" value="${val('milestones')}">`)}
        ${f('milestone1', 'Milestone 1 expected date', `<input type="date" data-qs-edit="milestone1" data-id="${r.id}" value="${val('milestone1')}">`)}
        ${f('milestone2', 'Milestone 2 expected date', `<input type="date" data-qs-edit="milestone2" data-id="${r.id}" value="${val('milestone2')}">`)}
        ${f('milestone3', 'Milestone 3 expected date', `<input type="date" data-qs-edit="milestone3" data-id="${r.id}" value="${val('milestone3')}">`)}
        ${f('lost_feedback', 'If lost, feedback from the customer', `<textarea rows="2" data-qs-edit="lost_feedback" data-id="${r.id}">${val('lost_feedback')}</textarea>`)}
        ${f('comments', 'Comments', `<textarea rows="2" data-qs-edit="comments" data-id="${r.id}">${val('comments')}</textarea>`)}
      </div>
      <h3>History</h3>
      ${log == null ? '<p class="muted">Loading…</p>' : log.length ? `<ul class="plain qs-log">${log.map((l) => `<li><span class="muted">${new Date(l.at).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })}</span>
          <strong>${esc(l.field)}</strong>${l.before != null || l.after != null ? `: ${esc(l.before ?? '(blank)')} → ${esc(l.after ?? '(blank)')}` : ''} <span class="muted">by ${esc(l.by_name || 'someone')}</span>${l.comment ? ` <em>${esc(l.comment)}</em>` : ''}</li>`).join('')}</ul>` : '<p class="muted">No changes yet.</p>'}
    </div>`;
}

function customersHtml() {
  const rows = base();
  const groups = [...groupBy(rows, (r) => r.customer)].map(([name, rs]) => {
    const won = rs.filter(isWon), pend = rs.filter((r) => r.status === 'pending'), lost = rs.filter((r) => r.status === 'lost');
    const conv = rs.length ? won.length / rs.length : null;
    return { name, n: rs.length, quoted: sum(rs), won: sum(won), projected: sum(rs) * (conv || 0), pending: sum(pend), nPend: pend.length, nLost: lost.length, nWon: won.length, conv, days: avg(won.map(daysToWin)) };
  }).sort((a, b) => b.quoted - a.quoted);
  if (!groups.length) return '<div class="card"><p class="muted" style="margin:0">No quotes for these choices.</p></div>';
  return `<div class="card"><h2 style="margin-top:0">Customer conversion</h2><div class="table-wrap"><table class="qs-table qs-num">
      <thead><tr><th>Customer</th><th>Quotes</th><th>Total quoted</th><th>Total won</th><th>Projected spend</th><th>Pending pipeline</th><th>Pending</th><th>Lost</th><th>Won</th><th>Conversion</th><th>Days to win</th></tr></thead>
      <tbody>${groups.map((g) => `<tr><td>${esc(g.name)}</td><td>${g.n}</td><td>${money(g.quoted)}</td><td>${money(g.won)}</td><td>${money(g.projected)}</td><td>${money(g.pending)}</td><td>${g.nPend}</td><td>${g.nLost}</td><td>${g.nWon}</td><td>${pct(g.conv)}</td><td>${g.days == null ? '—' : Math.round(g.days)}</td></tr>`).join('')}</tbody></table></div>
      <p class="help">Projected spend is the total quoted times the customer's conversion rate. Days to win runs from a quote's creation to its won date.</p></div>`;
}

function teamHtml() {
  const rows = base();
  const people = [...groupBy(rows, (r) => r.owner_name)].map(([name, rs]) => ({ name, n: rs.length, value: sum(rs), pend: rs.filter((r) => r.status === 'pending').length, lost: rs.filter((r) => r.status === 'lost').length,
    won: rs.filter(isWon).length, wonValue: sum(rs.filter(isWon)) })).sort((a, b) => b.value - a.value);
  const total = sum(rows);
  const statuses = [['Pending', rows.filter((r) => r.status === 'pending'), 'Active pipeline'], ['Lost', rows.filter((r) => r.status === 'lost'), 'Unsuccessful'], ['Won / converted', rows.filter(isWon), 'Closed won']];
  return `<div class="card"><h2 style="margin-top:0">By who quoted</h2><div class="table-wrap"><table class="qs-table qs-num">
      <thead><tr><th>Quoted by</th><th>Quotes</th><th>Pipeline</th><th>Pending</th><th>Lost</th><th>Won</th><th>Won value</th><th>Conversion</th></tr></thead>
      <tbody>${people.map((p) => `<tr><td>${esc(p.name)}</td><td>${p.n}</td><td>${money(p.value)}</td><td>${p.pend}</td><td>${p.lost}</td><td>${p.won}</td><td>${money(p.wonValue)}</td><td>${pct(p.n ? p.won / p.n : null)}</td></tr>`).join('')}
        <tr class="qs-total"><td>Team total</td><td>${rows.length}</td><td>${money(total)}</td><td>${statuses[0][1].length}</td><td>${statuses[1][1].length}</td><td>${statuses[2][1].length}</td><td>${money(sum(statuses[2][1]))}</td><td>${pct(rows.length ? statuses[2][1].length / rows.length : null)}</td></tr></tbody></table></div></div>
    <div class="card"><h2 style="margin-top:0">By status</h2><div class="table-wrap"><table class="qs-table qs-num">
      <thead><tr><th>Status</th><th>Quotes</th><th>Total value</th><th>Of the pipeline</th><th>Outcome</th></tr></thead>
      <tbody>${statuses.map(([l, rs, o]) => `<tr><td>${l}</td><td>${rs.length}</td><td>${money(sum(rs))}</td><td>${pct(total ? sum(rs) / total : null)}</td><td>${o}</td></tr>`).join('')}</tbody></table></div></div>`;
}

function pipelineHtml() {
  const now = new Date();
  const months = [0, 1, 2].map((i) => { const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + i, 15)); return d.toISOString().slice(0, 7); });
  const all = (S.data.rows || []).filter((r) => r.country === S.country && r.status !== 'draft' && (!S.owner || r.owner_name === S.owner));
  const upcoming = all.filter((r) => r.status === 'pending' && months.includes(r.expected_month)).sort((a, b) => a.expected_month.localeCompare(b.expected_month) || (b.one_time || 0) - (a.one_time || 0));
  const conv = conversions();
  const weighted = upcoming.reduce((t, r) => t + (r.one_time || 0) * (confidenceOf(r, conv) ?? 0), 0);
  const won = base().filter(isWon);
  const k = (x) => `${sym()}${x.toLocaleString('en-GB')}`;
  const bands = [[`Up to ${k(20000)}`, 0, 20000], [`${k(20000)} to ${k(50000)}`, 20000, 50000], [`Over ${k(50000)}`, 50000, Infinity]].map(([l, lo, hi]) => {
    const rs = won.filter((r) => (r.one_time || 0) >= lo && (r.one_time || 0) < hi);
    return { l, n: rs.length, days: avg(rs.map(daysToWin)) };
  });
  return `<div class="qs-cards">
      ${card('Upcoming projected revenue', money(sum(upcoming)), `${money(weighted)} at each quote's confidence`)}
      ${card('Scheduled deals', String(upcoming.length), 'Pending, expected in the window')}
      ${card('Target closing window', `${monthText(months[0])} – ${monthText(months[2])}`, 'This month and the next two')}
    </div>
    <div class="card"><h2 style="margin-top:0">Expected in the next three months</h2>
      ${upcoming.length ? `<div class="table-wrap"><table class="qs-table"><thead><tr><th>Quote</th><th>Customer</th><th>Quote name</th><th>Quoted by</th><th>Expected</th><th class="num">Confidence</th><th class="num">Value</th></tr></thead>
        <tbody>${upcoming.map((r) => `<tr class="qs-row" data-qs-goto="${r.id}" tabindex="0"><td><strong>${esc(number(r))}</strong></td><td>${esc(r.customer || '—')}</td><td>${esc(r.name || '—')}</td><td>${esc(r.owner_name || '—')}</td><td>${monthText(r.expected_month)}</td>
          <td class="num">${pct(confidenceOf(r, conv))}</td><td class="num">${money(r.one_time)}</td></tr>`).join('')}</tbody></table></div>`
        : '<p class="muted" style="margin:0">No pending quotes have an expected month in the window. Set one on a quote under Quotes.</p>'}</div>
    <div class="card"><h2 style="margin-top:0">Average time to win</h2><div class="table-wrap"><table class="qs-table qs-num"><thead><tr><th>Value</th><th>Won</th><th>Average days</th></tr></thead>
      <tbody>${bands.map((b) => `<tr><td>${esc(b.l)}</td><td>${b.n}</td><td>${b.days == null ? '—' : Math.round(b.days * 10) / 10}</td></tr>`).join('')}</tbody></table></div>
      <p class="help">Quotes won among those created in the period chosen, from creation to the won date.</p></div>`;
}

// ---------- events ----------

async function redraw() { await H.render(); }
async function loadLog(id) {
  try { const r = await H.api(`/api/quote-status/history?id=${id}`); if (S.open === id) { S.log = { id, rows: r.log }; await redraw(); } } catch (err) { H.toast(err.message); }
}

async function onClick(e) {
  const t = (sel) => e.target.closest(sel);
  const b = t('[data-qs-country]') || t('[data-qs-show]') || t('[data-qs-status]');
  if (b) {
    if (b.dataset.qsCountry) { S.country = b.dataset.qsCountry; S.owner = ''; }
    if (b.dataset.qsShow) S.show = b.dataset.qsShow;
    if (b.dataset.qsStatus) S.status = b.dataset.qsStatus;
    S.open = null; return redraw();
  }
  const go = t('[data-qs-goto]');
  if (go) { S.show = 'quotes'; S.status = 'all'; S.search = ''; S.open = Number(go.dataset.qsGoto); S.log = null; await redraw(); loadLog(S.open); return; }
  const hub = t('[data-qs-hub]');
  if (hub) { e.preventDefault(); return H.openQuote(Number(hub.dataset.qsHub)); }
  const hide = t('[data-qs-hide]');
  if (hide) {
    if (!confirm('Hide this quote from the lists and figures? It can be brought back from the database.')) return;
    try { await post('hide', { id: Number(hide.dataset.qsHide) }); S.data.rows = S.data.rows.filter((r) => r.id !== Number(hide.dataset.qsHide)); S.open = null; await redraw(); } catch (err) { H.toast(err.message); }
    return;
  }
  if (t('[data-qs-csv]')) return downloadCsv();
  if (t('.qs-detail')) return;
  const row = t('[data-qs-open]');
  if (row) {
    const id = Number(row.dataset.qsOpen);
    S.open = S.open === id ? null : id; S.log = null;
    await redraw();
    if (S.open) loadLog(id);
  }
}

async function onChange(e) {
  const el = e.target;
  if (el.matches('[data-qs-year]')) { S.year = el.value; S.open = null; return redraw(); }
  if (el.matches('[data-qs-owner]')) { S.owner = el.value; S.open = null; return redraw(); }
  if (el.matches('[data-qs-sort]')) { S.sort = el.value; return redraw(); }
  if (el.matches('[data-qs-edit]')) {
    const id = Number(el.dataset.id);
    try {
      const r = await post('edit', { id, field: el.dataset.qsEdit, value: el.value });
      const i = S.data.rows.findIndex((x) => x.id === id);
      if (i >= 0) S.data.rows[i] = { ...S.data.rows[i], ...r.row };
      H.toast('Saved');
      S.log = null; await redraw(); loadLog(id);
    } catch (err) { H.toast(err.message); }
  }
}

let searchTimer = null;
function onInput(e) {
  if (!e.target.matches('[data-qs-search]')) return;
  S.search = e.target.value;
  clearTimeout(searchTimer);
  searchTimer = setTimeout(async () => {
    const pos = e.target.selectionStart;
    await redraw();
    const box = view.querySelector('[data-qs-search]');
    if (box) { box.focus(); box.setSelectionRange(pos, pos); }
  }, 250);
}

function downloadCsv() {
  const conv = conversions();
  const head = ['Quote number', 'Quoted by', 'Customer', 'Created', 'Quote name', 'Status', 'Won date', 'One-time total', 'Monthly total', 'Confidence', 'Expected month', 'Milestone allocation', 'Milestone 1', 'Milestone 2', 'Milestone 3', 'If lost, feedback', 'Comments'];
  const cell = (v) => { const s = v == null ? '' : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const lines = shown().map((r) => [number(r), r.owner_name, r.customer, created(r), r.name, r.status, r.won_date, r.one_time, r.monthly, confidenceOf(r, conv) == null ? '' : Math.round(confidenceOf(r, conv) * 100) / 100,
    r.expected_month, r.milestones, r.milestone1, r.milestone2, r.milestone3, r.lost_feedback, r.comments].map(cell).join(','));
  H.saveFile(new Blob([[head.join(','), ...lines].join('\n')], { type: 'text/csv' }), `Quote status ${S.country === 'sa' ? 'Africa' : 'UK'} ${S.year === 'all' ? 'all years' : S.year}.csv`);
}

// Fresh figures next time the tab is opened.
export function forget() { S.data = null; S.open = null; S.log = null; }
