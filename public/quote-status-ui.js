// The Sales tile's Quote status tab: every quote in Quoter, its status and totals, what sales expect
// of it, and the conversion figures that follow.

import { buildModel, BANDS, bandOf, typeOf, percentile } from './quote-likelihood.js';

let H = null; // helpers from the hub: api, esc, toast, saveFile, render, me
const view = document.getElementById('view');
const WON = ['accepted', 'ordered', 'won', 'fulfilled'];
const STATUS_NAMES = { draft: 'Draft', pending: 'Pending', accepted: 'Accepted', ordered: 'Ordered', won: 'Won', fulfilled: 'Fulfilled', lost: 'Lost', expired: 'Expired', declined: 'Declined' };
const VIEWS = [['quotes', 'Quotes'], ['customers', 'Customers'], ['team', 'Sales team'], ['pipeline', 'Upcoming'], ['insights', 'Insights']];

const TEAM_NAMES = { projecting: 'Projecting', service: 'Service' };
const S = { team: '', checking: false, country: 'uk', year: String(new Date().getFullYear()), status: 'all', owner: '', search: '', show: 'quotes', open: null, log: null, data: null, sort: 'created', error: null };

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
const eur2 = (v) => (v == null ? '—' : `€${Number(v).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
const money2 = (v) => (v == null ? '—' : `${sym()}${Number(v).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
const pct = (v) => (v == null || !Number.isFinite(v) ? '—' : `${Math.round(v * 100)}%`);
const dayText = (d) => (d ? new Date(`${String(d).slice(0, 10)}T12:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '—');
const monthText = (m) => (m ? new Date(`${m}-15T12:00:00Z`).toLocaleDateString('en-GB', { month: 'short', year: 'numeric' }) : '—');
const created = (r) => (r.published_at || r.created_at || '').slice(0, 10);
const isWon = (r) => WON.includes(r.status);
// Quoter's own stage where it's known (Published, Sent: opened, Won: ordered…), else the status.
const statusChip = (s, stage = null) => {
  const label = stage || STATUS_NAMES[s] || s || '—';
  const [head, detail] = String(label).split(': ');
  const cls = s === 'pending' && /^sent/i.test(label) ? 'sent' : s;
  return `<span class="qs-status qs-${esc(cls || 'none')}">${esc(head)}</span>${detail ? `<small class="muted">${esc(detail)}</small>` : ''}`;
};
const isSent = (r) => r.status === 'pending' && /^sent/i.test(r.stage || '');
const number = (r) => `${r.number || '—'}${r.revision > 1 && !/\bv\d+$/i.test(r.number || '') ? ` V${r.revision}` : ''}`;

// ---------- the figures ----------

// Quotes for the country, year and person chosen (drafts aside), before the status and search filters.
// The quotes that count: not removed, only the furthest-along of quotes sharing a number, and not pending
// quotes that have gone two months without an update (unless asked for). Quotes the last full check didn't
// find in Quoter are kept apart, in their own list.
const counted = (r) => !r.hidden && !r.dup_of && !r.not_in_quoter && (S.showStale || !r.stale);
const missingRows = () => (S.data?.rows || []).filter((r) => r.country === S.country && r.not_in_quoter && !r.hidden);
const live = () => (S.data?.rows || []).filter(counted);
// The period quotes are counted over: rolling months, the financial year (from 1 May), or a calendar year.
const PERIODS = [['m1', 'Last month'], ['m3', 'Last 3 months'], ['m6', 'Last 6 months'], ['m12', 'Last 12 months'], ['fy', 'This financial year'], ['fyprev', 'Last financial year']];
function periodRange(p = S.year) {
  const today = new Date().toISOString().slice(0, 10);
  const back = (n) => { const d = new Date(`${today}T12:00:00Z`); d.setUTCMonth(d.getUTCMonth() - n); return d.toISOString().slice(0, 10); };
  const y = Number(today.slice(0, 4)), fyStart = today.slice(5) >= '05-01' ? y : y - 1;
  if (/^m\d+$/.test(p)) return [back(Number(p.slice(1))), null];
  if (p === 'fy') return [`${fyStart}-05-01`, null];
  if (p === 'fyprev') return [`${fyStart - 1}-05-01`, `${fyStart}-05-01`];
  if (/^\d{4}$/.test(p)) return [`${p}-01-01`, `${Number(p) + 1}-01-01`];
  return [null, null];
}
const inPeriod = (day) => { const [from, to] = periodRange(); return (!from || day >= from) && (!to || day < to); };
const periodName = () => (PERIODS.find(([k]) => k === S.year)?.[1] || (S.year === 'all' ? 'Any time' : S.year));

// Drafts, and quotes published but never sent, aren't counted in any figure; they're listed under their own filters.
const notSent = (r) => r.status === 'draft' || (r.status === 'pending' && /^(published|draft)$/i.test(r.stage || ''));
const inView = (r) => r.country === S.country && inPeriod(created(r)) && (!S.owner || r.owner_name === S.owner) && (!S.team || r.team_now === S.team);
function base() {
  return live().filter((r) => inView(r) && !notSent(r));
}
function shown() {
  const q = S.search.trim().toLowerCase();
  const rows = S.status === 'draft' || S.status === 'published' ? live().filter((r) => inView(r) && (S.status === 'draft' ? r.status === 'draft' : r.status === 'pending' && notSent(r)))
    : S.status === 'removed' ? (S.data?.rows || []).filter((r) => r.country === S.country && r.hidden)
    : base();
  return sortRows(rows.filter((r) => (S.status === 'all' || S.status === 'draft' || S.status === 'removed'
      || S.status === 'published' || (S.status === 'won' ? isWon(r) : S.status === 'sent' ? r.status === 'pending' : r.status === S.status))
    && matches(r, q)));
}
const matches = (r, q) => !q || [r.number, r.customer, r.name, r.owner_name].some((x) => String(x || '').toLowerCase().includes(q));
function sortRows(rows) {
  return rows.sort((a, b) => ({ created: () => created(b).localeCompare(created(a)), value: () => (b.one_time || 0) - (a.one_time || 0), customer: () => String(a.customer || '').localeCompare(String(b.customer || '')),
      expected: () => String(a.expected_month || '9999').localeCompare(String(b.expected_month || '9999')) }[S.sort] || (() => 0))());
}
const shownMissing = () => sortRows(missingRows().filter((r) => matches(r, S.search.trim().toLowerCase())));
// The likelihood model for the country, from every quote there (built once per load).
let modelFor = null;
function model() {
  const key = `${S.country}|${S.data?.loadedAt}|${S.showStale}`;
  if (modelFor?.key !== key) modelFor = { key, m: buildModel(live().filter((r) => r.country === S.country && !notSent(r))) };
  return modelFor.m;
}
// A quote's chance of being won: sales' own figure if set, otherwise the model's. Decided quotes are 1 or 0.
function chance(r) {
  if (isWon(r)) return 1;
  if (r.status === 'lost' || r.status === 'expired' || r.status === 'declined') return 0;
  if (r.confidence != null) return r.confidence;
  return model().likelihood(r).p;
}
const sumExpected = (rows) => rows.filter((r) => r.status === 'pending').reduce((t, r) => t + (r.one_time || 0) * chance(r), 0);
const winRate = (rows) => { const d = rows.filter((r) => isWon(r) || r.status === 'lost'); return d.length ? d.filter(isWon).length / d.length : null; };

function groupBy(rows, key) {
  const m = new Map();
  for (const r of rows) { const k = key(r) === '' || key(r) == null ? '—' : key(r); if (!m.has(k)) m.set(k, []); m.get(k).push(r); }
  return m;
}
const sum = (rows, f = (r) => r.one_time || 0) => rows.reduce((t, r) => t + f(r), 0);
const daysToWin = (r) => (r.won_date && created(r) ? Math.max(0, (new Date(r.won_date) - new Date(created(r))) / 86_400_000) : null);
const avg = (xs) => { const v = xs.filter((x) => x != null); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; };

// ---------- drawing ----------

export async function html() {
  if (!S.data) {
    try { S.data = await H.api('/api/quote-status'); S.data.loadedAt = Date.now(); S.error = null; } catch (err) { S.error = err.message; }
  }
  if (S.error) return `<div class="card"><p class="bad">${esc(S.error)}</p></div>`;
  const rows = base();
  const won = rows.filter(isWon), lost = rows.filter((r) => r.status === 'lost'), pending = rows.filter((r) => r.status === 'pending');
  const years = [...new Set((S.data.rows || []).map((r) => created(r).slice(0, 4)).filter(Boolean))].sort().reverse();
  if (!years.includes(S.year) && S.year !== 'all' && !PERIODS.some(([k]) => k === S.year)) years.unshift(S.year);
  const owners = [...new Set((S.data.rows || []).filter((r) => r.country === S.country).map((r) => r.owner_name).filter(Boolean))].sort();
  const countries = new Set((S.data.rows || []).map((r) => r.country));
  const cards = `<div class="qs-cards">
      ${card('Total pipeline value', money(sum(rows)), `${rows.length} ${rows.length === 1 ? 'quote' : 'quotes'}`)}
      ${card('Pending pipeline', money(sum(pending)), `${pending.length} active${(() => { const n = live().filter((r) => inView(r) && notSent(r)).length; return n ? ` · ${n} draft or not sent yet, not counted` : ''; })()}`)}
      ${card('Lost quotes', String(lost.length), `Lost value ${money(sum(lost))}`)}
      ${card('Conversion rate', pct(rows.length ? won.length / rows.length : null), `Won ${won.length} | Lost ${lost.length} · ${pct(winRate(rows))} of decided quotes won`)}
      ${card('Expected from pending', money(sumExpected(pending)), 'Each pending quote\'s value times its likelihood')}
      ${(() => { const w = won.filter((r) => r.oa_value != null); const p = pending.filter((r) => r.oa_value != null);
        return w.length || p.length ? card('On order acknowledgement', money(sum(w, (r) => r.oa_value)), `Invoiced on acceptance of ${w.length} won ${w.length === 1 ? 'quote' : 'quotes'} · ${money(p.reduce((t, r) => t + r.oa_value * chance(r), 0))} expected from pending`) : ''; })()}
    </div>`;
  const bar = `<div class="qs-bar">
      ${countries.size > 1 || S.country !== 'uk' ? `<span class="segment" role="group" aria-label="Country">${[['uk', 'UK'], ['sa', 'Africa']].map(([k, l]) => `<button class="seg${S.country === k ? ' on' : ''}" data-qs-country="${k}">${l}</button>`).join('')}</span>` : ''}
      <label>Created in<select data-qs-year>${[...PERIODS, ...years.map((y) => [y, y]), ['all', 'Any time']].map(([k, l]) => `<option value="${k}"${S.year === k ? ' selected' : ''}>${l}</option>`).join('')}</select></label>
      <label>Team<select data-qs-team><option value="">Both</option>${Object.entries(TEAM_NAMES).map(([k, l]) => `<option value="${k}"${S.team === k ? ' selected' : ''}>${l}</option>`).join('')}</select></label>
      <label>Quoted by<select data-qs-owner><option value="">Everyone</option>${owners.map((o) => `<option${S.owner === o ? ' selected' : ''}>${esc(o)}</option>`).join('')}</select></label>
      <span class="segment" role="group" aria-label="View">${VIEWS.map(([k, l]) => `<button class="seg${S.show === k ? ' on' : ''}" data-qs-show="${k}">${l}</button>`).join('')}</span>
    </div>`;
  const body = { quotes: quotesHtml, customers: customersHtml, team: teamHtml, pipeline: pipelineHtml, insights: insightsHtml }[S.show]();
  return `<div data-qs-root>${bar}${cards}${body}</div>`;
}
const card = (label, value, sub) => `<div class="qs-card"><span>${esc(label)}</span><strong>${value}</strong><small>${esc(sub)}</small></div>`;

function quotesHtml() {
  const rows = shown();
  const filters = `<div class="qs-bar">
      <span class="segment" role="group" aria-label="Status">${[['all', 'All'], ['published', 'Published'], ['sent', 'Sent'], ['won', 'Won'], ['lost', 'Lost'], ['draft', 'Drafts'], ...(S.data.canManage ? [['removed', 'Removed']] : [])].map(([k, l]) => `<button class="seg${S.status === k ? ' on' : ''}" data-qs-status="${k}">${l}</button>`).join('')}</span>
      <input type="search" data-qs-search placeholder="Search quote, customer or name" value="${esc(S.search)}" aria-label="Search">
      <label>Sort<select data-qs-sort>${[['created', 'Newest'], ['value', 'Value'], ['customer', 'Customer'], ['expected', 'Expected month']].map(([k, l]) => `<option value="${k}"${S.sort === k ? ' selected' : ''}>${l}</option>`).join('')}</select></label>
      <button class="btn secondary" data-qs-export${S.exporting ? ' disabled' : ''}>${S.exporting ? 'Preparing report…' : 'Export Report'}</button>
      ${S.data.quoter?.connected ? `<button class="btn secondary" data-qs-check${S.checking ? ' disabled' : ''}>${S.checking ? 'Checking Quoter…' : 'Check Quoter'}</button>` : ''}
    </div>${checkNote()}${jiraMovesNote()}${staleNote()}${missingNote()}${eurNote()}`;
  const missing = S.showMissing ? missingTableHtml() : '';
  const elsewhere = elsewhereHtml(rows);
  if (!rows.length) return `${filters}<div class="card"><p class="muted" style="margin:0">${(S.data.rows || []).length ? 'No quotes match.' : 'No quotes yet. They arrive here as Quoter sends them.'}</p>${elsewhere}</div>${missing}`;
  return `${filters}<div class="card qs-table-card">${tableHtml(rows)}${elsewhere}
      <p class="help">${rows.length > 400 ? `The first 400 of ${rows.length}. ` : ''}Click a quote for its details, why its likelihood is what it is, and its history. Likelihood is worked out from how similar quotes have gone, unless sales set their own.</p></div>${missing}`;
}
// When searching: quotes that match but aren't in the list, and why (another country, removed, under another
// quote with the same number, not sent, outside the period or the person or team chosen); or that nothing in
// the hub matches at all.
function whyNotListed(r, rows = []) {
  if (r.country !== S.country) return `on the ${r.country === 'sa' ? 'South Africa' : 'UK'} tab`;
  if (r.hidden) return 'removed (under Removed)';
  if (r.not_in_quoter) return 'not found in Quoter at the last check (under Not found in Quoter)';
  if (r.dup_of) {
    const top = (S.data.rows || []).find((x) => x.id === r.dup_of);
    if (!top) return 'an earlier version of a quote with the same number';
    const where = rows.some((x) => x.id === top.id) ? 'listed above' : whyNotListed(top, rows);
    return `an earlier version; the current version (${number(top)}, ${STATUS_NAMES[top.status] || top.status || 'no status'}${top.stage ? `: ${top.stage}` : ''}) is ${where}`;
  }
  if (r.stale && !S.showStale) return 'pending with no update for 2 months or more (shown by "Include them" above)';
  if (!inPeriod(created(r))) return `${created(r) ? `dated ${created(r)}` : 'with no date'}, outside ${periodName()}`;
  if (S.owner && r.owner_name !== S.owner) return `quoted by ${r.owner_name || 'nobody named'}, not ${S.owner}`;
  if (S.team && r.team_now !== S.team) return `for ${TEAM_NAMES[r.team_now] || 'no'} team, not the team chosen`;
  if (notSent(r) && S.status !== 'draft' && S.status !== 'published') return r.status === 'draft' ? 'a Draft in the hub (under Drafts)' : 'published but not sent, as far as the hub knows (under Published)';
  return `${STATUS_NAMES[r.status] || r.status || 'no status'}, not the status chosen`;
}
function elsewhereHtml(rows) {
  const q = S.search.trim().toLowerCase();
  if (!q || S.status === 'removed') return '';
  const listed = new Set(rows.map((r) => r.id));
  const others = (S.data?.rows || []).filter((r) => !listed.has(r.id) && matches(r, q));
  if (!others.length) return rows.length ? '' : `<p class="help">Nothing in the hub matches "${esc(S.search.trim())}" at all. Check Quoter reads every quote in Quoter and adds any that are missing.</p>`;
  return `<div class="qs-elsewhere"><p class="help" style="margin-bottom:.3rem">${others.length === 1 ? 'One more quote matches' : `${others.length} more quotes match`} but ${others.length === 1 ? 'isn\'t' : 'aren\'t'} listed here:</p>
    <ul class="help" style="margin-top:0">${others.slice(0, 20).map((r) => `<li><button type="button" class="linklike" data-qs-open="${r.id}">${esc(number(r))}</button>${r.name ? ` ${esc(r.name)}` : ''}: ${esc(whyNotListed(r, rows))}</li>`).join('')}</ul></div>`;
}
function tableHtml(rows) {
  const body = rows.slice(0, 400).map((r) => {
    const open = S.open === r.id;
    return `<tr class="qs-row${open ? ' on' : ''}" data-qs-open="${r.id}" tabindex="0">
        <td><strong>${esc(number(r))}</strong><small class="muted">${esc(r.name || '')}</small></td>
        <td>${esc(r.customer || '—')}<small class="muted">${esc(r.owner_name || '')}</small></td>
        <td>${dayText(created(r))}</td><td>${statusChip(r.status, r.stage)}${r.won_date ? `<small class="muted">Won ${dayText(r.won_date)}</small>` : ''}</td>
        <td class="num">${r.eur ? `${eur2(r.eur_one_time)}<small class="muted">${r.one_time != null ? money2(r.one_time) : 'No euro rate set'}</small>` : money2(r.one_time)}${r.monthly || r.eur_monthly ? `<small class="muted">+ ${r.eur ? eur2(r.eur_monthly) : money2(r.monthly)} a month</small>` : ''}${r.oa_pct != null ? `<small class="muted">${num1(r.oa_pct)}% on order: ${money2(r.oa_value)}</small>` : ''}</td>
        <td class="num">${r.status === 'pending' ? `${pct(chance(r))}${r.confidence != null ? '<small class="muted">set by sales</small>' : ''}` : isWon(r) ? '<span class="muted">Won</span>' : '—'}</td><td>${monthText(r.expected_month)}</td></tr>
      ${open ? `<tr class="qs-detail"><td colspan="7">${detailHtml(r)}</td></tr>` : ''}`;
  }).join('');
  return `<div class="table-wrap"><table class="qs-table">
      <thead><tr><th>Quote</th><th>Customer and who quoted</th><th>Created</th><th>Status</th><th class="num">Value</th><th class="num">Likelihood</th><th>Expected</th></tr></thead>
      <tbody>${body}</tbody></table></div>`;
}
// The quotes the last full check didn't find in Quoter, in a list of their own under the main one.
function missingTableHtml() {
  const rows = shownMissing();
  return `<div class="card qs-table-card qs-missing" id="qs-missing"><div class="qs-detail-head"><h2 style="margin:0">Not found in Quoter</h2><button class="btn secondary small" data-qs-missing>Hide them</button></div>
    <p class="help">From the spreadsheet or added by hand, and not found when every quote in Quoter was last checked. They're left out of the list above and the figures. ${S.data.canManage ? 'Open one to remove it if it shouldn\'t be here; if Quoter sends it later, it moves back into the list.' : 'If Quoter sends one later, it moves back into the list.'}</p>
    ${rows.length ? tableHtml(rows) : '<p class="muted">None match the search.</p>'}
    ${rows.length > 400 ? `<p class="help">The first 400 of ${rows.length}.</p>` : ''}</div>`;
}

let checkTimer = null;
// Where the last check of Quoter got to.
function checkNote() {
  const q = S.data.quoter;
  if (!q?.connected) return '';
  const when = (x) => new Date(x).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  if (q.checking && !q.checking.sweep) {
    // Looks again every 20 seconds while it's going, while this tab is showing.
    clearTimeout(checkTimer);
    checkTimer = setTimeout(() => { if (location.hash.startsWith('#/quotes') && view.querySelector('[data-qs-root]')) reload(); }, 20000);
    const pct = q.checking.total ? Math.min(100, Math.round((q.checking.read / q.checking.total) * 100)) : null;
    return `<div class="qs-check"><p class="muted small"><strong>Checking every quote in Quoter:</strong> ${q.checking.read.toLocaleString('en-GB')}${q.checking.total ? ` of ${q.checking.total.toLocaleString('en-GB')}` : ''} read so far. It carries on every couple of minutes; the list updates as it goes.</p>
      <div class="bar${pct == null ? ' bar-busy' : ''}" aria-hidden="true"><span style="width:${pct ?? 30}%"></span></div></div>`;
  }
  return `<p class="qs-stale muted small">${q.lastFullCheck ? `Every quote last checked against Quoter ${esc(when(q.lastFullCheck))}` : 'Not yet checked against every quote in Quoter'}${q.at ? `; changes read ${esc(when(q.at))}` : ''}.${q.error ? ` <span class="bad">${esc(q.error)}</span>` : ''}</p>`;
}

// Quote items in Jira following their quotes in Quoter: on or off, and any Jira wouldn't move.
function jiraMovesNote() {
  const j = S.data.jiraMoves;
  if (!j) return '';
  const when = (x) => new Date(x).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  const toggle = `<button class="linklike" data-qs-jira-moves="${j.on ? 'off' : 'on'}"${S.savingMoves ? ' disabled' : ''}>${j.on ? 'Turn off' : 'Turn on'}</button>`;
  if (!j.ready) return `<p class="qs-stale muted small">Quote items in Jira can follow Quoter once schema-118.sql is run in the D1 console.</p>`;
  const stuck = j.stuckCount ? ` <span class="bad">${j.stuckCount} Jira wouldn't move:</span> ${j.stuck.slice(0, 5).map((x) => `<b>${esc(x.number)}</b> (${esc(x.error || 'no reason given')})`).join('; ')}${j.stuckCount > 5 ? '; …' : ''}. Admins can try them again from the Jira queue.` : '';
  return `<p class="qs-stale muted small">${j.on
    ? `Quote items in Jira follow Quoter: Sent once a quote is sent, then Accepted, Rejected or Expired.${j.waiting ? ` ${j.waiting} waiting.` : ''}${j.lastMoved ? ` Last moved ${esc(when(j.lastMoved))}.` : ''}`
    : 'Quote items in Jira don\'t follow Quoter just now.'} ${toggle}${stuck}</p>`;
}

// Quotes in the hub that the last full check didn't find in Quoter: from the spreadsheet or added by hand.
// Quotes in euros count in pounds at the hub's euro rate; with no rate yet, they're left out of the totals.
function eurNote() {
  const eur = (S.data?.rows || []).filter((r) => r.eur && r.country === S.country && !r.hidden);
  if (!eur.length) return '';
  const missing = eur.filter((r) => r.no_rate);
  return `<p class="qs-stale muted small">${eur.length} ${eur.length === 1 ? 'quote is' : 'quotes are'} in euros: ${missing.length ? `${missing.length === eur.length ? 'they\'re' : `${missing.length} of them are`} left out of the totals until the euro rate is set (WIP settings).` : 'shown in euros, and counted in pounds at the hub\'s euro rate.'}</p>`;
}
function missingNote() {
  const rows = missingRows();
  if (!rows.length) return '';
  return `<p class="qs-stale muted small">${rows.length} ${rows.length === 1 ? 'quote here wasn\'t' : 'quotes here weren\'t'} found in Quoter, so ${rows.length === 1 ? 'it\'s' : 'they\'re'} kept apart from the list and the figures.
    <button class="linklike" data-qs-missing>${rows.length === 1 ? (S.showMissing ? 'Hide it' : 'Show it') : S.showMissing ? 'Hide them' : `Show them${S.data.canManage ? ' to remove any that shouldn\'t be here' : ''}`}</button></p>`;
}

// Pending quotes left out for having gone two months without an update, with the choice to show them.
function staleNote() {
  const stale = (S.data?.rows || []).filter((r) => r.country === S.country && r.stale && !r.hidden && !r.dup_of);
  if (!stale.length) return '';
  const value = stale.reduce((t, r) => t + (r.one_time || 0), 0);
  return `<p class="qs-stale muted small">${S.showStale ? 'Including' : 'Leaving out'} ${stale.length} pending ${stale.length === 1 ? 'quote' : 'quotes'} (${money(value)}) with no update for ${S.data.staleMonths || 2} months or more${S.showStale ? '' : ', from the list and the figures'}.
    <button class="linklike" data-qs-stale>${S.showStale ? 'Leave them out' : 'Show them'}</button></p>`;
}

function detailHtml(r) {
  const f = (field, label, input) => `<label>${label}${input}</label>`;
  const val = (k) => esc(r[k] ?? '');
  const log = S.log?.id === r.id ? S.log.rows : null;
  return `<div class="qs-detail-box">
      <div class="qs-detail-head"><span class="muted">${[r.contact_name && `Contact ${esc(r.contact_name)}${r.contact_email ? ` (${esc(r.contact_email)})` : ''}`, r.expiry_date && `Expires ${dayText(r.expiry_date)}`,
        r.not_in_quoter ? 'Not found in Quoter at the last check' : r.source === 'sheet' && !r.quoter_id ? 'From the spreadsheet, until Quoter sends it' : r.source === 'manual' && !r.quoter_id ? 'Added by hand, until Quoter sends it' : null].filter(Boolean).join(' · ')}</span>
        ${r.hubQuote ? `<button class="btn secondary" data-qs-hub="${r.hubQuote}">Open in the quote builder</button>` : ''}
        ${S.data.canManage ? (r.hidden ? `<button class="btn secondary" data-qs-unhide="${r.id}">Put it back</button>` : `<button class="linklike" data-qs-hide="${r.id}">Remove from the list</button>`) : ''}</div>
      <p class="muted small qs-updated">Last updated ${dayText(r.last_update)}${r.stale ? `: over ${S.data.staleMonths || 2} months ago, so it's left out of the list and figures until it's updated` : ''}${r.dups?.length ? `. Also quoted under this number: ${r.dups.map((d) => `${esc(d.name || 'a quote')} (${esc(d.status)}, ${money(d.one_time)})`).join('; ')}, which ${r.dups.length === 1 ? 'isn\'t' : 'aren\'t'} counted: only one quote a number is, the one furthest along or, of equals, the latest` : ''}.</p>
      <div class="qs-fields qs-team-row">
        <label>Team${r.team ? '' : ' <span class="muted">(guessed from the quote)</span>'}<select data-qs-edit="team" data-id="${r.id}">${Object.entries(TEAM_NAMES).map(([k, l]) => `<option value="${k}"${r.team_now === k ? ' selected' : ''}>${l}</option>`).join('')}</select></label>
        <div class="qs-ms"><span>Invoicing milestones</span>${msHtml(r)}</div>
      </div>
      ${S.data.canManage ? coreHtml(r) : ''}
      <div class="qs-fields">
        ${f('expected_month', 'Expected order acceptance month', `<input type="month" data-qs-edit="expected_month" data-id="${r.id}" value="${val('expected_month')}">`)}
        ${S.reason?.id === r.id ? `<div class="qs-reason" role="group" aria-label="Reason for the change">
          <label>Reason for the change <small class="muted">(${esc(monthText(r.expected_month))} to ${S.reason.value ? esc(monthText(S.reason.value)) : 'no month'})</small>
            <textarea rows="2" maxlength="1000" data-qs-reason-text placeholder="Customer's budget moved to next year, waiting on their board…"></textarea></label>
          <div class="row"><button class="btn small" data-qs-reason-save>Save the change</button><button class="btn secondary small" data-qs-reason-cancel>Keep ${esc(monthText(r.expected_month))}</button></div></div>` : ''}
        ${f('confidence', 'Confidence of order acceptance (%), if you know better', `<input type="number" min="0" max="100" step="1" data-qs-edit="confidence" data-id="${r.id}" value="${r.confidence != null ? Math.round(r.confidence * 1000) / 10 : ''}" placeholder="${Math.round(model().likelihood(r).p * 100)}">`)}
        ${f('milestones', 'Milestone allocation (e.g. 70/30 or 50/40/10)', `<input data-qs-edit="milestones" data-id="${r.id}" value="${val('milestones')}">`)}
        ${f('milestone1', 'Milestone 1 expected date', `<input type="date" data-qs-edit="milestone1" data-id="${r.id}" value="${val('milestone1')}">`)}
        ${f('milestone2', 'Milestone 2 expected date', `<input type="date" data-qs-edit="milestone2" data-id="${r.id}" value="${val('milestone2')}">`)}
        ${f('milestone3', 'Milestone 3 expected date', `<input type="date" data-qs-edit="milestone3" data-id="${r.id}" value="${val('milestone3')}">`)}
        ${f('lost_feedback', 'If lost, feedback from the customer', `<textarea rows="2" data-qs-edit="lost_feedback" data-id="${r.id}">${val('lost_feedback')}</textarea>`)}
        ${f('comments', 'Comments', `<textarea rows="2" data-qs-edit="comments" data-id="${r.id}">${val('comments')}</textarea>`)}
      </div>
      ${r.status === 'pending' ? whyHtml(r) : ''}
      ${monthTrailHtml(log)}
      <h3>History</h3>
      ${log == null ? '<p class="muted">Loading…</p>' : log.length ? `<ul class="plain qs-log">${log.map((l) => `<li><span class="muted">${new Date(l.at).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })}</span>
          <strong>${esc(l.field)}</strong>${l.before != null || l.after != null ? `: ${esc(l.before ?? '(blank)')} → ${esc(l.after ?? '(blank)')}` : ''} <span class="muted">by ${esc(l.by_name || 'someone')}</span>${l.comment ? ` <em>${esc(l.comment)}</em>` : ''}</li>`).join('')}</ul>` : '<p class="muted">No changes yet.</p>'}
    </div>`;
}

// The expected month's changes, each with the reason given, and notes kept from the old quote status sheet.
const MONTH_FIELD = 'Expected order acceptance month';
function monthTrailHtml(log) {
  if (!log) return '';
  const trail = log.filter((l) => l.field === MONTH_FIELD || l.field === 'Note');
  if (!trail.length) return '';
  const when = (at) => new Date(at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
  const show = (m) => (m ? monthText(m) : 'no month');
  return `<h3>Expected month: changes and reasons</h3>
    <ol class="plain qs-trail">${trail.map((l) => `<li><span class="muted">${esc(when(l.at))}</span>
      ${l.field === 'Note' ? '<strong>Note</strong>' : l.before ? `<strong>${esc(show(l.before))} → ${esc(show(l.after))}</strong>` : `<strong>Set to ${esc(show(l.after))}</strong>`}
      <span class="muted">by ${esc(l.by_name || 'someone')}</span>${l.comment ? `<span class="qs-trail-why">${esc(l.comment)}</span>` : ''}</li>`).join('')}</ol>`;
}

// The quote's invoicing milestones as Quoter has them, with what each is worth.
function msHtml(r) {
  let ms = null;
  try { ms = r.milestones_quoted ? JSON.parse(r.milestones_quoted) : null; } catch { ms = null; }
  if (!ms?.length) return '<small class="muted">Not known yet: Quoter sends them the next time the quote changes.</small>';
  return `<ul class="plain">${ms.map((m) => `<li><strong>${num1(m.pct)}%</strong> ${esc(m.text)} <span class="muted">${money2((r.one_time || 0) * m.pct / 100)}</span></li>`).join('')}</ul>`;
}

// A quote's own details, for admins of the Sales tile to correct.
function coreHtml(r) {
  const f = (k, label, input) => `<label>${label}${input}</label>`;
  const v = (k) => esc(r[k] ?? '');
  return `<details class="qs-core"><summary>Correct this quote's details</summary>
    <div class="qs-fields">
      ${f('number', 'Quote number', `<input data-qs-edit="number" data-id="${r.id}" value="${v('number')}">`)}
      ${f('customer', 'Customer', `<input data-qs-edit="customer" data-id="${r.id}" value="${v('customer')}">`)}
      ${f('name', 'Quote name', `<input data-qs-edit="name" data-id="${r.id}" value="${v('name')}">`)}
      ${f('owner_name', 'Quoted by', `<input data-qs-edit="owner_name" data-id="${r.id}" value="${v('owner_name')}">`)}
      ${f('status', 'Status', `<select data-qs-edit="status" data-id="${r.id}">${['pending', 'accepted', 'ordered', 'fulfilled', 'lost', 'expired', 'declined', 'draft'].map((x) => `<option value="${x}"${r.status === x ? ' selected' : ''}>${x[0].toUpperCase()}${x.slice(1)}</option>`).join('')}</select>`)}
      ${f('one_time', r.eur ? 'One-time total (€)' : 'One-time total', `<input type="number" step="0.01" min="0" data-qs-edit="one_time" data-id="${r.id}" value="${(r.eur ? r.eur_one_time : r.one_time) ?? ''}">${r.eur ? `<small class="muted">${r.one_time != null ? `${money2(r.one_time)} at the euro rate` : 'Counted in pounds once the euro rate is set'}</small>` : ''}`)}
      ${f('monthly', r.eur ? 'Monthly total (€)' : 'Monthly total', `<input type="number" step="0.01" min="0" data-qs-edit="monthly" data-id="${r.id}" value="${(r.eur ? r.eur_monthly : r.monthly) ?? ''}">`)}
      ${f('published_at', 'Created', `<input type="date" data-qs-edit="published_at" data-id="${r.id}" value="${esc(String(r.published_at || r.created_at || '').slice(0, 10))}">`)}
      ${f('won_date', 'Won date', `<input type="date" data-qs-edit="won_date" data-id="${r.id}" value="${esc(String(r.won_date || '').slice(0, 10))}">`)}
    </div>
    <p class="help">For quotes carried over from the spreadsheet. If Quoter later sends an update to a quote it knows, Quoter's details win.</p></details>`;
}

// What makes up a pending quote's likelihood.
function whyHtml(r) {
  const m = model();
  const l = m.likelihood(r);
  const eff = (e) => (Math.abs(e - 1) < 0.03 ? '<span class="muted">no real difference</span>' : e > 1 ? `<span class="good">${num1(e)}× more likely</span>` : `<span class="bad">${num1(1 / e)}× less likely</span>`);
  return `<h3>Likelihood: ${pct(l.p)}${r.confidence != null ? ` <span class="muted">(sales have set ${pct(r.confidence)})</span>` : ''}</h3>
    <ul class="plain qs-why"><li><span>Starting point</span><span>${pct(l.base)} of the ${m.decided} decided quotes were won</span></li>
      ${l.parts.map((p) => `<li><span>${esc(p.factor)}: ${esc(p.factor === 'Value' ? bandName(bandOf(r.one_time)) : p.label)}</span><span>${eff(p.effect)} <small class="muted">${esc(p.note)}</small></span></li>`).join('')}</ul>`;
}
const num1 = (x) => (Math.round(x * 10) / 10).toLocaleString('en-GB');

function customersHtml() {
  const rows = base();
  const groups = [...groupBy(rows, (r) => r.customer)].map(([name, rs]) => {
    const won = rs.filter(isWon), pend = rs.filter((r) => r.status === 'pending'), lost = rs.filter((r) => r.status === 'lost');
    const conv = rs.length ? won.length / rs.length : null;
    return { name, n: rs.length, quoted: sum(rs), won: sum(won), projected: sum(rs) * (conv || 0), pending: sum(pend), nPend: pend.length, nLost: lost.length, nWon: won.length, conv, rate: winRate(rs), expected: sumExpected(pend), days: avg(won.map(daysToWin)) };
  }).sort((a, b) => b.quoted - a.quoted);
  if (!groups.length) return '<div class="card"><p class="muted" style="margin:0">No quotes for these choices.</p></div>';
  return `<div class="card"><h2 style="margin-top:0">Customer conversion</h2><div class="table-wrap"><table class="qs-table qs-num">
      <thead><tr><th>Customer</th><th>Quotes</th><th>Total quoted</th><th>Total won</th><th>Projected spend</th><th>Pending pipeline</th><th>Expected from pending</th><th>Pending</th><th>Lost</th><th>Won</th><th>Conversion</th><th>Win rate</th><th>Days to win</th></tr></thead>
      <tbody>${groups.map((g) => `<tr><td>${esc(g.name)}</td><td>${g.n}</td><td>${money(g.quoted)}</td><td>${money(g.won)}</td><td>${money(g.projected)}</td><td>${money(g.pending)}</td><td>${money(g.expected)}</td><td>${g.nPend}</td><td>${g.nLost}</td><td>${g.nWon}</td><td>${pct(g.conv)}</td><td>${pct(g.rate)}</td><td>${g.days == null ? '—' : Math.round(g.days)}</td></tr>`).join('')}</tbody></table></div>
      <p class="help">Conversion is won ÷ every quote, as on the old sheet; win rate is won ÷ decided (won or lost), leaving pending quotes out. Projected spend is the total quoted times the conversion rate; expected from pending is each pending quote's value times its likelihood. Days to win runs from a quote's creation to its won date.</p></div>`;
}

function teamHtml() {
  const rows = base();
  const people = [...groupBy(rows, (r) => r.owner_name)].map(([name, rs]) => ({ name, n: rs.length, value: sum(rs), pend: rs.filter((r) => r.status === 'pending').length, lost: rs.filter((r) => r.status === 'lost').length,
    won: rs.filter(isWon).length, wonValue: sum(rs.filter(isWon)), rate: winRate(rs), avgValue: rs.length ? sum(rs) / rs.length : null, expected: sumExpected(rs.filter((r) => r.status === 'pending')) })).sort((a, b) => b.value - a.value);
  const total = sum(rows);
  const statuses = [['Pending', rows.filter((r) => r.status === 'pending'), 'Active pipeline'], ['Lost', rows.filter((r) => r.status === 'lost'), 'Unsuccessful'], ['Won / converted', rows.filter(isWon), 'Closed won']];
  return `<div class="card"><h2 style="margin-top:0">By who quoted</h2><div class="table-wrap"><table class="qs-table qs-num">
      <thead><tr><th>Quoted by</th><th>Quotes</th><th>Pipeline</th><th>Average quote</th><th>Pending</th><th>Expected from pending</th><th>Lost</th><th>Won</th><th>Won value</th><th>Conversion</th><th>Win rate</th></tr></thead>
      <tbody>${people.map((p) => `<tr><td>${esc(p.name)}</td><td>${p.n}</td><td>${money(p.value)}</td><td>${money(p.avgValue)}</td><td>${p.pend}</td><td>${money(p.expected)}</td><td>${p.lost}</td><td>${p.won}</td><td>${money(p.wonValue)}</td><td>${pct(p.n ? p.won / p.n : null)}</td><td>${pct(p.rate)}</td></tr>`).join('')}
        <tr class="qs-total"><td>Team total</td><td>${rows.length}</td><td>${money(total)}</td><td>${money(rows.length ? total / rows.length : null)}</td><td>${statuses[0][1].length}</td><td>${money(sumExpected(statuses[0][1]))}</td><td>${statuses[1][1].length}</td><td>${statuses[2][1].length}</td><td>${money(sum(statuses[2][1]))}</td><td>${pct(rows.length ? statuses[2][1].length / rows.length : null)}</td><td>${pct(winRate(rows))}</td></tr></tbody></table></div>
      <p class="help">Win rates differ partly because people quote different kinds of work: small service quotes are won far more often than large projects.</p></div>
    <div class="card"><h2 style="margin-top:0">By status</h2><div class="table-wrap"><table class="qs-table qs-num">
      <thead><tr><th>Status</th><th>Quotes</th><th>Total value</th><th>Of the pipeline</th><th>Outcome</th></tr></thead>
      <tbody>${statuses.map(([l, rs, o]) => `<tr><td>${l}</td><td>${rs.length}</td><td>${money(sum(rs))}</td><td>${pct(total ? sum(rs) / total : null)}</td><td>${o}</td></tr>`).join('')}</tbody></table></div></div>`;
}

function pipelineHtml() {
  const now = new Date();
  const months = [0, 1, 2].map((i) => { const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + i, 15)); return d.toISOString().slice(0, 7); });
  const all = live().filter((r) => r.country === S.country && !notSent(r) && (!S.owner || r.owner_name === S.owner));
  const upcoming = all.filter((r) => r.status === 'pending' && months.includes(r.expected_month)).sort((a, b) => a.expected_month.localeCompare(b.expected_month) || (b.one_time || 0) - (a.one_time || 0));
  const weighted = upcoming.reduce((t, r) => t + (r.one_time || 0) * chance(r), 0);
  const won = base().filter(isWon);
  const k = (x) => `${sym()}${x.toLocaleString('en-GB')}`;
  const bands = [[`Up to ${k(20000)}`, 0, 20000], [`${k(20000)} to ${k(50000)}`, 20000, 50000], [`Over ${k(50000)}`, 50000, Infinity]].map(([l, lo, hi]) => {
    const rs = won.filter((r) => (r.one_time || 0) >= lo && (r.one_time || 0) < hi);
    return { l, n: rs.length, days: avg(rs.map(daysToWin)) };
  });
  return `<div class="qs-cards">
      ${card('Upcoming projected revenue', money(sum(upcoming)), `${money(weighted)} at each quote's likelihood`)}
      ${card('Scheduled deals', String(upcoming.length), 'Pending, expected in the window')}
      ${card('Target closing window', `${monthText(months[0])} – ${monthText(months[2])}`, 'This month and the next two')}
    </div>
    <div class="card"><h2 style="margin-top:0">Expected in the next three months</h2>
      ${upcoming.length ? `<div class="table-wrap"><table class="qs-table"><thead><tr><th>Quote</th><th>Customer</th><th>Quote name</th><th>Quoted by</th><th>Expected</th><th class="num">Likelihood</th><th class="num">Value</th></tr></thead>
        <tbody>${upcoming.map((r) => `<tr class="qs-row" data-qs-goto="${r.id}" tabindex="0"><td><strong>${esc(number(r))}</strong></td><td>${esc(r.customer || '—')}</td><td>${esc(r.name || '—')}</td><td>${esc(r.owner_name || '—')}</td><td>${monthText(r.expected_month)}</td>
          <td class="num">${pct(chance(r))}</td><td class="num">${money(r.one_time)}</td></tr>`).join('')}</tbody></table></div>`
        : '<p class="muted" style="margin:0">No pending quotes have an expected month in the window. Set one on a quote under Quotes.</p>'}</div>
    <div class="card"><h2 style="margin-top:0">Average time to win</h2><div class="table-wrap"><table class="qs-table qs-num"><thead><tr><th>Value</th><th>Won</th><th>Average days</th></tr></thead>
      <tbody>${bands.map((b) => `<tr><td>${esc(b.l)}</td><td>${b.n}</td><td>${b.days == null ? '—' : Math.round(b.days * 10) / 10}</td></tr>`).join('')}</tbody></table></div>
      <p class="help">Quotes won among those created in the period chosen, from creation to the won date.</p></div>`;
}

// Trends and figures for sales and finance, over the quotes in the period chosen.
function insightsHtml() {
  const rows = base();
  if (!rows.length) return '<div class="card"><p class="muted" style="margin:0">No quotes in the period chosen.</p></div>';
  const m = model();
  const won = rows.filter(isWon), lost = rows.filter((r) => r.status === 'lost'), pend = rows.filter((r) => r.status === 'pending');
  const values = rows.map((r) => r.one_time || 0);
  const days = won.map(daysToWin).filter((d) => d != null);
  const today = new Date().toISOString().slice(0, 10);
  const age = (r) => Math.max(0, Math.round((new Date(today) - new Date(created(r))) / 86_400_000));
  const rate = (rs) => { const w = rs.filter(isWon).length, d = w + rs.filter((r) => r.status === 'lost').length; return d ? `${pct(w / d)} <small class="muted">${w} of ${d}</small>` : '—'; };

  // Month by month: quotes created that month and how they've gone.
  const months = [...groupBy(rows, (r) => created(r).slice(0, 7))].filter(([k]) => k).sort((a, b) => a[0].localeCompare(b[0]));
  const top = Math.max(...months.map(([, rs]) => sum(rs)), 1);
  const monthRows = months.map(([k, rs]) => `<tr><td>${monthText(k)}</td><td>${rs.length}</td><td>${money(sum(rs))}</td>
    <td class="qs-barcell"><span class="qs-meter"><i style="width:${(sum(rs) / top) * 100}%"></i><b style="width:${(sum(rs.filter(isWon)) / top) * 100}%"></b></span></td>
    <td>${rs.filter(isWon).length}</td><td>${money(sum(rs.filter(isWon)))}</td><td>${rate(rs)}</td><td>${money(sumExpected(rs))}</td></tr>`).join('');

  // By value band and by kind of quote.
  const byGroup = (key, order) => {
    const g = groupBy(rows, key);
    return (order || [...g.keys()].sort((a, b) => sum(g.get(b)) - sum(g.get(a)))).filter((k) => g.has(k)).map((k) => {
      const rs = g.get(k);
      return `<tr><td>${esc(typeof k === 'number' ? bandName(k) : k)}</td><td>${rs.length}</td><td>${money(sum(rs))}</td><td>${rate(rs)}</td><td>${money(sum(rs.filter(isWon)))}</td><td>${rs.filter((r) => r.status === 'pending').length}</td><td>${money(sumExpected(rs))}</td></tr>`;
    }).join('');
  };
  const groupHead = (first) => `<thead><tr><th>${first}</th><th>Quotes</th><th>Quoted</th><th>Win rate</th><th>Won value</th><th>Pending</th><th>Expected from pending</th></tr></thead>`;

  // New against existing customers: was this the customer's first quote for the country?
  const all = live().filter((r) => r.country === S.country && !notSent(r));
  const first = new Map();
  for (const r of [...all].sort((a, b) => created(a).localeCompare(created(b)))) if (!first.has(r.customer || '')) first.set(r.customer || '', r.id);
  const isNew = (r) => first.get(r.customer || '') === r.id;
  const newRows = rows.filter(isNew), oldRows = rows.filter((r) => !isNew(r));

  // Customers: how much of what's won comes from the biggest few.
  const custWon = [...groupBy(won, (r) => r.customer || '—')].map(([k, rs]) => [k, sum(rs), rs.length]).sort((a, b) => b[1] - a[1]);
  const wonTotal = sum(won);
  const top5 = custWon.slice(0, 5).reduce((t, x) => t + x[1], 0);
  const repeat = [...groupBy(rows, (r) => r.customer || '')].filter(([k, rs]) => k && rs.length > 1).length;
  const customers = new Set(rows.map((r) => r.customer).filter(Boolean)).size;

  // Pending quotes by age.
  const ages = [[0, 30, 'Under 30 days'], [30, 90, '30 to 90 days'], [90, 180, '90 to 180 days'], [180, Infinity, 'Over 180 days']].map(([lo, hi, l]) => {
    const rs = pend.filter((r) => age(r) >= lo && age(r) < hi);
    return `<tr><td>${l}</td><td>${rs.length}</td><td>${money(sum(rs))}</td><td>${money(sumExpected(rs))}</td><td>${pct(rs.length ? sumExpected(rs) / (sum(rs) || 1) : null)}</td></tr>`;
  }).join('');
  const stale = pend.filter((r) => age(r) > 90).sort((a, b) => (b.one_time || 0) - (a.one_time || 0));
  const noMonth = pend.filter((r) => !r.expected_month);
  const withFeedback = lost.filter((r) => (r.lost_feedback || '').trim());
  const monthly = won.filter((r) => r.monthly > 0);

  const bt = m.backtest();
  return `<div class="qs-cards">
      ${card('Average quote', money(rows.length ? sum(rows) / rows.length : null), `Median ${money(percentile(values, 0.5))} · ${rows.length} quotes`)}
      ${card('Average won quote', money(won.length ? wonTotal / won.length : null), `Lost quotes averaged ${money(lost.length ? sum(lost) / lost.length : null)}`)}
      ${card('Time to win', days.length ? `${Math.round(percentile(days, 0.5))} days` : '—', days.length ? `Half are won within that; three in four within ${Math.round(percentile(days, 0.75))} days` : 'No won dates yet')}
      ${card('Recurring won', `${money(sum(monthly, (r) => r.monthly || 0))} a month`, `From ${monthly.length} won ${monthly.length === 1 ? 'quote' : 'quotes'} with a monthly total`)}
      ${card('Customers', String(customers), `${repeat} quoted more than once · top 5 are ${pct(wonTotal ? top5 / wonTotal : null)} of won value`)}
    </div>
    <div class="card"><h2 style="margin-top:0">Month by month</h2>
      <div class="table-wrap"><table class="qs-table qs-num"><thead><tr><th>Created</th><th>Quotes</th><th>Quoted</th><th class="qs-barcell"><span class="qs-key"><i></i>Quoted <b></b>Won</span></th><th>Won</th><th>Won value</th><th>Win rate</th><th>Expected from pending</th></tr></thead><tbody>${monthRows}</tbody></table></div>
      <p class="help">Each quote counts in the month it was created, so recent months fill in as their quotes are decided.</p></div>
    <div class="qs-split">
      <div class="card"><h2 style="margin-top:0">By value</h2><div class="table-wrap"><table class="qs-table qs-num">${groupHead('Value')}<tbody>${byGroup((r) => bandOf(r.one_time), BANDS.map((_, i) => i))}</tbody></table></div>
        <p class="help">Win rate is won ÷ decided (won or lost); pending quotes aren't counted either way.</p></div>
      <div class="card"><h2 style="margin-top:0">By kind of quote</h2><div class="table-wrap"><table class="qs-table qs-num">${groupHead('Kind')}<tbody>${byGroup((r) => typeOf(r.name))}</tbody></table></div>
        <p class="help">The kind is read from the quote name.</p></div>
    </div>
    <div class="qs-split">
      <div class="card"><h2 style="margin-top:0">New and existing customers</h2><div class="table-wrap"><table class="qs-table qs-num"><thead><tr><th></th><th>Quotes</th><th>Quoted</th><th>Win rate</th><th>Won value</th></tr></thead>
        <tbody><tr><td>First quote for the customer</td><td>${newRows.length}</td><td>${money(sum(newRows))}</td><td>${rate(newRows)}</td><td>${money(sum(newRows.filter(isWon)))}</td></tr>
        <tr><td>Customer quoted before</td><td>${oldRows.length}</td><td>${money(sum(oldRows))}</td><td>${rate(oldRows)}</td><td>${money(sum(oldRows.filter(isWon)))}</td></tr></tbody></table></div>
        <h3>Most won</h3><div class="table-wrap"><table class="qs-table qs-num"><thead><tr><th>Customer</th><th>Won</th><th>Won value</th><th>Share</th></tr></thead>
        <tbody>${custWon.slice(0, 8).map(([k, v, n]) => `<tr><td>${esc(k)}</td><td>${n}</td><td>${money(v)}</td><td>${pct(wonTotal ? v / wonTotal : null)}</td></tr>`).join('') || '<tr><td colspan="4" class="muted">None won yet</td></tr>'}</tbody></table></div></div>
      <div class="card"><h2 style="margin-top:0">Pending quotes by age</h2><div class="table-wrap"><table class="qs-table qs-num"><thead><tr><th>Pending for</th><th>Quotes</th><th>Value</th><th>Expected</th><th>Likelihood</th></tr></thead><tbody>${ages}</tbody></table></div>
        <ul class="plain qs-why"><li><span>No expected month set</span><span>${noMonth.length} of ${pend.length} pending · ${money(sum(noMonth))}</span></li>
          <li><span>Lost quotes with feedback</span><span>${withFeedback.length} of ${lost.length}</span></li></ul>
        ${stale.length ? `<h3>Largest pending for over 90 days</h3><div class="table-wrap"><table class="qs-table qs-num"><thead><tr><th>Quote</th><th>Customer</th><th>Days</th><th>Likelihood</th><th>Value</th></tr></thead>
          <tbody>${stale.slice(0, 8).map((r) => `<tr class="qs-row" data-qs-goto="${r.id}" tabindex="0"><td><strong>${esc(number(r))}</strong></td><td>${esc(r.customer || '—')}</td><td>${age(r)}</td><td>${pct(chance(r))}</td><td>${money(r.one_time)}</td></tr>`).join('')}</tbody></table></div>
          <p class="help">Worth chasing, or marking lost so the pipeline stays honest.</p>` : ''}</div>
    </div>
    <div class="card"><h2 style="margin-top:0">How reliable the likelihood is</h2>
      <p>Each of the ${bt.n} decided quotes was scored as if it were still pending, without its own result, and compared with what happened. Its error is ${pct(bt.better)} lower than giving every quote the same ${pct(m.p0)} chance.</p>
      <div class="table-wrap"><table class="qs-table qs-num"><thead><tr><th>Likelihood given</th><th>Quotes</th><th>Average likelihood</th><th>Actually won</th></tr></thead>
        <tbody>${bt.bins.filter((b) => b.n).map((b) => `<tr><td>${pct(b.lo)} to ${pct(Math.min(b.hi, 1))}</td><td>${b.n}</td><td>${pct(b.predicted)}</td><td>${pct(b.actual)}</td></tr>`).join('')}</tbody></table></div>
      <p class="help">Uses every quote for ${S.country === 'sa' ? 'South Africa' : 'the UK'}, whatever the period chosen. The closer the last two columns, the more the figures can be trusted.</p></div>`;
}
const bandName = (i) => { const [lo, hi] = BANDS[i] || []; return lo == null ? '—' : hi === Infinity ? `Over ${money(lo)}` : lo === 0 ? `Under ${money(hi)}` : `${money(lo)} to ${money(hi)}`; };

// ---------- events ----------

async function redraw() { await H.render(); }
async function reload() {
  try { S.data = await H.api('/api/quote-status'); S.data.loadedAt = Date.now(); S.error = null; } catch (err) { S.error = err.message; }
  await H.render();
}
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
  if (t('[data-qs-missing]')) {
    S.showMissing = !S.showMissing; S.open = null; await redraw();
    if (S.showMissing) document.getElementById('qs-missing')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    return;
  }
  const go = t('[data-qs-goto]');
  if (go) { S.show = 'quotes'; S.status = 'all'; S.search = ''; S.open = Number(go.dataset.qsGoto); S.log = null; await redraw(); loadLog(S.open); return; }
  const hub = t('[data-qs-hub]');
  if (hub) { e.preventDefault(); return H.openQuote(Number(hub.dataset.qsHub)); }
  const hide = t('[data-qs-hide]') || t('[data-qs-unhide]');
  if (hide) {
    const back = hide.matches('[data-qs-unhide]');
    if (!back && !confirm('Remove this quote from the list and figures? It stays under Removed, where it can be put back.')) return;
    try { await post('hide', { id: Number(hide.dataset.qsHide || hide.dataset.qsUnhide), hidden: !back }); S.open = null; await reload(); H.toast(back ? 'Put back' : 'Removed'); } catch (err) { H.toast(err.message); }
    return;
  }
  if (t('[data-qs-stale]')) { S.showStale = !S.showStale; return redraw(); }
  if (t('[data-qs-reason-cancel]')) { S.reason = null; return redraw(); }
  if (t('[data-qs-reason-save]')) {
    const why = view.querySelector('[data-qs-reason-text]')?.value.trim();
    if (!why) { H.toast('Give a reason for the change.'); view.querySelector('[data-qs-reason-text]')?.focus(); return; }
    const { id, value } = S.reason;
    try {
      const r = await post('edit', { id, field: 'expected_month', value, comment: why });
      S.reason = null;
      const i = S.data.rows.findIndex((x) => x.id === id);
      if (i >= 0) S.data.rows[i] = { ...S.data.rows[i], ...r.row };
      H.toast('Saved, with the reason');
      S.log = null; await redraw(); loadLog(id);
    } catch (err) { H.toast(err.message); }
    return;
  }
  if (t('[data-qs-jira-moves]')) {
    const on = t('[data-qs-jira-moves]').dataset.qsJiraMoves === 'on';
    S.savingMoves = true;
    try { await H.api('/api/quote-status/jira-moves', { method: 'POST', body: JSON.stringify({ on }) }); S.data.jiraMoves.on = on; H.toast(on ? 'Quote items will follow Quoter' : 'Quote items won\'t follow Quoter'); } catch (err) { H.toast(err.message); }
    S.savingMoves = false;
    return redraw();
  }
  if (t('[data-qs-check]')) {
    S.checking = true; await redraw();
    try {
      const r = await post('check', {});
      H.toast(r.recent ? 'Checked a few minutes ago' : r.checking ? `${r.checking.read} quotes checked so far; the rest carry on in the background` : `Every quote checked: ${r.lastFullCount ?? r.saved ?? 0} in Quoter`);
    } catch (err) { H.toast(err.message); }
    S.checking = false; await reload();
    return;
  }
  if (t('[data-qs-export]')) return exportReport();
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
  if (el.matches('[data-qs-team]')) { S.team = el.value; S.open = null; return redraw(); }
  if (el.matches('[data-qs-sort]')) { S.sort = el.value; return redraw(); }
  if (el.matches('[data-qs-edit]')) {
    const id = Number(el.dataset.id);
    // A month already set is only moved with a reason.
    const row = S.data.rows.find((x) => x.id === id);
    if (el.dataset.qsEdit === 'expected_month' && row?.expected_month && el.value !== row.expected_month) {
      S.reason = { id, value: el.value };
      await redraw();
      view.querySelector('[data-qs-reason-text]')?.focus();
      return;
    }
    try {
      const r = await post('edit', { id, field: el.dataset.qsEdit, value: el.value });
      H.toast('Saved');
      // Its own details can change which quotes count, so those load afresh.
      if (el.closest('.qs-core') || el.dataset.qsEdit === 'team') { await reload(); S.open = id; S.log = null; await redraw(); loadLog(id); return; }
      const i = S.data.rows.findIndex((x) => x.id === id);
      if (i >= 0) S.data.rows[i] = { ...S.data.rows[i], ...r.row };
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

// The report as an Excel workbook, for the country, period, person and team chosen.
async function exportReport() {
  if (S.exporting) return;
  S.exporting = true; await redraw();
  try {
    const [{ buildQuoteReport }, { log }] = await Promise.all([import('./quote-report.js'), H.api('/api/quote-status/history-all')]);
    const country = (S.data?.rows || []).filter((r) => r.country === S.country);
    const blob = buildQuoteReport({
      country: S.country, countryName: S.country === 'sa' ? 'South Africa' : 'UK', periodName: periodName(), owner: S.owner, team: S.team,
      rows: base(), allSent: live().filter((r) => r.country === S.country && !notSent(r)), notSent: live().filter((r) => inView(r) && notSent(r)),
      everyRow: country, log: log || [], staleCount: country.filter((r) => r.stale && !r.hidden && !r.dup_of && inView(r) && !notSent(r)).length, staleMonths: S.data.staleMonths || 2,
      missingCount: country.filter((r) => r.not_in_quoter && !r.hidden).length, chance, model: model(), number,
    });
    H.saveFile(blob, `Quote status report ${S.country === 'sa' ? 'Africa' : 'UK'} ${periodName()} ${new Date().toISOString().slice(0, 10)}.xlsx`);
  } catch (err) { H.toast(err.message); }
  S.exporting = false; await redraw();
}

// Fresh figures next time the tab is opened.
export function forget() { S.data = null; S.open = null; S.log = null; }
