// Condor customers: which version of Condor each customer is on (and has been on), how it's hosted, the
// Condor products they have and what they pay a month; and every other customer, with how likely they
// are to take Condor up. Everyone outside the Condor team sees this when they open Condor; the Condor team
// have it as their Customers tab, keep it up to date, and keep the Condor Products document. Anyone can
// download a customer's Condor Products document.

import { MARKS, MARK_NAMES, HOSTING, STATUSES, products, shortLabel } from './condor-products.js';

let H = null; // helpers from the hub: api, esc, toast, saveFile, render, openCustomer
const view = document.getElementById('view');
const S = {
  data: null, error: null, search: '', version: '', hosting: '', status: '', show: 'list', open: null, draft: null, saving: false, making: null,
  importing: false, note: null, versionsOpen: false, versionsDraft: null,
};

export function init(helpers) {
  if (H) { H = helpers; return; }
  H = helpers;
  view.addEventListener('click', (e) => { if (here()) onClick(e); });
  view.addEventListener('change', (e) => { if (here()) onChange(e); });
  view.addEventListener('input', (e) => { if (here()) onInput(e); });
}
const here = () => location.hash.startsWith('#/condor') && view.querySelector('[data-cc-root]');
const esc = (s) => H.esc(s);
const post = (path, body) => H.api(`/api/condor-sites/${path}`, { method: 'POST', body: JSON.stringify(body || {}) });
// Whether they had a version in Condor cloud: blue in the versions spreadsheet.
const onCloud = (s, v) => (s.cloud || []).some((x) => String(x).toLowerCase() === String(v).toLowerCase());
const sameName = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();
// A row's key: its id once it's kept, or the hub customer it's for.
const keyOf = (s) => (s.id ? `s${s.id}` : `p${s.project_key}`);
const find = (key) => [...(S.data?.sites || []), ...(S.data?.others || [])].find((s) => keyOf(s) === key) || null;
let rangeOf = null;
const R = () => { if (!rangeOf || rangeOf.src !== S.data?.range) rangeOf = { src: S.data?.range, p: products(S.data?.range) }; return rangeOf.p; };
const statusName = (id) => STATUSES.find((s) => s.id === id)?.name || 'Not approached';
// **bold** and *italic*, as the document has them.
const rich = (text) => esc(text).replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>').replace(/\*([^*]+)\*/g, '<i>$1</i>');

async function load() {
  try { S.data = await H.api('/api/condor-sites'); S.error = null; } catch (err) { S.error = err.message; }
}
export function reset() { S.data = null; }

// ---------- pieces ----------
const tierName = (id) => R().tiers.find((t) => t.id === id)?.name || '';
const versionChip = (v, current = true) => (v ? `<span class="cc-ver${current ? ' cc-ver-now' : ''}">${esc(v)}</span>` : '<span class="muted">Not known</span>');
const hostLink = (h) => (h ? `<a href="https://${esc(h)}" target="_blank" rel="noopener" class="cc-host">${esc(h)}</a>` : '');
const markHtml = (v, users) => (users ? `<b>${esc(v)}</b>` : `<span class="cc-mark cc-mark-${v}" title="${esc(MARK_NAMES[v] || '')}">${MARKS[v] || ''}</span>`);
const sym = (s) => (s?.currency === 'EUR' ? '€' : s?.currency === 'ZAR' || (!s?.currency && s?.region === 'sa') ? 'R' : '£');
const money = (s, v) => (v == null ? '—' : `${sym(s)}${Number(v).toLocaleString('en-GB', { minimumFractionDigits: Number(v) % 1 ? 2 : 0, maximumFractionDigits: 2 })}`);
const monthText = (m) => (m ? new Date(`${m}-15T12:00:00Z`).toLocaleDateString('en-GB', { month: 'short', year: 'numeric' }) : '');
const statusChip = (s) => `<span class="cc-status cc-st-${esc(s || 'not_approached')}">${esc(statusName(s))}</span>`;
const quoteText = (q) => (q ? `${esc(q.ref)} <small class="muted">${q.status === 'won' ? 'won' : q.status === 'open' ? 'open' : esc(q.status || '')}${q.at ? `, ${esc(new Date(q.at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }))}` : ''}</small>` : '<span class="muted">—</span>');

const matches = (s, q) => !q || [s.name, s.short_name, s.host, s.customer_name, s.version, tierName(s.tier), statusName(s.status), s.quote?.ref].some((x) => String(x || '').toLowerCase().includes(q));
function shown() {
  const q = S.search.trim().toLowerCase();
  return (S.data?.sites || []).filter((s) => (!S.version || (S.version === '-' ? !s.version : sameName(s.version, S.version)))
    && (!S.hosting || (S.hosting === '-' ? !s.hosting : s.hosting === S.hosting)) && matches(s, q));
}
function shownOthers() {
  const q = S.search.trim().toLowerCase();
  return (S.data?.others || []).filter((s) => (!S.status || (s.status || 'not_approached') === S.status) && matches(s, q));
}

// How many customers are on each version (as a share of them all), newest first.
function summaryHtml(sites) {
  const order = S.data.versions;
  const counts = new Map();
  for (const s of sites) counts.set(s.version || '', (counts.get(s.version || '') || 0) + 1);
  const keys = [...counts.keys()].sort((a, b) => (b ? order.findIndex((x) => sameName(x, b)) : -2) - (a ? order.findIndex((x) => sameName(x, a)) : -2));
  const total = Math.max(1, sites.length);
  const cloud = sites.filter((s) => s.hosting === 'cloud').length, prem = sites.filter((s) => s.hosting === 'onprem').length;
  const paying = S.data.canSeePrices ? sites.filter((s) => s.monthly > 0) : [];
  const byCur = (cur) => paying.filter((s) => sym(s) === cur).reduce((t, s) => t + s.monthly, 0);
  return `<div class="card cc-summary">
    <div class="cc-totals"><div><b>${sites.length}</b><span>customers on Condor</span></div><div><b>${cloud}</b><span>in the cloud</span></div><div><b>${prem}</b><span>on premises</span></div>
      ${paying.length ? `<div><b>${['£', '€', 'R'].filter((c) => byCur(c)).map((c) => `${c}${Math.round(byCur(c)).toLocaleString('en-GB')}`).join(' + ')}</b><span>a month from ${paying.length} paying</span></div>` : ''}</div>
    <div class="cc-bars" role="list" aria-label="Customers on each version">${keys.map((k) => { const n = counts.get(k); return `<button class="cc-bar${S.version === (k || '-') ? ' on' : ''}" role="listitem" data-cc-version-pick="${esc(k || '-')}" title="${n} of ${sites.length} (${Math.round((n / total) * 100)}%). Show only these">
      <span class="cc-bar-name">${k ? esc(k) : 'Not known'}</span><span class="cc-bar-track"><span style="width:${(n / total) * 100}%"></span></span><span class="cc-bar-n">${n}</span></button>`; }).join('')}</div>
  </div>`;
}

function barHtml() {
  const v = S.data.versions;
  const views = [['list', 'Customers'], ['history', 'Version history'], ...(S.data.canEdit ? [['document', 'Products document']] : [])];
  return `<div class="qs-bar cc-bar-row">
    <span class="segment" role="group" aria-label="Show">${views.map(([k, l]) => `<button class="seg${S.show === k ? ' on' : ''}" data-cc-show="${k}">${l}</button>`).join('')}</span>
    ${S.show === 'document' ? '' : `<input type="search" data-cc-search placeholder="Search customer, site, version or status" value="${esc(S.search)}" aria-label="Search">
    <label>Version<select data-cc-filter="version"><option value="">All</option>${[...v].reverse().map((x) => `<option${sameName(S.version, x) ? ' selected' : ''}>${esc(x)}</option>`).join('')}<option value="-"${S.version === '-' ? ' selected' : ''}>Not known</option></select></label>
    <label>Hosting<select data-cc-filter="hosting"><option value="">All</option>${Object.entries(HOSTING).map(([k, l]) => `<option value="${k}"${S.hosting === k ? ' selected' : ''}>${l}</option>`).join('')}<option value="-"${S.hosting === '-' ? ' selected' : ''}>Not known</option></select></label>
    <button class="btn secondary" data-cc-excel>Download as Excel</button>
    ${S.data.canEdit ? '<button class="btn" data-cc-add>Add a customer</button>' : ''}`}
  </div>`;
}

// ---------- the lists ----------
function listHtml(sites) {
  const prices = S.data.canSeePrices;
  const cols = prices ? 6 : 5;
  const rows = sites.map((s) => {
    const open = S.open === keyOf(s);
    return `<tr class="qs-row${open ? ' on' : ''}" data-cc-open="${keyOf(s)}" tabindex="0">
      <td><b>${esc(s.name)}</b>${s.host ? `<small class="muted">${esc(s.host)}</small>` : ''}</td>
      <td>${HOSTING[s.hosting] || '<span class="muted">—</span>'}</td>
      <td>${versionChip(s.version)}</td>
      <td>${esc(R().productsText(s)) || '<span class="muted">Not set</span>'}</td>
      ${prices ? `<td class="num">${s.monthly > 0 ? money(s, s.monthly) : '<span class="muted">—</span>'}</td>` : ''}
      <td class="num"><button class="btn secondary small" data-cc-doc="${keyOf(s)}"${S.making === keyOf(s) ? ' disabled' : ''}>${S.making === keyOf(s) ? 'Making…' : 'Products document'}</button></td>
    </tr>${open ? `<tr class="qs-detail-row"><td colspan="${cols}">${detailHtml(s)}</td></tr>` : ''}`;
  }).join('');
  return `<h2 class="cc-h">Customers with Condor</h2><div class="card qs-table-card"><div class="table-wrap"><table class="qs-table cc-table">
    <thead><tr><th>Customer</th><th>Hosting</th><th>Version</th><th>Condor products</th>${prices ? '<th class="num">A month</th>' : ''}<th></th></tr></thead>
    <tbody>${rows || `<tr><td colspan="${cols}" class="muted">No customers match.</td></tr>`}</tbody></table></div>
    <p class="help">Click a customer for the products they have and the versions they've been on. Products document downloads the Condor Products document with a column for that customer.</p></div>`;
}

// Every other customer in the hub: how likely they are to take Condor up, and any Condor quote.
function othersHtml() {
  const all = S.data.others || [];
  const list = shownOthers();
  const counts = new Map(STATUSES.map((s) => [s.id, 0]));
  for (const s of all) counts.set(s.status || 'not_approached', (counts.get(s.status || 'not_approached') || 0) + 1);
  const rows = list.map((s) => {
    const open = S.open === keyOf(s);
    return `<tr class="qs-row${open ? ' on' : ''}" data-cc-open="${keyOf(s)}" tabindex="0">
      <td><b>${esc(s.name)}</b>${s.status_note ? `<small class="muted">${esc(s.status_note)}</small>` : ''}</td>
      <td>${S.data.canEdit ? `<select class="cc-status-pick" data-cc-status="${keyOf(s)}" aria-label="Status for ${esc(s.name)}">${STATUSES.map((x) => `<option value="${x.id}"${(s.status || 'not_approached') === x.id ? ' selected' : ''}>${x.name}</option>`).join('')}</select>` : statusChip(s.status)}
        ${s.status_by && /^Condor quote/.test(s.status_by) ? '<small class="muted">From the quote</small>' : ''}</td>
      <td>${quoteText(s.quote)}</td>
      <td>${esc(R().productsText(s)) || '<span class="muted">—</span>'}</td>
      <td class="num"><button class="btn secondary small" data-cc-doc="${keyOf(s)}"${S.making === keyOf(s) ? ' disabled' : ''}>${S.making === keyOf(s) ? 'Making…' : 'Products document'}</button></td>
    </tr>${open ? `<tr class="qs-detail-row"><td colspan="5">${otherDetailHtml(s)}</td></tr>` : ''}`;
  }).join('');
  return `<h2 class="cc-h">Customers without Condor</h2>
    <div class="cc-status-chips" role="group" aria-label="Show customers by status"><button class="chip${!S.status ? ' on' : ''}" data-cc-status-pick="">All <b>${all.length}</b></button>${STATUSES.map((x) => `<button class="chip${S.status === x.id ? ' on' : ''}" data-cc-status-pick="${x.id}">${x.name} <b>${counts.get(x.id) || 0}</b></button>`).join('')}</div>
    <div class="card qs-table-card"><div class="table-wrap"><table class="qs-table cc-table cc-others">
    <thead><tr><th>Customer</th><th>Status</th><th>Condor quote</th><th>Interested in</th><th></th></tr></thead>
    <tbody>${rows || '<tr><td colspan="5" class="muted">No customers match.</td></tr>'}</tbody></table></div>
    <p class="help">Every customer in the hub without Condor. A Condor quote for one marks them Quoted unless the status was changed after it. Ordered (set here, or a Condor quote being won) moves them to Customers with Condor. Click one to note what they might want; their Products document shows that.</p></div>`;
}

// The versions spreadsheet's layout: a row per customer, a column per version, filled where they've had it.
function historyHtml(sites) {
  const v = S.data.versions;
  const head = v.map((x) => `<th class="cc-hv"><span>${esc(x)}</span></th>`).join('');
  const rows = sites.map((s) => {
    const had = new Set((s.history || []).map((x) => x.toLowerCase()));
    return `<tr data-cc-open="${keyOf(s)}" class="qs-row" tabindex="0"><td><b>${esc(s.name)}</b>${s.host ? `<small class="muted">${esc(s.host)}</small>` : ''}</td><td>${HOSTING[s.hosting] || ''}</td>
      ${v.map((x) => { const now = sameName(s.version, x); return `<td class="cc-hc${had.has(x.toLowerCase()) || now ? (onCloud(s, x) ? ' cc-had cc-cloud' : ' cc-had') : ''}${now ? ' cc-now' : ''}" title="${esc(x)}${now ? ': current' : had.has(x.toLowerCase()) ? ': had it' : ''}${onCloud(s, x) ? ', in the cloud' : ''}">${now ? '●' : ''}</td>`; }).join('')}</tr>`;
  }).join('');
  return `<div class="card qs-table-card"><div class="table-wrap"><table class="qs-table cc-history">
    <thead><tr><th>Customer</th><th>Hosting</th>${head}</tr></thead><tbody>${rows || `<tr><td colspan="${v.length + 2}" class="muted">No customers match.</td></tr>`}</tbody></table></div>
    <p class="help">Filled where a customer has been on that version, green on premises and blue in Condor cloud; ● is the version they're on now.</p></div>`;
}

// ---------- one customer ----------
function productsTableHtml(site, editing) {
  const col = R().columnFor(site);
  return `<table class="cc-products"><thead><tr><th>Product</th><th>${esc(site.short_name || site.name)}</th>${editing ? '<th>Set by hand</th>' : ''}</tr></thead><tbody>
    ${col.map((c) => `<tr${c.byHand ? ' class="cc-byhand"' : ''}><td>${rich(c.row.label)}</td><td class="cc-mark-cell">${markHtml(c.value, c.row.users)}</td>
      ${editing ? `<td>${c.row.users ? '<span class="muted small">From the users box</span>' : `<select data-cc-override="${c.row.id}"><option value="">From the tier</option>${Object.entries(MARK_NAMES).map(([k, l]) => `<option value="${k}"${(S.draft.overrides || {})[c.row.id] === k ? ' selected' : ''}>${MARKS[k]} ${l}</option>`).join('')}</select>`}</td>` : ''}</tr>`).join('')}
  </tbody></table>
  <p class="help cc-key">${Object.entries(MARK_NAMES).map(([k, l]) => `${MARKS[k]} ${l}`).join(' · ')}</p>`;
}

function versionsStripHtml(site) {
  const had = new Set((site.history || []).map((x) => x.toLowerCase()));
  return `<div class="cc-strip">${S.data.versions.map((x) => { const now = sameName(site.version, x); return `<span class="cc-step${had.has(x.toLowerCase()) || now ? ' had' : ''}${(had.has(x.toLowerCase()) || now) && onCloud(site, x) ? ' cloud' : ''}${now ? ' now' : ''}"${onCloud(site, x) ? ' title="In Condor cloud"' : ''}>${esc(x)}</span>`; }).join('')}</div>`;
}

function pricesHtml(site) {
  if (!S.data.canSeePrices) return '';
  const list = site.prices || [];
  if (!list.length) return '<div><dt>A month</dt><dd class="muted">Not set</dd></div>';
  return `<div><dt>A month</dt><dd>${site.monthly > 0 ? money(site, site.monthly) : '<span class="muted">Not paying now</span>'}
    ${list.length > 1 || list[0].from ? `<small class="muted" style="display:block">${list.map((p) => `${money(site, p.monthly)} from ${monthText(p.from)}`).join(', ')}</small>` : ''}</dd></div>`;
}

function detailHtml(site) {
  const editing = S.data.canEdit && S.draft?.key === keyOf(site);
  const s = editing ? { ...site, ...S.draft } : site;
  return `<div class="cc-detail${editing ? ' cc-editing' : ''}">
    <div class="cc-detail-main">
      <div class="qs-detail-head"><h3 style="margin:0">${esc(site.name)}</h3>
        <span class="row">${S.data.canEdit && !editing ? `<button class="btn secondary small" data-cc-edit="${keyOf(site)}">Change</button>` : ''}<button class="btn small" data-cc-doc="${keyOf(site)}"${S.making === keyOf(site) ? ' disabled' : ''}>${S.making === keyOf(site) ? 'Making…' : 'Download Condor Products document'}</button></span></div>
      ${editing ? formHtml(s) : `<dl class="cc-facts">
        <div><dt>Version</dt><dd>${versionChip(site.version)}</dd></div>
        <div><dt>Hosting</dt><dd>${HOSTING[site.hosting] || '—'}${site.host ? ` · ${hostLink(site.host)}` : ''}</dd></div>
        <div><dt>Condor products</dt><dd>${esc(R().productsText(site)) || 'Not set'}</dd></div>
        ${pricesHtml(site)}
        ${site.quote ? `<div><dt>Condor quote</dt><dd>${quoteText(site.quote)}</dd></div>` : ''}
        ${site.customer_name ? `<div><dt>Customer in the hub</dt><dd><button class="linklike" data-cc-cust="${esc(site.project_key)}">${esc(site.customer_name)}</button></dd></div>` : ''}
        ${site.notes ? `<div class="cc-notes"><dt>Notes</dt><dd>${esc(site.notes).replace(/\n/g, '<br>')}</dd></div>` : ''}
      </dl>`}
      ${editing ? '' : `<h4>Versions they've been on</h4>${versionsStripHtml(s)}`}
      ${site.updated_by && site.updated_at ? `<p class="help">Last changed by ${esc(site.updated_by)}, ${new Date(site.updated_at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}.</p>` : ''}
    </div>
    <div class="cc-detail-side">${productsTableHtml(s, editing)}</div>
  </div>`;
}

function otherDetailHtml(site) {
  const editing = S.data.canEdit && S.draft?.key === keyOf(site);
  const s = editing ? { ...site, ...S.draft } : site;
  const when = site.status_at ? new Date(site.status_at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : null;
  return `<div class="cc-detail${editing ? ' cc-editing' : ''}">
    <div class="cc-detail-main">
      <div class="qs-detail-head"><h3 style="margin:0">${esc(site.name)}</h3>
        <span class="row">${S.data.canEdit && !editing ? `<button class="btn secondary small" data-cc-edit="${keyOf(site)}">Change</button>` : ''}<button class="btn small" data-cc-doc="${keyOf(site)}"${S.making === keyOf(site) ? ' disabled' : ''}>${S.making === keyOf(site) ? 'Making…' : 'Download Condor Products document'}</button></span></div>
      ${editing ? formHtml(s) : `<dl class="cc-facts">
        <div><dt>Status</dt><dd>${statusChip(site.status)}${when ? `<small class="muted" style="display:block">${site.status_by ? `${esc(site.status_by)}, ` : ''}${esc(when)}</small>` : ''}</dd></div>
        <div><dt>Condor quote</dt><dd>${quoteText(site.quote)}</dd></div>
        <div><dt>Interested in</dt><dd>${esc(R().productsText(site)) || 'Not set'}</dd></div>
        ${site.customer_name ? `<div><dt>Customer in the hub</dt><dd><button class="linklike" data-cc-cust="${esc(site.project_key)}">${esc(site.customer_name)}</button></dd></div>` : ''}
        ${site.status_note ? `<div class="cc-notes"><dt>About their interest</dt><dd>${esc(site.status_note).replace(/\n/g, '<br>')}</dd></div>` : ''}
        ${site.notes ? `<div class="cc-notes"><dt>Notes</dt><dd>${esc(site.notes).replace(/\n/g, '<br>')}</dd></div>` : ''}
      </dl>`}
    </div>
    <div class="cc-detail-side">${productsTableHtml(s, editing)}</div>
  </div>`;
}

function formHtml(s) {
  const d = S.draft;
  const rg = R();
  const tier = rg.tierIds.includes(d.tier) ? d.tier : null;
  const versions = S.data.versions;
  const has = d.condor !== 0;
  const usersRow = rg.rows.find((r) => r.users);
  const thisMonth = new Date().toISOString().slice(0, 7);
  return `<div class="cc-form">
    <label>Name<input data-cc-field="name" value="${esc(d.name || '')}" maxlength="120"></label>
    <label>Name in the document's table<input data-cc-field="short_name" value="${esc(d.short_name || '')}" maxlength="40" placeholder="${esc(d.name || '')}"><small class="muted">A short name fits the column best, like AkzoNobel IP.</small></label>
    ${has ? `<label>Customer in the hub<select data-cc-field="project_key"><option value="">None</option>${(S.data.customers || []).map((c) => `<option value="${esc(c.project_key)}"${d.project_key === c.project_key ? ' selected' : ''}>${esc(c.name || c.project_key)}</option>`).join('')}</select></label>
    <label>Host<input data-cc-field="host" value="${esc(d.host || '')}" placeholder="name.promtek.com"></label>
    <label>Hosting<select data-cc-field="hosting"><option value="">Not known</option>${Object.entries(HOSTING).map(([k, l]) => `<option value="${k}"${d.hosting === k ? ' selected' : ''}>${l}</option>`).join('')}</select></label>
    <label>Version now<select data-cc-field="version"><option value="">Not known</option>${[...versions].reverse().map((x) => `<option${sameName(d.version, x) ? ' selected' : ''}>${esc(x)}</option>`).join('')}<option value="__new"${d.version === '__new' ? ' selected' : ''}>A new version…</option></select></label>
    ${d.version === '__new' ? `<label>New version<input data-cc-field="newVersion" value="${esc(d.newVersion || '')}" placeholder="e.g. HIMALAYA" maxlength="40"></label>` : ''}`
    : `<label>Status<select data-cc-field="status">${STATUSES.map((x) => `<option value="${x.id}"${(d.status || 'not_approached') === x.id ? ' selected' : ''}>${x.name}</option>`).join('')}</select></label>
    <label class="cc-notes">About their interest<textarea data-cc-field="status_note" rows="2" maxlength="1000" placeholder="Who we spoke to, what they'd want, what's holding them back">${esc(d.status_note || '')}</textarea></label>`}
    <label>${has ? 'Tier' : 'Tier they\'d want'}<select data-cc-field="tier"><option value="">None</option>${rg.tiers.map((t) => `<option value="${t.id}"${d.tier === t.id ? ' selected' : ''}>${esc(t.name)}</option>`).join('')}</select></label>
    <label>Users<input type="number" min="1" data-cc-field="users" value="${esc(d.users ?? '')}" placeholder="${tier && usersRow ? `${usersRow.users[tier]}, as the tier` : ''}"></label>
    ${has && S.data.canSeePrices ? `<label>Monthly price<span class="cc-price"><select data-cc-field="currency" aria-label="Currency"><option value="GBP"${sym(d) === '£' ? ' selected' : ''}>£</option><option value="EUR"${sym(d) === '€' ? ' selected' : ''}>€</option><option value="ZAR"${sym(d) === 'R' ? ' selected' : ''}>R</option></select><input type="number" min="0" step="0.01" data-cc-field="priceMonthly" value="${esc(d.priceMonthly ?? '')}" placeholder="${d.monthly != null ? esc(d.monthly) : 'Not set'}"></span>
      <small class="muted">${(d.prices || []).length ? `Now ${money(d, d.monthly)}. A new price starts from the month below; earlier months keep the old one.` : 'What they pay for Condor each month.'}</small></label>
    <label>From<input type="month" data-cc-field="priceFrom" value="${esc(d.priceFrom || thisMonth)}"><small class="muted">0 from a month means they stopped paying.</small></label>` : ''}
    <fieldset class="cc-addons"><legend>${has ? 'Add-ons they have' : 'Add-ons they\'d want'}</legend>${rg.addons.map((a) => {
      const offered = tier && a.marks?.[tier] === 'a';
      return `<label class="inline${offered ? '' : ' muted'}"><input type="checkbox" data-cc-addon="${a.id}"${(d.addons || []).includes(a.id) ? ' checked' : ''}${offered ? '' : ' disabled'}> ${esc(shortLabel(a))}</label>`;
    }).join('')}<small class="muted">Only the add-ons their tier can have can be ticked.</small></fieldset>
    ${has ? `<details class="cc-had"${d.historyOpen ? ' open' : ''}><summary>Versions they've been on</summary><div class="cc-had-list">${versions.map((x) => { const had = (d.history || []).some((h) => sameName(h, x)); return `<span class="cc-had-one"><label class="inline"><input type="checkbox" data-cc-had="${esc(x)}"${had ? ' checked' : ''}> ${esc(x)}</label>${had ? `<label class="inline small cc-cloud-tick"><input type="checkbox" data-cc-cloud="${esc(x)}"${onCloud(d, x) ? ' checked' : ''}> cloud</label>` : ''}</span>`; }).join('')}</div><small class="muted">Tick cloud for the versions they had in Condor cloud.</small></details>` : ''}
    <label class="cc-notes">Notes<textarea data-cc-field="notes" rows="2" maxlength="2000">${esc(d.notes || '')}</textarea></label>
    <div class="row cc-form-actions"><button class="btn" data-cc-save${S.saving ? ' disabled' : ''}>${S.saving ? 'Saving…' : 'Save'}</button><button class="btn secondary" data-cc-cancel>Cancel</button>
      ${!has ? '<button class="btn secondary" data-cc-now-has>They have Condor now</button>' : ''}
      ${d.id && has ? `<button class="linklike bad" data-cc-remove="${d.id}">Remove this customer</button>` : ''}</div>
  </div>`;
}

function newHtml() {
  if (S.draft?.key !== 'new') return '';
  const s = { ...S.draft, history: S.draft.history || [] };
  return `<div class="card cc-new"><h3 style="margin-top:0">Add a customer</h3><div class="cc-detail cc-editing"><div class="cc-detail-main">${formHtml(s)}</div><div class="cc-detail-side">${productsTableHtml(s, true)}</div></div></div>`;
}

// ---------- the Condor team's upkeep ----------
function upkeepHtml() {
  if (!S.data.canEdit) return '';
  const vd = S.versionsDraft || S.data.versions;
  return `<details class="card cc-upkeep"${S.versionsOpen ? ' open' : ''} data-cc-upkeep><summary><b>Versions and the versions spreadsheet</b></summary>
    <h4>Condor versions, oldest first</h4>
    <p class="help">The order is the order customers move through them. Add a new release here when it ships.</p>
    <ol class="cc-vlist">${vd.map((x, i) => `<li><span>${esc(x)}</span><button class="icon-btn" data-cc-vmove="${i}:-1" aria-label="Move ${esc(x)} earlier"${i ? '' : ' disabled'}>↑</button><button class="icon-btn" data-cc-vmove="${i}:1" aria-label="Move ${esc(x)} later"${i < vd.length - 1 ? '' : ' disabled'}>↓</button><button class="icon-btn" data-cc-vdrop="${i}" aria-label="Take ${esc(x)} out">×</button></li>`).join('')}</ol>
    <div class="row"><input data-cc-vnew placeholder="New version, e.g. HIMALAYA" maxlength="40"><button class="btn secondary" data-cc-vadd>Add</button>${S.versionsDraft ? '<button class="btn" data-cc-vsave>Save the versions</button><button class="linklike" data-cc-vcancel>Cancel</button>' : ''}</div>
    ${S.data.canSeePrices ? `<h4>Euros in pounds</h4>
    <p class="help">Prices in euros are counted in pounds in the WIP, Performance and Reports at this rate. Until it's set, euro prices are left out of those totals.</p>
    <div class="row"><label class="inline">€1 = £<input type="number" min="0.01" step="0.0001" data-cc-rate value="${esc(S.data.eurRate ?? '')}" placeholder="0.85" style="width:7rem"></label><button class="btn secondary" data-cc-rate-save>Save the rate</button></div>` : ''}
    <h4>Load the versions spreadsheet</h4>
    <p class="help">An Excel file laid out as Customer_Condor_Versions: Organisation, Host and Type, then a column for each version, with a cell coloured where the customer has had that version: green on premises, blue in Condor cloud. Customers are matched by name. New ones are added; for ones already here, the versions they've been on are added to, and a version already set in the hub is kept. Loading it again changes nothing.</p>
    <label class="btn secondary">${S.importing ? 'Loading…' : 'Choose the spreadsheet'}<input type="file" accept=".xlsx" data-cc-import hidden${S.importing ? ' disabled' : ''}></label>
    ${S.note ? `<p class="${S.note.bad ? 'bad' : 'good'}">${esc(S.note.text)}</p>` : ''}
  </details>`;
}

let editorMod = null;
async function editor() {
  editorMod ||= await import('./condor-doc-editor.js');
  editorMod.init({ ...H, saved: async () => { await load(); } });
  return editorMod;
}

export async function html({ team = false } = {}) {
  if (!S.data) await load();
  if (S.error) return `<div class="card"><p class="bad">${esc(S.error)}</p></div>`;
  if (S.show === 'document' && !S.data.canEdit) S.show = 'list';
  if (S.show === 'document') return `<div data-cc-root class="cc-team">${barHtml()}${await (await editor()).html()}</div>`;
  const sites = shown();
  return `<div data-cc-root${team ? ' class="cc-team"' : ''}>${summaryHtml(S.data.sites)}${barHtml()}${newHtml()}${S.show === 'history' ? historyHtml(sites) : `${listHtml(sites)}${othersHtml()}`}${upkeepHtml()}</div>`;
}

// ---------- doing things ----------
// Redrawn in place: the page and the customer lists stay where they were scrolled to, and a box being used keeps focus.
async function redraw() {
  // Whatever's typed in the form so far is kept, whichever box was last left.
  if (S.draft) view.querySelectorAll('[data-cc-root] input[data-cc-field], [data-cc-root] textarea[data-cc-field]').forEach((x) => { S.draft[x.dataset.ccField] = x.value; });
  const y = window.scrollY;
  const boxes = [...view.querySelectorAll('[data-cc-root] .table-wrap')].map((w) => [w.scrollTop, w.scrollLeft]);
  const el = document.activeElement;
  const key = el && view.contains(el) ? ['data-cc-had', 'data-cc-cloud', 'data-cc-addon', 'data-cc-override', 'data-cc-field', 'data-cc-filter', 'data-cc-status'].map((a) => (el.hasAttribute(a) ? `[${a}="${CSS.escape(el.getAttribute(a))}"]` : '')).find(Boolean) : null;
  await H.render();
  view.querySelectorAll('[data-cc-root] .table-wrap').forEach((w, i) => { if (boxes[i]) [w.scrollTop, w.scrollLeft] = boxes[i]; });
  window.scrollTo(0, y);
  if (key) view.querySelector(key)?.focus({ preventScroll: true });
}

function startEdit(site) {
  S.draft = { key: site ? keyOf(site) : 'new', id: site?.id || 0, condor: site ? (site.condor === 0 ? 0 : 1) : 1, name: site?.name || '', short_name: site?.short_name || '', project_key: site?.project_key || '',
    host: site?.host || '', hosting: site?.hosting || '', version: site?.version || '', tier: site?.tier || '', users: site?.users ?? '', addons: [...(site?.addons || [])],
    overrides: { ...(site?.overrides || {}) }, notes: site?.notes || '', history: [...(site?.history || [])], cloud: [...(site?.cloud || [])],
    status: site?.status || 'not_approached', status_note: site?.status_note || '', currency: site?.currency || (site?.region === 'sa' ? 'ZAR' : 'GBP'),
    prices: site?.prices || [], monthly: site?.monthly ?? null, region: site?.region, priceMonthly: '', priceFrom: '' };
}

async function makeDoc(key) {
  const site = find(key);
  if (!site || S.making) return;
  S.making = key; await redraw();
  try {
    const D = await import('./condor-doc.js');
    const blob = await D.productsDocument(site, H.api);
    await H.saveFile(blob, D.fileName(site));
  } catch (err) { H.toast(err.message); }
  S.making = null; await redraw();
}

async function excel() {
  const { writeBook } = await import('./xlsx-write.js');
  const rg = R();
  const v = S.data.versions;
  const head = { bold: true, fill: '4285F4', color: 'FFFFFF' };
  const sites = shown();
  const prices = S.data.canSeePrices;
  const rows = [['Organisation', 'Host', 'Type', 'Version now', 'Condor products', ...(prices ? ['A month'] : []), ...v].map((x) => ({ v: x, s: head }))];
  for (const s of sites) {
    const had = new Set((s.history || []).map((x) => x.toLowerCase()));
    rows.push([s.name, s.host ? { v: s.host, link: `https://${s.host}` } : '', s.hosting === 'cloud' ? 'Cloud' : s.hosting === 'onprem' ? 'On Premise' : '', s.version || '', rg.productsText(s),
      ...(prices ? [s.monthly > 0 ? { v: s.monthly, s: { fmt: '#,##0.00' } } : ''] : []),
      ...v.map((x) => { const now = sameName(s.version, x); return had.has(x.toLowerCase()) || now ? { v: now ? '●' : '', s: { fill: onCloud(s, x) ? '4A86E8' : '34A853', color: 'FFFFFF', align: 'center' } } : ''; })]);
  }
  const plain = (l) => String(l).replace(/\*\*|\*/g, '');
  const productRows = [['Organisation', 'Tier', ...rg.rows.map((r) => plain(r.label))].map((x) => ({ v: x, s: { ...head, wrap: true } }))];
  for (const s of sites) productRows.push([s.name, tierName(s.tier), ...rg.columnFor(s).map((c) => (c.row.users ? c.value : MARKS[c.value]))]);
  const others = [['Customer', 'Status', 'Status from', 'Condor quote', 'Interested in', 'About their interest'].map((x) => ({ v: x, s: head }))];
  for (const s of shownOthers()) others.push([s.name, statusName(s.status), s.status_by || '', s.quote ? `${s.quote.ref} (${s.quote.status})` : '', rg.productsText(s), s.status_note || '']);
  const blob = writeBook([
    { name: 'Condor Versions', rows, widths: [24, 28, 12, 12, 40, ...(prices ? [12] : []), ...v.map(() => 6)], freeze: { rows: 1, cols: 1 } },
    { name: 'Condor Products', rows: productRows, widths: [24, 20, ...rg.rows.map(() => 12)], freeze: { rows: 1, cols: 1 } },
    { name: 'Without Condor', rows: others, widths: [32, 16, 24, 22, 36, 50], freeze: { rows: 1, cols: 1 } },
  ]);
  await H.saveFile(blob, `Customer_Condor_Versions_${new Date().toISOString().slice(0, 10)}.xlsx`);
}

// Blue cells are Condor cloud (green ones on premises): a fill whose blue is well above its red and green.
function isBlue(fill) {
  const m = /([0-9A-F]{6})$/i.exec(String(fill || ''));
  if (!m) return false;
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16));
  return b > r + 40 && b > g + 30;
}

// The spreadsheet's header names the versions; a coloured cell under one means the customer has had it.
async function importSheet(file) {
  S.importing = true; S.note = null; await redraw();
  try {
    const { readSheet } = await import('./xlsx-read.js');
    const { rows } = await readSheet(file);
    const head = (rows[0] || []).map((c) => String(c?.value ?? '').trim().replace(/\.0+$/, ''));
    const at = (re) => head.findIndex((h) => re.test(h));
    const nameAt = Math.max(0, at(/^(organisation|organization|customer|name)$/i)), hostAt = at(/^host/i), typeAt = at(/^type|hosting/i);
    const vcols = head.map((h, i) => ({ h, i })).filter(({ h, i }) => h && ![nameAt, hostAt, typeAt].includes(i));
    if (!vcols.length) throw new Error('That spreadsheet has no version columns after Organisation, Host and Type.');
    const out = rows.slice(1).map((r) => ({
      name: String(r[nameAt]?.value ?? '').trim(),
      host: hostAt >= 0 ? String(r[hostAt]?.value ?? '').trim() : '',
      type: typeAt >= 0 ? String(r[typeAt]?.value ?? '').trim() : '',
      had: vcols.filter(({ i }) => r[i]?.fill || String(r[i]?.value ?? '').trim()).map(({ h }) => h),
      cloud: vcols.filter(({ i }) => isBlue(r[i]?.fill)).map(({ h }) => h),
    })).filter((r) => r.name);
    const res = await post('import', { versions: vcols.map((c) => c.h), rows: out });
    S.note = { text: `${res.added} customer${res.added === 1 ? '' : 's'} added and ${res.updated} updated.${res.kept ? ` ${res.kept} kept the version set in the hub, which differs from the spreadsheet's latest.` : ''}` };
    await load();
  } catch (err) { S.note = { bad: true, text: err.message }; }
  S.importing = false; await redraw();
}

async function save() {
  const d = S.draft;
  if (d.version === '__new' && !String(d.newVersion || '').trim()) { H.toast('Type the new version, or choose one.'); return; }
  S.saving = true; await redraw();
  try {
    const keep = ['id', 'condor', 'name', 'short_name', 'project_key', 'tier', 'users', 'addons', 'overrides', 'notes'];
    if (d.condor !== 0) keep.push('host', 'hosting', 'version', 'history', 'cloud');
    else keep.push('status', 'status_note');
    const body = Object.fromEntries(keep.map((k) => [k, d[k]]));
    if (body.version === '__new') body.version = String(d.newVersion).trim();
    if (!body.id) delete body.id;
    if (d.condor !== 0 && S.data.canSeePrices) {
      body.currency = d.currency;
      if (String(d.priceMonthly ?? '').trim() !== '') body.price = { monthly: d.priceMonthly, from: d.priceFrom || new Date().toISOString().slice(0, 7) };
    }
    const r = await post('save', body);
    S.draft = null; S.open = r.site?.id ? `s${r.site.id}` : S.open;
    await load();
    H.toast('Saved');
  } catch (err) { H.toast(err.message); }
  S.saving = false; await redraw();
}

async function setStatus(key, status) {
  const site = find(key);
  if (!site) return;
  try {
    await post('save', site.id ? { id: site.id, status } : { project_key: site.project_key, condor: 0, status });
    await load();
    if (status === 'ordered') H.toast(`${site.name} is now in Customers with Condor`);
  } catch (err) { H.toast(err.message); }
  return redraw();
}

async function onClick(e) {
  const t = (sel) => e.target.closest(sel);
  if (t('[data-cc-doc]')) { e.stopPropagation(); return makeDoc(t('[data-cc-doc]').dataset.ccDoc); }
  if (t('[data-cc-cust]')) return H.openCustomer(t('[data-cc-cust]').dataset.ccCust);
  if (t('[data-cc-show]')) { S.show = t('[data-cc-show]').dataset.ccShow; S.draft = null; return redraw(); }
  if (t('[data-cc-version-pick]')) { const v = t('[data-cc-version-pick]').dataset.ccVersionPick; S.version = S.version === v ? '' : v; return redraw(); }
  if (t('[data-cc-status-pick]')) { S.status = t('[data-cc-status-pick]').dataset.ccStatusPick; return redraw(); }
  if (t('[data-cc-excel]')) return excel().catch((err) => H.toast(err.message));
  if (t('[data-cc-add]')) { startEdit(null); S.open = null; return redraw(); }
  if (t('[data-cc-edit]')) { startEdit(find(t('[data-cc-edit]').dataset.ccEdit)); return redraw(); }
  if (t('[data-cc-cancel]')) { S.draft = null; return redraw(); }
  if (t('[data-cc-now-has]') && S.draft) { S.draft.condor = 1; S.draft.status = 'ordered'; return redraw(); }
  if (t('[data-cc-save]')) return save();
  if (t('[data-cc-remove]')) {
    const site = S.data.sites.find((s) => s.id === Number(t('[data-cc-remove]').dataset.ccRemove));
    if (!site || !confirm(`Remove ${site.name} from Condor customers?`)) return;
    try { await post('remove', { id: site.id }); S.draft = null; S.open = null; await load(); } catch (err) { H.toast(err.message); }
    return redraw();
  }
  if (t('[data-cc-vmove]')) {
    const [i, d] = t('[data-cc-vmove]').dataset.ccVmove.split(':').map(Number);
    const list = [...(S.versionsDraft || S.data.versions)];
    [list[i], list[i + d]] = [list[i + d], list[i]];
    S.versionsDraft = list; S.versionsOpen = true; return redraw();
  }
  if (t('[data-cc-vdrop]')) { const list = [...(S.versionsDraft || S.data.versions)]; list.splice(Number(t('[data-cc-vdrop]').dataset.ccVdrop), 1); S.versionsDraft = list; S.versionsOpen = true; return redraw(); }
  if (t('[data-cc-vadd]')) {
    const box = view.querySelector('[data-cc-vnew]');
    const v = String(box?.value || '').trim();
    if (!v) return;
    const list = [...(S.versionsDraft || S.data.versions)];
    if (!list.some((x) => sameName(x, v))) list.push(v);
    S.versionsDraft = list; S.versionsOpen = true; return redraw();
  }
  if (t('[data-cc-vcancel]')) { S.versionsDraft = null; return redraw(); }
  if (t('[data-cc-rate-save]')) {
    try { const r = await post('rate', { rate: view.querySelector('[data-cc-rate]')?.value }); S.data.eurRate = r.rate; S.versionsOpen = true; H.toast('Saved'); } catch (err) { H.toast(err.message); }
    return redraw();
  }
  if (t('[data-cc-vsave]')) {
    try { const r = await post('versions', { versions: S.versionsDraft }); S.data.versions = r.versions; S.versionsDraft = null; H.toast('Saved'); } catch (err) { H.toast(err.message); }
    return redraw();
  }
  if (t('[data-cc-upkeep] > summary')) { S.versionsOpen = !t('[data-cc-upkeep]').open; return; }
  if (t('.cc-had > summary') && S.draft) { S.draft.historyOpen = !t('.cc-had').open; return; }
  const row = t('[data-cc-open]');
  if (row && !t('.qs-detail-row') && !t('a, button, input, select, textarea, label')) {
    const key = row.dataset.ccOpen;
    S.open = S.open === key ? null : key;
    if (S.draft && S.draft.key !== S.open) S.draft = null;
    if (S.show === 'history') S.show = 'list';
    return redraw();
  }
}

async function onChange(e) {
  const el = e.target;
  if (el.matches('[data-cc-filter]')) { S[el.dataset.ccFilter] = el.value; return redraw(); }
  if (el.matches('[data-cc-import]') && el.files?.[0]) return importSheet(el.files[0]);
  if (el.matches('[data-cc-status]')) return setStatus(el.dataset.ccStatus, el.value);
  if (!S.draft) return;
  if (el.matches('[data-cc-field]')) {
    const k = el.dataset.ccField;
    S.draft[k] = el.value;
    if (k === 'tier') S.draft.addons = (S.draft.addons || []).filter((a) => R().addons.find((x) => x.id === a)?.marks?.[el.value] === 'a');
    if (['tier', 'hosting', 'version', 'users', 'short_name', 'name', 'currency', 'status'].includes(k)) return redraw();
    return;
  }
  if (el.matches('[data-cc-addon]')) {
    const set = new Set(S.draft.addons || []);
    if (el.checked) set.add(el.dataset.ccAddon); else set.delete(el.dataset.ccAddon);
    S.draft.addons = [...set]; return redraw();
  }
  if (el.matches('[data-cc-override]')) {
    const o = { ...(S.draft.overrides || {}) };
    if (el.value) o[el.dataset.ccOverride] = el.value; else delete o[el.dataset.ccOverride];
    S.draft.overrides = o; return redraw();
  }
  if (el.matches('[data-cc-had]')) {
    const list = (S.draft.history || []).filter((h) => !sameName(h, el.dataset.ccHad));
    if (el.checked) list.push(el.dataset.ccHad);
    S.draft.history = list; S.draft.historyOpen = true;
    if (!el.checked) S.draft.cloud = (S.draft.cloud || []).filter((h) => !sameName(h, el.dataset.ccHad));
    return redraw();
  }
  if (el.matches('[data-cc-cloud]')) {
    const list = (S.draft.cloud || []).filter((h) => !sameName(h, el.dataset.ccCloud));
    if (el.checked) list.push(el.dataset.ccCloud);
    S.draft.cloud = list; S.draft.historyOpen = true; return redraw();
  }
}

function onInput(e) {
  const el = e.target;
  if (el.matches('[data-cc-search]')) {
    S.search = el.value;
    clearTimeout(onInput.t);
    onInput.t = setTimeout(async () => { const pos = el.selectionStart; await redraw(); const box = view.querySelector('[data-cc-search]'); if (box) { box.focus(); box.setSelectionRange(pos, pos); } }, 200);
    return;
  }
  if (S.draft && el.matches('[data-cc-field]') && ['name', 'short_name', 'host', 'notes', 'users', 'newVersion', 'status_note', 'priceMonthly', 'priceFrom'].includes(el.dataset.ccField)) S.draft[el.dataset.ccField] = el.value;
}
